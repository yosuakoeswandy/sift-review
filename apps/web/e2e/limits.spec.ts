// The limit of runs a day, against apps/cli/test/e2e-server.ts with a limit
// of one run: the first run starts, the next is refused with the reason and
// the time it ends, and the settings show what was counted.

import { expect, test } from "@playwright/test";

test.describe.configure({ mode: "serial" });

test("at the limit, asking for a run says so and when the day ends", async ({ page }) => {
  // Opening a pull request that was never triaged starts the day's one run.
  await page.goto("/acme/shop/pull/90");
  await expect(page.getByRole("button", { name: "High risk. Show why" })).toBeVisible({
    timeout: 15_000,
  });

  // The next one is asked for and refused.
  await page.goto("/acme/shop/pull/93");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    /^This Sift has reached its limit of 1 run a day, so it starts no more today\. It starts runs again at 00:00 UTC, in \d+ (hours?|minutes?)\.$/,
  );
  await expect(page.getByRole("button", { name: /Analyzing/ })).toHaveCount(0);
});

test("the settings show the day's runs, the limits, and who caused them", async ({ page }) => {
  await page.goto("/settings");
  const spending = page.getByRole("region", { name: "Runs and what they cost" });
  await expect(spending).toContainText("1 run, $0.010");
  await expect(spending).toContainText("At most 1, for everybody");
  await expect(spending).toContainText("SIFT_LIMIT_RUNS_PER_DAY");
  await expect(spending.getByRole("row")).toHaveText([
    "Caused byTodayThis monthOf those, automaticCost this month",
    "dnovak110$0.010",
  ]);
  // Nothing of a repository or a pull request in it.
  await expect(spending).not.toContainText(/acme|shop|#90/);
});
