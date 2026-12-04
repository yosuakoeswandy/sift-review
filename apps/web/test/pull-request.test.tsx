// @vitest-environment jsdom
import type { PrDetail, SessionResponse } from "@sift/api-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionsForTest } from "./decision-actions";
import { routeTree } from "../src/router";
import {
  answer,
  commentOf,
  prOf,
  runOf,
  sampleTriage,
  stalePr,
  stateOf,
  SUMMARY,
  threadOf,
  triageOf,
  untriagedPr,
} from "./pr-fixture";

beforeEach(() => {
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Answers a request that changes something. */
type Write = (path: string, body: unknown) => Response | Promise<Response>;

/** The whole app at a pull request, with a server that answers this. */
async function open(pr: PrDetail, viewer = "dnovak", query = "", write?: Write) {
  const session: SessionResponse = {
    viewer: { login: viewer, avatarUrl: null },
    tokenSource: "gh",
    sample: false,
    problem: null,
  };
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") {
      if (!write) throw new Error(`Unexpected ${init.method} ${path}`);
      return Promise.resolve(write(path, JSON.parse(String(init.body)) as unknown));
    }
    return Promise.resolve(Response.json(path === "/api/session" ? session : pr));
  });
  const history = createMemoryHistory({ initialEntries: [`/acme/shop/pull/88${query}`] });
  const router = createRouter({ routeTree, history });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 1 });
  await screen.findByRole("img", { name: new RegExp(`Signed in as ${viewer}`) });
}

const NASTY = '<script>alert("x")</script> **bold** [link](https://example.com) <b>b</b>';

describe("what the agent wrote", () => {
  it("is shown literally", async () => {
    const triage = sampleTriage();
    triage.risk.headline = `headline ${NASTY}`;
    triage.risk.reasons[0] = { text: `reason ${NASTY}`, direction: "raises", paths: [NASTY] };
    triage.risk.sensitiveAreas = [`area ${NASTY}`];
    const [first] = triage.decisions;
    if (!first) throw new Error("no decision");
    first.title = `title ${NASTY}`;
    first.detail = `detail ${NASTY}`;
    await open(
      prOf({
        triage: triageOf(triage),
        triageState: stateOf({
          summary: { ...SUMMARY, headline: triage.risk.headline },
          lastRun: runOf({ status: "failed", error: `error ${NASTY}` }),
        }),
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^High risk/ }));
    const text = document.body.textContent ?? "";
    for (const part of ["headline", "reason", "area", "title", "detail", "error"]) {
      expect(text).toContain(`${part} ${NASTY}`);
    }
    expect(document.querySelector("script, strong, b")).toBeNull();
    expect(document.querySelector('a[href="https://example.com"]')).toBeNull();
  });
});

describe("what the agent wrote, in Files changed", () => {
  it("is shown literally", async () => {
    const triage = sampleTriage();
    const file = triage.files.find((one) => one.path === "src/orders/totals.ts");
    const [decision] = triage.decisions;
    if (!file?.focus?.[0] || !decision) throw new Error("not in the sample");
    file.reason = `reason ${NASTY}`;
    file.focus[0].note = `focus ${NASTY}`;
    decision.title = `title ${NASTY}`;
    decision.detail = `detail ${NASTY}`;
    await open(prOf({ triage: triageOf(triage) }), "dnovak", "?tab=files&view=files");
    const text = document.body.textContent ?? "";
    for (const part of ["reason", "focus", "title", "detail"]) {
      expect(text).toContain(`${part} ${NASTY}`);
    }
    expect(document.querySelector("script, strong, b")).toBeNull();
    expect(document.querySelector('a[href="https://example.com"]')).toBeNull();
  });
});

