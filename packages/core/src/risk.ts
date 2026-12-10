/**
 * Weighted risk scorer.
 *
 * Deterministic risk model: every marker gets a 0..100 score built from six
 * normalized components (each 0..1), each multiplied by an explicit weight:
 *
 *   score = kind      * w.kind      (marker severity: HACK/XXX/BUG > FIXME > TODO > NOTE)
 *         + age       * w.age       (saturation: older markers are more likely stale debt)
 *         + churn     * w.churn     (repo-wide hotness percentile of the file)
 *         + blast     * w.blast     (log-scaled reverse-dependency importer count)
 *         + ownership * w.ownership (unowned markers are riskier than owned ones)
 *         + recency   * w.recency   (recently touched files carry fresher risk)
 *
 * Missing context (no blame/churn/deps data) contributes 0 for that component,
 * so a bare marker still scores on kind + age + ownership alone.
 *
 * Ranking is fully deterministic: score desc, then file asc, line asc,
 * column asc, kind asc, text asc — so identical inputs always produce
 * identical ranks, across runs and across input orderings.
 */

import type {
  BlameInfo,
  ChurnInfo,
  DepsInfo,
  Marker,
  MarkerKind,
  MarkerRecord,
  RiskScore
} from "./types.js";

/** Explicit per-component weights. Defaults sum to 100. */
export interface RiskWeights {
  /** Weight for the marker-kind component. */
  kind: number;
  /** Weight for the marker-age component. */
  age: number;
  /** Weight for the file-churn (hotness) component. */
  churn: number;
  /** Weight for the blast-radius (importer count) component. */
  blast: number;
  /** Weight for the ownership component. */
  ownership: number;
  /** Weight for the surrounding-hunk recency component. */
  recency: number;
}

/** Default weights; they sum to 100 so the score stays on a 0..100 scale. */
export const DEFAULT_RISK_WEIGHTS: RiskWeights = {
  kind: 20,
  age: 15,
  churn: 20,
  blast: 25,
  ownership: 10,
  recency: 10
};

/** Age (in days) at which the age component saturates at 1. */
export const AGE_SATURATION_DAYS = 365;

/** Importer count at which the blast component saturates at 1. */
export const BLAST_SATURATION_IMPORTERS = 20;

/** Recency window (in days) for the surrounding-hunk component. */
export const RECENCY_WINDOW_DAYS = 90;

const MS_PER_DAY = 86_400_000;

/** Severity of each marker kind, normalized to 0..1. */
const KIND_SEVERITY: Record<MarkerKind, number> = {
  HACK: 1,
  XXX: 1,
  BUG: 1,
  FIXME: 0.7,
  TODO: 0.4,
  NOTE: 0.1
};

/** Kind component: severity of the marker keyword. */
export function kindComponent(kind: MarkerKind): number {
  return KIND_SEVERITY[kind] ?? 0.4;
}

/** Age component: linear saturation at AGE_SATURATION_DAYS. */
export function ageComponent(ageDays: number | undefined): number {
  if (ageDays === undefined || ageDays <= 0) return 0;
  return Math.min(ageDays / AGE_SATURATION_DAYS, 1);
}

/** Churn component: repo-wide hotness percentile (0..100) normalized to 0..1. */
export function churnComponent(churn: ChurnInfo | undefined): number {
  if (!churn) return 0;
  return Math.min(Math.max(churn.hotnessPercentile, 0), 100) / 100;
}

/**
 * Blast component: log-scaled importer count. Entry points saturate at 1;
 * otherwise log10(1 + importers) / log10(1 + BLAST_SATURATION_IMPORTERS).
 */
export function blastComponent(deps: DepsInfo | undefined): number {
  if (!deps) return 0;
  if (deps.isEntryPoint) return 1;
  const importers = Math.max(0, deps.directImporters) + Math.max(0, deps.transitiveImporters);
  if (importers <= 0) return 0;
  const scaled =
    Math.log10(1 + importers) / Math.log10(1 + BLAST_SATURATION_IMPORTERS);
  return Math.min(scaled, 1);
}

/**
 * Ownership component: unowned markers are the most dangerous (nobody has
 * claimed the debt). An owned marker scores low; if the @owner disagrees with
 * the blame author, ownership is ambiguous and scores slightly higher.
 */
