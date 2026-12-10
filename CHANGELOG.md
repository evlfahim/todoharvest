# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

Initial release: a local-first, risk-ranked TODO/FIXME/HACK harvester that
joins every marker to git context and ends in a ready-to-paste action.

### Added

- **Marker parser** for TODO/FIXME/HACK/XXX/BUG/NOTE with `@owner`, `#ticket`
  references, `!priority` extraction and multi-line continuation blocks.
- **Git blame join** via `git blame --line-porcelain`: author, commit date,
  marker age in days, commit message, with a blob-hash-keyed on-disk cache
  (`cacheDir` option, atomic writes, corrupt-cache tolerance) so warm re-runs
  skip every git invocation.
- **Churn adapter**: per-file commits/90d, contributors, last-touched and
  lines-added slope, plus a repo-wide hotness percentile.
- **Import-graph scanner** (TS/JS/Python) computing direct + transitive
  importer counts and entry-point detection for reverse-dependency blast radius.
- **Deterministic risk scorer**: 0..100 score from six weighted components
  (kind, age, churn, blast, ownership, recency) with configurable weights
  (`DEFAULT_RISK_WEIGHTS`) and stable tie-breaking.
- **`harvest()` orchestrator** joining markers + blame + churn + deps into a
  plain-JSON `HarvestResult`, with injectable `GitAdapter`/`FsAdapter` and zero
  runtime dependencies.
- **Baseline/diff mode** (`since` option / `--since <ref>`): reports only
  newly introduced or newly orphaned markers, read via `git show <ref>:<path>`
  without a checkout; exported `HARVEST_RESULT_SCHEMA` (JSON Schema
  draft 2020-12) and `writeSchemaFile()`.
- **Renderers**: Markdown report (`renderMarkdown`), JSON (`renderJson`),
  SARIF-lite (`renderSarif`), GitHub issue body (`renderIssueBody`) and PR
  body with checkbox checklist (`renderPrBody`), all golden-file tested.
- **CLI** (`packages/cli`): `harvest [dir]` with `--format`, `--top`, `--out`,
  `--fail-over`, `--gh-dry-run`, `--since`, `--kinds` and `--window-days`;
  exit codes 0/1/2 for success, risk-gate failure and usage/runtime errors.
- **Dry-run `gh issue create` emission** — shell-quoted commands, no API
  tokens, works offline.
- **CI gating** on risk rather than marker count (`--fail-over <n>`), with a
  documented GitHub Actions example.
- **VS Code extension shell** (`packages/vscode`): tree view, code lens and
  "Copy GitHub issue body" command over the core, with a headless test harness
  (no `vscode` import in the core).
- **Test suite**: 160+ vitest tests across 13 files, including a generated
  throwaway git fixture repo in the OS temp folder, golden-file render tests
  and a warm-cache performance test on a 200-file synthetic repo.
- **Docs**: README with install/run, CLI flag table, risk-weight config table,
  CI gating, VS Code extension and a step-by-step "wrap the core as a plugin"
  recipe; `scripts/check-docs.mjs` verifies documentation completeness.

[0.1.0]: https://github.com/OWNER/todoharvest/releases/tag/v0.1.0