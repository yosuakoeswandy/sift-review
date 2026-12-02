#!/usr/bin/env node
// Runs the TypeScript source directly: Node 24 strips the types.
import { main } from "../src/main.ts";

await main(process.argv.slice(2));
