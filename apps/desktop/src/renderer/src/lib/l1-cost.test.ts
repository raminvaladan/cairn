// L1: a free call reads as free, not as "Cost unknown". Before L1 the status line said "Cost unknown: this model has no
// price" for any model whose passport had no price, even when the provider itself said each request cost 0.
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { Timeline, sessionCostWords } from "./timeline";

let seq = 0;
const SID = "01JAAAAAAAAAAAAAAAAAAAAAAA";
const ev = (type: string, payload: unknown): StoredEvent =>
  ({ id: `E${String(seq).padStart(25, "0")}`, sessionId: SID, seq: seq++, type, v: 1, ts: new Date(1_700_000_000_000 + seq * 1000).toISOString(), turnId: "T", stepId: null, parentId: null, payload, checksum: "x" }) as StoredEvent;
const created = () => ev("session.created", { environmentId: SID, folders: ["C:/p"], title: "t", mode: "manual", modelId: "m1" });
/** A session's timeline from its first event (seq 0), as the window builds it. */
const session = (...rest: (() => StoredEvent)[]) => {
  seq = 0;
  return Timeline.from([created(), ev("turn.started", { trigger: "user" }), ...rest.map((f) => f())]);
};
const usage = (cost: number, currency: string, estimated = false) => ev("usage.recorded", { requestId: `r${seq}`, modelId: "m1", tokensIn: 100, tokensOut: 50, tokensCached: 0, cost, currency, estimated });

describe("L1 the session's cost words", () => {
  it("requests the provider said cost 0 are free, even for a model with no price in its passport", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" }), usage(0, "USD"), usage(0, "USD")]);
    expect(sessionCostWords(t.usage, false)).toBe("Free this session ($0.00)");
  });
  it("requests with no price at all are still unknown, and a paid session shows its sum", () => {
    expect(sessionCostWords(session(() => usage(0, "unpriced")).usage, false)).toBe("Cost unknown: this model has no price");
    expect(sessionCostWords(session(() => usage(0.02, "USD"), () => usage(0.01, "USD")).usage, true)).toBe("$0.03 this session");
    expect(sessionCostWords(session(() => usage(0.02, "USD"), () => usage(0, "unpriced")).usage, true)).toBe("$0.02 this session (some requests unpriced)");
    expect(sessionCostWords(session().usage, true)).toBeUndefined();
  });
});
