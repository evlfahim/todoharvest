# TodoHarvest

Local-first harvester that finds every TODO/FIXME/HACK in a repo, joins each
marker to its git blame author, age, file churn and reverse-dependency blast
radius, ranks them by real risk, and emits a ready-to-paste GitHub issue or PR
body instead of a flat list.

See `SENTRY-PLAN.md` for the full plan.

## Status

Step 8 of 14 complete: the core engine is fully implemented — marker parser,
git blame join, churn window, import-graph blast radius, deterministic risk
ranking, and the `harvest()` orchestrator joining them all into a
`HarvestResult`. Renderers, CLI, cache, VS Code wiring and docs land in later
steps.

## Core usage

```ts
import { harvest } from "@todoharvest/core";

const result = await harvest({ repoRoot: "/path/to/repo" });
// result.markers: every marker joined with blame, churn, deps and a ranked
// risk score; result.summary: totals by kind/owner and the max risk.
```

Options: `kinds`, `weights`, `windowDays`, `now`, `files`, and injectable
`fs`/`git` adapters (defaults: node fs + `git` CLI).

### Baseline/diff mode

Pass `since: <git-ref>` to report only markers that are **new** since that
ref or **newly orphaned** (existed with an `@owner`, lost it since) — ideal
for CI gates:

```ts
const result = await harvest({ repoRoot: "/path/to/repo", since: "origin/main" });
// result.markers: only new/newly-orphaned markers, re-ranked 1..N
// result.baseline: { ref, commit, newMarkers, newlyOrphaned }
```

The baseline scan reads file contents at the ref via `git show <ref>:<path>`
(no checkout needed). The exported `HARVEST_RESULT_SCHEMA` (JSON Schema
draft 2020-12) and `writeSchemaFile()` describe/emit the result format.

## Layout

npm workspaces monorepo (TypeScript, ESM, Node 20+):

- `packages/core` — zero runtime dependencies. Pure harvest engine with
  injectable `GitAdapter`/`FsAdapter`; exposes `harvest(opts): Promise<HarvestResult>`.
- `packages/cli` — `harvest` command (commander).
- `packages/vscode` — thin VS Code extension shell over the core (esbuild bundle).

## Requirements

- Node 20+ and npm
- `git` on PATH (the only external requirement)

## Run

```sh
npm install          # install all workspaces
npm run build        # tsc -b for core/cli, esbuild for vscode
npm test             # vitest run (root script)
npm run lint         # eslint (flat config)
```

Smoke-test the CLI shim:

```sh
node packages/cli/bin/harvest.mjs
```

## Tests

Vitest picks up `packages/*/test/**/*.test.ts`. Git-dependent tests use a
generated throwaway fixture repo in the OS temp folder (fixture builder lands
in step 3).