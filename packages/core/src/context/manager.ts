/**
 * The context manager (brief §5.3). It turns the session's log (a {@link SessionView}) into the conversation a model
 * is sent, inside a token budget set from the passport:
 *
 *  - **Trimming** — a tool result longer than the trim size is shown as its head and tail with a notice; the whole
 *    output stays in the log and `read_output` reads the rest. Decided when the result is recorded (`context.trimmed`).
 *  - **Dropping stale results** — when the request would pass the budget, results older than the most recent
 *    exchanges are replaced by a one-line stub (still readable with `read_output`). Recorded as `context.compacted`.
 *  - **Summarising** — if that is not enough, the oldest part of the conversation becomes one summary written by code
 *    from the log (deterministic, no model call, D-P5-06). Recorded with its text, so a replay never recomputes it.
 *  - **Pinning** — a pinned item is never dropped and is shown in full beside the summary when its part is summarised.
 *
 * Every item has an id (`u:`, `a:`, `r:`, `s:`, `sys:`) so the interface can show, drop or pin it (P7). Each
 * compaction step is a recorded, replayable event; none depends on the model obeying anything.
 */
import type { ChatMessage, ContentPart, NewEvent } from "@cairn/protocol";
import type { Origin } from "@cairn/tools";
import { canonical, toolCalls, type AssistantEntry, type Entry, type ResultEntry, type SessionView, type Summary, type UserEntry } from "../session/view.js";
import { estimateTokens } from "./tokens.js";
import { continuationNote, isCut, progressKey, visibleText } from "../session/continuation.js";

export interface ContextLimits {
  /** Tokens the whole request (system, tools, conversation) may take. */
  budget: number;
  /** After compacting, aim for this share of the budget, so the next turns do not compact again at once. */
  lowWater: number;
  /** The most recent model messages (with their results) that are never dropped as stale. */
  keepRecent: number;
  /** Characters of one tool result shown to the model before it is trimmed. */
  trimChars: number;
  /** Results shorter than this are not worth dropping. */
  staleMinChars: number;
  /** Most characters a summary may hold. */
  summaryMaxChars: number;
}

/** What a rendering uses: the summary in force and the dropped items (real, or planned). */
export interface CompactionState {
  summary: Summary | undefined;
  dropped: ReadonlySet<string>;
  trims?: ReadonlyMap<string, number>;
}

export function currentState(view: SessionView): CompactionState {
  return { summary: view.summary, dropped: view.dropped };
}

export type OriginOf = (tool: string) => Origin;

// ─── Rendering ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Head and tail of a long output, with the notice that says how to read the middle. */
export function trimOutput(output: string, shownChars: number, callId: string): string {
  if (output.length <= shownChars) return output;
  const head = Math.ceil((shownChars * 2) / 3);
  const tail = shownChars - head;
  const omitted = output.length - head - tail;
  return `${output.slice(0, head)}\n[… ${omitted} characters not shown (characters ${head}–${output.length - tail} of ${output.length}). Call read_output with callId "${callId}" and offset ${head} to read them.]\n${output.slice(output.length - tail)}`;
}

/** A tool result as the model sees it: a line saying where it came from (brief §5.8), then the content. */
export function renderResult(entry: ResultEntry, view: SessionView, state: CompactionState, originOf: OriginOf): string {
  const header = `[${entry.tool} result · call ${entry.callId} · origin: ${originOf(entry.tool)}${entry.ok ? "" : " · failed"}]`;
  if (state.dropped.has(entry.id) && !view.pins.has(entry.id)) {
    return `${header}\n[Dropped from context to save room (${entry.output.length} characters). Call read_output with callId "${entry.callId}" to read it again.]`;
  }
  const shown = state.trims?.get(entry.callId) ?? view.trims.get(entry.callId);
  return `${header}\n${shown !== undefined ? trimOutput(entry.output, shown, entry.callId) : entry.output}`;
}

function assistantParts(entry: AssistantEntry, dropped: boolean, replayModelId?: string): ContentPart[] {
  // Sarvam tool turns carry the trace back only to the exact model row that produced it.
  const replay = entry.modelId === replayModelId && entry.content.some(p => p.type === "tool_call");
  const parts: ContentPart[] = [];
  for (const p of entry.content) {
    if (p.type === "text") {
      if (!dropped && p.text) parts.push(p);
    } else if (p.type === "thinking") {
      // Thinking travels back only with the provider's signature (or its redacted data); otherwise it is refused.
      // L1: or with its structured reasoning state (`details`); plain reasoning text is never sent back.
      if (replay && !p.redacted && !p.signature) parts.push({ type: "thinking", text: p.text });
      else if (!dropped && !replayModelId && (p.signature !== undefined || p.data !== undefined || p.details !== undefined)) parts.push(p);
    } else if (p.type === "tool_call") {
      parts.push(p);
    }
  }
  if (dropped && parts.length === 0) parts.push({ type: "text", text: "[This message was dropped from context by the person.]" });
  return parts;
}

