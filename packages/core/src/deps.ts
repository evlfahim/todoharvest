/**
 * Import-graph scanner: builds a reverse-dependency graph over TS/JS/Python
 * source files and answers "how many files would break if this one changed?"
 *
 * The graph is built from import statements only (no tsconfig/pyproject
 * resolution): relative specifiers, TS/JS extensionless specifiers and
 * Python dotted module paths are resolved to repo-relative file paths.
 * From the reverse graph we compute, per file:
 *  - directImporters: files that import it directly,
 *  - transitiveImporters: files that reach it only through importers
 *    (excluding direct importers),
 *  - isEntryPoint: nothing imports it (a root of the graph).
 */

import type { DepsInfo } from "./types.js";
import type { FsAdapter } from "./fs.js";

/** File extensions scanned for imports. */
export const SCANNABLE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py"
] as const;

/** Directories never scanned (vendored/generated code). */
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage"]);

/**
 * Well-known entry-point file names. A file with zero importers is only an
 * entry point when its name is in this list or it lives at the repo root.
 */
export const ENTRY_POINT_NAMES = new Set(["main", "index", "cli", "app", "server", "__main__"]);

/** Python files that act as entry points regardless of importers. */
const PYTHON_ENTRY_NAMES = new Set(["__main__", "main", "cli"]);

/**
 * A file is an entry point when nothing imports it AND it looks like a root
 * of execution: a well-known entry name at any depth (main/index/cli/app/
 * server), or a Python entry (`__main__.py`, `main.py`, `cli.py`).
 */
export function isEntryPoint(relPath: string, importerCount: number): boolean {
  if (importerCount > 0) return false;
  const normalized = relPath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  const base = parts[parts.length - 1] ?? "";
  const stem = base.replace(/\.[^.]*$/, "");
  if (base === "__main__.py") return true;
  // Python entry points are name-driven: main.py/cli.py/__main__.py anywhere.
  // A generic module inside src/lib/app/pkg (e.g. util.py) is NOT an entry.
  if (base.endsWith(".py")) return PYTHON_ENTRY_NAMES.has(stem);
  // TS/JS: well-known entry names count at any depth (src/main.ts, index.ts).
  return ENTRY_POINT_NAMES.has(stem);
}

/**
 * DepsInfo for a repo-relative file, given the set of files that import it
 * directly and the set of files that import it transitively (excluding the
 * direct importers).
 */
export function depsInfoFor(
  relPath: string,
  directImporters: ReadonlySet<string>,
  transitiveImporters: ReadonlySet<string>
): DepsInfo {
  return {
    directImporters: directImporters.size,
    transitiveImporters: transitiveImporters.size,
    isEntryPoint: isEntryPoint(relPath, directImporters.size)
  };
}

/**
 * Resolve a relative import specifier against the importing file's directory.
 * Returns null for non-relative specifiers (bare package names).
 */
export function resolveRelativeSpec(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const fromDir = fromFile.includes("/")
    ? fromFile.slice(0, fromFile.lastIndexOf("/"))
    : "";
  const segments = (fromDir === "" ? spec : `${fromDir}/${spec}`).split("/");
  const out: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join("/");
}

/**
 * Candidate repo-relative paths an import specifier could refer to, in
 * preference order. Handles extensionless TS/JS specifiers, explicit
 * extensions, index files, and Python dotted module paths.
 */
export function candidateTargets(fromFile: string, spec: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (p: string | null): void => {
    if (p === null || p === "" || seen.has(p)) return;
    seen.add(p);
    candidates.push(p);
  };

  const resolved = resolveRelativeSpec(fromFile, spec);
  if (resolved !== null) {
    // Explicit extension already present: try it as-is first.
    push(resolved);
    for (const ext of [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".py"]) {
      push(`${resolved}${ext}`);
    }
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".py"]) {
      push(`${resolved}/index${ext}`);
    }
    return candidates;
  }

  // Python dotted module path: "pkg.mod" -> "pkg/mod.py" (and package form).
  // Only meaningful for Python importers; bare names in TS/JS are packages.
  if (fromFile.endsWith(".py") && /^[A-Za-z_][\w.]*$/.test(spec)) {
    const asPath = spec.replace(/\./g, "/");
    push(`${asPath}.py`);
    push(`${asPath}/__init__.py`);
  }
  return candidates;
}

/**
 * Extract import specifiers from source text.
 *
 * TS/JS: `import ... from "spec"`, `export ... from "spec"`,
 * `import "spec"`, `require("spec")`, `import("spec")`.
 * Python: `import a.b`, `from a.b import c`, `from . import c`.
 *
 * Specifiers come back in source order (deduplicated, first occurrence
 * wins) so downstream output stays deterministic.
 */
