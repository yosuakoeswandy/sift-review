import { describe, expect, it } from "vitest";
import { initials, personColor } from "../src/lib/person";

describe("a person without a picture", () => {
  it.each([
    ["mira-k", "MK"],
    ["dnovak", "DN"],
    ["acme/web", "AW"],
    ["renovate[bot]", "RB"],
    ["Amélie Poulain", "AP"],
    ["x", "X"],
    ["", "?"],
  ])("%s is %s", (login, text) => {
    expect(initials(login)).toBe(text);
  });

  it("keeps their colour", () => {
    expect(personColor("Dnovak")).toBe(personColor("dnovak"));
    expect(personColor("dnovak")).toMatch(/^#[0-9a-f]{6}$/);
  });
});
