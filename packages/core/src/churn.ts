/**
 * Churn adapter: per-file change-window statistics from `git log`.
 *
 * Two git invocations cover the whole repo:
 *  1. `git log --since=<window start> --numstat` — commits, contributors and
 *     lines-added per file inside the trailing window (default 90 days).
 *  2. `git log --name-only` (full history, newest first) — the last-touched
 *     date of every file, even ones quiet during the window.
 *
 * Both results are cached on the adapter; the window cache is keyed by
 * (windowDays, now) so repeated calls are free.
 */

import type { ChurnInfo } from "./types.js";
import type { GitAdapter } from "./git.js";
import type { CachedChurnWindow } from "./cache.js";
import { deserializeWindowStats } from "./cache.js";

/** Default trailing window for churn statistics, in days. */
export const DEFAULT_WINDOW_DAYS = 90;

/** Options accepted by every churn query. */
export interface ChurnOptions {
  /** Trailing window length in days. Defaults to 90. */
  windowDays?: number;
  /** Reference "now" for the window and slope math. Defaults to the current time. */
  now?: Date;
}

/** Raw per-file statistics inside the churn window. */
export interface WindowStats {
  /** Commits touching the file in the window. */
  commits: number;
  /** Distinct author names in the window. */
  contributors: Set<string>;
  /** Lines added across the window (binary files count as 0). */
  linesAdded: number;
}

const FIELD_SEP = "\x1f"; // unit separator between log format fields
const RECORD_SEP = "\x1e"; // record separator between commits

/**
 * Normalize a numstat path field, resolving rename forms
 * (`old => new`, `dir/{old => new}/rest`) to the destination path.
 */
export function normalizeNumstatPath(raw: string): string {
  if (!raw.includes("=>")) return raw;
  // Brace form: "src/{a.ts => b.ts}" -> "src/b.ts"
  let out = raw.replace(/\{[^{}]*=>\s*([^{}]*)\}/g, (_m, dest: string) => dest);
  if (out.includes("=>")) {
    // Bare form: "old/path.ts => new/path.ts" -> take the destination.
    out = out.slice(out.lastIndexOf("=>") + 2).trim();
  }
  return out;
}

/**
 * Parse `git log --since=<...> --numstat --format=<rec>%H<fs>%an<fs>%aI`
 * output into per-file window statistics.
 */
export function parseLogNumstat(output: string): Map<string, WindowStats> {
  const stats = new Map<string, WindowStats>();
  for (const record of output.split(RECORD_SEP)) {
    const lines = record.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (lines.length === 0) continue;
    const header = lines[0]!.split(FIELD_SEP);
    if (header.length < 3) continue;
    const author = header[1]!;
    for (const line of lines.slice(1)) {
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const addedRaw = parts[0]!;
      const added = addedRaw === "-" ? 0 : Number.parseInt(addedRaw, 10);
      const relPath = normalizeNumstatPath(parts.slice(2).join("\t"));
      if (relPath === "") continue;
      let entry = stats.get(relPath);
      if (!entry) {
        entry = { commits: 0, contributors: new Set<string>(), linesAdded: 0 };
        stats.set(relPath, entry);
      }
      entry.commits += 1;
      entry.contributors.add(author);
      if (!Number.isNaN(added)) entry.linesAdded += added;
    }
  }
  return stats;
}

/**
 * Parse `git log --name-only --format=<rec>%H<fs>%aI` output (newest first)
 * into a map of file -> ISO date of the most recent commit touching it.
 */
export function parseLastTouched(output: string): Map<string, string> {
  const touched = new Map<string, string>();
  for (const record of output.split(RECORD_SEP)) {
    const lines = record.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (lines.length === 0) continue;
    const header = lines[0]!.split(FIELD_SEP);
    if (header.length < 2) continue;
    const date = header[1]!;
    for (const relPath of lines.slice(1)) {
      if (relPath === "") continue;
      // Log is newest-first, so the first record mentioning a file wins.
      if (!touched.has(relPath)) touched.set(relPath, date);
    }
  }
  return touched;
}

/**
 * Repo-wide hotness percentiles (0..100) from per-file commit counts.
 *
 * Rules (deterministic, tie-stable):
 *  - Files with zero commits in the window always score 0.
 *  - If no file has any commits, every file scores 0.
 *  - Otherwise, among files with commits > 0: a single hot file scores 100;
 *    with n > 1 the percentile is round(100 * countLess / (n - 1)), where
 *    countLess is the number of hot files with strictly fewer commits.
 */
