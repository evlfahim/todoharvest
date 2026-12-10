/**
 * Step 12: on-disk cache + performance budget.
 *
 * Two concerns are covered:
 *  1. Correctness: the DiskCache persists per-file blame/churn/deps context
 *     keyed by blob hash and the repo-wide churn window keyed by HEAD, and a
 *     warm re-run produces byte-identical results to a cold run. Editing a
 *     file invalidates only that file's entry.
 *  2. Performance: on a 200-file synthetic repo, a warm re-run (cache loaded,
 *     nothing changed) finishes under the time budget and issues zero git
 *     invocations beyond the cheap HEAD/blob-hash probes.
 *
 * All fixture repos and cache dirs live in the OS temp folder and are deleted
 * in `afterEach`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { harvest } from "../src/harvest.js";
import { DiskCache, CACHE_FORMAT_VERSION } from "../src/cache.js";
import { createFixtureRepo, type FixtureRepo } from "./helpers/fixture.js";

/** Time budget for a warm re-run on the 200-file repo (ms). */
const WARM_BUDGET_MS = 15_000;

let repo: FixtureRepo | null = null;
let cacheDir: string | null = null;

afterEach(async () => {
  if (repo) await repo.cleanup();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  repo = null;
  cacheDir = null;
});

async function freshCacheDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "todoharvest-cache-"));
  cacheDir = dir;
  return dir;
}

/** Counting GitAdapter wrapper: records every git invocation. */
function countingGit(inner: FixtureRepo["git"]): {
  run: (args: string[]) => Promise<string>;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async run(args: string[]): Promise<string> {
      calls.push(args.join(" "));
      return inner(args);
    }
  };
}

/**
 * Build a synthetic repo with `fileCount` source files. Every file imports
 * its neighbor (so the deps graph is non-trivial) and carries a few markers.
 * Two commits give the repo real history for blame/churn.
 *
 * All files are written in ONE commit: the fixture builder spawns a git
 * process per commit, so a 200-file repo with many commits would be dominated
 * by fixture setup rather than the harvest itself.
 */
async function buildSyntheticRepo(fileCount: number): Promise<FixtureRepo> {
  const files: Record<string, string> = {};
  for (let i = 0; i < fileCount; i++) {
    const dir = `src/m${Math.floor(i / 20)}`;
    const name = `${dir}/mod${String(i).padStart(3, "0")}.ts`;
    const next = `./mod${String((i + 1) % fileCount).padStart(3, "0")}`;
    const lines = [
      `import { helper } from "${next}";`,
      "",
      `export function mod${i}(): string {`,
      `  // TODO: refactor module ${i} @alice #${100 + i}`,
      `  // FIXME: handle edge case ${i} !2`,
      `  // HACK: temporary workaround ${i}`,
      `  return helper() + "${i}";`,
      `}`
    ];
    files[name] = `${lines.join("\n")}\n`;
  }
  files["src/main.ts"] = [
    ...Object.keys(files).map((f) => `import "./${f.slice(4)}";`),
    "",
    "// TODO: wire everything up @bob",
    "console.log('main');"
  ].join("\n");

  repo = await createFixtureRepo([
    {
      message: "initial 200-file scaffold",
      author: "Ada Lovelace",
      date: "2024-01-15T10:00:00+00:00",
      files
    }
  ]);
  return repo;
}

