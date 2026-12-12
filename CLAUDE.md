# Sift

Sift is a pull request review tool. It helps a reviewer spend attention where it matters: it shows how risky a change is, which files to read closely and which to skim, which decisions the PR makes that a person should confirm, and a walkthrough that regroups the diff into reading order. A triage agent (also part of Sift) produces that information as one JSON file per PR; the Sift app stores it and displays it next to the live GitHub pull request.

Sift runs on the reviewer's own machine: one `sift` command serves the app on localhost, using their own GitHub token and their own coding-agent subscription. `sift serve` runs it as a server that a team signs in to with GitHub, through Sift's GitHub App.

## Read this before doing anything

- `docs/features/README.md`: the index of Sift's features. Each folder has `product.md` (what the feature does for the person using it) and `technical.md` (how it is built). Read the folders of the feature you are changing.
- `docs/architecture.md`: the decisions already made, the trust boundaries, and the evidence behind them (tested versions, flags, security findings). Treat those decisions as settled. Read it before changing triage runs, agent providers, sign-in or anything that writes to GitHub.

A change to how a feature behaves updates its two pages in `docs/features/` in the same pull request, and `docs/architecture.md` when it changes a decision or its evidence.

## Where things are

| Path | What |
|---|---|
| `docs/` | `features/`, the product and technical documentation of each feature, one folder per feature; `architecture.md`, the decisions and their evidence; `deploy.md`, `deploy-azure.md` and `deploy-aws.md`, the guides to deploying `sift serve` |
| `skills/sift-pr-triage/` | The triage skill: `SKILL.md`, the JSON schema in `references/schema.md`, helper scripts |
| `scripts/` | Developer commands. `dummy-pr/` holds the made-up sandbox app (`base.patch`) and its feature patches; `copilot-sdk/` holds the check of the Copilot runtime |
| `fixtures/` | Sample diff and triage output. See `fixtures/README.md` |
| `packages/schema` | Zod schema, types, enums and length limits of `sift-triage.json` |
| `packages/diff` | Unified diff parser and `resolveRange`, shared by the validator and the UI |
| `packages/validator` | `validateTriage`, the `sift-validate` and `sift-annotate` commands; a port of the skill's Python scripts |
| `packages/github` | GitHub client: token lookup, queries, error kinds. Nothing else talks to GitHub |
| `packages/agent` | The `AgentProvider` interface; the Claude Code and Copilot CLI providers; the Claude API provider, which starts no tool and calls the Anthropic API with Sift's functions as its only tools (`claude-api.ts`, with its price table in `prices.ts`, and the key's check in `api-key.ts`); the Copilot SDK provider, which starts GitHub's Copilot runtime with Sift's functions as its model's only tools (`copilot-sdk.ts`); a fake provider and stand-ins for the Anthropic API (`fakeAnthropic`) and the Copilot SDK (`fakeCopilot`) for tests |
| `packages/api-types` | Types shared by the web app and the server. Types only |
| `apps/cli` | The `sift` command: settings (from config.json, or the environment for `sift serve`), SQLite (Drizzle) and migrations, the Hono server, the inbox sync, triage runs and a day's limits on them (`src/triage/`), signing in to a shared Sift (`src/auth/`), who a request is from (`src/people.ts`), and backup and restore (`src/backup.ts`) |
| `apps/web` | The React app: Vite, TanStack Router and Query, Tailwind, shadcn/ui |

## Commands

Needs macOS, Node 24 or newer, pnpm, and `python3` for one test. Run everything from the repository root.

