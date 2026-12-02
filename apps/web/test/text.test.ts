import { describe, expect, it } from "vitest";
import { duration, relativeTime } from "../src/lib/format";
import { parsePrLink, parseRepo } from "../src/lib/pr-link";

describe("parsePrLink", () => {
  it.each([
    "https://github.com/acme/shop.js/pull/88",
    "http://www.github.com/acme/shop.js/pull/88/files#diff-1",
    "  github.com/acme/shop.js/pull/88?w=1 ",
    "acme/shop.js#88",
  ])("reads %s", (text) => {
    expect(parsePrLink(text)).toEqual({ owner: "acme", repo: "shop.js", number: 88 });
  });

  it.each([
    "fix shipping",
    "#88",
    "https://github.com/acme/shop/issues/88",
    "https://github.com/acme/shop/pull/0",
    "https://github.com/acme/shop/pull/88x",
    "https://evil.example/github.com/acme/shop/pull/88",
  ])("does not read %s", (text) => {
    expect(parsePrLink(text)).toBeNull();
  });
});

describe("parseRepo", () => {
  it.each([
    "acme/shop",
    "https://github.com/acme/shop",
    "github.com/acme/shop.git",
    "https://github.com/acme/shop/pulls",
  ])("reads %s", (text) => {
    expect(parseRepo(text)).toEqual({ owner: "acme", name: "shop" });
  });

  it.each(["acme", "", "acme/", "a b/c", "https://gitlab.com/acme/shop"])(
    "does not read %s",
    (text) => {
      expect(parseRepo(text)).toBeNull();
    },
  );
});

describe("times", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  it.each([
    ["2026-12-01T12:00:05Z", "just now"],
    ["2026-12-01T11:59:00Z", "1 minute ago"],
    ["2026-12-01T10:00:00Z", "2 hours ago"],
    ["2026-11-30T11:00:00Z", "yesterday"],
    ["2026-11-20T12:00:00Z", "11 days ago"],
  ])("%s is %s", (iso, text) => {
    expect(relativeTime(iso, now)).toBe(text);
  });

  it("formats durations", () => {
    expect([52, 192, 3840].map(duration)).toEqual(["52s", "3m 12s", "1h 04m"]);
  });
});
