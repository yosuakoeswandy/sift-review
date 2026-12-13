// What a person changes while reviewing, in sample mode. These tests have a
// server of their own, so the other tests see the sample as it starts.

import { expect, test, type Page } from "@playwright/test";

const address = (number: number, query = "") => `/acme/shop/pull/${number}${query}`;

/** The inbox's count of answered decisions for one pull request. */
const inboxCount = (page: Page, number: number) =>
  page
    .getByRole("article")
    .filter({ hasText: `acme/shop #${number}` })
    .getByRole("link", { name: /^Decisions:/ });

test("an answer on Overview shows on the diff line and in the inbox", async ({ page }) => {
  await page.goto("/");
  await expect(inboxCount(page, 89)).toHaveAccessibleName("Decisions: 0 of 6 decisions answered");

  await page.goto(address(89));
  const card = page.getByRole("article", { name: /^Decision 1 of 6/ });
  await card.getByRole("button", { name: "Agree" }).click();
  await expect(card.getByText("You agreed")).toBeVisible();
  await expect(card.getByRole("button", { name: "Agree" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^Decisions 1 of 6 answered/ })).toBeVisible();

  await page.getByRole("link", { name: /^Files changed/ }).click();
  await expect(page.getByText("1 of 6 decisions answered")).toBeVisible();
  // Its two anchors are in two files, with a card at each.
  const onLines = page.locator('[data-file] article[data-decision="d1"]');
  await expect(onLines).toHaveCount(2);
  await expect(onLines.getByText("You agreed")).toHaveCount(2);

  await page.goto("/");
  await expect(inboxCount(page, 89)).toHaveAccessibleName("Decisions: 1 of 6 decisions answered");

  // It is stored, and withdrawn from the diff line.
  await page.goto(address(89, "?tab=files"));
  const again = page.locator('[data-file] article[data-decision="d1"]').first();
  await again.getByRole("button", { name: "Agree" }).click();
  await expect(again.getByText("You agreed")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("0 of 6 decisions answered")).toBeVisible();
});

test("a step marked as viewed stays so after a reload", async ({ page }) => {
  await page.goto(address(89, "?tab=files&view=walkthrough"));
  await expect(page.getByText("0 of 7 steps viewed")).toBeVisible();
  await page.getByLabel("Viewed step 1").check();
  await expect(page.getByText("1 of 7 steps viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Expand step 1" })).toBeVisible();
  await expect(page.locator(":focus")).toHaveAttribute("data-step", "s2");

  await page.reload();
  await expect(page.getByText("1 of 7 steps viewed")).toBeVisible();
  await expect(page.getByLabel("Viewed step 1")).toBeChecked();
  await expect(page.getByRole("button", { name: "Expand step 1" })).toBeVisible();
  const outline = page.getByRole("navigation", { name: "Walkthrough outline" });
  await expect(outline.getByRole("link").first()).toHaveAccessibleName(/^Step 1.*Viewed$/);

  await page.getByLabel("Viewed step 1").uncheck();
  await expect(page.getByText("0 of 7 steps viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Collapse step 1" })).toBeVisible();
});

test("a file ticked as viewed closes, and stays ticked", async ({ page }) => {
  await page.goto(address(89, "?tab=files"));
  await expect(page.getByText("0 of 11 files viewed")).toBeVisible();
  const box = page.getByRole("checkbox", { name: "Viewed src/orders/totals.ts" });
  // The page shows the tick at once; the reload below must not overtake the write.
  const written = page.waitForResponse((response) => response.url().endsWith("/files/viewed"));
  await box.check();
  await expect(page.getByText("1 of 11 files viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Expand src/orders/totals.ts" })).toBeVisible();
  expect((await written).ok()).toBe(true);

  await page.reload();
  await expect(box).toBeChecked();
  await expect(page.getByText("1 of 11 files viewed")).toBeVisible();
  await box.uncheck();
  await expect(page.getByText("0 of 11 files viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Collapse src/orders/totals.ts" })).toBeVisible();
});

const inFile = (page: Page, path: string) => page.locator(`[data-file="${path}"]`);

