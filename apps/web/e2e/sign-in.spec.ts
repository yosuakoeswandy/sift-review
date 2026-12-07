// A shared Sift that people sign in to, against a stand-in for GitHub's
// sign-in (apps/cli/test/e2e-shared-server.ts).

import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, login: string) {
  await page.goto("/acme/shop/pull/89");
  await expect(page.getByRole("heading", { name: "Sign in to Sift" })).toBeVisible();
  await page.getByRole("link", { name: "Sign in with GitHub" }).click();
  await page.getByRole("link", { name: `Continue as ${login}` }).click();
}

test("signing in leads back to the page asked for, and signing out ends it", async ({ page }) => {
  await signIn(page, "dnovak");
  await expect(page).toHaveURL(/\/acme\/shop\/pull\/89$/);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(page.getByText("Signed in as dnovak")).toBeVisible();
  await expect(page.getByText(/Private repositories of acme/)).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Sift" })).toBeVisible();

  // Back to the inbox, signed out: the sign-in page again.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to Sift" })).toBeVisible();
});

test("someone not on the list is turned away", async ({ page }) => {
  await signIn(page, "mallory");
  await expect(
    page.getByRole("heading", { name: "This Sift is not open to your account" }),
  ).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to Sift" })).toBeVisible();
});

test("the settings show the person's own setting apart from the deployment's", async ({ page }) => {
  await signIn(page, "dnovak");
  await page.goto("/settings");
  await expect(page.getByRole("region", { name: "Your settings" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Set by this deployment" })).toBeVisible();
});

test("a review thread offers Resolve on GitHub", async ({ page }) => {
  await signIn(page, "dnovak");
  await page.goto("/acme/shop/pull/88");
  const thread = page.getByRole("article", { name: /^Review thread on src\/orders\/totals.ts/ });
  const link = thread.getByRole("link", { name: "Resolve on GitHub" });
  await expect(link).toHaveAttribute("href", /^https:\/\/github\.com\//);
  await expect(thread.getByRole("button", { name: "Resolve" })).toHaveCount(0);
});
