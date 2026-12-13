// @vitest-environment jsdom
// The lines of a file that its diff leaves out, shown between the hunks on request.
import type { DiffFile, PrDetail } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXPAND_STEP,
  expandGap,
  gapLines,
  gapParts,
  gapsOf,
  hunkHeaderText,
  isExpandable,
  matchesDiff,
} from "../src/lib/expand";
import { routeTree } from "../src/router";
import { HEAD, prOf, sampleFiles } from "./pr-fixture";

const fileAt = (path: string): DiffFile => {
  const file = sampleFiles().find((one) => one.path === path);
  if (!file) throw new Error(`The sample has no ${path}`);
  return file;
};

/** A whole file that a diff could be of: its new lines where it says, and made-up ones around them. */
function textOf(file: DiffFile, length: number): string[] {
  const text = Array.from({ length }, (_, index) => `filler ${index + 1}`);
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) if (line.newLine !== null) text[line.newLine - 1] = line.text;
  }
  return text;
}

describe("the gaps of a file", () => {
  // Hunks at new lines 1–4, 6–13, 15–23, 33–50, 52–59 and 61–67.
  const file = fileAt("src/orders/totals.ts");

  it("are before each hunk and after the last, numbered in both files", () => {
    const gaps = gapsOf(file);
    expect(gaps.map(({ newFirst, offset, size }) => [newFirst, offset, size])).toEqual([
      [1, 0, 0],
      [5, 1, 1],
      [14, 3, 1],
      [24, 6, 9],
      [51, 18, 1],
      [60, 19, 1],
      [68, 20, null],
    ]);
    expect(gaps.map((gap) => gap.hunkAbove)).toEqual([false, true, true, true, true, true, true]);
    expect(gaps.at(-1)?.hunk).toBeNull();
  });

  it("have nothing after a last hunk that the diff says ends the file", () => {
    const [ends] = parseDiff(
      "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,2 +3,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n",
    ).files;
    if (!ends) throw new Error("no file");
    expect(gapsOf(ends).map((gap) => gap.size)).toEqual([2, 0]);
  });

  it("become unchanged lines of the diff, to the end of the file", () => {
    const lines = gapLines(gapsOf(file), textOf(file, 70));
    expect(lines.map((gap) => gap.length)).toEqual([0, 1, 1, 9, 1, 1, 3]);
    expect(lines[3]?.[0]).toEqual({ kind: "context", oldLine: 18, newLine: 24, text: "filler 24" });
    expect(lines[6]?.at(-1)).toMatchObject({ oldLine: 50, newLine: 70 });
  });

  it("are not offered of a file that is whole in its diff, or has no lines", () => {
    expect(isExpandable(file)).toBe(true);
    expect(isExpandable(fileAt("src/checkout/FreeShippingBanner.tsx"))).toBe(false);
    expect(isExpandable({ ...file, status: "deleted" })).toBe(false);
    expect(isExpandable({ ...file, hunks: [] })).toBe(false);
    expect(isExpandable({ ...file, binary: true })).toBe(false);
  });

  it("are shown only of the file the diff is of", () => {
    const text = textOf(file, 70);
    expect(matchesDiff(file, text)).toBe(true);
    expect(matchesDiff(file, text.slice(1))).toBe(false);
    expect(matchesDiff(file, text.slice(0, 40))).toBe(false);
  });

  it("open from either end, a step at a time, and never past each other", () => {
    const down = expandGap(undefined, "down");
    expect(down).toEqual({ top: EXPAND_STEP, bottom: 0 });
    const both = expandGap(down, "up");
    expect(gapParts(100, both)).toEqual({ top: 20, bottom: 20, hidden: 60 });
    expect(gapParts(30, both)).toEqual({ top: 20, bottom: 10, hidden: 0 });
    expect(gapParts(9, expandGap(undefined, "all"))).toEqual({ top: 9, bottom: 0, hidden: 0 });
    expect(gapParts(9, undefined)).toEqual({ top: 0, bottom: 0, hidden: 9 });
  });

  it("move a hunk's header up with the lines shown above it", () => {
    const hunk = file.hunks[3];
    if (!hunk) throw new Error("no hunk");
    expect(hunkHeaderText(hunk)).toBe(
      "@@ -27,6 +33,18 @@ function discountFor(subtotalCents: number, coupon?: Coupon): number {",
    );
    expect(hunkHeaderText(hunk, 5)).toBe("@@ -22,11 +28,23 @@");
  });
});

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
  sessionStorage.clear();
});

/** Files changed of the sample, with a server that answers for a file's lines with this. */
async function open(lines: (path: string) => Response, pr: PrDetail = prOf()) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (path: string) => {
    if (path === "/api/session") {
      return Promise.resolve(
        Response.json({
          viewer: { login: "dnovak", avatarUrl: null },
          tokenSource: "gh",
          mode: "local",
          installations: null,
          installUrl: null,
          sample: false,
          problem: null,
        }),
      );
    }
    const file = /^\/api\/repos\/acme\/shop\/commits\/([0-9a-f]+)\/file\?path=(.+)$/.exec(path);
    if (!file) return Promise.resolve(Response.json(pr));
    asked.push(`${file[1]} ${decodeURIComponent(file[2] ?? "")}`);
    return Promise.resolve(lines(decodeURIComponent(file[2] ?? "")));
  });
  const history = createMemoryHistory({
    initialEntries: ["/acme/shop/pull/88?tab=files&view=files"],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createRouter({ routeTree, history }) as never} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 1 });
  return asked;
}

const card = (path: string) => {
  const section = document.querySelector<HTMLElement>(`[data-file="${path}"]`);
  if (!section) throw new Error(`No file ${path}`);
  return section;
};
const numbers = (path: string) =>
  [...card(path).querySelectorAll("[data-kind]")].map(
    (row) => row.querySelector("span:nth-of-type(2)")?.textContent ?? "",
  );