export function extractImportSpecs(relPath: string, content: string): string[] {
  const found: string[] = [];
  if (relPath.endsWith(".py")) {
    // Strip triple-quoted strings so docstrings cannot fake imports.
    const stripped = content.replace(/("""|''')[\s\S]*?\1/g, '""');
    const importRe = /^\s*import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*)/gm;
    for (const m of stripped.matchAll(importRe)) {
      for (const name of m[1]!.split(",")) found.push(name.trim());
    }
    // `from <dots><module> import <names>`: the relative dots and the module
    // are joined into one specifier ("." + "sibling" -> ".sibling"), which
    // resolveRelativeSpec then resolves against the importer's directory.
    // The module part is optional so bare `from . import x` yields ".".
    const fromRe = /^\s*from\s+(\.*)([A-Za-z_][\w.]*)?\s+import\b/gm;
    for (const m of stripped.matchAll(fromRe)) found.push(`${m[1]!}${m[2] ?? ""}`);
  } else {
    // Single alternation so matchAll yields specifiers in source order.
    // The `import ... from` / `export ... from` forms are line-bounded
    // (`[^\n;'"]*?`) so a later bare `import "x"` line can never be swallowed
    // by an earlier statement's lazy span.
    const re =
      /\bimport\s+[^\n;'"]*?from\s*["']([^"']+)["']|\bexport\s+[^\n;'"]*?from\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
    for (const m of content.matchAll(re)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
      if (spec) found.push(spec);
    }
  }
  return [...new Set(found)];
}

/**
 * Build the import graph for a repo.
 *
 * `listFiles` must return repo-relative paths of every scannable source file
 * (the caller decides which files exist; the scanner only parses them).
 * `fs.readFile` supplies file contents.
 */
export async function buildImportGraph(
  listFiles: () => Promise<string[]>,
  fs: FsAdapter
): Promise<Map<string, Set<string>>> {
  const files = (await listFiles()).filter((f) => !IGNORED_DIRS.has(f.split("/")[0]!));
  const fileSet = new Set(files);
  const edges = new Map<string, Set<string>>();
  for (const f of files) edges.set(f, new Set());

  for (const file of files) {
    const content = await fs.readFile(file);
    if (content === null) continue;
    const targets = edges.get(file)!;
    for (const spec of extractImportSpecs(file, content)) {
      for (const candidate of candidateTargets(file, spec)) {
        if (candidate !== file && fileSet.has(candidate)) {
          targets.add(candidate);
          break; // first resolvable candidate wins
        }
      }
    }
  }
  return edges;
}

/**
 * Reverse-dependency blast radius for every file in the graph.
 *
 * - directImporters: files with an edge into the file.
 * - transitiveImporters: files that reach the file through at least one
 *   importer, excluding the direct importers themselves.
 * - isEntryPoint: zero direct importers and the file looks like a root of
 *   execution (see `isEntryPoint`).
 */
export async function buildDepsIndex(
  listFiles: () => Promise<string[]>,
  fs: FsAdapter
): Promise<Map<string, DepsInfo>> {
  const edges = await buildImportGraph(listFiles, fs);

  // Reverse adjacency: target -> direct importers.
  const reverse = new Map<string, Set<string>>();
  for (const [from, targets] of edges) {
    for (const to of targets) {
      let set = reverse.get(to);
      if (!set) {
        set = new Set();
        reverse.set(to, set);
      }
      set.add(from);
    }
  }

  // Transitive reachability via BFS over the reverse graph.
  const transitive = new Map<string, Set<string>>();
  for (const file of edges.keys()) {
    const direct = reverse.get(file) ?? new Set<string>();
    const reached = new Set<string>();
    const queue = [...direct];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (reached.has(current)) continue;
      reached.add(current);
      for (const importer of reverse.get(current) ?? []) {
        if (!reached.has(importer)) queue.push(importer);
      }
    }
    for (const d of direct) reached.delete(d);
    transitive.set(file, reached);
  }

  const result = new Map<string, DepsInfo>();
  for (const file of edges.keys()) {
    result.set(
      file,
      depsInfoFor(file, reverse.get(file) ?? new Set(), transitive.get(file) ?? new Set())
    );
  }
  return result;
}

/**
 * Deps adapter bound to an FsAdapter. Builds the import graph once and
 * answers per-file DepsInfo queries; `clearCache` forces a rebuild.
 */
export class DepsAdapter {
  private readonly fs: FsAdapter;
  private cache: Map<string, DepsInfo> | null = null;

  constructor(fs: FsAdapter) {
    this.fs = fs;
  }

  /** Full file -> DepsInfo index, cached for the adapter's lifetime. */
  async index(): Promise<Map<string, DepsInfo>> {
    if (this.cache) return this.cache;
    this.cache = await buildDepsIndex(() => this.listFiles(), this.fs);
    return this.cache;
  }

  /** DepsInfo for a single repo-relative file. */
  async fileDeps(relPath: string): Promise<DepsInfo> {
    const index = await this.index();
    return (
      index.get(relPath) ?? {
        directImporters: 0,
        transitiveImporters: 0,
        isEntryPoint: isEntryPoint(relPath, 0)
      }
    );
  }

  /** Drop the cached graph (e.g. after files change on disk). */
  clearCache(): void {
    this.cache = null;
  }

  /**
   * Default file listing: ask the FsAdapter for files under the repo root,
   * falling back to walking process.cwd() when the adapter cannot enumerate
   * (e.g. a virtual FS). Ignored directories are filtered out.
   */
  protected async listFiles(): Promise<string[]> {
    if (this.fs.listFiles) {
      const files = await this.fs.listFiles("");
      return files.filter((f) => !IGNORED_DIRS.has(f.split("/")[0]!));
    }
    const { readdir } = await import("node:fs/promises");
    const path = (await import("node:path")).default;
    const base = process.cwd();
    const out: string[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      const entries = await readdir(path.join(base, dir), { withFileTypes: true });
      for (const entry of entries) {
        const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) await walk(rel, rel);
        } else if (entry.isFile()) {
          const ext = rel.slice(rel.lastIndexOf("."));
          if ((SCANNABLE_EXTENSIONS as readonly string[]).includes(ext)) out.push(rel);
        }
      }
    };
    await walk("", "");
    return out;
  }
}