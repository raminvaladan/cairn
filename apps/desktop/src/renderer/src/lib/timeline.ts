/**
 * The session as the screen shows it (brief §6.2 principle 4: a timeline, not a scroll), projected from its event log
 * and nothing else. Pure and incremental: `apply` takes events in order, one at a time, and replaces only the rows they
 * touch with new objects, so a memoised row re-renders only when its own data changed (and 5,000 events project in
 * one pass). Events already applied are skipped by `seq`, and a gap is reported, so the stream and a full read can
 * overlap safely.
 *
 * Types only from @cairn/protocol: the renderer bundles no schema library for this.
 */
import type { StoredEvent } from "@cairn/protocol";

export type StepStatus = "waiting" | "running" | "done" | "failed";
export type Risk = "low" | "medium" | "high";
export type Tone = "neutral" | "info" | "warning" | "danger" | "success";

interface RowBase {
  /** Stable key: never reused for another row. */
  id: string;
  /** The first event of the row. */
  seq: number;
  /** The last event that touched the row: "rewind to here" restores files to just after it. */
  lastSeq: number;
  /** Wall clock of the first event, ms. */
  at: number;
}

export interface UserRow extends RowBase {
  kind: "user";
  text: string;
}

export interface AssistantRow extends RowBase {
  kind: "assistant";
  text: string;
  streaming: boolean;
  /** The person stopped it while it streamed. */
  cut: boolean;
  modelId: string;
}

export interface ThinkingRow extends RowBase {
  kind: "thinking";
  text: string;
  streaming: boolean;
  endAt: number;
}

export interface PermissionView {
  sentence: string;
  detail: string;
  risk: Risk;
  decision?: "allow" | "deny";
  by?: "user" | "rule" | "mode";
  remember?: boolean;
}

export interface ToolRow extends RowBase {
  kind: "tool";
  callId: string;
  tool: string;
  input: Record<string, unknown>;
  state: StepStatus;
  startedAt?: number;
  durationMs?: number;
  /** Live output while it runs (deltas), then the recorded output. Display-capped. */
  output: string;
  outputRef?: string;
  exitCode?: number;
  code?: string;
  permission?: PermissionView;
  refused?: { guard: "confinement" | "destructive"; reason: string };
  question?: { question: string; options: string[]; answer?: string; by?: "user" | "cancelled" };
  files: { path: string; added: number; removed: number }[];
}

export interface NoticeRow extends RowBase {
  kind: "notice";
  icon: "model" | "auto" | "mode" | "rewind" | "stopped" | "cancelled" | "failed" | "retry" | "resumed" | "compacted";
  tone: Tone;
  text: string;
  detail?: string;
  /** The model a switch went to (its row id), for the screen to name. */
  modelId?: string;
}

export type Row = UserRow | AssistantRow | ThinkingRow | ToolRow | NoticeRow;

export interface TaskView {
  id: string;
  text: string;
  state: "pending" | "in_progress" | "completed";
  startedAt?: number;
  endedAt?: number;
}

export interface Usage {
  cost: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  requests: number;
  /** Some cost was estimated (a price assumed), so it is shown with "≈". */
  estimated: boolean;
}

export interface TurnStat {
  steps: number;
  durationMs: number;
  cost: number;
  tokensOut: number;
}

/** Tools whose calls are not rows: the task list shows under the latest message instead (brief §6.3). */
const HIDDEN_TOOLS = new Set(["task_list"]);
/** Most characters of a command's live output kept on screen; the whole output is a click away (read_output). */
export const OUTPUT_DISPLAY_CHARS = 200_000;

