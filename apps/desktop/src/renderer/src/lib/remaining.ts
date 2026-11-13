/**
 * Time remaining while a session works (brief §6.2 principle 6, P8): an estimate from this session's own pace, said
 * as an estimate, and never a number without a basis. Two parts, each only when it has history to stand on:
 *
 * - the task list: the tasks not finished × the median time of the tasks finished in this session, minus what the
 *   current one has already run;
 * - the queue: the queued messages × the median length of this session's finished turns.
 *
 * With no finished task and no finished turn there is nothing to stand on, and it says so instead of guessing.
 */
import type { TaskView, TurnStat } from "./timeline";

export interface Remaining {
  ms: number;
  basis: string;
}

function median(xs: readonly number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function timeRemaining(o: { tasks: readonly TaskView[]; turns: readonly TurnStat[]; queued: number; now: number }): Remaining | undefined {
  const finished = o.tasks.filter((t) => t.state === "completed" && t.startedAt !== undefined && t.endedAt !== undefined).map((t) => t.endedAt! - t.startedAt!);
  const left = o.tasks.filter((t) => t.state !== "completed");
  const perTask = median(finished);
  const perTurn = median(o.turns.map((t) => t.durationMs));
  let ms = 0;
  const parts: string[] = [];
  if (left.length > 0 && perTask !== undefined) {
    const current = left.find((t) => t.state === "in_progress");
    const spent = current?.startedAt !== undefined ? Math.max(0, o.now - current.startedAt) : 0;
    ms += Math.max(0, left.length * perTask - spent);
    parts.push(`${left.length} task${left.length === 1 ? "" : "s"} left at this session's pace`);
  }
  if (o.queued > 0 && perTurn !== undefined) {
    ms += o.queued * perTurn;
    parts.push(`${o.queued} queued message${o.queued === 1 ? "" : "s"} at this session's turn length`);
  }
  if (parts.length === 0) return undefined;
  return { ms, basis: `Estimate: ${parts.join(", ")}` };
}
