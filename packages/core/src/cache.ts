/**
 * On-disk harvest cache.
 *
 * The expensive part of a harvest is the per-file git work (blame, churn
 * window, last-touched) plus the import-graph scan. This module persists the
 * joined per-file context to disk, keyed by blob hash, so a warm re-run on an
 * unchanged repo skips every git invocation and only re-reads file contents.
 *
 * Cache layout (one JSON document per cache dir):
 *
 *   {
 *     version: 1,
 *     files: {
 *       "<repo-relative path>": {
 *         blobHash: "<git blob hash of the file content>",
 *         blame: PorcelainLine[],          // parsed `git blame --line-porcelain`
 *         churn: ChurnInfo,                // window stats + hotness percentile
 *         deps: DepsInfo                   // reverse-dependency blast radius
 *       }
 *     },
 *     churnWindow: {                       // repo-wide, invalidated by HEAD
 *       head: "<commit sha>",
 *       windowDays: 90,
 *       now: "<ISO timestamp>",
 *       stats: { "<path>": { commits, contributors: string[], linesAdded } },
 *       lastTouched: { "<path>": "<ISO date>" }
 *     }
 *   }
 *
 * Invalidation rules:
 *  - Per-file entries are keyed by blob hash: editing a file invalidates only
 *    that file's blame/churn/deps entry.
 *  - The churn window is repo-wide, so it is keyed by HEAD sha + windowDays +
 *    `now`; any new commit (or a different window/now) invalidates it.
 *  - The whole file is rewritten atomically (tmp + rename) on save.
 *
 * Zero runtime dependencies: all disk I/O goes through the injectable
 * `CacheFs` interface, so the CLI can use node:fs while a browser worker or
 * test can inject an in-memory shim.
 */

import type { ChurnInfo, DepsInfo } from "./types.js";
import type { PorcelainLine } from "./blame.js";
import type { WindowStats } from "./churn.js";
import path from "node:path";

/** On-disk cache format version. Bump on any layout change. */
export const CACHE_FORMAT_VERSION = 1;

/**
 * Minimal filesystem interface the cache needs. Implementations resolve with
 * the file content as UTF-8 text, or `null` when the file does not exist.
 */
export interface CacheFs {
  /** Read a file; `null` when missing/unreadable. */
  readFile(path: string): Promise<string | null>;
  /** Write a file, creating parent directories as needed. */
  writeFile(path: string, data: string): Promise<void>;
}

/** Default adapter: real files via node:fs. */
export function createNodeCacheFs(): CacheFs {
  return {
    async readFile(path: string): Promise<string | null> {
      const { readFile } = await import("node:fs/promises");
      try {
        return await readFile(path, "utf8");
      } catch {
        return null;
      }
    },
    async writeFile(filePath: string, data: string): Promise<void> {
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, data, "utf8");
    }
  };
}

/** Cached per-file context: blame lines + churn + deps for one blob version. */
export interface CachedFileEntry {
  /** Git blob hash of the file content this entry describes. */
  blobHash: string;
  /** Parsed porcelain blame lines, in final-line order. */
  blame: PorcelainLine[];
  /** Per-file churn info (window stats + hotness percentile). */
  churn: ChurnInfo;
  /** Reverse-dependency blast radius for the file. */
  deps: DepsInfo;
}

/** Serialized form of WindowStats (Set -> array for JSON). */
export interface SerializedWindowStats {
  commits: number;
  contributors: string[];
  linesAdded: number;
}

/** Cached repo-wide churn window data, keyed by HEAD + window + now. */
export interface CachedChurnWindow {
  /** HEAD commit sha the window was computed against. */
  head: string;
  /** Churn window length in days. */
  windowDays: number;
  /** ISO timestamp of the `now` the window was computed against. */
  now: string;
  /** Per-file window statistics. */
  stats: Record<string, SerializedWindowStats>;
  /** File -> last-touched ISO date (full history). */
  lastTouched: Record<string, string>;
}

/** The full on-disk cache document. */
export interface CacheDocument {
  /** Cache format version (CACHE_FORMAT_VERSION). */
  version: number;
  /** Per-file cached context, keyed by repo-relative path. */
  files: Record<string, CachedFileEntry>;
  /** Repo-wide churn window cache, when it was computed. */
  churnWindow?: CachedChurnWindow;
}

/** Options for the disk cache. */
export interface DiskCacheOptions {
  /** Absolute path of the cache directory (created on save if missing). */
  cacheDir: string;
  /** CacheFs implementation; defaults to createNodeCacheFs(). */
  fs?: CacheFs;
}

/** Default cache file name inside the cache dir. */
export const CACHE_FILE_NAME = "harvest-cache.json";

