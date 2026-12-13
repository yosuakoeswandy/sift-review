import { expect, test, type Page } from "@playwright/test";

const address = (number: number, query = "") => `/acme/shop/pull/${number}${query}`;

/** What the page asked of any host but Sift's own, and what the browser refused it. */
let outside: string[] = [];
let refused: string[] = [];
test.beforeEach(({ page, baseURL }) => {
  outside = [];
  refused = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(`${baseURL}/`) && !url.startsWith("data:")) outside.push(url);
  });
  page.on("console", (message) => {
    if (/Content.Security.Policy/i.test(message.text())) refused.push(message.text());
  });
});
test.afterEach(() => {
  expect(outside).toEqual([]);
  // Sift's own page keeps to its policy.
  expect(refused).toEqual([]);
});

const decisions = (page: Page) => page.getByRole("region", { name: /^Decisions/ });
const cards = (page: Page) => page.locator("[data-decision]");

async function expectNoTriage(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Free shipping over $50");
  await expect(page.getByRole("button", { name: /risk/ })).toHaveCount(0);
  await expect(page.getByText(/answered/)).toHaveCount(0);
  await expect(cards(page)).toHaveCount(0);
}

test("the inbox says that it is sample data and lists every state", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Sample data", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "7 pull requests" })).toBeVisible();
  for (const number of [88, 89, 90, 91, 92, 93, 94]) {
    await expect(page.getByText(`acme/shop #${number}`)).toBeVisible();
  }
});

test("triaged", async ({ page }) => {
  await page.goto(address(88));
  await page.getByRole("button", { name: "High risk. Show why" }).click();
  await expect(page.getByText(/^Changes how every order total/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Reasons" }).getByRole("listitem")).toHaveCount(4);
  await expect(
    page.getByRole("list", { name: "Sensitive areas" }).getByRole("listitem"),
  ).toHaveText(["order totals", "invoices"]);
  await expect(page.getByText("Triaged at 20565a6")).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: /^Decisions 1 of 6 answered/ })).toBeVisible();
  await expect(cards(page)).toHaveCount(6);
  await expect(page.getByText("You agreed")).toBeVisible();
  for (const button of await page.getByRole("button", { name: "Discuss" }).all()) {
    await expect(button).toBeEnabled();
  }
});

test("every anchor of the triaged sample expands to its lines", async ({ page }) => {
  await page.goto(address(88));
  await expect(cards(page)).toHaveCount(6);
  while ((await page.getByRole("button", { name: /^Show lines? / }).count()) > 0) {
    await page
      .getByRole("button", { name: /^Show lines? / })
      .first()
      .click();
  }
  const text = (place: string) => page.locator(`[data-anchor="${place}"] [data-kind]`);
  await expect(page.locator("[data-anchor]")).toHaveCount(8);
  // A removed line travels with the new line after it.
  await expect(text("src/orders/totals.ts:55")).toContainText([
    "const shippingFeeCents = basket.lines.length === 0",
    "const freeShippingGapCents = freeShippingGap(basket, subtotalCents);",
  ]);
  // An unchanged line.
  await expect(text("src/invoices/renderInvoice.ts:7")).toHaveAttribute("data-kind", "context");
  await expect(text("src/invoices/renderInvoice.ts:7")).toContainText(
    "const totals = computeTotals(order.basket, order.coupon);",
  );
  await expect(text("src/orders/totals.ts:57")).toContainText("const taxableCents");
  await expect(text("src/config/flags.ts:14")).toContainText("free_shipping: false,");
  await expect(text("src/orders/totals.ts:19")).toContainText("THRESHOLD_CENTS = 5000;");
  await expect(text("locales/fr.json:7")).toContainText("dès 50 €");
  await expect(text("src/checkout/ShippingRow.tsx:17").last()).toContainText("{isFree ? t(");
  await expect(text("src/invoices/renderInvoice.ts:9")).toContainText("const shipping =");
});

test("an anchor link goes to its line and card in file order", async ({ page }) => {
  await page.goto(address(88));
  await page.getByRole("link", { name: "renderInvoice.ts · line 7" }).click();
  await expect(page).toHaveURL(/\?tab=files#R7:src\/invoices\/renderInvoice\.ts$/);
  const line = page.locator("[data-target]");
  await expect(line).toHaveCount(1);
  await expect(line).toContainText("const totals = computeTotals(order.basket, order.coupon);");
  await expect(line).toBeInViewport();
  await expect(line.locator("[data-mark]")).toHaveText("Decision 2");
  const card = page.getByRole("article", { name: /^Decision 2 of 6/ });
  await expect(card).toBeInViewport();
  // The same after a reload.
  await page.reload();
  await expect(card).toBeInViewport();
});

test("a reason's path goes to its file in Files changed, also a second time", async ({ page }) => {
  await page.goto(address(88));
  const file = page.getByRole("heading", { name: /totals\.ts\s*, Must read$/ });
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "High risk. Show why" }).click();
    await page.getByRole("link", { name: "src/orders/totals.ts", exact: true }).click();
    await expect(file).toBeInViewport();
    await expect(page.getByRole("list", { name: "Reasons" })).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
});

