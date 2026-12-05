// The API routes that need GitHub or belong to a person.

import type {
  ApiError,
  CommentInput,
  DecisionResponseInput,
  DraftCommentEdit,
  DraftCommentInput,
  DraftsResponse,
  ResolveInput,
  ReviewInput,
  ThreadInput,
  DecisionResponsesResponse,
  SessionResponse,
  SettingsResponse,
  TriageQueueResponse,
  TriageState,
  ViewedFileInput,
  ViewedStepInput,
  ViewedStepsResponse,
} from "@sift/api-types";
import { GitHubError } from "@sift/github";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { Comments } from "./comments.ts";
import type { Store } from "./db/open.ts";
import { pullRequests, repos } from "./db/schema.ts";
import { githubApiError, githubStatus, type GitHubAccess } from "./github-access.ts";
import type { Inbox } from "./inbox.ts";
import {
  deleteView,
  inboxFiltersSchema,
  readPreferences,
  savedViewInputSchema,
  saveFilters,
  saveView,
} from "./preferences.ts";
import type { PullRequestDetails } from "./pull-request-detail.ts";
import { RefusedError, setResponse, setStepViewed } from "./review-marks.ts";
import type { TriageQueue } from "./triage/queue.ts";

export interface ApiDeps {
  store: Store;
  access: GitHubAccess;
  inbox: Inbox;
  details: PullRequestDetails;
  triage: TriageQueue;
  /** True when `access` is the stand-in of sample mode. */
  sample?: boolean;
}

const OWNER = /^[A-Za-z0-9_-]{1,100}$/;
const REPO = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

function repoParams(c: Context): { owner: string; name: string } {
  const owner = c.req.param("owner") ?? "";
  const name = c.req.param("name") ?? "";
  if (!OWNER.test(owner) || !REPO.test(name)) {
    throw new HTTPException(400, { message: "That is not a repository name." });
  }
  return { owner, name };
}

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  if (!/^application\/json\b/i.test(c.req.header("content-type") ?? "")) {
    throw new HTTPException(415, { message: "Send JSON." });
  }
  const body: unknown = await c.req.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join(".");
    throw new HTTPException(400, {
      message: `Not a valid request${where ? ` (${where})` : ""}: ${issue?.message ?? "unknown"}`,
    });
  }
  return parsed.data;
}

/** An error as a JSON response. */
export function errorResponse(c: Context, error: Error): Response {
  if (error instanceof GitHubError) {
    return c.json<ApiError>(githubApiError(error), githubStatus(error));
  }
  if (error instanceof RefusedError) {
    return c.json<ApiError>(
      { error: error.message, ...(error.code && { code: error.code }) },
      error.status,
    );
  }
  if (error instanceof HTTPException) {
    return c.json<ApiError>({ error: error.message || "Bad request" }, error.status);
  }
  console.error(error);
  return c.json<ApiError>({ error: "Internal error" }, 500);
}

const decisionResponseInput: z.ZodType<DecisionResponseInput> = z.strictObject({
  role: z.enum(["author", "reviewer"]),
  answer: z.enum(["confirmed-intended", "agree", "discuss"]).nullable(),
});
const viewedStepInput: z.ZodType<ViewedStepInput> = z.strictObject({ viewed: z.boolean() });
const viewedFileInput: z.ZodType<ViewedFileInput> = z.strictObject({
  path: z.string().min(1).max(4096),
  viewed: z.boolean(),
});

/** GitHub takes comments of up to 65536 characters. */
const body = z
  .string()
  .max(65_536, "is longer than GitHub takes")
  .refine((text) => text.trim().length > 0, "is empty");
const lineNumber = z.number().int().min(1).max(0x7fffffff);
const sha = z.string().min(1).max(100);
const draftInput: z.ZodType<DraftCommentInput> = z
  .strictObject({
    path: z.string().min(1).max(4096),
    side: z.enum(["LEFT", "RIGHT"]),
    line: lineNumber,
    startLine: lineNumber.nullable(),
    body,
    headSha: sha,
  })
  .refine((place) => place.startLine === null || place.startLine <= place.line, {
    message: "startLine is after line",
    path: ["startLine"],
  });
const draftEdit: z.ZodType<DraftCommentEdit> = z.strictObject({
  body,
  place: z
    .strictObject({
      path: z.string().min(1).max(4096),
      side: z.enum(["LEFT", "RIGHT"]),
      line: lineNumber,
      startLine: lineNumber.nullable(),
      headSha: sha,
    })
    .refine((place) => place.startLine === null || place.startLine <= place.line, {
      message: "startLine is after line",
      path: ["startLine"],
    })
    .nullable(),
});
const threadInput: z.ZodType<ThreadInput> = z
  .strictObject({
    path: z.string().min(1).max(4096),
    side: z.enum(["LEFT", "RIGHT"]),
    line: lineNumber.nullable(),
    startLine: lineNumber.nullable(),
    body,
    headSha: sha,
  })
  .refine(
    (place) => place.startLine === null || (place.line !== null && place.startLine <= place.line),
    { message: "startLine needs a line after it", path: ["startLine"] },
  );
