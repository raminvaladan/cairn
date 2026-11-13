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
    reason: z.enum(["stop", "cancelled", "step_ceiling", "loop_detected", "error", "context_full"]),
    steps: z.number().int().nonnegative(),
    /** The plain explanation shown to the person when the turn did not simply finish (P5). */
    detail: z.string().max(4000).optional(),
  }),
  "message.user": z.strictObject({
    text: z.string().max(1_000_000),
    attachments: z.array(Attachment).max(128).default([]),
    lang: z.string().max(16),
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
  "skill.loaded": z.strictObject({
    skillId: z.string().max(200),
    version: z.string().max(64),
    source: z.string().max(400),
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
  "proof.card": z.strictObject({
    files: z.array(z.string().max(4096)).max(10_000),
    checks: z
      .array(
        z.strictObject({
          kind: CheckKind,
          result: z.union([
            z.literal("not_run"),
            z.strictObject({
              ok: z.boolean(),
              passed: z.number().int().nonnegative(),
              failed: z.number().int().nonnegative(),
              skipped: z.number().int().nonnegative(),
            }),
          ]),
        }),
      )
      .max(64),
    build: z.union([z.literal("not_run"), z.strictObject({ ok: z.boolean() })]),
    screenshotRef: Sha256.optional(),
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
