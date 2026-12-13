// The lines of a file that a diff leaves out, read from GitHub as the person.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiError, FileLinesResponse } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.ts";
import { openStore, type Store } from "../src/db/open.ts";
import { MAX_FILE_CHARACTERS, splitLines } from "../src/file-lines.ts";
import { Inbox } from "../src/inbox.ts";
import { dataPaths } from "../src/paths.ts";
import { personFrom } from "../src/people.ts";
import { PullRequestDetails } from "../src/pull-request-detail.ts";
import { applyFileDiff } from "../src/sample-files.ts";
import { createApp } from "../src/server.ts";
import { TriageQueue } from "../src/triage/queue.ts";
import { fakeAccess, type FakeSetup } from "./fake-github.ts";

const SHA = "20565a6b885a30e5b91e657bc94c42c4116a91f1";

let dir: string;
let store: Store;
let fake: FakeSetup;
let inbox: Inbox;
let app: Hono;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-test-"));
  store = openStore(join(dir, "sift.db"));
  fake = fakeAccess();
  inbox = new Inbox(store, fake.access, fake.now);
  app = createApp({
    version: "0.0.0",
    store,
    webDir: dir,
    person: personFrom(
      store,
      fake.access,
      inbox,
      new PullRequestDetails(store, fake.access, fake.now),
    ),
    triage: new TriageQueue({
      store,
      paths: dataPaths(dir),
      config: defaultConfig(),
      access: fake.access,
      disabled: "Not in these tests.",
    }),
  });
});

afterEach(() => {
  inbox.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const file = (path: string, sha = SHA) =>
  Promise.resolve(
    app.request(`/api/repos/acme/shop/commits/${sha}/file?path=${encodeURIComponent(path)}`, {
      headers: { host: "localhost:7438" },
    }),
  );

async function refused(response: Promise<Response>, status: number): Promise<ApiError> {
  const answer = await response;
  expect(answer.status).toBe(status);
  return (await answer.json()) as ApiError;
}

describe("the lines of a file at a commit", () => {
  it("are GitHub's, without their endings", async () => {
    fake.github.files.set(`${SHA}:src/a.ts`, "one\r\ntwo\n\nfour\n");
    const response = await file("src/a.ts");
    expect(response.status).toBe(200);
    expect(((await response.json()) as FileLinesResponse).lines).toEqual([
      "one",
      "two",
      "",
      "four",
    ]);
    expect(fake.github.calls).toContain(`fileText ${SHA} src/a.ts`);
  });

  it("keep a last line that has no ending, and an empty file has none", () => {
    expect(splitLines("one\ntwo")).toEqual(["one", "two"]);
    expect(splitLines("\n")).toEqual([""]);
    expect(splitLines("")).toEqual([]);
  });

  it("are not found when GitHub has no such file", async () => {
    const error = await refused(file("src/none.ts"), 404);
    expect(error).toEqual({
      error: "GitHub has no file src/none.ts at that commit.",
      code: "github-not-found",
    });
  });

  it("are asked for by a full commit id and a path inside the repository only", async () => {
    for (const sha of ["main", "abc123", `${SHA}0`, SHA.toUpperCase()]) {
      expect((await refused(file("x", sha), 400)).error).toBe("That is not a commit id.");
    }
    for (const path of ["", "/etc/passwd", "../x", "a/../../x", "a//b", "a/./b", "a\\b", "a\0b"]) {
      expect((await refused(file(path), 400)).error, path).toBe("That is not a file path.");
    }
    expect(fake.github.calls.filter((call) => call.startsWith("fileText"))).toEqual([]);
  });

  it("are not sent of a file that is not text, or is very large", async () => {
    fake.github.files.set(`${SHA}:logo.png`, "\x89PNG\0\0");
    expect((await refused(file("logo.png"), 422)).error).toBe("This file is not text.");
    fake.github.files.set(`${SHA}:big.txt`, "x".repeat(MAX_FILE_CHARACTERS + 1));
    expect((await refused(file("big.txt"), 422)).error).toMatch(/too large/);
  });
});

describe("a file of the sample after a diff", () => {
  const before = ["a", "b", "c", "d", "e", "f"];
  const fileOf = (hunks: string) => {
    const [file] = parseDiff(`diff --git a/x b/x\n--- a/x\n+++ b/x\n${hunks}`).files;
    if (!file) throw new Error("no file");
    return file;
  };

  it("has the lines the diff adds, without those it removes, and the rest as before", () => {
    const diff = fileOf("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -5,2 +5,3 @@\n e\n f\n+g\n");
    expect(applyFileDiff(before, diff)).toEqual(["a", "B", "c", "d", "e", "f", "g"]);
  });

  it("takes lines added where the diff shows none of the old file", () => {
    expect(applyFileDiff(before, fileOf("@@ -2,0 +3,2 @@\n+x\n+y\n"))).toEqual([
      "a",
      "b",
      "x",
      "y",
      "c",
      "d",
      "e",
      "f",
    ]);
    expect(applyFileDiff([], fileOf("@@ -0,0 +1,2 @@\n+x\n+y\n"))).toEqual(["x", "y"]);
  });
});