export function computeHotnessPercentiles(counts: Map<string, number>): Map<string, number> {
  const result = new Map<string, number>();
  const hot = [...counts.values()].filter((c) => c > 0);
  if (hot.length === 0) {
    for (const file of counts.keys()) result.set(file, 0);
    return result;
  }
  const n = hot.length;
  for (const [file, commits] of counts) {
    if (commits <= 0) {
      result.set(file, 0);
      continue;
    }
    if (n === 1) {
      result.set(file, 100);
      continue;
    }
    const countLess = hot.filter((c) => c < commits).length;
    result.set(file, Math.round((100 * countLess) / (n - 1)));
  }
  return result;
}

/** Round to 3 decimals so JSON output stays stable. */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Churn adapter bound to a GitAdapter. Computes per-file ChurnInfo:
 * commits/contributors in the trailing window, last-touched date,
 * lines-added slope and repo-wide hotness percentile.
 */
export class ChurnAdapter {
  private readonly git: GitAdapter;
  private windowCache: { key: string; stats: Map<string, WindowStats> } | null = null;
  private touchedCache: Map<string, string> | null = null;

  constructor(git: GitAdapter) {
    this.git = git;
  }

  /**
   * Per-file window statistics from a single `git log --since --numstat` call.
   * Cached per (windowDays, now) pair.
   */
  async windowStats(opts: ChurnOptions = {}): Promise<Map<string, WindowStats>> {
    const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS;
    const now = opts.now ?? new Date();
    const key = `${windowDays}:${now.toISOString()}`;
    if (this.windowCache && this.windowCache.key === key) {
      return this.windowCache.stats;
    }
    const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
    let output = "";
    try {
      output = await this.git.run([
        "log",
        `--since=${since}`,
        `--until=${now.toISOString()}`,
        "--numstat",
        `--format=${RECORD_SEP}%H${FIELD_SEP}%an${FIELD_SEP}%aI`
      ]);
    } catch {
      output = ""; // repo with no commits yet
    }
    const stats = parseLogNumstat(output);
    this.windowCache = { key, stats };
    return stats;
  }

  /**
   * File -> last-touched ISO date from a single full-history `git log
   * --name-only` call. Cached for the adapter's lifetime.
   */
  async lastTouchedMap(): Promise<Map<string, string>> {
    if (this.touchedCache) return this.touchedCache;
    let output = "";
    try {
      output = await this.git.run([
        "log",
        "--name-only",
        `--format=${RECORD_SEP}%H${FIELD_SEP}%aI`
      ]);
    } catch {
      output = ""; // repo with no commits yet
    }
    this.touchedCache = parseLastTouched(output);
    return this.touchedCache;
  }

  /**
   * ChurnInfo for every file with at least one commit in the window,
   * including repo-wide hotness percentiles.
   */
  async allFileChurn(opts: ChurnOptions = {}): Promise<Map<string, ChurnInfo>> {
    const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS;
    const stats = await this.windowStats(opts);
    const touched = await this.lastTouchedMap();
    const counts = new Map<string, number>();
    for (const [file, s] of stats) counts.set(file, s.commits);
    const percentiles = computeHotnessPercentiles(counts);
    const result = new Map<string, ChurnInfo>();
    for (const [file, s] of stats) {
      result.set(file, {
        commits90d: s.commits,
        contributors90d: s.contributors.size,
        lastTouched: touched.get(file) ?? "",
        linesAddedSlope: round3(s.linesAdded / windowDays),
        hotnessPercentile: percentiles.get(file) ?? 0
      });
    }
    return result;
  }

  /**
   * ChurnInfo for a single repo-relative file. Files with no commits in the
   * window get zeroed stats (lastTouched is still reported when the file has
   * any history at all).
   */
  async fileChurn(relPath: string, opts: ChurnOptions = {}): Promise<ChurnInfo> {
    const all = await this.allFileChurn(opts);
    const found = all.get(relPath);
    if (found) return found;
    const touched = await this.lastTouchedMap();
    return {
      commits90d: 0,
      contributors90d: 0,
      lastTouched: touched.get(relPath) ?? "",
      linesAddedSlope: 0,
      hotnessPercentile: 0
    };
  }

  /**
   * Seed the adapter from a cached churn window (e.g. loaded from disk).
   * Subsequent `windowStats`/`lastTouchedMap`/`fileChurn` calls are served
   * from the seed without any git invocation.
   */
  seedFromCache(window: CachedChurnWindow): void {
    const stats = new Map<string, WindowStats>();
    for (const [file, raw] of Object.entries(window.stats)) {
      stats.set(file, deserializeWindowStats(raw));
    }
    this.windowCache = {
      key: `${window.windowDays}:${window.now}`,
      stats
    };
    this.touchedCache = new Map(Object.entries(window.lastTouched));
  }

  /** Drop cached window and last-touched data (e.g. after a checkout). */
  clearCache(): void {
    this.windowCache = null;
    this.touchedCache = null;
  }
}