#!/usr/bin/env node
// Runs the TypeScript source directly: Node 24 strips the types.
import { run } from "../src/cli.ts";

process.exitCode = run(process.argv.slice(2));