| Command | What it does |
|---|---|
| `pnpm install` | Install dependencies |
| `pnpm lint` | ESLint, then a Prettier check. `pnpm format` rewrites files |
| `pnpm typecheck` | `tsc --noEmit` in every package |
| `pnpm test` | All tests (Vitest). One file or folder: `pnpm vitest run packages/diff` |
| `pnpm vitest run apps/web` | The web app's tests. A component test is a `.tsx` file that starts with `// @vitest-environment jsdom` |
| `pnpm e2e` | End-to-end tests (Playwright) against `sift --sample`, the triage-run tests against `apps/cli/test/e2e-server.ts` (the sample with the queue on and a fake agent; once more with a limit of one run a day), and the sign-in tests against `apps/cli/test/e2e-shared-server.ts` (the sample behind sign-in, with a stand-in for GitHub's sign-in page). Needs `pnpm build` first, and once `pnpm exec playwright install chromium` |
| `pnpm build` | Build the web app into `apps/web/dist`. Nothing else has a build step |
| `pnpm sift` | Run Sift on http://localhost:7438 with data in `~/.sift`. Needs `pnpm build` first |
| `pnpm sift --data-dir local/try --port 7439 --no-open` | The same with throwaway data. `SIFT_DATA_DIR` also sets the data directory |
| `pnpm sift --sample` | Run Sift on the made-up sample pull request, without a token and without GitHub. Data goes to a temporary folder |
| `pnpm sift --no-poll` | Without refreshing from GitHub in the background |
| `pnpm dev` | Server with reload plus the Vite dev server on http://localhost:5173; data in `local/dev-data` |
| `pnpm sift serve` | Sift as a server, configured only by environment variables (`sift serve --help` lists them); `--sample` needs none. What the container image runs. It offers the `claude-api` provider, which needs `ANTHROPIC_API_KEY`, and `copilot-sdk` |
| `docker build -t sift .` | Build the container image of `sift serve`. `docs/deploy.md` says how to run it |
| `docker run --rm --entrypoint node sift /app/scripts/copilot-sdk/check.ts` | In the image: start the real Copilot runtime as the `copilot-sdk` provider does, with a stand-in model, and check that it refuses every built-in tool, loads nothing planted, and gets none of Sift's environment. Spends nothing. `node scripts/copilot-sdk/check.ts` runs it on the Mac, without the checks that need `/proc` |
| `pnpm sift backup <file>`, `pnpm sift restore <file>` | Copy the database of the data directory to one file while Sift runs, and put one back. `-` is standard output or input; `--data-dir` as for `sift` |
| `pnpm github-app --url <address>` | Create the GitHub App a shared Sift signs people in with (`--org` for an organization's), and write its settings to `local/sift.env` |
| `SIFT_E2E_SAMPLE_URL=… SIFT_E2E_WRITES_URL=… pnpm e2e` | The end-to-end tests against Sifts already running in sample mode, such as two containers, instead of starting their own |
| `pnpm sift triage <pull request>` | Run the triage agent on one pull request (`owner/name#123` or its GitHub address) and store the result. Spends the person's agent subscription. `--provider`, `--model`, `--data-dir` |
| `ANTHROPIC_API_KEY=… pnpm sift triage <pull request> --provider claude-api` | The same through the Anthropic API, without an agent tool. Spends the key: a cent or two on `claude-haiku-5-5`, the default |
| `pnpm dummy-pr [feature]` | Open a throwaway draft pull request in your private sandbox repository (`<login>/sift-sandbox`, holding Tab, a small made-up app), to try Sift end to end. The features are patches in `scripts/dummy-pr/`; `--list` names them. `--dry-run` pushes nothing; `--close` closes every open one and deletes its branch; `--repo` or `SIFT_SANDBOX_REPO` picks another sandbox |
| `pnpm sift-validate <triage.json> <pr.diff>` | Validate a triage against its diff |
| `pnpm sift-annotate <pr.diff> [path]` | Print the diff with the line numbers the validator uses |
| `pnpm --filter @sift/cli db:generate` | Write a migration into `apps/cli/drizzle` after editing `apps/cli/src/db/schema.ts` |

## Code conventions

- **Node runs the TypeScript source directly** (type stripping); `apps/cli` and `packages/*` are not compiled. So in those folders: write relative imports with the `.ts` extension, and use no `enum`, `namespace` or constructor parameter properties. The compiler enforces the second rule (`erasableSyntaxOnly`); a missing extension only fails when the code runs under Node.
- **Packages export their source** (`"exports": "./src/index.ts"`). Import them by name, for example `@sift/diff`.
- **One implementation of line ranges.** Anything that places an anchor, focus range or slice on diff lines calls `resolveRange` or `linesInRange` from `@sift/diff`.
- **The model of the `claude-api` provider can do only what the functions in `apps/cli/src/triage/function-tools.ts` and `agent-tools.ts` do.** A new function, or a new argument of one, takes no command, address or absolute path, sends every path through `safe-path.ts`, reads the repository from git's objects at a commit and not from the checkout's files, and gets its hostile cases in `apps/cli/test/function-tools.test.ts`. A model the provider may use needs its list prices in `packages/agent/src/prices.ts`.
- **The agent tool starts in one place per provider.** Claude Code and the Copilot CLI run only in the local `sift`, on a person's own login; `sift serve` refuses them and its image has neither.
- **The Copilot SDK is pinned to one exact version.** What keeps the `copilot-sdk` provider's model to Sift's functions is a setting of GitHub's runtime, marked "Condition" in `copilot-sdk.ts`. Before changing the version, or any of those settings, build the image and run `scripts/copilot-sdk/check.ts` in it.
- **No test uses the person's token or the network.** Server tests pass `fakeAccess()` (`apps/cli/test/fake-github.ts`), or for a shared Sift `FakeApp` (`apps/cli/test/fake-app.ts`), a stand-in for GitHub's sign-in and the App; client tests pass a fake `fetch`. No test starts a real agent tool or calls the real API: use `fakeProvider` from `@sift/agent`, a stand-in executable as `packages/agent/test/claude.test.ts` does, `fakeAnthropic` as the `fetch` of the Claude API provider, or `fakeCopilot` as the SDK of the Copilot SDK provider.
- **The Python validator stays the reference** until the skill stops shipping it. A change to `validate_triage.py` must be ported to `packages/validator`; `packages/validator/test/agreement.test.ts` fails until it is.

## Working rules

- **One branch and one pull request per session.** Do not commit to `main`.
- **The triage JSON is a contract.** `skills/sift-pr-triage/references/schema.md` is its source of truth. A change to it must update the skill, the validator and the shared types in the same pull request.
- **Agent-written strings are plain text.** Never render a string from the triage JSON as HTML or Markdown.
- **Attention labels:** `must-read` is "Must read", `worth-a-look` is "Worth a look", `skim-or-skip` is "Skim/skip". Never call the last level "safe"; the agent says where attention is best spent, it does not vouch for the code.
- **No private code in this repository.** It is public. Everything in `fixtures/` is a made-up sample. Never commit code, diffs or triage output from a real private repository; output of runs against real pull requests goes in `local/`, which is ignored by git.
- **No secrets in the repository.** Tokens and keys come from the environment.
- **Verify by running.** Run the tests and, for UI work, render the page before reporting. Say plainly what you checked and what you did not.
