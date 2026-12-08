/**
 * The composer's status line, as a decision (D-P5-07a's follow-up): a turn Cairn left unfinished always offers the way on,
 * and the person's own words in the box never hide it.
 */
import { describe, expect, it } from "vitest";
import type { Timeline } from "./timeline";
import { idleStatus } from "./status";

type Shape = Pick<Timeline, "openTurn" | "lastTurnEnd">;
const open = (): Shape => ({ openTurn: { turnId: "T", startedAt: 0, steps: 2, cost: 0, tokensOut: 0 }, lastTurnEnd: undefined });
const empty = (): Shape => ({ openTurn: undefined, lastTurnEnd: undefined });
const ended = (reason: string): Shape => ({ openTurn: undefined, lastTurnEnd: { reason } });

describe("a turn that did not finish, on the status line", () => {
  it("offers Continue for a turn that did not finish, even while the person types", () => {
    expect(idleStatus(open(), false, false)).toBe("unfinished");
    // The person wrote something before pressing Send: the line must still offer Continue, not a forecast.
    expect(idleStatus(open(), false, true)).toBe("unfinished");
  });

  it("keeps the forecast while typing when nothing is open, and stays quiet while a turn runs", () => {
    expect(idleStatus(empty(), false, true)).toBe("typing");
    expect(idleStatus(empty(), false, false)).toBe("idle");
    expect(idleStatus(open(), true, true)).toBe("idle");
    expect(idleStatus(ended("step_ceiling"), false, false)).toBe("ended");
    // The forecast still comes first for a turn that merely stopped: nothing is blocked.
    expect(idleStatus(ended("step_ceiling"), false, true)).toBe("typing");
    expect(idleStatus(ended("stop"), false, false)).toBe("idle");
    expect(idleStatus(undefined, false, false)).toBe("idle");
  });
});
