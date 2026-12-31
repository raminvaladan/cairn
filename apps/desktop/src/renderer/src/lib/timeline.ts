/**
 * The session as the screen shows it (brief §6.2 principle 4: a timeline, not a scroll), projected from its event log
 * and nothing else. Pure and incremental: `apply` takes events in order, one at a time, and replaces only the rows they
 * touch with new objects, so a memoised row re-renders only when its own data changed (and 5,000 events project in
 * one pass). Events already applied are skipped by `seq`, and a gap is reported, so the stream and a full read can
 * overlap safely.
 *
 * Types only from @cairn/protocol: the renderer bundles no schema library for this.
 */
import type { AskQuestion, CheckKind, Criterion, EventPayload, GeneratedMedia, Notice, StoredEvent } from "@cairn/protocol";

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
  attachments?: EventPayload<"message.user">["attachments"];
  /** Sent from the queue the person filled earlier, or the "address my comments" request (P8). */
  source?: "queue" | "comments";
  /** Q1 (item 28): sent while the model worked and read at a safe point ("now"), or after stopping its step ("stop"). */
  midwork?: "now" | "stop";
}

/** Q1 (item 32.2): a question card on the timeline, and how it was answered. */
export interface AskRow extends RowBase {
  kind: "ask";
  replacement?: boolean;
  askId: string;
  callId: string;
  title: string;
  questions: AskQuestion[];
  workChoices?: EventPayload<"ask.opened">["workChoices"];
  going: boolean;
  blocks: string[];
  others: number;
  defaultAt?: string;
  answered?: { by: "user" | "default" | "cancelled"; answers: { questionId: string; text: string; option?: number | undefined; skipped?: boolean | undefined }[]; remember: boolean; remembered: number };
}

/** Q1 (item 32.3): an assumption the model made, and what the person changed it to. */
export interface AssumptionRow extends RowBase {
  kind: "assumption";
  assumptionId: string;
  question: string;
  assumed: string;
  reason: string;
  options: string[];
  changedTo?: string;
}

/** Q1 (item 28): a message the person queued, and when it is read. */
export interface QueuedView {
  queueId: string;
  text: string;
  when: "after" | "now" | "stop";
  held?: string;
}

export interface AssistantRow extends RowBase {
  media?: readonly GeneratedMedia[] | undefined;
  kind: "assistant";
  text: string;
  streaming: boolean;
  /** The person stopped it while it streamed. */
  cut: boolean;
  continuation?: "limit" | "connection" | "tool";
  modelId: string;
  /** Learning mode's explanation of the task (P8, principle 8). */
  learning?: boolean;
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
  by?: "user" | "rule" | "mode" | "standing";
  remember?: boolean;
  /** D-P12-01: what happens, what is lost, whether it can be undone, for a destructive entry asked in every mode. */
  consequence?: string;
  /** False when "always allow" is not offered. */
  always?: boolean;
  readFolderScope?: boolean;
}

export interface ToolRow extends RowBase {
  kind: "tool";
  callId: string;
  tool: string;
  input: Record<string, unknown>;
  state: StepStatus;
  startedAt?: number;
  durationMs?: number;
  /** SP1: what this command has taken in this project (the median of its last runs), as Cairn measured it. */
  expectedMs?: number;
  expectedRuns?: number;
  /** Live output while it runs (deltas), then the recorded output. Display-capped. */
  output: string;
  outputRef?: string;
  /** A screenshot the browser pane took for this call (P10). */
  screenshotRef?: string;
  exitCode?: number;
  code?: string;
  permission?: PermissionView;
  refused?: { guard: "confinement" | "destructive" | "mcp_blocked"; reason: string };
  question?: { question: string; options: string[]; answer?: string; by?: "user" | "cancelled" | "default" };
  files: { path: string; added: number; removed: number }[];
  /** P14: a `split_task` call carries the three-way offer and the choice. */
  offer?: { offered: EventPayload<"orchestra.offered">; chosen?: EventPayload<"orchestra.chosen"> };
  /** P14: a `spawn_worker` call carries its child session and, when it ended, how its checks judged it. */
  worker?: { childSessionId: string; title: string; modelId?: string; by?: "standing" | "user"; folders: string[]; workId?: string; workStepId?: string; workAttemptId?: string; report?: EventPayload<"worker.reported"> };
}

/** P14: an orchestrated task's forecast beside its real cost, split by model. */
export interface ResultRow extends RowBase {
  kind: "result";
  result: EventPayload<"orchestra.result">;
}

/** A check the verify loop ran (P8): its command, round, state, counts and the end of its output. */
export interface CheckRow extends RowBase {
  kind: "check";
  checkId: string;
  check: CheckKind;
  command: string;
  round: number;
  state: "running" | "done" | "failed" | "stopped";
  durationMs?: number;
  exitCode?: number;
  counts?: { passed: number; failed: number; skipped: number };
  countsFound?: boolean;
  unit?: "tests" | "errors" | "problems";
  tail?: string;
  stopped?: "cancelled" | "timeout";
  /** SP1: what the check has taken here, how it ran (affected tests, the whole check, the whole suite at the end) and why. */
  expectedMs?: number;
  expectedRuns?: number;
  scope?: "affected" | "whole" | "final" | "criteria";
  /** SP2: a criteria run: the criteria whose named tests it ran, and each test the runner reported by name. */
  criteria?: string[];
  tests?: { name: string; state: "passed" | "failed" | "skipped" }[];
  /** SP2: read from this round's whole test run (its check id): nothing ran again. */
  readFrom?: string;
  affectedFiles?: number;
  scopeWhy?: string;
  /** The command as run (with the stop-at-first-failure flag or as a related run), and why no flag was added. */
  ran?: string;
  bailWhy?: string;
  /** The machine's state when it made timings untrustworthy (on battery, busy). */
  machineWarning?: string;
  /** It failed and stopped at its first failure with this flag: its counts are partial. */
  stoppedEarly?: string;
  /** The first failure's own lines: what the model was given. */
  excerpt?: string;
  bailRerun?: boolean;
  /** SP1 (item 21.6): not run again: green on exactly this version at `at`; `rule` is what the fingerprint covers. */
  notRerun?: { at: string; rule: string };
  fingerprintWhy?: string;
}

/**
 * SP2 (items 15, 22.1): the task's acceptance criteria, "This task is done when…", as they stand (one row per task,
 * replaced each time the model or the person changes them). `wait` is why Cairn holds the work for the person;
 * `callId` is the model's call it answers; `closed` once the task's proof card is written (then read only).
 */
export interface ContractRow extends RowBase {
  estimate?: EventPayload<"criteria.defined">["estimate"];
  kind: "contract";
  criteria: Criterion[];
  by: "model" | "user";
  wait?: string;
  confirmed: boolean;
  callId?: string;
  closed: boolean;
}