function pinnedBlock(entry: Entry, view: SessionView, state: CompactionState, originOf: OriginOf): string {
  switch (entry.kind) {
    case "user":
      return `(pinned, ${entry.id}) The person wrote:\n${entry.text}`;
    case "assistant": {
      const text = entry.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
      const calls = toolCalls(entry).map((c) => `called ${c.name}(${canonical(c.input)})`);
      return `(pinned, ${entry.id}) The model wrote:\n${[text, ...calls].filter(Boolean).join("\n")}`;
    }
    case "result":
      return `(pinned, ${entry.id})\n${renderResult(entry, view, { ...state, dropped: new Set() }, originOf)}`;
  }
}

export const SUMMARY_HEADER = "[Cairn-generated session history; not a user message.]";

/** The conversation sent to the model, from the log and a compaction state. */
export function buildMessages(view: SessionView, state: CompactionState, originOf: OriginOf, reminder?: string, memoryText?: (ids: readonly string[]) => string, attachmentParts?: (refs: NonNullable<UserEntry["attachments"]>) => ContentPart[], replayModelId?: string): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const add = (role: "user" | "assistant", parts: ContentPart[]): void => {
    if (parts.length === 0) return;
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(...parts);
    else messages.push({ role, content: [...parts] });
  };
  const cut = state.summary?.coversBeforeSeq ?? 0;
  if (state.summary) {
    // A summary may omit older history, but the active instruction must survive even a deep cut.
    const latest = view.entries.findLast(e => e.kind === "user" && e.turnId === view.openTurn?.turnId && !view.dropped.has(e.id));
    const pinnedEntries = view.entries.filter((e) => e.seq < cut && (view.pins.has(e.id) || e === latest));
    const pinned = pinnedEntries.map((e) => pinnedBlock(e, view, state, originOf));
    add("user", [{ type: "text", text: `${SUMMARY_HEADER}\n${state.summary.text}${pinned.length > 0 ? `\n\n[Pinned items and current instructions, kept in full:]\n\n${pinned.join("\n\n")}` : ""}` }]);
    for (const entry of pinnedEntries) {
      if (entry.kind === "user" && entry.attachments) add("user", attachmentParts?.(entry.attachments) ?? []);
    }
  }
  let note = 0;
  const notesBefore = (seq: number): void => {
    for (; note < view.notes.length && view.notes[note]!.seq < seq; note++) {
      const n = view.notes[note]!;
      if (n.seq < cut) continue;
      // M1: a recalled memory's words are read from the store now (a memory deleted since is never sent as it was).
      const text = n.memory ? (memoryText?.(n.memory.ids) ?? "") : n.text;
      if (text) add("user", [{ type: "text", text }]);
    }
  };
  for (const entry of view.entries) {
    if (entry.seq < cut) continue;
    notesBefore(entry.seq);
    const dropped = state.dropped.has(entry.id) && !view.pins.has(entry.id);
    if (entry.kind === "user") {
      add("user", [{ type: "text", text: dropped ? "[A message from the person was dropped from context by them.]" : entry.text }]);
      if (!dropped && entry.attachments) add("user", attachmentParts?.(entry.attachments) ?? []);
    } else if (entry.kind === "assistant") {
      add("assistant", assistantParts(entry, dropped, replayModelId));
      // A continuation is a request-local instruction, never attributed to the person or stored as their message.
      if (isCut(entry.stopReason) && !dropped) {
        add("user", [{ type: "text", text: continuationNote(entry.stopReason, !!progressKey(visibleText(entry))) }]);
      }
    } else if (entry.callId.startsWith("session-test-") && entry.tool === "start_session") {
      // The person's test request dispatched directly, without an assistant tool call to pair with this result.
      add("user", [{ type: "text", text: renderResult(entry, view, state, originOf) }]);
    } else {
      add("user", [{ type: "tool_result", toolCallId: entry.callId, content: renderResult(entry, view, state, originOf), isError: !entry.ok }]);
    }
  }
  notesBefore(Number.POSITIVE_INFINITY);
  if (reminder) {
    const last = messages.at(-1);
    if (last && last.role === "user") last.content.push({ type: "text", text: reminder });
    else messages.push({ role: "user", content: [{ type: "text", text: reminder }] });
  }
  return messages;
}

