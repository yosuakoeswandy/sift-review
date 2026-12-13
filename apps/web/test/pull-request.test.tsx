// @vitest-environment jsdom
import type { DraftComment, PrDetail, SessionResponse } from "@sift/api-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionsForTest } from "./decision-actions";
import { routeTree } from "../src/router";
import {
  answer,
  commentOf,
  HEAD,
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
  // Open comment forms are kept for the tab's session.
  sessionStorage.clear();
});

/** Answers a request that changes something. */
type Write = (path: string, body: unknown) => Response | Promise<Response>;

/** The whole app at a pull request, with a server that answers this. */
async function open(pr: PrDetail, viewer = "dnovak", query = "", write?: Write) {
  const session: SessionResponse = {
    viewer: { login: viewer, avatarUrl: null },
    tokenSource: "gh",
    mode: "local",
    installations: null,
    installUrl: null,
    sample: false,
    problem: null,
  };
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") {
      if (!write) throw new Error(`Unexpected ${init.method} ${path}`);
      const body = init.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
      return Promise.resolve(write(path, body));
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

/** On a diff that is not the head's, every control that comments is disabled and says why. */
function expectNoComments() {
  const buttons = [
    ...screen.queryAllByRole<HTMLButtonElement>("button", { name: /^Add a comment on/ }),
    ...screen.queryAllByRole<HTMLButtonElement>("button", { name: /^Comment on / }),
  ];
  expect(buttons.length).toBeGreaterThan(0);
  for (const button of buttons) {
    expect([button.disabled, button.title]).toEqual([
      true,
      expect.stringMatching(/^Comments go on the current diff/),
    ]);
  }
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

  it("has the controls that comment and discuss, and ticks the steps that were viewed", async () => {
    const triage = triageOf(undefined, { viewedSteps: ["s2"] });
    const threads = [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])];
    await walk(prOf({ triage, threads }));
    for (const name of [/^Review changes/, "Reply…", "Resolve", "Discuss", /^Add a comment on/]) {
      for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name })) {
        expect(button.disabled).toBe(false);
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
    expectNoComments();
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

  it("has the controls that comment and discuss", async () => {
    await files(prOf({ threads: [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])] }));
    for (const name of [
      /^Review changes/,
      "Reply…",
      "Resolve",
      "Discuss",
      /^Add a comment on/,
      /^Comment on /,
    ]) {
      const found = screen.getAllByRole<HTMLButtonElement>("button", { name });
      for (const button of found) expect(button.disabled).toBe(false);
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
    expect(all("[data-thread]")).toBe(0);
    expectNoComments();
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

  it("hides and shows the files of an attention level, in the list and the tree", async () => {
    await files(prOf());
    const bar = within(screen.getByRole("group", { name: "Files by attention" }));
    const tree = () => within(screen.getByRole("navigation", { name: "Changed files" }));
    const skim = () => bar.getByRole<HTMLButtonElement>("button", { name: /^Skim\/skip: / });
    const before = all('[data-attention="skim-or-skip"]');
    expect(before).toBeGreaterThan(0);
    expect([skim().getAttribute("aria-pressed"), skim().title]).toEqual([
      "true",
      "Hide the Skim/skip files",
    ]);
    await userEvent.click(skim());
    expect([skim().getAttribute("aria-pressed"), skim().title]).toEqual([
      "false",
      "Show the Skim/skip files",
    ]);
    expect(skim().getAttribute("aria-label")).toMatch(/, hidden$/);
    expect(all('[data-attention="skim-or-skip"]')).toBe(0);
    expect(all("[data-file]")).toBe(8);
    expect(tree().queryByRole("link", { name: /^pricing\.md/ })).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Collapse skim/skip" }).disabled,
    ).toBe(true);

    for (const name of [/^Must read: /, /^Worth a look: /]) {
      await userEvent.click(bar.getByRole("button", { name }));
    }
    expect(all("[data-file]")).toBe(0);
    screen.getByText(/^Every file is hidden\./);

    await userEvent.click(skim());
    expect(all("[data-file]")).toBe(3);
    expect(all('[data-attention="skim-or-skip"]')).toBe(before);
  });

  it("keeps a file's reason out of sight, for the pointer on its path", async () => {
    await files(prOf());
    const reason = sampleTriage().files.find((one) => one.path === "src/orders/totals.ts")?.reason;
    if (!reason) throw new Error("not in the sample");
    const said = [...document.querySelectorAll('[data-file="src/orders/totals.ts"] p')].filter(
      (one) => one.textContent === reason,
    );
    expect(said.map((one) => one.className)).toEqual(["sr-only"]);
  });

  it("shows a file's reason when the keyboard reaches its path", async () => {
    await files(prOf());
    const path = document.querySelector<HTMLElement>('[data-file="src/orders/totals.ts"] h2');
    if (!path) throw new Error("no path");
    expect(document.querySelector("[data-reason]")).toBeNull();
    act(() => path.focus());
    expect(document.activeElement).toBe(path);
    await waitFor(() => expect(document.querySelector("[data-reason]")).not.toBeNull());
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
    // The buttons that open a file, not those that show more of its lines.
    const expand = screen.getAllByRole("button", { name: /^Expand (?!group)/, expanded: false });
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
    for (const tag of ["Product", "High impact"]) card.getByText(tag);
    // Where the decision came from is not on the card, and the author has no line.
    for (const gone of [/Stated/, /Found in code/]) expect(screen.queryByText(gone)).toBeNull();
    expect(screen.queryByRole("group", { name: "Author response" })).toBeNull();
    card.getByRole("group", { name: "Reviewer response" });
    card.getByText("You agreed");
    const agree = card.getByRole<HTMLButtonElement>("button", { name: "Agree" });
    expect([agree.getAttribute("aria-pressed"), agree.disabled]).toEqual(["true", false]);
    expect(agree.title).toBe("Press again to withdraw your answer");
    const discuss = card.getByRole<HTMLButtonElement>("button", { name: "Discuss" });
    expect([discuss.disabled, discuss.title]).toEqual([
      false,
      "Open a thread on the decision's lines",
    ]);
    expect(card.getByRole("link", { name: "totals.ts · line 55" }).getAttribute("href")).toBe(
      "/acme/shop/pull/88?tab=files#R55:src/orders/totals.ts",
    );

    // A line's text is split into coloured pieces once highlighted.
    const anchorLine = codeLine(/const freeShippingGapCents/);
    expect(card.queryByText(anchorLine)).toBeNull();
    await userEvent.click(card.getByRole("button", { name: "Show line 55 of totals.ts" }));
    card.getByText(anchorLine);
    await userEvent.click(card.getByRole("button", { name: "Hide line 55 of totals.ts" }));
    expect(card.queryByText(anchorLine)).toBeNull();
  });

  it("gives the author nothing to answer", async () => {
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
    for (const name of ["Agree", "Discuss", "Confirm intended", "Undo"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("group", { name: /response$/ })).toBeNull();
  });

  it("calls its handlers when it has them", async () => {
    const called: string[] = [];
    render(
      <ActionsForTest
        handlers={{
          onAgree: () => called.push("agree"),
          onDiscuss: () => called.push("discuss"),
        }}
      />,
    );
    for (const name of ["Agree", "Discuss"]) {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      expect(button.disabled).toBe(false);
      await userEvent.click(button);
    }
    expect(called).toEqual(["agree", "discuss"]);
  });

  it("disables a control without a handler, and says why", () => {
    render(<ActionsForTest handlers={{ onAgree: () => undefined }} />);
    const discuss = screen.getByRole<HTMLButtonElement>("button", { name: "Discuss" });
    expect([discuss.disabled, discuss.title]).toEqual([true, "Not available in Sift yet"]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Agree" }).disabled).toBe(false);
  });

  it("waits while a change is on its way, and says why one failed", () => {
    const handlers = { onAgree: () => undefined, onDiscuss: () => undefined };
    render(<ActionsForTest handlers={handlers} busy error="GitHub could not be reached." />);
    for (const name of ["Agree", "Discuss"]) {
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
  it("opens unresolved threads, closes resolved ones, and takes replies", async () => {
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
      expect(reply.disabled).toBe(false);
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

  it("never shows the old mark again between the answer and the page drawn with it", async () => {
    const pr = prOf({ viewedFiles: [] });
    await open(pr, "dnovak", "?tab=files", () =>
      Response.json({ ...pr, viewedFiles: ["src/orders/totals.ts"] }),
    );
    const box = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "Viewed src/orders/totals.ts",
    });
    // Every value the page gives the box from the click on.
    const given: boolean[] = [];
    const checked = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked");
    Object.defineProperty(box, "checked", {
      configurable: true,
      get: () => checked?.get?.call(box) as boolean,
      set: (value: boolean) => {
        given.push(value);
        checked?.set?.call(box, value);
      },
    });
    await userEvent.click(box);
    await screen.findByText("1 of 11 files viewed");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(box.checked).toBe(true);
    expect(given).not.toContain(false);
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

describe("comments", () => {
  const files = (pr: PrDetail, write?: Write, viewer = "dnovak") =>
    open(pr, viewer, "?tab=files&view=files", write);
  const totals = () =>
    within(
      document.querySelector<HTMLElement>('[data-file="src/orders/totals.ts"]') as HTMLElement,
    );
  const draftOf = (over: Partial<DraftComment> = {}): DraftComment => ({
    id: 1,
    path: "src/orders/totals.ts",
    side: "RIGHT",
    line: 39,
    startLine: null,
    body: "Is >= right?",
    headSha: HEAD,
    inReplyToThreadId: null,
    outdated: false,
    createdAt: "2026-11-25T10:00:00Z",
    updatedAt: "2026-11-25T10:00:00Z",
    ...over,
  });
  const sent: [string, unknown][] = [];
  beforeEach(() => void (sent.length = 0));
  /** A server that takes each write and answers with this. */
  const answers =
    (answer: (path: string, body: unknown) => unknown): Write =>
    (path, body) => {
      sent.push([path, body]);
      return Response.json(answer(path, body));
    };

  it("adds a comment on a range of lines to the review, chosen with a shift-click", async () => {
    const draft = draftOf({ startLine: 37, line: 39, body: "Why here?" });
    await files(
      prOf(),
      answers(() => ({ drafts: [draft] })),
    );
    // One session, so that the shift key is held during the second click.
    const user = userEvent.setup();
    await user.click(totals().getByRole("button", { name: "Add a comment on line 37" }));
    await user.keyboard("{Shift>}");
    await user.click(totals().getByRole("button", { name: "Add a comment on line 39" }));
    await user.keyboard("{/Shift}");
    const form = totals().getByRole("group", { name: "src/orders/totals.ts, lines 37–39" });
    expect(document.querySelectorAll("[data-selected]")).toHaveLength(3);
    await userEvent.type(within(form).getByRole("textbox"), "Why here?");
    await userEvent.click(within(form).getByRole("button", { name: "Add to review" }));
    expect(sent).toEqual([
      [
        "/api/repos/acme/shop/pulls/88/drafts",
        {
          path: "src/orders/totals.ts",
          side: "RIGHT",
          line: 39,
          startLine: 37,
          body: "Why here?",
          headSha: HEAD,
        },
      ],
    ]);
    const pending = await totals().findByRole("article", { name: /^Your pending comment/ });
    within(pending).getByText("Pending");
    within(pending).getByText("Why here?");
    expect(totals().queryByRole("group", { name: /lines 37–39/ })).toBeNull();
    expect(document.querySelectorAll("[data-selected]")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /^Review changes/ }).textContent).toBe(
      "Review changes, 1 pending",
    );
  });

  it("sends a single comment on a removed line at once", async () => {
    await files(
      untriagedPr(),
      answers(() => prOf()),
    );
    const invoice = within(
      document.querySelector<HTMLElement>(
        '[data-file="src/invoices/renderInvoice.ts"]',
      ) as HTMLElement,
    );
    await userEvent.click(invoice.getByRole("button", { name: "Add a comment on old line 19" }));
    const form = invoice.getByRole("group", { name: /renderInvoice.ts, old line 19/ });
    await userEvent.type(within(form).getByRole("textbox"), "Used elsewhere?");
    await userEvent.click(within(form).getByRole("button", { name: "Add single comment" }));
    expect(sent[0]).toEqual([
      "/api/repos/acme/shop/pulls/88/threads",
      expect.objectContaining({ side: "LEFT", line: 19, startLine: null, body: "Used elsewhere?" }),
    ]);
  });

  it("keeps the text when sending fails, and through a reload", async () => {
    await files(prOf(), () =>
      Response.json(
        { error: "GitHub could not be reached.", code: "github-unavailable" },
        { status: 502 },
      ),
    );
    await userEvent.click(totals().getByRole("button", { name: "Add a comment on line 39" }));
    const box = () => totals().getByRole<HTMLTextAreaElement>("textbox", { name: /line 39/ });
    await userEvent.type(box(), "Keep me");
    await userEvent.click(totals().getByRole("button", { name: "Add to review" }));
    await totals().findByText(/Not sent\. GitHub could not be reached\. Your text is kept\./);
    expect(box().value).toBe("Keep me");

    cleanup();
    await files(prOf());
    expect(box().value).toBe("Keep me");
  });

  it("comments on a file as a whole", async () => {
    await files(
      prOf(),
      answers(() => prOf()),
    );
    await userEvent.click(screen.getByRole("button", { name: "Comment on src/orders/totals.ts" }));
    const form = screen.getByRole("group", { name: "src/orders/totals.ts as a whole" });
    await userEvent.type(within(form).getByRole("textbox"), "Split this file?");
    await userEvent.click(within(form).getByRole("button", { name: "Comment" }));
    expect(sent[0]?.[1]).toEqual(
      expect.objectContaining({
        path: "src/orders/totals.ts",
        line: null,
        body: "Split this file?",
      }),
    );
  });

  it("edits and deletes a pending comment in place", async () => {
    const draft = draftOf();
    await files(
      prOf({ drafts: [draft] }),
      answers((_path, body) => ({ drafts: body ? [{ ...draft, body: "Edited" }] : [] })),
    );
    const pending = () => totals().getByRole("article", { name: /^Your pending comment/ });
    await userEvent.click(within(pending()).getByRole("button", { name: "Edit" }));
    const box = within(pending()).getByRole<HTMLTextAreaElement>("textbox");
    expect(box.value).toBe("Is >= right?");
    await userEvent.clear(box);
    await userEvent.type(box, "Edited");
    await userEvent.click(within(pending()).getByRole("button", { name: "Save" }));
    await within(pending()).findByText("Edited");
    await userEvent.click(within(pending()).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(totals().queryByRole("article", { name: /^Your pending comment/ })).toBeNull(),
    );
    expect(sent.map(([path]) => path)).toEqual([
      "/api/repos/acme/shop/pulls/88/drafts/1",
      "/api/repos/acme/shop/pulls/88/drafts/1",
    ]);
  });

  it("replies in a thread and resolves it", async () => {
    const thread = threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z", { body: "Why?" })]);
    const replied = {
      ...thread,
      comments: [
        ...thread.comments,
        commentOf("dnovak", "2026-11-25T10:00:00Z", { body: "Because." }),
      ],
    };
    await open(
      prOf({ threads: [thread] }),
      "dnovak",
      "",
      answers((path) =>
        prOf({
          threads: [path.endsWith("/resolved") ? { ...replied, isResolved: true } : replied],
        }),
      ),
    );
    const card = within(screen.getByRole("article", { name: /^Review thread on/ }));
    await userEvent.click(card.getByRole("button", { name: "Reply…" }));
    await userEvent.type(card.getByRole("textbox"), "Because.");
    await userEvent.click(card.getByRole("button", { name: "Reply" }));
    await card.findByText("Because.");
    expect(card.queryByRole("textbox")).toBeNull();
    await userEvent.click(card.getByRole("button", { name: "Resolve" }));
    await card.findByRole("button", { name: "Unresolve" });
    expect(sent).toEqual([
      [
        "/api/repos/acme/shop/pulls/88/threads/T_C_2026-11-24T10%3A00%3A00Z/replies",
        { body: "Because." },
      ],
      [
        "/api/repos/acme/shop/pulls/88/threads/T_C_2026-11-24T10%3A00%3A00Z/resolved",
        { resolved: true },
      ],
    ]);
  });

  it("comments on the pull request from Overview", async () => {
    await open(
      prOf(),
      "dnovak",
      "",
      answers(() => prOf()),
    );
    const box = screen.getByRole("textbox", { name: "Comment on the pull request" });
    // Always there, so it does not take the keyboard.
    expect(document.activeElement).not.toBe(box);
    await userEvent.type(box, "Thanks!");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(sent).toEqual([["/api/repos/acme/shop/pulls/88/comments", { body: "Thanks!" }]]);
  });

  it("submits the review with a verdict", async () => {
    await files(
      prOf({ drafts: [draftOf()] }),
      answers(() => prOf()),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Review changes/ }));
    const panel = within(screen.getByRole("dialog", { name: "Finish your review" }));
    panel.getByText("1 comment on lines will be sent with it.");
    await userEvent.type(panel.getByRole("textbox", { name: "Review summary" }), "Looks right.");
    await userEvent.click(panel.getByRole("radio", { name: /^Approve/ }));
    await userEvent.click(panel.getByRole("button", { name: "Submit review" }));
    expect(sent).toEqual([
      [
        "/api/repos/acme/shop/pulls/88/reviews",
        { event: "approve", body: "Looks right.", headSha: HEAD },
      ],
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cannot approve one's own pull request, and says why", async () => {
    await files(prOf(), undefined, "mira-k");
    await userEvent.click(screen.getByRole("button", { name: /^Review changes/ }));
    const panel = within(screen.getByRole("dialog", { name: "Finish your review" }));
    for (const name of [/^Approve/, /^Request changes/]) {
      const radio = panel.getByRole<HTMLInputElement>("radio", { name });
      expect(radio.disabled).toBe(true);
      expect(radio.closest("label")?.textContent).toMatch(/does not let you approve/);
    }
    expect(panel.getByRole<HTMLButtonElement>("button", { name: "Submit review" }).disabled).toBe(
      true,
    );
  });

  it("asks for something to say before requesting changes", async () => {
    await files(prOf());
    await userEvent.click(screen.getByRole("button", { name: /^Review changes/ }));
    const panel = within(screen.getByRole("dialog", { name: "Finish your review" }));
    await userEvent.click(panel.getByRole("radio", { name: /^Request changes/ }));
    const submit = () => panel.getByRole<HTMLButtonElement>("button", { name: "Submit review" });
    expect(submit().disabled).toBe(true);
    await userEvent.type(panel.getByRole("textbox", { name: "Review summary" }), "Not yet.");
    expect(submit().disabled).toBe(false);
  });

  it("does not move a comment onto a line whose form has text in it", async () => {
    const outdated = draftOf({ id: 7, line: 44, body: "Old place", outdated: true });
    await files(prOf({ drafts: [outdated] }));
    await userEvent.click(totals().getByRole("button", { name: "Add a comment on line 41" }));
    const form = () =>
      within(totals().getByRole("group", { name: "src/orders/totals.ts, line 41" }));
    await userEvent.type(form().getByRole("textbox"), "Typed here");
    await userEvent.click(screen.getByRole("button", { name: /^Review changes/ }));
    const panel = within(screen.getByRole("dialog", { name: "Finish your review" }));
    await userEvent.click(panel.getByRole("link", { name: "Move" }));
    await userEvent.click(totals().getByRole("button", { name: "Add a comment on line 41" }));
    expect(form().getByRole<HTMLTextAreaElement>("textbox").value).toBe("Typed here");
    expect(form().queryByRole("button", { name: "Move here" })).toBeNull();
    form().getByText(/Send or cancel this comment first/);
  });

  it("opens no form when a pointer pressed on + is taken back by the browser", async () => {
    await files(prOf());
    const plus = totals().getByRole("button", { name: "Add a comment on line 41" });
    const user = userEvent.setup();
    // Pressed, not let go.
    await user.pointer({ keys: "[MouseLeft>]", target: plus });
    window.dispatchEvent(new Event("pointercancel"));
    // A later press and release anywhere else on the page.
    await user.pointer({ keys: "[MouseLeft]", target: document.body });
    expect(totals().queryByRole("group", { name: /line 41/ })).toBeNull();
  });

  it("lists comments whose lines changed, and moves one to a new line", async () => {
    const outdated = draftOf({ id: 7, line: 44, body: "Old place", outdated: true });
    await files(
      prOf({ drafts: [outdated, draftOf({ id: 8, outdated: false })] }),
      answers(() => ({ drafts: [{ ...outdated, line: 41, outdated: false }] })),
    );
    // Not on a line: its lines changed.
    expect(document.querySelectorAll("[data-draft]")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /^Review changes/ }));
    const panel = within(screen.getByRole("dialog", { name: "Finish your review" }));
    panel.getByText(/New commits changed the lines of 1 comment/);
    expect(panel.getByRole<HTMLButtonElement>("button", { name: "Submit review" }).disabled).toBe(
      true,
    );
    await userEvent.click(panel.getByRole("link", { name: "Move" }));
    screen.getByText(/Press \+ beside the line your comment on/);
    await userEvent.click(totals().getByRole("button", { name: "Add a comment on line 41" }));
    const form = totals().getByRole("group", { name: "src/orders/totals.ts, line 41" });
    expect(within(form).getByRole<HTMLTextAreaElement>("textbox").value).toBe("Old place");
    expect(within(form).queryByRole("button", { name: "Add single comment" })).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: "Move here" }));
    expect(sent).toEqual([
      [
        "/api/repos/acme/shop/pulls/88/drafts/7",
        {
          body: "Old place",
          place: {
            path: "src/orders/totals.ts",
            side: "RIGHT",
            line: 41,
            startLine: null,
            headSha: HEAD,
          },
        },
      ],
    ]);
  });

  it("says when a review is pending on GitHub, and still takes comments for the review", async () => {
    const url = "https://github.com/acme/shop/pull/88#pullrequestreview-1";
    await files(
      prOf({
        pendingReview: { url },
        threads: [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])],
      }),
    );
    const notice = screen.getByText(/You have a review on GitHub that is not submitted yet/);
    expect(within(notice).getByRole("link").getAttribute("href")).toBe(url);
    const reply = screen.getAllByRole<HTMLButtonElement>("button", { name: "Reply…" })[0];
    expect(reply?.disabled).toBe(true);
    await userEvent.click(totals().getByRole("button", { name: "Add a comment on line 41" }));
    const form = within(totals().getByRole("group", { name: "src/orders/totals.ts, line 41" }));
    await userEvent.type(form.getByRole("textbox"), "Later");
    expect(
      form.getByRole<HTMLButtonElement>("button", { name: "Add single comment" }).disabled,
    ).toBe(true);
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Add to review" }).disabled).toBe(
      false,
    );
  });
});

