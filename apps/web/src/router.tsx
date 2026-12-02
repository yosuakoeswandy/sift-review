// A pull request has the path it has on GitHub, so a GitHub link works after
// swapping the host for localhost. Its tabs are in the query string.

import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { parsePullRequestSearch } from "@/lib/pr-search";
import { InboxPage } from "@/routes/inbox";
import { NotFoundPage } from "@/routes/not-found";
import { PullRequestPage } from "@/routes/pull-request";
import { SettingsPage } from "@/routes/settings";

const rootRoute = createRootRoute({
  component: AppShell,
  notFoundComponent: NotFoundPage,
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: InboxPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage,
});

const pullRequestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/$owner/$repo/pull/$number",
  validateSearch: parsePullRequestSearch,
  component: PullRequestPage,
});

// GitHub has pages beneath a pull request; a link to one opens the pull request.
// A bare "$" would also match the pull request itself, so this asks for one more part.
const beneathPullRequestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/$owner/$repo/pull/$number/$page/$",
  beforeLoad: ({ params: { owner, repo, number } }) => {
    throw redirect({
      to: "/$owner/$repo/pull/$number",
      params: { owner, repo, number },
      replace: true,
    });
  },
});
export const routeTree = rootRoute.addChildren([
  inboxRoute,
  settingsRoute,
  pullRequestRoute,
  beneathPullRequestRoute,
]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