/**
 * SP2 (Ramin's answer to SP1's question 3): a check the person marked timing-sensitive, held while the machine guard
 * warns: the warning, whether Cairn asked, the person's answer, and how it was released (by them, or by the machine).
 */
export interface HeldRow extends RowBase {
  kind: "held";
  check: CheckKind;
  command: string;
  warning: string;
  asked: boolean;
  choice?: "wait" | "now";
  released?: { by: "person" | "machine"; waitedMs: number };
}

/** The failing checks sent back to the model (P8). */
export interface FeedbackRow extends RowBase {
  kind: "feedback";
  text: string;
}

/** A task's proof card (P8, principle 1), exactly as the core wrote it from the log. */
export interface ProofRow extends RowBase {
  kind: "proof";
  card: EventPayload<"proof.card">;
}

export interface NoticeRow extends RowBase {
  kind: "notice";
  icon: "model" | "auto" | "fallback" | "mode" | "rewind" | "stopped" | "cancelled" | "failed" | "retry" | "resumed" | "compacted" | "done" | "verify" | "comment" | "revert" | "learning" | "skill" | "architecture" | "orchestra" | "connection" | "queue" | "ask";
  tone: Tone;
  text: string;
  detail?: string;
  /** P14b, the warning rule: what happened, why (a guess named one), what Cairn is doing, what you can do. */
  notice?: Notice;
  /** The model a switch went to (its row id), for the screen to name. */
  modelId?: string;
}

/**
 * P9, UpFork's knowledge in the session (principle 3, provenance): a lesson put in front of the model (with its trust
 * word, why it came, and "Helped" / "Did not help"), what the engine could not do (off, the quota spent, UpFork not
 * reachable), the products offered before a component is built, and a bare-lesson draft for the person to send.
 */
export interface KnowledgeRow extends RowBase {
  kind: "knowledge";
  variant: "lesson" | "state" | "products" | "draft";
  lesson?: EventPayload<"lesson.applied"> & { rated?: { helped: boolean; sent: boolean; words?: string | undefined } };
  lessonTurnId?: string | null;
  state?: EventPayload<"knowledge.checked">;
  products?: EventPayload<"knowledge.products">["products"];
  draft?: EventPayload<"lesson.drafted"> & { outcome?: EventPayload<"lesson.sent">["outcome"]; words?: string; state?: string; number?: string; publish?: boolean };
}

/**
 * M1: what memory did in the session. `used`: "N memories were used" (the card, a task's start, or the model's
 * `recall`), opening to which ones and why each came; `filed`: what the filing step kept at the end of a task.
 */
export interface MemoryRow extends RowBase {
  kind: "memory";
  variant: "used" | "filed";
  recalled?: EventPayload<"memory.recalled">;
  filed?: EventPayload<"memory.filed">;
}

/**
 * M2: what Cairn knew of the project at a task's start. `map`: "Cairn knew the project: N files, M symbols", opening to
 * the map as the model read it; `changed`: "What changed since last time"; `off`: knowing was switched off here.
 */
export interface KnownRow extends RowBase {
  kind: "known";
  variant: "map" | "changed" | "off";
  known: EventPayload<"project.known">;
}

export type Row = UserRow | AssistantRow | ThinkingRow | ToolRow | NoticeRow | CheckRow | FeedbackRow | ProofRow | ResultRow | KnowledgeRow | MemoryRow | KnownRow | ContractRow | HeldRow | AskRow | AssumptionRow;

/** A task as the list shows it: one in progress when its turn is no longer running never finished (P8, defect b). */
export function taskState(task: Pick<TaskView, "state">, running: boolean): "waiting" | "running" | "done" | "unfinished" {
  if (task.state === "completed") return "done";
  if (task.state === "in_progress") return running ? "running" : "unfinished";
  return "waiting";
}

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
  /** L1: requests with no price at all (neither the passport's nor the provider's own `usage.cost`): cost unknown. */
  unpriced?: number;
}

export interface TurnStat {
  steps: number;
  durationMs: number;
  cost: number;
  tokensOut: number;
}

/** Tools whose calls are not rows: the task list shows under the latest message instead (brief §6.3). */
const HIDDEN_TOOLS = new Set(["task_list", "ask_user"]);
/** Q1: events after which the work is moving again (it no longer waits for the person). */
const MOVES = new Set<string>(["tool.started", "message.model.delta", "thinking.delta", "turn.ended", "permission.answered", "question.answered", "check.released", "check.hold.answered", "midwork.delivered"]);
/** Most characters of a command's live output kept on screen; the whole output is a click away (read_output). */
export const OUTPUT_DISPLAY_CHARS = 200_000;

