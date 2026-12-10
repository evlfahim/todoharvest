/**
 * Headless harness for the VS Code extension shell.
 *
 * Verifies the "thin shell over the core" contract without launching VS Code:
 *  1. The extension sources never statically import `vscode` outside the
 *     entry point (the core must stay host-agnostic).
 *  2. The pure data-shaping helpers (tree grouping, lens labels) work on a
 *     real HarvestResult.
 *  3. The providers built with a mock vscode API render the expected tree
 *     and code lenses.
 *  4. Calling harvest() directly over a fixture repo produces the joined,
 *     ranked result the shell consumes.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { harvest, renderIssueBody } from "@todoharvest/core";
import {
  groupByFile,
  markerLabel,
  markerTooltip,
  createTreeDataProvider
} from "../src/tree.js";
import {
  indexMarkersByLocation,
  lensLabel,
  createCodeLensProvider
} from "../src/codelens.js";
import { withFixtureRepo } from "../../core/test/helpers/fixture.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, "..", "src");

/** Minimal mock of the vscode API surface the providers use. */
function createMockVscode() {
  class TreeItem {
    label: string;
    collapsibleState: number;
    id?: string;
    command?: { command: string; title: string; arguments?: unknown[] };
    tooltip?: string;
    contextValue?: string;
    constructor(label: string, collapsibleState: number) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }
  class TreeItemCollapsibleState {
    static None = 0;
    static Collapsed = 1;
    static Expanded = 2;
  }
  class EventEmitter {
    listeners: Array<() => void> = [];
    event = (listener: () => void): { dispose: () => void } => {
      this.listeners.push(listener);
      return { dispose: () => {} };
    };
    fire(_value?: unknown): void {
      for (const l of this.listeners) l();
    }
  }
  class Range {
    constructor(
      public startLine: number,
      public startChar: number,
      public endLine: number,
      public endChar: number
    ) {}
  }
  class CodeLens {
    constructor(
      public range: Range,
      public command?: { command: string; title: string; arguments?: unknown[] }
    ) {}
  }
  return { TreeItem, TreeItemCollapsibleState, EventEmitter, Range, CodeLens };
}

/** Fixture repo with markers in two files, one heavily imported. */
const COMMITS = [
  {
    message: "initial",
    author: "Ada Lovelace",
    date: "2024-01-15T10:00:00+00:00",
    files: {
      "src/lib.ts": [
        "export function helper(): number {",
        "  // TODO: handle the empty case @ada",
        "  return 1;",
        "}",
        ""
      ].join("\n"),
      "src/app.ts": [
        "import { helper } from './lib';",
        "",
        "// FIXME: this is a hotfix, rewrite properly #PROJ-456",
        "helper();",
        ""
      ].join("\n")
    }
  }
];

describe("extension shell: no vscode import in core or data modules", () => {
  it("extension.ts is the only source file importing vscode", () => {
    const files = ["extension.ts", "tree.ts", "codelens.ts"];
    for (const file of files) {
      const source = readFileSync(path.join(srcDir, file), "utf8");
      const importsVscode = /from\s+["']vscode["']|require\(["']vscode["']\)/.test(source);
      if (file === "extension.ts") {
        expect(importsVscode, `${file} should import vscode`).toBe(true);
      } else {
        expect(importsVscode, `${file} must not import vscode`).toBe(false);
      }
    }
  });

  it("the built bundle externalizes vscode (no inlined API)", () => {
    const bundle = readFileSync(path.join(srcDir, "..", "dist", "extension.js"), "utf8");
    // esbuild --external:vscode leaves a bare require("vscode") at runtime.
    expect(bundle).toMatch(/require\(["']vscode["']\)/);
  });
});

describe("extension shell: pure data shaping", () => {
  it("groupByFile preserves risk order and groups markers", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvest({ repoRoot: repo.root, now: new Date("2024-01-20T00:00:00Z") });
      const groups = groupByFile(result);
      expect([...groups.keys()].sort()).toEqual(["src/app.ts", "src/lib.ts"]);
      for (const records of groups.values()) {
        const ranks = records.map((r) => r.risk?.rank ?? 0);
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      }
    });
  });

  it("markerLabel and markerTooltip describe kind, risk, owner and blame", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvest({ repoRoot: repo.root, now: new Date("2024-01-20T00:00:00Z") });
      const todo = result.markers.find((r) => r.marker.kind === "TODO");
      expect(todo).toBeDefined();
      const label = markerLabel(todo!);
      expect(label).toContain("TODO risk");
      expect(label).toContain("@ada");
      const tooltip = markerTooltip(todo!);
      expect(tooltip).toContain("blame: Ada Lovelace");
      expect(tooltip).toContain("risk");
    });
  });

  it("indexMarkersByLocation maps file:line to records", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvest({ repoRoot: repo.root, now: new Date("2024-01-20T00:00:00Z") });
      const index = indexMarkersByLocation(result);
      expect(index.size).toBe(result.markers.length);
      const fixme = result.markers.find((r) => r.marker.kind === "FIXME");
      expect(index.get(`src/app.ts:${fixme!.marker.line}`)).toBe(fixme);
    });
  });

  it("lensLabel includes kind, risk, owner and importer count", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvest({ repoRoot: repo.root, now: new Date("2024-01-20T00:00:00Z") });
      const lib = result.markers.find((r) => r.marker.file === "src/lib.ts");
      const label = lensLabel(lib!);
      expect(label).toContain("TODO risk");
      expect(label).toContain("@ada");
      // src/lib.ts is imported by src/app.ts -> at least one importer.
      expect(label).toMatch(/importer/);
    });
  });
});

