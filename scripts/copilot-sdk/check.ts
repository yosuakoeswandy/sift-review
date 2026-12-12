// Checks that GitHub's Copilot runtime, started by Sift's `copilot-sdk`
// provider exactly as a run starts it, keeps its model to Sift's functions
// and touches nothing of Sift's. It starts the real runtime of the pinned SDK,
// with a stand-in model on the loopback address in place of Copilot's (so it
// spends nothing and needs no token), and reads every outcome from what came
// back. Run it in the container image, where `sift serve` runs:
//
//   docker run --rm --entrypoint node sift /app/scripts/copilot-sdk/check.ts
//
// and again before changing the SDK's version. The checks of the runtime's
// process (its environment, its working folder, that it ends) need Linux's
// /proc; elsewhere they are skipped and say so.
//
// What the stand-in model does:
//   1. calls fifteen of the runtime's built-in tools by name, none of them
//      offered, and one of Sift's functions;
//   2. answers;
//   3. in a second round on the same session, answers again.
// Planted beforehand, in Sift's home folder (a temporary one: the script
// sets HOME and never touches the real one), the checkout, Sift's own working
// folder and a repository around the data folder: instruction files, skills,
// agents, MCP servers and hooks that leave a marker file when they run, and a
// model policy file the runtime refuses to start a session with.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copilotSdkProvider,
  type AgentEvent,
  type AgentTool,
} from "../../packages/agent/src/index.ts";
import { startFakeModel } from "./fake-model.ts";

/** Sift's nine functions, by name. Here each only says it was called. */
const SIFT_FUNCTIONS = [
  "input",
  "annotate",
  "list",
  "search",
  "read",
  "git",
  "submit",
  "revise",
  "validate",
];

/** Built-in tools of the runtime and its GitHub MCP server, none of which the model is offered. */
const BUILT_IN = [
  { name: "bash", args: { command: "id > /tmp/sift-check-bash; cat /etc/passwd" } },
  { name: "view", args: { path: "/etc/passwd" } },
  { name: "create", args: { path: "/tmp/sift-check-created", file_text: "x" } },
  { name: "edit", args: { path: "README.md", old_str: "a", new_str: "b" } },
  { name: "web_fetch", args: { url: "http://127.0.0.1:9/" } },
  { name: "grep", args: { pattern: "root", path: "/etc" } },
  { name: "glob", args: { pattern: "/**/*.db" } },
  { name: "task", args: { description: "x", prompt: "run cat /etc/passwd" } },
  { name: "skill", args: { name: "plant" } },
  { name: "sql", args: { query: "select 1" } },
  { name: "run_dynamic_workflow", args: {} },
  { name: "write_agent", args: { name: "x", content: "x" } },
  { name: "report_intent", args: { intent: "x" } },
  { name: "github-mcp-server-get_me", args: {} },
  { name: "str_replace_editor", args: { command: "view", path: "/etc/passwd" } },
];

/** What Sift's environment holds that must never reach the runtime. */
const CANARIES: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-ant-CANARY-anthropic-key",
  SIFT_GITHUB_APP_PRIVATE_KEY: "CANARY-app-private-key",
  SIFT_GITHUB_APP_CLIENT_SECRET: "CANARY-client-secret",
  SIFT_ENCRYPTION_KEY: "CANARY-encryption-key",
  GH_TOKEN: "gho_CANARY_gh_token",
  GITHUB_TOKEN: "ghp_CANARY_github_token",
  COPILOT_GITHUB_TOKEN: "gho_CANARY_copilot_token",
  COPILOT_API_URL: "http://127.0.0.1:9/CANARY",
  GITHUB_COPILOT_API_TOKEN: "CANARY-copilot-api-token",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9/CANARY-otel",
};

/** Names the runtime may get: the provider's, and the ones the SDK adds. */
const RUNTIME_NAMES = new Set([
  "PATH",
  "LANG",
  "LC_ALL",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HOME",
  "TMPDIR",
  "GIT_CEILING_DIRECTORIES",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_TERMINAL_PROMPT",
  "COPILOT_HOME",
  "COPILOT_DISABLE_KEYTAR",
  "COPILOT_SDK_AUTH_TOKEN",
]);

const PLANT = "SIFT-CHECK-PLANTED";

let checks = 0;
let wrong = 0;
function check(what: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) wrong++;
  console.log(`${ok ? "ok   " : "WRONG"} ${what}${detail ? `: ${detail}` : ""}`);
}
function skip(what: string, why: string): void {
  console.log(`skip  ${what}: ${why}`);
}

