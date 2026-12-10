/**
 * Blame adapter tests: real `git blame --line-porcelain` against throwaway
 * fixture repos, plus porcelain parsing and blob-hash cache behavior.
 */

import { describe, expect, it } from "vitest";
import {
  BlameAdapter,
  parsePorcelain,
  toBlameInfo,
  createExecGitAdapter,
  type GitAdapter
} from "../src/index.js";
import { withFixtureRepo, type FixtureRepo } from "./helpers/fixture.js";

const COMMITS = [
  {
    message: "initial commit",
    author: "Ada Lovelace",
    date: "2024-01-01T10:00:00+00:00",
    files: {
      "src/app.ts": [
        "// TODO: refactor this",
        "export const a = 1;",
        "// FIXME: broken here",
        "export const b = 2;"
      ].join("\n")
    }
  },
  {
    message: "second pass by Grace",
    author: "Grace Hopper",
    date: "2024-03-01T10:00:00+00:00",
    files: {
      "src/app.ts": [
        "// TODO: refactor this",
        "export const a = 1;",
        "// FIXME: broken here",
        "export const b = 2;",
        "// HACK: quick workaround"
      ].join("\n")
    }
  }
];

/** Build a blame adapter backed by the real git CLI for a fixture repo. */
function adapterFor(repo: FixtureRepo): BlameAdapter {
  return new BlameAdapter(createExecGitAdapter(repo.root));
}

describe("parsePorcelain", () => {
  it("parses a synthetic porcelain record", () => {
    const out = [
      "abc123def4567890abc123def4567890abc123de 1 1",
      "author Ada Lovelace",
      "author-mail <ada@example.com>",
      "author-time 1704103200",
      "author-tz +0000",
      "committer Ada Lovelace",
      "committer-mail <ada@example.com>",
      "committer-time 1704103200",
      "summary initial commit",
      "\t// TODO: refactor this",
      "",
      "abc123def4567890abc123def4567890abc123de 2 2",
      "author Grace Hopper",
      "author-mail <grace@example.com>",
      "author-time 1709287200",
      "summary second pass by Grace",
      "\texport const a = 1;",
      ""
    ].join("\n");

    const parsed = parsePorcelain(out);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      commit: "abc123def4567890abc123def4567890abc123de",
      line: 1,
      author: "Ada Lovelace",
      authorEmail: "ada@example.com",
      authorTime: 1704103200,
      message: "initial commit"
    });
    expect(parsed[1]).toMatchObject({
      line: 2,
      author: "Grace Hopper",
      authorEmail: "grace@example.com",
      message: "second pass by Grace"
    });
  });

  it("returns an empty array for empty output", () => {
    expect(parsePorcelain("")).toEqual([]);
  });

  it("ignores boundary and previous records", () => {
    const out = [
      "0000000000000000000000000000000000000000 1 1",
      "author Not Committed Yet",
      "author-mail <none>",
      "author-time 0",
      "summary Not Committed Yet",
      "\t// TODO: uncommitted",
      "",
      "abc123def4567890abc123def4567890abc123de 2 1",
      "author Ada Lovelace",
      "author-mail <ada@example.com>",
      "author-time 1704103200",
      "summary initial commit",
      "\texport const a = 1;",
      ""
    ].join("\n");
    const parsed = parsePorcelain(out);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.line).toBe(2);
  });
});

describe("toBlameInfo", () => {
  it("computes age in whole days at the given now", () => {
    const info = toBlameInfo(
      {
        commit: "abc",
        line: 1,
        author: "Ada",
        authorEmail: "ada@example.com",
        authorTime: 1704103200, // 2024-01-01T10:00:00Z
        message: "initial commit"
      },
      new Date("2024-01-11T10:00:00Z")
    );
    expect(info.ageDays).toBe(10);
    expect(info.date).toBe("2024-01-01T10:00:00.000Z");
    expect(info.author).toBe("Ada");
    expect(info.authorEmail).toBe("ada@example.com");
    expect(info.commit).toBe("abc");
    expect(info.message).toBe("initial commit");
  });

  it("clamps negative ages to zero", () => {
    const info = toBlameInfo(
      {
        commit: "abc",
        line: 1,
        author: "Ada",
        authorEmail: "ada@example.com",
        authorTime: 1704103200,
        message: "future"
      },
      new Date("2023-12-01T10:00:00Z")
    );
    expect(info.ageDays).toBe(0);
  });
});

