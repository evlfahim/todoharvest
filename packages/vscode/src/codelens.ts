/**
 * Code lens provider for TodoHarvest.
 *
 * Shows a risk lens above every line that carries a marker, e.g.
 * "⚠ TODO risk 72 — @ada — 3 importers". Clicking a lens opens the marker
 * and offers the copy-issue-body command via the tree view context menu.
 *
 * Pure data-shaping over @todoharvest/core types; the vscode API is injected
 * so the module stays testable.
 */

import type { HarvestResult, MarkerRecord } from "@todoharvest/core";
import * as nodePath from "node:path";

/** Index markers by "file:line" for O(1) lens lookups. */
export function indexMarkersByLocation(
  result: HarvestResult
): Map<string, MarkerRecord> {
  const index = new Map<string, MarkerRecord>();
  for (const record of result.markers) {
    index.set(`${record.marker.file}:${record.marker.line}`, record);
  }
  return index;
}

/**
 * Map a document's absolute fsPath back to the repo-relative POSIX path the
 * core keys markers by (VS Code reports OS separators; the core uses "/").
 */
export function toRepoRelative(fsPath: string, repoRoot: string): string {
  const rel = nodePath.relative(repoRoot, fsPath);
  return rel.split(nodePath.sep).join("/");
}

/** One-line lens label for a marker record. */
export function lensLabel(record: MarkerRecord): string {
  const m = record.marker;
  const score = record.risk?.score ?? "?";
  const bits: string[] = [`${m.kind} risk ${score}`];
  if (m.owner) bits.push(`@${m.owner}`);
  if (record.deps) {
    const importers = record.deps.directImporters + record.deps.transitiveImporters;
    if (importers > 0) bits.push(`${importers} importer${importers === 1 ? "" : "s"}`);
  }
  return `⚠ ${bits.join(" — ")}`;
}

/**
 * Build the vscode CodeLensProvider. `vscode` is injected so this module has
 * no static import of the API and can be exercised headlessly.
 */
export function createCodeLensProvider(
  vscode: any,
  getLatest: () => { result: HarvestResult | undefined; repoRoot: string | undefined }
): any {
  const onDidChangeCodeLenses = new vscode.EventEmitter();
  const provider = {
    onDidChangeCodeLenses: onDidChangeCodeLenses.event,
    refresh(): void {
      onDidChangeCodeLenses.fire();
    },
    provideCodeLenses(document: any): any[] {
      const { result, repoRoot } = getLatest();
      if (!result || repoRoot === undefined) return [];
      const index: Map<string, MarkerRecord> = indexMarkersByLocation(result);
      const rel = toRepoRelative(document.uri.fsPath as string, repoRoot);
      const lenses: any[] = [];
      const totalLines = document.lineCount as number;
      for (let line = 0; line < totalLines; line++) {
        const record = index.get(`${rel}:${line + 1}`);
        if (!record) continue;
        const range = new vscode.Range(line, 0, line, 0);
        const lens = new vscode.CodeLens(range, {
          command: "todoharvest.openMarker",
          title: lensLabel(record),
          arguments: [record.marker.file, record.marker.line]
        });
        lenses.push(lens);
      }
      return lenses;
    },
    resolveCodeLens(codeLens: any): any {
      return codeLens;
    }
  };
  return { provider, onDidChangeCodeLenses };
}