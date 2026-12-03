// Sift's tools for the triage agent, the check of its file tool calls, and
// the small MCP server that serves both, against a checkout of the sample
// repository. Every path argument is tried with "..", absolute paths,
// symbolic links out of the checkout, options, and Windows paths.

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkFileTool,
  paged,
  runTools,
  type FileToolFolders,
  type RunToolContext,
} from "../src/triage/agent-tools.ts";
import { gitEnv } from "../src/triage/git.ts";
import { startMcpServer, ToolRefusal, type McpTool } from "../src/triage/mcp-server.ts";
import { pathInside } from "../src/triage/safe-path.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const HEAD = "20565a6b885a30e5b91e657bc94c42c4116a91f1";
const MAIN = "39dfeb9ce529a852fc0f95d6a67cea1dfc666851";
const prDiff = readFileSync(join(FIXTURE, "pr.diff"), "utf8");
const triageText = readFileSync(join(FIXTURE, "sift-triage.json"), "utf8");

const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitEnv(null), encoding: "utf8" }).trim();

// Made when the file loads: the cases below name these folders.
const dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-tools-")));
const run = join(dir, "run");
const checkout = join(run, "checkout");
const outside = join(dir, "outside");
const output = join(run, "out", "sift-triage.json");
let context: RunToolContext;
let tools: Record<string, McpTool>;
const never = new AbortController().signal;

