/**
 * Filesystem access abstraction.
 *
 * The core engine never touches node:fs directly: everything goes through an
 * `FsAdapter`, so the CLI can use the real filesystem while a VS Code
 * extension, GitHub Action or browser worker can inject their own shim
 * (e.g. an in-memory map or a fetch-based virtual FS).
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Minimal filesystem interface the core needs. Implementations resolve with
 * the file content as UTF-8 text, or `null` when the file does not exist
 * (or cannot be read).
 */
export interface FsAdapter {
  /** Read a repo-relative file; `null` when missing/unreadable. */
  readFile(relPath: string): Promise<string | null>;
}

/**
 * Default adapter: reads real files under `root`. This is the only place in
 * core that touches node:fs.
 */
export function createNodeFsAdapter(root: string): FsAdapter {
  return {
    async readFile(relPath: string): Promise<string | null> {
      try {
        return await readFile(path.join(root, relPath), "utf8");
      } catch {
        return null;
      }
    }
  };
}