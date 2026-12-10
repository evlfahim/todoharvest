# TodoHarvest

Find every TODO/FIXME/HACK in a repo, join each marker to its git blame, rank it by real risk, and end in a ready-to-paste GitHub issue or PR body — not a flat list.

Local-first, zero runtime dependencies, works offline. The only external requirement is the `git` CLI.

## Why TodoHarvest

| Tool | Risk ranking | Git blame join | Blast radius | Ends in an action | Local-first |
| --- | --- | --- | --- | --- | --- |
| **TodoHarvest** | ✅ deterministic 0..100 | ✅ author, age, churn | ✅ direct + transitive importers | ✅ issue/PR body, `gh` dry-run | ✅ offline, no tokens |
| TODO Tree | ❌ flat list | ❌ | ❌ | ❌ | ✅ |
| todo-comments / eslint TODO linters | ❌ count or fail only | ❌ | ❌ | ❌ | ✅ |
| grep + git log ad-hoc audits | ❌ | ⚠️ manual | ❌ | ❌ | ✅ |
| GitHub code-scanning TODO alerts | ❌ | ❌ | ❌ | ⚠️ alerts only | ❌ cloud-only |
| SonarQube technical-debt dashboard | ✅ | ⚠️ partial | ⚠️ partial | ❌ dashboard | ❌ paid |

## Features

- **Marker parser** for TODO/FIXME/HACK/XXX/BUG/NOTE with `@owner`, `#ticket` refs, `!priority` and multi-line continuation blocks.
- **Git blame join** (`git blame --line-porcelain`): author, commit date, marker age in days, commit message, with a blob-hash cache so re-runs are fast.
- **Churn window** per file: commits/90d, contributors, last-touched, lines-added slope, plus a repo-wide hotness percentile.
- **Reverse-dependency blast radius**: import-graph scan (TS/JS/Python) counting direct + transitive importers and flagging entry points.
- **Deterministic risk score** = f(marker kind, age, file churn, importer count, ownership concentration, hunk recency) with explicit, configurable weights and stable tie-breaking.
- **Baseline/diff mode** (`--since <ref>`): report only newly introduced or newly orphaned markers — ideal for CI gates.
- **Owner view**: markers grouped by blame author with "your oldest unowned HACK" summaries.
- **One-click outputs**: GitHub issue body, PR body with a checkbox checklist, Markdown report, JSON, and SARIF-lite.
- **Dry-run `gh issue create`** command emission — no API tokens, no paid services, works offline.
- **CI threshold exit codes** (`--fail-over 70`): risk, not marker count, gates the build.
- **Zero-dependency core** returning plain JSON, so the same engine powers the CLI, the VS Code extension, a GitHub Action or a web worker.

## Requirements

- Node 20+ and npm
- `git` on PATH (the only external requirement)

## Install & run

```sh
npm install          # install all workspaces
npm run build        # tsc -b for core/cli, esbuild for vscode
npm test             # vitest run (root script)
npm run lint         # eslint (flat config)
```

Smoke-test the CLI on this repo:

```sh
node packages/cli/bin/harvest.mjs --format md .
```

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

## Core usage

```ts
import { harvest } from "@todoharvest/core";

const result = await harvest({ repoRoot: "/path/to/repo" });
// result.markers: every marker joined with blame, churn, deps and a ranked
// risk score; result.summary: totals by kind/owner and the max risk.
```

Options: `kinds`, `weights`, `windowDays`, `now`, `files`, `since`, `cacheDir`,
and injectable `fs`/`git` adapters (defaults: node fs + `git` CLI).

### Risk model & config weights

Every marker gets a deterministic 0..100 score built from six normalized
components (each 0..1) multiplied by explicit weights. The defaults sum to 100:

| Component | Weight | What it measures |
| --- | --- | --- |
| `kind` | 20 | Marker severity: HACK/XXX/BUG = 1.0, FIXME = 0.7, TODO = 0.4, NOTE = 0.1 |
| `age` | 15 | Blame age in days, saturating at 365 days |
| `churn` | 20 | Repo-wide hotness percentile of the file (0..100) |
| `blast` | 25 | Log-scaled direct + transitive importer count (entry points saturate at 1) |
| `ownership` | 10 | Unowned = 1.0; owner matches blame = 0.1; owner disagrees = 0.4 |
| `recency` | 10 | How recently the file was touched (linear over a 90-day window) |

Tune them by passing `weights` to `harvest()` (or `DEFAULT_RISK_WEIGHTS` from
the core to start from):

```ts
import { harvest, DEFAULT_RISK_WEIGHTS } from "@todoharvest/core";

const result = await harvest({
  repoRoot: ".",
  weights: { ...DEFAULT_RISK_WEIGHTS, blast: 40, kind: 10 }
});
```

