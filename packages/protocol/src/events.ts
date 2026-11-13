/**
 * Cairn's session event catalogue (brief §3.4), as Zod schemas and types.
 *
 * A session is an append-only sequence of events in SQLite (`packages/db`). This file is the single source of the
 * envelope and of every event type's payload; `docs/ARCHITECTURE.md` §4 quotes it. P3 turns the P0 draft catalogue
 * into these schemas; P5 writes most of the events. No logic lives here — only schemas, so the renderer can import it.
 *
 * Validation is two-step so the store never needs a 30-arm discriminated union at the type boundary:
 *   1. {@link EventEnvelope} parses the common envelope (`payload` left `unknown`);
 *   2. {@link EventPayloads}`[type]` parses that event's payload.
 * {@link parseStoredEvent} does both and returns a fully-typed {@link StoredEvent}.
 */
import { z } from "zod";
import { ContentPart } from "./model.js";

// ─── Shared scalars ────────────────────────────────────────────────────────────────────────────────────────────

/** ULID: 26 Crockford base32 characters (no I, L, O, U), lexically sortable by time. */
export const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "not a ULID");
/** Lower-case hex SHA-256, the content address used by the backup store and the event checksum. */
export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, "not a sha256 hex digest");
/** ISO-8601 in UTC with a `Z` suffix, optional milliseconds. Wall clock at write. */
export const IsoUtc = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/, "not an ISO-8601 UTC timestamp");

/** The five permission modes of brief §5.5. */
export const Mode = z.enum(["manual", "accept_edits", "plan", "bypass", "auto"]);
export type Mode = z.infer<typeof Mode>;

/** The risk colour on a permission question (brief §5.5). */
export const Risk = z.enum(["low", "medium", "high"]);
export type Risk = z.infer<typeof Risk>;

/** A check Cairn detects from a project's own scripts (brief §5.7). */
export const CheckKind = z.enum(["typecheck", "lint", "test", "build"]);
export type CheckKind = z.infer<typeof CheckKind>;

/** A reference a user message carries — never the file's contents (brief §3.4). */
export const Attachment = z.strictObject({
  kind: z.enum(["file", "folder", "image", "url"]),
  ref: z.string().min(1).max(2048),
  name: z.string().max(256).optional(),
});

/** A task-list item (brief §6.3); exactly one is `in_progress` while a session works. */
export const TaskItem = z.strictObject({
  id: z.string().min(1).max(64),
  text: z.string().max(2000),
  state: z.enum(["pending", "in_progress", "completed"]),
});

// ─── Payloads, one per event type (brief §3.4 catalogue) ───────────────────────────────────────────────────────

/**
 * Every event type's payload. The keys are the event `type` values; iterate this object to build the envelope's
 * `type` enum and to validate a payload once its type is known. Payloads never hold a secret (brief §3.4; P4 and P6
 * plant marker keys and search the log). File contents are never stored — only hashes into the backup store.
 */
