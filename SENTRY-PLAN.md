# TodoHarvest

> A local-first harvester that finds every TODO/FIXME/HACK in a repo, joins each marker to its git blame author, age, file churn and reverse-dependency blast radius, ranks them by real risk, and emits a ready-to-paste GitHub issue or PR body instead of a flat list.

Task: TodoHarvest: local-first TODO/FIXME/HACK harvester that joins every marker to git blame, age, files touched and recent churn around it, ranks by blast radius and ends in a one-click issue or PR body; better than TODO Tree by ranking risk and ending in an action instead of a flat list, later a VS Code plugin #devtools #vscode #web _(idea from Jarvis)_

## Why it is better than what exists
- TODO Tree (flat list, no ranking, no git context, no action)
- todo-comments / eslint TODO linters (only count or fail, no risk model)
- grep + git log ad-hoc audits (no join, no reproducibility)
- GitHub code-scanning TODO alerts (cloud-only, no blast radius)
- SonarQube technical-debt dashboard (paid, not local-first)

## Features
- Marker parser for TODO/FIXME/HACK/XXX/BUG/NOTE with @owner, #ticket refs, !priority and multi-line continuation blocks
- git blame --line-porcelain join per marker: author, commit date, marker age in days, commit message, blob-hash cache so re-runs are fast
- Per-file churn window (commits/90d, contributors, last-touched, lines-added slope) plus repo-wide hotness percentile
- Reverse-dependency blast radius: import graph scan (TS/JS/Python) counting direct + transitive importers and whether the file is an entry point
- Deterministic risk score = f(marker kind, age, file churn, importer count, ownership concentration, recency of the surrounding hunk) with explicit weights in config and stable tie-breaking
- Baseline/diff mode (--since <ref>) reporting only newly introduced or newly orphaned markers, ideal for CI gates
- Owner view: markers grouped by blame author with 'your oldest unowned HACK' summaries
- One-click outputs: GitHub issue body (title, repro, blast radius, suggested fix), PR body with a checkbox checklist, Markdown report, JSON, and SARIF-lite
- Dry-run `gh issue create` command emission — no API tokens, no paid services, works offline
- CI threshold exit codes (--fail-over 70) so risk, not marker count, gates the build
- Zero-dependency core library returning plain JSON, so the same engine powers CLI, VS Code extension, GitHub Action or a web worker

## Stack
TypeScript/Node 20 (ESM), npm workspaces monorepo: packages/core (zero runtime deps, pure logic + injected Git/Fs adapters), packages/cli (commander), packages/vscode (esbuild). Tests: vitest with a generated throwaway git fixture repo. Only external requirement is the git CLI.

## Becoming a plugin
Core is a standalone npm package with no `vscode` import: it exposes `harvest(opts): Promise<HarvestResult>` plus injectable `GitAdapter`/`FsAdapter` interfaces and returns plain JSON. The VS Code extension is a thin shell that constructs adapters from `workspaceRoot`, renders a tree view + code lens from the JSON, and adds a 'Copy issue body' command — so the same core can be wrapped as a CLI, a GitHub Action, or a browser worker via a fetch-based git shim.

## Steps
- [x] 1. Scaffold the npm-workspaces monorepo (packages/core, packages/cli, packages/vscode) with TypeScript, vitest, eslint and an `npm test` root script; commit and verify with `npx vitest run --passWithNoTests`.
- [ ] 2. Define core types (Marker, BlameInfo, ChurnInfo, RiskScore, HarvestResult) and implement the marker parser with owner/ticket/priority extraction; verify with `npx vitest run packages/core/test/parser.test.ts`.
- [ ] 3. Add a git fixture builder that creates a temp repo with scripted commits, authors and dates, reused by every git test; verify with `npx vitest run packages/core/test/fixture.test.ts`.
- [ ] 4. Implement the blame adapter (`git blame --line-porcelain`, author/date/commit extraction, blob-hash cache) behind a GitAdapter interface; verify with `npx vitest run packages/core/test/blame.test.ts`.
- [ ] 5. Implement the churn adapter (`git log --since`, per-file commit counts, contributors, last-touched, hotness percentile); verify with `npx vitest run packages/core/test/churn.test.ts`.
- [ ] 6. Implement the import-graph scanner (TS/JS/Python) producing direct and transitive importer counts and entry-point detection; verify with `npx vitest run packages/core/test/deps.test.ts`.
- [ ] 7. Implement the weighted risk scorer with normalization and deterministic tie-break, plus a test asserting the synthetic hottest marker's score exceeds a threshold and that ordering is stable across runs; verify with `npx vitest run packages/core/test/risk.test.ts`.
- [ ] 8. Implement the `harvest()` orchestrator joining markers + blame + churn + deps into HarvestResult; verify with a snapshot test on the fixture repo via `npx vitest run packages/core/test/harvest.test.ts`.
- [ ] 9. Add baseline/diff mode (`--since <ref>`) that reports only new or newly orphaned markers, and export a JSON schema for the result; verify with `npx vitest run packages/core/test/baseline.test.ts`.
- [ ] 10. Implement renderers for Markdown report, JSON, SARIF-lite, GitHub issue body and PR body with checklist; verify against golden files with `npx vitest run packages/core/test/render.test.ts`.
- [ ] 11. Build the CLI (`harvest`, `--format`, `--top`, `--out`, `--fail-over`, `--gh-dry-run`) on top of the core; verify by running it on the fixture repo and diffing output with `node packages/cli/bin/harvest.mjs --format md`.
- [ ] 12. Add the on-disk cache and a performance test on a 200-file synthetic repo asserting a warm re-run finishes under the time budget; verify with `npx vitest run packages/core/test/cache.test.ts`.
- [ ] 13. Scaffold the VS Code extension as a thin shell over the core (tree view, code lens, 'Copy issue body' command) with no `vscode` import in core; verify with `npm run -w packages/vscode build` and a headless harness calling `harvest()` directly.
- [ ] 14. Write the README (install, run, config weights, CI gating, and a step-by-step 'wrap the core as a plugin' section), then run the full suite, delete scratch fixtures and confirm docs are complete with `npm test && node scripts/check-docs.mjs`.