const whole = (path: string, length: number) => () =>
  Response.json({ lines: textOf(fileAt(path), length) });

describe("expanding a file in Files changed", () => {
  // Its one hunk is lines 4 to 10.
  const PRICING = "docs/pricing.md";

  it("shows the lines above and below a hunk, read once from the commit of the diff", async () => {
    const asked = await open(whole(PRICING, 12));
    const file = within(card(PRICING));
    expect(card(PRICING).querySelector("[data-gap]")?.textContent).toContain("@@ -4,7 +4,7 @@");
    expect(asked).toEqual([]);

    await userEvent.click(file.getByRole("button", { name: "Expand up" }));
    await waitFor(() => expect(file.getByText("filler 1")).toBeTruthy());
    expect(asked).toEqual([`${HEAD} ${PRICING}`]);
    // Shown to the start of the file: nothing is left to say above the hunk.
    expect(file.queryByRole("button", { name: "Expand up" })).toBeNull();
    expect(card(PRICING).textContent).not.toContain("@@");

    await userEvent.click(file.getByRole("button", { name: "Expand down" }));
    expect(numbers(PRICING)).toEqual(
      ["1", "2", "3", "4", "5", "6", "", "7", "8", "9", "10", "11", "12"].map(String),
    );
    expect(file.queryByRole("button", { name: "Expand down" })).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("takes no comment on a line that is not in the diff", async () => {
    await open(whole(PRICING, 12));
    await userEvent.click(within(card(PRICING)).getByRole("button", { name: "Expand up" }));
    await waitFor(() => expect(card(PRICING).querySelector("[data-beyond]")).not.toBeNull());
    const beyond = [...card(PRICING).querySelectorAll<HTMLElement>("[data-beyond]")];
    expect(beyond).toHaveLength(3);
    for (const row of beyond) {
      expect(row.querySelector("button")).toBeNull();
      expect(row.dataset.commentLine).toBeUndefined();
    }
    // The lines of the diff keep theirs.
    expect(
      within(card(PRICING)).getByRole("button", { name: "Add a comment on line 4" }),
    ).toBeTruthy();
  });

  it("shows a step of a long gap at a time, from the end that was asked for", async () => {
    await open(whole(PRICING, 80));
    const file = within(card(PRICING));
    await userEvent.click(file.getByRole("button", { name: "Expand down" }));
    await waitFor(() => expect(file.getByText("filler 30")).toBeTruthy());
    expect(file.queryByText("filler 31")).toBeNull();
    await userEvent.click(file.getByRole("button", { name: "Expand down" }));
    expect(file.getByText("filler 50")).toBeTruthy();
    expect(file.queryByText("filler 51")).toBeNull();
  });

  it("shows the whole file, and only the diff again", async () => {
    const TOTALS = "src/orders/totals.ts";
    await open(whole(TOTALS, 70));
    const file = within(card(TOTALS));
    await userEvent.click(file.getByRole("button", { name: "Expand all lines" }));
    const collapse = await file.findByRole("button", { name: "Collapse expanded lines" });
    expect(card(TOTALS).querySelectorAll("[data-beyond]")).toHaveLength(16);
    // Only the first hunk keeps a header: it starts the file.
    expect(card(TOTALS).querySelectorAll("[data-gap]")).toHaveLength(1);
    await userEvent.click(collapse);
    expect(card(TOTALS).querySelectorAll("[data-beyond]")).toHaveLength(0);
    expect(card(TOTALS).querySelectorAll("[data-gap]")).toHaveLength(7);
    expect(file.getByRole("button", { name: "Expand all lines" })).toBeTruthy();
  });

  it("is not offered for a file that is whole in its diff", async () => {
    await open(whole(PRICING, 12));
    const added = within(card("src/checkout/FreeShippingBanner.tsx"));
    expect(added.queryByRole("button", { name: "Expand all lines" })).toBeNull();
    expect(added.queryByRole("button", { name: /^Expand (up|down|all)$/ })).toBeNull();
    expect(added.getByText(/^@@ -0,0 \+1,28 @@/)).toBeTruthy();
  });

  it("says why the file could not be read, and tries again when asked again", async () => {
    let fails = true;
    const asked = await open((path) =>
      fails
        ? Response.json({ error: "GitHub did not answer." }, { status: 502 })
        : whole(path, 12)(),
    );
    const file = within(card(PRICING));
    await userEvent.click(file.getByRole("button", { name: "Expand up" }));
    expect((await file.findByRole("alert")).textContent).toBe(
      "The rest of this file could not be shown. GitHub did not answer.",
    );
    expect(card(PRICING).querySelector("[data-beyond]")).toBeNull();
    fails = false;
    await userEvent.click(file.getByRole("button", { name: "Expand up" }));
    await waitFor(() => expect(file.getByText("filler 1")).toBeTruthy());
    expect(file.queryByRole("alert")).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("shows nothing of a file that is not the one the diff is of", async () => {
    await open(() => Response.json({ lines: ["something", "else"] }));
    const file = within(card(PRICING));
    await userEvent.click(file.getByRole("button", { name: "Expand all lines" }));
    expect((await file.findByRole("alert")).textContent).toMatch(/not the one this diff is of/);
    expect(card(PRICING).querySelector("[data-beyond]")).toBeNull();
    // Back to the diff alone, without the error.
    await userEvent.click(file.getByRole("button", { name: "Collapse expanded lines" }));
    expect(file.queryByRole("alert")).toBeNull();
    expect(file.getByRole("button", { name: "Expand all lines" })).toBeTruthy();
  });
});
