// Create the GitHub App a shared Sift signs people in with, in one click, and
// write its settings to an env file for `sift serve`.
//
//   pnpm github-app --url https://sift.example.com [--org acme] [--copilot] [--out local/sift.env]
//
// Opens a page on localhost with one button. GitHub then asks you to name and
// create the App (on your account, or on --org), and sends you back here;
// this script trades GitHub's code for the App's id, client secret and
// private key, and writes them, with a new encryption key, to the env file
// (readable by you only). Nothing secret is printed. --copilot also asks for
// the organization permission that lets the App's installation on an
// organization spend that organization's Copilot (SIFT_AGENT_PROVIDER=copilot-sdk).

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

const PORT = 7998;
const HERE = `http://localhost:${PORT}`;

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    org: { type: "string" },
    copilot: { type: "boolean", default: false },
    out: { type: "string", default: "local/sift.env" },
    name: { type: "string", default: "Sift" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help || !values.url) {
  console.log(
    "Usage: pnpm github-app --url <the address people open Sift at> [--org <organization>] [--copilot] [--out local/sift.env] [--name Sift]",
  );
  process.exit(values.help ? 0 : 2);
}

const publicUrl = new URL(values.url);
const out = resolve(values.out);
const state = randomBytes(16).toString("hex");

/** What Sift needs, and nothing more. Resolve is left to github.com: it would need Contents write. */
const manifest = {
  name: values.name,
  url: publicUrl.origin,
  callback_urls: [new URL("/auth/callback", publicUrl).toString()],
  redirect_url: `${HERE}/created`,
  public: false,
  request_oauth_on_install: false,
  hook_attributes: { url: "https://example.invalid/sift-has-no-webhooks", active: false },
  default_permissions: {
    metadata: "read",
    contents: "read",
    pull_requests: "write",
    checks: "read",
    statuses: "read",
    // Copilot billed to the organization a repository belongs to.
    ...(values.copilot ? { organization_copilot_requests: "read" } : {}),
  },
  default_events: [],
};

const target = values.org
  ? `https://github.com/organizations/${encodeURIComponent(values.org)}/settings/apps/new`
  : "https://github.com/settings/apps/new";

const html = (body: string) =>
  `<!doctype html><meta charset="utf-8"><title>Create Sift's GitHub App</title><body style="font:15px/1.5 system-ui;max-width:40rem;margin:10vh auto;padding:0 16px">${body}`;

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", HERE);
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      html(`<h1>Create Sift's GitHub App</h1>
<p>On ${values.org ? `the organization <b>${escape(values.org)}</b>` : "your own account"}, for Sift at <b>${escape(publicUrl.origin)}</b>.</p>
<p>Permissions: Metadata read, Contents read, Pull requests read and write, Checks read, Commit statuses read. No webhooks.</p>
<form method="post" action="${escape(`${target}?state=${state}`)}">
<input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest))}">
<button style="font:inherit;padding:6px 14px">Create the App on GitHub</button>
</form>`),
    );
    return;
  }
  if (url.pathname === "/created") {
    void created(url).then(
      (page) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html(page));
        setTimeout(() => server.close(), 500);
      },
      (error: unknown) => {
        res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
        res.end(html(`<p>${escape(error instanceof Error ? error.message : String(error))}</p>`));
      },
    );
    return;
  }
  res.writeHead(404).end();
});

async function created(url: URL): Promise<string> {
  if (url.searchParams.get("state") !== state) throw new Error("Wrong state: start again.");
  const code = url.searchParams.get("code") ?? "";
  const response = await fetch(
    `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
    {
      method: "POST",
      headers: { accept: "application/vnd.github+json", "user-agent": "sift" },
    },
  );
  if (response.status !== 201) {
    throw new Error(`GitHub did not create the App (status ${response.status}).`);
  }
  const app = (await response.json()) as {
    id: number;
    slug: string;
    client_id: string;
    client_secret: string;
    pem: string;
    html_url: string;
  };
  const lines = [
    `# Sift's GitHub App "${app.slug}", created ${new Date().toISOString()}. Secret: keep this file private.`,
    `SIFT_PUBLIC_URL=${publicUrl.origin}`,
    `SIFT_GITHUB_APP_ID=${app.id}`,
    `SIFT_GITHUB_APP_CLIENT_ID=${app.client_id}`,
    `SIFT_GITHUB_APP_CLIENT_SECRET=${app.client_secret}`,
    // One line: env files cannot hold line breaks.
    `SIFT_GITHUB_APP_PRIVATE_KEY=${app.pem.trim().replaceAll("\n", "\\n")}`,
    `SIFT_ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`,
    "# Who may sign in: GitHub logins, or organizations, separated by commas.",
    `SIFT_ALLOWED_USERS=`,
    `SIFT_ALLOWED_ORGS=${values.org ?? ""}`,
    ...(values.copilot ? ["SIFT_AGENT_PROVIDER=copilot-sdk"] : ["ANTHROPIC_API_KEY="]),
    "",
  ];
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, lines.join("\n"), { mode: 0o600 });
  console.log(`Created the App ${app.html_url}`);
  const fill = values.copilot ? "" : " and ANTHROPIC_API_KEY";
  console.log(`Wrote its settings to ${out}. Fill in who may sign in${fill}.`);
  console.log(`Install it: ${app.html_url}/installations/new`);
  return `<h1>Created</h1><p>The App <b>${escape(app.slug)}</b> exists. Its settings are in <code>${escape(out)}</code>.</p>
<p>Next: <a href="${escape(app.html_url)}/installations/new">install it</a> on the repositories Sift should see, then fill in <code>SIFT_ALLOWED_USERS</code> or <code>SIFT_ALLOWED_ORGS</code>${values.copilot ? "" : " and <code>ANTHROPIC_API_KEY</code>"} in that file.</p>`;
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Open ${HERE} and press the button.`);
});
