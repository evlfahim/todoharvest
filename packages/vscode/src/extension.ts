/**
 * VS Code extension shell. Thin wrapper over @todoharvest/core: the core has
 * no `vscode` import, so this file is the only place the API is touched.
 * Full tree view / code lens / copy-issue-body wiring lands in step 13.
 */
import * as vscode from "vscode";
import { CORE_VERSION } from "@todoharvest/core";

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("todoharvest.copyIssueBody", async () => {
      vscode.window.showInformationMessage(
        `TodoHarvest core v${CORE_VERSION} — issue-body command lands in step 13`
      );
    })
  );
}

export function deactivate(): void {
  /* no-op */
}