const commentInput: z.ZodType<CommentInput> = z.strictObject({ body });
const resolveInput: z.ZodType<ResolveInput> = z.strictObject({ resolved: z.boolean() });
const reviewInput: z.ZodType<ReviewInput> = z.strictObject({
  event: z.enum(["comment", "approve", "request-changes"]),
  body: z.string().max(65_536, "is longer than GitHub takes"),
  headSha: sha,
});

function triageParam(c: Context): number {
  const id = Number(c.req.param("triageId"));
  if (!Number.isSafeInteger(id) || id < 1) throw new HTTPException(404, { message: "Not found" });
  return id;
}

/** The id of a decision or a step: whatever the agent wrote, which the triage must have. */
function itemParam(c: Context, name: string): string {
  const value = c.req.param(name) ?? "";
  if (value.length === 0 || value.length > 200) {
    throw new HTTPException(404, { message: "Not found" });
  }
  return value;
}

/** A draft's number. */
function draftParam(c: Context): number {
  const id = Number(c.req.param("draftId"));
  if (!Number.isSafeInteger(id) || id < 1) throw new HTTPException(404, { message: "Not found" });
  return id;
}

/** The pull request of a route's parameters. */
function pullParams(c: Context): { owner: string; name: string; number: number } {
  const { owner, name } = repoParams(c);
  const number = Number(c.req.param("number"));
  // GitHub's API takes 32-bit numbers.
  if (!Number.isInteger(number) || number < 1 || number > 0x7fffffff) {
    throw new HTTPException(404, { message: "Not found" });
  }
  return { owner, name, number };
}