export class Timeline {
  rows: Row[] = [];
  lastSeq = -1;
  /** A later event arrived before an earlier one: the caller reads the log again. */
  gap = false;
  /** Bumped on every applied event: a cheap change signal. */
  version = 0;
  title = "";
  folders: string[] = [];
  mode = "manual";
  modelId = "";
  createdAt = 0;
  tasks: TaskView[] = [];
  usage: Usage = { cost: 0, tokensIn: 0, tokensOut: 0, tokensCached: 0, requests: 0, estimated: false };
  openTurn: { turnId: string; startedAt: number; steps: number; cost: number; tokensOut: number } | undefined;
  lastTurnEnd: { reason: string; detail?: string } | undefined;
  turns: TurnStat[] = [];
  /** The call waiting on the person, if any. */
  waiting: { callId: string; kind: "permission" | "question" } | undefined;
  /** The message streaming now, for live speed: when its first piece arrived and how many characters so far. */
  streaming: { id: string; firstAt: number; lastAt: number; chars: number } | undefined;
  /** Tokens per second of the last finished model message (characters ÷ 4 over its streaming time; an estimate). */
  lastSpeed: number | undefined;
  /** The last switch the app made itself (brief §6.4's chip). */
  autoSwitch: { to: string; reason: string; seq: number } | undefined;

  readonly #index = new Map<string, number>();
  readonly #stepToCall = new Map<string, string>();
  readonly #hiddenCalls = new Set<string>();

  /** True while `applyAll` runs: rows are changed in place and the array is copied once at the end. */
  #batch = false;

  static from(events: readonly StoredEvent[]): Timeline {
    const t = new Timeline();
    t.applyAll(events);
    return t;
  }

  /** Applies many events with one copy of the rows array (a full read, a stream batch). Returns how many applied. */
  applyAll(events: readonly StoredEvent[]): number {
    // One copy up front, so the array a previous render holds is never changed under it; then in place.
    const before = this.rows;
    this.rows = this.rows.slice();
    this.#batch = true;
    let n = 0;
    try {
      for (const e of events) if (this.apply(e)) n++;
    } finally {
      this.#batch = false;
    }
    if (n === 0) this.rows = before;
    return n;
  }