describe("DiskCache correctness", () => {
  it("persists a cache document and reloads it with the same entries", async () => {
    const r = await buildSyntheticRepo(6);
    const dir = await freshCacheDir();
    const now = new Date("2024-03-01T00:00:00Z");

    // Cold run populates the cache.
    const cold = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    expect(cold.markers.length).toBeGreaterThan(0);

    // The cache file exists and is a valid document.
    const raw = await readFile(path.join(dir, "harvest-cache.json"), "utf8");
    const doc = JSON.parse(raw);
    expect(doc.version).toBe(CACHE_FORMAT_VERSION);
    expect(Object.keys(doc.files).length).toBeGreaterThan(0);
    expect(doc.churnWindow).toBeDefined();

    // A fresh DiskCache instance reloads the same entries.
    const cache = new DiskCache({ cacheDir: dir });
    await cache.load();
    expect(cache.size()).toBe(Object.keys(doc.files).length);
    expect(cache.isLoaded()).toBe(true);
  });

  it("warm re-run produces identical results to the cold run", async () => {
    const r = await buildSyntheticRepo(8);
    const dir = await freshCacheDir();
    const now = new Date("2024-03-01T00:00:00Z");

    const cold = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    const warm = await harvest({ repoRoot: r.root, cacheDir: dir, now });

    // generatedAt is pinned by `now`, so the whole documents must match.
    expect(warm.markers).toEqual(cold.markers);
    expect(warm.summary).toEqual(cold.summary);
  });

  it("warm re-run issues no blame/log git calls", async () => {
    const r = await buildSyntheticRepo(8);
    const dir = await freshCacheDir();
    const now = new Date("2024-03-01T00:00:00Z");

    // Cold run: blame + log calls happen.
    const coldGit = countingGit(r.git);
    await harvest({ repoRoot: r.root, cacheDir: dir, now, git: coldGit });
    const coldBlame = coldGit.calls.filter((c) => c.startsWith("blame")).length;
    const coldLog = coldGit.calls.filter((c) => c.startsWith("log")).length;
    expect(coldBlame).toBeGreaterThan(0);
    expect(coldLog).toBeGreaterThan(0);

    // Warm run: only hash-object/rev-parse probes, no blame or log.
    const warmGit = countingGit(r.git);
    await harvest({ repoRoot: r.root, cacheDir: dir, now, git: warmGit });
    const warmBlame = warmGit.calls.filter((c) => c.startsWith("blame")).length;
    const warmLog = warmGit.calls.filter((c) => c.startsWith("log")).length;
    expect(warmBlame).toBe(0);
    expect(warmLog).toBe(0);
  });

  it("editing a file invalidates only that file's cache entry", async () => {
    const r = await buildSyntheticRepo(6);
    const dir = await freshCacheDir();
    const now = new Date("2024-03-01T00:00:00Z");

    await harvest({ repoRoot: r.root, cacheDir: dir, now });

    // Edit one file: append a new marker line and commit it.
    const target = "src/m0/mod000.ts";
    const { writeFile } = await import("node:fs/promises");
    const abs = path.join(r.root, target);
    const content = await readFile(abs, "utf8");
    await writeFile(abs, `${content}// TODO: brand new marker @carol\n`, "utf8");
    await r.git(["add", "-A"]);
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    await promisify(execFile)("git", [
      "commit",
      "-m",
      "edit one file",
      "--author=Ada Lovelace <ada@example.com>",
      "--date=2024-03-01T00:00:00+00:00"
    ], { cwd: r.root });

    const warm = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    const edited = warm.markers.find((m) => m.marker.file === target && m.marker.text.includes("carol"));
    expect(edited).toBeDefined();
    // The new marker got fresh blame (age 0 at `now`).
    expect(edited!.blame?.ageDays).toBe(0);
    expect(edited!.blame?.message).toBe("edit one file");
  });

  it("a corrupt or version-mismatched cache file is ignored, not fatal", async () => {
    const r = await buildSyntheticRepo(4);
    const dir = await freshCacheDir();
    const now = new Date("2024-03-01T00:00:00Z");

    await harvest({ repoRoot: r.root, cacheDir: dir, now });

    // Corrupt the cache file.
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(dir, "harvest-cache.json"), "{ not json !!", "utf8");

    const result = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    expect(result.markers.length).toBeGreaterThan(0);

    // Version mismatch is also ignored.
    await writeFile(
      path.join(dir, "harvest-cache.json"),
      JSON.stringify({ version: 999, files: {} }),
      "utf8"
    );
    const again = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    expect(again.markers.length).toBe(result.markers.length);
  });

  it("DiskCache get/set round-trips entries and validates blob hashes", async () => {
    const dir = await freshCacheDir();
    const cache = new DiskCache({ cacheDir: dir });
    await cache.load();

    const entry = {
      blobHash: "abc123",
      blame: [],
      churn: {
        commits90d: 1,
        contributors90d: 1,
        lastTouched: "2024-02-01T00:00:00Z",
        linesAddedSlope: 0.5,
        hotnessPercentile: 50
      },
      deps: { directImporters: 2, transitiveImporters: 3, isEntryPoint: false }
    };
    cache.setFile("src/a.ts", entry);
    expect(cache.getFile("src/a.ts", "abc123")).toEqual(entry);
    expect(cache.getFile("src/a.ts", "different")).toBeUndefined();
    expect(cache.getFile("src/missing.ts", "abc123")).toBeUndefined();

    // Churn window keyed by head + windowDays + now.
    const now = new Date("2024-03-01T00:00:00Z");
    const window = {
      head: "deadbeef",
      windowDays: 90,
      now: now.toISOString(),
      stats: { "src/a.ts": { commits: 2, contributors: ["Ada"], linesAdded: 10 } },
      lastTouched: { "src/a.ts": "2024-02-20T00:00:00Z" }
    };
    cache.setChurnWindow(window);
    expect(cache.getChurnWindow("deadbeef", 90, now)).toEqual(window);
    expect(cache.getChurnWindow("other", 90, now)).toBeUndefined();
    expect(cache.getChurnWindow("deadbeef", 30, now)).toBeUndefined();
    expect(cache.getChurnWindow("deadbeef", 90, new Date("2024-04-01T00:00:00Z"))).toBeUndefined();

    await cache.save();
    const reloaded = new DiskCache({ cacheDir: dir });
    await reloaded.load();
    expect(reloaded.getFile("src/a.ts", "abc123")).toEqual(entry);
    expect(reloaded.getChurnWindow("deadbeef", 90, now)).toEqual(window);
  });
});

describe("performance on a 200-file synthetic repo", () => {
  it("warm re-run finishes under the time budget", async () => {
    const r = await buildSyntheticRepo(200);
    const dir = await freshCacheDir();
    const now = new Date("2024-03-01T00:00:00Z");

    // Cold run first (populates the cache); not part of the budget.
    const coldStart = Date.now();
    const cold = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    const coldMs = Date.now() - coldStart;
    expect(cold.markers.length).toBeGreaterThan(0);

    // Warm re-run must finish under the budget.
    const warmStart = Date.now();
    const warm = await harvest({ repoRoot: r.root, cacheDir: dir, now });
    const warmMs = Date.now() - warmStart;

    expect(warm.markers).toEqual(cold.markers);
    expect(warmMs).toBeLessThan(WARM_BUDGET_MS);
    // Sanity: the warm run should be meaningfully faster than the cold run
    // (no blame/log subprocesses), or at worst comparable.
    expect(warmMs).toBeLessThanOrEqual(Math.max(coldMs, 1000));
  }, 120_000);
});