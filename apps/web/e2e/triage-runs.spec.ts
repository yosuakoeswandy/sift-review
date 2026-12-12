// Triage runs from the pages, against apps/cli/test/e2e-server.ts: the
// sample pull requests with the queue running and a fake agent.

import { expect, test } from "@playwright/test";

test.describe.configure({ mode: "serial" });

const address = (number: number) => `/acme/shop/pull/${number}`;

test("opening a pull request shows its run, then its tier", async ({ page }) => {
  await page.goto(address(90));
  // The run started by opening the page, with its time.
  await expect(page.getByRole("button", { name: "Analyzing. Show progress" })).toBeVisible();
  await expect(page.getByText(/^for \d+s$/)).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Sift is analyzing this pull request.");

  // The inbox follows the same run.
  await page.goto("/");
  const row = page.locator("article", { hasText: "acme/shop #90" });
  await row.getByRole("button", { name: "Analyzing. Show progress" }).click();
  await expect(page.getByText(/^Analyzing · \d+s$/)).toBeVisible();
  await page.keyboard.press("Escape");
  // Without a reload, the tier replaces it.
  await expect(row.getByRole("button", { name: "High risk. Show why" })).toBeVisible({
    timeout: 15_000,
  });

  await page.goto(address(90));
  await page.getByRole("button", { name: "High risk. Show why" }).click();
  await expect(
    page.getByText(/^Made by Claude Code, fake-model-1, medium effort, just now/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Run again" })).toBeVisible();
});

test("a failure shows its sentence, and Try again works", async ({ page }) => {
  await page.goto(address(93));
  // Its last run failed, so opening it starts none.
  await expect(page.getByRole("status")).toHaveText(
    "Triage failed: The agent was stopped after 20 minutes, before it had written a triage.",
  );
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Analyzing. Show progress" })).toBeVisible();
  // This try reaches the usage limit.
  await expect(page.getByRole("status")).toHaveText(
    "Triage failed: Claude Code reached its usage limit. It resets at 18:00; try again after that.",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "High risk. Show why" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("a run left running by an earlier Sift reads as failed, and Cancel works", async ({
  page,
}) => {
  await page.goto(address(92));
  await expect(page.getByRole("status")).toHaveText(
    "Triage failed: Sift stopped while this run was in progress, so the run did not finish. Run it again.",
  );
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(/^Analyzing · \d+s$|^for \d+s$/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel the triage run" }).click();
  await expect(page.getByRole("status")).toHaveText("You cancelled the triage run of this commit.");
  await expect(page.getByRole("button", { name: /Analyzing/ })).toHaveCount(0);
  // A cancelled run is not a failure: no failed pill, and a run can be started again.
  await expect(page.getByText("Triage failed")).toHaveCount(0);
  await page.getByRole("button", { name: "Triage this pull request" }).click();
  await expect(page.getByRole("button", { name: "High risk. Show why" })).toBeVisible({
    timeout: 15_000,
  });
});

test("a triage that lands while the diff is read waits until asked for", async ({ page }) => {
  await page.goto(`${address(89)}?tab=files`);
  await expect(page.locator("[data-file]")).toHaveCount(11);
  await page.getByRole("button", { name: "High risk. Show why" }).click();
  await page.getByRole("button", { name: "Run again" }).click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "High risk, re-analyzing. Show why" }),
  ).toBeVisible();
  const ready = page
    .getByRole("status")
    .filter({ hasText: "triage of this pull request is ready" });
  await expect(ready).toBeVisible({ timeout: 15_000 });
  // The diff stays as it was until the person switches.
  await expect(page.locator("[data-file]")).toHaveCount(11);
  await page.getByRole("button", { name: "Show the triage" }).click();
  await expect(ready).toHaveCount(0);
  await expect(page.getByRole("button", { name: "High risk. Show why" })).toBeVisible();
});

test("the settings say what config.json says", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Fake agent", { exact: true })).toBeVisible();
  await expect(page.getByText("Fake agent 1.0.0 is installed and signed in.")).toBeVisible();
  await expect(page.getByText(/config\.json$/)).toBeVisible();
  await expect(page.getByText("No run is waiting or running.")).toBeVisible();
});
