import { describe, expect, it } from "vitest";
import { CHECK_TIMEOUT_MS, checkTimeoutFor, DEFAULT_CHECK_TIMEOUT, timeoutWords } from "./run.js";

describe("a check's time limit", () => {
  it("grows with the project's measured time, so a whole suite near ten minutes is not killed mid-run", () => {
    expect(checkTimeoutFor(undefined)).toBe(CHECK_TIMEOUT_MS);
    expect(checkTimeoutFor(60_000)).toBe(CHECK_TIMEOUT_MS);
    expect(checkTimeoutFor(599_000)).toBe(3 * 599_000);
    expect(checkTimeoutFor(40 * 60_000)).toBe(60 * 60_000);
    expect(checkTimeoutFor(599_000, 5_000)).toBe(5_000);
  });

  it("grows from the measured time even when the caller passes the unchanged default, as the loop does", () => {
    // The loop hands in the setting it was built with, which is this constant: that must not cancel the growth.
    expect(DEFAULT_CHECK_TIMEOUT).toBe(CHECK_TIMEOUT_MS);
    expect(checkTimeoutFor(674_000, DEFAULT_CHECK_TIMEOUT)).toBe(3 * 674_000);
    // A limit someone really chose still wins, as before.
    expect(checkTimeoutFor(674_000, 120_000)).toBe(120_000);
    expect(checkTimeoutFor(674_000, 45 * 60_000)).toBe(45 * 60_000);
  });

  it("says plainly that a stopped check ran out of time, not that a test failed", () => {
    expect(timeoutWords(1_797_000)).toContain("stopped by Cairn after 30 min");
    expect(timeoutWords(1_797_000)).toContain("not a test failure");
  });
});
