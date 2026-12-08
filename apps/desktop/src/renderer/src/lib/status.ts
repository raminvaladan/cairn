/**
 * What the composer's quiet line under the box says when no turn is running (brief §6.1): the honest forecast while the
 * person types, "Continue" after a turn that stopped, and — first of all — the way on for a turn Cairn left unfinished.
 *
 * A turn can be left open by a crash, a closed laptop, or a headless run that stopped for a question. Until it is closed
 * (Continue) or stopped, Cairn refuses every other message: so this line must offer that way on at every moment, including
 * while the person types. It once did not, and the session looked stuck with no button (Ramin, 2026-12-08, 0.1.6).
 */
import type { Timeline } from "./timeline";

export type IdleStatus = "unfinished" | "typing" | "ended" | "idle";

/** Which of the line's lines applies now: `running` is a live turn, `typing` a non-empty box. */
export function idleStatus(t: Pick<Timeline, "openTurn" | "lastTurnEnd"> | undefined, running: boolean, typing: boolean): IdleStatus {
  if (running || !t) return "idle";
  // First: an open turn blocks every other way on, so its way on is offered before anything else (even while typing).
  if (t.openTurn) return "unfinished";
  // Then the order the line always had: the forecast while typing, else what the last turn's ending was.
  if (typing) return "typing";
  if (t.lastTurnEnd && t.lastTurnEnd.reason !== "stop") return "ended";
  return "idle";
}
