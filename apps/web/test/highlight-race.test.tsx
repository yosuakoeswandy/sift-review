// @vitest-environment jsdom
import { parseDiff } from "@sift/diff";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { DiffLines } from "@/components/pull-request/diff-lines";

// A highlighter whose first piece of work finishes when the test says so.
const gate = vi.hoisted(() => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open: () => open(), opened, calls: 0 };
});
vi.mock("@/lib/highlighter", () => ({
  languageOf: () => "ts",
  tokenize: async (code: string) => {
    gate.calls += 1;
    if (gate.calls === 1) await gate.opened;
    return code.split("\n").map((text) => [{ text, light: "#111111", dark: "#eeeeee" }]);
  },
}));

const DIFF = `diff --git a/src/tab.ts b/src/tab.ts
--- a/src/tab.ts
+++ b/src/tab.ts
@@ -1,2 +1,2 @@
 const a = 1;
-const b = 2;
+const b = 3;
`;

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("DiffLines shown twice", () => {
  it("colours the second copy when the first finishes between its render and its effect", async () => {
    const lines = parseDiff(DIFF).files[0]?.hunks[0]?.lines ?? [];
    // Rendered outside act, so that effects run after the render, as in the browser.
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    const first = document.createElement("div");
    createRoot(first).render(<DiffLines lines={lines} path="src/tab.ts" label="First" />);
    await vi.waitFor(() => expect(gate.calls).toBe(1));

    // The second copy renders plain; the first finishes before the second's effect runs.
    function Open() {
      gate.open();
      return null;
    }
    const second = document.createElement("div");
    createRoot(second).render(
      <>
        <DiffLines lines={lines} path="src/tab.ts" label="Second" />
        <Open />
      </>,
    );
    await settle();
    expect(first.querySelector("[data-token]")).not.toBeNull();
    expect(second.querySelector("[data-token]")).not.toBeNull();
  });
});
