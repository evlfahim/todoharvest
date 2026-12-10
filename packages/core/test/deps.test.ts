/**
 * Step 6: import-graph scanner tests.
 *
 * Pure-function tests use an in-memory FsAdapter; one integration test runs
 * the default node adapter against a real throwaway fixture repo.
 */

import { describe, expect, it } from "vitest";
import {
  DepsAdapter,
  buildDepsIndex,
  buildImportGraph,
  candidateTargets,
  depsInfoFor,
  extractImportSpecs,
  isEntryPoint,
  resolveRelativeSpec
} from "../src/deps.js";
import { createNodeFsAdapter, type FsAdapter } from "../src/fs.js";
import { withFixtureRepo } from "./helpers/fixture.js";

/** In-memory FsAdapter for hermetic graph tests. */
function memFs(files: Record<string, string>): FsAdapter {
  return {
    async readFile(relPath: string): Promise<string | null> {
      return Object.hasOwn(files, relPath) ? files[relPath]! : null;
    },
    async listFiles(): Promise<string[]> {
      return Object.keys(files);
    }
  };
}

const list = (files: string[]) => async () => files;

describe("resolveRelativeSpec", () => {
  it("returns null for bare package specifiers", () => {
    expect(resolveRelativeSpec("src/a.ts", "lodash")).toBeNull();
    expect(resolveRelativeSpec("src/a.ts", "node:fs")).toBeNull();
  });

  it("resolves ./ and ../ specifiers against the importer's directory", () => {
    expect(resolveRelativeSpec("src/a.ts", "./b")).toBe("src/b");
    expect(resolveRelativeSpec("src/a.ts", "../lib/c")).toBe("lib/c");
    expect(resolveRelativeSpec("a.ts", "./b")).toBe("b");
    expect(resolveRelativeSpec("src/deep/a.ts", "..")).toBe("src");
  });
});

describe("candidateTargets", () => {
  it("tries the resolved path with every known extension and index forms", () => {
    const candidates = candidateTargets("src/a.ts", "./util");
    expect(candidates[0]).toBe("src/util");
    expect(candidates).toContain("src/util.ts");
    expect(candidates).toContain("src/util/index.ts");
    expect(candidates).toContain("src/util.py");
  });

  it("maps Python dotted module paths to module and package files", () => {
    const candidates = candidateTargets("pkg/main.py", "pkg.helper");
    expect(candidates).toEqual(["pkg/helper.py", "pkg/helper/__init__.py"]);
  });

  it("does not treat bare package names as repo files", () => {
    expect(candidateTargets("src/a.ts", "react")).toEqual([]);
  });
});

describe("extractImportSpecs", () => {
  it("extracts TS/JS import, export-from, require and dynamic import forms", () => {
    const src = `
import { x } from "./x";
import "./side-effect";
export { y } from "../lib/y";
const z = require("./z");
const w = await import("./w");
import lodash from "lodash";
`;
    // Source order, deduplicated.
    expect(extractImportSpecs("src/a.ts", src)).toEqual([
      "./x",
      "./side-effect",
      "../lib/y",
      "./z",
      "./w",
      "lodash"
    ]);
  });

  it("extracts Python import and from-import forms", () => {
    const src = `
import os
import pkg.helper, pkg.other
from . import sibling
from .. import parentmod
from pkg.deep.mod import thing
`;
    expect(extractImportSpecs("pkg/main.py", src)).toEqual([
      "os",
      "pkg.helper",
      "pkg.other",
      ".",
      "..",
      "pkg.deep.mod"
    ]);
  });

  it("ignores imports inside Python docstrings and strings", () => {
    const src = `
"""
import fake.from.docstring
from . import fake
"""
s = "import also.fake"
import real
`;
    expect(extractImportSpecs("pkg/main.py", src)).toEqual(["real"]);
  });
});

