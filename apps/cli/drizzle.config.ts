import { defineConfig } from "drizzle-kit";

// Only used to generate migrations (`pnpm --filter @sift/cli db:generate`).
// At run time the sift command applies the files in ./drizzle itself.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
