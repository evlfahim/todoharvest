/**
 * The harvest orchestrator: joins markers + blame + churn + deps + risk into
 * a single HarvestResult.
 *
 * Pipeline:
 *  1. Enumerate files through the FsAdapter and parse markers out of each.
 *  2. Join git blame (author, age, commit) per marker line via BlameAdapter.
 *  3. Join per-file churn (window stats + hotness percentile) via ChurnAdapter.
 *  4. Join reverse-dependency blast radius via DepsAdapter.
 *  5. Score and rank every record with the deterministic risk model.
 *
 * All adapters are injectable, so the same orchestrator powers the CLI, the
 * VS Code extension, a GitHub Action or a browser worker.
 */

import {
  DEFAULT_MARKER_KINDS,
  type BaselineInfo,
  type HarvestResult,
  type MarkerKind,
  type MarkerRecord
} from "./types.js";
import { CORE_VERSION } from "./index.js";
import { parseMarkers, type ParseOptions } from "./parser.js";
import { BlameAdapter, toBlameInfo } from "./blame.js";
import { ChurnAdapter, type ChurnOptions } from "./churn.js";
import { DepsAdapter } from "./deps.js";
import { rankMarkers, type RiskWeights } from "./risk.js";
import { diffAgainstBaseline } from "./baseline.js";
import { createNodeFsAdapter, type FsAdapter } from "./fs.js";
import { createExecGitAdapter, type GitAdapter } from "./git.js";

/** Options accepted by harvest(). */
export interface HarvestOptions {
  /** Absolute path of the scanned repository root (reported in the result). */
  repoRoot: string;
  /** Marker kinds to look for. Defaults to TODO/FIXME/HACK/XXX/BUG/NOTE. */
  kinds?: readonly MarkerKind[];
  /** Maximum continuation lines captured per marker. Defaults to 10. */
  maxContinuationLines?: number;
  /** Filesystem adapter; defaults to createNodeFsAdapter(repoRoot). */
  fs?: FsAdapter;
  /** Git adapter; defaults to createExecGitAdapter(repoRoot). */
  git?: GitAdapter;
  /** Explicit risk weights; defaults to DEFAULT_RISK_WEIGHTS. */
  weights?: RiskWeights;
  /** Churn window length in days. Defaults to 90. */
  windowDays?: number;
  /**
   * Reference "now" for age/recency math and the result timestamp.
   * Defaults to the current time.
   */
  now?: Date;
  /**
   * Restrict the scan to these repo-relative files. Defaults to every file
   * the FsAdapter can enumerate (or every file with markers when the adapter
   * cannot enumerate).
   */
  files?: string[];
  /**
   * Baseline/diff mode: a git ref (branch, tag or commit-ish). When set, the
   * result contains only markers that are NEW since the ref or NEWLY
   * ORPHANED (lost their @owner), and `result.baseline` describes the diff.
   */
  since?: string;
}

/**
 * Files to scan for markers. When the FsAdapter can enumerate, we use its
 * listing; otherwise we fall back to `git ls-files` (tracked files only),
 * which keeps virtual-FS adapters working without a full walk.
 */
async function discoverFiles(opts: HarvestOptions, fs: FsAdapter): Promise<string[]> {
  if (opts.files) return opts.files;
  if (fs.listFiles) {
    const listed = await fs.listFiles("");
    if (listed.length > 0) return listed;
  }
  if (opts.git) {
    const out = await opts.git.run(["ls-files", "-z"]);
    return out.split("\0").filter((f) => f !== "");
  }
  return [];
}

/**
 * Run the full harvest pipeline and return the joined, ranked result.
 */
export async function harvest(opts: HarvestOptions): Promise<HarvestResult> {
  const now = opts.now ?? new Date();
  const kinds =
    opts.kinds && opts.kinds.length > 0 ? opts.kinds : DEFAULT_MARKER_KINDS;

  const fs = opts.fs ?? createNodeFsAdapter(opts.repoRoot);
  const git = opts.git ?? createExecGitAdapter(opts.repoRoot);

  const blame = new BlameAdapter(git);
  const churn = new ChurnAdapter(git);
  const deps = new DepsAdapter(fs);

  // 1. Parse markers from every file.
  const files = await discoverFiles(opts, fs);
  const parseOpts: ParseOptions = { kinds, maxContinuationLines: opts.maxContinuationLines };
  const records: MarkerRecord[] = [];
  for (const file of files) {
    const content = await fs.readFile(file);
    if (content === null) continue;
    for (const marker of parseMarkers(file, content, parseOpts)) {
      records.push({ marker });
    }
  }

  // 2-4. Join blame, churn and deps per marker (grouped per file to keep
  // git/fs calls proportional to files, not markers).
  const churnOpts: ChurnOptions = { windowDays: opts.windowDays, now };
  const byFile = new Map<string, MarkerRecord[]>();
  for (const record of records) {
    const list = byFile.get(record.marker.file);
    if (list) list.push(record);
    else byFile.set(record.marker.file, [record]);
  }

  for (const [file, fileRecords] of byFile) {
    const [blameLines, fileChurn, fileDeps] = await Promise.all([
      blame.blameFile(file).catch(() => []),
      churn.fileChurn(file, churnOpts).catch(() => undefined),
      deps.fileDeps(file).catch(() => undefined)
    ]);
    for (const record of fileRecords) {
      const line = blameLines.find((l) => l.line === record.marker.line);
      if (line) record.blame = toBlameInfo(line, now);
      if (fileChurn) record.churn = fileChurn;
      if (fileDeps) record.deps = fileDeps;
    }
  }

  // 5. Score and rank deterministically.
  let ranked = rankMarkers(records, { weights: opts.weights, now });

  // 6. Optional baseline/diff mode: keep only new or newly orphaned markers.
  let baseline: BaselineInfo | undefined;
  if (opts.since) {
    const diff = await diffAgainstBaseline(git, files, ranked, {
      since: opts.since,
      kinds: kinds,
      maxContinuationLines: opts.maxContinuationLines
    });
    const kept = [...diff.newMarkers, ...diff.newlyOrphaned];
    // Re-rank the filtered set so ranks are contiguous 1..N.
    ranked = rankMarkers(kept, { weights: opts.weights, now });
    baseline = {
      ref: diff.ref,
      commit: diff.commit,
      newMarkers: diff.newMarkers.length,
      newlyOrphaned: diff.newlyOrphaned.length
    };
  }

  return {
    version: CORE_VERSION,
    generatedAt: now.toISOString(),
    repoRoot: opts.repoRoot,
    markers: ranked,
    summary: summarize(ranked),
    ...(baseline ? { baseline } : {})
  };
}

/** Aggregate summary over ranked records. */
function summarize(records: readonly MarkerRecord[]): HarvestResult["summary"] {
  const byKind: Record<string, number> = {};
  const byOwner: Record<string, number> = {};
  let maxRisk = 0;
  for (const record of records) {
    byKind[record.marker.kind] = (byKind[record.marker.kind] ?? 0) + 1;
    const owner = record.marker.owner ?? "";
    byOwner[owner] = (byOwner[owner] ?? 0) + 1;
    if (record.risk && record.risk.score > maxRisk) maxRisk = record.risk.score;
  }
  return {
    totalMarkers: records.length,
    byKind,
    byOwner,
    maxRisk
  };
}