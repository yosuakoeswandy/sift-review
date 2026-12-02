import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { routeTree } from "../src/router";

/** The route an address belongs to. */
function routeOf(address: string): string | undefined {
  const history = createMemoryHistory({ initialEntries: [address] });
  const router = createRouter({ routeTree, history });
  return router.matchRoutes(router.latestLocation).at(-1)?.routeId;
}

const PULL = "/$owner/$repo/pull/$number";
/** Redirects to the pull request. */
const BENEATH = "/$owner/$repo/pull/$number/$page/$";

describe("addresses", () => {
  it.each([
    ["/", "/"],
    // Must not be the one that redirects to it, or it would never open.
    ["/acme/shop/pull/88", PULL],
    ["/acme/shop/pull/88/", PULL],
    ["/acme/shop/pull/88?tab=files", PULL],
    ["/acme/shop/pull/88?tab=nope", PULL],
    ["/acme/shop/pull/88/files", BENEATH],
    ["/acme/shop/pull/88/commits/abc123", BENEATH],
    ["/acme/shop/pull/88/files/a..b/c", BENEATH],
  ])("%s", (address, route) => {
    expect(routeOf(address)).toBe(route);
  });
});