describe("isEntryPoint", () => {
  it("requires zero importers", () => {
    expect(isEntryPoint("src/main.ts", 1)).toBe(false);
  });

  it("treats repo-root well-known names as entry points", () => {
    expect(isEntryPoint("main.ts", 0)).toBe(true);
    expect(isEntryPoint("index.js", 0)).toBe(true);
    expect(isEntryPoint("cli.mjs", 0)).toBe(true);
  });

  it("does not treat arbitrary root files as entry points", () => {
    expect(isEntryPoint("vite.config.ts", 0)).toBe(false);
  });

  it("treats Python package entries as entry points", () => {
    expect(isEntryPoint("pkg/__main__.py", 0)).toBe(true);
    expect(isEntryPoint("src/main.py", 0)).toBe(true);
    // Entry detection is name-driven: a generic module is never an entry.
    expect(isEntryPoint("src/util.py", 0)).toBe(false);
    expect(isEntryPoint("src/index.ts", 0)).toBe(true);
  });
});

describe("depsInfoFor", () => {
  it("counts direct and transitive importers and flags entry points", () => {
    const info = depsInfoFor("src/a.ts", new Set(["src/b.ts"]), new Set(["src/c.ts", "src/d.ts"]));
    expect(info).toEqual({
      directImporters: 1,
      transitiveImporters: 2,
      isEntryPoint: false
    });
    expect(depsInfoFor("src/main.ts", new Set(), new Set()).isEntryPoint).toBe(true);
  });
});

describe("buildImportGraph", () => {
  it("builds edges for relative, extensionless and index imports", async () => {
    const files = {
      "src/index.ts": 'import { a } from "./a";\n',
      "src/a.ts": 'import { b } from "./b";\n',
      "src/b/index.ts": "export const b = 1;\n",
      "src/unused.ts": "export const u = 1;\n"
    };
    const edges = await buildImportGraph(list(Object.keys(files)), memFs(files));
    expect([...edges.get("src/index.ts")!]).toEqual(["src/a.ts"]);
    expect([...edges.get("src/a.ts")!]).toEqual(["src/b/index.ts"]);
    expect(edges.get("src/b/index.ts")!.size).toBe(0);
  });

  it("ignores edges to files outside the scanned set and self-imports", async () => {
    const files = {
      "src/a.ts": 'import missing from "./missing";\nimport self from "./a";\n',
      "src/b.ts": "export const b = 1;\n"
    };
    const edges = await buildImportGraph(list(Object.keys(files)), memFs(files));
    expect(edges.get("src/a.ts")!.size).toBe(0);
  });

  it("builds Python edges across modules and packages", async () => {
    const files = {
      "pkg/__main__.py": "from pkg.helper import helper\n",
      "pkg/helper.py": "import pkg.deep\n",
      "pkg/deep/__init__.py": "x = 1\n"
    };
    const edges = await buildImportGraph(list(Object.keys(files)), memFs(files));
    expect([...edges.get("pkg/__main__.py")!]).toEqual(["pkg/helper.py"]);
    expect([...edges.get("pkg/helper.py")!]).toEqual(["pkg/deep/__init__.py"]);
  });
});