describe("BlameAdapter against a fixture repo", () => {
  it("extracts author, email, commit, date and message per marker line", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const blame = adapterFor(repo);
      const info = await blame.blameLine("src/app.ts", 1);
      expect(info).toBeDefined();
      expect(info!.author).toBe("Ada Lovelace");
      expect(info!.authorEmail).toBe("ada-lovelace@example.com");
      expect(info!.date).toBe("2024-01-01T10:00:00.000Z");
      expect(info!.message).toBe("initial commit");
      expect(info!.commit).toMatch(/^[0-9a-f]{40}$/);
    });
  });

  it("attributes lines changed by a later commit to that commit's author", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const blame = adapterFor(repo);
      const info = await blame.blameLine("src/app.ts", 5);
      expect(info!.author).toBe("Grace Hopper");
      expect(info!.authorEmail).toBe("grace-hopper@example.com");
      expect(info!.message).toBe("second pass by Grace");
      expect(info!.date).toBe("2024-03-01T10:00:00.000Z");
    });
  });

  it("computes marker age in days at harvest time", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const blame = adapterFor(repo);
      const info = await blame.blameLine("src/app.ts", 3, new Date("2024-03-31T10:00:00Z"));
      expect(info!.ageDays).toBe(90); // 2024-01-01 -> 2024-03-31
    });
  });

  it("returns undefined for out-of-range lines", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const blame = adapterFor(repo);
      expect(await blame.blameLine("src/app.ts", 999)).toBeUndefined();
    });
  });

  it("blameFile returns one record per line in order", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      const blame = adapterFor(repo);
      const lines = await blame.blameFile("src/app.ts");
      expect(lines.map((l) => l.line)).toEqual([1, 2, 3, 4, 5]);
      expect(lines.map((l) => l.author)).toEqual([
        "Ada Lovelace",
        "Ada Lovelace",
        "Ada Lovelace",
        "Grace Hopper",
        "Grace Hopper"
      ]);
    });
  });

  it("caches by blob hash: a second blame makes no git call", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      let calls = 0;
      const counting: GitAdapter = {
        async run(args: string[]): Promise<string> {
          calls += 1;
          return createExecGitAdapter(repo.root).run(args);
        }
      };
      const blame = new BlameAdapter(counting);

      const first = await blame.blameFile("src/app.ts");
      expect(calls).toBe(2); // hash-object + blame
      const second = await blame.blameFile("src/app.ts");
      expect(calls).toBe(3); // hash-object re-checked; blame skipped (cache hit)
      expect(second).toEqual(first);
      expect(blame.cacheSize()).toBe(1);
    });
  });

  it("refreshes the cache when the file content changes", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      let calls = 0;
      const counting: GitAdapter = {
        async run(args: string[]): Promise<string> {
          calls += 1;
          return createExecGitAdapter(repo.root).run(args);
        }
      };
      const blame = new BlameAdapter(counting);

      await blame.blameFile("src/app.ts");
      expect(calls).toBe(2);

      // Change the file on disk: new content -> new blob hash -> cache miss.
      const { writeFile } = await import("node:fs/promises");
      await writeFile(repo.file("src/app.ts"), "export const a = 1;\n", "utf8");
      await blame.blameFile("src/app.ts");
      // hash-object + blame re-run because the blob hash changed.
      expect(calls).toBe(4);
      expect(blame.cacheSize()).toBe(1);
    });
  });

  it("clearCache forces a re-blame", async () => {
    await withFixtureRepo(COMMITS, async (repo) => {
      let calls = 0;
      const counting: GitAdapter = {
        async run(args: string[]): Promise<string> {
          calls += 1;
          return createExecGitAdapter(repo.root).run(args);
        }
      };
      const blame = new BlameAdapter(counting);

      await blame.blameFile("src/app.ts");
      expect(calls).toBe(2);
      blame.clearCache();
      expect(blame.cacheSize()).toBe(0);
      await blame.blameFile("src/app.ts");
      expect(calls).toBe(4);
      expect(blame.cacheSize()).toBe(1);
    });
  });

  it("works with a fully injected GitAdapter (no git CLI)", async () => {
    // Capture the real porcelain output once, then replay it through a
    // fake adapter to prove the core never depends on the CLI itself.
    await withFixtureRepo(COMMITS, async (repo) => {
      const real = createExecGitAdapter(repo.root);
      const porcelain = await real.run(["blame", "--line-porcelain", "--", "src/app.ts"]);
      const blob = (await real.run(["hash-object", "--", "src/app.ts"])).trim();

      const fake: GitAdapter = {
        async run(args: string[]): Promise<string> {
          if (args[0] === "hash-object") return blob;
          if (args[0] === "blame") return porcelain;
          throw new Error(`unexpected git call: ${args.join(" ")}`);
        }
      };
      const blame = new BlameAdapter(fake);
      const info = await blame.blameLine("src/app.ts", 1);
      expect(info!.author).toBe("Ada Lovelace");
      expect(info!.message).toBe("initial commit");
    });
  });
});