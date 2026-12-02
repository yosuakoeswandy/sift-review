// Where the GitHub token comes from. Sift reads it when it needs it and keeps
// it in memory only: it is never stored, logged or sent to the browser.

import { execFile } from "node:child_process";
import { GitHubError } from "./errors.ts";

type Env = Record<string, string | undefined>;

/** Runs a command and returns what it printed. Rejects when it fails. */
export type RunCommand = (command: string, args: string[], env: Env) => Promise<string>;

export interface FoundToken {
  token: string;
  source: "gh" | "GITHUB_TOKEN";
}

const run: RunCommand = (command, args, env) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 10_000, windowsHide: true, env }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

/**
 * The person's token: the one the `gh` command-line tool is signed in with for
 * github.com, otherwise GITHUB_TOKEN. In this order, because a token left
 * behind in the shell must not quietly show another account's pull requests.
 * @throws GitHubError of kind "auth" when there is none
 */
export async function findToken(
  env: Env = process.env,
  runCommand: RunCommand = run,
): Promise<FoundToken> {
  // gh itself prefers these variables to its login, so it must not see them.
  const { GITHUB_TOKEN, GH_TOKEN: _, ...ghEnv } = env;
  let missing = false;
  try {
    const args = ["auth", "token", "--hostname", "github.com"];
    const token = (await runCommand("gh", args, ghEnv)).trim();
    if (token) return { token, source: "gh" };
  } catch (error) {
    // The reason is not passed on: what a failed command prints is not ours to show.
    missing = (error as NodeJS.ErrnoException).code === "ENOENT";
  }

  const token = GITHUB_TOKEN?.trim();
  if (token) return { token, source: "GITHUB_TOKEN" };
  throw new GitHubError(
    "auth",
    missing
      ? "Sift found no GitHub token. Install the GitHub command-line tool and run `gh auth login`, or set GITHUB_TOKEN."
      : "Sift found no GitHub token. Run `gh auth login`, or set GITHUB_TOKEN.",
  );
}