describe("the walkthrough", () => {
  const walk = (pr: PrDetail, query = "") =>
    open(pr, "dnovak", `?tab=files&view=walkthrough${query}`);
  const all = (selector: string) => document.querySelectorAll(selector).length;

  it("shows what the agent wrote literally, all of it", async () => {
    const triage = sampleTriage();
    const { walkthrough } = triage;
    if (!walkthrough) throw new Error("no walkthrough");
    const written: string[] = [];
    const nasty = (what: string) => {
      const text = `${what} ${written.length} ${NASTY}`;
      written.push(text);
      return text;
    };
    walkthrough.orderingNote = nasty("order");
    for (const flow of walkthrough.flows) {
      flow.title = nasty("flow");
      flow.summary = nasty("summary");
      for (const step of flow.steps) {
        step.title = nasty("step");
        step.note = nasty("note");
        step.layer = nasty("layer");
        step.untested = nasty("untested");
        if (step.from) {
          step.from.text = nasty("from");
          step.from.symbol = nasty("symbol");
        }
        for (const slice of step.slices) slice.note = nasty("slice");
      }
    }
    for (const group of walkthrough.supporting) {
      group.title = nasty("group");
      group.note = nasty("group note");
      for (const slice of group.slices) slice.note = nasty("group slice");
    }
    await walk(prOf({ triage: triageOf(triage) }));
    for (const button of screen.getAllByRole("button", { name: /^Expand group/ })) {
      await userEvent.click(button);
    }
    const text = document.body.textContent ?? "";
    expect(written.length).toBeGreaterThan(60);
    expect(written.filter((one) => !text.includes(one))).toEqual([]);
    expect(document.querySelector("script, strong, b")).toBeNull();
    expect(document.querySelector('a[href="https://example.com"]')).toBeNull();
  });

  it("has the controls that comment and discuss disabled, and ticks the steps that were viewed", async () => {
    const triage = triageOf(undefined, { viewedSteps: ["s2"] });
    const threads = [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])];
    await walk(prOf({ triage, threads }));
    for (const name of ["Review changes", "Reply…", "Discuss", /^Add a comment on/]) {
      for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name })) {
        expect([button.disabled, button.title]).toEqual([true, "Not available in Sift yet"]);
      }
    }
    for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name: "Agree" })) {
      expect(button.disabled).toBe(false);
    }
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox", { name: /^Viewed step/ });
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((number) => [number === 2, false]),
    );
    // A viewed step starts closed.
    expect(screen.getByRole("button", { name: "Expand step 2" })).toBeTruthy();
    screen.getByText("1 of 7 steps viewed");
  });

  it("keeps the threads that have no line in it", async () => {
    const thread = (id: string, over: Parameters<typeof threadOf>[1]) =>
      threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z", { body: `about ${id}` })], {
        id,
        ...over,
      });
    await walk(
      prOf({
        threads: [
          thread("placed", {}),
          // An unchanged line that no slice has.
          thread("unchanged", { line: 21 }),
          thread("outdated", { line: null, isOutdated: true }),
          thread("elsewhere", { path: "gone.ts" }),
        ],
      }),
    );
    const list = within(screen.getByRole("region", { name: /^Threads on lines that the walk/ }));
    for (const name of ["unchanged", "outdated", "elsewhere"]) list.getByText(`about ${name}`);
    expect(list.queryByText("about placed")).toBeNull();
    screen.getByText("about placed");
  });

  it("draws no threads on the triaged diff of a stale triage", async () => {
    const threads = [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])];
    await walk(stalePr({ threads }), "&diff=triaged");
    screen.getByText(/This is not the current code/);
    expect([all("[data-step]"), all("[data-thread]")]).toEqual([10, 0]);
    expect(all("button[aria-label^='Add a comment']")).toBe(0);
  });

  it("says how much is missing when the walkthrough is not complete, and keeps working", async () => {
    const triage = sampleTriage();
    triage.walkthrough?.flows.pop();
    triage.walkthrough?.supporting.pop();
    await walk(prOf({ triage: triageOf(triage) }));
    const missing = document.querySelector("[data-coverage=incomplete]") as HTMLElement;
    expect(missing.textContent).toContain(
      "5 of 114 changed lines not placed in the walkthrough, 1 excerpt shown twice.",
    );
    expect(
      within(missing).getByRole("link", { name: "docs/pricing.md" }).getAttribute("href"),
    ).toBe("/acme/shop/pull/88?tab=files#file:docs/pricing.md");
    screen.getByText(/2 decisions with a place that no step shows: 2, 6\./);
    expect(all("[data-step]")).toBe(8);
  });

  it("says so when the address names a line that it does not show", async () => {
    await walk(prOf(), "#R21:src/orders/totals.ts");
    expect(screen.getByRole("link", { name: "file order" }).getAttribute("href")).toBe(
      "/acme/shop/pull/88?tab=files#R21:src/orders/totals.ts",
    );
  });
});

