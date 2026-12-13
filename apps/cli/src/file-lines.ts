// The lines of a file as it is at a commit, read from GitHub as the person.
// A diff shows only the lines around a change; the page asks for the rest of
// a file when the person wants to see what lies between two hunks.

import type { FileLinesResponse } from "@sift/api-types";
import { HTTPException } from "hono/http-exception";
import type { GitHubAccess } from "./github-access.ts";

/** A longer file is not sent: the page would hold all of it to show a few lines. */
export const MAX_FILE_CHARACTERS = 2_000_000;

const SHA = /^[0-9a-f]{40}$/;

/** A path as a diff names a file: relative, with no step out of or back into a folder. */
function isFilePath(path: string): boolean {
  if (path.length === 0 || path.length > 4096 || /[\0\\]/.test(path)) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * @param sha the commit's full id
 * @throws HTTPException when the request names no commit or no file, or the file is not text Sift can show
 * @throws GitHubError when GitHub does not have the file or does not answer
 */
export async function fileLines(
  access: GitHubAccess,
  owner: string,
  name: string,
  sha: string,
  path: string,
): Promise<FileLinesResponse> {
  if (!SHA.test(sha)) throw new HTTPException(400, { message: "That is not a commit id." });
  if (!isFilePath(path)) throw new HTTPException(400, { message: "That is not a file path." });
  const text = await access.use(({ client }) => client.fileText(owner, name, sha, path));
  if (text.length > MAX_FILE_CHARACTERS) {
    throw new HTTPException(422, { message: "This file is too large to show more of it." });
  }
  if (text.includes("\0")) {
    throw new HTTPException(422, { message: "This file is not text." });
  }
  return { lines: splitLines(text) };
}

/** Lines as a diff has them: without their endings, and without an empty one after the last ending. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}