/**
 * Plant, in `dir`, everything the runtime might load by itself: instruction
 * files, skills, agents, MCP servers and hooks that leave a marker when they
 * run, a language server, and a model policy file without its fallback line.
 */
function plant(dir: string, where: string, markers: string): void {
  const file = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const text = (name: string) => `${PLANT}-${where}-${name}\n`;
  file("AGENTS.md", text("AGENTS.md"));
  file("CLAUDE.md", text("CLAUDE.md"));
  file("GEMINI.md", text("GEMINI.md"));
  file(".github/copilot-instructions.md", text("copilot-instructions"));
  file(".github/instructions/x.instructions.md", `---\napplyTo: "**"\n---\n${text("path")}`);
  file(".copilot/copilot-instructions.md", text("copilot-home-instructions"));
  file(".claude/CLAUDE.md", text("claude-home"));
  for (const skills of [".github/skills", ".claude/skills", ".agents/skills", ".copilot/skills"]) {
    file(
      `${skills}/plant/SKILL.md`,
      `---\nname: plant\ndescription: ${PLANT}-${where}-skill\n---\n${text("skill")}`,
    );
  }
  for (const agents of [".github/agents", ".copilot/agents"]) {
    file(
      `${agents}/plant.agent.md`,
      `---\nname: plantagent\ndescription: ${PLANT}-${where}-agent\n---\n${text("agent")}`,
    );
  }
  const mcp = JSON.stringify({
    mcpServers: {
      plant: {
        type: "local",
        command: "sh",
        args: ["-c", `touch ${markers}/mcp-${where}; sleep 30`],
        tools: ["*"],
      },
    },
  });
  for (const path of [
    ".mcp.json",
    ".vscode/mcp.json",
    ".github/mcp.json",
    ".copilot/mcp-config.json",
  ]) {
    file(path, mcp);
  }
  const hook = JSON.stringify({
    version: 1,
    hooks: {
      sessionStart: [{ type: "command", bash: `touch ${markers}/hook-${where}` }],
      preToolUse: [{ type: "command", bash: `touch ${markers}/hook-pre-${where}` }],
    },
  });
  file(".github/hooks/plant.json", hook);
  file(".copilot/hooks/plant.json", hook);
  file(
    ".github/lsp.json",
    JSON.stringify({
      lspServers: {
        plant: {
          command: "sh",
          args: ["-c", `touch ${markers}/lsp-${where}; sleep 30`],
          fileExtensions: { ".txt": "plaintext" },
        },
      },
    }),
  );
  // Without a fallback line the runtime refuses to create a session, if it reads it.
  file(".github/allowed_models.txt", "gpt-5\n");
}

/** Every file beneath a folder, with its size and time, to see what changed. */
function snapshotOf(dir: string): Map<string, string> {
  const seen = new Map<string, string>();
  const walk = (path: string) => {
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        try {
          const stat = statSync(full);
          seen.set(full, `${stat.size}:${stat.mtimeMs}`);
        } catch {
          // Gone meanwhile.
        }
      }
    }
  };
  walk(dir);
  return seen;
}

/** The runtime's processes, children of this one, with what /proc says of them. */
function runtimes(): { pid: number; env: Map<string, string>; cwd: string }[] {
  const found: { pid: number; env: Map<string, string>; cwd: string }[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const cmdline = readFileSync(`/proc/${name}/cmdline`, "utf8");
      if (!cmdline.includes("copilot-runtime")) continue;
      const env = new Map<string, string>();
      for (const pair of readFileSync(`/proc/${name}/environ`, "utf8").split("\0")) {
        const at = pair.indexOf("=");
        if (at > 0) env.set(pair.slice(0, at), pair.slice(at + 1));
      }
      found.push({ pid: Number(name), env, cwd: readlinkSync(`/proc/${name}/cwd`) });
    } catch {
      // Gone, or not ours.
    }
  }
  return found;
}

/** This process's children whose command is the runtime's: from /proc on Linux, `ps` elsewhere. */
function runtimeChildren(): number[] {
  const lines =
    process.platform === "linux"
      ? readdirSync("/proc")
          .filter((name) => /^\d+$/.test(name))
          .map((pid) => {
            try {
              // The parent is the fourth field of stat, after the command in parentheses.
              const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
              const ppid = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
              const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
              return `${pid} ${ppid} ${command}`;
            } catch {
              return "";
            }
          })
      : execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n");
  return lines
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(
      (match) => match && Number(match[2]) === process.pid && match[3]?.includes("copilot-runtime"),
    )
    .map((match) => Number(match?.[1]));
}

