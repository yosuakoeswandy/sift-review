import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const SAMPLE_PORT = 7440;
const RUNS_PORT = 7441;
const WRITES_PORT = 7442;
const SHARED_PORT = 7443;
const LIMITS_PORT = 7444;
const root = fileURLToPath(new URL("../..", import.meta.url));

// A Sift that is already running, such as the container image in sample mode,
// in place of the one these tests would start: SIFT_E2E_SAMPLE_URL for the
// "sample" tests, SIFT_E2E_WRITES_URL for the "writes" tests (a second one,
// because they change the sample).
const sampleUrl = process.env.SIFT_E2E_SAMPLE_URL;
const writesUrl = process.env.SIFT_E2E_WRITES_URL;

// Runs against the built web app: run `pnpm build` first.
// - "sample": `sift --sample`, which never runs triage.
// - "runs": the sample pull requests with the queue running and a fake agent
//   (apps/cli/test/e2e-server.ts). One queue, so its tests run one at a time.
// - "writes": another `sift --sample`, for the tests that change the sample.
// - "limits": the same server as "runs" with a limit of one run a day.
// - "shared": the sample behind sign-in, as on a shared Sift, with a stand-in
//   for GitHub's sign-in page (apps/cli/test/e2e-shared-server.ts).
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  reporter: "list",
  projects: [
    {
      name: "sample",
      testIgnore: /(triage-runs|writes|sign-in|limits)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: sampleUrl ?? `http://localhost:${SAMPLE_PORT}`,
      },
    },
    {
      name: "runs",
      testMatch: /triage-runs\.spec\.ts/,
      fullyParallel: false,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${RUNS_PORT}` },
    },
    {
      name: "writes",
      testMatch: /writes\.spec\.ts/,
      fullyParallel: false,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: writesUrl ?? `http://localhost:${WRITES_PORT}`,
      },
    },
    {
      name: "limits",
      testMatch: /limits\.spec\.ts/,
      fullyParallel: false,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${LIMITS_PORT}` },
    },
    {
      name: "shared",
      testMatch: /sign-in\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${SHARED_PORT}` },
    },
  ],
  webServer: [
    ...(sampleUrl
      ? []
      : [
          {
            command: `node apps/cli/bin/sift.js --sample --no-open --port ${SAMPLE_PORT}`,
            cwd: root,
            url: `http://localhost:${SAMPLE_PORT}/api/health`,
            reuseExistingServer: false,
            gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5000 },
          },
        ]),
    ...(writesUrl
      ? []
      : [
          {
            command: `node apps/cli/bin/sift.js --sample --no-open --port ${WRITES_PORT}`,
            cwd: root,
            url: `http://localhost:${WRITES_PORT}/api/health`,
            reuseExistingServer: false,
            gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5000 },
          },
        ]),
    {
      command: `node apps/cli/test/e2e-shared-server.ts --port ${SHARED_PORT}`,
      cwd: root,
      url: `http://localhost:${SHARED_PORT}/api/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command: `node apps/cli/test/e2e-server.ts --port ${LIMITS_PORT} --limit-runs 1`,
      cwd: root,
      url: `http://localhost:${LIMITS_PORT}/api/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command: `node apps/cli/test/e2e-server.ts --port ${RUNS_PORT}`,
      cwd: root,
      url: `http://localhost:${RUNS_PORT}/api/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
  ],
});
