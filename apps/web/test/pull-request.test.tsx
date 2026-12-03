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

/** The whole app at a pull request, with a server that answers this. */
async function open(pr: PrDetail, viewer = "dnovak", query = "") {
  const session: SessionResponse = {
    viewer: { login: viewer, avatarUrl: null },
    tokenSource: "gh",
    sample: false,
    problem: null,
  };
  vi.stubGlobal("fetch", (path: string) =>
    Promise.resolve(Response.json(path === "/api/session" ? session : pr)),
  );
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

  it("has every control that writes, disabled, and ticks the steps that were viewed", async () => {
    const triage = triageOf(undefined, { viewedSteps: ["s2"] });
    const threads = [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])];
    await walk(prOf({ triage, threads }));
    for (const name of ["Review changes", "Reply…", "Agree", "Discuss", /^Add a comment on/]) {
      for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name })) {
        expect([button.disabled, button.title]).toEqual([true, "Not available in Sift yet"]);
      }
    }
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox", { name: /^Viewed step/ });
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((number) => [number === 2, true]),
    );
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
    expect(box("Viewed locales/fr.json").disabled).toBe(true);
  });

  it("has every control that writes, disabled", async () => {
    await files(prOf({ threads: [threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")])] }));
    for (const name of ["Review changes", "Reply…", "Agree", "Discuss", /^Add a comment on/]) {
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
  it("has its tags, its anchors and the reviewer's controls, which do nothing yet", async () => {
    await open(prOf({ triage: triageOf(undefined, { responses: [answer()] }) }));
    const card = within(await screen.findByRole("article", { name: /^Decision 1 of 6/ }));
    for (const tag of ["Product", "High impact", "Stated by author"]) card.getByText(tag);
    card.getByText("Stated in the description");
    card.getByText("You agreed");
    const agree = card.getByRole<HTMLButtonElement>("button", { name: "Agree" });
    expect([agree.getAttribute("aria-pressed"), agree.disabled]).toEqual(["true", true]);
    expect(agree.title).toBe("Not available in Sift yet");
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
    ).toBe(true);
  });

  it("calls its handlers when it has them", async () => {
    const called: string[] = [];
    render(<ActionsForTest onCall={(name) => called.push(name)} />);
    for (const name of ["Agree", "Discuss", "Confirm intended"]) {
      await userEvent.click(screen.getByRole("button", { name }));
    }
    expect(called).toEqual(["agree", "discuss", "confirm"]);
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
