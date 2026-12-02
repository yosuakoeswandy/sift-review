#!/usr/bin/env node
// Runs the TypeScript source directly: Node 24 strips the types.
import { runAnnotate } from "../src/annotate.ts";

process.exitCode = runAnnotate(process.argv.slice(2));
