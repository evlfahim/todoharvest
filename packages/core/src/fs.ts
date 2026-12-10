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
  /**
   * List repo-relative file paths under an optional directory prefix
   * (`""` = repo root). Used by the deps scanner to discover source files;
   * adapters that cannot enumerate (e.g. virtual FS) may return [].
   */
  listFiles?(dir?: string): Promise<string[]>;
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
    },
    async listFiles(dir = ""): Promise<string[]> {
      const { readdir } = await import("node:fs/promises");
      const out: string[] = [];
      const walk = async (rel: string): Promise<void> => {
        let entries;
        try {
          entries = await readdir(path.join(root, rel), { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
          if (entry.isDirectory()) await walk(child);
          else if (entry.isFile()) out.push(child);
        }
      };
      await walk(dir);
      return out;
    }
  };
}