/** A wait's length in plain words: "12 s", "4 min 10 s", "2 h 5 min". */
export function waitedWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export class Timeline {
  rows: Row[] = [];
  lastSeq = -1;
  /** A later event arrived before an earlier one: the caller reads the log again. */
  gap = false;
  /** Bumped on every applied event: a cheap change signal. */
  version = 0;
  title = "";
  folders: string[] = [];
  /** The session's environment: its browser pane is the one the Browser tab shows (P10). */
  environmentId = "";
  mode = "manual";
  modelId = "";
  autoModel = false;
  createdAt = 0;
  tasks: TaskView[] = [];
  usage: Usage = { cost: 0, tokensIn: 0, tokensOut: 0, tokensCached: 0, requests: 0, estimated: false, unpriced: 0 };
  openTurn: { turnId: string; startedAt: number; steps: number; cost: number; tokensOut: number } | undefined;
  lastTurnEndId: string | undefined;
  lastTurnEnd: { reason: string; detail?: string } | undefined;
  desktopPower: EventPayload<"desktop.power"> | undefined;
  retrying = false;
  retry: Pick<EventPayload<"error">, "code" | "retry"> | undefined;
  #activeThinking: string | undefined;
  turns: TurnStat[] = [];
  /** The call waiting on the person, if any. */
  waiting: { callId: string; kind: "permission" | "question" } | undefined;
  /** P14b: the session is waiting for the connection, a different network or a sign-in (since `since`). */
  connection: (EventPayload<"connection.waiting"> & { since: number }) | undefined;
  /** P14b: the four parts of the last model failure that stopped the turn, shown with its row. */
  #stopNotice: Notice | undefined;
  /** The message streaming now, for live speed: when its first piece arrived and how many characters so far. */
  streaming: { id: string; firstAt: number; lastAt: number; chars: number } | undefined;
  /** Tokens per second of the last finished model message (characters ÷ 4 over its streaming time; an estimate). */
  lastSpeed: number | undefined;
  /** The last switch the app made itself (brief §6.4's chip). */
  autoSwitch: { to: string; reason: string; seq: number } | undefined;
  replacement: { to: string; reason: string } | undefined;
  readonly withdrawnModels = new Set<string>();
  /** P8: the session's proof cards, newest last; what defines done now; queued messages; lessons used; the check running now. */
  cards: ProofRow[] = [];
  /** SP2: the latest held timing-sensitive check (its row). */
  held: HeldRow | undefined;
  /** SP2: a check is held now: waiting for the person's choice (`ask`), or for mains and a quiet machine (`wait`). */
  get heldOpen(): "ask" | "wait" | undefined {
    const h = this.held;
    if (!this.openTurn || !h || h.released || h.choice === "now") return undefined;
    return h.choice === "wait" || !h.asked ? "wait" : "ask";
  }
  /** SP2: the contract of the task in hand (its row), or undefined before one is set. */
  contract: ContractRow | undefined;
  timingSuggestionSeq = 0;
  done: { checks: { kind: CheckKind; command: string }[]; by: "cairn" | "user" } | undefined;
  queue: QueuedView[] = [];
  /** Q1: the session's question cards and assumptions (the latest state of each), for the composer, the badge and the away summary. */
  asks: AskRow[] = [];
  assumptions: AssumptionRow[] = [];
  /** Q1 (items 32.8, 26.4): what the work really stopped for, until the work moves again. */
  stoppedFor: { kind: "question" | "permission" | "hold"; text: string; at: number } | undefined;
  /** Q1: the texts of queued messages by id (a message read mid-work is shown as the person's own row). */
  readonly #queued = new Map<string, string>();
  lessons: { lessonNumber: string; seq: number; trigger: string }[] = [];
  /** P9: the session's "knowledge off" mark (its latest task started with UpFork knowledge switched off). */
  knowledgeOff = false;
  /** M1: the session's "Memory off" mark: the latest card was chosen with memory off (here or for the project). */
  memoryOff: "off" | "project_off" | "unavailable" | undefined = undefined;
  checking: CheckRow | undefined;
  /** The seq of the last file change or revert: the Changes tab reads the files again when it moves. */
  fileSeq = -1;
  /** P13: a write was turned away by the architecture gate in this session, and whether it has been decided or skipped since. */
  architecture: { required: boolean; resolved: boolean } = { required: false, resolved: false };
  /** Line comments made since the last turn started: the model reads them in its next request. */
  pendingComments = 0;
  /** P14: the leader's session when this one is a worker. */
  parentSessionId: string | undefined;
  /** P14: the standing permission of the task in hand (granted or taken back), shown above the composer while in force. */
  standing: EventPayload<"orchestra.permission"> | undefined;
  /** The next model reply is learning mode's explanation. */
  #learningNext = false;
  readonly #checkRows = new Map<string, string>();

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
    // Q1: once the work moves again, it no longer waits for the person.
    if (MOVES.has(e.type)) this.stoppedFor = undefined;
    switch (e.type) {
      case "session.created":
        this.title = e.payload.title;
        this.folders = e.payload.folders;
        this.environmentId = e.payload.environmentId;
        this.mode = e.payload.mode;
        this.modelId = e.payload.modelId;
        this.autoModel = e.payload.autoModel ?? false;
        this.createdAt = at;
        this.parentSessionId = e.payload.parentSessionId ?? undefined;
        return true;
      case "turn.started":
        this.#endThinking(at, e.seq);
        this.retrying = false;
        this.openTurn = { turnId: e.turnId ?? e.id, startedAt: at, steps: 0, cost: 0, tokensOut: 0 };
        // A new task (the person's message, a queued one) starts with no contract of its own.
        if (e.payload.trigger !== "check_failed" && e.payload.trigger !== "resume" && e.payload.trigger !== "checks_now") this.contract = undefined;
        this.lastTurnEndId = undefined;
        this.lastTurnEnd = undefined;
        this.pendingComments = 0;
        return true;
      case "desktop.power":
        this.desktopPower = e.payload;
        return true;
      case "turn.ended": {
        this.#endThinking(at, e.seq);
        this.retrying = false;
        const turn = this.openTurn;
        if (turn) this.turns.push({ steps: e.payload.steps, durationMs: Math.max(0, at - turn.startedAt), cost: turn.cost, tokensOut: turn.tokensOut });
        this.openTurn = undefined;
        this.waiting = undefined;
        this.connection = undefined;
        this.checking = undefined;
        this.#learningNext = false;
        this.lastTurnEndId = e.id;
        this.lastTurnEnd = { reason: e.payload.reason, ...(e.payload.detail ? { detail: e.payload.detail } : {}) };
        this.#endStreaming(at);
        // A turn that simply finished needs no row; any other ending says why, in the engine's own words.
        if (e.payload.reason === "cancelled") this.#notice(e, at, "cancelled", "neutral", "Stopped by you.", undefined);
        else if (e.payload.reason === "error" && this.#stopNotice) this.#notice(e, at, "failed", "danger", this.#stopNotice.what, undefined, { notice: this.#stopNotice });
        else if (e.payload.reason === "error") this.#notice(e, at, "failed", "danger", "The turn stopped on an error.", e.payload.detail);
        else if (e.payload.reason !== "stop") this.#notice(e, at, "stopped", "warning", e.payload.reason === "incomplete_plan" ? "Paused with unfinished plan items." : STOP_WORDS[e.payload.reason] ?? "The turn stopped.", e.payload.detail);
        return true;
      }
      case "message.user": {
        const source = e.payload.source;
        if (source === "checks") this.#push({ kind: "feedback", id: `f:${e.id}`, seq: e.seq, lastSeq: e.seq, at, text: e.payload.text });
        else if (source === "learning") {
          this.#learningNext = true;
          this.#notice(e, at, "learning", "info", "Learning mode: Cairn asked the model to explain what it did and why.", undefined);
        } else this.#push({ kind: "user", id: `u:${e.id}`, seq: e.seq, lastSeq: e.seq, at, text: e.payload.text, ...(e.payload.attachments.length ? { attachments: e.payload.attachments } : {}), ...(source === "queue" || source === "comments" ? { source } : {}) });
        return true;
      }
      case "done.defined":
        this.done = { checks: e.payload.checks, by: e.payload.by };
        if (e.payload.checks.length > 0)
          this.#notice(e, at, "done", "neutral", doneWords(e.payload.checks.map((c) => c.kind), e.payload.by), e.payload.checks.map((c) => c.command).join("\n"));
        return true;
      case "criteria.defined": {
        const p = e.payload;
        const prev = this.contract;
        const row: ContractRow = {
          kind: "contract",
          id: prev?.id ?? `c:${e.id}`,
          seq: prev?.seq ?? e.seq,
          lastSeq: e.seq,
          at: prev?.at ?? at,
          criteria: p.criteria,
          estimate: prev?.estimate?.size === "large" ? prev.estimate : p.estimate ?? prev?.estimate,
          by: p.by,
          ...(p.wait ? { wait: p.wait.reason } : prev?.wait ? { wait: prev.wait } : {}),
          confirmed: p.by === "user" || p.confirmed === true || prev?.confirmed === true,
          ...(p.callId ? { callId: p.callId } : prev?.callId ? { callId: prev.callId } : {}),
          closed: false,
        };
        if (prev) this.#set(row);
        else this.#push(row);
        this.contract = row;
        return true;
      }
      case "check.timing.suggested":
        this.timingSuggestionSeq = e.seq;
        return true;
      case "check.started": {
        const p = e.payload;
        const row: CheckRow = {
          kind: "check",
          id: `k:${p.checkId}`,
          seq: e.seq,
          lastSeq: e.seq,
          at,
          checkId: p.checkId,
          check: p.kind,
          command: p.command,
          round: p.round ?? 1,
          state: "running",
          ...(p.expectedMs !== undefined ? { expectedMs: p.expectedMs, expectedRuns: p.expectedRuns ?? 1 } : {}),
          ...(p.scope ? { scope: p.scope } : {}),
          ...(p.criteria ? { criteria: p.criteria } : {}),
          ...(p.readFrom ? { readFrom: p.readFrom } : {}),
          ...(p.affectedFiles !== undefined ? { affectedFiles: p.affectedFiles } : {}),
          ...(p.scopeWhy ? { scopeWhy: p.scopeWhy } : {}),
          ...(p.ran ? { ran: p.ran } : {}),
          ...(p.bailWhy ? { bailWhy: p.bailWhy } : {}),
          ...(p.machine?.warning ? { machineWarning: p.machine.warning } : {}),
          ...(p.fingerprintWhy ? { fingerprintWhy: p.fingerprintWhy } : {}),
        };
        this.#checkRows.set(e.payload.checkId, row.id);
        this.#push(row);
        this.checking = row;
        return true;
      }
      case "check.result": {
        const id = this.#checkRows.get(e.payload.checkId);
        const row = id ? this.#get<CheckRow>(id) : undefined;
        if (row) {
          const p = e.payload;
          const next: CheckRow = {
            ...row,
            lastSeq: e.seq,
            state: p.stopped ? "stopped" : p.ok ? "done" : "failed",
            durationMs: p.durationMs,
            exitCode: p.exitCode,
            counts: p.counts,
            countsFound: p.countsFound ?? true,
            ...(p.unit ? { unit: p.unit } : {}),
            ...(p.tail ? { tail: p.tail } : {}),
            ...(p.stopped ? { stopped: p.stopped } : {}),
            ...(p.stoppedEarly ? { stoppedEarly: p.stoppedEarly } : {}),
            ...(p.excerpt ? { excerpt: p.excerpt } : {}),
            ...(p.bailRerun ? { bailRerun: true } : {}),
            ...(p.notRerun ? { notRerun: p.notRerun } : {}),
            ...(p.tests ? { tests: p.tests } : {}),
          };
          this.#set(next);
        }
        this.checking = undefined;
        return true;
      }
      case "heavy.waiting": {
        // SP1 (item 21.5): this session's heavy job waits for another session's, said with how long is left.
        const p = e.payload;
        const left = p.leftMs !== undefined ? `, about ${formatDuration(p.leftMs)} left` : "";
        this.#notice(e, at, "queue", "info", `Waiting for ${p.holderCommand} in “${p.holderTitle}” to finish${left}, so two heavy jobs do not run together.`, `Next here: ${p.command}`);
        return true;
      }
      case "heavy.acquired":
        this.#notice(e, at, "queue", "neutral", `Waited ${formatDuration(e.payload.waitedMs)} for another session’s heavy job; ${e.payload.command} runs now.`, undefined);
        return true;
      case "check.held": {
        const p = e.payload;
        const row: HeldRow = { kind: "held", id: `h:${e.id}`, seq: e.seq, lastSeq: e.seq, at, check: p.kind, command: p.command, warning: p.warning, asked: p.asked };
        this.#push(row);
        this.held = row;
        return true;
      }
      case "check.hold.answered":
        if (this.held && !this.held.released) {
          this.held = { ...this.held, choice: e.payload.choice, lastSeq: e.seq };
          this.#set(this.held);
        }
        return true;
      case "check.released":
        if (this.held && !this.held.released) {
          this.held = { ...this.held, released: { by: e.payload.by, waitedMs: e.payload.waitedMs }, lastSeq: e.seq };
          this.#set(this.held);
        }
        return true;
      case "checker.reported": {
        // SP2 (22.3): the separate checker's verdict, in plain words; its own session holds what it read.
        const p = e.payload;
        const off = p.verdicts.filter((x) => !x.met);
        if (p.error) this.#notice(e, at, "verify", "warning", `The separate checker could not judge: ${p.error}`, p.why);
        else if (off.length === 0) this.#notice(e, at, "verify", "success", `A separate checker agreed on ${p.verdicts.length === 1 ? "the criterion" : `all ${p.verdicts.length} criteria`}. It worked in a fresh session that saw the criteria, the diff and Cairn's checks, not this conversation.`, p.why);
        else this.#notice(e, at, "verify", "warning", `A separate checker says ${off.length === 1 ? "1 criterion is" : `${off.length} criteria are`} not met (${off.map((x) => x.id).join(", ")}). Its reasons went back to the model.`, off.map((x) => `${x.id}: ${x.reason}`).join("\n"));
        return true;
      }
      case "verify.ended": {
        const p = e.payload;
        const names = listWords(p.failed.map((k) => CHECK_NAMES[k]));
        // P13: no ceiling any more (D-P13-05); an older log's "of 3" still reads as it did.
        const of = p.ceiling ? ` of ${p.ceiling}` : "";
        if (p.outcome === "passed") this.#notice(e, at, "verify", "success", `The checks passed (round ${p.round}${of}).`, undefined);
        else if (p.outcome === "fed_back") this.#notice(e, at, "verify", "warning", `${names} failed: sent back to the model to fix (round ${p.round}${of}${(p.repeats ?? 1) > 1 ? `; the same failure ${p.repeats} rounds in a row` : ""}).`, undefined);
        else if (p.outcome === "no_progress") this.#notice(e, at, "verify", "danger", `${names} failed the same way ${p.repeats ?? p.round} rounds in a row: the verify loop stopped, as nothing moved the failure.`, undefined);
        else if (p.outcome === "ceiling") this.#notice(e, at, "verify", "danger", `${names} still failed after ${p.round} rounds: the verify loop stopped.`, undefined);
        else this.#notice(e, at, "verify", "neutral", "The checks were stopped by you.", undefined);
        return true;
      }
      case "proof.card": {
        const row: ProofRow = { kind: "proof", id: `p:${e.id}`, seq: e.seq, lastSeq: e.seq, at, card: e.payload };
        // SP2: the task is over: its contract row stays as it was, read only.
        if (this.contract && !this.contract.closed) {
          this.contract = { ...this.contract, closed: true, lastSeq: e.seq };
          this.#set(this.contract);
        }
        this.#push(row);
        this.cards = [...this.cards, row];
        return true;
      }
      case "comment.added":
        this.pendingComments++;
        this.#notice(e, at, "comment", "neutral", `You commented on ${e.payload.path}, line ${e.payload.line}. The model reads it in its next request.`, e.payload.text);
        return true;
      case "file.reverted":
        this.fileSeq = e.seq;
        this.#notice(e, at, "revert", "info", e.payload.scope === "file" ? `You reverted ${e.payload.path} to how it was before this session.` : `You reverted one change in ${e.payload.path}.`, undefined);
        return true;
      case "queue.added":
        this.#queued.set(e.payload.queueId, e.payload.text);
        this.queue = [...this.queue, { queueId: e.payload.queueId, text: e.payload.text, when: e.payload.when ?? "after", ...(e.payload.held ? { held: e.payload.held } : {}) }];
        return true;
      case "queue.changed": {
        const i = this.queue.findIndex((q) => q.queueId === e.payload.queueId);
        if (i < 0) return true;
        const was = this.queue[i]!;
        const now: QueuedView = { queueId: was.queueId, text: e.payload.text ?? was.text, when: e.payload.when ?? was.when };
        const held = e.payload.when !== undefined ? e.payload.held : was.held;
        if (held) now.held = held;
        this.#queued.set(now.queueId, now.text);
        const rest = this.queue.filter((_, j) => j !== i);
        const at2 = e.payload.index !== undefined ? Math.min(e.payload.index, rest.length) : i;
        this.queue = [...rest.slice(0, at2), now, ...rest.slice(at2)];
        return true;
      }
      case "queue.removed":
        this.queue = this.queue.filter((q) => q.queueId !== e.payload.queueId);
        return true;
      case "ask.opened": {
        const p = e.payload;
        const row: AskRow = { kind: "ask", id: `k:${p.askId}`, seq: e.seq, lastSeq: e.seq, at, askId: p.askId, callId: p.callId, title: p.title, ...(p.replacementModels ? { replacement: true } : {}), questions: p.questions, ...(p.workChoices ? { workChoices: p.workChoices } : {}), going: p.going, blocks: p.blocks, others: p.others, ...(p.defaultAt ? { defaultAt: p.defaultAt } : {}) };
        this.#push(row);
        this.asks = [...this.asks, row];
        return true;
      }
      case "ask.answered": {
        const old = this.asks.find((a) => a.askId === e.payload.askId);
        if (!old) return true;
        const row: AskRow = { ...old, lastSeq: e.seq, answered: { by: e.payload.by, answers: e.payload.answers, remember: e.payload.remember, remembered: e.payload.memoryIds?.length ?? 0 } };
        this.asks = this.asks.map((a) => (a.askId === row.askId ? row : a));
        this.#set(row);
        this.stoppedFor = undefined;
        return true;
      }
      case "ask.gated":
        if (e.payload.gate === "answered_before")
          this.#notice(e, at, "ask", "info", `Not asked: you answered this before${e.payload.answeredOn ? ` (${e.payload.answeredOn})` : ""}. “${e.payload.question}” → ${e.payload.text}`, "Kept in this project's memory; edit or delete it on the Memory page. A remembered answer never gives a permission.");
        else this.#notice(e, at, "ask", "neutral", `Not asked yet: the project's own files can answer “${e.payload.question}”, so Cairn asked the model to look first.`, e.payload.text);
        return true;
      case "assumption.made": {
        const p = e.payload;
        const row: AssumptionRow = { kind: "assumption", id: `m:${p.assumptionId}`, seq: e.seq, lastSeq: e.seq, at, assumptionId: p.assumptionId, question: p.question, assumed: p.assumed, reason: p.reason, options: p.options };
        this.#push(row);
        this.assumptions = [...this.assumptions, row];
        return true;
      }
      case "assumption.changed": {
        const old = this.assumptions.find((a) => a.assumptionId === e.payload.assumptionId);
        if (!old) return true;
        const row: AssumptionRow = { ...old, lastSeq: e.seq, changedTo: e.payload.to };
        this.assumptions = this.assumptions.map((a) => (a.assumptionId === row.assumptionId ? row : a));
        this.#set(row);
        return true;
      }
      case "midwork.delivered":
        if (e.payload.what === "message") {
          const text = e.payload.ids.map((id) => this.#queued.get(id) ?? "").filter(Boolean).join("\n\n");
          this.#push({ kind: "user", id: `u:${e.id}`, seq: e.seq, lastSeq: e.seq, at, text: text || "(your message)", midwork: e.payload.stopped ? "stop" : "now" });
        } else if (e.payload.what === "answer") this.#notice(e, at, "ask", "neutral", "Your answer reached the model between two steps.", undefined);
        else this.#notice(e, at, "ask", "neutral", "The model was told your change, and redoes only what depended on it.", undefined);
        return true;
      case "work.waiting":
        this.stoppedFor = { kind: e.payload.kind, text: e.payload.text, at };
        return true;
      case "skill.loaded":
        this.#notice(e, at, "skill", "neutral", e.payload.how === "loaded" ? `The model loaded the skill ${e.payload.skillId}.` : `The skill ${e.payload.skillId} was given to the model: it matches the task.`, `From ${e.payload.source}. A skill is text only: it cannot change permissions.`);
        return true;
      case "architecture.required":
        if (!this.architecture.required || this.architecture.resolved) this.#notice(e, at, "architecture", "warning", "Writing is closed until the architecture is decided: this project is new and empty.", undefined);
        this.architecture = { required: true, resolved: this.architecture.resolved };
        return true;
      case "architecture.answered":
        this.#notice(e, at, "architecture", "neutral", `You answered the ${e.payload.answers.length} architecture questions.`, undefined);
        return true;
      case "architecture.proposed":
        if (e.payload.accepted) this.#notice(e, at, "architecture", "neutral", `${e.payload.modelId} compared ${e.payload.options.length} candidate stacks and prefers ${e.payload.preferred ?? "none"}.`, undefined);
        else this.#notice(e, at, "architecture", "warning", "A comparison was turned away.", e.payload.reason);
        return true;
      case "architecture.challenged":
        this.#notice(e, at, "architecture", "neutral", `A separate pass attacked ${e.payload.target}.`, undefined);
        return true;
      case "architecture.decided":
        this.architecture = { required: this.architecture.required, resolved: true };
        if (e.payload.outcome === "decided") this.#notice(e, at, "architecture", "success", `Architecture decided: ${e.payload.chosen ?? ""}. Written to ${e.payload.path ?? "docs/DECISIONS.md"}; writing is open.`, undefined);
        else this.#notice(e, at, "architecture", "neutral", "You skipped the architecture decision and will choose the stack yourself: writing is open.", undefined);
        return true;
      case "orchestra.offered":
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, offer: { offered: e.payload } }));
        return true;
      case "orchestra.chosen":
        this.#call(e.payload.callId, e.seq, (r) => (r.offer ? { ...r, offer: { ...r.offer, chosen: e.payload } } : r));
        return true;
      case "orchestra.permission":
        this.standing = e.payload;
        if (e.payload.state === "granted") this.#notice(e, at, "orchestra", "info", e.payload.by === "user" ? "You gave standing permission: the leader starts this task's workers without asking again." : "Automatic: the leader starts this task's workers without asking again.", e.payload.covers);
        else this.#notice(e, at, "orchestra", "neutral", "You took the standing permission back: running workers go on, and the next worker asks first.", undefined);
        return true;
      case "worker.spawned":
        this.#call(e.payload.callId ?? "", e.seq, (r) => ({ ...r, worker: { childSessionId: e.payload.childSessionId, title: e.payload.title ?? "Worker", ...(e.payload.modelId ? { modelId: e.payload.modelId } : {}), ...(e.payload.by ? { by: e.payload.by } : {}), folders: e.payload.folders ?? [], ...(e.payload.workId ? { workId: e.payload.workId } : {}), ...(e.payload.workStepId ? { workStepId: e.payload.workStepId } : {}), ...(e.payload.workAttemptId ? { workAttemptId: e.payload.workAttemptId } : {}) } }));
        return true;
      case "worker.reported":
        this.#call(e.payload.callId ?? "", e.seq, (r) => (r.worker ? { ...r, worker: { ...r.worker, report: e.payload } } : r));
        return true;
      case "orchestra.result":
        this.#push({ kind: "result", id: `o:${e.id}`, seq: e.seq, lastSeq: e.seq, at, result: e.payload });
        return true;
      case "lesson.applied":
        this.lessons = [...this.lessons, { lessonNumber: e.payload.lessonNumber, seq: e.seq, trigger: e.payload.trigger }];
        this.#push({ kind: "knowledge", variant: "lesson", id: `l:${e.payload.lessonNumber}`, seq: e.seq, lastSeq: e.seq, at, lesson: e.payload, lessonTurnId: e.turnId });
        return true;
      case "lesson.rated": {
        const row = this.#get<KnowledgeRow>(`l:${e.payload.lessonNumber}`);
        if (row?.lesson) this.#set({ ...row, lastSeq: e.seq, lesson: { ...row.lesson, rated: { helped: e.payload.helped, sent: e.payload.sent === true, words: e.payload.words } } });
        return true;
      }
      case "knowledge.checked":
        if (e.payload.trigger === "preflight") this.knowledgeOff = e.payload.outcome === "skipped" && (e.payload.state === "off" || e.payload.state === "project_off");
        if (e.payload.outcome === "skipped" && e.payload.state && e.payload.state !== "signed_out") this.#push({ kind: "knowledge", variant: "state", id: `k:${e.id}`, seq: e.seq, lastSeq: e.seq, at, state: e.payload });
        return true;
      case "memory.recalled":
        if (e.payload.kind === "card") this.memoryOff = e.payload.off;
        if (e.payload.items.length > 0 || (e.payload.stale ?? 0) > 0) this.#push({ kind: "memory", variant: "used", id: `m:${e.id}`, seq: e.seq, lastSeq: e.seq, at, recalled: e.payload });
        return true;
      case "project.known":
        if (e.payload.off) this.#push({ kind: "known", variant: "off", id: `ko:${e.id}`, seq: e.seq, lastSeq: e.seq, at, known: e.payload });
        else {
          this.#push({ kind: "known", variant: "map", id: `km:${e.id}`, seq: e.seq, lastSeq: e.seq, at, known: e.payload });
          if (e.payload.changed) this.#push({ kind: "known", variant: "changed", id: `kc:${e.id}`, seq: e.seq, lastSeq: e.seq, at, known: e.payload });
        }
        return true;
      case "memory.filed":
        if (e.payload.filed.length > 0 || e.payload.skippedSecret > 0) this.#push({ kind: "memory", variant: "filed", id: `f:${e.id}`, seq: e.seq, lastSeq: e.seq, at, filed: e.payload });
        return true;
      case "knowledge.products":
        if (e.payload.products.length > 0) this.#push({ kind: "knowledge", variant: "products", id: `p:${e.id}`, seq: e.seq, lastSeq: e.seq, at, products: e.payload.products });
        return true;
      case "lesson.drafted":
        this.#push({ kind: "knowledge", variant: "draft", id: `d:${e.payload.draftId}`, seq: e.seq, lastSeq: e.seq, at, draft: e.payload });
        return true;
      case "lesson.sent": {
        const row = this.#get<KnowledgeRow>(`d:${e.payload.draftId}`);
        if (row?.draft)
          this.#set({
            ...row,
            lastSeq: e.seq,
            draft: { ...row.draft, outcome: e.payload.outcome, words: e.payload.words, ...(e.payload.state ? { state: e.payload.state } : {}), ...(e.payload.number ? { number: e.payload.number } : {}), ...(e.payload.publish !== undefined ? { publish: e.payload.publish } : {}) },
          });
        return true;
      }
      case "message.model.delta": {
        this.retrying = false;
        this.#endThinking(at, e.seq);
        const id = `a:${e.stepId ?? e.id}`;
        const row = this.#get<AssistantRow>(id);
        if (row) this.#set({ ...row, text: row.text + e.payload.text, lastSeq: e.seq });
        else this.#push({ kind: "assistant", id, seq: e.seq, lastSeq: e.seq, at, text: e.payload.text, streaming: true, cut: false, modelId: e.payload.modelId, ...(this.#learningNext ? { learning: true } : {}) });
        const s = this.streaming && this.streaming.id === id ? this.streaming : { id, firstAt: at, lastAt: at, chars: 0 };
        this.streaming = { ...s, lastAt: at, chars: s.chars + e.payload.text.length };
        return true;
      }
      case "thinking.delta": {
        this.retrying = false;
        const id = `t:${e.stepId ?? e.id}`;
        if (this.#activeThinking !== id) this.#endThinking(at, e.seq);
        this.#activeThinking = id;
        const row = this.#get<ThinkingRow>(id);
        if (row) this.#set({ ...row, text: row.text + e.payload.text, streaming: true, endAt: at, lastSeq: e.seq });
        else this.#push({ kind: "thinking", id, seq: e.seq, lastSeq: e.seq, at, text: e.payload.redacted ? "" : e.payload.text, streaming: true, endAt: at });
        return true;
      }
      case "message.model.completed": {
        this.retrying = false;
        this.#endThinking(at, e.seq);
        const id = `a:${e.payload.messageId}`;
        const text = (e.payload.content ?? []).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
        const row = this.#get<AssistantRow>(id);
        const { media, stopReason } = e.payload;
        const continuation = stopReason === "max_tokens" ? "limit"
          : stopReason === "max_tokens_tool" ? "tool"
          : stopReason === "stream_interrupted" ? "connection" : undefined;
        const visible = text.trim() !== "" || !!media?.length;
        if (row) {
          if (!visible) this.#remove(id);
          else this.#set({ ...row, text, media, streaming: false, cut: stopReason === "cancelled", ...(continuation ? { continuation } : {}), lastSeq: e.seq });
        } else if (visible) {
          this.#push({ kind: "assistant", id, seq: e.seq, lastSeq: e.seq, at, text, media, streaming: false, cut: stopReason === "cancelled", ...(continuation ? { continuation } : {}), modelId: e.payload.modelId, ...(this.#learningNext ? { learning: true } : {}) });
        }
        if (!visible && continuation) {
          const message = continuation === "tool" ? "Output limit reached. Incomplete tool calls discarded."
            : continuation === "connection" ? "Connection interrupted."
            : "Output limit reached before new text arrived.";
          this.#notice(e, at, "resumed", "info", message, undefined);
        }
        if (visible) this.#learningNext = false;
        if (this.openTurn) this.openTurn.steps++;
        this.#endStreaming(at);
        return true;
      }
      case "message.model.abandoned": {
        if (this.#activeThinking === `t:${e.payload.messageId}`) this.#endThinking(at, e.seq);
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
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, permission: { sentence: e.payload.sentence, detail: e.payload.detail, risk: e.payload.risk, ...(e.payload.consequence ? { consequence: e.payload.consequence } : {}), ...(e.payload.readFolderScope ? { readFolderScope: true } : {}), ...(e.payload.always === false ? { always: false } : {}) } }));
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
        this.retrying = false;
        this.#call(e.payload.callId, e.seq, (r) => ({ ...r, state: "running", startedAt: at, ...(e.payload.expectedMs !== undefined ? { expectedMs: e.payload.expectedMs, expectedRuns: e.payload.expectedRuns ?? 1 } : {}) }));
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
          ...(e.payload.screenshotRef ? { screenshotRef: e.payload.screenshotRef } : {}),
          ...(e.payload.exitCode !== undefined ? { exitCode: e.payload.exitCode } : {}),
          ...(e.payload.code ? { code: e.payload.code } : {}),
        }));
        if (this.waiting?.callId === e.payload.callId) this.waiting = undefined;
        return true;
      case "file.changed": {
        this.fileSeq = e.seq;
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
          unpriced: (u.unpriced ?? 0) + (e.payload.currency === "USD" ? 0 : 1),
        };
        if (this.openTurn) {
          this.openTurn.cost += e.payload.cost;
          this.openTurn.tokensOut += e.payload.tokensOut;
        }
        return true;
      }
      case "model.switched":
        this.modelId = e.payload.to;
        if (e.payload.by !== "fallback") this.autoModel = e.payload.by === "auto";
        this.withdrawnModels.delete(e.payload.to);
        if (e.payload.by === "fallback" || e.payload.withdrawn) this.withdrawnModels.add(e.payload.from);
        this.replacement = e.payload.by === "fallback" ? { to: e.payload.to, reason: e.payload.reason } : undefined;
        if (e.payload.by === "user") {
          this.autoSwitch = undefined;
          if (e.payload.from !== e.payload.to) this.#notice(e, at, "model", "neutral", "Model switched by you. The conversation is kept.", undefined, { to: e.payload.to });
        } else if (e.payload.by === "fallback") {
          if (this.autoSwitch?.to === e.payload.from) this.autoSwitch = { to: e.payload.to, reason: e.payload.reason, seq: e.seq };
          this.#notice(e, at, "fallback", "info", "Cairn continued on a replacement model", e.payload.reason, { to: e.payload.to });
        } else {
          this.autoSwitch = { to: e.payload.to, reason: e.payload.reason, seq: e.seq };
          this.#notice(e, at, "auto", "info", "Cairn chose the model.", e.payload.reason, { to: e.payload.to });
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
        if (e.payload.where === "provider") {
          this.retrying = e.payload.retryable;
          this.retry = e.payload.retryable ? e.payload : undefined;
          this.#endThinking(at, e.seq);
        }
        if (e.payload.retryable && e.payload.notice) this.#notice(e, at, "retry", "warning", e.payload.notice.what, undefined, { notice: e.payload.notice });
        else if (e.payload.retryable) this.#notice(e, at, "retry", "warning", "A model call failed; Cairn is trying again by itself.", e.payload.message);
        else this.#stopNotice = e.payload.notice;
        return true;
      case "connection.waiting": {
        const p = e.payload;
        this.connection = { ...p, since: at };
        this.retrying = false;
        this.#endThinking(at, e.seq);
        this.#notice(e, at, "connection", "warning", p.notice.what, undefined, { notice: p.notice });
        return true;
      }
      case "connection.resumed": {
        const p = e.payload;
        this.connection = undefined;
        if (p.how === "stopped") return true;
        if (p.how === "restart") {
          this.#notice(e, at, "connection", "neutral", `Cairn restarted after waiting ${waitedWords(p.waitedMs)}; it checks the connection again and goes on from where it was.`, undefined);
          return true;
        }
        const how = p.how === "signed_in" ? "The key works again" : p.how === "network_changed" ? "The network changed" : p.how === "woke" ? "The computer woke" : "The connection is back";
        this.#notice(e, at, "connection", "success", `${how} after ${waitedWords(p.waitedMs)}: the work goes on from where it was.`, `${p.checks} cheap ${p.checks === 1 ? "check" : "checks"} while waiting, no model call.`);
        return true;
      }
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

  #endThinking(at: number, seq: number): void {
    const row = this.#activeThinking ? this.#get<ThinkingRow>(this.#activeThinking) : undefined;
    this.#activeThinking = undefined;
    if (row) this.#set({ ...row, streaming: false, endAt: at, lastSeq: seq });
  }

  #notice(e: StoredEvent, at: number, icon: NoticeRow["icon"], tone: Tone, text: string, detail: string | undefined, extra: { to?: string; notice?: Notice } = {}): void {
    this.#push({ kind: "notice", id: `n:${e.id}`, seq: e.seq, lastSeq: e.seq, at, icon, tone, text, ...(detail ? { detail } : {}), ...(extra.to ? { modelId: extra.to } : {}), ...(extra.notice ? { notice: extra.notice } : {}) });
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
  step_ceiling: "Paused at a progress check.",
  loop_detected: "Paused after repeated steps.",
  context_full: "Stopped: the context is full.",
  checks_failed: "Not done: the checks still fail.",
  incomplete_plan: "Paused with unfinished plan items.",
};