test("two comments added to a review are submitted with an approval", async ({ page }) => {
  await page.goto(address(90, "?tab=files"));
  const totals = inFile(page, "src/orders/totals.ts");

  // A range, by dragging from one line's button to another line.
  const from = totals.getByRole("button", { name: "Add a comment on line 37" });
  const to = totals.locator('[data-comment-line="40"][data-comment-side="RIGHT"]');
  await from.hover();
  await page.mouse.down();
  // The lines show as chosen while the button is held, before any form is open.
  await expect(totals.locator("[data-selected]")).toHaveCount(1);
  await to.hover();
  await expect(totals.locator("[data-selected]")).toHaveCount(4);
  await expect(totals.getByRole("textbox")).toHaveCount(0);
  await page.mouse.up();
  const range = totals.getByRole("group", { name: "src/orders/totals.ts, lines 37–40" });
  await expect(totals.locator("[data-selected]")).toHaveCount(4);
  await range.getByRole("textbox").fill("Is `>=` the rule the brief asks for?");
  await range.getByRole("button", { name: "Add to review" }).click();
  await expect(totals.getByRole("article", { name: /^Your pending comment/ })).toContainText(
    "Pending",
  );

  // A removed line, in the split layout.
  await page.getByRole("button", { name: "Split" }).click();
  const invoice = inFile(page, "src/invoices/renderInvoice.ts");
  await invoice.getByRole("button", { name: "Add a comment on old line 19" }).click();
  const removed = invoice.getByRole("group", { name: /old line 19$/ });
  await removed.getByRole("textbox").fill("Was this label used anywhere else?");
  await removed.getByRole("button", { name: "Add to review" }).click();
  await expect(page.getByRole("button", { name: /^Review changes/ })).toHaveText(
    "Review changes, 2 pending",
  );

  // They survive a reload, as drafts in Sift.
  await page.reload();
  await expect(page.locator("[data-draft]")).toHaveCount(2);

  await page.getByRole("button", { name: /^Review changes/ }).click();
  const panel = page.getByRole("dialog", { name: "Finish your review" });
  await expect(panel).toContainText("2 comments on lines will be sent with it.");
  await panel
    .getByRole("textbox", { name: "Review summary" })
    .fill("Two questions, otherwise fine.");
  await panel.getByRole("radio", { name: /^Approve/ }).check();
  await panel.getByRole("button", { name: "Submit review" }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  await expect(page.locator("[data-thread]")).toHaveCount(2);

  await page.goto(address(90));
  await expect(page.getByText("Two questions, otherwise fine.")).toBeVisible();
  const sidebar = page.getByRole("complementary", { name: "Details" });
  await expect(sidebar).toContainText("dnovak");
});

test("a reply and a resolve stay after a reload", async ({ page }) => {
  await page.goto(address(88));
  const thread = page.getByRole("article", { name: /^Review thread on src\/orders\/totals.ts/ });
  await thread.getByRole("button", { name: "Reply…" }).click();
  await thread.getByRole("textbox").fill("Agreed, `>=` it is.");
  await thread.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(thread.getByText("Agreed, >= it is.")).toBeVisible();
  await thread.getByRole("button", { name: "Resolve" }).click();
  await expect(thread.getByText("Resolved")).toBeVisible();

  await page.reload();
  const again = page.getByRole("article", { name: /^Review thread on src\/orders\/totals.ts/ });
  await expect(again.getByText("Resolved")).toBeVisible();
  await again.getByRole("button", { name: /^Show the thread/ }).click();
  await expect(again.getByText("Agreed, >= it is.")).toBeVisible();
  await again.getByRole("button", { name: "Unresolve" }).click();
  await expect(again.getByText("Resolved")).toHaveCount(0);
});

test("Discuss on a decision opens a thread, and the answer links to it", async ({ page }) => {
  await page.goto(address(88));
  const card = page.getByRole("article", { name: /^Decision 2 of 6/ });
  await card.getByRole("button", { name: "Discuss" }).click();
  const box = card.getByRole("textbox");
  await expect(box).toHaveValue(/^> An invoice rendered for a past order/);
  await box.press("End");
  await box.pressSequentially("Should invoices follow the rules of the order's day?");
  await card.getByRole("button", { name: "Start the thread" }).click();
  await expect(card.getByText("You want to discuss this")).toBeVisible();

  await card.getByRole("link", { name: "Thread, 1 comment" }).click();
  await expect(page).toHaveURL(/tab=files.*#R7:src\/invoices\/renderInvoice.ts$/);
  const thread = inFile(page, "src/invoices/renderInvoice.ts").locator("[data-thread]");
  await expect(thread).toContainText("Should invoices follow the rules of the order's day?");
  await expect(page.getByText("2 of 6 decisions answered")).toBeVisible();
});