  /** Applies one event. False when it was already applied (or arrived after a gap, which sets `gap`). */
  apply(e: StoredEvent): boolean {
    if (e.seq <= this.lastSeq) return false;
    if (e.seq !== this.lastSeq + 1) {
      this.gap = true;
      return false;
    }
    this.lastSeq = e.seq;
    this.version++;
    const at = Date.parse(e.ts);
    switch (e.type) {
      case "session.created":
        this.title = e.payload.title;
        this.folders = e.payload.folders;
        this.mode = e.payload.mode;
        this.modelId = e.payload.modelId;
        this.createdAt = at;
        return true;
      case "turn.started":
        this.openTurn = { turnId: e.turnId ?? e.id, startedAt: at, steps: 0, cost: 0, tokensOut: 0 };
        this.lastTurnEnd = undefined;
        return true;
      case "turn.ended": {
        const turn = this.openTurn;
        if (turn) this.turns.push({ steps: e.payload.steps, durationMs: Math.max(0, at - turn.startedAt), cost: turn.cost, tokensOut: turn.tokensOut });
        this.openTurn = undefined;
        this.waiting = undefined;
        this.lastTurnEnd = { reason: e.payload.reason, ...(e.payload.detail ? { detail: e.payload.detail } : {}) };
        this.#endStreaming(at);
        // A turn that simply finished needs no row; any other ending says why, in the engine's own words.
        if (e.payload.reason === "cancelled") this.#notice(e, at, "cancelled", "neutral", "Stopped by you.", undefined);
        else if (e.payload.reason === "error") this.#notice(e, at, "failed", "danger", "The turn stopped on an error.", e.payload.detail);
        else if (e.payload.reason !== "stop") this.#notice(e, at, "stopped", "warning", STOP_WORDS[e.payload.reason] ?? "The turn stopped.", e.payload.detail);
        return true;
      }
      case "message.user":
        this.#push({ kind: "user", id: `u:${e.id}`, seq: e.seq, lastSeq: e.seq, at, text: e.payload.text });
        return true;
      case "message.model.delta": {
        const id = `a:${e.stepId ?? e.id}`;
        const row = this.#get<AssistantRow>(id);
        if (row) this.#set({ ...row, text: row.text + e.payload.text, lastSeq: e.seq });
        else this.#push({ kind: "assistant", id, seq: e.seq, lastSeq: e.seq, at, text: e.payload.text, streaming: true, cut: false, modelId: e.payload.modelId });
        const s = this.streaming && this.streaming.id === id ? this.streaming : { id, firstAt: at, lastAt: at, chars: 0 };
        this.streaming = { ...s, lastAt: at, chars: s.chars + e.payload.text.length };
        return true;
      }
      case "thinking.delta": {
        const id = `t:${e.stepId ?? e.id}`;
        const row = this.#get<ThinkingRow>(id);
        if (row) this.#set({ ...row, text: row.text + e.payload.text, endAt: at, lastSeq: e.seq });
        else this.#push({ kind: "thinking", id, seq: e.seq, lastSeq: e.seq, at, text: e.payload.redacted ? "" : e.payload.text, streaming: true, endAt: at });
        return true;
      }
      case "message.model.completed": {
        const id = `a:${e.payload.messageId}`;
        const text = (e.payload.content ?? []).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
        const row = this.#get<AssistantRow>(id);
        if (row) {
          if (text.trim() === "") this.#remove(id);
          else this.#set({ ...row, text, streaming: false, cut: e.payload.stopReason === "cancelled", lastSeq: e.seq });
        } else if (text.trim() !== "") {
          this.#push({ kind: "assistant", id, seq: e.seq, lastSeq: e.seq, at, text, streaming: false, cut: e.payload.stopReason === "cancelled", modelId: e.payload.modelId });
        }
        const thinking = this.#get<ThinkingRow>(`t:${e.payload.messageId}`);
        if (thinking) this.#set({ ...thinking, streaming: false, endAt: at, lastSeq: e.seq });
        if (this.openTurn) this.openTurn.steps++;
        this.#endStreaming(at);
        return true;
      }
      case "message.model.abandoned": {
        this.#remove(`a:${e.payload.messageId}`);
        this.#remove(`t:${e.payload.messageId}`);
        if (this.streaming?.id === `a:${e.payload.messageId}`) this.streaming = undefined;
        return true;
      }
      case "tool.call.requested": {
        if (e.stepId) this.#stepToCall.set(e.stepId, e.payload.callId);
        if (HIDDEN_TOOLS.has(e.payload.tool)) {
          this.#hiddenCalls.add(e.payload.callId);
          return true;
        }
        const input = typeof e.payload.input === "object" && e.payload.input !== null ? (e.payload.input as Record<string, unknown>) : {};
        this.#push({ kind: "tool", id: `c:${e.payload.callId}`, seq: e.seq, lastSeq: e.seq, at, callId: e.payload.callId, tool: e.payload.tool, input, state: "waiting", output: "", files: [] });
        return true;
      }
      case "permission.asked":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, permission: { sentence: e.payload.sentence, detail: e.payload.detail, risk: e.payload.risk } }));
        this.waiting = { callId: e.payload.callId, kind: "permission" };
        return true;
      case "permission.answered":
        this.#call(e.payload.callId, e.seq, (r) => ({
          ...r,
          permission: { ...(r.permission ?? { sentence: "", detail: "", risk: "low" as Risk }), decision: e.payload.decision, by: e.payload.by, remember: e.payload.remember },
        }));
        if (this.waiting?.callId === e.payload.callId) this.waiting = undefined;
        return true;
      case "question.asked":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, question: { question: e.payload.question, options: e.payload.options } }));
        this.waiting = { callId: e.payload.callId, kind: "question" };
        return true;
      case "question.answered":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, ...(r.question ? { question: { ...r.question, answer: e.payload.text, by: e.payload.by } } : {}) }));
        if (this.waiting?.callId === e.payload.callId) this.waiting = undefined;
        return true;
      case "guard.refused":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, refused: { guard: e.payload.guard, reason: e.payload.reason } }));
        return true;
      case "tool.started":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, state: "running", startedAt: at }));
        return true;
      case "tool.output.delta":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, output: tail(r.output + e.payload.text) }));
        return true;
      case "tool.result":
        this.#call(e.payload.callId, e.seq, (r) => ({
          ...r,
          state: e.payload.ok ? "done" : "failed",
          durationMs: e.payload.durationMs,
          // A command's live output is usually longer than the event's capped copy: keep whichever shows more.
          output: e.payload.outputRef && r.output.length > e.payload.output.length ? r.output : tail(e.payload.output),
          ...(e.payload.outputRef ? { outputRef: e.payload.outputRef } : {}),
          ...(e.payload.exitCode !== undefined ? { exitCode: e.payload.exitCode } : {}),
          ...(e.payload.code ? { code: e.payload.code } : {}),
        }));
        if (this.waiting?.callId === e.payload.callId) this.waiting = undefined;
        return true;
      case "file.changed": {
        const callId = this.#stepToCall.get(e.stepId ?? "");
        if (callId) this.#call(callId, e.seq, (r) => ({ ...r, files: [...r.files, { path: e.payload.path, added: e.payload.added, removed: e.payload.removed }] }));
        return true;
      }
      case "tasklist.changed": {
        const before = new Map(this.tasks.map((t) => [t.id, t]));
        this.tasks = e.payload.items.map((item) => {
          const old = before.get(item.id);
          const startedAt = old?.startedAt ?? (item.state !== "pending" ? at : undefined);
          const endedAt = item.state === "completed" ? (old?.endedAt ?? at) : undefined;
          return { id: item.id, text: item.text, state: item.state, ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}) };
        });
        return true;
      }
      case "usage.recorded": {
        const u = this.usage;
        this.usage = {
          cost: u.cost + e.payload.cost,
          tokensIn: u.tokensIn + e.payload.tokensIn,
          tokensOut: u.tokensOut + e.payload.tokensOut,
          tokensCached: u.tokensCached + e.payload.tokensCached,
          requests: u.requests + 1,
          estimated: u.estimated || e.payload.estimated,
        };
        if (this.openTurn) {
          this.openTurn.cost += e.payload.cost;
          this.openTurn.tokensOut += e.payload.tokensOut;
        }
        return true;
      }
      case "model.switched":
        this.modelId = e.payload.to;
        if (e.payload.by === "user") this.#notice(e, at, "model", "neutral", "Model switched by you. The conversation is kept.", undefined, { to: e.payload.to });
        else {
          this.autoSwitch = { to: e.payload.to, reason: e.payload.reason, seq: e.seq };
          this.#notice(e, at, "auto", "info", e.payload.by === "fallback" ? "Cairn moved to another model after a failure." : "Cairn chose the model.", e.payload.reason, { to: e.payload.to });
        }
        return true;
      case "mode.changed":
        this.mode = e.payload.to;
        this.#notice(e, at, "mode", "neutral", `Mode changed from ${MODE_NAMES[e.payload.from] ?? e.payload.from} to ${MODE_NAMES[e.payload.to] ?? e.payload.to}.`, undefined);
        return true;
      case "rewind.applied": {
        const paths = e.payload.restored.map((r) => r.path);
        this.#notice(
          e,
          at,
          "rewind",
          "info",
          paths.length === 0 ? "Rewound: no file had changed after that step." : paths.length === 1 ? "Rewound 1 file to how it was at that step." : `Rewound ${paths.length} files to how they were at that step.`,
          paths.length > 0 ? paths.join("\n") : undefined,
        );
        return true;
      }
      case "error":
        if (e.payload.retryable) this.#notice(e, at, "retry", "warning", "The model call failed; trying again.", e.payload.message);
        return true;
      case "session.resumed":
        if (e.payload.reason === "crash") this.#notice(e, at, "resumed", "neutral", "Cairn stopped while this was running; it picked up where the log ends.", undefined);
        return true;
      case "context.compacted":
        if (e.payload.step === "summarise") this.#notice(e, at, "compacted", "neutral", "Earlier turns were summarised to keep within the model's context.", undefined);
        return true;
      default:
        return true;
    }
  }

  /** Tasks in the order given, with the one in progress. */
  get currentTask(): TaskView | undefined {
    return this.tasks.find((t) => t.state === "in_progress");
  }

  #notice(e: StoredEvent, at: number, icon: NoticeRow["icon"], tone: Tone, text: string, detail: string | undefined, extra: { to?: string } = {}): void {
    this.#push({ kind: "notice", id: `n:${e.id}`, seq: e.seq, lastSeq: e.seq, at, icon, tone, text, ...(detail ? { detail } : {}), ...(extra.to ? { modelId: extra.to } : {}) });
  }

  #endStreaming(at: number): void {
    const s = this.streaming;
    if (!s) return;
    const seconds = Math.max(0.001, (Math.max(at, s.lastAt) - s.firstAt) / 1000);
    if (s.chars >= 40 && seconds >= 0.05) this.lastSpeed = s.chars / 4 / seconds;
    this.streaming = undefined;
  }

  #push(row: Row): void {
    this.#index.set(row.id, this.rows.length);
    if (this.#batch) this.rows.push(row);
    else this.rows = [...this.rows, row];
  }

  #get<T extends Row>(id: string): T | undefined {
    const i = this.#index.get(id);
    return i === undefined ? undefined : (this.rows[i] as T);
  }

  #set(row: Row): void {
    const i = this.#index.get(row.id);
    if (i === undefined) return;
    if (this.#batch) {
      this.rows[i] = row;
      return;
    }
    const next = this.rows.slice();
    next[i] = row;
    this.rows = next;
  }

  #remove(id: string): void {
    const i = this.#index.get(id);
    if (i === undefined) return;
    this.rows = this.rows.filter((_, j) => j !== i);
    this.#index.clear();
    this.rows.forEach((r, j) => this.#index.set(r.id, j));
  }

  #call(callId: string, seq: number, update: (row: ToolRow) => ToolRow): void {
    if (this.#hiddenCalls.has(callId)) return;
    const row = this.#get<ToolRow>(`c:${callId}`);
    if (row) this.#set({ ...update(row), lastSeq: seq });
  }
}