describe("Files changed", () => {
  const files = (pr: PrDetail, query = "") => open(pr, "dnovak", `?tab=files&view=files${query}`);
  const all = (selector: string) => document.querySelectorAll(selector).length;
  const walkthrough = () => screen.getByRole<HTMLButtonElement>("button", { name: "Walkthrough" });

  it("annotates the diff of the current head", async () => {
    await files(prOf({ viewedFiles: ["locales/de.json", "gone.ts"] }));
    expect([all("[data-file]"), all("[data-mark]"), all("[data-decision]")]).toEqual([11, 8, 8]);
    screen.getByText("1 of 11 files viewed");
    screen.getByText("0 of 6 decisions answered");
    screen.getByRole("button", { name: /^Must read: 2 files/ });
    screen.getByRole("heading", { name: "src/orders/totals.ts, Must read" });
    const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
    expect(box("Viewed locales/de.json").checked).toBe(true);
    expect(box("Viewed locales/fr.json").checked).toBe(false);
    expect(box("Viewed locales/fr.json").disabled).toBe(false);
    // A viewed file starts closed, as on GitHub.
    screen.getByRole("button", { name: "Expand locales/de.json" });
    screen.getByRole("button", { name: "Collapse locales/fr.json" });
  });

  it("has the controls that comment and discuss disabled", async () => {
    await files(prOf({ threads: [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])] }));
    for (const name of ["Review changes", "Reply…", "Discuss", /^Add a comment on/]) {
      const found = screen.getAllByRole<HTMLButtonElement>("button", { name });
      for (const button of found) {
        expect([button.disabled, button.title]).toEqual([true, "Not available in Sift yet"]);
      }
    }
  });

  it("shows the current diff without annotations when the triage is stale", async () => {
    await files(stalePr());
    expect([all("[data-file]"), all("[data-mark]"), all("[data-decision]")]).toEqual([11, 0, 0]);
    expect([all("[data-attention]"), all("[data-focus]")]).toEqual([0, 0]);
    expect(screen.queryByText(/answered/)).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/7d1f0c9.*older commit, 20565a6/);
    expect([walkthrough().disabled, walkthrough().title]).toEqual([
      true,
      "The walkthrough is of an older commit.",
    ]);
    await userEvent.click(
      screen.getByRole("link", { name: "Show the diff at the triaged commit" }),
    );
    await screen.findByText(/This is not the current code/);
    expect([all("[data-mark]"), all("[data-decision]")]).toEqual([8, 8]);
    // Viewed marks are GitHub's, of the current head.
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "Viewed locales/fr.json" });
    expect(box.disabled).toBe(true);
    expect(box.closest("label")?.title).toMatch(/^GitHub keeps Viewed for the current diff/);
    expect(walkthrough().disabled).toBe(false);
    await userEvent.click(screen.getByRole("link", { name: "Show the current diff" }));
    await waitFor(() => expect(all("[data-mark]")).toBe(0));
  });

  it("draws threads only on the diff of the current head", async () => {
    const threads = [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])];
    await files(stalePr({ threads }), "&diff=triaged");
    expect([all("[data-thread]"), all("button[aria-label^='Add a comment']")]).toEqual([0, 0]);
    await userEvent.click(screen.getByRole("link", { name: "Show the current diff" }));
    await waitFor(() => expect(all("[data-thread]")).toBe(1));
  });

  it("says why a stale pull request has no diff", async () => {
    await files(stalePr({ liveDiff: null, liveDiffError: "GitHub did not answer." }));
    screen.getByText("GitHub did not answer.");
    screen.getByRole("link", { name: "Show the diff at the triaged commit" });
  });

  it("without a triage has no annotations and says why there is no walkthrough", async () => {
    await open(untriagedPr(), "dnovak", "?tab=files&view=walkthrough");
    expect([all("[data-file]"), all("[data-mark]"), all("[data-attention]")]).toEqual([11, 0, 0]);
    expect(walkthrough().title).toBe("This pull request has not been triaged.");
    expect(screen.queryByRole("group", { name: "Files by attention" })).toBeNull();
  });

  it("with a triage without a walkthrough keeps the annotations", async () => {
    const { walkthrough: _none, ...triage } = sampleTriage();
    await files(prOf({ triage: triageOf(triage) }));
    expect(all("[data-mark]")).toBe(8);
    expect(walkthrough().title).toBe("The agent wrote no walkthrough for this pull request.");
  });

  it("says what GitHub does not send", async () => {
    const partial = { omittedPaths: ["docs/pricing.md"], missingFiles: 3 };
    const pr = untriagedPr();
    const diff = pr.liveDiff;
    if (!diff) throw new Error("no diff");
    await files({ ...pr, liveDiff: { ...diff, partial } });
    expect(screen.getByRole("status").textContent).toContain(
      "1 file without lines. 3 files not listed.",
    );
  });

  it("starts with large and deleted files closed, and opens the one named", async () => {
    const pr = untriagedPr();
    const diff = pr.liveDiff;
    if (!diff) throw new Error("no diff");
    const changed = diff.files.map((file, index) =>
      index === 1
        ? { ...file, status: "deleted" as const }
        : index === 0 || file.path === "src/invoices/renderInvoice.ts"
          ? { ...file, additions: 500 }
          : file,
    );
    await files(
      { ...pr, liveDiff: { ...diff, files: changed } },
      "#R9:src/invoices/renderInvoice.ts",
    );
    const expand = screen.getAllByRole("button", { name: /^Expand (?!group)/ });
    expect(expand.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Expand docs/pricing.md",
      "Expand locales/de.json",
    ]);
    expect(screen.getAllByRole("button", { name: /^Collapse (?!skim)/ })).toHaveLength(9);
    expect(all("[data-target]")).toBe(1);
  });

  it("keeps resolved threads to a line, and threads without a place under the header", async () => {
    const thread = (id: string, over: Parameters<typeof threadOf>[1]) =>
      threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z", { body: `about ${id}` })], {
        id,
        ...over,
      });
    await files(
      prOf({
        threads: [
          thread("open", {}),
          thread("resolved", { isResolved: true }),
          thread("outdated", { line: null, isOutdated: true }),
          thread("elsewhere", { path: "gone.ts" }),
        ],
      }),
    );
    screen.getByText("about open");
    expect(screen.queryByText("about resolved")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^Review thread.*Resolved/ }));
    screen.getByText("about resolved");
    within(screen.getByRole("group", { name: /^Threads on lines of totals.ts/ })).getByText(
      "about outdated",
    );
    within(screen.getByRole("region", { name: /^Threads on files/ })).getByText("about elsewhere");
  });

  it("narrows the tree and leaves the files", async () => {
    await files(prOf());
    const tree = within(screen.getByRole("navigation", { name: "Changed files" }));
    expect(tree.getAllByRole("link")).toHaveLength(11);
    await userEvent.type(screen.getByRole("searchbox"), "locales");
    expect(tree.getAllByRole("link")).toHaveLength(3);
    expect(all("[data-file]")).toBe(11);
    await userEvent.type(screen.getByRole("searchbox"), "nothing");
    tree.getByText("No files match the filter.");
    await userEvent.click(screen.getByRole("button", { name: "Hide the file tree" }));
    expect(screen.queryByRole("navigation", { name: "Changed files" })).toBeNull();
  });
});

