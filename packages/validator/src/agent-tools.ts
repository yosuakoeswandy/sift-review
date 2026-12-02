// The two commands a triage agent runs in place of the skill's Python scripts,
// and what they read.

import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

export interface AgentTools {
  /** Absolute path of the Node program that runs them. */
  node: string;
  /** `node <validate> <sift-triage.json> <pr.diff>` */
  validate: string;
  /** `node <annotate> <pr.diff> [path-substring]` */
  annotate: string;
  /**
   * Folders the two commands read when they run: Node's own installation and
   * the source of this package and the ones it imports. A sandbox around the
   * agent must allow reading these and nothing more of Sift's.
   */
  readDirs: string[];
}

function packageDir(name: string, from: string): string {
  return realpathSync(join(from, "node_modules", name));
}

export function agentTools(node: string = process.execPath): AgentTools {
  const validator = realpathSync(PACKAGE);
  const diff = packageDir("@sift/diff", validator);
  const schema = packageDir("@sift/schema", validator);
  const zod = packageDir("zod", schema);
  const realNode = realpathSync(node);
  // <prefix>/bin/node: the installation is the prefix.
  const nodeHome = dirname(dirname(realNode));
  return {
    node: realNode,
    validate: join(validator, "bin", "sift-validate.js"),
    annotate: join(validator, "bin", "sift-annotate.js"),
    readDirs: [nodeHome, validator, diff, schema, zod],
  };
}
