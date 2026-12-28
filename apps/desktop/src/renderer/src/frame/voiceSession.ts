import type { AskRow, Timeline } from "../lib/timeline";

export function notice(t: Timeline, running: boolean) {
  const turn = t.openTurn?.turnId;
  const question = t.rows.findLast((row): row is AskRow => row.kind === "ask" && !row.answered);
  if (question || t.waiting?.kind === "question")
    return { key: "question:" + (question?.callId ?? t.waiting?.callId), text: "The agent has a question." };
  if (t.waiting?.kind === "permission")
    return { key: "approval:" + t.waiting.callId, text: "Review the permission request on screen." };
  if (running && turn) return { key: "start:" + turn, text: "The agent is working." };
  const reason = t.lastTurnEnd?.reason;
  if (!running && reason) {
    const text = reason === "stop" ? "The turn is complete."
      : reason === "error" || reason === "checks_failed" ? "The turn ended with an error."
      : "The turn has stopped.";
    return { key: "end:" + t.lastTurnEndId, text };
  }
  return undefined;
}

export type Notice = ReturnType<typeof notice>;

// A subscription belongs to one active agent. Never replay a snapshot or queue
// a missed announcement over speech, recording, or a reconnect.
export class Announcements {
  private seen = new Set<string>();

  constructor(private readonly sessionId: string, initial: Notice) {
    if (initial) this.seen.add(initial.key);
  }

  next(sessionId: string, current: Notice, audible: boolean) {
    if (sessionId !== this.sessionId || !current || this.seen.has(current.key)) return undefined;
    this.seen.add(current.key);
    return audible ? current.text : undefined;
  }
}

// Only local voice controls are executable. Speech never answers a question,
// approves a tool, changes the selected agent, or sends a prompt.
export function voiceControl(text: string) {
  const command = text.trim().toLowerCase().replace(/[.!؟]$/, "");
  if (command === "voice quiet" || command === "حالت سکوت") return "quiet";
  if (command === "stop voice" || command === "توقف صدا") return "stop";
  return undefined;
}

export function acceptsTranscript(sessionId: string | undefined, target: string | undefined, active: boolean) {
  return active && sessionId === target;
}
