import { describe, expect, it } from "vitest";
import { detectLang } from "../prompt/system.js";
import { summarise, trimOutput } from "./manager.js";
import { estimateTokens } from "./tokens.js";

describe("context pieces", () => {
  it("detects Persian by letters, not by the code inside", () => {
    expect(detectLang("Please fix the build")).toBe("en");
    expect(detectLang("لطفاً فایل `src/app.ts` را بررسی کن")).toBe("fa");
    expect(detectLang("run pnpm test in src/components/Button.tsx — خوب")).toBe("en");
  });

  it("trims to head and tail with the read-more notice", () => {
    const out = trimOutput("a".repeat(100) + "b".repeat(100), 30, "c1");
    expect(out.startsWith("a".repeat(20))).toBe(true);
    expect(out.endsWith("b".repeat(10))).toBe(true);
    expect(out).toContain('[… 170 characters not shown (characters 20–190 of 200). Call read_output with callId "c1" and offset 20 to read them.]');
  });

  it("keeps the task line at the top of a summary and drops the oldest lines past the limit", () => {
    const entries = Array.from({ length: 40 }, (_, i) => ({ kind: "user" as const, id: `u:${i}`, seq: i, text: `message ${i}`, lang: "en", turnId: null }));
    const text = summarise(undefined, entries, 400);
    expect(text.split("\n")[0]).toBe("The task: message 0");
    expect(text).toContain("(older steps omitted");
    expect(text).toContain("message 39");
    expect(text.length).toBeLessThanOrEqual(400);
  });

  it("estimates ASCII at 4 characters a token and other scripts at 2", () => {
    expect(estimateTokens("abcd".repeat(10))).toBe(10);
    expect(estimateTokens("سلام")).toBe(2);
  });
});