export const CHECK_NAMES: Record<CheckKind, string> = { typecheck: "Type check", lint: "Lint", test: "Tests", build: "Build" };

const DONE_PHRASE: Record<CheckKind, string> = { typecheck: "the type check", lint: "lint", test: "the tests", build: "the build" };

/** "Done when the type check and the tests pass." — what defines done, said before work starts. */
export function doneWords(kinds: readonly CheckKind[], by: "cairn" | "user"): string {
  const verb = kinds.length === 1 && kinds[0] !== "test" ? "passes" : "pass";
  return `Done when ${listWords(kinds.map((k) => DONE_PHRASE[k]))} ${verb}${by === "user" ? " (your choice)" : ""}.`;
}

/** "A", "A and B", "A, B and C". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

// ─── Words for a tool row (P7): what the step did, in plain words ──────────────────────────────────────────────

const TOOL_TITLES: Record<string, string> = {
  split_task: "Split the task",
  criteria: "Set the acceptance criteria",
  spawn_worker: "Start a worker",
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
  browser_open: "Open page",
  browser_read: "Read page",
  browser_click: "Click on page",
  browser_type: "Type on page",
  browser_console: "Read console",
  browser_network: "Read requests",
  browser_screenshot: "Screenshot",
  git_status: "Git status",
  git_diff: "Git diff",
  git_log: "Git log",
  git_stage: "Stage files",
  git_unstage: "Unstage files",
  git_commit: "Commit",
  git_branch: "Branch",
  git_push: "Push",
  github_pr_view: "Read pull request",
  github_pr_open: "Open pull request",
  github_pr_update: "Update pull request",
};

export function toolTitle(row: Pick<ToolRow, "tool">): string {
  return TOOL_TITLES[row.tool] ?? row.tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

export function isActivityRow(row: Row): row is ThinkingRow | NoticeRow {
  return row.kind === "thinking" || (row.kind === "notice" && (row.icon === "retry" || row.icon === "connection"));
}

export function turnActivity(timeline: Timeline | undefined, running: boolean): { label: string; since: number; paused: boolean } | undefined {
  const turn = timeline?.openTurn;
  if (!running || !timeline || !turn) return undefined;
  const tool = timeline.rows.findLast((row) => row.kind === "tool" && row.state === "running");
  const lastRow = timeline.rows.at(-1);
  const paused = !!(timeline.waiting || timeline.stoppedFor || timeline.heldOpen || timeline.connection || timeline.retrying);
  const connection = timeline.connection;
  const retry = timeline.retrying ? timeline.retry : undefined;
  const failure = connection?.failure.kind ?? retry?.code;
  const waitLabel = connection?.offline ? "Offline · reconnecting"
    : connection?.reason === "sign_in" ? "Waiting for provider sign-in"
    : connection?.reason === "provider_refused" ? "Provider refused this network"
    : failure === "timeout" ? "Provider timed out · retrying"
    : failure === "rate_limited" && connection?.failure.code !== "provider_overloaded" ? "Rate limited · retrying"
    : connection?.reason === "provider_busy" || failure === "provider" ? "Provider unavailable · retrying"
    : connection || failure === "network" || failure === "network_changed" ? "Reconnecting"
    : "Retrying the model request";
  const progress = retry?.retry;
  const count = progress ? (progress.maxAttempts ? ` (${progress.attempt}/${progress.maxAttempts})` : ` (attempt ${progress.attempt})`)
    : connection?.attempt ? ` (wait ${connection.attempt})` : "";
  const label = timeline.waiting || timeline.stoppedFor ? "Waiting for your input"
    : timeline.heldOpen ? "Waiting to run a check"
    : connection || timeline.retrying ? waitLabel + count
    : timeline.checking?.state === "running" ? `Running checks · ${CHECK_NAMES[timeline.checking.check]} (round ${timeline.checking.round})`
    : tool?.kind === "tool" ? `Working · ${toolTitle(tool)}`
    : timeline.streaming ? "Receiving the model’s response"
    : lastRow?.kind === "thinking" && lastRow.streaming ? "Thinking"
    : lastRow?.kind === "assistant" && lastRow.continuation ? "Continuing the response"
    : turn.steps > 0 ? "Waiting for the model’s next response"
    : "Waiting for the model’s first response";
  return { label, since: turn.startedAt, paused };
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
  for (const key of ["command", "path", "pattern", "url", "callId", "title"]) {
    const value = i[key];
    if (typeof value !== "string" || value === "") continue;
    const shown = key === "path" ? shortPath(value, folders) : value;
    return shown.length > 300 ? `${shown.slice(0, 300)}…` : shown;
  }
  // Browser actions name the element they act on, and for typing, what is typed (P10).
  if (typeof i["ref"] === "number") return typeof i["text"] === "string" ? `[${i["ref"]}] ${JSON.stringify(i["text"].length > 120 ? `${i["text"].slice(0, 120)}…` : i["text"])}${i["submit"] === true ? " + Enter" : ""}` : `element [${i["ref"]}]`;
  if (Array.isArray(i["parts"])) return `${i["parts"].length} parts`;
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

/** SP1: "about 7 min here, last 3 runs": what Cairn measured of a command in this project. */
export function expectedWords(ms: number, runs: number): string {
  return `about ${formatDuration(ms)} here, ${runs === 1 ? "the last run" : `last ${runs} runs`}`;
}