describe("the tier popover", () => {
  it("has the headline, the reasons with their direction, the areas and the commit", async () => {
    await open(prOf());
    await userEvent.click(screen.getByRole("button", { name: "High risk. Show why" }));
    const popover = screen.getByRole("dialog");
    const reasons = within(within(popover).getByRole("list", { name: "Reasons" })).getAllByRole(
      "listitem",
    );
    expect(reasons.map((item) => /^(raises|lowers): /.exec(item.textContent ?? "")?.[1])).toEqual([
      "raises",
      "raises",
      "raises",
      "lowers",
    ]);
    expect(
      within(popover).getByRole("link", { name: "src/config/flags.ts" }).getAttribute("href"),
    ).toBe("/acme/shop/pull/88?tab=files#file:src/config/flags.ts");
    expect(popover.textContent).toContain("order totals");
    expect(popover.textContent).toContain("Triaged at 20565a6");
  });

  it("names the head when the triage is of an older commit", async () => {
    await open(stalePr());
    await userEvent.click(screen.getByRole("button", { name: /^High risk, from an older/ }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "Triaged at 20565a6; the head is now 7d1f0c9.",
    );
  });
});

describe("a decision card", () => {
  it("has its tags, its anchors and the reviewer's controls", async () => {
    await open(prOf({ triage: triageOf(undefined, { responses: [answer()] }) }));
    const card = within(await screen.findByRole("article", { name: /^Decision 1 of 6/ }));
    for (const tag of ["Product", "High impact", "Stated by author"]) card.getByText(tag);
    card.getByText("Stated in the description");
    card.getByText("You agreed");
    const agree = card.getByRole<HTMLButtonElement>("button", { name: "Agree" });
    expect([agree.getAttribute("aria-pressed"), agree.disabled]).toEqual(["true", false]);
    expect(agree.title).toBe("Press again to withdraw your answer");
    const discuss = card.getByRole<HTMLButtonElement>("button", { name: "Discuss" });
    expect([discuss.disabled, discuss.title]).toEqual([true, "Not available in Sift yet"]);
    expect(card.getByRole("link", { name: "totals.ts · line 55" }).getAttribute("href")).toBe(
      "/acme/shop/pull/88?tab=files#R55:src/orders/totals.ts",
    );

    expect(card.queryByText(/const freeShippingGapCents/)).toBeNull();
    await userEvent.click(card.getByRole("button", { name: "Show line 55 of totals.ts" }));
    card.getByText(/const freeShippingGapCents/);
    await userEvent.click(card.getByRole("button", { name: "Hide line 55 of totals.ts" }));
    expect(card.queryByText(/const freeShippingGapCents/)).toBeNull();

    const second = within(screen.getByRole("article", { name: /^Decision 2 of 6/ }));
    second.getByText("Found in code");
    second.getByText("Not stated in the description");
  });

  it("gives the author something to confirm and nothing to review", async () => {
    const responses = [
      answer({
        decisionId: "d2",
        role: "author",
        answer: "confirmed-intended",
        userLogin: "mira-k",
      }),
    ];
    await open(prOf({ triage: triageOf(undefined, { responses }) }), "mira-k");
    await screen.findByRole("button", { name: /^Decisions 4 of 6 answered/ });
    expect(screen.queryByRole("button", { name: "Agree" })).toBeNull();
    const card = (n: number) =>
      within(screen.getByRole("article", { name: new RegExp(`^Decision ${n} of 6`) }));
    card(2).getByText("Confirmed intended");
    expect(
      card(3).getByRole<HTMLButtonElement>("button", { name: "Confirm intended" }).disabled,
    ).toBe(false);
    card(2).getByRole("button", { name: "Undo" });
  });

  it("calls its handlers when it has them", async () => {
    const called: string[] = [];
    render(
      <ActionsForTest
        handlers={{
          onAgree: () => called.push("agree"),
          onDiscuss: () => called.push("discuss"),
          onConfirm: () => called.push("confirm"),
        }}
      />,
    );
    for (const name of ["Agree", "Discuss", "Confirm intended"]) {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      expect([button.disabled, button.title]).toEqual([false, ""]);
      await userEvent.click(button);
    }
    expect(called).toEqual(["agree", "discuss", "confirm"]);
  });

  it("disables a control without a handler, and says why", () => {
    render(<ActionsForTest handlers={{ onAgree: () => undefined }} />);
    for (const name of ["Discuss", "Confirm intended"]) {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      expect([button.disabled, button.title]).toEqual([true, "Not available in Sift yet"]);
    }
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Agree" }).disabled).toBe(false);
  });

  it("waits while a change is on its way, and says why one failed", () => {
    const handlers = { onAgree: () => undefined, onConfirm: () => undefined };
    render(<ActionsForTest handlers={handlers} busy error="GitHub could not be reached." />);
    for (const name of ["Agree", "Confirm intended"]) {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      expect([button.disabled, button.title]).toEqual([true, ""]);
    }
    expect(screen.getByRole("alert").textContent).toBe(
      "Your answer was not saved. GitHub could not be reached.",
    );
  });

  it("leads to the triaged diff when the current one is another", async () => {
    await open(stalePr());
    const card = within(await screen.findByRole("article", { name: /^Decision 1 of 6/ }));
    expect(card.getByRole("link", { name: "totals.ts · line 55" }).getAttribute("href")).toBe(
      "/acme/shop/pull/88?tab=files&diff=triaged#R55:src/orders/totals.ts",
    );
  });
});

describe("the states without a triage", () => {
  it.each([
    ["never", stateOf(), null],
    ["running", stateOf({ activeRun: runOf() }), /Sift is analyzing/],
    ["failed", stateOf({ lastRun: runOf({ status: "failed", error: "Why" }) }), /failed: Why/],
  ])("%s", async (_name, triageState, notice) => {
    await open(untriagedPr({ triageState }));
    expect(screen.queryByText(/answered/)).toBeNull();
    expect(screen.queryByRole("button", { name: /risk/ })).toBeNull();
    const status = screen.queryByRole("status");
    if (notice) expect(status?.textContent).toMatch(notice);
    else expect(status).toBeNull();
  });
});

describe("the conversation", () => {
  it("opens unresolved threads, closes resolved ones, and takes no reply yet", async () => {
    const comment = (body: string, hour: string) =>
      commentOf("lena-b", `2026-11-24T${hour}:00:00Z`, { body });
    await open(
      prOf({
        threads: [
          threadOf([comment("open one", "10")]),
          threadOf([comment("closed one", "11")], { isResolved: true }),
          threadOf([comment("old one", "12")], { isOutdated: true, line: null }),
        ],
      }),
    );
    screen.getByText("open one");
    screen.getByText("old one");
    expect(screen.queryByText("closed one")).toBeNull();
    const threads = screen.getAllByRole("article", { name: /^Review thread on/ });
    expect(threads).toHaveLength(3);
    // An outdated thread has no line to go to.
    expect(within(threads[2] as HTMLElement).queryByRole("link", { name: /totals/ })).toBeNull();
    for (const reply of screen.getAllByRole<HTMLButtonElement>("button", { name: "Reply…" })) {
      expect(reply.disabled).toBe(true);
    }
    await userEvent.click(screen.getByRole("button", { name: /^Show the thread/ }));
    screen.getByText("closed one");
  });
});

it("opens the cells of the merge summary one at a time", async () => {
  await open(prOf());
  await userEvent.click(screen.getByRole("button", { name: /^Checks/ }));
  screen.getByText("No checks on this commit.");
  await userEvent.click(screen.getByRole("button", { name: /^Approvals/ }));
  await waitFor(() => expect(screen.queryByText("No checks on this commit.")).toBeNull());
  screen.getByText(/^No reviews, and/);
});

describe("what the person changes", () => {
  const PULL = "/api/repos/acme/shop/pulls/88";
  const failing = () => Response.json({ error: "GitHub could not be reached." }, { status: 502 });

  it("agrees with a decision, sees it counted, and withdraws it", async () => {
    const sent: [string, unknown][] = [];
    const pr = prOf();
    await open(pr, "dnovak", "", (path, body) => {
      sent.push([path, body]);
      const answered = (body as { answer: string | null }).answer !== null;
      return Response.json({ responses: answered ? [answer({ decisionId: "d2" })] : [] });
    });
    const card = within(await screen.findByRole("article", { name: /^Decision 2 of 6/ }));
    await userEvent.click(card.getByRole("button", { name: "Agree" }));
    await card.findByText("You agreed");
    screen.getByRole("button", { name: /^Decisions 1 of 6 answered/ });
    expect(sent).toEqual([
      [`${PULL}/triage/7/decisions/d2`, { role: "reviewer", answer: "agree" }],
    ]);

    await userEvent.click(card.getByRole("button", { name: "Agree" }));
    await waitFor(() => expect(card.queryByText("You agreed")).toBeNull());
    screen.getByRole("button", { name: /^Decisions 0 of 6 answered/ });
    expect(sent[1]).toEqual([`${PULL}/triage/7/decisions/d2`, { role: "reviewer", answer: null }]);
  });

  it("gets its answer back when it was not saved, and is told why", async () => {
    await open(prOf(), "dnovak", "", failing);
    const card = within(await screen.findByRole("article", { name: /^Decision 2 of 6/ }));
    const agree = card.getByRole("button", { name: "Agree" });
    await userEvent.click(agree);
    expect((await card.findByRole("alert")).textContent).toBe(
      "Your answer was not saved. GitHub could not be reached.",
    );
    expect(agree.getAttribute("aria-pressed")).toBe("false");
    screen.getByRole("button", { name: /^Decisions 0 of 6 answered/ });
  });

  it("confirms as the author, and undoes it", async () => {
    const sent: unknown[] = [];
    await open(prOf(), "mira-k", "", (_path, body) => {
      sent.push(body);
      const confirmed = (body as { answer: string | null }).answer !== null;
      const responses = confirmed
        ? [answer({ decisionId: "d2", role: "author", answer: "confirmed-intended" })]
        : [];
      return Response.json({ responses });
    });
    const card = within(await screen.findByRole("article", { name: /^Decision 2 of 6/ }));
    await userEvent.click(card.getByRole("button", { name: "Confirm intended" }));
    await card.findByText("Confirmed intended");
    await userEvent.click(card.getByRole("button", { name: "Undo" }));
    await card.findByRole("button", { name: "Confirm intended" });
    expect(sent).toEqual([
      { role: "author", answer: "confirmed-intended" },
      { role: "author", answer: null },
    ]);
  });

  it("ticks a file as viewed, which closes it, and shows what GitHub then says", async () => {
    const pr = prOf({ viewedFiles: [] });
    const sent: [string, unknown][] = [];
    await open(pr, "dnovak", "?tab=files", (path, body) => {
      sent.push([path, body]);
      return Response.json({ ...pr, viewedFiles: ["src/orders/totals.ts"] });
    });
    const box = await screen.findByRole("checkbox", { name: "Viewed src/orders/totals.ts" });
    screen.getByRole("button", { name: "Collapse src/orders/totals.ts" });
    await userEvent.click(box);
    await screen.findByText("1 of 11 files viewed");
    expect((box as HTMLInputElement).checked).toBe(true);
    screen.getByRole("button", { name: "Expand src/orders/totals.ts" });
    expect(sent).toEqual([
      [`${PULL}/files/viewed`, { path: "src/orders/totals.ts", viewed: true }],
    ]);
  });

  it("unticks a file that GitHub would not tick, and says why", async () => {
    await open(prOf({ viewedFiles: [] }), "dnovak", "?tab=files", failing);
    const box = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "Viewed src/orders/totals.ts",
    });
    await userEvent.click(box);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The viewed mark was not changed. GitHub could not be reached.",
    );
    expect(box.checked).toBe(false);
    screen.getByText("0 of 11 files viewed");
    screen.getByRole("button", { name: "Collapse src/orders/totals.ts" });
  });

  it("marks a step as viewed, which closes it and opens the next one not yet viewed", async () => {
    const pr = prOf({ triage: triageOf(undefined, { viewedSteps: ["s2"] }) });
    const sent: [string, unknown][] = [];
    await open(pr, "dnovak", "?tab=files&view=walkthrough", (path, body) => {
      sent.push([path, body]);
      return Response.json({ viewedSteps: ["s1", "s2"] });
    });
    await userEvent.click(await screen.findByRole("checkbox", { name: "Viewed step 1" }));
    await screen.findByText("2 of 7 steps viewed");
    screen.getByRole("button", { name: "Expand step 1" });
    screen.getByRole("button", { name: "Collapse step 3" });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-step")).toBe("s3"));
    expect(sent).toEqual([[`${PULL}/triage/7/steps/s1`, { viewed: true }]]);
  });

  it("opens a step again when it is unticked", async () => {
    const pr = prOf({ triage: triageOf(undefined, { viewedSteps: ["s2"] }) });
    await open(pr, "dnovak", "?tab=files&view=walkthrough", () =>
      Response.json({ viewedSteps: [] }),
    );
    screen.getByRole("button", { name: "Expand step 2" });
    await userEvent.click(await screen.findByRole("checkbox", { name: "Viewed step 2" }));
    await screen.findByText("0 of 7 steps viewed");
    screen.getByRole("button", { name: "Collapse step 2" });
  });
});
