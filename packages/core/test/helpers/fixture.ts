/**
 * Throwaway git fixture repo builder, shared by every git-dependent test.
 *
 * Creates a real git repository inside the OS temp folder with scripted
 * commits, authors and dates, so blame/churn/deps tests run against real
 * `git` output without touching the developer's own repo. Every repo MUST be
 * cleaned up with `cleanup()` (or via `withFixtureRepo`) so no scratch state
 * is ever left behind.
 */

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** One scripted commit in a fixture repo. */
export interface FixtureCommit {
  /** Commit message (subject line). */
  message: string;
  /** Author name for this commit. */
  author: string;
  /** Author email; defaults to "<author-slug>@example.com". */
  email?: string;
  /** ISO 8601 date used for BOTH author and committer date (e.g. "2024-01-15T10:00:00+00:00"). */
  date: string;
  /** Files written in this commit: repo-relative path -> full file content. */
  files: Record<string, string>;
}

/** A live fixture repo on disk. Always call `cleanup()` when done. */
export interface FixtureRepo {
  /** Absolute path of the repo root (inside the OS temp folder). */
  root: string;
  /** Run `git <args...>` inside the repo; resolves with trimmed stdout. */
  git(args: string[]): Promise<string>;
  /** Full SHA of HEAD. */
  head(): Promise<string>;
  /** Commit log, oldest first: `{ sha, author, email, date, message }`. */
  log(): Promise<FixtureLogEntry[]>;
  /** Absolute path for a repo-relative file path. */
  file(relPath: string): string;
  /** Recursively delete the repo from disk. Idempotent. */
  cleanup(): Promise<void>;
}

/** One entry of `FixtureRepo.log()`. */
export interface FixtureLogEntry {
  sha: string;
  author: string;
  email: string;
  /** Author date, ISO 8601. */
  date: string;
  /** Commit subject (first line of the message). */
  message: string;
}

/** Default author email derived from a name, e.g. "Ada Lovelace" -> "ada-lovelace@example.com". */
export function defaultEmail(author: string): string {
  return `${author.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}@example.com`;
}

/**
 * Create a throwaway git repo in the OS temp folder and apply `commits` in
 * order. Author/committer identity and dates are pinned per commit, so the
 * resulting history is fully deterministic.
 */
export async function createFixtureRepo(commits: FixtureCommit[]): Promise<FixtureRepo> {
  const root = await mkdtemp(path.join(tmpdir(), "todoharvest-fixture-"));

  const git = async (args: string[]): Promise<string> => {
    const { stdout } = await execFileAsync("git", args, {
      cwd: root,
      // Keep the fixture hermetic: ignore any global config the host has.
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: root
      }
    });
    return stdout.trim();
  };

  await git(["init", "--initial-branch=main"]);
  await git(["config", "core.autocrlf", "false"]);
  await git(["config", "commit.gpgsign", "false"]);

  for (const commit of commits) {
    for (const [relPath, content] of Object.entries(commit.files)) {
      const abs = path.join(root, relPath);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
    }
    await git(["add", "-A"]);
    const env = {
      GIT_AUTHOR_NAME: commit.author,
      GIT_AUTHOR_EMAIL: commit.email ?? defaultEmail(commit.author),
      GIT_AUTHOR_DATE: commit.date,
      GIT_COMMITTER_NAME: commit.author,
      GIT_COMMITTER_EMAIL: commit.email ?? defaultEmail(commit.author),
      GIT_COMMITTER_DATE: commit.date
    };
    const { stdout } = await execFileAsync("git", ["commit", "-m", commit.message], {
      cwd: root,
      env: { ...process.env, ...env }
    });
    // execFile stdout for `git commit` goes to stderr on some git versions;
    // nothing to parse here, but keep the reference to avoid lint noise.
    void stdout;
  }

  let cleaned = false;
  const repo: FixtureRepo = {
    root,
    git,
    async head(): Promise<string> {
      return git(["rev-parse", "HEAD"]);
    },
    async log(): Promise<FixtureLogEntry[]> {
      const sep = "\x1f"; // unit separator between fields
      const recSep = "\x1e"; // record separator between commits
      let out: string;
      try {
        out = await git([
          "log",
          "--reverse",
          `--format=%H${sep}%an${sep}%ae${sep}%aI${sep}%s${recSep}`
        ]);
      } catch {
        return []; // repo has no commits yet
      }
      if (out === "") return [];
      return out
        .split(recSep)
        .map((rec) => rec.trim())
        .filter((rec) => rec !== "")
        .map((rec) => {
          const [sha, author, email, date, message] = rec.split(sep);
          return { sha: sha!, author: author!, email: email!, date: date!, message: message! };
        });
    },
    file(relPath: string): string {
      return path.join(root, relPath);
    },
    async cleanup(): Promise<void> {
      if (cleaned) return;
      cleaned = true;
      await rm(root, { recursive: true, force: true });
    }
  };

  return repo;
}

/**
 * Run `fn` against a fresh fixture repo and always clean it up afterwards.
 * Prefer this over manual create/cleanup pairs in tests.
 */
export async function withFixtureRepo<T>(
  commits: FixtureCommit[],
  fn: (repo: FixtureRepo) => Promise<T>
): Promise<T> {
  const repo = await createFixtureRepo(commits);
  try {
    return await fn(repo);
  } finally {
    await repo.cleanup();
  }
}

/** A unique scratch name, useful when a test needs its own temp path. */
export function scratchName(prefix = "todoharvest-scratch"): string {
  return `${prefix}-${randomUUID()}`;
}