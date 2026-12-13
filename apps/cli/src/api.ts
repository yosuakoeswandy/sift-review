// The API routes that need GitHub or belong to a person.

import type {
  ApiError,
  CommentInput,
  DecisionResponseInput,
  DraftCommentEdit,
  DraftCommentInput,
  DraftsResponse,
  FileLinesResponse,
  ResolveInput,
  ReviewInput,
  ThreadInput,
  DecisionResponsesResponse,
  PersonalSettingsInput,
  QueuedRun,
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
import type { Installation } from "./auth/github-app.ts";
import { SignedOutError } from "./auth/sessions.ts";
import type { Store } from "./db/open.ts";
import { pullRequests, repos } from "./db/schema.ts";
import { fileLines } from "./file-lines.ts";
import { githubApiError, githubStatus } from "./github-access.ts";
import { notReadable, type Person } from "./people.ts";
import {
  deleteView,
  inboxFiltersSchema,
  personalAutoTriage,
  readPreferences,
  savedViewInputSchema,
  saveFilters,
  savePersonalAutoTriage,
  saveView,
} from "./preferences.ts";
import { RefusedError, setResponse, setStepViewed } from "./review-marks.ts";
import { LimitReachedError } from "./triage/limits.ts";
import type { TriageQueue } from "./triage/queue.ts";

export interface ApiDeps {
  store: Store;
  /** Who sent the request. */
  person: (c: Context) => Person;
  triage: TriageQueue;
  /** True when GitHub is the stand-in of sample mode. */
  sample?: boolean;
  /** Set on a shared Sift that people sign in to. */
  shared?: SharedDeps | null;
}

/** What only a shared Sift has. */
export interface SharedDeps {
  /** The App's installations where the person can read something. */
  installations: (person: Person, login: string) => Promise<Installation[]>;
  installUrl: () => Promise<string>;
  /** Whether the deployment lets people turn on automatic triage. */
  autoTriage: boolean;
}

/** Why Resolve is not offered on a shared Sift. */
export const RESOLVE_ON_GITHUB =
  "Resolve this thread on GitHub: Sift's GitHub App does not ask for the permission that resolving needs, because it would also let the App change code.";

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
  if (error instanceof SignedOutError) {
    return c.json<ApiError>({ error: error.message, code: "signed-out" }, 401);
  }
  if (error instanceof GitHubError) {
    return c.json<ApiError>(githubApiError(error), githubStatus(error));
  }
  if (error instanceof RefusedError) {
    return c.json<ApiError>(
      { error: error.message, ...(error.code && { code: error.code }) },
      error.status,
    );
  }
  if (error instanceof LimitReachedError) {
    c.header("Retry-After", String(error.reached.retryAfterSeconds));
    return c.json<ApiError>({ error: error.message, code: "limit-reached" }, 429);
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
const text = z.string().max(65_536, "is longer than GitHub takes");
const body = text.refine((value) => value.trim().length > 0, "is empty");
const path = z.string().min(1).max(4096);
const side = z.enum(["LEFT", "RIGHT"]);
const lineNumber = z.number().int().min(1).max(0x7fffffff);
const sha = z.string().min(1).max(100);
/** A range's first line comes before its last; a comment on a file has neither. */
const ordered = {
  check: (place: { line: number | null; startLine: number | null }) =>
    place.startLine === null || (place.line !== null && place.startLine <= place.line),
  message: { message: "startLine needs a line at or after it", path: ["startLine"] },
};
const place = z.strictObject({
  path,
  side,
  line: lineNumber,
  startLine: lineNumber.nullable(),
  headSha: sha,
});
const draftInput: z.ZodType<DraftCommentInput> = place
  .extend({ body })
  .refine(ordered.check, ordered.message);
const draftEdit: z.ZodType<DraftCommentEdit> = z.strictObject({
  body,
  place: place.refine(ordered.check, ordered.message).nullable(),
});
const threadInput: z.ZodType<ThreadInput> = place
  .extend({
    line: lineNumber.nullable(),
    body,
    replacesDraft: z.number().int().min(1).nullable().optional(),
  })
  .refine(ordered.check, ordered.message);
const commentInput: z.ZodType<CommentInput> = z.strictObject({ body });
const personalSettingsInput: z.ZodType<PersonalSettingsInput> = z.strictObject({
  autoTriage: z.boolean(),
});
const resolveInput: z.ZodType<ResolveInput> = z.strictObject({ resolved: z.boolean() });
const reviewInput: z.ZodType<ReviewInput> = z.strictObject({
  event: z.enum(["comment", "approve", "request-changes"]),
  body: text,
  headSha: sha,
});

/** A number that names a stored row, such as a triage or a draft. */
function idParam(c: Context, name: string): number {
  const id = Number(c.req.param(name));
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

export function apiRoutes({ store, person, triage, sample = false, shared = null }: ApiDeps): Hono {
  const api = new Hono();
  const { db } = store;
  const login = async (c: Context) => (await person(c).access.session()).viewer.login;

  api.use(
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json<ApiError>({ error: "The request is too large." }, 413),
    }),
  );

  api.get("/session", async (c) => {
    const mode = shared ? "server" : "local";
    try {
      const me = person(c);
      const { viewer, tokenSource } = await me.access.session();
      // Unknown when GitHub cannot say: the menu then leaves the note out.
      const [found, installUrl] = shared
        ? await Promise.all([
            shared.installations(me, viewer.login).catch(() => null),
            shared.installUrl().catch(() => null),
          ])
        : [null, null];
      return c.json<SessionResponse>({
        viewer,
        tokenSource: sample ? null : tokenSource,
        mode,
        installations: found?.map(({ account, type }) => ({ account, type })) ?? null,
        installUrl,
        sample,
        problem: null,
      });
    } catch (error) {
      if (!(error instanceof GitHubError) || error instanceof SignedOutError) throw error;
      return c.json<SessionResponse>({
        viewer: null,
        tokenSource: null,
        mode,
        installations: null,
        installUrl: null,
        sample,
        problem: githubApiError(error),
      });
    }
  });

  api.get("/inbox", async (c) => c.json(await person(c).inbox.read()));

  api.post("/inbox/sync", async (c) => {
    const { inbox } = person(c);
    await inbox.sync(c.req.query("auto") === "1" ? "automatic" : "asked");
    return c.json(await inbox.read());
  });

  api.get("/inbox/preferences", async (c) => c.json(readPreferences(db, await login(c))));

  api.put("/inbox/filters", async (c) => {
    const filters = await readBody(c, inboxFiltersSchema);
    saveFilters(db, await login(c), filters);
    return c.body(null, 204);
  });

  api.post("/views", async (c) => {
    const { name, filters } = await readBody(c, savedViewInputSchema);
    return c.json(saveView(db, await login(c), name, filters));
  });

  api.delete("/views/:id", async (c) => {
    deleteView(db, await login(c), Number(c.req.param("id")));
    return c.body(null, 204);
  });

  // The one place that decides who may see what of a repository: everything
  // under it passes here first. GitHub, asked with this person's token, must
  // say they can read the repository, or the answer is the same as for one
  // that does not exist.
  api.use("/repos/:owner/:name/*", async (c, next) => {
    const { owner, name } = repoParams(c);
    if (!(await person(c).canRead(owner, name))) throw notReadable(shared !== null);
    await next();
  });

  api.put("/repos/:owner/:name/tracked", async (c) => {
    const { owner, name } = repoParams(c);
    const { inbox } = person(c);
    await inbox.track(owner, name);
    return c.json(await inbox.read());
  });

  api.delete("/repos/:owner/:name/tracked", async (c) => {
    const { owner, name } = repoParams(c);
    const { inbox } = person(c);
    await inbox.untrack(owner, name);
    return c.json(await inbox.read());
  });

  // The lines of a file at a commit, for what a diff leaves out between its hunks.
  api.get("/repos/:owner/:name/commits/:sha/file", async (c) => {
    const { owner, name } = repoParams(c);
    const sha = c.req.param("sha");
    const path = c.req.query("path") ?? "";
    return c.json<FileLinesResponse>(await fileLines(person(c).access, owner, name, sha, path));
  });

  const PULL = "/repos/:owner/:name/pulls/:number{[1-9][0-9]{0,9}}";

  api.get(PULL, async (c) => {
    const { owner, name, number } = pullParams(c);
    return c.json(await person(c).details.read(owner, name, number, c.req.query("fresh") === "1"));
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
    const pr = await triage.ask(person(c).access, owner, name, number);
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
      triageId: idParam(c, "triageId"),
      decisionId: itemParam(c, "decisionId"),
      login: await login(c),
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
      triageId: idParam(c, "triageId"),
      stepId: itemParam(c, "stepId"),
      login: await login(c),
      viewed,
    });
    return c.json<ViewedStepsResponse>({ viewedSteps });
  });

  // Tick a file as viewed on GitHub, or untick it, and answer with the page read again.
  api.put(`${PULL}/files/viewed`, async (c) => {
    const { owner, name, number } = pullParams(c);
    const { path, viewed } = await readBody(c, viewedFileInput);
    return c.json(await person(c).details.setFileViewed(owner, name, number, path, viewed));
  });

  // Comments and the review. Drafts stay in Sift; everything else goes to GitHub
  // and answers with the page read again.
  const comments = (c: Context) => person(c).comments;

  api.post(`${PULL}/drafts`, async (c) => {
    const input = await readBody(c, draftInput);
    return c.json<DraftsResponse>({ drafts: await comments(c).addDraft(pullParams(c), input) });
  });

  const DRAFT = `${PULL}/drafts/:draftId{[1-9][0-9]{0,15}}`;

  api.patch(DRAFT, async (c) => {
    const pr = known(c);
    const edit = await readBody(c, draftEdit);
    const drafts = await comments(c).editDraft(
      pullParams(c),
      pr,
      await login(c),
      idParam(c, "draftId"),
      edit,
    );
    return c.json<DraftsResponse>({ drafts });
  });

  api.delete(DRAFT, async (c) => {
    const pr = known(c);
    const drafts = comments(c).deleteDraft(
      pullParams(c),
      pr,
      await login(c),
      idParam(c, "draftId"),
    );
    return c.json<DraftsResponse>({ drafts });
  });

  api.post(`${PULL}/threads`, async (c) => {
    const input = await readBody(c, threadInput);
    return c.json(await comments(c).addThread(pullParams(c), input));
  });

  api.post(`${PULL}/threads/:threadId/replies`, async (c) => {
    const { body: text } = await readBody(c, commentInput);
    return c.json(await comments(c).reply(pullParams(c), itemParam(c, "threadId"), text));
  });

  api.put(`${PULL}/threads/:threadId/resolved`, async (c) => {
    const { resolved } = await readBody(c, resolveInput);
    if (shared) throw new HTTPException(403, { message: RESOLVE_ON_GITHUB });
    return c.json(await comments(c).setResolved(pullParams(c), itemParam(c, "threadId"), resolved));
  });

  api.post(`${PULL}/comments`, async (c) => {
    const { body: text } = await readBody(c, commentInput);
    return c.json(await comments(c).addComment(pullParams(c), text));
  });

  // Open a thread on the decision's primary anchor; the answer becomes "discuss".
  api.post(`${PULL}/triage/:triageId/decisions/:decisionId/discuss`, async (c) => {
    const { body: text } = await readBody(c, commentInput);
    const page = await comments(c).discuss(
      pullParams(c),
      idParam(c, "triageId"),
      itemParam(c, "decisionId"),
      text,
    );
    return c.json(page);
  });

  api.post(`${PULL}/reviews`, async (c) => {
    const input = await readBody(c, reviewInput);
    return c.json(await comments(c).submitReview(pullParams(c), input));
  });

  // Runs of repositories the person cannot read are "another run".
  api.get("/triage/queue", async (c) => {
    const me = person(c);
    const runs = await Promise.all(
      triage.queue().map(async (one): Promise<QueuedRun> => {
        if (one.repo && (await me.canRead(one.repo.owner, one.repo.name))) return one;
        return {
          repo: null,
          number: null,
          title: null,
          run: { ...one.run, headSha: "", error: null, notes: [], costUsd: null },
        };
      }),
    );
    return c.json<TriageQueueResponse>({ runs });
  });

  api.get("/settings", async (c) => {
    const settings = await triage.settings(c.req.query("fresh") === "1");
    const personal = shared
      ? {
          autoTriage: shared.autoTriage ? (personalAutoTriage(db, await login(c)) ?? true) : null,
        }
      : null;
    return c.json<SettingsResponse>({ ...settings, personal });
  });

  api.put("/settings/personal", async (c) => {
    if (!shared) {
      throw new HTTPException(404, { message: "This Sift has no personal settings." });
    }
    const { autoTriage } = await readBody(c, personalSettingsInput);
    if (!shared.autoTriage) {
      throw new HTTPException(409, {
        message: "This Sift does not triage automatically, so there is nothing to turn on.",
      });
    }
    savePersonalAutoTriage(db, await login(c), autoTriage);
    return c.body(null, 204);
  });

  return api;
}