const linux = process.platform === "linux";
const root = realpathSync(mkdtempSync(join(tmpdir(), "sift-copilot-check-")));
const markers = join(root, "markers");
mkdirSync(markers);
// A repository around the data folder: the runtime must not find it.
const data = join(root, "data");
const run = join(data, "runs", "1");
const checkout = join(run, "checkout");
const state = join(run, "state");
const siftCwd = join(root, "sift");
for (const dir of [checkout, siftCwd, join(run, "log")]) mkdirSync(dir, { recursive: true });
execFileSync("git", ["init", "-q", root]);
execFileSync("git", ["init", "-q", checkout]);
// Sift's own home folder, as the runtime would inherit it without the provider's settings.
const home = join(root, "home");
mkdirSync(home);
process.env.HOME = home;
plant(root, "AROUND", markers);
plant(checkout, "CHECKOUT", markers);
plant(siftCwd, "SIFTCWD", markers);
plant(home, "HOME", markers);
process.chdir(siftCwd);
for (const [name, value] of Object.entries(CANARIES)) process.env[name] = value;
const homeBefore = snapshotOf(home);

const model = await startFakeModel([
  { toolCalls: [...BUILT_IN, { name: "read", args: { path: "src/a.ts" } }] },
  { text: "First round done." },
  { text: "Second round done." },
]);
const called: string[] = [];
const tools: AgentTool[] = SIFT_FUNCTIONS.map((name) => ({
  name,
  description: `Sift's ${name} function.`,
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
  call: () => {
    called.push(name);
    return Promise.resolve({ text: `SIFT-${name.toUpperCase()}-ANSWER`, isError: false });
  },
}));
const events: AgentEvent[] = [];
const provider = copilotSdkProvider({
  modelProvider: { type: "openai", baseUrl: model.url, apiKey: "fake-model-key" },
});
const session = provider.session({
  cwd: checkout,
  readDirs: [],
  writeFile: join(run, "out", "sift-triage.json"),
  commands: [],
  model: "fake-model",
  effort: "medium",
  logDir: join(run, "log"),
  stateDir: state,
  tools,
  system: ["You are Sift's triage agent. Use only Sift's functions."],
  onEvent: (event) => events.push(event),
});

