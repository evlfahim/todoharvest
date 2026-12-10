/**
 * Churn adapter tests: run against real throwaway git fixture repos so the
 * `git log --since --numstat` / `--name-only` parsing is exercised on real
 * git output.
 */

import { describe, expect, it } from "vitest";

import {
  ChurnAdapter,
  DEFAULT_WINDOW_DAYS,
  computeHotnessPercentiles,
  normalizeNumstatPath,
  parseLastTouched,
  parseLogNumstat
} from "../src/index.js";
import { createExecGitAdapter } from "../src/git.js";
import { withFixtureRepo, type FixtureCommit } from "./helpers/fixture.js";

/** Fixed "now" so window math is deterministic. */
const NOW = new Date("2024-03-10T12:00:00Z");

/** Build a fixture commit touching `file` on `date` with `lines` lines of content. */
function commitTouching(
  message: string,
  author: string,
  date: string,
  file: string,
  lines: number
): FixtureCommit {
  // Include the message so every commit changes the file (no empty commits).
  const content =
    `// ${message}\n` + Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  return { message, author, date, files: { [file]: content } };
}

describe("normalizeNumstatPath", () => {
  it("passes plain paths through", () => {
    expect(normalizeNumstatPath("src/a.ts")).toBe("src/a.ts");
  });

  it("resolves brace renames to the destination", () => {
    expect(normalizeNumstatPath("src/{a.ts => b.ts}")).toBe("src/b.ts");
  });

  it("resolves bare renames to the destination", () => {
    expect(normalizeNumstatPath("old/a.ts => new/a.ts")).toBe("new/a.ts");
  });
});

describe("parseLogNumstat", () => {
  it("aggregates commits, contributors and lines added per file", () => {
    const out = [
      "\x1eabc123\x1fAda\x1f2024-03-01T10:00:00Z",
      "3\t1\tsrc/hot.ts",
      "2\t0\tsrc/quiet.ts",
      "\x1edef456\x1fGrace\x1f2024-03-02T10:00:00Z",
      "5\t0\tsrc/hot.ts",
      ""
    ].join("\n");
    const stats = parseLogNumstat(out);
    expect(stats.size).toBe(2);
    const hot = stats.get("src/hot.ts")!;
    expect(hot.commits).toBe(2);
    expect(hot.contributors).toEqual(new Set(["Ada", "Grace"]));
    expect(hot.linesAdded).toBe(8);
    const quiet = stats.get("src/quiet.ts")!;
    expect(quiet.commits).toBe(1);
    expect(quiet.linesAdded).toBe(2);
  });

  it("counts binary files as zero lines added", () => {
    const out = "\x1eabc\x1fAda\x1f2024-03-01T10:00:00Z\n-\t-\timg/logo.png\n";
    const stats = parseLogNumstat(out);
    expect(stats.get("img/logo.png")!.linesAdded).toBe(0);
    expect(stats.get("img/logo.png")!.commits).toBe(1);
  });

  it("returns an empty map for empty output", () => {
    expect(parseLogNumstat("").size).toBe(0);
  });
});

describe("parseLastTouched", () => {
  it("keeps the newest date per file (log is newest-first)", () => {
    const out = [
      "\x1eaaa\x1f2024-03-05T00:00:00Z",
      "src/a.ts",
      "src/b.ts",
      "\x1ebbb\x1f2024-01-01T00:00:00Z",
      "src/a.ts",
      ""
    ].join("\n");
    const touched = parseLastTouched(out);
    expect(touched.get("src/a.ts")).toBe("2024-03-05T00:00:00Z");
    expect(touched.get("src/b.ts")).toBe("2024-03-05T00:00:00Z");
  });

  it("returns an empty map for empty output", () => {
    expect(parseLastTouched("").size).toBe(0);
  });
});

describe("computeHotnessPercentiles", () => {
  it("gives zero-commit files 0 and the hottest file 100", () => {
    const counts = new Map<string, number>([
      ["cold.ts", 0],
      ["mid.ts", 3],
      ["hot.ts", 9]
    ]);
    const p = computeHotnessPercentiles(counts);
    expect(p.get("cold.ts")).toBe(0);
    // Only two files have commits: the lower one ranks below all hot files.
    expect(p.get("mid.ts")).toBe(0);
    expect(p.get("hot.ts")).toBe(100);
  });

  it("scores a single hot file 100", () => {
    const p = computeHotnessPercentiles(new Map([["only.ts", 4]]));
    expect(p.get("only.ts")).toBe(100);
  });

  it("scores every file 0 when nothing is hot", () => {
    const p = computeHotnessPercentiles(new Map([["a.ts", 0], ["b.ts", 0]]));
    expect(p.get("a.ts")).toBe(0);
    expect(p.get("b.ts")).toBe(0);
  });

  it("ties share the same percentile", () => {
    const p = computeHotnessPercentiles(
      new Map([
        ["a.ts", 5],
        ["b.ts", 5],
        ["c.ts", 1]
      ])
    );
    expect(p.get("a.ts")).toBe(p.get("b.ts"));
    expect(p.get("c.ts")).toBe(0);
  });
});

