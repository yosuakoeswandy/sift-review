import { describe, expect, it } from "vitest";
import { unsupportedPlatform } from "../src/platform.ts";

describe("unsupportedPlatform", () => {
  it("lets Sift start on macOS, and on Linux, where its tests run", () => {
    expect(unsupportedPlatform("darwin")).toBeNull();
    expect(unsupportedPlatform("linux")).toBeNull();
  });

  it("says that Sift does not run on Windows", () => {
    expect(unsupportedPlatform("win32")).toMatch(/does not run on Windows/);
  });
});