export function apiRoutes({
  store,
  access,
  inbox,
  details,
  triage,
  sample = false,
}: ApiDeps): Hono {
  const api = new Hono();
  const { db } = store;
  const login = async () => (await access.session()).viewer.login;

  api.use(
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json<ApiError>({ error: "The request is too large." }, 413),
    }),
  );

  api.get("/session", async (c) => {
    try {
      const { viewer, tokenSource } = await access.session();
      return c.json<SessionResponse>({
        viewer,
        tokenSource: sample ? null : tokenSource,
        sample,
        problem: null,
      });
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      return c.json<SessionResponse>({
        viewer: null,
        tokenSource: null,
        sample,
        problem: githubApiError(error),
      });
    }
  });

  api.get("/inbox", async (c) => c.json(await inbox.read()));

  api.post("/inbox/sync", async (c) => {
    await inbox.sync(c.req.query("auto") === "1" ? "automatic" : "asked");
    return c.json(await inbox.read());
  });

  api.get("/inbox/preferences", async (c) => c.json(readPreferences(db, await login())));

  api.put("/inbox/filters", async (c) => {
    const filters = await readBody(c, inboxFiltersSchema);
    saveFilters(db, await login(), filters);
    return c.body(null, 204);
  });

  api.post("/views", async (c) => {
    const { name, filters } = await readBody(c, savedViewInputSchema);
    return c.json(saveView(db, await login(), name, filters));
  });

  api.delete("/views/:id", async (c) => {
    deleteView(db, await login(), Number(c.req.param("id")));
    return c.body(null, 204);
  });

  api.put("/repos/:owner/:name/tracked", async (c) => {
    const { owner, name } = repoParams(c);
    await inbox.track(owner, name);
    return c.json(await inbox.read());
  });

  api.delete("/repos/:owner/:name/tracked", async (c) => {
    const { owner, name } = repoParams(c);
    await inbox.untrack(owner, name);
    return c.json(await inbox.read());
  });

  const PULL = "/repos/:owner/:name/pulls/:number{[1-9][0-9]{0,9}}";

  api.get(PULL, async (c) => {
    const { owner, name, number } = pullParams(c);
    return c.json(await details.read(owner, name, number, c.req.query("fresh") === "1"));
  });

  /** The stored pull request of a route, without asking GitHub. */
  const known = (c: Context) => {
    const { owner, name, number } = pullParams(c);
    const row = db
      .select({ pr: pullRequests })
      .from(pullRequests)
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(and(eq(repos.owner, owner), eq(repos.name, name), eq(pullRequests.number, number)))
      .get();
    if (!row) throw new HTTPException(404, { message: "Sift has not read this pull request yet." });
    return row.pr;
  };

  // Where triage stands, from what Sift stored. Pages ask often while a run is active.
  api.get(`${PULL}/triage`, (c) => {
    const pr = known(c);
    return c.json<TriageState>(triage.state(pr.id, pr.headSha));
  });

  // Ask for a run of the pull request's head, or another one.
  api.post(`${PULL}/triage`, async (c) => {
    const { owner, name, number } = pullParams(c);
    if (triage.disabled) throw new HTTPException(409, { message: triage.disabled });
    const pr = await triage.ask(owner, name, number);
    return c.json<TriageState>(triage.state(pr.id, pr.headSha), 202);
  });

  // Cancel the pull request's queued and running runs.
  api.delete(`${PULL}/triage`, (c) => {
    const pr = known(c);
    triage.cancel(pr.id);
    return c.json<TriageState>(triage.state(pr.id, pr.headSha));
  });

  // Set or withdraw this person's answer to a decision. Stored in Sift only.
  api.put(`${PULL}/triage/:triageId/decisions/:decisionId`, async (c) => {
    const pr = known(c);
    const input = await readBody(c, decisionResponseInput);
    const responses = setResponse(db, {
      pr,
      triageId: triageParam(c),
      decisionId: itemParam(c, "decisionId"),
      login: await login(),
      input,
    });
    return c.json<DecisionResponsesResponse>({ responses });
  });

  // Mark a walkthrough step as viewed, or unmark it. Stored in Sift only.
  api.put(`${PULL}/triage/:triageId/steps/:stepId`, async (c) => {
    const pr = known(c);
    const { viewed } = await readBody(c, viewedStepInput);
    const viewedSteps = setStepViewed(db, {
      pr,
      triageId: triageParam(c),
      stepId: itemParam(c, "stepId"),
      login: await login(),
      viewed,
    });
    return c.json<ViewedStepsResponse>({ viewedSteps });
  });

  // Tick a file as viewed on GitHub, or untick it, and answer with the page read again.
  api.put(`${PULL}/files/viewed`, async (c) => {
    const { owner, name, number } = pullParams(c);
    const { path, viewed } = await readBody(c, viewedFileInput);
    return c.json(await details.setFileViewed(owner, name, number, path, viewed));
  });

  // Comments and the review. Drafts stay in Sift; everything else goes to GitHub
  // and answers with the page read again.
  const comments = new Comments(store, details);

  api.post(`${PULL}/drafts`, async (c) => {
    const input = await readBody(c, draftInput);
    return c.json<DraftsResponse>({ drafts: await comments.addDraft(pullParams(c), input) });
  });

  api.patch(`${PULL}/drafts/:draftId{[1-9][0-9]{0,15}}`, async (c) => {
    const pr = known(c);
    const edit = await readBody(c, draftEdit);
    const drafts = await comments.editDraft(pullParams(c), pr, await login(), draftParam(c), edit);
    return c.json<DraftsResponse>({ drafts });
  });

  api.delete(`${PULL}/drafts/:draftId{[1-9][0-9]{0,15}}`, async (c) => {
    const pr = known(c);
    const drafts = comments.deleteDraft(pullParams(c), pr, await login(), draftParam(c));
    return c.json<DraftsResponse>({ drafts });
  });

  api.post(`${PULL}/threads`, async (c) => {
    const input = await readBody(c, threadInput);
    return c.json(await comments.addThread(pullParams(c), input));
  });

  api.post(`${PULL}/threads/:threadId/replies`, async (c) => {
    const { body: text } = await readBody(c, commentInput);
    return c.json(await comments.reply(pullParams(c), itemParam(c, "threadId"), text));
  });

  api.put(`${PULL}/threads/:threadId/resolved`, async (c) => {
    const { resolved } = await readBody(c, resolveInput);
    return c.json(await comments.setResolved(pullParams(c), itemParam(c, "threadId"), resolved));
  });

  api.post(`${PULL}/comments`, async (c) => {
    const { body: text } = await readBody(c, commentInput);
    return c.json(await comments.addComment(pullParams(c), text));
  });

  // Open a thread on the decision's primary anchor; the answer becomes "discuss".
  api.post(`${PULL}/triage/:triageId/decisions/:decisionId/discuss`, async (c) => {
    const { body: text } = await readBody(c, commentInput);
    const page = await comments.discuss(
      pullParams(c),
      triageParam(c),
      itemParam(c, "decisionId"),
      text,
    );
    return c.json(page);
  });

  api.post(`${PULL}/reviews`, async (c) => {
    const input = await readBody(c, reviewInput);
    return c.json(await comments.submitReview(pullParams(c), input));
  });

  api.get("/triage/queue", (c) => c.json<TriageQueueResponse>({ runs: triage.queue() }));

  api.get("/settings", async (c) =>
    c.json<SettingsResponse>(await triage.settings(c.req.query("fresh") === "1")),
  );

  return api;
}