describe("buildDepsIndex", () => {
  // Chain: leaf <- mid <- hub <- app, plus an isolated orphan.
  const files = {
    "src/app.ts": 'import { hub } from "./hub";\n',
    "src/hub.ts": 'import { mid } from "./mid";\n',
    "src/mid.ts": 'import { leaf } from "./leaf";\n',
    "src/leaf.ts": "export const leaf = 1;\n",
    "src/orphan.ts": "export const orphan = 1;\n"
  };

  it("computes direct and transitive importer counts along a chain", async () => {
    const index = await buildDepsIndex(list(Object.keys(files)), memFs(files));
    const leaf = index.get("src/leaf.ts")!;
    expect(leaf).toEqual({
      directImporters: 1,
      transitiveImporters: 2,
      isEntryPoint: false
    });
    const hub = index.get("src/hub.ts")!;
    // app reaches hub only through its direct importer (app), so hub has no
    // transitive importers of its own.
    expect(hub).toEqual({ directImporters: 1, transitiveImporters: 0, isEntryPoint: false });
    const mid = index.get("src/mid.ts")!;
    // app reaches mid transitively through hub.
    expect(mid).toEqual({ directImporters: 1, transitiveImporters: 1, isEntryPoint: false });
  });

  it("flags roots as entry points and counts a diamond correctly", async () => {
    const index = await buildDepsIndex(list(Object.keys(files)), memFs(files));
    expect(index.get("src/app.ts")!.isEntryPoint).toBe(true);
    // orphan.ts has no importers but is not a well-known entry name.
    expect(index.get("src/orphan.ts")).toEqual({
      directImporters: 0,
      transitiveImporters: 0,
      isEntryPoint: false
    });

    const diamond = {
      "src/app.ts": 'import "./left";\nimport "./right";\n',
      "src/left.ts": 'import "./shared";\n',
      "src/right.ts": 'import "./shared";\n',
      "src/shared.ts": "export const s = 1;\n"
    };
    const dIndex = await buildDepsIndex(list(Object.keys(diamond)), memFs(diamond));
    expect(dIndex.get("src/shared.ts")).toEqual({
      directImporters: 2,
      transitiveImporters: 1,
      isEntryPoint: false
    });
  });

  it("handles an empty repo", async () => {
    const index = await buildDepsIndex(list([]), memFs({}));
    expect(index.size).toBe(0);
  });
});

describe("DepsAdapter", () => {
  it("answers per-file queries and caches the graph", async () => {
    const files = {
      "src/app.ts": 'import { util } from "./util";\n',
      "src/util.ts": "export const util = 1;\n"
    };
    let reads = 0;
    const countingFs: FsAdapter = {
      async readFile(relPath: string): Promise<string | null> {
        reads += 1;
        return Object.hasOwn(files, relPath) ? files[relPath]! : null;
      },
      async listFiles(): Promise<string[]> {
        return Object.keys(files);
      }
    };
    const adapter = new DepsAdapter(countingFs);
    const util = await adapter.fileDeps("src/util.ts");
    expect(util).toEqual({ directImporters: 1, transitiveImporters: 0, isEntryPoint: false });
    expect(await adapter.fileDeps("src/app.ts")).toMatchObject({ isEntryPoint: true });
    const readsAfterFirst = reads;
    await adapter.fileDeps("src/util.ts"); // warm: no re-read
    expect(reads).toBe(readsAfterFirst);
    adapter.clearCache();
    await adapter.fileDeps("src/util.ts");
    expect(reads).toBeGreaterThan(readsAfterFirst);
  });

  it("returns zeroed info for files outside the graph", async () => {
    const adapter = new DepsAdapter(memFs({}));
    expect(await adapter.fileDeps("docs/readme.md")).toEqual({
      directImporters: 0,
      transitiveImporters: 0,
      isEntryPoint: false
    });
  });
});

describe("node adapter integration", () => {
  it("scans a real fixture repo on disk", async () => {
    await withFixtureRepo(
      [
        {
          message: "initial graph",
          author: "Ada Lovelace",
          date: "2024-01-01T00:00:00+00:00",
          files: {
            "src/main.ts": 'import { util } from "./util";\n// TODO: split util\n',
            "src/util.ts": "export const util = 1;\n",
            "pkg/mod.py": "from pkg.helper import helper\n",
            "pkg/helper.py": "x = 1\n"
          }
        }
      ],
      async (repo) => {
        const fs = createNodeFsAdapter(repo.root);
        const adapter = new DepsAdapter(fs);
        const util = await adapter.fileDeps("src/util.ts");
        expect(util).toEqual({
          directImporters: 1,
          transitiveImporters: 0,
          isEntryPoint: false
        });
        const main = await adapter.fileDeps("src/main.ts");
        expect(main.isEntryPoint).toBe(true);
        const helper = await adapter.fileDeps("pkg/helper.py");
        expect(helper.directImporters).toBe(1);
      }
    );
  });
});