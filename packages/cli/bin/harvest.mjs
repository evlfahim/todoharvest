#!/usr/bin/env node
/**
 * harvest CLI entry point. The full commander-based implementation lands in
 * step 11; for now this is a thin smoke-test shim that proves the workspace
 * wiring (bin -> dist -> @todoharvest/core) works.
 */
import { CORE_VERSION } from "@todoharvest/core";

console.log(`harvest (TodoHarvest core v${CORE_VERSION}) — CLI lands in step 11`);