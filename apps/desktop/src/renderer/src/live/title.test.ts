import { describe, expect, it } from "vitest";
import { initialSessionTitle } from "./title";

describe("initialSessionTitle", () => {
  it("keeps a concise first line as an immediate meaningful title", () => {
    expect(initialSessionTitle("Fix the update check\nmore details")).toBe("Fix the update check");
  });
  it("keeps Persian text intact and bounds long first lines", () => {
    expect(initialSessionTitle("لطفاً عنوان جلسه را کوتاه بساز")).toBe("لطفاً عنوان جلسه را کوتاه بساز");
    expect(Array.from(initialSessionTitle("الف".repeat(60))).length).toBe(48);
  });
  it("uses the fallback for blank input", () => {
    expect(initialSessionTitle("  \nextra")).toBe("New session");
  });
});
