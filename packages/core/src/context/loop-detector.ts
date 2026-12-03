/**
 * Detects a model going in circles (brief §5.3), by code over the log, never by asking the model:
 *
 *  - **Repeated identical calls** — the same tool with the same input that returned the same result, `repeats` times
 *    within the last `window` calls of the turn. Same call with a different result is not a loop: something changed.
 *  - **Edits that undo each other** — a file that returns to a version it already had, `undoes` times in the turn
 *    (A→B→A→B: the second return stops it; one revert alone is a normal correction).
 */
import type { SessionView } from "../session/view.js";

export interface LoopLimits {
  repeats: number;
  window: number;
  undoes: number;
}

export const DEFAULT_LOOP_LIMITS: LoopLimits = { repeats: 3, window: 8, undoes: 2 };

export interface LoopFinding {
  kind: "repeated_call" | "undoing_edits";
  explanation: string;
  callIds: string[];
}

const CHOICES = "The work so far is kept. You can say what to do differently, continue, or switch to a stronger model.";

export function detectLoop(view: SessionView, limits: LoopLimits = DEFAULT_LOOP_LIMITS): LoopFinding | undefined {
  const turnId = view.openTurn?.turnId;
  if (!turnId) return undefined;

  const recent = view.toolHistory.filter((h) => h.turnId === turnId).slice(-limits.window);
  const last = recent.at(-1);
  if (last) {
    let afterProgress = -1;
    if (last.tool === "browser_read" && last.ok) {
      afterProgress = recent.findLastIndex((h) => h.tool === last.tool && h.key === last.key && h.ok && h.outputHash !== last.outputHash);
    }
    const same = recent.filter((h, i) => i > afterProgress && h.key === last.key && h.outputHash === last.outputHash);
    if (same.length >= limits.repeats) {
      return {
        kind: "repeated_call",
        explanation: `Stopped: the model called ${last.tool} with the same input ${same.length} times and got the same result each time, so it was going in circles. ${CHOICES}`,
        callIds: same.map((h) => h.callId),
      };
    }
  }

  const byPath = new Map<string, { before: string | null; after: string; callId: string }[]>();
  for (const step of view.fileSteps) {
    if (step.turnId !== turnId) continue;
    const list = byPath.get(step.path) ?? [];
    list.push(step);
    byPath.set(step.path, list);
  }
  for (const [path, steps] of byPath) {
    const seen = new Set<string | null>([steps[0]?.before ?? null]);
    const returns: string[] = [];
    for (const s of steps) {
      if (seen.has(s.after)) returns.push(s.callId);
      seen.add(s.after);
    }
    if (returns.length >= limits.undoes) {
      return {
        kind: "undoing_edits",
        explanation: `Stopped: the edits to ${path} keep undoing each other — the file went back to a version it already had ${returns.length} times in this turn, so the model was going in circles. ${CHOICES}`,
        callIds: steps.map((s) => s.callId),
      };
    }
  }
  return undefined;
}