test("the Decisions cell goes to the decisions, also when they are folded", async ({ page }) => {
  await page.goto(address(88));
  await page.getByRole("button", { name: "Decisions 6", exact: true }).click();
  await expect(cards(page).first()).toBeHidden();
  await page.getByRole("button", { name: /^Decisions 1 of 6/ }).click();
  await expect(cards(page).first()).toBeInViewport();
  await expect(decisions(page)).toBeFocused();
});

test("comments and threads, and their filter", async ({ page }) => {
  await page.goto(address(88));
  const comments = page.getByRole("region", { name: "Comments" });
  await expect(comments.getByRole("article")).toHaveCount(5);
  await expect(comments.getByRole("link", { name: "Banner at $30" })).toHaveAttribute(
    "href",
    "https://images.example.com/banner-30.png",
  );
  await expect(page.locator("img")).toHaveCount(0);
  await comments.getByRole("button", { name: "Unresolved" }).click();
  await expect(comments.getByRole("article")).toHaveCount(2);
  await comments.getByRole("button", { name: "Yours" }).click();
  await expect(comments.getByRole("article")).toHaveCount(1);
  await expect(comments.getByText("Resolved", { exact: true })).toBeVisible();
});

test("HTML in a comment is drawn, and loads nothing", async ({ page }) => {
  await page.goto(address(88));
  const comments = page.getByRole("region", { name: "Comments" });
  await comments.locator("summary", { hasText: "Banner at $50" }).click();
  await expect(comments.getByRole("link", { name: "Banner at $50" })).toHaveAttribute(
    "href",
    "https://images.example.com/banner-50.png",
  );
  await expect(page.locator("img")).toHaveCount(0);
});

test("the browser refuses what the page has no business loading", async ({ page }) => {
  await page.goto(address(88));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const violations = await page.evaluate(async () => {
    const seen: string[] = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      seen.push(event.effectiveDirective),
    );
    const image = document.createElement("img");
    image.src = "https://images.example.com/sneaky.png";
    document.body.append(image);
    const frame = document.createElement("iframe");
    frame.src = "https://example.com/";
    document.body.append(frame);
    const script = document.createElement("script");
    script.textContent = "window.ranInline = true";
    document.body.append(script);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { seen: seen.sort(), ranInline: "ranInline" in window };
  });
  expect(violations).toEqual({
    seen: ["frame-src", "img-src", "script-src-elem"],
    ranInline: false,
  });
  // These were asked for, and refused, on purpose.
  outside = [];
  refused = [];
});

test("triaged by the agent", async ({ page }) => {
  await page.goto(address(89));
  await expect(page.getByRole("button", { name: "High risk. Show why" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Decisions 0 of 6 answered/ })).toBeVisible();
  await expect(cards(page)).toHaveCount(6);
});

