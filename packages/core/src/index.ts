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
  DiskCache,
  createNodeCacheFs,
  CACHE_FORMAT_VERSION,
  CACHE_FILE_NAME,
  serializeWindowStats,
  deserializeWindowStats,
  type CacheFs,
  type CacheDocument,
  type CachedFileEntry,
  type CachedChurnWindow,
  type SerializedWindowStats,
  type DiskCacheOptions
} from "./cache.js";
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
export { harvest, type HarvestOptions } from "./harvest.js";
export {
  diffAgainstBaseline,
  type BaselineOptions,
  type BaselineDiff
} from "./baseline.js";
export { HARVEST_RESULT_SCHEMA, writeSchemaFile } from "./schema.js";
export {
  render,
  renderMarkdown,
  renderJson,
  renderSarif,
  renderIssueBody,
  renderPrBody,
  sarifLevelFor,
  type RenderFormat,
  type RenderOptions,
  type SarifLevel
} from "./render.js";