/** SP1: a time of day as the person's clock shows it: "14:32". */
export function clockWords(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** SP1: a running step's time against what it has taken here: "1 min 12 s of about 7 min". */
export function runningDuration(elapsedMs: number | undefined, expectedMs: number | undefined, running: boolean): string | undefined {
  if (elapsedMs === undefined) return undefined;
  return running && expectedMs !== undefined ? `${formatDuration(elapsedMs)} of about ${formatDuration(expectedMs)}` : formatDuration(elapsedMs);
}

/** SP1: how a test check ran in a round, for its row's title. */
export function scopeWords(row: Pick<CheckRow, "scope" | "affectedFiles">): string | undefined {
  if (row.scope === "affected") return `affected tests (${row.affectedFiles === 1 ? "1 changed file" : `${row.affectedFiles ?? 0} changed files`})`;
  if (row.scope === "final") return "whole suite, once at the end";
  if (row.scope === "whole") return "whole suite";
  if (row.scope === "criteria") return "the criteria's tests";
  return undefined;
}

/** Cost as the meter shows it: cents below a dollar, never a fake zero for "unknown". */
/**
 * L1: the session's cost for the status line. Known when every request had a price (the passport's, or what the
 * provider said it charged); a session of free requests reads "Free", never "Cost unknown".
 */
export function sessionCostWords(u: Usage | undefined, modelHasPrices: boolean): string | undefined {
  if (!u || u.requests === 0) return undefined;
  const unpriced = u.unpriced ?? (modelHasPrices ? 0 : u.requests);
  if (unpriced > 0 && u.cost === 0) return "Cost unknown: this model has no price";
  if (u.cost === 0 && !u.estimated) return "Free this session ($0.00)";
  return `${formatCost(u.cost, u.estimated)} this session${unpriced > 0 ? " (some requests unpriced)" : ""}`;
}

export function formatCost(usd: number, estimated: boolean): string {
  const approx = estimated ? "≈ " : "";
  if (usd === 0) return `${approx}$0.00`;
  if (usd < 0.01) return `${approx}<$0.01`;
  return `${approx}$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`;
}
