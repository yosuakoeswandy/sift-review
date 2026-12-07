// @vitest-environment jsdom
import type { SessionResponse, SettingsResponse } from "@sift/api-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeTree } from "../src/router";

beforeEach(() => {
  window.scrollTo = () => undefined;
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

const LOCAL: SettingsResponse = {
  source: "file",
  configFile: "/home/ann/.sift/config.json",
  names: {
    provider: "agent.provider",
    model: "agent.model",
    autoTriage: "triage.auto",
    timeoutMinutes: "triage.timeoutMinutes",
  },
  credential: "login",
  provider: "claude",
  providerLabel: "Claude Code",
  providerTested: true,
  model: "claude-haiku-5-5",
  modelIsDefault: true,
  autoTriage: false,
  timeoutMinutes: 20,
  check: {
    ok: true,
    version: "2.1.332",
    account: null,
    message: null,
    toolMessage: null,
    checkedAt: "2026-12-07T19:00:00Z",
  },
  triageDisabled: null,
  personal: null,
  boundary: { name: "none", ok: true, detail: null },
  spending: null,
};

const SHARED: SettingsResponse = {
  ...LOCAL,
  source: "environment",
  configFile: null,
  names: {
    provider: "SIFT_AGENT_PROVIDER",
    model: "SIFT_AGENT_MODEL",
    autoTriage: "SIFT_TRIAGE_AUTO",
    timeoutMinutes: "SIFT_TRIAGE_TIMEOUT_MINUTES",
  },
  credential: "api-key",
  personal: { autoTriage: null },
  boundary: { name: "landlock", ok: true, detail: "Landlock ABI 8 and a seccomp filter" },
  spending: {
    today: { runs: 3, costUsd: 0.042, runsWithoutCost: 0 },
    month: { runs: 41, costUsd: 12.5, runsWithoutCost: 2 },
    people: [
      {
        login: "dnovak",
        runsToday: 2,
        runsThisMonth: 30,
        automaticThisMonth: 12,
        costUsdThisMonth: 9.25,
      },
      {
        login: "<b>ruth</b>",
        runsToday: 1,
        runsThisMonth: 11,
        automaticThisMonth: 0,
        costUsdThisMonth: 3.25,
      },
    ],
    limits: { runsPerDay: 200, runsPerPersonPerDay: null, usdPerDay: 20 },
    limitNames: {
      runsPerDay: "SIFT_LIMIT_RUNS_PER_DAY",
      runsPerPersonPerDay: "SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY",
      usdPerDay: "SIFT_LIMIT_USD_PER_DAY",
    },
    automaticShare: 0.8,
    dayEnds: "2026-12-08T00:00:00.000Z",
  },
};

async function open(settings: SettingsResponse) {
  const session: SessionResponse = {
    viewer: { login: "dnovak", avatarUrl: null },
    tokenSource: settings.source === "file" ? "gh" : "sign-in",
    mode: settings.source === "file" ? "local" : "server",
    installations: null,
    installUrl: null,
    sample: false,
    problem: null,
  };
  vi.stubGlobal("fetch", (path: string) =>
    Promise.resolve(
      Response.json(
        path === "/api/session"
          ? session
          : path === "/api/triage/queue"
            ? { runs: [] }
            : path.startsWith("/api/settings")
              ? settings
              : {},
      ),
    ),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 1, name: "Settings" });
}

describe("the settings of a shared Sift", () => {
  it("say what surrounds a run, what was spent, the limits, and who caused how many runs", async () => {
    await open(SHARED);
    const deployment = screen.getByRole("region", { name: "Set by this deployment" });
    expect(deployment.textContent).toContain(
      "A boundary of the operating system: Landlock ABI 8 and a seccomp filter",
    );
    expect(deployment.textContent).toContain("SIFT_RUN_BOUNDARY");

    const spending = screen.getByRole("region", { name: "Runs and what they cost" });
    const text = spending.textContent ?? "";
    expect(text).toContain("3 runs, $0.042");
    expect(text).toContain("41 runs, $12.50");
    expect(text).toContain("At most 200, for everybody");
    expect(text).toContain("SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY");
    expect(text).toContain("At most $20.00");
    expect(text).toContain("Automatic runs stop earlier, at 80% of a limit.");
    expect(text).toContain("2 runs this month ended without a reported cost");

    const rows = within(spending).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Caused byTodayThis monthOf those, automaticCost this month",
      "dnovak23012$9.25",
      "<b>ruth</b>1110$3.25",
    ]);
    // A login is text, whatever it holds.
    expect(spending.querySelector("b")).toBeNull();
  });

  it("say so when the boundary cannot be set up, and when there is none", async () => {
    await open({
      ...SHARED,
      boundary: { name: "landlock", ok: false, detail: "This host cannot set up the boundary." },
    });
    const broken = screen.getByRole("region", { name: "Set by this deployment" }).textContent;
    expect(broken).toContain("The boundary cannot be set up, so runs will not start");
    expect(broken).toContain("This host cannot set up the boundary.");
    cleanup();

    await open({ ...SHARED, boundary: { name: "none", ok: true, detail: null } });
    expect(screen.getByRole("region", { name: "Set by this deployment" }).textContent).toContain(
      "No boundary of the operating system",
    );
  });
});

describe("the settings of one person's Sift", () => {
  it("show no spending, and say that the agent runs with the person's own rights", async () => {
    await open(LOCAL);
    expect(screen.queryByRole("region", { name: "Runs and what they cost" })).toBeNull();
    const triage = screen.getByRole("region", { name: "Triage" }).textContent ?? "";
    expect(triage).toContain("It runs with your own rights");
    expect(triage).not.toContain("SIFT_RUN_BOUNDARY");
  });
});
