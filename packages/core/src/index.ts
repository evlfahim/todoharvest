/**
 * @todoharvest/core — zero runtime dependencies.
 *
 * The harvest engine lives here; CLI, VS Code extension, GitHub Action and
 * browser workers all consume this package through `harvest(opts)`.
 *
 * Step 2 of the build: core types + marker parser. Blame/churn/deps/risk/
 * harvest orchestration land in later steps.
 */

export const CORE_VERSION = "0.1.0";

export * from "./types.js";
export { parseMarkers, type ParseOptions } from "./parser.js";
export {
  type GitAdapter,
  createExecGitAdapter
} from "./git.js";
export {
  BlameAdapter,
  parsePorcelain,
  toBlameInfo,
  type PorcelainLine,
  type FileBlameCache
} from "./blame.js";
export {
  ChurnAdapter,
  DEFAULT_WINDOW_DAYS,
  parseLogNumstat,
  parseLastTouched,
  computeHotnessPercentiles,
  normalizeNumstatPath,
  type ChurnOptions,
  type WindowStats
} from "./churn.js";
export { type FsAdapter, createNodeFsAdapter } from "./fs.js";
export {
  DEFAULT_RISK_WEIGHTS,
  AGE_SATURATION_DAYS,
  BLAST_SATURATION_IMPORTERS,
  RECENCY_WINDOW_DAYS,
  kindComponent,
  ageComponent,
  churnComponent,
  blastComponent,
  ownershipComponent,
  recencyComponent,
  scoreMarkerRecord,
  rankMarkers,
  type RiskWeights,
  type ScoreOptions,
  type RankOptions
} from "./risk.js";
export {
  DepsAdapter,
  buildImportGraph,
  buildDepsIndex,
  depsInfoFor,
  isEntryPoint,
  extractImportSpecs,
  candidateTargets,
  resolveRelativeSpec,
  SCANNABLE_EXTENSIONS,
  ENTRY_POINT_NAMES
} from "./deps.js";

/** Placeholder marker so the package has a real, typed public surface. */
export interface HarvestOptions {
  /** Absolute path to the repository root to scan. */
  repoRoot: string;
  /** Marker kinds to look for. Defaults to TODO/FIXME/HACK/XXX/BUG/NOTE. */
  kinds?: string[];
}

export async function harvest(_opts: HarvestOptions): Promise<never> {
  throw new Error("harvest() is not implemented yet — see SENTRY-PLAN.md step 8");
}