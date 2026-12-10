/**
 * Git access abstraction.
 *
 * The core engine never shells out to git directly: everything goes through
 * a `GitAdapter`, so the CLI can use the real `git` CLI while a VS Code
 * extension, GitHub Action or browser worker can inject their own shim
 * (e.g. isomorphic-git or a fetch-based API).
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Porcelain output for a large file can exceed the 1 MiB default. */
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/**
 * Minimal git interface the core needs. Implementations must resolve with
 * stdout (untrimmed is fine; callers trim) and reject when the command fails.
 */
export interface GitAdapter {
  /** Run `git <args...>` and resolve with stdout. */
  run(args: string[]): Promise<string>;
}

/**
 * Default adapter: shells out to the `git` CLI inside `cwd`.
 * This is the only place in core that touches node:child_process.
 */
export function createExecGitAdapter(cwd: string): GitAdapter {
  return {
    async run(args: string[]): Promise<string> {
      const { stdout } = await execFileAsync("git", args, {
        cwd,
        maxBuffer: MAX_BUFFER_BYTES
      });
      return stdout;
    }
  };
}