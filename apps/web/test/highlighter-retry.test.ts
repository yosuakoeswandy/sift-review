import type * as Langs from "shiki/langs";
import { describe, expect, it, vi } from "vitest";

// The TypeScript chunk fails to load once, as on a flaky network, then loads.
const failures = vi.hoisted(() => ({ left: 1 }));
vi.mock("shiki/langs", async (original) => {
  const actual = await original<typeof Langs>();
  return {
    ...actual,
    bundledLanguages: {
      ...actual.bundledLanguages,
      ts: () => {
        if (failures.left > 0) {
          failures.left -= 1;
          return Promise.reject(new Error("Failed to fetch a chunk"));
        }
        return actual.bundledLanguages.ts();
      },
    },
  };
});

const { tokenize } = await import("@/lib/highlighter");

describe("tokenize after a language failed to load", () => {
  it("loads the language again", async () => {
    await expect(tokenize("const x = 1;", "ts")).rejects.toThrow("Failed to fetch a chunk");
    const tokens = await tokenize("const x = 1;", "ts");
    expect(tokens[0]?.find((token) => token.text === "const")?.light).toMatch(/^#/);
  });
});
