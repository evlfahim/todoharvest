/**
 * @todoharvest/core — zero runtime dependencies.
 *
 * The harvest engine lives here; CLI, VS Code extension, GitHub Action and
 * browser workers all consume this package through `harvest(opts)`.
 *
 * Step 1 of the build only scaffolds the workspace; the engine modules
 * (parser, blame, churn, deps, risk, harvest, renderers) land in later steps.
 */

export const CORE_VERSION = "0.1.0";

/** Placeholder marker so the package has a real, typed public surface. */
export interface HarvestOptions {
  /** Absolute path to the repository root to scan. */
  repoRoot: string;
  /** Marker kinds to look for. Defaults to TODO/FIXME/HACK/XXX/BUG/NOTE. */
  kinds?: string[];
}

export interface HarvestResult {
  version: string;
  markers: unknown[];
}

export async function harvest(_opts: HarvestOptions): Promise<HarvestResult> {
  throw new Error("harvest() is not implemented yet — see SENTRY-PLAN.md step 8");
}