// The API routes that need GitHub or belong to a person.

import type {
  ApiError,
  DecisionResponseInput,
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
    return c.json<ApiError>({ error: error.message }, error.status);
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

  const triageParam = (c: Context): number => {
    const id = Number(c.req.param("triageId"));
    if (!Number.isSafeInteger(id) || id < 1) throw new HTTPException(404, { message: "Not found" });
    return id;
  };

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

  api.get("/triage/queue", (c) => c.json<TriageQueueResponse>({ runs: triage.queue() }));

  api.get("/settings", async (c) =>
    c.json<SettingsResponse>(await triage.settings(c.req.query("fresh") === "1")),
  );

  return api;
}