describe("extension shell: providers over a mock vscode API", () => {
  it("tree provider renders file -> marker nodes with open commands", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvest({ repoRoot: repo.root, now: new Date("2024-01-20T00:00:00Z") });
      const vscode = createMockVscode();
      const { provider } = createTreeDataProvider(vscode, () => result);

      const files = provider.getChildren(undefined);
      expect(files).toHaveLength(2);
      expect(files.every((n: any) => n.kind === "file")).toBe(true);

      const fileNode = files.find((n: any) => n.file === "src/lib.ts");
      const markers = provider.getChildren(fileNode);
      expect(markers).toHaveLength(1);
      const item = provider.getTreeItem(markers[0]);
      expect(item.label).toContain("TODO risk");
      expect(item.command?.command).toBe("todoharvest.openMarker");
      expect(item.command?.arguments).toEqual(["src/lib.ts", 2]);
      // File nodes are labeled "<path> (<count>)" and collapse by default.
      const libFile = files.find((n: any) => n.file === "src/lib.ts");
      expect(provider.getTreeItem(libFile).label).toBe("src/lib.ts (1)");
    });
  });

  it("code lens provider emits a lens on every marker line", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvest({ repoRoot: repo.root, now: new Date("2024-01-20T00:00:00Z") });
      const vscode = createMockVscode();
      const { provider } = createCodeLensProvider(vscode, () => ({
        result,
        repoRoot: repo.root
      }));

      const document = {
        // VS Code reports fsPath with the OS separator; the core keys markers
        // by repo-relative POSIX path, so the shell normalizes before lookup.
        uri: { fsPath: path.join(repo.root, "src", "lib.ts") },
        lineCount: 5
      };
      const lenses = provider.provideCodeLenses(document);
      expect(lenses).toHaveLength(1);
      expect(lenses[0].command.command).toBe("todoharvest.openMarker");
      expect(lenses[0].command.title).toContain("TODO risk");
      expect(lenses[0].range.startLine).toBe(1); // 0-based for line 2

      // A document with no markers yields no lenses.
      const empty = provider.provideCodeLenses({
        uri: { fsPath: path.join(repo.root, "src", "other.ts") },
        lineCount: 3
      });
      expect(empty).toHaveLength(0);
    });
  });
});

describe("extension shell: headless harvest() harness", () => {
  it("harvest() over a fixture repo yields joined, ranked records and issue bodies", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      // This is exactly what the extension's runHarvest() does, minus vscode.
      const result = await harvest({
        repoRoot: repo.root,
        now: new Date("2024-01-20T00:00:00Z")
      });

      expect(result.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(result.repoRoot).toBe(repo.root);
      expect(result.summary.totalMarkers).toBe(2);
      expect(result.summary.byKind["TODO"]).toBe(1);
      expect(result.summary.byKind["FIXME"]).toBe(1);
      expect(result.summary.maxRisk).toBeGreaterThan(0);

      for (const record of result.markers) {
        expect(record.blame?.author).toBe("Ada Lovelace");
        expect(record.churn?.commits90d).toBeGreaterThanOrEqual(1);
        expect(record.deps).toBeDefined();
        expect(record.risk?.score).toBeGreaterThan(0);
        // The copy-issue-body command renders from the same record.
        const body = renderIssueBody(record);
        expect(body).toContain(record.marker.kind);
        expect(body).toContain(`${record.marker.file}:${record.marker.line}`);
      }

      // Ranks are contiguous and deterministic across runs.
      const ranks = result.markers.map((r) => r.risk?.rank).sort();
      expect(ranks).toEqual([1, 2]);
      const again = await harvest({
        repoRoot: repo.root,
        now: new Date("2024-01-20T00:00:00Z")
      });
      expect(again.markers.map((r) => r.risk?.rank)).toEqual(
        result.markers.map((r) => r.risk?.rank)
      );
    });
  });
});