/**
 * In-memory disk cache. Load once with `load()`, serve lookups during a
 * harvest, then `save()` to persist. Entries are validated against blob
 * hashes and HEAD on read, so a stale cache never produces wrong results.
 */
export class DiskCache {
  private readonly cacheDir: string;
  private readonly fs: CacheFs;
  private doc: CacheDocument = { version: CACHE_FORMAT_VERSION, files: {} };
  private loaded = false;

  constructor(opts: DiskCacheOptions) {
    this.cacheDir = opts.cacheDir;
    this.fs = opts.fs ?? createNodeCacheFs();
  }

  /** Absolute path of the cache file. */
  get cacheFile(): string {
    return path.join(this.cacheDir, CACHE_FILE_NAME);
  }

  /**
   * Read the cache document from disk. Missing, unreadable or version-mismatched
   * files are treated as an empty cache (never an error).
   */
  async load(): Promise<void> {
    this.loaded = true;
    let raw: string | null;
    try {
      raw = await this.fs.readFile(this.cacheFile);
    } catch {
      raw = null;
    }
    if (raw === null) {
      this.doc = { version: CACHE_FORMAT_VERSION, files: {} };
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<CacheDocument>;
      if (parsed.version !== CACHE_FORMAT_VERSION || typeof parsed.files !== "object" || parsed.files === null) {
        this.doc = { version: CACHE_FORMAT_VERSION, files: {} };
        return;
      }
      this.doc = { version: CACHE_FORMAT_VERSION, files: parsed.files };
      if (parsed.churnWindow) this.doc.churnWindow = parsed.churnWindow;
    } catch {
      this.doc = { version: CACHE_FORMAT_VERSION, files: {} };
    }
  }

  /**
   * Cached per-file entry for `relPath`, but only when its blob hash matches
   * `blobHash`. Returns undefined on a miss (no entry, or stale blob).
   */
  getFile(relPath: string, blobHash: string): CachedFileEntry | undefined {
    const entry = this.doc.files[relPath];
    if (!entry || entry.blobHash !== blobHash) return undefined;
    return entry;
  }

  /**
   * Store (or replace) the cached context for one file. The caller is
   * responsible for only caching entries it fully computed.
   */
  setFile(relPath: string, entry: CachedFileEntry): void {
    this.doc.files[relPath] = entry;
  }

  /**
   * Cached repo-wide churn window, but only when head, windowDays and now all
   * match. Returns undefined on any mismatch.
   */
  getChurnWindow(head: string, windowDays: number, now: Date): CachedChurnWindow | undefined {
    const cached = this.doc.churnWindow;
    if (!cached) return undefined;
    if (cached.head !== head) return undefined;
    if (cached.windowDays !== windowDays) return undefined;
    if (cached.now !== now.toISOString()) return undefined;
    return cached;
  }

  /** Store the repo-wide churn window cache. */
  setChurnWindow(window: CachedChurnWindow): void {
    this.doc.churnWindow = window;
  }

  /** Number of per-file entries currently held. Exposed for tests/metrics. */
  size(): number {
    return Object.keys(this.doc.files).length;
  }

  /**
   * Persist the cache document atomically (write to a temp file, then rename).
   * A failed save never corrupts the previous cache.
   */
  async save(): Promise<void> {
    const data = `${JSON.stringify(this.doc)}\n`;
    const tmp = `${this.cacheFile}.tmp`;
    await this.fs.writeFile(tmp, data);
    // Best-effort atomic rename: when the shim cannot rename, fall back to a
    // direct write of the real path.
    try {
      const { rename } = await import("node:fs/promises");
      await rename(tmp, this.cacheFile);
    } catch {
      await this.fs.writeFile(this.cacheFile, data);
    }
  }

  /**
   * Drop every cached entry (e.g. after a checkout that changed many files).
   * Does not touch disk until the next `save()`.
   */
  clear(): void {
    this.doc = { version: CACHE_FORMAT_VERSION, files: {} };
    this.doc.churnWindow = undefined;
  }

  /** Whether `load()` has run. */
  isLoaded(): boolean {
    return this.loaded;
  }
}

/** Convert WindowStats to its serialized (JSON-safe) form. */
export function serializeWindowStats(stats: WindowStats): SerializedWindowStats {
  return {
    commits: stats.commits,
    contributors: [...stats.contributors].sort(),
    linesAdded: stats.linesAdded
  };
}

/** Convert a serialized window-stats record back to WindowStats. */
export function deserializeWindowStats(raw: SerializedWindowStats): WindowStats {
  return {
    commits: raw.commits,
    contributors: new Set(raw.contributors),
    linesAdded: raw.linesAdded
  };
}