export function ownershipComponent(
  marker: Marker,
  blame: BlameInfo | undefined
): number {
  if (!marker.owner) return 1;
  if (!blame) return 0.5;
  return marker.owner === blame.author ? 0.1 : 0.4;
}

/**
 * Recency component: how recently the file was touched. A file touched today
 * scores 1; one untouched for RECENCY_WINDOW_DAYS or longer scores 0.
 */
export function recencyComponent(
  churn: ChurnInfo | undefined,
  now: Date
): number {
  if (!churn || churn.lastTouched === "") return 0;
  const touchedMs = Date.parse(churn.lastTouched);
  if (Number.isNaN(touchedMs)) return 0;
  const daysSince = (now.getTime() - touchedMs) / MS_PER_DAY;
  if (daysSince <= 0) return 1;
  return Math.max(1 - daysSince / RECENCY_WINDOW_DAYS, 0);
}

/** Options for scoring a single marker record. */
export interface ScoreOptions {
  /** Explicit weights; defaults to DEFAULT_RISK_WEIGHTS. */
  weights?: RiskWeights;
  /** Reference "now" for the recency component. Defaults to the current time. */
  now?: Date;
}

/** Round to 1 decimal so JSON output stays stable. */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Score a single marker record. Returns the RiskScore without a rank; use
 * `rankMarkers` to assign ranks across a set of records.
 */
export function scoreMarkerRecord(
  record: MarkerRecord,
  opts: ScoreOptions = {}
): RiskScore {
  const weights = opts.weights ?? DEFAULT_RISK_WEIGHTS;
  const now = opts.now ?? new Date();
  const { marker, blame, churn, deps } = record;

  const components: Record<string, number> = {
    kind: kindComponent(marker.kind),
    age: ageComponent(blame?.ageDays),
    churn: churnComponent(churn),
    blast: blastComponent(deps),
    ownership: ownershipComponent(marker, blame),
    recency: recencyComponent(churn, now)
  };

  let total = 0;
  for (const key of Object.keys(weights) as (keyof RiskWeights)[]) {
    total += (components[key] ?? 0) * weights[key];
  }

  return {
    score: round1(Math.min(Math.max(total, 0), 100)),
    breakdown: components,
    rank: 0 // assigned by rankMarkers
  };
}

/** Stable comparison key for tie-breaking: file, line, column, kind, text. */
function tieBreakCompare(a: MarkerRecord, b: MarkerRecord): number {
  if (a.marker.file !== b.marker.file) return a.marker.file < b.marker.file ? -1 : 1;
  if (a.marker.line !== b.marker.line) return a.marker.line - b.marker.line;
  if (a.marker.column !== b.marker.column) return a.marker.column - b.marker.column;
  if (a.marker.kind !== b.marker.kind) return a.marker.kind < b.marker.kind ? -1 : 1;
  if (a.marker.text !== b.marker.text) return a.marker.text < b.marker.text ? -1 : 1;
  return 0;
}

/** Options for ranking a set of marker records. */
export interface RankOptions extends ScoreOptions {
  /**
   * Mutate the input records in place (setting `record.risk`) instead of
   * returning copies. Defaults to false.
   */
  inPlace?: boolean;
}

/**
 * Score and rank a set of marker records. Highest score gets rank 1; ties are
 * broken deterministically by file, line, column, kind and text, so the
 * ordering is stable across runs and independent of input order.
 */
export function rankMarkers(
  records: readonly MarkerRecord[],
  opts: RankOptions = {}
): MarkerRecord[] {
  if (opts.inPlace) {
    const arr = records as MarkerRecord[];
    for (const record of arr) record.risk = scoreMarkerRecord(record, opts);
    arr.sort((a, b) => {
      const sa = a.risk!.score;
      const sb = b.risk!.score;
      if (sa !== sb) return sb - sa;
      return tieBreakCompare(a, b);
    });
    arr.forEach((record, index) => {
      record.risk!.rank = index + 1;
    });
    return arr;
  }

  const scored: MarkerRecord[] = records.map((record) => ({
    ...record,
    risk: scoreMarkerRecord(record, opts)
  }));

  scored.sort((a, b) => {
    const sa = a.risk!.score;
    const sb = b.risk!.score;
    if (sa !== sb) return sb - sa;
    return tieBreakCompare(a, b);
  });

  scored.forEach((record, index) => {
    record.risk!.rank = index + 1;
  });

  return scored;
}