/**
 * Blame adapter: joins `git blame --line-porcelain` output onto markers.
 *
 * Runs one blame per file (not per marker line) and caches the parsed
 * porcelain output keyed by blob hash, so re-runs on an unchanged file skip
 * the git invocation entirely.
 */

import type { BlameInfo } from "./types.js";
import type { GitAdapter } from "./git.js";

/** One parsed line of `git blame --line-porcelain` output. */
export interface PorcelainLine {
  /** Full SHA of the commit that last touched this line. */
  commit: string;
  /** 1-based final line number. */
  line: number;
  /** Author name. */
  author: string;
  /** Author email. */
  authorEmail: string;
  /** Author date as a unix timestamp (seconds). */
  authorTime: number;
  /** Commit subject (first line of the commit message). */
  message: string;
}

/** Cached blame data for one file version. */
export interface FileBlameCache {
  /** Blob hash of the file version this cache entry describes. */
  blobHash: string;
  /** Parsed porcelain lines, in final-line order. */
  lines: PorcelainLine[];
}

/**
 * Parse `git blame --line-porcelain` output into one record per final line.
 *
 * The porcelain format emits, per line: a header `<sha> <final-line>`, then
 * tab-prefixed metadata keys (`author`, `author-mail`, `author-time`,
 * `summary`, ...), then a tab-prefixed content line, then a blank line.
 */
export function parsePorcelain(output: string): PorcelainLine[] {
  const lines = output.split("\n");
  const result: PorcelainLine[] = [];

  let current: Partial<PorcelainLine> | null = null;

  const flush = (): void => {
    if (
      current &&
      current.commit !== undefined &&
      current.line !== undefined &&
      current.author !== undefined &&
      current.authorEmail !== undefined &&
      current.authorTime !== undefined
    ) {
      result.push({
        commit: current.commit,
        line: current.line,
        author: current.author,
        authorEmail: current.authorEmail,
        authorTime: current.authorTime,
        message: current.message ?? ""
      });
    }
    current = null;
  };

  for (const raw of lines) {
    if (raw === "") {
      flush();
      continue;
    }
    if (raw.startsWith("\t")) {
      // Tab-prefixed line: the file content itself. Not needed for blame info.
      continue;
    }
    if (raw.startsWith("    ")) {
      // Continuation of a multi-line commit summary; keep the subject only.
      continue;
    }
    if (raw === "boundary") {
      // "boundary" marks the oldest commit in the file's history; it is NOT
      // an error. Only the all-zero SHA (uncommitted lines) is skipped, and
      // that is already filtered by the header regex.
      continue;
    }
    if (raw.startsWith("filename ")) {
      // Filename record: ends the current record (the content line follows).
      flush();
      continue;
    }
    if (raw.startsWith("previous ") || raw.startsWith("final ")) {
      // Previous/final records; skip.
      continue;
    }
    const space = raw.indexOf(" ");
    if (space === -1) continue;
    const key = raw.slice(0, space);
    const value = raw.slice(space + 1);
    // Record header: "<sha> <final-line> [<orig-line>]". Metadata lines are
    // bare "key value" lines (no tab prefix) in --line-porcelain output.
    if (/^[0-9a-f]{7,40}$/i.test(key) && !/^0+$/.test(key) && /^\d/.test(value)) {
      flush();
      const finalLine = Number.parseInt(value.split(" ")[0] ?? "", 10);
      if (Number.isNaN(finalLine)) continue;
      current = { commit: key, line: finalLine };
      continue;
    }
    if (!current) continue;
    switch (key) {
      case "author":
        current.author = value;
        break;
      case "author-mail":
        current.authorEmail = value.replace(/^<|>$/g, "");
        break;
      case "author-time": {
        const t = Number.parseInt(value, 10);
        if (!Number.isNaN(t)) current.authorTime = t;
        break;
      }
      case "summary":
        current.message = value;
        break;
      default:
        // committer-*, filename, etc.: ignore.
        break;
    }
  }
  flush(); // tolerate output without a trailing blank line

  return result;
}

/**
 * Convert a parsed porcelain line into the public BlameInfo shape, computing
 * marker age in whole days at `now`.
 */
export function toBlameInfo(line: PorcelainLine, now: Date = new Date()): BlameInfo {
  const commitDate = new Date(line.authorTime * 1000);
  const ageMs = now.getTime() - commitDate.getTime();
  const ageDays = Math.max(0, Math.floor(ageMs / 86_400_000));
  return {
    author: line.author,
    authorEmail: line.authorEmail,
    commit: line.commit,
    date: commitDate.toISOString(),
    ageDays,
    message: line.message
  };
}

/**
 * Blame adapter bound to a GitAdapter. Caches parsed blame per file keyed by
 * blob hash; when the file's blob changes, the cache entry is refreshed.
 */
export class BlameAdapter {
  private readonly git: GitAdapter;
  private readonly cache = new Map<string, FileBlameCache>();

  constructor(git: GitAdapter) {
    this.git = git;
  }

  /**
   * Blame a repo-relative file. Returns one PorcelainLine per final line.
   * Results are cached by blob hash, so unchanged files cost no git calls
   * after the first blame.
   */
  async blameFile(relPath: string): Promise<PorcelainLine[]> {
    const blobHash = await this.blobHash(relPath);
    const cached = this.cache.get(relPath);
    if (cached && cached.blobHash === blobHash) {
      return cached.lines;
    }
    const output = await this.git.run([
      "blame",
      "--line-porcelain",
      "--",
      relPath
    ]);
    const lines = parsePorcelain(output);
    this.cache.set(relPath, { blobHash, lines });
    return lines;
  }

  /**
   * Blame info for a single 1-based line of a repo-relative file.
   * Returns undefined when the line has no blame record (e.g. out of range).
   */
  async blameLine(
    relPath: string,
    line: number,
    now: Date = new Date()
  ): Promise<BlameInfo | undefined> {
    const lines = await this.blameFile(relPath);
    const found = lines.find((l) => l.line === line);
    return found ? toBlameInfo(found, now) : undefined;
  }

  /** Drop all cached blame data (e.g. after a checkout). */
  clearCache(): void {
    this.cache.clear();
  }

  /** Number of files currently cached. Exposed for tests/metrics. */
  cacheSize(): number {
    return this.cache.size;
  }

  /** Blob hash of a file's current content, via `git hash-object`. */
  private async blobHash(relPath: string): Promise<string> {
    const out = await this.git.run(["hash-object", "--", relPath]);
    return out.trim();
  }
}