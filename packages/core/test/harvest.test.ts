/**
 * Step 8: harvest() orchestrator tests.
 *
 * Runs the full pipeline (parse -> blame -> churn -> deps -> risk) against a
 * real throwaway fixture repo and asserts the joined HarvestResult via a
 * snapshot, plus targeted structural checks on the join itself.
 */

import { describe, expect, it } from "vitest";
import { harvest, CORE_VERSION } from "../src/index.js";
import type { HarvestResult } from "../src/types.js";
import { withFixtureRepo, type FixtureRepo } from "./helpers/fixture.js";

/** Fixed "now" so age/recency math is deterministic in the snapshot. */
const NOW = new Date("2024-06-01T12:00:00Z");

/**
 * Fixture repo exercising every join:
 *  - hot.ts: committed 400 days ago (old marker), churned heavily in the
 *    trailing window, imported by two files (blast radius).
 *  - cold.py: committed long ago, never touched since, no importers.
 *  - main.ts: entry point importing hot.ts.
 */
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

/** Strip volatile fields so the snapshot stays deterministic. */
function stableSnapshot(result: HarvestResult): unknown {
  return {
    version: result.version,
    generatedAt: result.generatedAt,
    repoRoot: "<fixture>",
    markers: result.markers.map((record) => ({
      marker: record.marker,
      blame: record.blame
        ? {
            author: record.blame.author,
            authorEmail: record.blame.authorEmail,
            date: record.blame.date,
            ageDays: record.blame.ageDays,
            message: record.blame.message
          }
        : undefined,
      churn: record.churn,
      deps: record.deps,
      risk: record.risk
        ? { score: record.risk.score, breakdown: record.risk.breakdown, rank: record.risk.rank }
        : undefined
    })),
    summary: result.summary
  };
}

describe("harvest() on a fixture repo", () => {
  it("matches the joined snapshot", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({ repoRoot: repo.root, now: NOW });
      expect(stableSnapshot(result)).toMatchSnapshot();
    });
  });

  it("joins blame, churn and deps onto every marker", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({ repoRoot: repo.root, now: NOW });
      expect(result.markers.length).toBe(3);
      for (const record of result.markers) {
        expect(record.blame, `blame for ${record.marker.file}`).toBeDefined();
        expect(record.churn, `churn for ${record.marker.file}`).toBeDefined();
        expect(record.deps, `deps for ${record.marker.file}`).toBeDefined();
        expect(record.risk, `risk for ${record.marker.file}`).toBeDefined();
      }
    });
  });

  it("computes marker age from the blame commit date", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({ repoRoot: repo.root, now: NOW });
      const hot = result.markers.find((r) => r.marker.file === "src/hot.ts")!;
      // Committed 2023-04-07T09:00Z, harvested 2024-06-01T12:00Z -> 421 days.
      expect(hot.blame!.ageDays).toBe(421);
      expect(hot.blame!.author).toBe("Ada Lovelace");
      expect(hot.blame!.message).toBe("initial scaffold");
    });
  });

  it("reports blast radius and entry-point detection", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({ repoRoot: repo.root, now: NOW });
      const byFile = new Map(result.markers.map((r) => [r.marker.file, r]));

      const hot = byFile.get("src/hot.ts")!;
      expect(hot.deps!.directImporters).toBe(2); // main.ts + other.ts
      expect(hot.deps!.isEntryPoint).toBe(false);

      const main = byFile.get("src/main.ts")!;
      expect(main.deps!.directImporters).toBe(0);
      expect(main.deps!.isEntryPoint).toBe(true); // well-known entry name

      const cold = byFile.get("pkg/cold.py")!;
      expect(cold.deps!.directImporters).toBe(0);
      expect(cold.deps!.isEntryPoint).toBe(false); // generic module name
    });
  });

  it("ranks the churned, high-blast FIXME above the unimported HACK", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({ repoRoot: repo.root, now: NOW });
      const byFile = new Map(result.markers.map((r) => [r.marker.file, r]));
      const hot = byFile.get("src/hot.ts")!;
      const cold = byFile.get("pkg/cold.py")!;
      expect(hot.marker.kind).toBe("FIXME");
      // FIXME with 2 direct importers + recent churn outranks the unimported
      // HACK; the entry-point TODO (blast saturates at 1) still leads.
      expect(hot.risk!.score).toBeGreaterThan(cold.risk!.score);
      expect(hot.risk!.rank).toBeLessThan(cold.risk!.rank);
      // Ranks are contiguous 1..n and scores are non-increasing.
      const scores = result.markers.map((r) => r.risk!.score);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
      expect(result.markers.map((r) => r.risk!.rank)).toEqual([1, 2, 3]);
    });
  });

  it("builds a summary with byKind, byOwner and maxRisk", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({ repoRoot: repo.root, now: NOW });
      expect(result.summary.totalMarkers).toBe(3);
      expect(result.summary.byKind).toEqual({ FIXME: 1, TODO: 1, HACK: 1 });
      expect(result.summary.byOwner).toEqual({ ada: 1, bob: 1, carol: 1 });
      expect(result.summary.maxRisk).toBe(
        Math.max(...result.markers.map((r) => r.risk!.score))
      );
      expect(result.version).toBe(CORE_VERSION);
      expect(result.generatedAt).toBe(NOW.toISOString());
      expect(result.repoRoot).toBe(repo.root);
    });
  });

  it("honors a custom kinds filter", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const result = await harvest({
        repoRoot: repo.root,
        now: NOW,
        kinds: ["FIXME"]
      });
      expect(result.markers.length).toBe(1);
      expect(result.markers[0]!.marker.kind).toBe("FIXME");
      expect(result.summary.totalMarkers).toBe(1);
    });
  });

  it("works with injected adapters only (no default node adapters)", async () => {
    await withFixtureRepo(COMMITS, async (repo: FixtureRepo) => {
      const { createNodeFsAdapter } = await import("../src/fs.js");
      const { createExecGitAdapter } = await import("../src/git.js");
      const result = await harvest({
        repoRoot: repo.root,
        now: NOW,
        fs: createNodeFsAdapter(repo.root),
        git: createExecGitAdapter(repo.root)
      });
      expect(result.markers.length).toBe(3);
    });
  });

  it("returns an empty result for a repo with no markers", async () => {
    await withFixtureRepo(
      [
        {
          message: "clean commit",
          author: "Ada Lovelace",
          date: "2024-05-01T10:00:00+00:00",
          files: { "src/clean.ts": "export const x = 1;\n" }
        }
      ],
      async (repo: FixtureRepo) => {
        const result = await harvest({ repoRoot: repo.root, now: NOW });
        expect(result.markers).toEqual([]);
        expect(result.summary.totalMarkers).toBe(0);
        expect(result.summary.maxRisk).toBe(0);
      }
    );
  });
});