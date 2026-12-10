/**
 * @todoharvest/cli — the `harvest` command.
 *
 * A thin commander front-end over the zero-dependency core engine:
 *
 *   harvest [dir] [options]
 *
 *   --format <md|json|sarif|issue|pr>   output format (default: md)
 *   --top <n>                           limit rendered markers to the top N by risk
 *   --out <file>                        write output to a file instead of stdout
 *   --fail-over <n>                     exit 1 when max risk EXCEEDS n (CI gate)
 *   --gh-dry-run                        emit `gh issue create` commands (never runs them)
 *   --since <ref>                       baseline/diff mode: only new/orphaned markers
 *   --kinds <list>                      comma-separated marker kinds (default: all)
 *   --window-days <n>                   churn window length in days (default: 90)
 *
 * Exit codes: 0 success, 1 risk threshold exceeded (--fail-over), 2 usage or
 * runtime error. The CLI never calls any network API: `--gh-dry-run` only
 * prints shell-quoted `gh issue create` commands for copy/paste or piping.
 */

import { Command, CommanderError, InvalidArgumentError } from "commander";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_MARKER_KINDS,
  harvest,
  render,
  renderIssueBody,
  type HarvestResult,
  type MarkerKind,
  type MarkerRecord,
  type RenderFormat
} from "@todoharvest/core";

/** Where the CLI writes; injectable so tests can capture output. */
export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text)
};

/** Options resolved from commander flags. */
interface ResolvedOptions {
  dir: string;
  format: RenderFormat;
  top?: number;
  out?: string;
  failOver?: number;
  ghDryRun: boolean;
  since?: string;
  kinds?: MarkerKind[];
  windowDays?: number;
}

/** Parse a positive integer option value. */
function parsePositiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new InvalidArgumentError(`expected a positive integer, got "${value}"`);
  }
  return n;
}

/** Parse a 0..100 risk threshold option value. */
function parseThreshold(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new InvalidArgumentError(`expected a number between 0 and 100, got "${value}"`);
  }
  return n;
}

/** Parse a comma-separated list of marker kinds, validated against the core. */
function parseKinds(value: string): MarkerKind[] {
  const kinds = value
    .split(",")
    .map((k) => k.trim().toUpperCase())
    .filter((k) => k !== "");
  if (kinds.length === 0) {
    throw new InvalidArgumentError("expected at least one marker kind");
  }
  for (const kind of kinds) {
    if (!(DEFAULT_MARKER_KINDS as readonly string[]).includes(kind)) {
      throw new InvalidArgumentError(
        `unknown marker kind "${kind}" (known: ${DEFAULT_MARKER_KINDS.join(", ")})`
      );
    }
  }
  return kinds as MarkerKind[];
}

/** Shell-quote a string for safe inclusion in a printed shell command. */
function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * Build the dry-run `gh issue create` command for one marker. The body is the
 * full issue body (repro, blast radius, suggested fix), shell-quoted so the
 * output can be pasted into a terminal or piped to `sh` verbatim.
 */
export function ghIssueCommand(record: MarkerRecord): string {
  const m = record.marker;
  const score = record.risk?.score ?? 0;
  const title = `${m.kind} in ${m.file}:${m.line} — risk ${score}`;
  const body = renderIssueBody(record);
  return `gh issue create --title ${shellQuote(title)} --body ${shellQuote(body)}`;
}

/** Build the commander program with all flags registered. */
function buildProgram(io: CliIo): Command {
  const program = new Command();
  program
    .name("harvest")
    .description(
      "Harvest TODO/FIXME/HACK markers, join git blame + churn + blast radius, rank by risk."
    )
    .version("0.1.0")
    .argument("[dir]", "repository root to scan (default: current directory)")
    .option("-f, --format <format>", "output format: md, json, sarif, issue, pr", "md")
    .option("-t, --top <n>", "limit output to the top N markers by risk", parsePositiveInt)
    .option("-o, --out <file>", "write output to this file instead of stdout")
    .option(
      "--fail-over <n>",
      "exit 1 when the max risk score exceeds this threshold (CI gate)",
      parseThreshold
    )
    .option(
      "--gh-dry-run",
      "print `gh issue create` commands instead of rendering (never executes them)"
    )
    .option("--since <ref>", "baseline/diff mode: report only markers new since this git ref")
    .option(
      "--kinds <list>",
      "comma-separated marker kinds (default: TODO,FIXME,HACK,XXX,BUG,NOTE)",
      parseKinds
    )
    .option("--window-days <n>", "churn window length in days (default: 90)", parsePositiveInt)
    .exitOverride()
    .configureOutput({
      writeOut: (text) => io.stdout(text),
      writeErr: (text) => io.stderr(text)
    });
  return program;
}