Ranking is fully deterministic: score desc, then file, line, column, kind and
text asc — identical inputs always produce identical ranks.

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

## CI gating

Gate the build on risk, not marker count:

```yaml
# .github/workflows/todo-gate.yml
- run: npm ci && npm run build
- name: TodoHarvest risk gate
  run: node packages/cli/bin/harvest.mjs --fail-over 70 --format sarif --out harvest.sarif .
- name: Only new markers since the base ref
  run: node packages/cli/bin/harvest.mjs --since origin/main --fail-over 70 --format json .
```

`--fail-over 70` exits 1 when any marker scores above 70. Combine with
`--since <ref>` in pull-request builds so only newly introduced or newly
orphaned markers can fail the gate. `--gh-dry-run` prints the exact
`gh issue create` commands for triage without ever calling the API.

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

## Wrapping the core as a plugin

The core is a standalone package with **zero runtime dependencies** and no
`vscode`/`node:fs`/`node:child_process` imports in the engine itself — all I/O
goes through two injectable adapters. That is what lets the same engine power
the CLI, the VS Code extension, a GitHub Action or a browser worker.

The two seams:

```ts
interface GitAdapter {
  /** Run `git <args...>` and resolve with stdout. */
  run(args: string[]): Promise<string>;
}

interface FsAdapter {
  /** Read a repo-relative file; `null` when missing/unreadable. */
  readFile(relPath: string): Promise<string | null>;
  /** Optional: list repo-relative files under a directory prefix. */
  listFiles?(dir?: string): Promise<string[]>;
}
```

Step-by-step recipe for a new host (GitHub Action, browser worker, web app):

1. **Install the core**: `npm i @todoharvest/core` (or link the workspace
   package). It returns plain JSON — no classes, no callbacks.
2. **Provide a `GitAdapter`.** On a machine with git (Action, Node host), use
   the built-in default: `createExecGitAdapter(repoRoot)`. In a browser or
   sandbox, implement `run(args)` yourself — e.g. map the handful of commands
   the engine issues (`blame --line-porcelain`, `log`, `ls-files`, `show`)
   onto isomorphic-git or a fetch-based API.
3. **Provide an `FsAdapter`.** Default: `createNodeFsAdapter(root)`. For a
   virtual FS, implement `readFile(relPath)` (return `null` for missing
   files) and optionally `listFiles(dir)`; without `listFiles` the engine
   falls back to `git ls-files`, so a git-only shim is enough.
4. **Call `harvest(opts)`** with your adapters plus any of `kinds`, `weights`,
   `windowDays`, `now`, `files`, `since`, `cacheDir`:

   ```ts
   import { harvest, render } from "@todoharvest/core";

   const result = await harvest({
     repoRoot: virtualRoot,
     fs: myVirtualFs,   // FsAdapter
     git: myGitShim,    // GitAdapter
     weights: { ...DEFAULT_RISK_WEIGHTS, blast: 40 }
   });
   ```

5. **Render or consume the JSON.** `render(result, "md" | "json" | "sarif" |
   "issue" | "pr")` for documents, or read `result.markers` / `result.summary`
   directly. `HARVEST_RESULT_SCHEMA` describes the shape for validation.
6. **Keep the host thin.** The VS Code extension (`packages/vscode/src/`) is
   the reference implementation: it constructs adapters from `workspaceRoot`,
   calls `harvest()`, and renders a tree view + code lens from the JSON. Copy
   that pattern — no engine logic should live in the host.

## Layout

npm workspaces monorepo (TypeScript, ESM, Node 20+):

- `packages/core` — zero runtime dependencies. Pure harvest engine with
  injectable `GitAdapter`/`FsAdapter`; exposes `harvest(opts): Promise<HarvestResult>`.
- `packages/cli` — `harvest` command (commander). `src/index.ts` exports
  `runCli(argv, io)` returning the exit code; `bin/harvest.mjs` is a thin shim.
- `packages/vscode` — thin VS Code extension shell over the core (esbuild bundle).

## Tests

Vitest picks up `packages/*/test/**/*.test.ts`. Git-dependent tests use a
generated throwaway fixture repo in the OS temp folder (created and deleted by
the fixture builder in `packages/core/test/helpers/fixture.ts` — nothing is
written inside the repo). CLI tests (`packages/cli/test/cli.test.ts`) cover
every format, `--top`, `--out`, `--fail-over` exit codes, `--gh-dry-run`,
`--kinds` and usage errors. Render tests compare against golden files in
`packages/core/test/golden/`.

```sh
npm test                                                    # full suite
npx vitest run packages/core/test/parser.test.ts            # single file
REGEN_GOLDEN=1 npx vitest run packages/core/test/render.test.ts  # refresh golden files
```