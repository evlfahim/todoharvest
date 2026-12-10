/**
 * Tree view provider for the TodoHarvest sidebar.
 *
 * Renders the ranked HarvestResult as a two-level tree:
 *   file (with marker count) -> marker (kind, risk, owner, text)
 *
 * Pure data-shaping over @todoharvest/core types; the only vscode API used
 * here is TreeItem/TreeDataProvider/EventEmitter, all injected by the caller
 * so the module stays testable.
 */

import type { HarvestResult, MarkerRecord } from "@todoharvest/core";

/** Minimal structural type for the vscode TreeItem we build. */
export interface TreeItemLike {
  label: string;
  id: string;
  command?: { command: string; title: string; arguments?: unknown[] };
  tooltip?: string;
  contextValue?: string;
  iconPath?: unknown;
  collapsibleState?: unknown;
}

/** A file-level node: one entry per file with markers. */
export interface FileNode {
  kind: "file";
  file: string;
  records: MarkerRecord[];
}

/** A marker-level node: one entry per harvested marker. */
export interface MarkerNode {
  kind: "marker";
  file: string;
  record: MarkerRecord;
}

/** Any tree node the provider can render. */
export type HarvestNode = FileNode | MarkerNode;

/** Group ranked records by file, preserving risk order within each file. */
export function groupByFile(result: HarvestResult): Map<string, MarkerRecord[]> {
  const byFile = new Map<string, MarkerRecord[]>();
  for (const record of result.markers) {
    const list = byFile.get(record.marker.file);
    if (list) list.push(record);
    else byFile.set(record.marker.file, [record]);
  }
  return byFile;
}

/** One-line label for a marker node, e.g. "TODO risk 72 — fix the parser (@ada)". */
export function markerLabel(record: MarkerRecord): string {
  const m = record.marker;
  const score = record.risk?.score ?? "?";
  const owner = m.owner ? ` (@${m.owner})` : "";
  const text = m.comment !== "" ? ` — ${m.comment}` : "";
  return `${m.kind} risk ${score}${text}${owner}`;
}

/** Tooltip for a marker node: the full risk breakdown when available. */
export function markerTooltip(record: MarkerRecord): string {
  const m = record.marker;
  const lines = [`${m.kind} in ${m.file}:${m.line}`, m.text];
  if (record.blame) {
    lines.push(
      `blame: ${record.blame.author}, ${record.blame.date.slice(0, 10)} (${record.blame.ageDays}d old)`
    );
  }
  if (record.risk) {
    const parts = Object.entries(record.risk.breakdown).map(([k, v]) => `${k} ${v}`);
    lines.push(`risk ${record.risk.score} (rank #${record.risk.rank}): ${parts.join(", ")}`);
  }
  return lines.join("\n");
}

/**
 * Build the vscode TreeDataProvider. `vscode` is injected so this module has
 * no static import of the API and can be exercised headlessly.
 */
export function createTreeDataProvider(
  vscode: any,
  getLatest: () => HarvestResult | undefined
): any {
  const onDidChangeTreeData = new vscode.EventEmitter();
  const provider = {
    onDidChangeTreeData: onDidChangeTreeData.event,
    refresh(): void {
      onDidChangeTreeData.fire(undefined);
    },
    getTreeItem(node: HarvestNode): TreeItemLike {
      if (node.kind === "file") {
        const item = new vscode.TreeItem(
          `${node.file} (${node.records.length})`,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.id = `file:${node.file}`;
        item.contextValue = "todoharvestFile";
        return item;
      }
      const m = node.record.marker;
      const item = new vscode.TreeItem(
        markerLabel(node.record),
        vscode.TreeItemCollapsibleState.None
      );
      item.id = `marker:${m.file}:${m.line}`;
      item.tooltip = markerTooltip(node.record);
      item.contextValue = "todoharvestMarker";
      item.command = {
        command: "todoharvest.openMarker",
        title: "Open marker",
        arguments: [m.file, m.line]
      };
      return item;
    },
    getChildren(node?: HarvestNode): HarvestNode[] {
      const result = getLatest();
      if (!result) return [];
      if (!node) {
        const nodes: HarvestNode[] = [];
        for (const [file, records] of groupByFile(result)) {
          nodes.push({ kind: "file", file, records });
        }
        return nodes;
      }
      if (node.kind === "file") {
        return node.records.map((record) => ({
          kind: "marker" as const,
          file: node.file,
          record
        }));
      }
      return [];
    },
    getParent(): HarvestNode | undefined {
      return undefined;
    }
  };
  return { provider, onDidChangeTreeData };
}