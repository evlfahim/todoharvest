/**
 * Output renderers for HarvestResult.
 *
 * Five formats, all pure functions over plain data (zero runtime deps):
 *  - Markdown report (human-readable, ranked table + per-marker detail)
 *  - JSON (the raw HarvestResult, pretty-printed)
 *  - SARIF-lite (SARIF 2.1.0 subset for code-scanning ingestion)
 *  - GitHub issue body (single marker: repro, blast radius, suggested fix)
 *  - GitHub PR body (checklist over a set of markers)
 *
 * Renderers never include the absolute repoRoot path, so output is
 * reproducible across machines and safe to commit as golden files.
 */

import type {
  HarvestResult,
  MarkerKind,
  MarkerRecord
} from "./types.js";

/** Output formats understood by render(). */
export type RenderFormat = "md" | "json" | "sarif" | "issue" | "pr";

/** Options accepted by the renderers. */
export interface RenderOptions {
  /** Limit the number of markers rendered (Markdown report and PR body). */
  top?: number;
}

/** SARIF severity level derived from a risk score. */
export type SarifLevel = "note" | "warning" | "error";

/** Map a 0..100 risk score to a SARIF level. */
export function sarifLevelFor(score: number): SarifLevel {
  if (score >= 70) return "error";
  if (score >= 40) return "warning";
  return "note";
}

/** Round a breakdown component to 2 decimals for display. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Format a marker's tickets as "#12 #PROJ-456" (empty string when none). */
function formatTickets(record: MarkerRecord): string {
  return record.marker.tickets.map((t) => `#${t}`).join(" ");
}

/** One-line summary of a marker, used in lists and checklists. */
function markerSummaryLine(record: MarkerRecord): string {
  const m = record.marker;
  const risk = record.risk ? `risk ${record.risk.score}` : "risk ?";
  const owner = m.owner ? ` (@${m.owner})` : "";
  return `\`${m.file}:${m.line}\` — ${risk} — ${m.text}${owner}`;
}

/** Suggested-fix phrasing per marker kind. */
const SUGGESTED_FIX: Record<string, string> = {
  TODO: "Implement the described work and remove the marker.",
  FIXME: "Fix the described defect and remove the marker.",
  HACK: "Refactor the workaround into a proper implementation and remove the marker.",
  XXX: "Investigate the warning, resolve it, and remove the marker.",
  BUG: "Reproduce the reported bug, fix it, and remove the marker.",
  NOTE: "Review the note; fold it into docs or convert it into an actionable marker."
};

/**
 * Render a Markdown report: summary table plus one section per marker,
 * ranked by risk. Honors `top` to limit the number of markers rendered.
 */
