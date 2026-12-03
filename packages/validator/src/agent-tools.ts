// The two commands an agent tool without MCP runs in place of the skill's
// Python scripts.

import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

export interface AgentTools {
  /** Absolute path of the Node program that runs them. */
  node: string;
  /** `node <validate> <sift-triage.json> <pr.diff>` */
  validate: string;
  /** `node <annotate> <pr.diff> [path-substring]` */
  annotate: string;
}

export function agentTools(node: string = process.execPath): AgentTools {
  const validator = realpathSync(PACKAGE);
  return {
    node: realpathSync(node),
    validate: join(validator, "bin", "sift-validate.js"),
    annotate: join(validator, "bin", "sift-annotate.js"),
  };
}
