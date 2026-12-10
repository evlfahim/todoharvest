/**
 * Step 11: CLI tests.
 *
 * Exercises the `harvest` command end-to-end against a throwaway fixture
 * repo: every output format, --top, --out, --fail-over exit codes,
 * --gh-dry-run command emission, --kinds filtering and usage errors.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli, type CliIo } from "../src/index.js";
import { createFixtureRepo, type FixtureRepo } from "../../core/test/helpers/fixture.js";

/** Fixture repo with markers of several kinds, one old and heavily imported. */
const COMMITS = [
  {
    message: "initial scaffold",
    author: "Ada Lovelace",
    date: "2023-01-10T09:00:00+00:00",
    files: {
      "src/hot.ts": [
        "// TODO: rewrite this module properly @ada",
        "export function hot(): number {",
        "  return 42;",
        "}",
        ""
      ].join("\n"),
      "src/main.ts": [
        'import { hot } from "./hot";',
        "// FIXME: handle the zero case !1 #123",
        "console.log(hot());",
        ""
      ].join("\n")
    }
  },
  {
    message: "add importer of hot.ts",
    author: "Grace Hopper",
    date: "2023-02-01T09:00:00+00:00",
    files: {
      "src/other.ts": [
        'import { hot } from "./hot";',
        "// HACK: bypass the type checker",
        "export const v = hot();",
        ""
      ].join("\n")
    }
  }
];

describe("harvest CLI", () => {
  let repo: FixtureRepo;
  let outDir: string;
  let out: string[];
  let err: string[];
  let io: CliIo;

  beforeEach(async () => {
    repo = await createFixtureRepo(COMMITS);
    outDir = await mkdtemp(path.join(tmpdir(), "todoharvest-cli-"));
    out = [];
    err = [];
    io = {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text)
    };
  });

  afterEach(async () => {
    await repo.cleanup();
    await rm(outDir, { recursive: true, force: true });
  });

  const stdout = (): string => out.join("");
  const stderr = (): string => err.join("");

  it("renders a Markdown report by default", async () => {
    const code = await runCli([repo.root], io);
    expect(code).toBe(0);
    expect(stdout()).toContain("# TodoHarvest Report");
    expect(stdout()).toContain("## Ranked markers");
    expect(stdout()).toContain("src/hot.ts:1");
    expect(stdout()).toContain("Ada Lovelace");
    expect(stdout()).not.toContain(repo.root); // no absolute path leakage
  });

  it("renders JSON with --format json", async () => {
    const code = await runCli([repo.root, "--format", "json"], io);
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout());
    expect(parsed.summary.totalMarkers).toBe(3);
    expect(parsed.repoRoot).toBeUndefined(); // stripped for reproducibility
    expect(parsed.markers[0].risk.rank).toBe(1);
  });

  it("renders SARIF with --format sarif", async () => {
    const code = await runCli([repo.root, "--format", "sarif"], io);
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout());
    expect(parsed.version).toBe("2.1.0");
    expect(parsed.runs[0].results).toHaveLength(3);
  });

  it("renders an issue body with --format issue", async () => {
    const code = await runCli([repo.root, "--format", "issue"], io);
    expect(code).toBe(0);
    // The top-ranked marker is the FIXME (priority !1 + ticket #123 outranks
    // the plain TODO), so the issue body renders that one.
    expect(stdout()).toContain("### FIXME in `src/main.ts:2`");
    expect(stdout()).toContain("#### Suggested fix");
  });

  it("renders a PR checklist with --format pr", async () => {
    const code = await runCli([repo.root, "--format", "pr"], io);
    expect(code).toBe(0);
    expect(stdout()).toContain("## TodoHarvest cleanup");
    expect(stdout()).toContain("- [ ]");
  });

  it("limits output with --top", async () => {
    const code = await runCli([repo.root, "--top", "1"], io);
    expect(code).toBe(0);
    const sections = stdout().match(/^### #/gm) ?? [];
    expect(sections).toHaveLength(1);
  });

  it("writes to --out instead of stdout", async () => {
    const outFile = path.join(outDir, "nested", "report.md");
    const code = await runCli([repo.root, "--out", outFile], io);
    expect(code).toBe(0);
    expect(stdout()).toBe("");
    expect(stderr()).toContain("wrote");
    const written = await readFile(outFile, "utf8");
    expect(written).toContain("# TodoHarvest Report");
  });

  it("exits 1 when --fail-over is exceeded, 0 when not", async () => {
    const over = await runCli([repo.root, "--fail-over", "10"], io);
    expect(over).toBe(1);
    expect(stderr()).toContain("exceeds threshold 10");

    out.length = 0;
    err.length = 0;
    const under = await runCli([repo.root, "--fail-over", "100"], io);
    expect(under).toBe(0);
    expect(stderr()).not.toContain("exceeds threshold");
  });

  it("emits gh issue create commands with --gh-dry-run", async () => {
    const code = await runCli([repo.root, "--gh-dry-run"], io);
    expect(code).toBe(0);
    const text = stdout();
    // Issue bodies are multi-line, so count command starts instead of lines.
    expect(text.split("--title '").length - 1).toBe(3);
    expect(text).toContain("--title 'FIXME in src/main.ts:2");
    expect(text).toContain("--body");
    expect(text).toContain("#### Suggested fix");
    // shell-quoted: single quotes are balanced
    expect((text.match(/'/g) ?? []).length % 2).toBe(0);
  });

  it("honors --top with --gh-dry-run", async () => {
    const code = await runCli([repo.root, "--gh-dry-run", "--top", "2"], io);
    expect(code).toBe(0);
    expect(stdout().split("--title '").length - 1).toBe(2);
  });

  it("filters marker kinds with --kinds", async () => {
    const code = await runCli([repo.root, "--format", "json", "--kinds", "todo"], io);
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout());
    expect(parsed.summary.totalMarkers).toBe(1);
    expect(parsed.markers[0].marker.kind).toBe("TODO");
  });

  it("rejects unknown formats, kinds and bad thresholds with exit 2", async () => {
    expect(await runCli([repo.root, "--format", "xml"], io)).toBe(2);
    expect(await runCli([repo.root, "--kinds", "NOPE"], io)).toBe(2);
    expect(await runCli([repo.root, "--fail-over", "150"], io)).toBe(2);
    expect(await runCli([repo.root, "--top", "-3"], io)).toBe(2);
    expect(stderr()).toContain("harvest:");
  });

  it("exits 2 when the directory is not a git repo", async () => {
    const notRepo = path.join(outDir, "not-a-repo");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(notRepo, { recursive: true });
    const code = await runCli([notRepo], io);
    expect(code).toBe(2);
    expect(stderr()).toContain("not a usable git repository");
  });

  it("prints help with exit 0", async () => {
    const code = await runCli(["--help"], io);
    expect(code).toBe(0);
    expect(stdout()).toContain("--fail-over");
    expect(stdout()).toContain("--gh-dry-run");
  });
});