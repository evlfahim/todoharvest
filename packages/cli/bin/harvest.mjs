#!/usr/bin/env node
/**
 * harvest CLI entry point.
 *
 * Thin shim: imports the compiled CLI implementation from dist/ and maps its
 * exit code onto process.exitCode. All logic lives in packages/cli/src so it
 * is typechecked, linted and unit-testable.
 */
import { runCli } from "../dist/index.js";

try {
  process.exitCode = await runCli(process.argv.slice(2));
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`harvest: unexpected error: ${message}\n`);
  process.exitCode = 2;
}