/** Parse argv into resolved options; throws CommanderError on bad usage. */
function parseArgv(argv: readonly string[], io: CliIo): ResolvedOptions {
  const program = buildProgram(io);
  let resolved: ResolvedOptions | undefined;
  program.action((dirArg: string | undefined, options: Record<string, unknown>) => {
    resolved = {
      dir: dirArg ?? ".",
      format: options["format"] as RenderFormat,
      ...(options["top"] !== undefined ? { top: options["top"] as number } : {}),
      ...(options["out"] !== undefined ? { out: options["out"] as string } : {}),
      ...(options["failOver"] !== undefined ? { failOver: options["failOver"] as number } : {}),
      ghDryRun: Boolean(options["ghDryRun"]),
      ...(options["since"] !== undefined ? { since: options["since"] as string } : {}),
      ...(options["kinds"] !== undefined ? { kinds: options["kinds"] as MarkerKind[] } : {}),
      ...(options["windowDays"] !== undefined
        ? { windowDays: options["windowDays"] as number }
        : {})
    };
  });
  program.parse([...argv], { from: "user" });
  if (!resolved) {
    throw new Error("internal error: commander action did not run");
  }
  return resolved;
}

/**
 * Run the CLI. Returns the process exit code:
 *  - 0: success (output rendered, or --fail-over threshold not exceeded)
 *  - 1: --fail-over threshold exceeded (max risk > threshold)
 *  - 2: usage error (bad flags) or runtime error (not a repo, git missing, ...)
 */
export async function runCli(argv: readonly string[], io: CliIo = defaultIo): Promise<number> {
  let opts: ResolvedOptions;
  try {
    opts = parseArgv(argv, io);
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.exitCode === 0) return 0; // --help / --version already printed
      io.stderr(`${err.message}\n`);
      return 2;
    }
    throw err;
  }

  const validFormats: RenderFormat[] = ["md", "json", "sarif", "issue", "pr"];
  if (!validFormats.includes(opts.format)) {
    io.stderr(
      `harvest: unknown format "${opts.format}" (expected: ${validFormats.join(", ")})\n`
    );
    return 2;
  }

  const repoRoot = path.resolve(opts.dir);

  // Fail fast when the target is not a git repository: blame/churn joins are
  // meaningless without history, and the core adapters swallow git errors.
  try {
    const { createExecGitAdapter } = await import("@todoharvest/core");
    await createExecGitAdapter(repoRoot).run(["rev-parse", "--git-dir"]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`harvest: ${repoRoot} is not a usable git repository: ${message}\n`);
    return 2;
  }

  let result: HarvestResult;
  try {
    result = await harvest({
      repoRoot,
      ...(opts.kinds ? { kinds: opts.kinds } : {}),
      ...(opts.since ? { since: opts.since } : {}),
      ...(opts.windowDays ? { windowDays: opts.windowDays } : {})
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`harvest: failed to scan ${repoRoot}: ${message}\n`);
    return 2;
  }

  // Build the output text.
  let output: string;
  if (opts.ghDryRun) {
    const markers =
      opts.top !== undefined ? result.markers.slice(0, opts.top) : result.markers;
    if (markers.length === 0) {
      output = "# No markers to file issues for.\n";
    } else {
      output = markers.map((record) => ghIssueCommand(record)).join("\n") + "\n";
    }
  } else {
    output = render(result, opts.format, {
      ...(opts.top !== undefined ? { top: opts.top } : {})
    });
  }

  // Write to --out or stdout.
  if (opts.out) {
    try {
      const outPath = path.resolve(opts.out);
      await mkdir(path.dirname(outPath), { recursive: true });
      await writeFile(outPath, output, "utf8");
      io.stderr(`harvest: wrote ${Buffer.byteLength(output)} bytes to ${outPath}\n`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      io.stderr(`harvest: failed to write ${opts.out}: ${message}\n`);
      return 2;
    }
  } else {
    io.stdout(output);
  }

  // CI gate: risk, not marker count.
  if (opts.failOver !== undefined && result.summary.maxRisk > opts.failOver) {
    io.stderr(
      `harvest: max risk ${result.summary.maxRisk} exceeds threshold ${opts.failOver}\n`
    );
    return 1;
  }

  return 0;
}