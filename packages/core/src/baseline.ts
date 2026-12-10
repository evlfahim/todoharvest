/**
 * Baseline/diff mode: given a git ref, report only markers that are NEW
 * (introduced after the ref) or NEWLY ORPHANED (existed at the ref with an
 * @owner, but lost it since).
 *
 * The baseline scan reads each file's content at the ref via
 * `git show <ref>:<path>` through the injected GitAdapter, so no checkout or
 * worktree is ever touched.
 */

import type { Marker, MarkerRecord } from "./types.js";
import { parseMarkers, type ParseOptions } from "./parser.js";
import type { GitAdapter } from "./git.js";

/** Options for the baseline diff. */
export interface BaselineOptions {
  /** Git ref to diff against (branch, tag or commit-ish). */
  since: string;
  /** Marker kinds to look for in the baseline scan. */
  kinds?: readonly Marker["kind"][];
  /** Maximum continuation lines captured per marker. */
  maxContinuationLines?: number;
}

/** The outcome of a baseline diff. */
export interface BaselineDiff {
  /** The ref that was diffed against. */
  ref: string;
  /** Full commit SHA the ref resolved to. */
  commit: string;
  /** Markers present now but not at the baseline. */
  newMarkers: MarkerRecord[];
  /** Markers that existed at the baseline with an @owner but lost it since. */
  newlyOrphaned: MarkerRecord[];
}

/** Identity of a marker used for matching between baseline and current scans. */
interface MarkerKey {
  kind: string;
  file: string;
  text: string;
  owner: string;
}

function markerKey(marker: Marker): MarkerKey {
  return {
    kind: marker.kind,
    file: marker.file,
    // The owner token lives inside the marker text; strip it so that
    // owner-only edits (e.g. losing an @owner) still match the baseline.
    text: marker.text.replace(/@[\w][\w.-]*/g, "").replace(/\s+/g, " ").trim(),
    owner: marker.owner ?? ""
  };
}

/**
 * Scan `files` at git ref `since` and diff them against the current records.
 *
 * Matching rule: a current marker matches a baseline marker when kind, file,
 * full marker text and @owner are all equal. A current marker with no match
 * is NEW. A current marker that matches a baseline marker except for the
 * owner — baseline had an owner, current does not — is NEWLY ORPHANED.
 */
export async function diffAgainstBaseline(
  git: GitAdapter,
  files: readonly string[],
  current: readonly MarkerRecord[],
  opts: BaselineOptions
): Promise<BaselineDiff> {
  const commit = (await git.run(["rev-parse", opts.since])).trim();
  const parseOpts: ParseOptions = {
    kinds: opts.kinds,
    maxContinuationLines: opts.maxContinuationLines
  };

  // Scan the baseline content of every file. Files that cannot be read at the
  // ref (added since, or unreadable) simply contribute no baseline markers.
  // The map is keyed WITHOUT the owner so that owner-only edits still match;
  // the stored owner is used for orphan detection.
  const baselineByKey = new Map<string, MarkerKey>();
  for (const file of files) {
    let content: string;
    try {
      content = await git.run(["show", `${opts.since}:${file}`]);
    } catch {
      continue;
    }
    for (const marker of parseMarkers(file, content, parseOpts)) {
      const key = markerKey(marker);
      baselineByKey.set(JSON.stringify({ ...key, owner: "" }), key);
    }
  }

  const newMarkers: MarkerRecord[] = [];
  const newlyOrphaned: MarkerRecord[] = [];
  for (const record of current) {
    const key = markerKey(record.marker);
    const baseline = baselineByKey.get(JSON.stringify({ ...key, owner: "" }));
    if (!baseline) {
      newMarkers.push(record);
      continue;
    }
    if (baseline.owner !== "" && key.owner === "") {
      newlyOrphaned.push(record);
    }
  }

  return { ref: opts.since, commit, newMarkers, newlyOrphaned };
}