import { describe, expect, it } from "vitest";
import { claimsOf, claimSupported, claimWhy } from "./claims.js";

describe("SP2 (item 22.2): numeric claims and their samples", () => {
  it("reads a measured number without a sample as unsupported, and with its sample and conditions as supported", () => {
    const bare = claimsOf("I made the parser 3x faster. It now uses 40 MB less memory.");
    expect(bare.map((c) => [c.kind, c.value, claimSupported(c)])).toEqual([
      ["number", "3x", false],
      ["number", "40 MB", false],
    ]);
    expect(claimWhy(bare[0]!)).toContain("no sample");
    const named = claimsOf("Median of 5 runs on mains, CPU 12 %: 3x faster than before.");
    expect(named).toHaveLength(1);
    expect(claimSupported(named[0]!)).toBe(true);
    // A sample without conditions is still unsupported for a time.
    const noConditions = claimsOf("Over 5 runs the build took 4.2 s.");
    expect(claimSupported(noConditions[0]!)).toBe(false);
    expect(claimWhy(noConditions[0]!)).toContain("conditions");
    // A percentage needs its sample, not the machine.
    expect(claimSupported(claimsOf("Across 3 runs the bundle shrank by 12 %.")[0]!)).toBe(true);
  });

  it("reads test claims, and ignores counts of things, versions, lines, code and paths", () => {
    const t = claimsOf("All 12 tests pass now. The tests are green.");
    expect(t.map((c) => [c.kind, c.value, c.passed])).toEqual([
      ["tests", "12", 12],
      ["tests", "the", undefined],
    ]);
    expect(claimsOf("3 of 10 tests failed.")[0]).toMatchObject({ kind: "tests", failing: true });
    const none = claimsOf("I changed 3 files and 2 functions on line 42, with Node 22.12 and `sleep 5s`, in src/v2/a10.ts.\n```\nwait 30s\n```");
    expect(none).toEqual([]);
  });

  it("reads Persian-free English only and caps at 32 claims", () => {
    const many = Array.from({ length: 40 }, (_, i) => `Step ${i} took ${i + 1} ms.`).join(" ");
    expect(claimsOf(many)).toHaveLength(32);
  });
});
