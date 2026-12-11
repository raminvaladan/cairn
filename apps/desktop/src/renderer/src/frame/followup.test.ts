import { describe, expect, it } from "vitest";
import { followupForTurn } from "./Composer";

describe("followupForTurn", () => {
  const result = { value: "ادامه بده", sessionId: "s1", modelMessageId: "m1" };
  it("shows a suggestion only for its originating session and model message", () => {
    expect(followupForTurn(result, "s1", "m1")).toBe("ادامه بده");
  });
  it("hides results stale by session or message", () => {
    expect(followupForTurn(result, "s2", "m1")).toBeUndefined();
    expect(followupForTurn(result, "s1", "m2")).toBeUndefined();
    expect(followupForTurn(undefined, "s1", "m1")).toBeUndefined();
  });
});
