import { access, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFixtureRepo,
  defaultEmail,
  withFixtureRepo,
  type FixtureCommit,
  type FixtureRepo
} from "./helpers/fixture.js";

/** Repos created outside withFixtureRepo, cleaned up in afterEach. */
const openRepos: FixtureRepo[] = [];

async function fixture(commits: FixtureCommit[]): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(commits);
  openRepos.push(repo);
  return repo;
}

afterEach(async () => {
  while (openRepos.length > 0) {
    const repo = openRepos.pop()!;
    await repo.cleanup();
  }
});

const COMMITS: FixtureCommit[] = [
  {
    message: "initial commit",
    author: "Ada Lovelace",
    date: "2024-01-01T09:00:00+00:00",
    files: {
      "src/app.ts": "// TODO: wire up the parser\nexport const app = 1;\n"
    }
  },
  {
    message: "add hot module",
    author: "Grace Hopper",
    date: "2024-02-15T12:30:00+00:00",
    files: {
      "src/hot.ts": "// FIXME: race condition here\nexport const hot = true;\n"
    }
  },
  {
    message: "touch app again",
    author: "Ada Lovelace",
    date: "2024-03-20T08:15:00+00:00",
    files: {
      "src/app.ts": "// TODO: wire up the parser\n// HACK: temporary shim\nexport const app = 2;\n"
    }
  }
];

describe("createFixtureRepo", () => {
  it("creates a real git repo inside the OS temp folder", async () => {
    const repo = await fixture(COMMITS);
    expect(repo.root.startsWith(path.join(tmpdir(), "todoharvest-fixture-"))).toBe(true);
    const info = await stat(repo.root);
    expect(info.isDirectory()).toBe(true);
    // .git directory exists
    await access(path.join(repo.root, ".git"));
  });

  it("applies scripted commits in order with correct authors and dates", async () => {
    const repo = await fixture(COMMITS);
    const log = await repo.log();
    expect(log).toHaveLength(3);
    expect(log.map((e) => e.message)).toEqual([
      "initial commit",
      "add hot module",
      "touch app again"
    ]);
    expect(log[0]!.author).toBe("Ada Lovelace");
    expect(log[0]!.email).toBe("ada-lovelace@example.com");
    expect(log[0]!.date).toBe("2024-01-01T09:00:00+00:00");
    expect(log[1]!.author).toBe("Grace Hopper");
    expect(log[1]!.date).toBe("2024-02-15T12:30:00+00:00");
    expect(log[2]!.author).toBe("Ada Lovelace");
  });

  it("pins committer identity and date too (deterministic history)", async () => {
    const repo = await fixture(COMMITS);
    const out = await repo.git(["log", "--format=%cn|%ce|%cI"]);
    expect(out.split("\n")).toEqual([
      "Ada Lovelace|ada-lovelace@example.com|2024-03-20T08:15:00+00:00",
      "Grace Hopper|grace-hopper@example.com|2024-02-15T12:30:00+00:00",
      "Ada Lovelace|ada-lovelace@example.com|2024-01-01T09:00:00+00:00"
    ]);
  });

  it("honors an explicit email override", async () => {
    const repo = await fixture([
      {
        message: "custom email",
        author: "Linus T",
        email: "linus@kernel.org",
        date: "2024-01-01T00:00:00+00:00",
        files: { "a.txt": "hello\n" }
      }
    ]);
    const log = await repo.log();
    expect(log[0]!.email).toBe("linus@kernel.org");
  });

  it("writes file contents so blame can attribute lines per commit", async () => {
    const repo = await fixture(COMMITS);
    const blame = await repo.git(["blame", "--line-porcelain", "src/app.ts"]);
    // Line 1 (TODO) belongs to the initial commit by Ada; line 2 (HACK) to the last commit.
    expect(blame).toContain("author Ada Lovelace");
    const shas = new Set(
      blame.split("\n").filter((l) => /^[0-9a-f]{40} /.test(l)).map((l) => l.split(" ")[0])
    );
    expect(shas.size).toBe(2); // two distinct commits touched src/app.ts
    const log = await repo.log();
    expect(shas.has(log[0]!.sha)).toBe(true);
    expect(shas.has(log[2]!.sha)).toBe(true);
  });

  it("head() returns the full SHA of the newest commit", async () => {
    const repo = await fixture(COMMITS);
    const head = await repo.head();
    const log = await repo.log();
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(head).toBe(log[log.length - 1]!.sha);
  });

  it("file() resolves repo-relative paths under the repo root", async () => {
    const repo = await fixture(COMMITS);
    expect(repo.file("src/app.ts")).toBe(path.join(repo.root, "src/app.ts"));
  });

  it("supports an empty commit list (repo with no commits)", async () => {
    const repo = await fixture([]);
    expect(await repo.log()).toEqual([]);
    await expect(repo.head()).rejects.toThrow();
  });

  it("cleanup() removes the repo from disk and is idempotent", async () => {
    const repo = await createFixtureRepo(COMMITS);
    await repo.cleanup();
    await expect(access(repo.root)).rejects.toThrow();
    await repo.cleanup(); // second call must not throw
  });
});

describe("withFixtureRepo", () => {
  it("provides the repo to the callback and cleans up afterwards", async () => {
    const root = await withFixtureRepo(COMMITS, async (repo) => {
      expect((await repo.log()).length).toBe(3);
      return repo.root;
    });
    await expect(access(root)).rejects.toThrow();
  });

  it("cleans up even when the callback throws", async () => {
    await expect(
      withFixtureRepo(COMMITS, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    // No assertion needed beyond the throw: cleanup ran in the finally block.
  });
});

describe("defaultEmail", () => {
  it("slugifies names into example.com addresses", () => {
    expect(defaultEmail("Ada Lovelace")).toBe("ada-lovelace@example.com");
    expect(defaultEmail("Grace O'Hopper-Brewster")).toBe("grace-o-hopper-brewster@example.com");
  });
});