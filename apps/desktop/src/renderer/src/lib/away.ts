/**
 * Q1 (Ramin's policy item 26.6): when the person comes back to a session that moved while they were not looking, three
 * lines: what happened, what is left, what decision is needed. Built from the timeline's rows after the last row they
 * saw, the task list and the open cards; no model is asked. "Looking" is the session shown in a focused window.
 */
import type { Timeline } from "./timeline";

export interface AwaySummary {
  happened: string;
  left: string;
  decision: string;
  /** True when something waits for the person (the third line names it). */
  needed: boolean;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The three lines, or undefined when nothing happened after `seenSeq` that the person did not see. */
export function awaySummary(t: Pick<Timeline, "rows" | "tasks" | "queue" | "asks" | "waiting" | "stoppedFor" | "held" | "openTurn">, seenSeq: number): AwaySummary | undefined {
  const fresh = t.rows.filter((r) => r.seq > seenSeq);
  // A step that started before the person left and ended after counts as what happened while they were away.
  const moved = t.rows.filter((r) => r.lastSeq > seenSeq);
  if (moved.length === 0) return undefined;
  const steps = moved.filter((r) => r.kind === "tool" && (r.state === "done" || r.state === "failed")).length;
  const files = new Set(moved.flatMap((r) => (r.kind === "tool" ? r.files.map((f) => f.path) : [])));
  const card = [...fresh].reverse().find((r) => r.kind === "proof");
  const assumed = fresh.filter((r) => r.kind === "assumption").length;
  const bits: string[] = [];
  if (steps > 0) bits.push(`${plural(steps, "step")} ran`);
  if (files.size > 0) bits.push(`${plural(files.size, "file")} changed`);
  if (card?.kind === "proof") bits.push(card.card.verdict === "done" ? "the task is done and proved" : card.card.verdict === "failed" ? "the task ended not done" : "the task ended, not verified");
  else if (!t.openTurn && fresh.some((r) => r.kind === "assistant")) bits.push("the model finished its turn");
  if (assumed > 0) bits.push(`the model made ${plural(assumed, "assumption")} you can change`);
  const happened = bits.length > 0 ? `While you were away: ${bits.join(", ")}.` : "While you were away: the model went on working.";
  const open = t.tasks.filter((x) => x.state !== "completed");
  const next = open.find((x) => x.state === "in_progress") ?? open[0];
  const queued = t.queue.length;
  const leftBits: string[] = [];
  if (open.length > 0) leftBits.push(`${plural(open.length, "step")} of ${t.tasks.length} left${next ? ` (now: “${next.text}”)` : ""}`);
  if (queued > 0) leftBits.push(`${plural(queued, "message")} of yours waiting to be read`);
  const left = leftBits.length > 0 ? `Left: ${leftBits.join("; ")}.` : t.openTurn ? "Left: the model is still on the task." : "Left: nothing; the task has ended.";
  const asks = t.asks.filter((a) => !a.answered);
  let decision = "Needs you: nothing right now.";
  let needed = false;
  if (asks.length > 0) {
    needed = true;
    decision = `Needs you: ${asks.length === 1 ? `an answer to “${asks[0]!.title}”` : `answers to ${asks.length} question cards`}${asks.some((a) => !a.going) || t.stoppedFor ? ", and the work waits for it" : "; the work goes on meanwhile"}.`;
  } else if (t.waiting?.kind === "permission") {
    needed = true;
    decision = "Needs you: a permission question; the work waits for it.";
  } else if (t.held && !t.held.released && t.held.choice === undefined && t.held.asked) {
    needed = true;
    decision = "Needs you: a held check asks whether to wait or run it now.";
  } else if (t.waiting?.kind === "question") {
    needed = true;
    decision = "Needs you: the model asked a question; the work waits for it.";
  }
  return { happened, left, decision, needed };
}
