/**
 * Documentation completeness check for TodoHarvest.
 *
 * Verifies that README.md covers every headline deliverable from the plan:
 * install/run instructions, the risk-weight config table, CI gating, the
 * "wrap the core as a plugin" recipe, CLI flags, renderers, cache, baseline
 * mode and the VS Code extension. Exits 1 with a list of missing sections.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readmePath = path.join(root, "README.md");

let readme = "";
try {
  readme = await readFile(readmePath, "utf8");
} catch (err) {
  console.error(`check-docs: cannot read README.md: ${err.message}`);
  process.exit(1);
}

/** Each check: [label, predicate(readme) => boolean]. */
const checks = [
  ["title", (r) => r.startsWith("# TodoHarvest")],
  ["requirements section", (r) => /^## Requirements$/m.test(r)],
  ["install & run section", (r) => /^## Install & run$/m.test(r)],
  ["npm install documented", (r) => r.includes("npm install")],
  ["npm test documented", (r) => r.includes("npm test")],
  ["npm run build documented", (r) => r.includes("npm run build")],
  ["CLI section", (r) => /^## CLI$/m.test(r)],
  ["CLI --format flag", (r) => r.includes("--format")],
  ["CLI --top flag", (r) => r.includes("--top")],
  ["CLI --out flag", (r) => r.includes("--out")],
  ["CLI --fail-over flag", (r) => r.includes("--fail-over")],
  ["CLI --gh-dry-run flag", (r) => r.includes("--gh-dry-run")],
  ["CLI --since flag", (r) => r.includes("--since")],
  ["CLI --kinds flag", (r) => r.includes("--kinds")],
  ["CLI --window-days flag", (r) => r.includes("--window-days")],
  ["exit codes documented", (r) => r.includes("Exit codes")],
  ["core usage section", (r) => /^## Core usage$/m.test(r)],
  ["harvest() example", (r) => r.includes("harvest(")],
  ["risk weights section", (r) => /Risk model & config weights/.test(r)],
  ["weights: kind", (r) => /\|\s*`kind`\s*\|/.test(r)],
  ["weights: age", (r) => /\|\s*`age`\s*\|/.test(r)],
  ["weights: churn", (r) => /\|\s*`churn`\s*\|/.test(r)],
  ["weights: blast", (r) => /\|\s*`blast`\s*\|/.test(r)],
  ["weights: ownership", (r) => /\|\s*`ownership`\s*\|/.test(r)],
  ["weights: recency", (r) => /\|\s*`recency`\s*\|/.test(r)],
  ["DEFAULT_RISK_WEIGHTS referenced", (r) => r.includes("DEFAULT_RISK_WEIGHTS")],
  ["cache section", (r) => /^### On-disk cache$/m.test(r)],
  ["cacheDir option documented", (r) => r.includes("cacheDir")],
  ["baseline section", (r) => /^### Baseline\/diff mode$/m.test(r)],
  ["renderers section", (r) => /^### Output renderers$/m.test(r)],
  ["render md format", (r) => r.includes("renderMarkdown")],
  ["render json format", (r) => r.includes("renderJson")],
  ["render sarif format", (r) => r.includes("renderSarif")],
  ["render issue format", (r) => r.includes("renderIssueBody")],
  ["render pr format", (r) => r.includes("renderPrBody")],
  ["JSON schema exported", (r) => r.includes("HARVEST_RESULT_SCHEMA")],
  ["CI gating section", (r) => /^## CI gating$/m.test(r)],
  ["CI gate example uses --fail-over", (r) => /--fail-over 70/.test(r)],
  ["CI gate example uses --since", (r) => /--since origin\/main/.test(r)],
  ["vscode section", (r) => /^## VS Code extension$/m.test(r)],
  ["vscode build command", (r) => r.includes("npm run -w packages/vscode build")],
  ["plugin section", (r) => /^## Wrapping the core as a plugin$/m.test(r)],
  ["GitAdapter interface documented", (r) => r.includes("GitAdapter")],
  ["FsAdapter interface documented", (r) => r.includes("FsAdapter")],
  ["plugin recipe has numbered steps", (r) => {
    const section = r.split(/^## Wrapping the core as a plugin$/m)[1] ?? "";
    for (let i = 1; i <= 5; i++) {
      if (!new RegExp(`^${i}\\.`, "m").test(section)) return false;
    }
    return true;
  }],
  ["layout section", (r) => /^## Layout$/m.test(r)],
  ["tests section", (r) => /^## Tests$/m.test(r)],
  ["no truncation markers", (r) => !/\.\.\.\s*truncated|TODO: write|FIXME: document/.test(r)],
  ["not truncated mid-sentence", (r) => {
    const trimmed = r.trimEnd();
    return trimmed.endsWith("```") || trimmed.endsWith(".") || trimmed.endsWith(":");
  }]
];

const failures = [];
for (const [label, predicate] of checks) {
  if (!predicate(readme)) failures.push(label);
}

if (failures.length > 0) {
  console.error(`check-docs: README.md is missing ${failures.length} documented item(s):`);
  for (const label of failures) console.error(`  - ${label}`);
  process.exit(1);
}

console.log(`check-docs: README.md complete (${checks.length} checks passed).`);