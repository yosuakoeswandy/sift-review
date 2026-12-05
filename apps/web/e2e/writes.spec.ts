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
  await box.check();
  await expect(page.getByText("1 of 11 files viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Expand src/orders/totals.ts" })).toBeVisible();

  await page.reload();
  await expect(box).toBeChecked();
  await expect(page.getByText("1 of 11 files viewed")).toBeVisible();
  await box.uncheck();
  await expect(page.getByText("0 of 11 files viewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Collapse src/orders/totals.ts" })).toBeVisible();
});
