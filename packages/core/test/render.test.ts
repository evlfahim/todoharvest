/**
 * Step 10: renderer tests against golden files.
 *
 * Runs the full harvest pipeline on the shared fixture repo (fixed "now"),
 * renders every output format, and compares against golden files in
 * `test/golden/`. Regenerate goldens with:
 *   REGEN_GOLDEN=1 npx vitest run packages/core/test/render.test.ts
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  harvest,
  render,
  renderIssueBody,
  renderJson,
  renderMarkdown,
  renderPrBody,
  renderSarif,
  sarifLevelFor,
  type HarvestResult
} from "../src/index.js";
import { createFixtureRepo, type FixtureRepo } from "./helpers/fixture.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = path.join(HERE, "golden");
const REGEN = process.env.REGEN_GOLDEN === "1";

/** Fixed "now" so every rendered field is deterministic. */
const NOW = new Date("2024-06-01T12:00:00Z");

/** Same fixture repo as harvest.test.ts: one hot FIXME, one entry TODO, one cold HACK. */
const COMMITS = [
  {
    message: "initial scaffold",
    author: "Ada Lovelace",
    date: "2023-04-07T09:00:00+00:00",
    files: {
      "src/main.ts": [
        'import { helper } from "./hot";',
        "",
        "// TODO: wire up the CLI @ada #12 !2",
        "helper();",
        ""
      ].join("\n"),
      "src/hot.ts": [
        "// FIXME: this module is a mess @bob #PROJ-456",
        "export function helper(): number {",
        "  return 42;",
        "}",
        ""
      ].join("\n"),
      "pkg/cold.py": [
        "# HACK: rewrite this with dataclasses @carol",
        "VALUE = 1",
        ""
      ].join("\n")
    }
  },
  {
    message: "churn hot.ts hard",
    author: "Grace Hopper",
    date: "2024-05-20T10:00:00+00:00",
    files: {
      "src/hot.ts": [
        "// FIXME: this module is a mess @bob #PROJ-456",
        "export function helper(): number {",
        "  return 42;",
        "}",
        "export function extra(): string {",
        '  return "churn";',
        "}",
        ""
      ].join("\n")
    }
  },
  {
    message: "add importer of hot.ts",
    author: "Grace Hopper",
    date: "2024-05-25T10:00:00+00:00",
    files: {
      "src/other.ts": ['import { extra } from "./hot";', "export const v = extra();", ""].join(
        "\n"
      )
    }
  }
];

/** Harvested result shared by every test in this file. */
let result: HarvestResult;
let repo: FixtureRepo;

describe("renderers against golden files", () => {
  beforeAll(async () => {
    const { createFixtureRepo } = await import("./helpers/fixture.js");
    repo = await createFixtureRepo(COMMITS);
    result = await harvest({ repoRoot: repo.root, now: NOW });
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  async function assertGolden(name: string, actual: string): Promise<void> {
    const file = path.join(GOLDEN_DIR, name);
    if (REGEN) {
      await mkdir(GOLDEN_DIR, { recursive: true });
      await writeFile(file, actual, "utf8");
      return;
    }
    let expected: string;
    try {
      expected = await readFile(file, "utf8");
    } catch {
      throw new Error(
        `Golden file missing: ${file}. Regenerate with REGEN_GOLDEN=1 npx vitest run packages/core/test/render.test.ts`
      );
    }
    expect(actual).toBe(expected);
  }

  it("Markdown report matches the golden file", async () => {
    await assertGolden("report.md", renderMarkdown(result));
  });

  it("JSON output matches the golden file", async () => {
    await assertGolden("result.json", render(result, "json"));
  });

  it("SARIF-lite output matches the golden file", async () => {
    await assertGolden("report.sarif", renderSarif(result));
  });

  it("GitHub issue body matches the golden file", async () => {
    await assertGolden("issue.md", renderIssueBody(result.markers[0]!));
  });

  it("GitHub PR body matches the golden file", async () => {
    await assertGolden("pr.md", renderPrBody(result.markers));
  });

  it("render() dispatches every format", async () => {
    expect(render(result, "md")).toBe(renderMarkdown(result));
    expect(render(result, "json")).toBe(renderJson(result));
    expect(render(result, "sarif")).toBe(renderSarif(result));
    expect(render(result, "issue")).toBe(renderIssueBody(result.markers[0]!));
    expect(render(result, "pr")).toBe(renderPrBody(result.markers));
  });

  it("top option truncates the Markdown report and PR body", () => {
    const md = renderMarkdown(result, { top: 1 });
    expect(md).toContain("src/main.ts");
    expect(md).not.toContain("pkg/cold.py");

    const pr = renderPrBody(result.markers, { top: 2 });
    expect(pr).toContain("- [ ]");
    expect(pr.match(/- \[ \]/g)).toHaveLength(2);
  });

  it("SARIF levels follow the risk thresholds", () => {
    expect(sarifLevelFor(0)).toBe("note");
    expect(sarifLevelFor(39.9)).toBe("note");
    expect(sarifLevelFor(40)).toBe("warning");
    expect(sarifLevelFor(69.9)).toBe("warning");
    expect(sarifLevelFor(70)).toBe("error");
    expect(sarifLevelFor(100)).toBe("error");
  });

  it("SARIF document has one rule per kind and one result per marker", () => {
    const doc = JSON.parse(renderSarif(result));
    expect(doc.version).toBe("2.1.0");
    expect(doc.runs).toHaveLength(1);
    const run = doc.runs[0];
    expect(run.tool.driver.rules.map((r: { id: string }) => r.id)).toEqual([
      "FIXME",
      "HACK",
      "TODO"
    ]);
    expect(run.results).toHaveLength(result.markers.length);
    for (const res of run.results) {
      expect(res.ruleId).toBeDefined();
      expect(res.locations[0].physicalLocation.artifactLocation.uri).not.toContain(
        repo.root
      );
    }
  });

  it("no rendered output leaks the absolute repoRoot path", () => {
    for (const format of ["md", "json", "sarif", "issue", "pr"] as const) {
      expect(render(result, format)).not.toContain(repo.root);
    }
  });

  it("renders empty results gracefully", async () => {
    const empty = await createFixtureRepo([
      {
        message: "clean commit",
        author: "Ada Lovelace",
        date: "2024-05-01T10:00:00+00:00",
        files: { "src/clean.ts": "export const x = 1;\n" }
      }
    ]);
    try {
      const emptyResult = await harvest({ repoRoot: empty.root, now: NOW });
      expect(renderMarkdown(emptyResult)).toContain("No markers to report");
      expect(render(emptyResult, "issue")).toContain("No markers");
      expect(renderPrBody(emptyResult.markers)).toContain("No markers selected");
      const sarif = JSON.parse(renderSarif(emptyResult));
      expect(sarif.runs[0].results).toEqual([]);
      expect(sarif.runs[0].tool.driver.rules).toEqual([]);
    } finally {
      await empty.cleanup();
    }
  });
});