/**
 * Core public types for @todoharvest/core.
 *
 * Everything here is plain JSON-serializable data so the same engine can be
 * consumed by the CLI, the VS Code extension, a GitHub Action or a web worker.
 */

/** Marker kinds recognized by the parser. Configurable via ParseOptions/HarvestOptions. */
export const DEFAULT_MARKER_KINDS = ["TODO", "FIXME", "HACK", "XXX", "BUG", "NOTE"] as const;

export type MarkerKind = (typeof DEFAULT_MARKER_KINDS)[number];

/** A single TODO/FIXME/HACK/... marker found in a source file. */
export interface Marker {
  /** Marker keyword, e.g. "TODO". */
  kind: MarkerKind;
  /** Repository-relative file path. */
  file: string;
  /** 1-based line number of the marker keyword. */
  line: number;
  /** 1-based column of the marker keyword. */
  column: number;
  /** Full marker text: first line after the keyword plus continuation lines. */
  text: string;
  /** Text following the marker keyword on its first line (leading ":" stripped). */
  comment: string;
  /** @owner handle extracted from the marker text, without the "@". */
  owner?: string;
  /** #ticket references extracted from the marker text (e.g. "123", "PROJ-456"). */
  tickets: string[];
  /** Priority extracted from "!1".."!5" or "!high"/"!medium"/"!low" (1 = highest). */
  priority?: number;
  /** Continuation lines belonging to this marker (comment lines below the first). */
  continuation: string[];
}

/** Git blame information joined onto a marker. */
export interface BlameInfo {
  /** Author name from `git blame --line-porcelain`. */
  author: string;
  /** Author email. */
  authorEmail: string;
  /** Full commit SHA that last touched the marker line. */
  commit: string;
  /** Commit date as ISO 8601 string. */
  date: string;
  /** Age of the marker in days at harvest time. */
  ageDays: number;
  /** Commit subject (first line of the commit message). */
  message: string;
}

/** Per-file churn window statistics. */
export interface ChurnInfo {
  /** Commits touching the file in the trailing 90-day window. */
  commits90d: number;
  /** Distinct contributors in the trailing 90-day window. */
  contributors90d: number;
  /** ISO 8601 date of the most recent commit touching the file. */
  lastTouched: string;
  /** Lines-added slope: added lines per day over the window. */
  linesAddedSlope: number;
  /** Repo-wide hotness percentile of this file's churn, 0..100. */
  hotnessPercentile: number;
}

/** Reverse-dependency blast radius for the file containing a marker. */
export interface DepsInfo {
  /** Files that directly import this file. */
  directImporters: number;
  /** Files that transitively import this file (excluding direct importers). */
  transitiveImporters: number;
  /** True when the file is an entry point (no importers needed to reach it). */
  isEntryPoint: boolean;
}

/** Deterministic risk score for a single marker. */
export interface RiskScore {
  /** Final risk score, 0..100. */
  score: number;
  /** Weighted component breakdown, keyed by component name (e.g. "kind", "age"). */
  breakdown: Record<string, number>;
  /** 1-based rank among all harvested markers (stable tie-breaking). */
  rank: number;
}

/** A marker joined with its blame/churn/deps/risk context. */
export interface MarkerRecord {
  marker: Marker;
  blame?: BlameInfo;
  churn?: ChurnInfo;
  deps?: DepsInfo;
  risk?: RiskScore;
}

/** Aggregate counts over a HarvestResult. */
export interface HarvestSummary {
  /** Total number of markers harvested. */
  totalMarkers: number;
  /** Marker count per kind. */
  byKind: Record<string, number>;
  /** Marker count per @owner (unowned markers grouped under ""). */
  byOwner: Record<string, number>;
  /** Highest risk score across all markers. */
  maxRisk: number;
}

/** Baseline/diff metadata, present when harvest() runs with `since`. */
export interface BaselineInfo {
  /** The git ref passed as `since` (e.g. "main~3" or a tag name). */
  ref: string;
  /** Full commit SHA the ref resolved to. */
  commit: string;
  /** Markers introduced after the baseline (not present at the ref). */
  newMarkers: number;
  /** Markers that existed at the baseline but lost their @owner since. */
  newlyOrphaned: number;
}

/** Top-level result of harvest(). */
export interface HarvestResult {
  /** Core engine version that produced this result. */
  version: string;
  /** ISO 8601 timestamp when the harvest ran. */
  generatedAt: string;
  /** Absolute path of the scanned repository root. */
  repoRoot: string;
  /** All markers, joined with blame/churn/deps/risk context. */
  markers: MarkerRecord[];
  /** Aggregate summary. */
  summary: HarvestSummary;
  /**
   * Baseline/diff metadata. Present only when harvest() was called with
   * `since`; in that mode `markers` contains only new or newly orphaned
   * markers.
   */
  baseline?: BaselineInfo;
}