describe("Discuss", () => {
  it("opens a thread on the decision with its title quoted, and links the answer to it", async () => {
    const thread = threadOf([commentOf("dnovak", "2026-11-25T10:00:00Z")], {
      id: "T_new",
      line: 55,
    });
    const sent: [string, unknown][] = [];
    await open(prOf(), "dnovak", "", (path, body) => {
      sent.push([path, body]);
      return Response.json(
        prOf({
          threads: [thread],
          triage: triageOf(undefined, {
            responses: [answer({ answer: "discuss", githubThreadId: "T_new" })],
          }),
        }),
      );
    });
    const card = within(screen.getByRole("article", { name: /^Decision 1 of 6/ }));
    await userEvent.click(card.getByRole("button", { name: "Discuss" }));
    const box = card.getByRole<HTMLTextAreaElement>("textbox");
    const title = sampleTriage().decisions[0]?.title ?? "";
    expect(box.value).toBe(`> ${title}\n\n`);
    await userEvent.type(box, "Why the subtotal?");
    await userEvent.click(card.getByRole("button", { name: "Start the thread" }));
    expect(sent).toEqual([
      [
        "/api/repos/acme/shop/pulls/88/triage/7/decisions/d1/discuss",
        { body: `> ${title}\n\nWhy the subtotal?` },
      ],
    ]);
    const link = await card.findByRole("link", { name: "Thread, 1 comment" });
    expect(link.getAttribute("href")).toBe("/acme/shop/pull/88?tab=files#R55:src/orders/totals.ts");
    card.getByText("You want to discuss this");
  });

  it("is not offered on a decision of an older commit, and says why", async () => {
    await open(stalePr());
    const card = within(screen.getByRole("article", { name: /^Decision 1 of 6/ }));
    const discuss = card.getByRole<HTMLButtonElement>("button", { name: "Discuss" });
    expect([discuss.disabled, discuss.title]).toEqual([
      true,
      expect.stringMatching(/older commit/),
    ]);
  });
});

/** Matches the code of a diff line by its whole text, however it is split into coloured pieces. */
function codeLine(text: RegExp) {
  return (_: string, element: Element | null) =>
    element?.matches("[data-kind] > span:last-child") === true &&
    text.test(element.textContent ?? "");
}
