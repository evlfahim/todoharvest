/**
 * Baseline/diff mode tests: `harvest({ since })` must report only markers
 * that are NEW since the ref or NEWLY ORPHANED (lost their @owner), and the
 * exported JSON schema must describe the result shape.
 *
 * Runs against a throwaway fixture repo in the OS temp folder.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  HARVEST_RESULT_SCHEMA,
  diffAgainstBaseline,
  harvest,
  writeSchemaFile
} from "../src/index.js";
import { createExecGitAdapter } from "../src/git.js";
import { withFixtureRepo, type FixtureRepo } from "./helpers/fixture.js";

/** Pinned "now" so age math is deterministic. */
const NOW = new Date("2024-07-01T00:00:00Z");

/**
 * Fixture history:
 *  - commit 1 (baseline): a.ts has an owned TODO, b.ts an owned FIXME,
 *    c.ts an unowned TODO.
 *  - commit 2 (HEAD): a.ts gains a brand-new owned TODO, b.ts LOSES its
 *    @owner (newly orphaned), d.ts is a new file with a fresh HACK.
 */
const COMMITS = [
  {
    message: "initial",
    author: "Ada Lovelace",
    date: "2024-01-01T10:00:00+00:00",
    files: {
      "src/a.ts": "// TODO: old task @alice\nexport const a = 1;\n",
      "src/b.ts": "// FIXME: legacy hack @bob\nexport const b = 2;\n",
      "src/c.ts": "// TODO: unowned task\nexport const c = 3;\n"
    }
  },
  {
    message: "add new work",
    author: "Grace Hopper",
    date: "2024-06-01T10:00:00+00:00",
    files: {
      "src/a.ts": "// TODO: old task @alice\n// TODO: brand new task @carol\nexport const a = 1;\n",
      "src/b.ts": "// FIXME: legacy hack\nexport const b = 2;\n",
      "src/d.ts": "// HACK: fresh hack\nexport const d = 4;\n"
    }
  }
];

/** Harvest the fixture repo without a baseline. */
async function harvestAll(repo: FixtureRepo) {
  return harvest({ repoRoot: repo.root, now: NOW });
}

/** Harvest the fixture repo against the first commit. */
async function harvestSince(repo: FixtureRepo, ref: string) {
  return harvest({ repoRoot: repo.root, since: ref, now: NOW });
}

