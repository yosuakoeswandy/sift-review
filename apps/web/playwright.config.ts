import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const SAMPLE_PORT = 7440;
const RUNS_PORT = 7441;
const WRITES_PORT = 7442;
const root = fileURLToPath(new URL("../..", import.meta.url));

// Runs against the built web app: run `pnpm build` first.
// - "sample": `sift --sample`, which never runs triage.
// - "runs": the sample pull requests with the queue running and a fake agent
//   (apps/cli/test/e2e-server.ts). One queue, so its tests run one at a time.
// - "writes": another `sift --sample`, for the tests that change the sample.
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  reporter: "list",
  projects: [
    {
      name: "sample",
      testIgnore: /(triage-runs|writes)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${SAMPLE_PORT}` },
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
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${WRITES_PORT}` },
    },
  ],
  webServer: [
    {
      command: `node apps/cli/bin/sift.js --sample --no-open --port ${SAMPLE_PORT}`,
      cwd: root,
      url: `http://localhost:${SAMPLE_PORT}/api/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command: `node apps/cli/bin/sift.js --sample --no-open --port ${WRITES_PORT}`,
      cwd: root,
      url: `http://localhost:${WRITES_PORT}/api/health`,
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
