import type { AssistantEntry, SessionView } from "./view.js";

export function isCut(reason: string): boolean {
  return reason === "max_tokens" || reason === "max_tokens_tool" || reason === "stream_interrupted";
}

export function visibleText(entry: AssistantEntry): string {
  return entry.content.map(p => p.type === "text" ? p.text : "").join("");
}

/** Compare fragments without changing the answer or its replay, including emoji joiners and code indentation. */
export function progressKey(text: string): string {
  return text.replace(/[\p{White_Space}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");
}

/** Only consecutive fragments of the same answer can be joined. A tool result or a user message breaks the chain. */
export function precedingText(view: SessionView): string {
  const parts: string[] = [];
  for (let i = view.entries.length - 1; i >= 0; i--) {
    const entry = view.entries[i]!;
    if (entry.kind !== "assistant" || entry.turnId !== view.openTurn?.turnId || !isCut(entry.stopReason)) break;
    parts.push(visibleText(entry));
  }
  return parts.reverse().join("");
}

/** Skip an exact repeated prefix or a substantial overlap. Short matches can be legitimate repeated words. */
export function newText(previous: string, next: string): string {
  if (!previous || !next) return next;
  if (next.startsWith(previous)) return next.slice(previous.length);
  if (next.length >= 12 && previous.endsWith(next)) return "";
  const tail = previous.slice(-2048);
  for (let n = Math.min(tail.length, next.length); n >= 12; n--) {
    if (tail.endsWith(next.slice(0, n))) return next.slice(n);
  }
  return next;
}

export function continuationNote(reason: string, hasText: boolean): string {
  const action = hasText
    ? "Continue the same answer in its original language exactly where the visible text ends. Return only the missing part, preserving spacing. Do not restart or repeat it."
    : "Think briefly. Finish the answer or take the next necessary action.";
  const tool = reason === "max_tokens_tool"
    ? " The incomplete tool batch was discarded. If needed, issue one complete call with short arguments. Split large writes into smaller edits."
    : "";
  const cause = reason === "stream_interrupted" ? "The stream was interrupted." : "Your last reply hit the output limit.";
  return `[Cairn continuation] ${cause} ${action}${tool} Use existing tool results. Do not repeat completed actions.`;
}

/** Rebuild from the log so a restart cannot reset the guard. A successful tool result starts a fresh streak. */
export function stalledCuts(view: SessionView): number {
  let stalled = 0;
  const seen = new Set<string>();
  for (const entry of view.entries) {
    if (entry.turnId !== view.openTurn?.turnId) continue;
    if (entry.kind === "result" && entry.ok) {
      stalled = 0;
      seen.clear();
    }
    if (entry.kind !== "assistant" || !isCut(entry.stopReason)) continue;
    const text = progressKey(visibleText(entry));
    stalled = text && !seen.has(text) ? 0 : stalled + 1;
    if (text) seen.add(text);
  }
  return stalled;
}

/** A fresh successful result or a new piece of the answer earns another bounded window. */
export function madeProgress(view: SessionView, window: number): boolean {
  const turnId = view.openTurn?.turnId;
  const recent = view.entries.filter(e => e.turnId === turnId && e.kind === "assistant").slice(-window);
  const first = recent[0]?.seq;
  if (first === undefined) return false;
  const seen = new Set<string>();
  const calls = new Map(view.toolHistory.map(h => [h.callId, h]));
  for (const entry of view.entries) {
    if (entry.turnId !== turnId) continue;
    let key: string | undefined;
    if (entry.kind === "result" && entry.ok) {
      const call = calls.get(entry.callId);
      if (call) key = call.key + "\u0000" + call.outputHash;
    } else if (entry.kind === "assistant" && isCut(entry.stopReason)) {
      const text = progressKey(visibleText(entry));
      if (text) key = "text:" + text;
    }
    if (!key) continue;
    if (entry.seq >= first && !seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