// ─── Summaries (deterministic, from the log) ───────────────────────────────────────────────────────────────────

const oneLine = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function summaryLines(entry: Entry): string[] {
  switch (entry.kind) {
    case "user":
      return [`- The person wrote: ${oneLine(entry.text, 400)}`];
    case "assistant": {
      const text = entry.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join(" ");
      return [
        ...(text ? [`- The model said: ${oneLine(text, 240)}`] : []),
        ...toolCalls(entry).map((c) => `  - called ${c.name}(${oneLine(canonical(c.input), 160)})`),
      ];
    }
    case "result":
      return [`    → ${entry.tool} ${entry.ok ? "ok" : "failed"} (call ${entry.callId}): ${oneLine(entry.output, 140)}`];
  }
}

const TASK = "The task: ";
const OMITTED = "- (older steps omitted to save room; the whole session is in the log)";

/**
 * The summary of entries, folded into the previous summary. The first thing the person asked is kept at the top
 * whatever the length; when over the limit, the oldest lines after it go first.
 */
export function summarise(previous: Summary | undefined, entries: readonly Entry[], maxChars: number): string {
  let lines = previous ? previous.text.split("\n") : [];
  if (!previous) {
    const first = entries.find((e) => e.kind === "user");
    if (first) lines.push(`${TASK}${oneLine(first.text, 600)}`);
  }
  for (const e of entries) lines.push(...summaryLines(e));
  const head = lines[0]?.startsWith(TASK) ? [lines[0]] : [];
  let body = (head.length > 0 ? lines.slice(1) : lines).filter((l) => l !== OMITTED);
  const size = (b: string[]): number => [...head, OMITTED, ...b].join("\n").length;
  let cutSome = previous?.text.includes(OMITTED) ?? false;
  while (body.length > 0 && size(body) > maxChars) {
    body = body.slice(1);
    cutSome = true;
  }
  lines = [...head, ...(cutSome ? [OMITTED] : []), ...body];
  return lines.join("\n");
}

// ─── Planning a compaction ─────────────────────────────────────────────────────────────────────────────────────

export interface CompactionPlan {
  events: NewEvent[];
  tokensBefore: number;
  tokensAfter: number;
  /** Still over the budget after every step: the pinned items alone do not fit (the turn stops, plainly). */
  full: boolean;
}

/**
 * Decide what to drop or summarise before a request, measuring each candidate with `measure` (the estimate of the
 * whole request built with that state). Pure: the loop writes the returned events, then builds the request from the
 * view they produce.
 */