function tail(text: string): string {
  return text.length > OUTPUT_DISPLAY_CHARS ? text.slice(text.length - OUTPUT_DISPLAY_CHARS) : text;
}

export const MODE_NAMES: Record<string, string> = { manual: "Manual", accept_edits: "Accept edits", plan: "Plan", bypass: "Bypass", auto: "Auto" };

const STOP_WORDS: Record<string, string> = {
  step_ceiling: "Stopped at the step limit for one turn.",
  loop_detected: "Stopped: the model was going in circles.",
  context_full: "Stopped: the context is full.",
};

// ─── Words for a tool row (P7): what the step did, in plain words ──────────────────────────────────────────────

const TOOL_TITLES: Record<string, string> = {
  read_file: "Read file",
  list_dir: "List folder",
  glob: "Find files",
  grep: "Search",
  write_file: "Write file",
  edit_file: "Edit file",
  run_command: "Run command",
  fetch_url: "Fetch page",
  ask_user: "Question for you",
  read_output: "Read output",
};

export function toolTitle(row: Pick<ToolRow, "tool">): string {
  return TOOL_TITLES[row.tool] ?? row.tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** A path shown under the session's folder when it is inside it (`src\\app.ts`), else as given. */
export function shortPath(path: string, folders: readonly string[]): string {
  const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  const n = norm(path);
  for (const f of folders) {
    const root = norm(f);
    if (root && n.startsWith(`${root}/`)) return path.slice(f.replace(/[\\/]+$/, "").length + 1);
  }
  return path;
}

/** The one thing a step was about: its path, command, pattern or address. */
export function toolSubject(row: Pick<ToolRow, "input">, folders: readonly string[] = []): string | undefined {
  const i = row.input;
  for (const key of ["command", "path", "pattern", "url", "callId"]) {
    const value = i[key];
    if (typeof value !== "string" || value === "") continue;
    const shown = key === "path" ? shortPath(value, folders) : value;
    return shown.length > 300 ? `${shown.slice(0, 300)}…` : shown;
  }
  if (typeof i["invalidJson"] === "string") return "arguments that were not valid JSON";
  return undefined;
}

/** A step's state with a refusal or a denial counted as failed (never shown as done). */
export function isWrite(row: Pick<ToolRow, "tool">): boolean {
  return row.tool === "write_file" || row.tool === "edit_file";
}

/** "1.2 s", "48 s", "3 min 4 s": a duration as the timeline shows it. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s - m * 60);
  return rest === 0 ? `${m} min` : `${m} min ${rest} s`;
}

/** Cost as the meter shows it: cents below a dollar, never a fake zero for "unknown". */
export function formatCost(usd: number, estimated: boolean): string {
  const approx = estimated ? "≈ " : "";
  if (usd === 0) return `${approx}$0.00`;
  if (usd < 0.01) return `${approx}<$0.01`;
  return `${approx}$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`;
}