describe("ChurnAdapter on a fixture repo", () => {
  // Hot file: 3 commits inside the 90-day window (Jan 10 .. Mar 10), two authors.
  // Quiet file: 1 commit inside the window.
  // Old file: last touched in 2023, outside the window.
  const commits: FixtureCommit[] = [
    commitTouching("initial", "Ada", "2023-06-01T10:00:00Z", "src/old.ts", 10),
    commitTouching("add quiet", "Ada", "2024-02-01T10:00:00Z", "src/quiet.ts", 5),
    commitTouching("hot 1", "Ada", "2024-02-10T10:00:00Z", "src/hot.ts", 10),
    commitTouching("hot 2", "Grace", "2024-02-20T10:00:00Z", "src/hot.ts", 10),
    commitTouching("hot 3", "Ada", "2024-03-01T10:00:00Z", "src/hot.ts", 10)
  ];

  it("computes commits, contributors, lastTouched, slope and percentile per file", async () => {
    await withFixtureRepo(commits, async (repo) => {
      const churn = new ChurnAdapter(createExecGitAdapter(repo.root));
      const all = await churn.allFileChurn({ now: NOW });

      const hot = all.get("src/hot.ts")!;
      expect(hot.commits90d).toBe(3);
      expect(hot.contributors90d).toBe(2);
      expect(hot.lastTouched).toBe("2024-03-01T10:00:00+00:00");
      // numstat counts changed lines: the create commit adds 11 lines, each
      // later commit only rewrites the message line (1 added, 1 deleted).
      expect(hot.linesAddedSlope).toBeCloseTo(13 / 90, 3);
      expect(hot.hotnessPercentile).toBe(100);

      const quiet = all.get("src/quiet.ts")!;
      expect(quiet.commits90d).toBe(1);
      expect(quiet.contributors90d).toBe(1);
      expect(quiet.lastTouched).toBe("2024-02-01T10:00:00+00:00");
      expect(quiet.hotnessPercentile).toBe(0);

      // Old file has no commits in the window, so it is absent from allFileChurn.
      expect(all.has("src/old.ts")).toBe(false);
    });
  });

  it("fileChurn reports zeroed stats but keeps lastTouched for files outside the window", async () => {
    await withFixtureRepo(commits, async (repo) => {
      const churn = new ChurnAdapter(createExecGitAdapter(repo.root));
      const old = await churn.fileChurn("src/old.ts", { now: NOW });
      expect(old.commits90d).toBe(0);
      expect(old.contributors90d).toBe(0);
      expect(old.linesAddedSlope).toBe(0);
      expect(old.hotnessPercentile).toBe(0);
      expect(old.lastTouched).toBe("2023-06-01T10:00:00+00:00");

      const unknown = await churn.fileChurn("src/never.ts", { now: NOW });
      expect(unknown.lastTouched).toBe("");
    });
  });

  it("honors a custom window that excludes recent commits", async () => {
    await withFixtureRepo(commits, async (repo) => {
      const churn = new ChurnAdapter(createExecGitAdapter(repo.root));
      // A 10-day window ending 2024-02-15 only contains the Feb 10 commit.
      const all = await churn.allFileChurn({ windowDays: 10, now: new Date("2024-02-15T00:00:00Z") });
      expect(all.get("src/hot.ts")!.commits90d).toBe(1);
      expect(all.has("src/quiet.ts")).toBe(false);
    });
  });

  it("caches git output: repeated calls cost no extra git invocations", async () => {
    await withFixtureRepo(commits, async (repo) => {
      let calls = 0;
      const counting = {
        async run(args: string[]): Promise<string> {
          calls += 1;
          return createExecGitAdapter(repo.root).run(args);
        }
      };
      const churn = new ChurnAdapter(counting);
      await churn.allFileChurn({ now: NOW });
      const callsAfterFirst = calls;
      const second = await churn.allFileChurn({ now: NOW });
      expect(calls).toBe(callsAfterFirst); // no new git calls
      expect(second.get("src/hot.ts")!.commits90d).toBe(3);

      // clearCache forces a refresh.
      churn.clearCache();
      await churn.allFileChurn({ now: NOW });
      expect(calls).toBeGreaterThan(callsAfterFirst);
    });
  });

  it("handles a repo with no commits in the window gracefully", async () => {
    await withFixtureRepo(
      [commitTouching("ancient", "Ada", "2020-01-01T10:00:00Z", "src/ancient.ts", 3)],
      async (repo) => {
        const churn = new ChurnAdapter(createExecGitAdapter(repo.root));
        const all = await churn.allFileChurn({ now: NOW });
        expect(all.size).toBe(0);
        const info = await churn.fileChurn("src/ancient.ts", { now: NOW });
        expect(info.commits90d).toBe(0);
        expect(info.lastTouched).toBe("2020-01-01T10:00:00+00:00");
      }
    );
  });

  it("exposes the default window as 90 days", () => {
    expect(DEFAULT_WINDOW_DAYS).toBe(90);
  });
});