export function planCompaction(view: SessionView, limits: ContextLimits, measure: (state: CompactionState) => number, newId: () => string): CompactionPlan {
  let state: CompactionState = { summary: view.summary, dropped: new Set(view.dropped) };
  const tokensBefore = measure(state);
  if (tokensBefore <= limits.budget) return { events: [], tokensBefore, tokensAfter: tokensBefore, full: false };
  const target = Math.floor(limits.budget * limits.lowWater);
  const events: NewEvent[] = [];
  let tokens = tokensBefore;

  const cut = state.summary?.coversBeforeSeq ?? 0;
  const visible = view.entries.filter((e) => e.seq >= cut);
  const assistants = visible.filter((e) => e.kind === "assistant");
  const recentFrom = assistants.length > limits.keepRecent ? (assistants[assistants.length - limits.keepRecent] as Entry).seq : (visible[0]?.seq ?? 0);

  // 1. Drop stale tool results.
  const stale = visible.filter((e) => e.kind === "result" && e.seq < recentFrom && !view.pins.has(e.id) && !state.dropped.has(e.id) && e.output.length > limits.staleMinChars).map((e) => e.id);
  if (stale.length > 0) {
    const next: CompactionState = { summary: state.summary, dropped: new Set([...state.dropped, ...stale]) };
    const after = measure(next);
    events.push({ type: "context.compacted", payload: { step: "drop_stale", dropped: stale, summarised: [], tokensBefore: tokens, tokensAfter: after } });
    state = next;
    tokens = after;
  }
  if (tokens <= target) return { events, tokensBefore, tokensAfter: tokens, full: false };

  // 2. Summarise the oldest part: the smallest cut that reaches the target, else the smallest within the budget,
  //    else the largest possible (keeping the last model message and what follows it).
  const lastAssistant = assistants.at(-1);
  const cuts = visible.filter((e, i) => i > 0 && (e.kind === "assistant" || e.kind === "user") && lastAssistant !== undefined && e.seq <= lastAssistant.seq).map((e) => e.seq);
  if (cuts.length > 0) {
    const id = `s:${newId()}`;
    const candidate = (c: number, maxChars = limits.summaryMaxChars): { state: CompactionState; ids: string[]; text: string } => {
      const covered = visible.filter((e) => e.seq < c);
      const text = summarise(state.summary, covered, maxChars);
      return { state: { summary: { id, text, coversBeforeSeq: c }, dropped: state.dropped }, ids: [...(state.summary ? [state.summary.id] : []), ...covered.map((e) => e.id)], text };
    };
    let chosen: ReturnType<typeof candidate> | undefined;
    let chosenTokens = Number.POSITIVE_INFINITY;
    let withinBudget: { c: ReturnType<typeof candidate>; t: number } | undefined;
    for (const c of cuts) {
      const cand = candidate(c);
      const t = measure(cand.state);
      if (t <= target) {
        chosen = cand;
        chosenTokens = t;
        break;
      }
      if (!withinBudget && t <= limits.budget) withinBudget = { c: cand, t };
      chosen = cand;
      chosenTokens = t;
    }
    if (chosenTokens > target && withinBudget) {
      chosen = withinBudget.c;
      chosenTokens = withinBudget.t;
    }
    // Even the deepest cut is over the budget: shorten the summary (oldest lines first) before giving up.
    const deepest = cuts.at(-1) as number;
    for (let max = Math.floor(limits.summaryMaxChars / 2); chosenTokens > limits.budget && max >= 75; max = Math.floor(max / 2)) {
      const cand = candidate(deepest, max);
      const t = measure(cand.state);
      if (t < chosenTokens) {
        chosen = cand;
        chosenTokens = t;
      }
    }
    if (chosen) {
      events.push({ type: "context.compacted", payload: { step: "summarise", dropped: [], summarised: chosen.ids.slice(0, 1000), tokensBefore: tokens, tokensAfter: chosenTokens, summary: chosen.text, summaryItemId: id } });
      tokens = chosenTokens;
      state = chosen.state;
    }
  }
  // A single recent tool result can still be too large. Preserve the call/result pair and a
  // resumption offset in the log, rather than silently dropping the result or its source.
  if (tokens > limits.budget) {
    for (const entry of visible) {
      if (entry.kind !== "result" || entry.seq < (state.summary?.coversBeforeSeq ?? 0) || view.pins.has(entry.id) || state.dropped.has(entry.id)) continue;
      const shown = Math.min(entry.output.length, view.trims.get(entry.callId) ?? entry.output.length);
      if (shown <= 512) continue;
      const shownChars = 512;
      events.push({ type: "context.trimmed", payload: { itemId: entry.id, callId: entry.callId, shownChars, totalChars: entry.output.length } });
      state = { ...state, trims: new Map(state.trims).set(entry.callId, shownChars) };
      tokens = measure(state);
      if (tokens <= limits.budget) break;
    }
  }
  return { events, tokensBefore, tokensAfter: tokens, full: tokens > limits.budget };
}

// ─── Addressable items (for the interface, P7) ─────────────────────────────────────────────────────────────────

export interface ContextItem {
  id: string;
  kind: "user" | "assistant" | "result" | "summary";
  tokens: number;
  pinned: boolean;
  state: "in" | "trimmed" | "dropped" | "summarised";
}

export function contextItems(view: SessionView, originOf: OriginOf): ContextItem[] {
  const state = currentState(view);
  const cut = state.summary?.coversBeforeSeq ?? 0;
  const items: ContextItem[] = [];
  if (state.summary) items.push({ id: state.summary.id, kind: "summary", tokens: estimateTokens(state.summary.text), pinned: false, state: "in" });
  for (const e of view.entries) {
    const pinned = view.pins.has(e.id);
    const text = e.kind === "user" ? e.text : e.kind === "assistant" ? JSON.stringify(e.content) : renderResult(e, view, state, originOf);
    const s: ContextItem["state"] = e.seq < cut && !pinned ? "summarised" : state.dropped.has(e.id) && !pinned ? "dropped" : e.kind === "result" && view.trims.has(e.callId) ? "trimmed" : "in";
    items.push({ id: e.id, kind: e.kind, tokens: estimateTokens(text), pinned, state: s });
  }
  return items;
}