export const EventPayloads = {
  "session.created": z.strictObject({
    environmentId: Ulid,
    folders: z.array(z.string().max(4096)).max(64),
    title: z.string().max(400),
    mode: Mode,
    modelId: z.string().max(200),
    parentSessionId: Ulid.nullable().optional(),
    brief: z.string().max(100_000).optional(),
    /**
     * P11: the worktrees this session works in. Each `path` is also in `folders` (in the place of its `source`), so the
     * guards are scoped to the worktree, never the person's own checkout. Names and paths only; never a variable.
     */
    worktrees: z.array(z.strictObject({ source: z.string().max(4096), path: z.string().max(4096), branch: z.string().max(300), base: z.string().max(64) })).max(64).optional(),
  }),
  "session.resumed": z.strictObject({
    lastSeq: z.number().int().nonnegative(),
    reason: z.enum(["crash", "restart", "user"]),
  }),
  "session.ended": z.strictObject({
    result: z.enum(["done", "stopped", "failed"]),
    summary: z.string().max(10_000).optional(),
  }),
  "turn.started": z.strictObject({
    /** `continue`: the person asked to go on (after a limit, a failure or a model switch) with no new message (P5). */
    trigger: z.enum(["user", "check_failed", "resume", "worker_result", "continue"]),
  }),
  "turn.ended": z.strictObject({
    /** `context_full`: the pinned items alone no longer fit the budget (P5). */
    /** `checks_failed`: the verify loop reached its ceiling of rounds with checks still failing (P8). */
    reason: z.enum(["stop", "cancelled", "step_ceiling", "loop_detected", "error", "context_full", "checks_failed"]),
    steps: z.number().int().nonnegative(),
    /** The plain explanation shown to the person when the turn did not simply finish (P5). */
    detail: z.string().max(4000).optional(),
  }),
  "message.user": z.strictObject({
    text: z.string().max(1_000_000),
    attachments: z.array(Attachment).max(128).default([]),
    lang: z.string().max(16),
    /**
     * Who the message is from when it is not typed by the person now (P8): `checks` is the verify loop sending failing
     * checks back to the model, `learning` asks for learning mode's explanation, `queue` is a message the person queued
     * earlier, `comments` carries the person's line comments. Absent: typed by the person.
     */
    source: z.enum(["checks", "learning", "queue", "comments"]).optional(),
  }),
  "message.model.delta": z.strictObject({
    text: z.string().max(1_000_000),
    modelId: z.string().max(200),
  }),
  "message.model.completed": z.strictObject({
    messageId: Ulid,
    modelId: z.string().max(200),
    stopReason: z.string().max(64),
    /**
     * The whole assistant message in the internal format (text, thinking with its signature, tool calls), so the
     * conversation is rebuilt exactly from the log; deltas are what was shown while it streamed (P5, D-P5-03).
     */
    content: z.array(ContentPart).max(512).optional(),
  }),
  /** A model message that will not be completed: its deltas are not part of the conversation (P5). */
  "message.model.abandoned": z.strictObject({
    messageId: Ulid,
    /** `restart`: the provider call was retried from the start; `crash`: the core stopped mid-stream; `failed`: the call failed. */
    reason: z.enum(["restart", "crash", "failed"]),
    attempt: z.number().int().positive().optional(),
  }),
  "thinking.delta": z.strictObject({
    text: z.string().max(1_000_000),
    modelId: z.string().max(200),
    redacted: z.boolean(),
  }),
  "tool.call.requested": z.strictObject({
    callId: z.string().min(1).max(64),
    tool: z.string().max(64),
    /** The tool's input as JSON, with secrets already redacted by the caller. */
    input: z.unknown(),
    modelId: z.string().max(200),
  }),
  "permission.asked": z.strictObject({
    callId: z.string().min(1).max(64),
    sentence: z.string().max(2000),
    detail: z.string().max(100_000),
    risk: Risk,
    mode: Mode,
    /**
     * D-P12-01: a destructive entry asked in every mode states its consequences (what happens, what is lost, whether it
     * can be undone) before the answer. Absent for every other question.
     */
    consequence: z.string().max(2000).optional(),
    /** False when "always allow" is not offered (the destructive entries, a pull request). Absent means it is offered. */
    always: z.boolean().optional(),
  }),
  "permission.answered": z.strictObject({
    callId: z.string().min(1).max(64),
    decision: z.enum(["allow", "deny"]),
    by: z.enum(["user", "rule", "mode"]),
    ruleId: Ulid.nullable().optional(),
    remember: z.boolean(),
  }),
  "guard.refused": z.strictObject({
    callId: z.string().min(1).max(64),
    guard: z.enum(["confinement", "destructive"]),
    reason: z.string().max(2000),
  }),
  "tool.started": z.strictObject({
    callId: z.string().min(1).max(64),
    pid: z.number().int().positive().optional(),
  }),
  "tool.output.delta": z.strictObject({
    callId: z.string().min(1).max(64),
    stream: z.enum(["stdout", "stderr"]),
    text: z.string().max(1_000_000),
    truncated: z.boolean(),
  }),
  "tool.result": z.strictObject({
    callId: z.string().min(1).max(64),
    ok: z.boolean(),
    output: z.string().max(1_000_000),
    outputRef: Sha256.optional(),
    /** A screenshot the browser pane took for this call (P10), in the backup store; for the person and the proof card. */
    screenshotRef: Sha256.optional(),
    exitCode: z.number().int().optional(),
    durationMs: z.number().nonnegative(),
    /** Why the call did not run normally (P5): refused by code before running, or cut off by a cancel or a crash. */
    code: z.enum(["unknown_tool", "invalid_input", "denied", "cancelled", "interrupted", "failed"]).optional(),
  }),
  /** `ask_user`: the model asks the person a question; the turn waits (P5). */
  "question.asked": z.strictObject({
    callId: z.string().min(1).max(64),
    question: z.string().max(4000),
    options: z.array(z.string().max(400)).max(10),
  }),
  "question.answered": z.strictObject({
    callId: z.string().min(1).max(64),
    text: z.string().max(100_000),
    by: z.enum(["user", "cancelled"]),
  }),
  "file.backup.taken": z.strictObject({
    path: z.string().max(4096),
    hash: Sha256,
    bytes: z.number().int().nonnegative(),
    existed: z.boolean(),
  }),
  "file.changed": z.strictObject({
    path: z.string().max(4096),
    beforeHash: Sha256.nullable(),
    afterHash: Sha256,
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
  }),
  "check.started": z.strictObject({
    checkId: z.string().min(1).max(64),
    kind: CheckKind,
    command: z.string().max(4096),
    /** The verify loop's round, from 1 (P8). */
    round: z.number().int().positive().optional(),
  }),
  "check.result": z.strictObject({
    checkId: z.string().min(1).max(64),
    ok: z.boolean(),
    exitCode: z.number().int(),
    counts: z.strictObject({
      passed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
    }),
    durationMs: z.number().nonnegative(),
    outputRef: Sha256.optional(),
    /** What the counts count (P8): tests for a test runner, errors for a type check, problems for a linter. */
    unit: z.enum(["tests", "errors", "problems"]).optional(),
    /** False when the output gave no counts Cairn could read: the counts are then zeros and must not be shown as real. */
    countsFound: z.boolean().optional(),
    /** It did not finish: the person stopped it, or it ran past its time limit (P8). */
    stopped: z.enum(["cancelled", "timeout"]).optional(),
    /** The last part of the output, for the card and the model (the whole output is at `outputRef`). */
    tail: z.string().max(20_000).optional(),
  }),
  /**
   * The checks that define "done" for a task, written before work starts (brief §5.7, P8): the environment's confirmed
   * checks by default, or the ones the person chose. The verify loop runs exactly these.
   */
  "done.defined": z.strictObject({
    checks: z.array(z.strictObject({ kind: CheckKind, command: z.string().max(4096) })).max(16),
    by: z.enum(["cairn", "user"]),
  }),
  /**
   * One round of the verify loop ended (P8): the checks passed, failed and were sent back, or stopped. Since P13 the
   * loop has no fixed ceiling of rounds (Ramin, 2026-11-13, D-P13-05): it stops on `no_progress` (the same failure
   * `signature` several rounds in a row). `ceiling` and the `ceiling` outcome stay readable for older logs.
   */
  "verify.ended": z.strictObject({
    round: z.number().int().positive(),
    ceiling: z.number().int().positive().optional(),
    outcome: z.enum(["passed", "fed_back", "ceiling", "no_progress", "stopped"]),
    failed: z.array(CheckKind).max(16),
    /** A short hash of what failed and how (each failing check's kind, exit code and normalised output), P13. */
    signature: z.string().max(128).optional(),
    /** How many rounds in a row ended with this same signature (P13). */
    repeats: z.number().int().positive().optional(),
  }),
  /** The person put a file, or one hunk of it, back to how it was before the session changed it (P8). */
  "file.reverted": z.strictObject({
    path: z.string().max(4096),
    scope: z.enum(["file", "hunk"]),
    hunk: z.number().int().nonnegative().optional(),
    /** The file's hash before the revert (null: it did not exist) and after it (null: the revert deleted it). */
    beforeHash: Sha256.nullable(),
    afterHash: Sha256.nullable(),
  }),
  /** The person commented on a line of a change (P8); the model reads it, with the file and line, in its next request. */
  "comment.added": z.strictObject({
    commentId: z.string().min(1).max(64),
    path: z.string().max(4096),
    line: z.number().int().positive(),
    side: z.enum(["new", "old"]),
    /** The line's text when the comment was made, so the model sees what was meant even if the file changes. */
    excerpt: z.string().max(2000),
    text: z.string().min(1).max(20_000),
  }),
  /** A message the person queued while the session worked (brief §6.2 principle 6, P8): sent when the turn ends. */
  "queue.added": z.strictObject({
    queueId: z.string().min(1).max(64),
    text: z.string().min(1).max(1_000_000),
  }),
  "queue.removed": z.strictObject({
    queueId: z.string().min(1).max(64),
    reason: z.enum(["sent", "removed"]),
  }),
  "tasklist.changed": z.strictObject({
    items: z.array(TaskItem).max(64),
    inProgressId: z.string().max(64).nullable(),
  }),
  "context.compacted": z.strictObject({
    dropped: z.array(z.string().max(200)).max(1000),
    summarised: z.array(z.string().max(200)).max(1000),
    tokensBefore: z.number().int().nonnegative(),
    tokensAfter: z.number().int().nonnegative(),
    /** Which step of the context manager this was (P5): stale tool results dropped, or old turns summarised. */
    step: z.enum(["drop_stale", "summarise"]).optional(),
    /** The summary that replaces the summarised items, written here so a replay never recomputes it (P5). */
    summary: z.string().max(200_000).optional(),
    /** The id of the summary item, addressable like any other context item. */
    summaryItemId: z.string().max(200).optional(),
  }),
  /** A large tool result is shown to the model trimmed; the rest stays readable with `read_output` (P5). */
  "context.trimmed": z.strictObject({
    itemId: z.string().min(1).max(200),
    callId: z.string().min(1).max(64),
    shownChars: z.number().int().nonnegative(),
    totalChars: z.number().int().nonnegative(),
  }),
  /** The loop detector stopped the turn (brief §5.3), with the plain explanation shown to the person (P5). */
  "loop.detected": z.strictObject({
    kind: z.enum(["repeated_call", "undoing_edits"]),
    explanation: z.string().max(4000),
    callIds: z.array(z.string().max(64)).max(64),
  }),
  "context.item.pinned": z.strictObject({
    itemId: z.string().min(1).max(200),
    by: z.enum(["user", "model"]),
  }),
  "context.item.unpinned": z.strictObject({
    itemId: z.string().min(1).max(200),
    by: z.enum(["user", "model"]),
  }),
  "context.item.dropped": z.strictObject({
    itemId: z.string().min(1).max(200),
    by: z.enum(["user", "model"]),
  }),
  /** The person changed the session's permission mode (brief §5.5, P7). The engine reads the latest. */
  "mode.changed": z.strictObject({
    from: Mode,
    to: Mode,
    by: z.enum(["user"]),
  }),
  "model.switched": z.strictObject({
    from: z.string().max(200),
    to: z.string().max(200),
    by: z.enum(["user", "auto", "fallback"]),
    reason: z.string().max(2000),
  }),
  "usage.recorded": z.strictObject({
    requestId: z.string().max(128),
    modelId: z.string().max(200),
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
    tokensCached: z.number().int().nonnegative(),
    cost: z.number().nonnegative(),
    currency: z.string().max(8),
    estimated: z.boolean(),
  }),
  "lesson.applied": z.strictObject({
    lessonNumber: z.string().max(32),
    trigger: z.enum(["preflight", "error"]),
    stepId: Ulid.nullable(),
  }),
  "lesson.rated": z.strictObject({
    lessonNumber: z.string().max(32),
    helped: z.boolean(),
  }),
  /**
   * A skill's text was put in front of the model (P13): `how` is `selected` (a lower-tier model gets the one
   * matching skill, chosen by code) or `loaded` (a strong model asked for it with `load_skill`). `version` is the
   * SKILL.md's SHA-256 prefix; `source` is where it came from (bundled, or the folder it was installed from).
   */
  "skill.loaded": z.strictObject({
    skillId: z.string().max(200),
    version: z.string().max(64),
    source: z.string().max(400),
    how: z.enum(["selected", "loaded"]).optional(),
  }),
  /** P13: the app took the proof card's screenshot itself after the task's last change (D-P13-07). */
  "proof.screenshot": z.strictObject({
    screenshotRef: Sha256,
    url: z.string().max(4096),
    auto: z.literal(true),
  }),
  /**
   * P13, the architecture gate (D-P13-02): a write in a new, empty project was turned away because no architecture
   * decision is recorded for the environment yet.
   */
  "architecture.required": z.strictObject({
    callId: z.string().min(1).max(64),
    tool: z.string().max(200),
    folder: z.string().max(4096),
    reason: z.string().max(2000),
  }),
  /** The person's answers to the architecture questionnaire (the questions come from a data file). */
  "architecture.answered": z.strictObject({
    answers: z.array(z.strictObject({ id: z.string().max(64), question: z.string().max(1000), answer: z.string().max(4000), assumption: z.string().max(2000).optional() })).max(64),
  }),
  /** The model's comparison of candidate stacks; `accepted` is false when the gate turned it away (fewer than three, a field missing). */
  "architecture.proposed": z.strictObject({
    accepted: z.boolean(),
    reason: z.string().max(2000).optional(),
    assumptions: z.array(z.string().max(2000)).max(64),
    options: z
      .array(
        z.strictObject({
          name: z.string().max(200),
          summary: z.string().max(2000),
          load: z.string().max(2000),
          cost: z.string().max(2000),
          maintenance: z.string().max(2000),
          aiFluency: z.string().max(2000),
          breaks: z.string().max(2000),
          changeCost: z.string().max(2000),
        }),
      )
      .max(12),
    preferred: z.string().max(200).optional(),
    spikes: z.string().max(4000).optional(),
    modelId: z.string().max(200),
  }),
  /** The separate challenge pass: a request whose only job is to attack the preferred option. */
  "architecture.challenged": z.strictObject({
    target: z.string().max(200),
    text: z.string().max(20_000),
    modelId: z.string().max(200),
  }),
  /** The person confirmed a choice (written to the project's docs/DECISIONS.md), or skipped and decides the stack themself. */
  "architecture.decided": z.strictObject({
    outcome: z.enum(["decided", "skipped"]),
    chosen: z.string().max(200).optional(),
    path: z.string().max(4096).optional(),
    hash: Sha256.optional(),
  }),
  "worker.spawned": z.strictObject({
    childSessionId: Ulid,
    brief: z.string().max(100_000),
  }),
  "worker.reported": z.strictObject({
    childSessionId: Ulid,
    claimed: z.boolean(),
    verified: z.boolean(),
  }),
  "rewind.applied": z.strictObject({
    toSeq: z.number().int().nonnegative(),
    restored: z.array(z.strictObject({ path: z.string().max(4096), hash: Sha256 })).max(10_000),
  }),
  /**
   * How a task ended (brief §5.7, principle 1), built by code from the log's own events (P8's `proofCard`), never
   * from the model's words. A check that did not run is `not_run`; one that was stopped is `stopped`.
   */
  "proof.card": z.strictObject({
    files: z.array(z.string().max(4096)).max(10_000),
    checks: z
      .array(
        z.strictObject({
          kind: CheckKind,
          result: z.union([
            z.literal("not_run"),
            z.literal("stopped"),
            z.strictObject({
              ok: z.boolean(),
              passed: z.number().int().nonnegative(),
              failed: z.number().int().nonnegative(),
              skipped: z.number().int().nonnegative(),
            }),
          ]),
          command: z.string().max(4096).optional(),
          exitCode: z.number().int().optional(),
          unit: z.enum(["tests", "errors", "problems"]).optional(),
          countsFound: z.boolean().optional(),
          durationMs: z.number().nonnegative().optional(),
          /** The check.result event this line was read from. */
          seq: z.number().int().nonnegative().optional(),
        }),
      )
      .max(64),
    build: z.union([z.literal("not_run"), z.strictObject({ ok: z.boolean() })]),
    screenshotRef: Sha256.optional(),
    /** `done`: every check that defines done passed; `failed`: one did not; `not_verified`: no check defined done, or none ran. */
    verdict: z.enum(["done", "failed", "not_verified"]).optional(),
    fileStats: z.array(z.strictObject({ path: z.string().max(4096), added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() })).max(10_000).optional(),
    /** Verify rounds that ran, and the ceiling (P8; none since P13). */
    rounds: z.number().int().nonnegative().optional(),
    ceiling: z.number().int().positive().optional(),
    /**
     * P13: why the work stopped before the checks passed, and where it is stuck, in plain words (the loop has no
     * ceiling now: it stops only on no progress, the person's Stop, quota or credit running out, or another limit).
     */
    stopped: z.enum(["no_progress", "quota", "stopped", "error", "limit"]).optional(),
    stuck: z.string().max(4000).optional(),
    /** P13: the screenshot was taken by the app itself after the task's last change (D-P13-07), not asked by the model. */
    screenshotAuto: z.boolean().optional(),
    /** The first event of the task the card is about. */
    fromSeq: z.number().int().nonnegative().optional(),
  }),
  "error": z.strictObject({
    where: z.enum(["provider", "tool", "core", "db"]),
    code: z.string().max(128),
    message: z.string().max(10_000),
    retryable: z.boolean(),
  }),
} as const;