export function renderMarkdown(result: HarvestResult, opts: RenderOptions = {}): string {
  const lines: string[] = [];
  const markers = opts.top !== undefined ? result.markers.slice(0, opts.top) : result.markers;

  lines.push("# TodoHarvest Report");
  lines.push("");
  lines.push(`_Generated ${result.generatedAt} by TodoHarvest core v${result.version}_`);
  lines.push("");

  // Summary table.
  const kinds = Object.entries(result.summary.byKind)
    .map(([kind, count]) => `${kind} ${count}`)
    .join(", ");
  const owners = Object.entries(result.summary.byOwner)
    .map(([owner, count]) => `${owner === "" ? "(unowned)" : `@${owner}`} ${count}`)
    .join(", ");
  lines.push("## Summary");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Markers | ${result.summary.totalMarkers} |`);
  lines.push(`| Max risk | ${result.summary.maxRisk} |`);
  lines.push(`| Kinds | ${kinds || "—"} |`);
  lines.push(`| Owners | ${owners || "—"} |`);
  if (result.baseline) {
    lines.push(
      `| Baseline | diff against \`${result.baseline.ref}\` (${result.baseline.commit.slice(0, 8)}): ${result.baseline.newMarkers} new, ${result.baseline.newlyOrphaned} newly orphaned |`
    );
  }
  lines.push("");

  if (markers.length === 0) {
    lines.push("_No markers to report._");
    lines.push("");
    return lines.join("\n");
  }

  lines.push("## Ranked markers");
  lines.push("");
  for (const record of markers) {
    const m = record.marker;
    const risk = record.risk;
    lines.push(`### #${risk?.rank ?? "?"} · ${m.kind} · \`${m.file}:${m.line}\` — risk ${risk?.score ?? "?"}`);
    lines.push("");
    lines.push(`- **Text:** ${m.text}`);
    const meta: string[] = [];
    if (m.owner) meta.push(`**Owner:** @${m.owner}`);
    if (m.priority !== undefined) meta.push(`**Priority:** !${m.priority}`);
    if (m.tickets.length > 0) meta.push(`**Tickets:** ${formatTickets(record)}`);
    if (meta.length > 0) lines.push(`- ${meta.join(" · ")}`);
    if (record.blame) {
      lines.push(
        `- **Blame:** ${record.blame.author} <${record.blame.authorEmail}>, ${record.blame.ageDays} days ago, \`${record.blame.message}\` (${record.blame.date})`
      );
    }
    if (record.churn) {
      lines.push(
        `- **Churn (90d):** ${record.churn.commits90d} commits, ${record.churn.contributors90d} contributors, hotness p${record.churn.hotnessPercentile}`
      );
    }
    if (record.deps) {
      const entry = record.deps.isEntryPoint ? " · entry point" : "";
      lines.push(
        `- **Blast radius:** ${record.deps.directImporters} direct / ${record.deps.transitiveImporters} transitive importers${entry}`
      );
    }
    if (risk) {
      const parts = Object.entries(risk.breakdown)
        .map(([name, value]) => `${name} ${round2(value)}`)
        .join(", ");
      lines.push(`- **Risk breakdown:** ${parts}`);
    }
    if (m.continuation.length > 0) {
      lines.push(`- **Continuation:** ${m.continuation.join(" / ")}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/** Render the raw HarvestResult as pretty-printed JSON (trailing newline). */
export function renderJson(result: HarvestResult): string {
  // Strip the absolute repoRoot so output is reproducible across machines
  // (and safe to commit as a golden file).
  const { repoRoot: _repoRoot, ...rest } = result;
  return `${JSON.stringify(rest, null, 2)}\n`;
}

/** One SARIF result entry for a marker. */
interface SarifResult {
  ruleId: string;
  level: SarifLevel;
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
      region: { startLine: number; startColumn: number };
    };
  }>;
}

/**
 * Render a SARIF-lite document (SARIF 2.1.0 subset): one rule per marker
 * kind present, one result per marker with file/line location and a level
 * derived from the risk score. No repoRoot, so output is reproducible.
 */
export function renderSarif(result: HarvestResult): string {
  const kinds = new Set<MarkerKind>();
  for (const record of result.markers) kinds.add(record.marker.kind);

  const rules = [...kinds].sort().map((kind) => ({
    id: kind,
    name: `TodoHarvest.${kind}`,
    shortDescription: { text: `Unresolved ${kind} marker ranked by risk.` },
    defaultConfiguration: { level: "note" }
  }));

  const results: SarifResult[] = result.markers.map((record) => {
    const m = record.marker;
    const score = record.risk?.score ?? 0;
    const bits: string[] = [`${m.kind} at ${m.file}:${m.line} — risk ${score}`];
    if (m.owner) bits.push(`owner @${m.owner}`);
    if (record.blame) bits.push(`${record.blame.ageDays}d old (${record.blame.author})`);
    if (record.deps) {
      bits.push(
        `blast radius ${record.deps.directImporters} direct / ${record.deps.transitiveImporters} transitive importers`
      );
    }
    return {
      ruleId: m.kind,
      level: sarifLevelFor(score),
      message: { text: `${bits.join("; ")}. ${m.text}` },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: m.file },
            region: { startLine: m.line, startColumn: m.column }
          }
        }
      ]
    };
  });

  const doc = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "TodoHarvest",
            version: result.version,
            informationUri: "https://github.com/jarvis-ai/todoharvest",
            rules
          }
        },
        results
      }
    ]
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * Render a ready-to-paste GitHub issue body for a single marker: title,
 * context, blast radius, repro steps and a suggested fix.
 */
export function renderIssueBody(record: MarkerRecord): string {
  const m = record.marker;
  const risk = record.risk;
  const lines: string[] = [];

  lines.push(`### ${m.kind} in \`${m.file}:${m.line}\``);
  lines.push("");
  const headline: string[] = [];
  if (risk) headline.push(`**Risk:** ${risk.score}/100 (rank #${risk.rank})`);
  if (record.blame) headline.push(`**Age:** ${record.blame.ageDays} days`);
  if (m.owner) headline.push(`**Owner:** @${m.owner}`);
  if (m.priority !== undefined) headline.push(`**Priority:** !${m.priority}`);
  if (m.tickets.length > 0) headline.push(`**Tickets:** ${formatTickets(record)}`);
  if (headline.length > 0) {
    lines.push(headline.join(" · "));
    lines.push("");
  }

  lines.push(`> ${m.text}`);
  lines.push("");

  if (record.deps) {
    const entry = record.deps.isEntryPoint ? " (entry point)" : "";
    lines.push(
      `**Blast radius:** ${record.deps.directImporters} direct importer(s), ${record.deps.transitiveImporters} transitive importer(s)${entry}`
    );
  }
  if (record.churn) {
    lines.push(
      `**Churn (90d):** ${record.churn.commits90d} commit(s), ${record.churn.contributors90d} contributor(s), hotness p${record.churn.hotnessPercentile}`
    );
  }
  if (record.blame) {
    lines.push(
      `**Introduced by:** ${record.blame.author} in \`${record.blame.message}\` (${record.blame.date})`
    );
  }
  lines.push("");

  lines.push("#### Repro");
  lines.push("");
  lines.push(`1. Open \`${m.file}\` at line ${m.line}`);
  lines.push(`2. Read the marker: \`${m.text}\``);
  lines.push("3. Observe the unresolved work described above");
  lines.push("");

  lines.push("#### Suggested fix");
  lines.push("");
  lines.push(SUGGESTED_FIX[m.kind] ?? "Resolve the marker and remove it from the source.");
  lines.push("");

  return lines.join("\n");
}

/**
 * Render a ready-to-paste GitHub PR body with a checkbox checklist over the
 * given markers (typically the top-N by risk). Honors `top`.
 */
export function renderPrBody(records: readonly MarkerRecord[], opts: RenderOptions = {}): string {
  const markers = opts.top !== undefined ? records.slice(0, opts.top) : records;
  const lines: string[] = [];

  lines.push("## TodoHarvest cleanup");
  lines.push("");
  if (markers.length === 0) {
    lines.push("_No markers selected for this PR._");
    lines.push("");
    return lines.join("\n");
  }
  lines.push(
    `This PR addresses the following ${markers.length === 1 ? "marker" : `${markers.length} markers`}, ranked by risk:`
  );
  lines.push("");
  for (const record of markers) {
    lines.push(`- [ ] ${markerSummaryLine(record)}`);
  }
  lines.push("");
  lines.push("_Generated by TodoHarvest — run `harvest --format pr` to regenerate._");
  lines.push("");

  return lines.join("\n");
}

/**
 * Dispatch renderer by format. "issue" renders the top-ranked marker (or the
 * first marker when ranks are absent); "pr" renders a checklist over all
 * markers (honoring `top`).
 */
export function render(
  result: HarvestResult,
  format: RenderFormat,
  opts: RenderOptions = {}
): string {
  switch (format) {
    case "md":
      return renderMarkdown(result, opts);
    case "json":
      return renderJson(result);
    case "sarif":
      return renderSarif(result);
    case "issue": {
      const top = result.markers[0];
      if (!top) return "_No markers to report._\n";
      return renderIssueBody(top);
    }
    case "pr":
      return renderPrBody(result.markers, opts);
  }
}