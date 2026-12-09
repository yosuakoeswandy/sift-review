// What one of Sift's tools for the triage agent is, however the agent reaches
// it: over the run's MCP server, or as a function called inside the Sift
// process.

/** Thrown by a tool to answer with an error the agent reads, instead of failing the call. */
export class ToolRefusal extends Error {
  override name = "ToolRefusal";
}

export interface McpTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
  /** The text to answer with. A `ToolRefusal` becomes an error answer with its message. */
  call(args: Record<string, unknown>, signal: AbortSignal): Promise<string> | string;
}

/** What the agent is given for one call: the tool's text, or the error it reads instead. */
export interface ToolAnswer {
  text: string;
  /** The error the agent was given, if the call was refused or failed. */
  error: string | null;
}

/**
 * Call a tool with whatever the agent sent as arguments. Never throws: a
 * refusal, and a failure of the tool itself, are answers.
 */
export async function answerOf(
  tool: McpTool,
  given: unknown,
  signal: AbortSignal,
): Promise<ToolAnswer> {
  const args = (given && typeof given === "object" && !Array.isArray(given) ? given : {}) as Record<
    string,
    unknown
  >;
  try {
    return { text: await tool.call(args, signal), error: null };
  } catch (thrown) {
    const error =
      thrown instanceof ToolRefusal
        ? thrown.message
        : `The tool failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`;
    return { text: error, error };
  }
}
