/**
 * VS Code extension shell — a thin wrapper over @todoharvest/core.
 *
 * The core has no `vscode` import; this file is the only place the API is
 * touched. Responsibilities:
 *  - run harvest() over the workspace folder (with the on-disk cache)
 *  - render the ranked result in a sidebar tree view (file -> marker)
 *  - show risk code lenses above marker lines
 *  - commands: refresh, open a marker, and "Copy GitHub issue body"
 *
 * Everything data-shaped lives in tree.ts / codelens.ts so the shell stays
 * small and the core stays host-agnostic.
 */

import * as vscode from "vscode";
import {
  CORE_VERSION,
  harvest,
  renderIssueBody,
  type HarvestResult,
  type MarkerRecord
} from "@todoharvest/core";
import { createTreeDataProvider } from "./tree.js";
import { createCodeLensProvider } from "./codelens.js";

/** The single command id used by tree items, lenses and the palette. */
export const OPEN_MARKER_COMMAND = "todoharvest.openMarker";
export const REFRESH_COMMAND = "todoharvest.refresh";
export const COPY_ISSUE_COMMAND = "todoharvest.copyIssueBody";

/** Mutable extension state, shared by every provider via closures. */
interface HarvestState {
  result: HarvestResult | undefined;
  repoRoot: string | undefined;
  busy: boolean;
}

/**
 * Run a harvest over the first workspace folder and return the result.
 * Exported for the headless harness and tests.
 */
export async function runHarvest(repoRoot: string, cacheDir?: string): Promise<HarvestResult> {
  return harvest({
    repoRoot,
    ...(cacheDir ? { cacheDir } : {})
  });
}

/** Copy the GitHub issue body for a marker to the clipboard. */
export async function copyIssueBody(record: MarkerRecord): Promise<void> {
  await vscode.env.clipboard.writeText(renderIssueBody(record));
  vscode.window.showInformationMessage(
    `TodoHarvest: issue body for ${record.marker.file}:${record.marker.line} copied to clipboard`
  );
}

/** Open a marker line in the editor and reveal it. */
export async function openMarker(
  file: string,
  line: number,
  repoRoot: string | undefined
): Promise<void> {
  if (repoRoot === undefined) return;
  const path = await import("node:path");
  const uri = vscode.Uri.file(path.join(repoRoot, file));
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  const position = new vscode.Position(Math.max(0, line - 1), 0);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
}

export function activate(context: vscode.ExtensionContext): void {
  const state: HarvestState = { result: undefined, repoRoot: undefined, busy: false };

  const getLatest = (): HarvestResult | undefined => state.result;

  const tree = createTreeDataProvider(vscode, getLatest);
  const lenses = createCodeLensProvider(vscode, () => ({
    result: state.result,
    repoRoot: state.repoRoot
  }));

  /** Re-run the harvest and refresh every view. */
  const refresh = async (): Promise<void> => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      vscode.window.showWarningMessage("TodoHarvest: open a folder first");
      return;
    }
    if (state.busy) return;
    state.busy = true;
    try {
      state.repoRoot = folder.uri.fsPath;
      const cacheDir = vscode.Uri.joinPath(context.globalStorageUri, "cache").fsPath;
      state.result = await runHarvest(state.repoRoot, cacheDir);
      tree.provider.refresh();
      lenses.provider.refresh();
      vscode.window.setStatusBarMessage(
        `TodoHarvest: ${state.result.summary.totalMarkers} markers, max risk ${state.result.summary.maxRisk}`,
        5000
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`TodoHarvest: harvest failed: ${message}`);
    } finally {
      state.busy = false;
    }
  };

  context.subscriptions.push(
    vscode.window.createTreeView("todoharvest.markers", {
      treeDataProvider: tree.provider
    }),
    vscode.languages.registerCodeLensProvider({ scheme: "file", language: "*" }, lenses.provider),
    vscode.commands.registerCommand(REFRESH_COMMAND, refresh),
    vscode.commands.registerCommand(OPEN_MARKER_COMMAND, (file: string, line: number) =>
      openMarker(file, line, state.repoRoot)
    ),
    vscode.commands.registerCommand(COPY_ISSUE_COMMAND, async (arg?: unknown) => {
      // Accept a tree node, a marker record, or fall back to the top marker.
      let record: MarkerRecord | undefined;
      if (arg && typeof arg === "object" && "record" in arg) {
        record = (arg as { record: MarkerRecord }).record;
      } else if (arg && typeof arg === "object" && "marker" in arg) {
        record = arg as MarkerRecord;
      } else {
        record = state.result?.markers[0];
      }
      if (!record) {
        vscode.window.showWarningMessage("TodoHarvest: no markers harvested yet");
        return;
      }
      await copyIssueBody(record);
    })
  );

  // Harvest on activation when a folder is open.
  if (vscode.workspace.workspaceFolders?.length) {
    void refresh();
  }
}

export function deactivate(): void {
  /* no-op */
}

/** Exposed for the headless harness / smoke tests. */
export const VERSION = CORE_VERSION;