describe("baseline/diff mode", () => {
  it("reports only new or newly orphaned markers when since is set", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const baselineSha = (await repo.log())[0]!.sha;
      const result = await harvestSince(repo, baselineSha);

      expect(result.baseline).toBeDefined();
      expect(result.baseline!.ref).toBe(baselineSha);
      expect(result.baseline!.commit).toBe(baselineSha);
      expect(result.baseline!.newMarkers).toBe(2);
      expect(result.baseline!.newlyOrphaned).toBe(1);

      const kept = result.markers.map((r) => ({
        kind: r.marker.kind,
        file: r.marker.file,
        owner: r.marker.owner ?? ""
      }));
      expect(kept).toContainEqual({ kind: "TODO", file: "src/a.ts", owner: "carol" });
      expect(kept).toContainEqual({ kind: "HACK", file: "src/d.ts", owner: "" });
      expect(kept).toContainEqual({ kind: "FIXME", file: "src/b.ts", owner: "" });
      // Markers unchanged since the baseline must be filtered out.
      expect(kept).not.toContainEqual({ kind: "TODO", file: "src/a.ts", owner: "alice" });
      expect(kept).not.toContainEqual({ kind: "TODO", file: "src/c.ts", owner: "" });
    });
  });

  it("returns the full unfiltered set and no baseline info without since", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvestAll(repo);
      expect(result.baseline).toBeUndefined();
      expect(result.summary.totalMarkers).toBe(5);
      expect(result.markers).toHaveLength(5);
    });
  });

  it("re-ranks the filtered set so ranks are contiguous 1..N", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const baselineSha = (await repo.log())[0]!.sha;
      const result = await harvestSince(repo, baselineSha);
      const ranks = result.markers.map((r) => r.risk!.rank).sort((a, b) => a - b);
      expect(ranks).toEqual([1, 2, 3]);
      expect(result.summary.totalMarkers).toBe(result.markers.length);
    });
  });

  it("diffAgainstBaseline classifies new vs orphaned vs unchanged directly", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const baselineSha = (await repo.log())[0]!.sha;
      const git = createExecGitAdapter(repo.root);
      const full = await harvest({ repoRoot: repo.root, now: NOW });
      const diff = await diffAgainstBaseline(git, ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"], full.markers, {
        since: baselineSha
      });

      expect(diff.commit).toBe(baselineSha);
      expect(diff.newMarkers.map((r) => r.marker.text)).toEqual(
        expect.arrayContaining(["brand new task @carol", "fresh hack"])
      );
      expect(diff.newlyOrphaned).toHaveLength(1);
      expect(diff.newlyOrphaned[0]!.marker.file).toBe("src/b.ts");
      expect(diff.newlyOrphaned[0]!.marker.owner).toBeUndefined();
    });
  });

  it("matches markers across an owner-only text change (orphan detection)", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const baselineSha = (await repo.log())[0]!.sha;
      const git = createExecGitAdapter(repo.root);
      const full = await harvest({ repoRoot: repo.root, now: NOW });
      const diff = await diffAgainstBaseline(git, ["src/b.ts"], full.markers, {
        since: baselineSha
      });
      // The FIXME text is identical except for the removed @bob token; it
      // must be classified as newly orphaned, not as a brand-new marker.
      // (Only src/b.ts was scanned, so the other files' markers are new.)
      const bMarkers = diff.newMarkers.filter((r) => r.marker.file === "src/b.ts");
      expect(bMarkers).toHaveLength(0);
      expect(diff.newlyOrphaned).toHaveLength(1);
    });
  });

  it("rejects an unknown ref", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const git = createExecGitAdapter(repo.root);
      await expect(
        diffAgainstBaseline(git, [], [], { since: "no-such-ref-xyz" })
      ).rejects.toThrow();
    });
  });

  it("handles a ref equal to HEAD (nothing is new)", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const head = await repo.head();
      const result = await harvestSince(repo, head);
      expect(result.baseline!.newMarkers).toBe(0);
      expect(result.baseline!.newlyOrphaned).toBe(0);
      expect(result.markers).toHaveLength(0);
      expect(result.summary.totalMarkers).toBe(0);
    });
  });
});

describe("HarvestResult JSON schema", () => {
  it("is a draft 2020-12 schema covering every top-level result field", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const result = await harvestAll(repo);
      const schema = HARVEST_RESULT_SCHEMA as unknown as Record<string, unknown>;

      expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(schema.title).toBe("HarvestResult");

      // Every top-level key of the result must be described by the schema.
      const props = schema.properties as Record<string, unknown>;
      for (const key of Object.keys(result)) {
        expect(props, `schema missing property: ${key}`).toHaveProperty(key);
      }
      // Every required top-level field must be listed in `required`.
      for (const key of schema.required as string[]) {
        expect(props).toHaveProperty(key);
      }

      // Marker records must fit the markerRecord definition.
      const defs = schema.$defs as Record<string, Record<string, unknown>>;
      const recordProps = defs.markerRecord!.properties as Record<string, unknown>;
      for (const record of result.markers) {
        for (const key of Object.keys(record)) {
          expect(recordProps, `markerRecord missing property: ${key}`).toHaveProperty(key);
        }
      }
    });
  });

  it("writeSchemaFile writes valid JSON to the given path", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "todoharvest-schema-"));
    try {
      const out = path.join(dir, "schema.json");
      const returned = await writeSchemaFile(out, async (p, data) => {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(p, data, "utf8");
      });
      expect(returned).toBe(HARVEST_RESULT_SCHEMA);
      const parsed = JSON.parse(await readFile(out, "utf8"));
      expect(parsed.title).toBe("HarvestResult");
      expect(parsed.$defs.markerRecord).toBeDefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});