test("never triaged", async ({ page }) => {
  await page.goto(address(90));
  await expectNoTriage(page);
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("stale", async ({ page }) => {
  await page.goto(address(91));
  await expect(page.getByRole("status")).toContainText(
    "of an older commit, 20565a6. The pull request is now at 7d1f0c9.",
  );
  await page.getByRole("button", { name: "High risk, from an older commit. Show why" }).click();
  await expect(page.getByText("Triaged at 20565a6; the head is now 7d1f0c9.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cards(page)).toHaveCount(6);
  await page.getByRole("button", { name: "Show line 7 of renderInvoice.ts" }).click();
  await expect(page.locator("[data-anchor] [data-kind]")).toContainText("const totals =");

  // Files changed shows the current diff, where line 7 is another line.
  await page.getByRole("link", { name: /^Files changed/ }).click();
  await expect(page.getByText("// Follows today's rules")).toBeVisible();
  await expect(page.getByRole("status")).toContainText(
    "This is the current diff, at 7d1f0c9. Sift triaged an older commit, 20565a6",
  );
  const annotations = page.locator("[data-mark], [data-decision], [data-focus], [data-attention]");
  await expect(annotations).toHaveCount(0);
  await expect(page.locator("[data-thread]")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Walkthrough" })).toBeDisabled();

  await page.getByRole("link", { name: "Show the diff at the triaged commit" }).click();
  await expect(page.getByRole("status")).toContainText("This is not the current code.");
  await expect(page.getByRole("button", { name: "Walkthrough" })).toBeEnabled();
  await expect(page.getByText("// Follows today's rules")).toHaveCount(0);
  await expect(page.locator("[data-mark]")).toHaveCount(8);
  await expect(page.locator("[data-thread]")).toHaveCount(0);
  // The same after a reload.
  await page.reload();
  await expect(page.locator("[data-mark]")).toHaveCount(8);
  await page.getByRole("link", { name: "Show the current diff" }).click();
  await expect(annotations).toHaveCount(0);
});

test("an anchor of a stale triage goes to the triaged diff", async ({ page }) => {
  await page.goto(address(91));
  await page.getByRole("link", { name: "renderInvoice.ts · line 7" }).click();
  await expect(page.getByRole("status")).toContainText("This is not the current code.");
  await expect(page.locator("[data-target]")).toContainText("const totals =");
  await expect(page.locator("[data-target]")).toBeInViewport();
});

test("being analyzed", async ({ page }) => {
  await page.goto(address(92));
  await expectNoTriage(page);
  await expect(page.getByText("Analyzing", { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Sift is analyzing this pull request.");
});

test("triage failed", async ({ page }) => {
  await page.goto(address(93));
  await expectNoTriage(page);
  await expect(page.getByRole("status")).toHaveText(
    "Triage failed: The agent was stopped after 20 minutes, before it had written a triage.",
  );
});

test("commits and checks", async ({ page }) => {
  await page.goto(address(91, "?tab=commits"));
  await expect(page.getByRole("heading", { name: /^Commits on/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Copy commit SHA" })).toHaveCount(3);
  await page.getByRole("link", { name: /^Checks/ }).click();
  await expect(page.getByText("Passed in 3m 12s")).toBeVisible();
  await expect(page.getByText("Skipped", { exact: true })).toBeVisible();
});

test("files changed, by file", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  await expect(page.locator("[data-file]")).toHaveCount(11);
  for (const [level, count] of [
    ["Must read", 2],
    ["Worth a look", 6],
    ["Skim/skip", 3],
  ] as const) {
    await expect(page.getByRole("button", { name: `${level}: ${count} files` })).toBeVisible();
    const named = page.getByRole("heading", { name: new RegExp(`, ${level}$`) });
    await expect(named).toHaveCount(count);
  }
  await expect(page.locator("[data-mark]")).toHaveCount(8);
  await expect(cards(page)).toHaveCount(8);
  await expect(page.locator("[data-focus-note]")).toHaveCount(4);
  await expect(page.getByText("1 of 11 files viewed")).toBeVisible();
  await expect(page.getByText("1 of 6 decisions answered")).toBeVisible();

  // Each card is right under a line with its number.
  for (const card of await cards(page).all()) {
    const number = await card.getAttribute("data-decision");
    const before = card.locator("xpath=preceding-sibling::*[1]").locator("[data-mark]");
    await expect(before).toHaveAttribute("data-mark", (number ?? "").slice(1));
  }
});

test("the lines a diff leaves out are shown on request, and hidden again", async ({ page }) => {
  await page.goto(address(88, "?tab=files"));
  const file = page.locator('[data-file="src/orders/totals.ts"]');
  const beyond = file.locator("[data-beyond]");
  // Between the hunks at lines 15–23 and 33–50 are nine lines of the file.
  const bar = file.locator("[data-gap]", { hasText: "@@ -27,6 +33,18 @@" });
  await expect(bar).toContainText("function discountFor");
  await bar.getByRole("button", { name: "Expand all" }).click();
  await expect(beyond).toHaveCount(9);
  // Numbered in both files: old 18 to 26, new 24 to 32.
  await expect(beyond.first()).toContainText("1824");
  await expect(beyond.last()).toHaveText(/^2632\s+\}$/);
  await expect(bar).toHaveCount(0);
  // No comment goes on a line that is not in the diff.
  await beyond.first().hover();
  await expect(beyond.getByRole("button")).toHaveCount(0);

  await file.getByRole("button", { name: "Expand all lines" }).click();
  await expect(file.getByRole("button", { name: "Collapse expanded lines" })).toBeVisible();
  // Every line of the file is there, in order.
  const numbers = await file.locator("[data-kind] > span:nth-of-type(3)").allTextContents();
  expect(numbers.filter(Boolean)).toEqual(Array.from({ length: 68 }, (_, at) => String(at + 1)));
  await file.getByRole("button", { name: "Collapse expanded lines" }).click();
  await expect(beyond).toHaveCount(0);
  await expect(bar).toBeVisible();

  // In split layout the lines are on both sides.
  await page.getByRole("button", { name: "Split" }).click();
  await bar.getByRole("button", { name: "Expand all" }).click();
  await expect(beyond).toHaveCount(18);
});

/** Scrolls the window so that the top of what the locator finds is this far above the window's. */
async function scrollInto(page: Page, selector: string, by: number) {
  await page.evaluate(
    ([found, past]) => {
      const box = document.querySelector(found)?.getBoundingClientRect();
      if (!box) throw new Error(`Nothing matches ${found}`);
      window.scrollTo(0, box.top + window.scrollY + past);
    },
    [selector, by] as const,
  );
}
const topOf = async (page: Page, selector: string) =>
  page.evaluate((found) => document.querySelector(found)?.getBoundingClientRect().top, selector);

test("a file's header stays at the top while its lines scroll, and closing it there keeps it in view", async ({
  page,
}) => {
  await page.goto(address(88, "?tab=files"));
  const file = '[data-file="src/orders/totals.ts"]';
  const header = `${file} [data-file-header]`;
  await expect(page.locator(header)).toBeVisible();
  await scrollInto(page, file, 600);
  expect(await topOf(page, header)).toBe(0);
  expect(await topOf(page, file)).toBeLessThan(-500);
  // The lines are under it, not over it.
  const onTop = await page.evaluate(
    (found) => document.elementFromPoint(300, 10)?.closest(found) !== null,
    header,
  );
  expect(onTop).toBe(true);

  await page.getByRole("button", { name: "Collapse src/orders/totals.ts" }).click();
  await expect(page.getByRole("button", { name: "Expand src/orders/totals.ts" })).toBeInViewport();
  // The file is at the top of the window, not somewhere above it.
  expect(await topOf(page, file)).toBeGreaterThanOrEqual(0);

  // The header of the next file takes over once this one has scrolled past.
  await page.getByRole("button", { name: "Expand src/orders/totals.ts" }).click();
  await scrollInto(page, '[data-file="src/orders/totals.test.ts"]', 300);
  expect(await topOf(page, '[data-file="src/orders/totals.test.ts"] [data-file-header]')).toBe(0);
});

test("in the walkthrough the step's header stays at the top, with the slice's under it", async ({
  page,
}) => {
  await page.goto(address(88, "?tab=files&view=walkthrough"));
  const step = '[data-step="s2"]';
  const head = `${step} [data-step-head]`;
  await expect(page.locator(head)).toBeVisible();
  const height = await page.locator(head).evaluate((row) => row.getBoundingClientRect().height);
  // Into the lines of its first slice.
  await scrollInto(page, `${step} [data-slice] [data-kind]`, 100);
  expect(await topOf(page, head)).toBe(0);
  expect(await topOf(page, `${step} [data-slice-header]`)).toBe(height);
  await expect(
    page.locator(head).getByRole("checkbox", { name: "Viewed step 2" }),
  ).toBeInViewport();
  // What to check scrolls away with the lines.
  await expect(page.getByText("Three states: hidden while the rule is off")).not.toBeInViewport();

  // Closing a slice there brings its header back under the step's.
  const slice = page.locator(`${step} [data-slice]`).first();
  await slice.getByRole("button", { name: /^Collapse lines/ }).click();
  await expect(slice.getByRole("button", { name: /^Expand lines/ })).toBeInViewport();
  expect(await topOf(page, `${step} [data-slice]`)).toBeGreaterThanOrEqual(height);

  // A link to a slice leaves room for the step's header only where that one is held.
  const margin = () =>
    page.evaluate(
      (found) => getComputedStyle(document.querySelector(found) as Element).scrollMarginTop,
      `${step} [data-slice]`,
    );
  expect(await margin()).toBe(`${height + 12}px`);
  await page.setViewportSize({ width: 600, height: 900 });
  expect(await margin()).toBe("12px");
});

test("split and back, kept over a reload and another tab", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  const row = page.locator("[data-kind='none']");
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Split" }).click();
  await expect(page).toHaveURL(/layout=split/);
  await expect(row.first()).toBeVisible();
  await expect(page.locator("[data-mark]")).toHaveCount(8);
  await expect(cards(page)).toHaveCount(8);
  await page.reload();
  await expect(page.getByRole("button", { name: "Split" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("link", { name: /^Commits/ }).click();
  const tab = page.getByRole("link", { name: /^Files changed/ });
  await tab.click();
  await expect(page).toHaveURL(/layout=split/);
  await expect(tab).toHaveAttribute("aria-current", "page");
  const current = page.locator("nav[aria-label='Pull request'] [aria-current=page]");
  await expect(current).toHaveCount(1);
  // Links to places in the diff are not the current page.
  await expect(page.locator("[data-file] [aria-current=page]")).toHaveCount(0);
  await page.getByRole("button", { name: "Unified" }).click();
  await expect(page).not.toHaveURL(/layout/);
  await expect(row).toHaveCount(0);
});

test("collapse skim/skip, and open one of them", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  const closed = page.getByRole("button", { name: /^Expand /, expanded: false });
  await expect(page.locator("[data-file]")).toHaveCount(11);
  await page.getByRole("button", { name: "Collapse skim/skip" }).click();
  await expect(closed).toHaveCount(3);
  await page.getByRole("button", { name: "Expand docs/pricing.md" }).click();
  await expect(closed).toHaveCount(2);
  await page.getByRole("button", { name: "Collapse skim/skip" }).click();
  // Back as they started: open, but for the one ticked as viewed.
  await expect(closed).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Expand locales/de.json" })).toBeVisible();
});

test("next and previous move through the cards, and open what is closed", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  await page.getByRole("button", { name: "Collapse src/orders/totals.ts" }).click();
  const seen: string[] = [];
  await expect(cards(page).first()).toBeVisible();
  await cards(page).first().getByRole("button", { name: "Next" }).click();
  for (let i = 0; i < 6; i++) {
    const card = page.locator("[data-decision]:focus");
    await expect(card).toBeInViewport();
    seen.push((await card.getAttribute("data-decision")) ?? "");
    await card.getByRole("button", { name: "Next" }).click();
  }
  const last = page.locator("[data-decision]:focus");
  seen.push((await last.getAttribute("data-decision")) ?? "");
  expect(seen).toEqual(["d6", "d4", "d2", "d6", "d5", "d1", "d3"]);
  await expect(last.getByRole("button", { name: "Next" })).toBeDisabled();
  await last.getByRole("button", { name: "Previous" }).click();
  await expect(page.locator("[data-decision]:focus")).toHaveAttribute("data-decision", "d1");
});

test("the tree goes to files, and the attention bar hides and shows them", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  const tree = page.getByRole("navigation", { name: "Changed files" });
  const link = tree.getByRole("link", { name: /^totals\.ts/ });
  await expect(link).toHaveAccessibleName(/Must read.*1 review thread.*Modified/);
  for (let i = 0; i < 2; i++) {
    await link.click();
    await expect(page.locator('[data-file="src/orders/totals.ts"]')).toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const files = page.locator("[data-file]");
  const mustRead = page.getByRole("button", { name: /^Must read: / });
  await expect(mustRead).toHaveAttribute("aria-pressed", "true");
  await mustRead.click();
  await expect(mustRead).toHaveAttribute("aria-pressed", "false");
  await expect(files).toHaveCount(9);
  await expect(page.locator('[data-file="src/orders/totals.ts"]')).toHaveCount(0);
  await expect(link).toHaveCount(0);
  // A place in a hidden file shows its level again.
  await page.evaluate(() => (location.hash = "#R55:src/orders/totals.ts"));
  await expect(page.locator('[data-file="src/orders/totals.ts"]')).toBeInViewport();
  await expect(mustRead).toHaveAttribute("aria-pressed", "true");
  await expect(files).toHaveCount(11);
});

test("a file's reason shows while the pointer is on its path", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  const file = page.locator('[data-file="src/orders/totals.ts"]');
  const reason = page.locator("[data-reason]");
  await expect(reason).toHaveCount(0);
  await file.getByRole("heading", { level: 2 }).hover();
  await expect(reason).toBeVisible();
  // The reason alone: the tint of the name already says the level.
  await expect(reason).toHaveText(/\S/);
  await expect(reason).not.toContainText("Must read");
  // Away in steps, as a hand moves: the pointer may go from the path onto the reason.
  await page.mouse.move(0, 0, { steps: 10 });
  await expect(reason).toHaveCount(0);
});

/** Open every closed file or slice: large and deleted files start closed. */
const expandAll = async (page: Page) => {
  await expect(page.locator("[data-file], [data-step]").first()).toBeVisible();
  const closed = page.getByRole("button", { name: /^Expand (?!group)/, expanded: false });
  while ((await closed.count()) > 0) await closed.first().click();
};

test("files without lines and anchors on removed lines", async ({ page }) => {
  await page.goto(address(94, "?tab=files&view=files"));
  await expandAll(page);
  const file = (path: string) => page.locator(`[data-file="${path}"]`);
  await expect(file("docs/free-shipping.png")).toContainText("Binary file.");
  await expect(file("docs/returns.md")).toContainText("Renamed. There are no changed lines");
  await expect(file("scripts/release.sh")).toContainText("Mode changed from 100644 to 100755.");
  const notice = file("src/checkout/ShippingNotice.tsx");
  await expect(notice.locator("[data-mark='7']")).toHaveCount(3);
  for (const layout of ["Split", "Unified"]) {
    await page.getByRole("button", { name: layout }).click();
    const removed = file("src/orders/totals.ts").locator("[data-kind='del']:has([data-mark='7'])");
    await expect(removed).toContainText("const shippingFeeCents = basket.lines.length === 0");
    await expect(page.locator("[data-mark]")).toHaveCount(12);
    await expect(cards(page)).toHaveCount(10);
  }
});

const step = (page: Page, number: number) =>
  page.locator("[data-step]").filter({ has: page.getByLabel(`Viewed step ${number}`) });

test("file order is the view without one in the address", async ({ page }) => {
  await page.goto(address(88, "?tab=files"));
  await expect(page.getByRole("button", { name: "Files", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("[data-file]")).toHaveCount(11);
  await expect(page.locator("[data-step]")).toHaveCount(0);
});

test("the walkthrough of the sample", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=walkthrough"));
  await expect(page.getByRole("button", { name: "Walkthrough" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("[data-flow]")).toHaveCount(2);
  await expect(page.locator("[data-flow] [data-step]")).toHaveCount(7);
  await expect(page.locator("[data-step]")).toHaveCount(10);
  await expect(page.getByText("All 114 changed lines placed, 1 excerpt shown twice")).toBeVisible();
  await expect(page.getByText("1 of 7 steps viewed")).toBeVisible();
  await expect(page.getByLabel("Viewed step 1")).toBeChecked();
  // A viewed step starts closed.
  await page.getByRole("button", { name: "Expand step 1" }).click();
  await expect(page.locator("[data-repeat]")).toHaveCount(1);
  await expect(
    step(page, 6).locator("[data-repeat]").getByRole("link", { name: "Shown in step 4" }),
  ).toBeVisible();
  await expect(step(page, 4).locator("[data-slice]").last()).toContainText("Test");
  const connector = page.locator("[data-connector]", { hasText: "freeShippingGapCents" });
  await expect(connector).toHaveText(
    "From step 1: The banner's gap comes from freeShippingGapCents",
  );
  await expect(connector.locator("xpath=following-sibling::*[1]")).toHaveAttribute(
    "data-step",
    "s4",
  );

  // One card for each anchor, each right under a line with its number.
  await expect(page.locator("[data-mark]")).toHaveCount(8);
  await expect(cards(page)).toHaveCount(8);
  for (const card of await cards(page).all()) {
    const number = await card.getAttribute("data-decision");
    const before = card.locator("xpath=preceding-sibling::*[1]").locator("[data-mark]");
    await expect(before).toHaveAttribute("data-mark", (number ?? "").slice(1));
  }

  // Groups and Skim/skip slices start closed.
  const closed = page.getByRole("button", { name: /^Expand / });
  await expect(closed).toHaveCount(6);
  await page.getByRole("button", { name: "Expand Pricing rules page" }).click();
  await expect(
    page.getByRole("button", { name: "Expand line 7 of docs/pricing.md" }),
  ).toBeVisible();
});

/** The rows of a diff as they are on the page: kind and text. */
const rows = (page: Page, label: string) =>
  page
    .getByRole("region", { name: label, exact: true })
    .locator("[data-kind]")
    .evaluateAll((all) =>
      all.map(
        (row) => `${row.getAttribute("data-kind")} ${row.lastElementChild?.textContent.trim()}`,
      ),
    );

test("slices have the lines of the diff", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=walkthrough"));
  await expect(page.locator("[data-step]")).toHaveCount(10);
  // The removed lines travel with the new line after them.
  expect(await rows(page, "Diff of lines 52–58 of src/orders/totals.ts")).toEqual([
    "context export function computeTotals(basket: Basket, coupon?: Coupon): Totals {",
    "context const subtotalCents = sumLines(basket);",
    "context const discountCents = discountFor(subtotalCents, coupon);",
    "del const shippingFeeCents = basket.lines.length === 0 ? 0 : STANDARD_SHIPPING_CENTS;",
    "add const freeShippingGapCents = freeShippingGap(basket, subtotalCents);",
    "add const shippingFeeCents = shippingFeeFor(basket, freeShippingGapCents);",
    "context const taxableCents = subtotalCents - discountCents + shippingFeeCents;",
    "context const taxCents = Math.round(taxableCents * taxRateFor(basket.region));",
  ]);
  // Unchanged at its edges only.
  expect(await rows(page, "Diff of lines 15–20 of src/orders/totals.ts")).toEqual([
    "context /** Flat fee charged on every order, in cents. */",
    "context export const STANDARD_SHIPPING_CENTS = 499;",
    "context ",
    "add /** Orders with at least this subtotal ship free. */",
    "add export const FREE_SHIPPING_THRESHOLD_CENTS = 5000;",
    "add ",
  ]);
  // The repeat.
  expect(await rows(page, "Diff of line 37 of src/orders/totals.ts")).toEqual([
    'add if (!isEnabled("free_shipping")) return null;',
  ]);
});

test("the outline and the connectors go to steps, also to one that is closed", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=walkthrough"));
  const outline = page.getByRole("navigation", { name: "Walkthrough outline" });
  await expect(outline.getByRole("link")).toHaveCount(10);
  await expect(outline.getByRole("link").first()).toHaveAccessibleName(/^Step 1.*Viewed$/);
  const fifth = outline.getByRole("link", { name: /^Step 5/ });
  await expect(fifth).toHaveAccessibleName(/Must read.*2 decisions$/);
  await page.getByRole("button", { name: "Collapse step 5" }).click();
  await expect(step(page, 5).locator("[data-slice]")).toHaveCount(0);
  for (let i = 0; i < 2; i++) {
    await fifth.click();
    await expect(step(page, 5)).toBeFocused();
    await expect(step(page, 5).locator("h3").first()).toBeInViewport();
    await expect(step(page, 5).locator("[data-slice]")).toHaveCount(3);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await page.locator("[data-connector]").last().getByRole("link", { name: "step 5" }).click();
  await expect(page).toHaveURL(/#step:s5$/);
  await expect(step(page, 5)).toBeFocused();
  await outline.getByRole("link", { name: /^Imports/ }).click();
  await expect(page.locator("[data-step=g1]")).toBeFocused();
  await expect(page.locator("[data-step=g1] [data-slice]")).toHaveCount(4);

  await page.getByRole("button", { name: "Hide the outline" }).click();
  await expect(outline).toHaveCount(0);
  await page.getByRole("button", { name: "Show the outline" }).click();
  await expect(outline).toHaveCount(1);
});

test("next and previous follow the walkthrough, and open what is closed", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=walkthrough"));
  await page.getByRole("button", { name: "Collapse step 5" }).click();
  await page.getByRole("button", { name: "Collapse lines 10–15 of src/config/flags.ts" }).click();
  await expect(step(page, 6)).toContainText("1 decision");
  const seen: string[] = [];
  await cards(page).first().getByRole("button", { name: "Next" }).click();
  for (let i = 0; i < 6; i++) {
    const card = page.locator("[data-decision]:focus");
    await expect(card).toBeInViewport();
    seen.push((await card.getAttribute("data-decision")) ?? "");
    await card.getByRole("button", { name: "Next" }).click();
  }
  const last = page.locator("[data-decision]:focus");
  seen.push((await last.getAttribute("data-decision")) ?? "");
  expect(seen).toEqual(["d6", "d5", "d1", "d3", "d4", "d2", "d6"]);
  await expect(last.getByRole("button", { name: "Next" })).toBeDisabled();
  await last.getByRole("button", { name: "Previous" }).click();
  await expect(page.locator("[data-decision]:focus")).toHaveAttribute("data-decision", "d2");
});

test("an anchor link goes to its card in the walkthrough", async ({ page }) => {
  await page.goto(address(88, "?view=walkthrough"));
  await page.getByRole("link", { name: "renderInvoice.ts · line 7" }).click();
  await expect(page).toHaveURL(/\?tab=files&view=walkthrough#R7:src\/invoices\/renderInvoice\.ts$/);
  await expect(page.locator("[data-target]")).toContainText("const totals = computeTotals(");
  const card = page.getByRole("article", { name: /^Decision 2 of 6/ });
  await expect(card).toBeInViewport();
  await page.reload();
  await expect(card).toBeInViewport();
  // "Also at" stays in the walkthrough.
  await cards(page).first().getByRole("link", { name: "totals.ts · line 19" }).click();
  await expect(step(page, 4).locator("[data-decision=d5]")).toBeFocused();
  await expect(step(page, 4).locator("[data-decision=d5]")).toBeInViewport();
});

test("a slice is one click away from file order, and the layout stays", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=walkthrough"));
  await page.getByRole("button", { name: "Split" }).click();
  await expect(page.locator("[data-kind='none']").first()).toBeVisible();
  await expect(cards(page)).toHaveCount(8);
  await step(page, 4).getByRole("link", { name: "Show totals.ts in file order" }).first().click();
  await expect(page).toHaveURL(/\?tab=files&layout=split#file:src\/orders\/totals\.ts$/);
  await expect(page.locator('[data-file="src/orders/totals.ts"]')).toBeFocused();
  await expect(page.locator('[data-file="src/orders/totals.ts"] h2')).toBeInViewport();
  await page.getByRole("button", { name: "Walkthrough" }).click();
  await expect(page.locator("[data-step]")).toHaveCount(10);
  await expect(page).toHaveURL(/\?tab=files&layout=split&view=walkthrough$/);
  await expect(page.getByRole("button", { name: "Split" })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.locator("[data-step]")).toHaveCount(10);
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page.locator("[data-file]")).toHaveCount(11);
  await expect(page).toHaveURL(/\?tab=files&layout=split&view=files$/);
});

test("the walkthrough that the agent wrote", async ({ page }) => {
  await page.goto(address(89, "?tab=files&view=walkthrough"));
  await expect(page.locator("[data-flow] [data-step]")).toHaveCount(7);
  await expect(page.getByText("All 114 changed lines placed", { exact: true })).toBeVisible();
  await expect(cards(page)).toHaveCount(8);
  const connectors = page.locator("[data-connector]");
  await expect(connectors).toHaveText([
    /^From step 1: /,
    /^From step 1: /,
    /^From step 3: /,
    /^From step 4: /,
    /^From step 3: /,
    /^From step 3: /,
  ]);
  for (const connector of await connectors.all()) {
    await expect(connector.getByRole("link")).toHaveAttribute("title", /.{10}/);
  }
  await expect(page.getByText("Not tested:")).toHaveCount(5);
});

test("the walkthrough of old-side lines and files without lines", async ({ page }) => {
  await page.goto(address(94, "?tab=files&view=walkthrough"));
  await expect(page.getByText(/^All 124 changed lines placed/)).toBeVisible();
  const notice = step(page, 8).locator("[data-slice]");
  await expect(notice).toContainText("old lines 1–10");
  for (const layout of ["Split", "Unified"]) {
    await page.getByRole("button", { name: layout }).click();
    await expect(notice.locator("[data-kind='del']")).toHaveCount(10);
    await expect(notice.locator("[data-mark='7']")).toHaveCount(3);
    await expect(cards(page)).toHaveCount(10);
  }
  await page.getByRole("button", { name: "Expand Files without lines" }).click();
  for (const path of ["docs/free-shipping.png", "docs/returns.md", "scripts/release.sh"]) {
    await page.getByRole("button", { name: `Expand ${path}` }).click();
  }
  const group = page.locator("[data-step=g4]");
  await expect(group).toContainText("Binary file.");
  await expect(group).toContainText("docs/refunds.md");
  await expect(group).toContainText("Mode changed from 100644 to 100755.");
});

test("every changed line of the diff is in the walkthrough once", async ({ page }) => {
  for (const number of [88, 89, 94]) {
    await page.goto(address(number, "?tab=files&view=walkthrough"));
    await expect(page.locator("[data-step]").first()).toBeVisible();
    await expandAll(page);
    const changed = "[data-kind='add'], [data-kind='del']";
    const inWalkthrough = await page
      .locator("[data-slice]:not([data-repeat])")
      .locator(changed)
      .evaluateAll((all) => all.map((row) => row.lastElementChild?.textContent).sort());
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await expandAll(page);
    const inFiles = await page
      .locator("[data-file]")
      .locator(changed)
      .evaluateAll((all) => all.map((row) => row.lastElementChild?.textContent).sort());
    expect(inFiles.length).toBeGreaterThan(100);
    expect(inWalkthrough).toEqual(inFiles);
  }
});

test("a long line scrolls in its own box", async ({ page }) => {
  await page.goto(address(88, "?tab=files&view=files"));
  const box = page.getByRole("region", { name: "Diff of docs/pricing.md" });
  await expect(box).toBeVisible();
  const {
    inner,
    outer,
    page: whole,
  } = await box.evaluate((element) => ({
    inner: element.scrollWidth,
    outer: element.clientWidth,
    page: document.documentElement.scrollWidth - window.innerWidth,
  }));
  expect(inner).toBeGreaterThan(outer);
  expect(whole).toBeLessThanOrEqual(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`nothing is wider than a phone, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 420, height: 900 });
    for (const number of [88, 91, 93, 94]) {
      for (const query of [
        "",
        "?tab=commits",
        "?tab=checks",
        "?tab=files",
        "?tab=files&layout=split",
        "?tab=files&view=walkthrough",
        "?tab=files&view=walkthrough&layout=split",
      ]) {
        await page.goto(address(number, query));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        if (number === 88 && query === "") {
          await page.getByRole("button", { name: "Show line 55 of totals.ts" }).click();
        }
        const width = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(width).toBeLessThanOrEqual(420);
      }
    }
  });
}