/** Every event type name (the keys of {@link EventPayloads}). */
export const EVENT_TYPES = Object.keys(EventPayloads) as [EventType, ...EventType[]];
export const EventType = z.enum(
  EVENT_TYPES as unknown as readonly [string, ...string[]],
) as z.ZodEnum<Record<EventType, EventType>>;
export type EventType = keyof typeof EventPayloads;
export type EventPayload<T extends EventType> = z.infer<(typeof EventPayloads)[T]>;

// ─── Envelope (brief §3.4) ─────────────────────────────────────────────────────────────────────────────────────

/** The stored envelope common to every event. `payload` is validated separately by its type (see {@link parseStoredEvent}). */
export const EventEnvelope = z.strictObject({
  /** Globally unique and time-sortable. */
  id: Ulid,
  /** Owning session. */
  sessionId: Ulid,
  /** Gap-free, strictly increasing per session; `(sessionId, seq)` is unique. Ordering and torn-write detection. */
  seq: z.number().int().nonnegative(),
  type: EventType,
  /** Schema version of this event type. */
  v: z.number().int().positive(),
  ts: IsoUtc,
  /** The turn this event belongs to, when it has one. */
  turnId: Ulid.nullable(),
  /** The timeline step (a tool call, a check) this event belongs to, when it has one. */
  stepId: Ulid.nullable(),
  /** The event this one answers (a result to its call, an answer to its question), when it has one. */
  parentId: Ulid.nullable(),
  payload: z.unknown(),
  /** Hash of the canonical envelope-without-checksum plus payload (see `@cairn/db`'s checksum), for the integrity check. */
  checksum: Sha256,
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;

/** A fully-typed stored event: the envelope with its `type` and matching `payload` narrowed together. */
export type StoredEvent = {
  [T in EventType]: {
    id: string;
    sessionId: string;
    seq: number;
    type: T;
    v: number;
    ts: string;
    turnId: string | null;
    stepId: string | null;
    parentId: string | null;
    payload: EventPayload<T>;
    checksum: string;
  };
}[EventType];

/** What a caller hands the event store to append. The store assigns `id`, `seq`, `ts`, `v` and `checksum`. */
export type NewEvent = {
  [T in EventType]: {
    type: T;
    payload: EventPayload<T>;
    turnId?: string | null;
    stepId?: string | null;
    parentId?: string | null;
  };
}[EventType];

/** Parse a raw row into a typed {@link StoredEvent}: the envelope first, then the payload for its type. Throws on either failure. */
export function parseStoredEvent(raw: unknown): StoredEvent {
  const env = EventEnvelope.parse(raw);
  const payload = EventPayloads[env.type].parse(env.payload);
  return { ...env, payload } as StoredEvent;
}

/** Validate a new event's payload against its type. Returns the typed payload or throws. */
export function parseNewEventPayload<T extends EventType>(type: T, payload: unknown): EventPayload<T> {
  return EventPayloads[type].parse(payload) as EventPayload<T>;
}