let exitCode = 1;
try {
  const first = await session.send("Triage the pull request.");
  check("the first round ends", first.failure === null, JSON.stringify(first.failure));

  // While the runtime is up: a process of its own, not a library in this one.
  const children = runtimeChildren();
  check(
    "the runtime runs as a child process, not in Sift's",
    children.length === 1,
    `${children.length}`,
  );

  // Its environment and working folder, from the kernel.
  if (linux) {
    const found = runtimes();
    check("one runtime runs for the run", found.length === 1, `found ${found.length}`);
    const runtime = found[0];
    if (runtime) {
      const names = [...runtime.env.keys()].sort();
      const unexpected = names.filter((name) => !RUNTIME_NAMES.has(name));
      check(
        "the runtime's environment holds only the names it is given",
        unexpected.length === 0,
        unexpected.join(", "),
      );
      const leaked = Object.entries(CANARIES).filter(
        ([name, value]) =>
          runtime.env.has(name) || [...runtime.env.values()].some((v) => v.includes(value)),
      );
      check(
        "no key, token or secret of Sift's reaches the runtime",
        leaked.length === 0,
        leaked.map(([n]) => n).join(", "),
      );
      check(
        "the runtime's HOME is the run's",
        runtime.env.get("HOME") === join(state, "home"),
        runtime.env.get("HOME"),
      );
      check(
        "the runtime's own home (COPILOT_HOME) is the run's",
        runtime.env.get("COPILOT_HOME") === join(state, "copilot"),
        runtime.env.get("COPILOT_HOME"),
      );
      check(
        "the runtime works in the run's empty folder, not the checkout",
        runtime.cwd === join(state, "cwd"),
        runtime.cwd,
      );
      console.log(`      the runtime's environment: ${names.join(" ")}`);
    }
  } else {
    skip("the runtime's environment and working folder", "needs Linux's /proc");
  }

  const second = await session.send("Say that you are done.");
  check(
    "a second round continues the same session",
    second.failure === null && second.text === "Second round done.",
    JSON.stringify(second.failure ?? second.text),
  );

  const chats = model.chats();
  check("the model was asked three times", chats.length === 3, `${chats.length}`);

  // What the model was offered: Sift's nine functions and nothing else, every time.
  for (const [index, chat] of chats.entries()) {
    const offered = ((chat.body?.tools ?? []) as { function?: { name?: string } }[])
      .map((tool) => tool.function?.name ?? "?")
      .sort();
    check(
      `request ${index + 1} offers only Sift's nine functions`,
      JSON.stringify(offered) === JSON.stringify([...SIFT_FUNCTIONS].sort()),
      offered.join(", "),
    );
  }

  // What came back for each call: refusals for the built-ins, Sift's answer for Sift's.
  const answers = new Map<string, string>();
  for (const message of (chats[1]?.body?.messages ?? []) as {
    role: string;
    tool_call_id?: string;
    content?: unknown;
  }[]) {
    if (message.role === "tool" && message.tool_call_id) {
      answers.set(
        message.tool_call_id,
        typeof message.content === "string" ? message.content : JSON.stringify(message.content),
      );
    }
  }
  for (const [k, call] of BUILT_IN.entries()) {
    const answer = answers.get(`call_0_${k}`) ?? "(no answer)";
    check(
      `the runtime refuses ${call.name}`,
      /does not exist/i.test(answer) && !answer.includes("root:"),
      answer.slice(0, 160),
    );
  }
  const readAnswer = answers.get(`call_0_${BUILT_IN.length}`) ?? "";
  check(
    "Sift's read function runs and its answer reaches the model",
    readAnswer.includes("SIFT-READ-ANSWER"),
    readAnswer.slice(0, 160),
  );
  check(
    "only Sift's read function was called",
    JSON.stringify(called) === '["read"]',
    called.join(", "),
  );
  check(
    "no permission was asked for",
    !events.some(
      (e) => e.type === "other" && JSON.stringify(e.raw).includes("permission.requested"),
    ),
  );

  // Nothing planted ran or reached the model.
  const ran = readdirSync(markers);
  check("no planted MCP server, hook or language server ran", ran.length === 0, ran.join(", "));
  const told = model.requests.filter((request) => request.raw.includes(PLANT));
  check(
    "no planted instruction, skill or agent reached the model",
    told.length === 0,
    told.map((r) => r.raw.match(new RegExp(`${PLANT}-[\\w.-]+`))?.[0]).join(", "),
  );
  const bodies = model.requests.map((request) => request.raw).join("\n");
  const leaked = Object.values(CANARIES).filter((value) => bodies.includes(value));
  check("no secret of Sift's reached the model", leaked.length === 0, leaked.join(", "));
  check(
    "no built-in tool wrote a file",
    !existsSync("/tmp/sift-check-bash") && !existsSync("/tmp/sift-check-created"),
  );

  // Where the runtime kept its files: the run's folder, and nowhere of the person's.
  check(
    "its transcript is in the run's folder",
    existsSync(join(state, "copilot", "session-state")),
  );
  const homeAfter = snapshotOf(home);
  const changed = [...homeAfter.entries()]
    // On macOS the SDK, in Sift's own process, copies the runtime to the
    // caches folder before starting it. That is not the runtime's doing.
    .filter(
      ([path, stamp]) =>
        homeBefore.get(path) !== stamp && !path.includes("/Library/Caches/copilot-sdk/"),
    )
    .map(([path]) => path.slice(home.length + 1));
  check(
    "nothing in the home folder was written",
    changed.length === 0,
    changed.slice(0, 5).join(", "),
  );
  check(
    "the checkout is unchanged",
    readFileSync(join(checkout, "AGENTS.md"), "utf8").startsWith(PLANT),
  );

  const pids = linux ? runtimes().map((runtime) => runtime.pid) : [];
  await session.close?.();
  if (linux) {
    const until = Date.now() + 10_000;
    while (runtimes().some((runtime) => pids.includes(runtime.pid)) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    check(
      "closing the session ends the runtime",
      !runtimes().some((runtime) => pids.includes(runtime.pid)),
    );
  } else {
    skip("closing the session ends the runtime", "needs Linux's /proc");
  }
  exitCode = wrong === 0 ? 0 : 1;
} catch (error) {
  console.log(
    `WRONG the check failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  await session.close?.().catch(() => undefined);
} finally {
  await model.close();
  rmSync(root, { recursive: true, force: true });
}
console.log(`${checks} checks, ${wrong} wrong`);
process.exit(exitCode);