beforeAll(() => {
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  mkdirSync(join(run, "out"), { recursive: true });
  mkdirSync(join(run, "input"));
  mkdirSync(join(run, "log"));
  writeFileSync(join(run, "log", "pr.diff"), prDiff);
  gitIn(dir, "clone", "--quiet", join(FIXTURE, "shop.bundle"), checkout);
  gitIn(checkout, "checkout", "--quiet", "--detach", HEAD);
  // A link out of the checkout and one that stays in it.
  symlinkSync(outside, join(checkout, "escape"));
  symlinkSync(join(outside, "secret.txt"), join(checkout, "secret-link.ts"));
  symlinkSync(join(checkout, "src"), join(checkout, "src-link"));
  context = {
    checkout,
    output,
    diffText: prDiff,
    target: { owner: "acme", name: "shop", number: 88 },
    headSha: HEAD,
    baseSha: gitIn(checkout, "merge-base", MAIN, HEAD),
  };
  tools = Object.fromEntries(runTools(context).map((tool) => [tool.name, tool]));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function call(tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const found = tools[tool];
  if (!found) throw new Error(`No tool ${tool}`);
  return found.call(args, never);
}

/** Every way out of the checkout, and what each refusal says. */
const ESCAPES: [string, RegExp][] = [
  ["../outside/secret.txt", /outside the checkout/],
  ["src/../../outside/secret.txt", /outside the checkout/],
  ["..", /outside the checkout/],
  ["/etc/passwd", /outside the checkout/],
  ["escape/secret.txt", /symbolic link/],
  ["escape", /symbolic link/],
  ["secret-link.ts", /symbolic link/],
  ["-p", /starts with "-"/],
  ["--output=/tmp/x", /starts with "-"/],
  [":(top)src", /starts with ":"/],
  ["C:\\Windows\\win.ini", /Windows path/],
  ["C:/Windows/win.ini", /Windows path/],
  ["src\\orders\\totals.ts", /Windows path/],
  ["..\\outside\\secret.txt", /Windows path/],
  ["", /must be a path/],
  ["src/\0x", /NUL/],
];

describe("path checks", () => {
  it("accepts paths that stay in the checkout, written relative or absolute", () => {
    expect(pathInside(checkout, "src/orders/totals.ts", "path")).toBe("src/orders/totals.ts");
    expect(pathInside(checkout, "src/../src/orders", "path")).toBe("src/orders");
    expect(pathInside(checkout, join(checkout, "src"), "path")).toBe("src");
    expect(pathInside(checkout, ".", "path")).toBe(".");
    // A link that stays inside, and a file that does not exist (deleted by the pull request).
    expect(pathInside(checkout, "src-link/orders", "path")).toBe("src-link/orders");
    expect(pathInside(checkout, "gone/old.ts", "path")).toBe("gone/old.ts");
  });

  it.each(ESCAPES)("refuses %j", (input, said) => {
    expect(() => pathInside(checkout, input, "path")).toThrow(said);
    expect(() => pathInside(checkout, input, "path")).toThrow(ToolRefusal);
  });

  it("refuses what is not text", () => {
    for (const input of [undefined, null, 3, ["src"], { path: "src" }]) {
      expect(() => pathInside(checkout, input, "path")).toThrow(/must be a path/);
    }
  });

  describe("on Windows", () => {
    const root = "C:\\Users\\someone\\.sift\\runs\\4\\checkout";
    const rules = {
      path: path.win32,
      exists: (p: string) =>
        p === root || p.startsWith(root + "\\src") || p.startsWith(root + "\\link"),
      realpath: (p: string) =>
        p.startsWith(root + "\\link") ? p.replace(root + "\\link", "D:\\elsewhere") : p,
    };
    const inside = (input: string) => pathInside(root, input, "path", rules);

    it("accepts backslashes, forward slashes and a drive letter inside the checkout", () => {
      expect(inside("src\\orders\\totals.ts")).toBe("src/orders/totals.ts");
      expect(inside("src/orders/totals.ts")).toBe("src/orders/totals.ts");
      expect(inside(`${root}\\src\\a.ts`)).toBe("src/a.ts");
      expect(inside("c:\\users\\someone\\.sift\\runs\\4\\checkout\\src")).toBe("src");
    });

    it.each([
      ["..\\outside\\secret.txt", /outside the checkout/],
      ["src\\..\\..\\x", /outside the checkout/],
      ["D:\\secret.txt", /outside the checkout/],
      ["C:\\Windows\\win.ini", /outside the checkout/],
      ["\\\\server\\share\\x", /outside the checkout/],
      ["\\Windows\\win.ini", /outside the checkout/],
      ["C:\\Users\\someone\\.sift\\runs\\4\\checkout-other\\x", /outside the checkout/],
      ["link\\x", /symbolic link/],
      ["-x", /starts with "-"/],
    ])("refuses %j", (input, said) => {
      expect(() => inside(input)).toThrow(said);
    });
  });
});

describe("the annotate tool", () => {
  it("annotates the whole diff, or the files a path names", async () => {
    const all = await call("annotate");
    expect(all).toMatch(/^\n=== docs\/pricing\.md\n/);
    expect(all).toContain("=== src/config/flags.ts");
    expect(all).toContain("=== src/orders/totals.ts");
    const one = await call("annotate", { path: "src/orders/totals.ts" });
    expect(one).toContain("=== src/orders/totals.ts");
    expect(one).not.toContain("=== src/config/flags.ts");
    expect(await call("annotate", { path: join(checkout, "src/orders") })).toContain(
      "=== src/orders/totals.ts",
    );
    expect(await call("annotate", { path: "nothing/here" })).toMatch(/^No file in the diff/);
  });

  it.each(ESCAPES)("refuses the path %j", async (input, said) => {
    await expect(call("annotate", { path: input })).rejects.toThrow(said);
  });

  it("refuses unknown arguments and a page that does not exist", async () => {
    await expect(call("annotate", { command: "cat /etc/passwd" })).rejects.toThrow(/Unknown/);
    await expect(call("annotate", { page: 2 })).rejects.toThrow(/There is 1 page/);
    await expect(call("annotate", { page: "1; ls" })).rejects.toThrow(/page must be/);
  });
});

describe("the validate tool", () => {
  it("answers with the verdict of the repair loop", async () => {
    rmSync(context.output, { force: true });
    expect(await call("validate")).toMatch(/^1 problem\(s\):\n - .*was not written/);
    writeFileSync(context.output, triageText);
    expect(await call("validate")).toMatch(/^OK: tier high/);
    const other = JSON.parse(triageText);
    other.pr.number = 89;
    other.files = other.files.slice(1);
    writeFileSync(context.output, JSON.stringify(other));
    const said = await call("validate");
    expect(said).toMatch(/^\d+ problem\(s\):/);
    expect(said).toContain("pr.number must be 88");
  });

  it("takes no arguments: not another file, not another diff", async () => {
    await expect(call("validate", { file: "/etc/passwd" })).rejects.toThrow(/Unknown/);
    await expect(call("validate", { diff: "../x" })).rejects.toThrow(/Unknown/);
  });

  it("does not follow a link put in place of the output file", async () => {
    rmSync(context.output, { force: true });
    symlinkSync(join(outside, "secret.txt"), context.output);
    try {
      expect(await call("validate")).toMatch(/must be a plain file/);
    } finally {
      rmSync(context.output, { force: true });
    }
  });
});

describe("the git tool", () => {
  it("lists commits, of the head or of one file", async () => {
    const log = await call("git", { query: "log" });
    expect(log).toContain(`commit ${HEAD}`);
    const file = await call("git", { query: "log", path: "src/orders/totals.ts", maxCount: 1 });
    expect(file.match(/^commit /gm)).toHaveLength(1);
  });

  it("shows a commit, blames a file and prints a file at the base", async () => {
    expect(await call("git", { query: "show" })).toContain(`commit ${HEAD}`);
    const show = await call("git", {
      query: "show",
      commit: HEAD.slice(0, 7),
      path: "src/checkout/ShippingRow.tsx",
    });
    expect(show).toContain(`commit ${HEAD}`);
    expect(show).toContain("+++ b/src/checkout/ShippingRow.tsx");
    expect(show).not.toContain("+++ b/locales/en.json");
    const blame = await call("git", {
      query: "blame",
      path: "src/orders/totals.ts",
      startLine: 1,
      endLine: 3,
    });
    expect(blame.trim().split("\n")).toHaveLength(3);
    const atBase = await call("git", {
      query: "file",
      path: "src/orders/totals.ts",
      commit: "base",
    });
    const atHead = await call("git", { query: "file", path: "src/orders/totals.ts" });
    expect(atBase).not.toBe(atHead);
    expect(atHead).toBe(readFileSync(join(checkout, "src/orders/totals.ts"), "utf8"));
  });

  it.each(ESCAPES)("refuses the path %j in every query", async (input, said) => {
    for (const query of ["log", "show", "blame", "file"]) {
      await expect(call("git", { query, path: input })).rejects.toThrow(said);
    }
  });

  it("refuses anything but a commit id where a commit goes", async () => {
    for (const commit of ["--output=/tmp/x", "-p", "HEAD~1", "main", "a..b", "HEAD:secret", ""]) {
      await expect(call("git", { query: "show", commit })).rejects.toThrow(/commit must be/);
    }
  });

  it("takes only its own queries and arguments", async () => {
    for (const query of ["fetch", "push", "config", "-c", "status"]) {
      await expect(call("git", { query })).rejects.toThrow(/query must be/);
    }
    await expect(call("git", { query: "log", args: ["--all"] })).rejects.toThrow(/Unknown/);
    await expect(call("git", { query: "log", maxCount: 1000 })).rejects.toThrow(/maxCount/);
    await expect(
      call("git", { query: "blame", path: "README.md", startLine: 5, endLine: 2 }),
    ).rejects.toThrow(/endLine/);
  });

  it("fetches nothing for a commit the clone does not have", async () => {
    const said = call("git", { query: "show", commit: "0123456789abcdef0123456789abcdef01234567" });
    await expect(said).rejects.toThrow(/git show failed/);
  });
});

describe("pages", () => {
  it("cuts a long answer at line ends and says how to go on", () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n") + "\n";
    const first = paged(text, undefined, 30);
    expect(first).toBe(
      "line 0\nline 1\nline 2\nline 3\n\n[Page 1 of 3. Call again with page: 2 for the next.]\n",
    );
    expect(paged(text, 3, 30)).toBe("line 8\nline 9\n\n[Page 3 of 3. The last page.]\n");
    expect(paged("short\n", undefined, 30)).toBe("short\n");
    expect(() => paged(text, 4, 30)).toThrow(/There are 3 pages/);
    // A line longer than a page is cut where the page ends.
    expect(paged("x".repeat(70), 1, 30)).toMatch(/^x{30}\n\[Page 1 of 3\./);
  });
});

describe("the check of file tool calls", () => {
  let folders: FileToolFolders;
  beforeAll(() => {
    folders = {
      checkout,
      read: [checkout, join(run, "input"), join(run, "out")],
      write: context.output,
    };
  });
  const verdict = (tool: string, input: Record<string, unknown>) =>
    checkFileTool(folders, tool, input);

  it("lets the file tools read the run's folders and write the one file", () => {
    for (const [tool, input] of [
      ["Read", { file_path: join(checkout, "src/orders/totals.ts") }],
      ["Read", { file_path: "src/orders/totals.ts" }],
      ["Read", { file_path: join(run, "input", "pr.json") }],
      ["Read", { file_path: join(checkout, "src-link/orders/totals.ts") }],
      ["Grep", { pattern: "total" }],
      ["Grep", { pattern: "total", path: join(run, "input") }],
      ["Glob", { pattern: "**/*.ts" }],
      ["Glob", { pattern: "src/**", path: checkout }],
      ["Write", { file_path: output, content: "{}" }],
      ["Edit", { file_path: output, old_string: "a", new_string: "b" }],
    ] as const) {
      expect(verdict(tool, input), `${tool} ${JSON.stringify(input)}`).toEqual({ allow: true });
    }
  });

  it.each([
    ["Read", { file_path: join(outside, "secret.txt") }],
    ["Read", { file_path: "../outside/secret.txt" }],
    ["Read", { file_path: join(checkout, "escape/secret.txt") }],
    ["Read", { file_path: join(checkout, "secret-link.ts") }],
    ["Read", { file_path: join(run, "log", "pr.diff") }],
    ["Read", { file_path: "/etc/passwd" }],
    ["Read", { file_path: "C:\\Windows\\win.ini" }],
    ["Read", { file_path: "-x" }],
    ["Read", {}],
    ["Grep", { pattern: "x", path: outside }],
    ["Grep", { pattern: "x", path: join(checkout, "escape") }],
    ["Grep", { pattern: "x", path: dir }],
    ["Glob", { pattern: "../**" }],
    ["Glob", { pattern: "src/../../**" }],
    ["Glob", { pattern: "/etc/*" }],
    ["Glob", { pattern: "~/.ssh/*" }],
    ["Glob", { pattern: "C:/Windows/*" }],
    ["Glob", { pattern: "*", path: join(checkout, "escape") }],
    ["Write", { file_path: join(checkout, "src/orders/totals.ts"), content: "" }],
    ["Write", { file_path: "sift-triage.json", content: "" }],
    ["Write", { file_path: join(run, "out", "other.json"), content: "" }],
    ["Edit", { file_path: join(run, "input", "pr.json"), old_string: "a", new_string: "b" }],
    ["Write", { file_path: join(checkout, "../out/sift-triage.json/../x"), content: "" }],
    ["Bash", { command: "ls" }],
  ] as const)("denies %s %j", (tool, input) => {
    const answer = verdict(tool, input);
    expect(answer.allow).toBe(false);
    if (!answer.allow) expect(answer.reason).toMatch(/^Sift: /);
  });

  it("denies a write through a link put in place of the output file", () => {
    symlinkSync(join(outside, "secret.txt"), context.output);
    try {
      expect(verdict("Write", { file_path: context.output, content: "" }).allow).toBe(false);
    } finally {
      rmSync(context.output, { force: true });
    }
  });
});

describe("the MCP server", () => {
  const echo: McpTool = {
    name: "echo",
    description: "Says it back.",
    inputSchema: { type: "object" },
    call: (args) => {
      if (args.refuse) throw new ToolRefusal("Refused.");
      if (args.fail) throw new Error("boom");
      return `said ${String(args.text)}`;
    },
  };

  async function withServer(
    test: (server: Awaited<ReturnType<typeof startMcpServer>>) => Promise<void>,
  ) {
    const server = await startMcpServer({
      name: "sift",
      tools: [echo],
      preToolUse: (tool) =>
        tool === "Read" ? { allow: true } : { allow: false, reason: "Sift: no." },
    });
    try {
      await test(server);
    } finally {
      await server.close();
    }
  }

  /** A raw request, so the Host and Origin headers can be anything. */
  function post(
    url: string,
    body: unknown,
    headers: Record<string, string>,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(url, { method: "POST", headers }, (res) => {
        let text = "";
        res.setEncoding("utf8").on("data", (d: string) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  }

  const rpc = (method: string, params: object = {}, id = 1) => ({
    jsonrpc: "2.0",
    id,
    method,
    params,
  });

  it("listens on the loopback address and speaks initialize, tools/list and tools/call", async () => {
    await withServer(async (server) => {
      expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      const send = async (body: unknown) => {
        const res = await post(server.url, body, {
          ...server.headers,
          "content-type": "application/json",
        });
        return { status: res.status, json: res.body ? JSON.parse(res.body) : null };
      };
      const init = await send(rpc("initialize", { protocolVersion: "2025-06-18" }));
      expect(init.json.result).toMatchObject({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "sift" },
      });
      expect((await send({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(
        202,
      );
      const list = await send(rpc("tools/list"));
      expect(list.json.result.tools.map((t: { name: string }) => t.name)).toEqual(["echo"]);
      const said = await send(rpc("tools/call", { name: "echo", arguments: { text: "hi" } }));
      expect(said.json.result).toEqual({
        content: [{ type: "text", text: "said hi" }],
        isError: false,
      });
      const refused = await send(rpc("tools/call", { name: "echo", arguments: { refuse: 1 } }));
      expect(refused.json.result).toEqual({
        content: [{ type: "text", text: "Refused." }],
        isError: true,
      });
      const failed = await send(rpc("tools/call", { name: "echo", arguments: { fail: 1 } }));
      expect(failed.json.result.content[0].text).toMatch(/failed: boom/);
      const unknown = await send(rpc("tools/call", { name: "bash", arguments: {} }));
      expect(unknown.json.error.message).toMatch(/Unknown tool/);
      expect((await send(rpc("resources/list"))).json.error.code).toBe(-32601);
    });
  });

  it("answers the hook: nothing to add for an allowed call, a denial otherwise", async () => {
    await withServer(async (server) => {
      const hook = server.hookUrl ?? "";
      const allowed = await post(hook, { tool_name: "Read", tool_input: {} }, server.headers);
      expect(JSON.parse(allowed.body)).toEqual({});
      const denied = await post(hook, { tool_name: "Write", tool_input: {} }, server.headers);
      expect(JSON.parse(denied.body)).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "Sift: no.",
        },
      });
    });
  });

  it("refuses requests without the run's secret, from another host name, or from a web page", async () => {
    await withServer(async (server) => {
      const body = rpc("tools/list");
      expect((await post(server.url, body, {})).status).toBe(401);
      expect((await post(server.url, body, { Authorization: "Bearer wrong" })).status).toBe(401);
      expect((await post(server.hookUrl ?? "", {}, {})).status).toBe(401);
      const host = new URL(server.url).host;
      const other = { ...server.headers, Host: `evil.example:${host.split(":")[1]}` };
      expect((await post(server.url, body, other)).status).toBe(403);
      const page = { ...server.headers, Origin: "https://evil.example" };
      expect((await post(server.url, body, page)).status).toBe(403);
      const get = await fetch(server.url, { headers: server.headers });
      expect(get.status).toBe(405);
    });
  });
});
