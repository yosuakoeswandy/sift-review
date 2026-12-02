import { describe, expect, it } from "vitest";
import { findToken } from "../src/index.ts";

const gh = (result: string | Error) => () =>
  result instanceof Error ? Promise.reject(result) : Promise.resolve(result);

describe("findToken", () => {
  it("prefers the gh login, which must not see tokens in the environment", async () => {
    const calls: unknown[] = [];
    const env = { GITHUB_TOKEN: "stale", GH_TOKEN: "stale", PATH: "/bin" };
    const found = await findToken(env, (command, args, commandEnv) => {
      calls.push([command, ...args], commandEnv);
      return Promise.resolve("gho_x\n");
    });
    expect(found).toEqual({ token: "gho_x", source: "gh" });
    expect(calls).toEqual([["gh", "auth", "token", "--hostname", "github.com"], { PATH: "/bin" }]);
  });

  it("uses GITHUB_TOKEN when gh is missing or signed out", async () => {
    const env = { GITHUB_TOKEN: " abc \n" };
    for (const result of [new Error("signed out"), "\n"]) {
      expect(await findToken(env, gh(result))).toEqual({ token: "abc", source: "GITHUB_TOKEN" });
    }
  });

  it("says what to do when there is no token", async () => {
    const missing = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    await expect(findToken({}, gh(missing))).rejects.toMatchObject({
      kind: "auth",
      message: expect.stringContaining("Install the GitHub command-line tool") as string,
    });
    await expect(findToken({}, gh(new Error("secret output")))).rejects.toMatchObject({
      kind: "auth",
      message: "Sift found no GitHub token. Run `gh auth login`, or set GITHUB_TOKEN.",
    });
    await expect(findToken({}, gh("\n"))).rejects.toMatchObject({ kind: "auth" });
  });
});
