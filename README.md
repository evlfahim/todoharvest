# TodoHarvest

Local-first harvester that finds every TODO/FIXME/HACK in a repo, joins each
marker to its git blame author, age, file churn and reverse-dependency blast
radius, ranks them by real risk, and emits a ready-to-paste GitHub issue or PR
body instead of a flat list.

See `SENTRY-PLAN.md` for the full plan.

## Status

Step 13 of 14 complete: the core engine (parser, blame/churn/deps joins, risk
ranking, `harvest()` orchestrator, baseline diff, renderers), the `harvest`
CLI, the on-disk cache (`cacheDir` option + `DiskCache`), and the VS Code
extension shell (tree view, code lens, "Copy GitHub issue body") are
implemented. Final docs pass lands in step 14.

## VS Code extension

`packages/vscode` is a thin shell over the core — the core never imports
`vscode`, and the shell only wires the API:

- **Tree view** ("TodoHarvest" activity bar): files with markers, each
  expanding to its ranked markers with risk, owner and blame tooltip.
- **Code lens**: a `⚠ TODO risk 72 — @ada — 3 importers` lens above every
  marker line; clicking opens the marker.
- **Commands**: `TodoHarvest: Refresh harvest`,
  `TodoHarvest: Copy GitHub issue body for marker` (renders the core's
  issue body via `renderIssueBody()` and copies it to the clipboard).

Build it with `npm run -w packages/vscode build` (esbuild bundle, `vscode`
externalized). The headless harness in `packages/vscode/test/extension.test.ts`
exercises the providers with a mock vscode API and calls `harvest()` directly
over a fixture repo — no VS Code launch required.

## Core usage

```ts
import { harvest } from "@todoharvest/core";

const result = await harvest({ repoRoot: "/path/to/repo" });
// result.markers: every marker joined with blame, churn, deps and a ranked
// risk score; result.summary: totals by kind/owner and the max risk.
```

Options: `kinds`, `weights`, `windowDays`, `now`, `files`, and injectable
`fs`/`git` adapters (defaults: node fs + `git` CLI).

### On-disk cache

Pass `cacheDir: <path>` to persist per-file blame/churn/deps context (keyed by
git blob hash) and the repo-wide churn window (keyed by HEAD) to disk. Warm
re-runs on an unchanged repo skip every `git blame`/`git log` invocation:

```ts
const result = await harvest({ repoRoot: "/path/to/repo", cacheDir: ".harvest-cache" });
```

Editing a file invalidates only that file's entry; a new commit invalidates
the churn window. The cache file is written atomically and a corrupt or
version-mismatched cache is silently ignored. The `DiskCache` class is also
exported for direct use with an injectable `CacheFs`.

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

### Output renderers

`render(result, format, opts?)` turns a `HarvestResult` into a paste-ready
document. All renderers are pure functions and never embed the absolute
repo path, so output is reproducible:

| Format | Function | Output |
| --- | --- | --- |
| `"md"` | `renderMarkdown` | Ranked Markdown report: summary table + per-marker blame/churn/blast/risk detail |
| `"json"` | `renderJson` | Pretty-printed result JSON (repoRoot stripped) |
| `"sarif"` | `renderSarif` | SARIF-lite (SARIF 2.1.0 subset): one rule per kind, one result per marker, level from risk (≥70 error, ≥40 warning, else note) |
| `"issue"` | `renderIssueBody` | GitHub issue body for the top marker: risk, blast radius, repro steps, suggested fix |
| `"pr"` | `renderPrBody` | GitHub PR body with a checkbox checklist over the markers |

```ts
import { harvest, render } from "@todoharvest/core";
const result = await harvest({ repoRoot: "." });
console.log(render(result, "issue"));          // paste into a new GitHub issue
console.log(render(result, "pr", { top: 10 })); // checklist PR for the top 10
```

Golden files for every format live in `packages/core/test/golden/`;
regenerate with `REGEN_GOLDEN=1 npx vitest run packages/core/test/render.test.ts`.

## CLI

The `harvest` command wraps the core engine (build first with `npm run build`):

```sh
node packages/cli/bin/harvest.mjs [dir] [options]
# or, after `npm link` inside packages/cli: harvest [dir] [options]
```

| Flag | Meaning |
| --- | --- |
| `--format <md\|json\|sarif\|issue\|pr>` | Output format (default: `md`) |
| `--top <n>` | Limit output to the top N markers by risk |
| `--out <file>` | Write output to a file instead of stdout |
| `--fail-over <n>` | Exit 1 when the max risk score exceeds `n` (CI gate on risk, not marker count) |
| `--gh-dry-run` | Print shell-quoted `gh issue create` commands (never executes them; no tokens, works offline) |
| `--since <ref>` | Baseline/diff mode: report only markers new since this git ref |
| `--kinds <list>` | Comma-separated marker kinds (default: TODO,FIXME,HACK,XXX,BUG,NOTE) |
| `--window-days <n>` | Churn window length in days (default: 90) |

Exit codes: `0` success, `1` risk threshold exceeded (`--fail-over`),
`2` usage error or runtime error (e.g. the directory is not a git repo).

```sh
# Ranked Markdown report for the current repo
node packages/cli/bin/harvest.mjs --format md .

# CI gate: fail the build when any marker scores above 70
node packages/cli/bin/harvest.mjs --fail-over 70 --format sarif --out harvest.sarif .

# Print ready-to-paste `gh issue create` commands for the top 5 markers
node packages/cli/bin/harvest.mjs --gh-dry-run --top 5 .
```

## Layout

npm workspaces monorepo (TypeScript, ESM, Node 20+):

- `packages/core` — zero runtime dependencies. Pure harvest engine with
  injectable `GitAdapter`/`FsAdapter`; exposes `harvest(opts): Promise<HarvestResult>`.
- `packages/cli` — `harvest` command (commander). `src/index.ts` exports
  `runCli(argv, io)` returning the exit code; `bin/harvest.mjs` is a thin shim.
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

Smoke-test the CLI:

```sh
node packages/cli/bin/harvest.mjs --format md .
```

## Tests

Vitest picks up `packages/*/test/**/*.test.ts`. Git-dependent tests use a
generated throwaway fixture repo in the OS temp folder (fixture builder lands
in step 3). CLI tests (`packages/cli/test/cli.test.ts`) cover every format,
`--top`, `--out`, `--fail-over` exit codes, `--gh-dry-run`, `--kinds` and
usage errors.