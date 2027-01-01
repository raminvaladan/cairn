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
import { ContentPart, GeneratedMedia, ImageMediaType, ProviderFailure } from "./model.js";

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
  mediaType: z.union([ImageMediaType, z.literal("application/pdf")]).optional(),
  stored: z.literal(true).optional(),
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
/**
 * P14b, the warning rule (Ramin, 2026-11-13): every warning or error the person sees says what happened, why (only when
 * the app knows; a guess is marked a guess), what Cairn is doing about it now, and what the person can do.
 */
export const Notice = z.strictObject({
  what: z.string().min(1).max(1000),
  why: z.string().max(1000).optional(),
  /** `why` is Cairn's guess, and is shown as one. */
  guess: z.boolean().optional(),
  doing: z.string().min(1).max(1000),
  can: z.string().min(1).max(1000),
});
export type Notice = z.infer<typeof Notice>;

/** The four parts as one plain paragraph (for the log, a tool result, the model). */
export function noticeText(n: Notice): string {
  const why = n.why ? ` ${n.guess ? "Why (a guess): " : "Why: "}${n.why}` : "";
  return `${n.what}${why} ${n.doing} ${n.can}`.replace(/\s+/g, " ").trim();
}

/** Why a session waits instead of working (P14b). */
export const WaitReason = z.enum([
  "connection", // the path is closed: no internet, DNS, reset, timeout, sleep
  "provider_refused", // the provider answers but refuses this network (403 and the like)
  "sign_in", // the key or the sign-in ended; waits for the person to sign in again
  "provider_busy", // L1: the provider answers but has no capacity now (503 no provider available, 429, overloaded)
]);
export type WaitReason = z.infer<typeof WaitReason>;

/** How many times a task waited and for how long, by reason (P14b). */
export const Pauses = z.strictObject({
  count: z.number().int().nonnegative(),
  totalMs: z.number().nonnegative(),
  byReason: z.array(z.strictObject({ reason: WaitReason, count: z.number().int().nonnegative(), totalMs: z.number().nonnegative() })).max(8),
});
export type Pauses = z.infer<typeof Pauses>;

/**
 * SP2 (Ramin's policy items 15 and 22.1, 22.4): what proves one acceptance criterion. `check`: one of the project's
 * confirmed checks (the type check passes, the project builds). `test`: one named test in a test file, which Cairn runs
 * and reads by name. A criterion with neither has no check: it is shown yellow and the card is never green because of it.
 */
export const CriterionProof = z.union([
  z.strictObject({ check: CheckKind }),
  z.strictObject({ test: z.strictObject({ file: z.string().min(1).max(4096), name: z.string().min(1).max(400) }) }),
]);
export type CriterionProof = z.infer<typeof CriterionProof>;

/** One acceptance criterion: "This task is done when…", in plain words from the person's point of view (SP2). */
export const Criterion = z.strictObject({
  id: z.string().min(1).max(16),
  text: z.string().min(1).max(400),
  /** Who wrote these words: the model proposed them, or the person wrote or changed them. */
  by: z.enum(["model", "user"]),
  proof: CriterionProof.optional(),
});
export type Criterion = z.infer<typeof Criterion>;

/**
 * SP2 (item 22.3): a checker separate from the builder judged the task's criteria in a fresh session (a child of this
 * one) that got the criteria, the diff and Cairn's check results, never the builder's conversation.
 */
export const TaskSizeEstimate = z.strictObject({
  size: z.enum(["small", "large"]),
  reason: z.string().trim().min(1).max(300),
});
export type TaskSizeEstimate = z.infer<typeof TaskSizeEstimate>;

export const CheckerReport = z.strictObject({
  modelName: z.string().max(200).optional(),
  childSessionId: z.string().min(1).max(64),
  modelId: z.string().max(200),
  /** Why it ran: a large task by Cairn's rule, or the person's own rule (D-SP2-10). */
  why: z.string().max(300),
  verdicts: z.array(z.strictObject({ id: z.string().max(16), met: z.boolean(), reason: z.string().max(1000) })).max(16),
  /** It could not judge (no answer Cairn could read, the provider failed, it was stopped): said, never counted as agreement. */
  error: z.string().max(1000).optional(),
});
export type CheckerReport = z.infer<typeof CheckerReport>;

/** SP2 (item 22.4): how one criterion stands on the card, read by code from the log. */
export const CriterionState = z.enum(["proved", "failed", "not_seen", "not_run", "no_check"]);
export type CriterionState = z.infer<typeof CriterionState>;

/** Q1 (item 28): when a message the person sends while the model works is read. */
export const QueueWhen = z.enum(["after", "now", "stop"]);
export type QueueWhen = z.infer<typeof QueueWhen>;

/**
 * Q1 (item 32.2): one question on a question card. Options are in the card's order, the recommended one first
 * (`recommended` is always 0 once the app has put it there). `reversible` is the app's reading, never looser than the
 * model's: deleting, publishing, paying, sending a message or a lesson, and anything the permission guard asks are
 * never reversible (item 32.6), and `fixed` says which of those the app saw.
 */
export const AskQuestion = z.strictObject({
  id: z.string().min(1).max(16),
  text: z.string().min(1).max(400),
  options: z.array(z.strictObject({ label: z.string().min(1).max(120), consequence: z.string().min(1).max(240) })).min(2).max(4),
  recommended: z.number().int().nonnegative(),
  reason: z.string().min(1).max(300),
  reversible: z.boolean(),
  /** Omitted means required, preserving historical event meaning. */
  optional: z.boolean().optional(),
  fixed: z.string().max(200).optional(),
});
export type AskQuestion = z.infer<typeof AskQuestion>;

export const EventPayloads = {
  /** Encrypted application-owned continuity operation; the contents are data, never instructions. */
  "continuity.recorded": z.strictObject({
    operationId: Ulid,
    ciphertext: z.string().min(1).max(1500000),
    algorithm: z.string().max(64),
    projectionVersion: z.literal(1),
  }),
  "session.created": z.strictObject({
    environmentId: Ulid,
    folders: z.array(z.string().max(4096)).max(64),
    title: z.string().max(400),
    mode: Mode,
    modelId: z.string().max(200),
    autoModel: z.boolean().optional(),
    parentSessionId: Ulid.nullable().optional(),
    supervisedBy: z.strictObject({ sessionId: Ulid, turnId: Ulid, callId: z.string().max(64) }).optional(),
    brief: z.string().max(100_000).optional(),
    workId: Ulid.optional(),
    workStepId: Ulid.optional(),
    workAttemptId: Ulid.optional(),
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
    trigger: z.enum(["user", "check_failed", "resume", "worker_result", "continue", "checks_now"]),
  }),
  "turn.ended": z.strictObject({
    /** `context_full`: the pinned items alone no longer fit the budget (P5). */
    /** `checks_failed`: the verify loop reached its ceiling of rounds with checks still failing (P8). */
    reason: z.enum(["stop", "cancelled", "step_ceiling", "loop_detected", "error", "context_full", "checks_failed", "incomplete_plan"]),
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
    media: z.array(GeneratedMedia).max(4).optional(),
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
    /**
     * `restart`: the provider call was retried from the start; `crash`: the core stopped mid-stream; `failed`: the call
     * failed; `connection` (P14b): the path closed under it, so the half reply is discarded and the session waits;
     * `interrupted` (Q1, item 28): the person's "Stop and read this" stopped it, and their message is read next.
     */
    reason: z.enum(["restart", "crash", "failed", "connection", "interrupted"]),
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
    readFolderScope: z.boolean().optional(),
  }),
  "permission.answered": z.strictObject({
    callId: z.string().min(1).max(64),
    decision: z.enum(["allow", "deny"]),
    /** `standing`: a worker started under the task's standing permission (P14, D-P14-01). */
    by: z.enum(["user", "rule", "mode", "standing"]),
    ruleId: Ulid.nullable().optional(),
    remember: z.boolean(),
    /** M1: the person's own words with a refusal ("no, never touch the lockfile"), when they wrote more than "no". */
    words: z.string().max(2000).optional(),
    readFolderScope: z.enum(["once", "session"]).optional(),
  }),
  "guard.refused": z.strictObject({
    callId: z.string().min(1).max(64),
    guard: z.enum(["confinement", "destructive", "mcp_blocked"]),
    reason: z.string().max(2000),
  }),
  "tool.started": z.strictObject({
    callId: z.string().min(1).max(64),
    pid: z.number().int().positive().optional(),
    /** SP1 (item 21.1): what this command has taken in this project (median of its last runs), measured by Cairn. */
    expectedMs: z.number().nonnegative().optional(),
    expectedRuns: z.number().int().positive().optional(),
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
    reconcilesCallId: z.string().min(1).max(64).optional(),
  }),
  "operation.reconciled": z.strictObject({
    uncertainCallId: z.string().min(1).max(64),
    retryCallId: z.string().min(1).max(64),
    resolution: z.enum(["user_verified_applied", "user_authorized_retry", "user_declined"]),
  }),
  "question.answered": z.strictObject({
    callId: z.string().min(1).max(64),
    text: z.string().max(100_000),
    by: z.enum(["user", "cancelled", "default"]),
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
    /** SP1 (item 21.1): what this command has taken in this project (median of its last runs), measured by Cairn. */
    expectedMs: z.number().nonnegative().optional(),
    expectedRuns: z.number().int().positive().optional(),
    /** SP1 (item 21.3): the command as run when Cairn added the runner's stop-at-first-failure flag (`bail`). */
    ran: z.string().max(4200).optional(),
    bail: z.string().max(64).optional(),
    /** Why no such flag was added, in plain words (an unknown runner, a chained script, ...). */
    bailWhy: z.string().max(300).optional(),
    /**
     * SP1 (item 21.2): `affected` runs only the tests the task's changed files can reach (the runner's own filter),
     * `whole` the whole check; `final` is the whole check once at the end, after the affected runs passed.
     */
    scope: z.enum(["affected", "whole", "final", "criteria"]).optional(),
    /** SP2: a `criteria` run runs the named tests of these acceptance criteria (their ids), read by name. */
    criteria: z.array(z.string().max(16)).max(32).optional(),
    /**
     * SP2: nothing ran again: the named tests were read from this round's whole run of the test check (that check id),
     * whose runner reports every test by name (node:test's TAP). The result repeats that run's exit code, counts and time.
     */
    readFrom: z.string().max(64).optional(),
    affectedFiles: z.number().int().nonnegative().optional(),
    /** Why a test check ran whole in a round, in plain words (Cairn could not tell what a change affects, ...). */
    scopeWhy: z.string().max(300).optional(),
    /** SP1 (item 21.6): why this run was not compared with an earlier green one (not a git repository, ...). */
    fingerprintWhy: z.string().max(300).optional(),
    /** SP1 (item 21.4): the machine as Cairn read it before this round of checks (mains, CPU, memory). */
    machine: z
      .strictObject({ onBattery: z.boolean().nullable(), cpuPercent: z.number().nonnegative(), freeMemMiB: z.number().nonnegative(), totalMemMiB: z.number().nonnegative(), warning: z.string().max(300).optional() })
      .optional(),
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
    /** SP1 (item 21.3): the first failure's own lines, read by code from the runner's report (what the model is given). */
    excerpt: z.string().max(8_000).optional(),
    /** SP1: this run failed with the runner's stop-at-first-failure flag (named), so its counts are partial. */
    stoppedEarly: z.string().max(64).optional(),
    /**
     * SP1 (item 21.6): not run again: it passed on exactly this state of the project at `at` (the counts are that run's).
     * `rule` says what the state's fingerprint covers.
     */
    notRerun: z.strictObject({ at: z.string().max(40), rule: z.string().max(400) }).optional(),
    /** SP1: the run with that flag failed and reported no failure Cairn could find, so it was run again without it. */
    bailRerun: z.boolean().optional(),
    /** SP2: each test the runner reported by name in this run (a `criteria` run), as Cairn read it from the output. */
    tests: z.array(z.strictObject({ name: z.string().max(600), state: z.enum(["passed", "failed", "skipped"]) })).max(500).optional(),
  }),
  /**
   * SP2 (Ramin's policy items 15 and 22.1): the task's acceptance criteria, "This task is done when…", set before the
   * model changes anything but a test. Written by the model's `criteria` call (`by: "model"`, with its `callId`) and
   * again each time the person adds, removes or edits one (`by: "user"`); the latest one in the task is the contract.
   * `wait` says Cairn held the work for the person to confirm it, and why (the rule is code's, D-SP2-01);
   * `confirmed` that the person confirmed it.
   */
  /**
   * SP2 (Ramin's answer to SP1's question 3): a check the person marked timing-sensitive was not started, because the
   * machine guard warned (`warning`, in plain words). Cairn asks once per task; `asked` is false when the person had
   * already chosen to wait in this task. Nothing is skipped: `check.released` follows before it runs.
   */
  "check.held": z.strictObject({ kind: CheckKind, command: z.string().max(4096), warning: z.string().max(300), asked: z.boolean() }),
  /** SP2: the person's answer to a held check, for the rest of the task: wait for mains and a quiet machine, or run now. */
  "check.hold.answered": z.strictObject({ choice: z.enum(["wait", "now"]) }),
  /** ST2: user confirmation is available for a timing recommendation stored under the confirmed command. */
  "check.timing.suggested": z.strictObject({ kind: CheckKind }),
  /** SP2: the held check starts: the person said run it now, or the machine is on mains and quiet again. */
  "check.released": z.strictObject({ kind: CheckKind, by: z.enum(["person", "machine"]), waitedMs: z.number().nonnegative() }),
  /** SP2 (item 22.3): the separate checker's verdict on each criterion (or why it could not judge). */
  "checker.reported": CheckerReport,
  "task.size.observed": z.strictObject({ modelId: z.string().max(200), estimate: TaskSizeEstimate, filesChanged: z.number().int().nonnegative(), fileThreshold: z.number().int().positive(), observedSize: z.enum(["small", "large"]) }),
  "criteria.defined": z.strictObject({
    estimate: TaskSizeEstimate.optional(),
    criteria: z.array(Criterion).max(16),
    by: z.enum(["model", "user"]),
    callId: z.string().max(64).optional(),
    wait: z.strictObject({ reason: z.string().max(300) }).optional(),
    confirmed: z.boolean().optional(),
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
  /**
   * SP1 (item 21.5): this session's heavy job (a test suite, a build, packaging) waits for another session's, so the two
   * do not run together. Written again when the job it waits behind changes. `leftMs` from that job's times (21.1).
   */
  "heavy.waiting": z.strictObject({
    command: z.string().max(4096),
    holderSessionId: z.string().min(1).max(64),
    holderTitle: z.string().max(400),
    holderCommand: z.string().max(4096),
    leftMs: z.number().nonnegative().optional(),
  }),
  /** SP1: the wait ended and the heavy job starts now. */
  "heavy.acquired": z.strictObject({
    command: z.string().max(4096),
    waitedMs: z.number().nonnegative(),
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
    /**
     * Q1 (item 28): when it is read. `after` (absent: the same) when this task ends, P8's queue; `now` at the first safe
     * point (between two steps: after a tool result, before the next model call); `stop` the model's current step is
     * stopped and the message read at once. Legacy held messages keep their original timing.
   */
    when: QueueWhen.optional(),
    held: z.string().max(300).optional(),
  }),
  /** Q1 (item 28): the person edited a queued message, changed when it is read, or moved it in the queue. */
  "queue.changed": z.strictObject({
    queueId: z.string().min(1).max(64),
    text: z.string().min(1).max(1_000_000).optional(),
    when: QueueWhen.optional(),
    held: z.string().max(300).optional(),
    /** Its new place in the queue (0 is read first). */
    index: z.number().int().nonnegative().optional(),
  }),
  "queue.removed": z.strictObject({
    queueId: z.string().min(1).max(64),
    reason: z.enum(["sent", "removed"]),
  }),
  /**
   * Q1 (item 32.2): the question card. The shape is the app's, checked by code before it is shown: a title, 1 to 4
   * questions, each one sentence with 2 to 4 options (each with one line of what follows from it), the recommended
   * option first with its reason, and always room for a free answer. `going`: the work goes on while it is open (the
   * app allows only the steps in `blocks`'s complement, item 32.4); otherwise the work stopped for it. `defaultAt`: when
   * an unanswered card goes on with its recommended options (only when every question on it can be undone, item 32.5).
   */
  "ask.opened": z.strictObject({
    askId: z.string().min(1).max(64),
    callId: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    questions: z.array(AskQuestion).min(1).max(4),
    going: z.boolean(),
    /** The task-list steps that wait for the answer (by id), and how many other steps go on meanwhile. */
    blocks: z.array(z.string().max(64)).max(64),
    others: z.number().int().nonnegative(),
    defaultAt: IsoUtc.optional(),
    replacementModels: z.array(z.string().max(200).nullable()).min(2).max(4).optional(),
    /** App-owned project follow-up selector; IDs remain data and are validated again when chosen. */
    workChoices: z.array(z.strictObject({ workId: Ulid, childSessionId: Ulid, title: z.string().max(120), status: z.string().max(40) })).min(2).max(4).optional(),
  }),
  /**
   * Q1: the card was answered: by the person (one click on an option, or their own words), by its default after its
   * time (`default`, marked on the proof card), or closed with the turn (`cancelled`). `remember`: the person ticked
   * "Remember for this project" and the answers were filed in the project's memory (`memoryIds`).
   */
  "ask.answered": z.strictObject({
    askId: z.string().min(1).max(64),
    answers: z.array(z.strictObject({ questionId: z.string().max(16), text: z.string().max(4000), option: z.number().int().nonnegative().optional(), skipped: z.boolean().optional() })).max(4),
    by: z.enum(["user", "default", "cancelled"]),
    remember: z.boolean(),
    memoryIds: z.array(z.string().max(64)).max(4).optional(),
  }),
  /**
   * Q1 (item 32.1): a gate stopped a question before it was asked. `answered_before`: the project's memory holds the
   * person's answer (the model is told it as data; it never opens a permission). `look_first`: the project's own files
   * can answer it, and the tool refused until the model looked.
   */
  "ask.gated": z.strictObject({
    callId: z.string().min(1).max(64),
    gate: z.enum(["answered_before", "look_first"]),
    question: z.string().max(400),
    text: z.string().max(2000),
    memoryId: z.string().max(64).optional(),
    answeredOn: z.string().max(40).optional(),
  }),
  /**
   * Q1 (item 32.3): a decision that can be undone, made by the model without stopping the work: "I assumed … because …".
   * `tasks`: the steps that depend on it (redone if the person changes it). Every assumption is on the proof card.
   */
  "assumption.made": z.strictObject({
    assumptionId: z.string().min(1).max(64),
    callId: z.string().min(1).max(64),
    question: z.string().max(400),
    assumed: z.string().max(400),
    reason: z.string().max(400),
    options: z.array(z.string().max(120)).max(4),
    tasks: z.array(z.string().max(64)).max(64),
  }),
  /** Q1: the person changed an assumption; the dependent steps are given back as pending, with what to redo. */
  "assumption.changed": z.strictObject({
    assumptionId: z.string().min(1).max(64),
    to: z.string().min(1).max(400),
  }),
  /**
   * Q1 (items 28, 32.4): what reached the model at a safe point while it worked (between two steps, after a tool
   * result and before the next model call): the person's messages (merged when several were waiting), an answer to an
   * open question, or a changed assumption. The model reads `text` there; the ids say what it carried.
   */
  "midwork.delivered": z.strictObject({
    what: z.enum(["message", "answer", "assumption"]),
    ids: z.array(z.string().max(64)).min(1).max(64),
    // A single queue message can be 1,000,000 characters, plus the delivery note and step label.
    text: z.string().max(1_002_000),
    /** `stop`: a message that stopped the model's step to be read (item 28's "Stop and read this"). */
    stopped: z.boolean().optional(),
  }),
  /**
   * Q1 (items 32.8, 26.4): the work really stopped for the person (a question with no other step to go on with, a
   * permission question, a held check). What the Windows notification says comes from here; a question open while the
   * work goes on writes no such event (a quiet badge on the session instead).
   */
  "work.waiting": z.strictObject({
    kind: z.enum(["question", "permission", "hold"]),
    text: z.string().max(400),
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
    withdrawn: z.boolean().optional(),
    reason: z.string().max(2000),
  }),
  "usage.recorded": z.strictObject({
    requestId: z.string().max(128),
    modelId: z.string().max(200),
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
    tokensCached: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative().optional(),
    reasoningTokens: z.number().int().nonnegative().optional(),
    reportedCost: z.number().nonnegative().optional(),
    cost: z.number().nonnegative(),
    currency: z.string().max(8),
    estimated: z.boolean(),
  }),
  /**
   * The knowledge engine put a lesson in front of the model (P9): from `preflight` at the start of a task, or from
   * `search_lessons` with an error's exact text. The lesson is data (its trust word is a label of evidence, never an
   * instruction); `title`, `rule`, `trust` and `page` are what UpFork sent, kept for the provenance row.
   */
  "lesson.applied": z.strictObject({
    lessonNumber: z.string().max(32),
    trigger: z.enum(["preflight", "error"]),
    stepId: Ulid.nullable(),
    title: z.string().max(300).optional(),
    rule: z.string().max(600).optional(),
    trust: z.enum(["unverified", "published", "confirmed", "approved", "doubtful", "outdated"]).optional(),
    page: z.string().max(400).optional(),
    /** The call whose failure it was found for (trigger `error`). */
    callId: z.string().max(64).optional(),
  }),
  /** "Helped" / "Did not help" (P9). `sent`: the person also chose to send it to UpFork, and what came of it. */
  "lesson.rated": z.strictObject({
    lessonNumber: z.string().max(32),
    /** The exact turn that received this lesson; ties the later user rating to that turn's proof card. */
    applicationTurnId: Ulid.optional(),
    helped: z.boolean(),
    sent: z.boolean().optional(),
    words: z.string().max(800).optional(),
  }),
  /**
   * P9: what the knowledge engine did at a point of the task, so the session shows it and the model is told plainly.
   * `skipped` with `state`: off (the master switch, the session's "knowledge off" mark), off for the project, the
   * quota spent (until `renewsAt`), UpFork unreachable, or turned off by UpFork; the session carries on either way.
   */
  "knowledge.checked": z.strictObject({
    /** `draft` (P9b): a solved error was not drafted because the project is marked "no lessons from this project". */
    trigger: z.enum(["preflight", "error", "products", "draft"]),
    outcome: z.enum(["lessons", "none", "skipped"]),
    state: z.enum(["off", "project_off", "signed_out", "unavailable", "spent", "unreachable"]).optional(),
    words: z.string().max(800).optional(),
    count: z.number().int().nonnegative(),
    /** For `error`: the local error text (never necessarily sent) and the call that failed. */
    query: z.string().max(400).optional(),
    callId: z.string().max(64).optional(),
    /** The command or check that failed, so its later pass can be recognised as the fix. */
    command: z.string().max(2000).optional(),
    renewsAt: z.string().max(40).optional(),
  }),
  /** P9, install before writing: UpFork products that may fit the component the task asks for (data, an offer). */
  "knowledge.products": z.strictObject({
    products: z
      .array(z.strictObject({ slug: z.string().max(200), title: z.string().max(300), summary: z.string().max(600), price: z.string().max(120), license: z.string().max(120), url: z.string().max(400) }))
      .max(3),
  }),
  /**
   * P9 (policy item 14): an error no lesson covered was solved in this session, so Cairn drafted a bare lesson for the
   * person to read, edit and send. Nothing is sent until they do (`lesson.sent`).
   */
  "lesson.drafted": z.strictObject({
    draftId: z.string().max(64),
    query: z.string().max(400),
    callId: z.string().max(64).optional(),
    fields: z.record(z.string().max(40), z.string().max(4000)),
    /**
     * P9b: what the scrubber replaced on this computer before the person read it (paths under the home folder, the user
     * and computer names, e-mail addresses, secret-shaped values, the project folder's name). Local only: never sent.
     */
    replaced: z
      .array(z.strictObject({ kind: z.enum(["home", "path", "user", "computer", "email", "secret", "project"]), from: z.string().max(200), to: z.string().max(80), count: z.number().int().positive() }))
      .max(50)
      .optional(),
  }),
  "lesson.sent": z.strictObject({
    draftId: z.string().max(64),
    outcome: z.enum(["sent", "failed", "dismissed"]),
    words: z.string().max(800),
    upforkDraftId: z.string().max(64).optional(),
    /** P9b: the person's button ("Send and publish" true, "Draft only" false), and what UpFork made of it. */
    publish: z.boolean().optional(),
    state: z.string().max(40).optional(),
    number: z.string().max(16).optional(),
    notPublished: z.string().max(800).optional(),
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
  /**
   * M1: memories put in front of the model, by id, with why each came (the timeline's "N memories were used"). `card`:
   * the short card in the system prompt (chosen once per session so the cache holds); `task`: recalled at a task's
   * start from its words and the files it names; `tool`: the model's own `recall`. The memories' words are read from
   * the encrypted store when a request is built, so a memory deleted or edited later is never sent as it was.
   */
  "memory.recalled": z.strictObject({
    kind: z.enum(["card", "task", "tool"]),
    items: z
      .array(
        z.strictObject({
          memoryId: z.string().min(1).max(64),
          layer: z.enum(["person", "project", "history"]),
          type: z.string().max(40),
          why: z.string().max(300),
          chars: z.number().int().nonnegative(),
        }),
      )
      .max(64),
    /** Memories left out because they name a file that no longer exists (marked stale on the Memory page). */
    stale: z.number().int().nonnegative().optional(),
    /** Memory did nothing here: the master switch off, this project's switch off, or secure storage locked. */
    off: z.enum(["off", "project_off", "unavailable"]).optional(),
    callId: z.string().max(64).optional(),
  }),
  /**
   * M1: what the filing step did at the end of a task, by code from this log: the memories it filed (by id and kind),
   * the ones it confirmed or replaced, and how many it skipped because they looked like a secret. Never the words.
   */
  "memory.filed": z.strictObject({
    filed: z.array(z.strictObject({ memoryId: z.string().min(1).max(64), layer: z.enum(["person", "project", "history"]), type: z.string().max(40), how: z.string().max(200) })).max(64),
    confirmed: z.number().int().nonnegative(),
    replaced: z.number().int().nonnegative(),
    skippedSecret: z.number().int().nonnegative(),
    strengthened: z.number().int().nonnegative().optional(),
    weakened: z.number().int().nonnegative().optional(),
  }),
  /**
   * M2 (policy item 24): what Cairn knew about the project at a task's start, made by code: the map as this tier reads
   * it (inside its data block), the counts, and "what changed since last time" at a session's start. Written once per
   * session and again only when the project's structure changed, so the request's prefix stays the same. A lasting
   * note's words are not here (they are read from the encrypted store when a request is built): only their ids.
   */
  "project.known": z.strictObject({
    map: z.string().max(24_000),
    tier: z.enum(["frontier", "strong", "fast", "unknown"]),
    chars: z.number().int().nonnegative(),
    ceiling: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
    symbols: z.number().int().nonnegative(),
    /** Whether the map was made again for this task (the structure changed) or reused as stored. */
    rebuilt: z.boolean(),
    /** The symbol index was still being built for the first time when the task started (its tools wait for it). */
    building: z.boolean().optional(),
    notes: z.array(z.string().min(1).max(64)).max(64),
    /** "What changed since last time" (the session's first task only; absent when nothing changed or there is no last time). */
    changed: z
      .strictObject({
        text: z.string().max(4_000),
        commits: z.number().int().nonnegative(),
        authors: z.array(z.string().max(200)).max(20),
        uncommitted: z.number().int().nonnegative(),
        touched: z.number().int().nonnegative(),
        git: z.boolean(),
        since: z.string().max(40),
      })
      .optional(),
    /** Knowing did nothing here: the master switch, this project's switch, or secure storage locked. */
    off: z.enum(["off", "project_off", "unavailable"]).optional(),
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
    /** The model that attacked (its display name). */
    modelId: z.string().max(200),
    /**
     * P14 (Ramin, D-P14-02): the model that wrote the comparison, and whether the same model did both (only one model
     * is set up). Absent in logs written before P14.
     */
    writerModelId: z.string().max(200).optional(),
    sameModel: z.boolean().optional(),
  }),
  /** The person confirmed a choice (written to the project's docs/DECISIONS.md), or skipped and decides the stack themself. */
  "architecture.decided": z.strictObject({
    outcome: z.enum(["decided", "skipped"]),
    chosen: z.string().max(200).optional(),
    path: z.string().max(4096).optional(),
    hash: Sha256.optional(),
  }),
  /**
   * P14, orchestration (brief §10): the leader started a worker, a child session with its own fresh context and a
   * written brief. `by` says what allowed it: the standing permission of this task, or the person's yes to this one.
   */
  "worker.spawned": z.strictObject({
    childSessionId: Ulid,
    brief: z.string().max(100_000),
    callId: z.string().max(64).optional(),
    title: z.string().max(400).optional(),
    modelId: z.string().max(200).optional(),
    folders: z.array(z.string().max(4096)).max(64).optional(),
    environmentId: z.string().max(64).optional(),
    by: z.enum(["standing", "user"]).optional(),
    workId: Ulid.optional(),
    workStepId: Ulid.optional(),
    workAttemptId: Ulid.optional(),
  }),
  /**
   * P14: how a worker ended, judged by the checks that ran and never by its report. `claimed` is what its own last words
   * said (success or not); `verified` is true only when the checks that define done passed after its last change.
   */
  "worker.reported": z.strictObject({
    childSessionId: Ulid,
    claimed: z.boolean(),
    verified: z.boolean(),
    callId: z.string().max(64).optional(),
    title: z.string().max(400).optional(),
    verdict: z.enum(["done", "failed", "not_verified"]).optional(),
    /** The checks as they ran, in one line ("test: 4 passed, 1 failed (exit 1)"). */
    checks: z.string().max(2000).optional(),
    /** Where the worker is stuck, in plain words (from its card), when it did not finish. */
    stuck: z.string().max(4000).optional(),
    /** The worker changed files; `covered`: in the leader's own folders, so the leader's final checks run over them too. */
    changed: z.boolean().optional(),
    covered: z.boolean().optional(),
    /** What the worker cost, by model (from its own `usage.recorded`). */
    byModel: z.array(z.strictObject({ modelId: z.string().max(200), cost: z.number().nonnegative(), tokensIn: z.number().int().nonnegative(), tokensOut: z.number().int().nonnegative(), requests: z.number().int().nonnegative(), priced: z.boolean() })).max(32).optional(),
    outcome: z.string().max(64).optional(),
  }),
  /**
   * P14: before a task that could be split, the three-way offer with its forecasts (brief §10): the strong model alone,
   * one cheaper model for the whole task, the orchestra. Estimates, labelled as such, compared later with the real cost.
   */
  "orchestra.offered": z.strictObject({
    callId: z.string().min(1).max(64),
    parts: z.array(z.strictObject({ title: z.string().max(400), brief: z.string().max(20_000), folder: z.string().max(4096).optional(), files: z.array(z.string().max(4096)).max(64).optional() })).min(1).max(12),
    leaderModelId: z.string().max(200),
    workerModelId: z.string().max(200),
    options: z
      .array(
        z.strictObject({
          choice: z.enum(["alone", "cheap", "orchestra"]),
          /** The forecast cost in `currency`; null when a model's price is not known. */
          cost: z.number().nonnegative().nullable(),
          tokensIn: z.number().int().nonnegative(),
          tokensOut: z.number().int().nonnegative(),
          calls: z.number().int().nonnegative(),
          note: z.string().max(2000),
        }),
      )
      .length(3),
    currency: z.string().max(8),
    /** False when the orchestra is not cheaper than the strong model alone (the forecast says so plainly). */
    cheaper: z.boolean(),
    recommended: z.enum(["alone", "cheap", "orchestra"]),
    basis: z.string().max(2000),
  }),
  /** P14: how this task is done, chosen by the person or, with the setting on Automatic, by Cairn (with its reason). */
  "orchestra.chosen": z.strictObject({
    callId: z.string().min(1).max(64),
    choice: z.enum(["alone", "cheap", "orchestra"]),
    by: z.enum(["user", "auto"]),
    reason: z.string().max(2000).optional(),
  }),
  /**
   * P14 (Ramin, D-P14-01): the standing permission to start this task's workers without asking again. Granted when the
   * orchestra is accepted; taken back by the person at any moment (running workers go on; the next start asks).
   * It covers starting workers only, in the folders named: it never widens the mode, a guard, a question or the gate.
   */
  "orchestra.permission": z.strictObject({
    state: z.enum(["granted", "revoked"]),
    by: z.enum(["user", "auto"]),
    covers: z.string().max(2000),
    folders: z.array(z.string().max(4096)).max(64),
  }),
  /** P14: the orchestrated task's forecast beside its real cost, with the real cost split by model (leader and workers). */
  "orchestra.result": z.strictObject({
    choice: z.enum(["alone", "cheap", "orchestra"]),
    forecast: z.number().nonnegative().nullable(),
    actual: z.number().nonnegative(),
    currency: z.string().max(8),
    byModel: z.array(z.strictObject({ modelId: z.string().max(200), cost: z.number().nonnegative(), tokensIn: z.number().int().nonnegative(), tokensOut: z.number().int().nonnegative(), requests: z.number().int().nonnegative(), priced: z.boolean() })).max(32),
    workers: z.number().int().nonnegative(),
    failingWorkers: z.number().int().nonnegative(),
    /** P14b: the waits of the leader and every worker together. */
    pauses: Pauses.optional(),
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
          /** SP1 (item 21.3): it failed and stopped at its first failure with this flag, so its counts are partial. */
          stoppedEarly: z.string().max(64).optional(),
          /** SP1 (item 21.6): not run again; green on exactly this version at this time (ISO), its counts from then. */
          notRerun: z.string().max(40).optional(),
          /** SP2 (item 22.2): how many times this check ran in the task, and when the line's own run ended (ISO). */
          runs: z.number().int().nonnegative().optional(),
          at: z.string().max(40).optional(),
          /** SP2 (item 22.2): the conditions of the line's own run, as Cairn read them (mains, CPU, memory). */
          conditions: z.string().max(200).optional(),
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
    /**
     * Q1 (items 32.3, 32.5): every decision taken in the task without the person's own answer: each assumption the model
     * made (and what the person changed it to), and each question that went on with its recommended answer because
     * nobody answered in time.
     */
    decisions: z
      .array(z.strictObject({ kind: z.enum(["assumption", "default"]), question: z.string().max(400), answer: z.string().max(400), changedTo: z.string().max(400).optional() }))
      .max(64)
      .optional(),
    /** SP1 (item 21.4): why the timings on this card cannot be trusted (on battery, a busy machine), when so. */
    machineWarning: z.string().max(300).optional(),
    /** SP1 (item 21.2): how the tests ran: only the affected ones in the rounds, the whole suite once at the end. */
    testScope: z.strictObject({ affectedRuns: z.number().int().nonnegative(), affectedFiles: z.number().int().nonnegative(), wholeRuns: z.number().int().nonnegative(), wholeAtEnd: z.boolean() }).optional(),
    /** P14: the workers of an orchestrated task, each judged by its own checks. */
    workers: z.array(z.strictObject({ sessionId: Ulid, title: z.string().max(400), verified: z.boolean(), verdict: z.enum(["done", "failed", "not_verified"]) })).max(64).optional(),
    /** P14b: how many times the task waited for the connection (or a sign-in) and for how long. */
    pauses: Pauses.optional(),
    /**
     * SP2 (item 22.4): the task's acceptance criteria as the formal list, each ticked by code with the evidence of the
     * check that proves it (the command, its exit code, the counts, the time, how many runs and under what conditions).
     * `setBeforeChange`: the contract existed before the task's first change to a file that is not a test.
     */
    contract: z
      .strictObject({
        criteria: z
          .array(
            z.strictObject({
              id: z.string().max(16),
              text: z.string().max(400),
              by: z.enum(["model", "user"]),
              proof: CriterionProof.optional(),
              state: CriterionState,
              /** Why it stands so, in plain words (the test was not in the run, no check is tied to it, ...). */
              why: z.string().max(400).optional(),
              evidence: z
                .strictObject({
                  command: z.string().max(4200),
                  exitCode: z.number().int(),
                  passed: z.number().int().nonnegative(),
                  failed: z.number().int().nonnegative(),
                  durationMs: z.number().nonnegative(),
                  at: z.string().max(40),
                  runs: z.number().int().nonnegative(),
                  conditions: z.string().max(200).optional(),
                  test: z.string().max(600).optional(),
                  seq: z.number().int().nonnegative(),
                })
                .optional(),
            }),
          )
          .max(16),
        waited: z.boolean(),
        confirmed: z.boolean(),
        setBeforeChange: z.boolean(),
        estimate: TaskSizeEstimate.optional(),
      })
      .optional(),
    /** SP2 (Ramin's answer to SP1's question 2): this card is of a run the person asked for, on the files as they were. */
    ranNow: z.boolean().optional(),
    /** SP2 (item 22.3): the separate checker's last report in the task, when one ran. */
    checker: CheckerReport.optional(),
    /**
     * SP2 (items 22.2, 22.4): what the model's final report claimed with a number, kept apart from what Cairn saw. A
     * claim about tests is compared with the counts Cairn observed; any other number is `supported` only when it names
     * its sample (how many runs or samples) and, for a time or a size, its conditions.
     */
    said: z
      .array(
        z.strictObject({
          text: z.string().max(400),
          kind: z.enum(["tests", "number"]),
          supported: z.boolean(),
          why: z.string().max(300).optional(),
          seen: z.string().max(300).optional(),
        }),
      )
      .max(32)
      .optional(),
  }),
  "desktop.power": z.strictObject({
    state: z.enum(["waiting", "countdown", "cancelled", "requested", "failed"]),
    at: z.number().int().positive().optional(),
  }),
  "error": z.strictObject({
    where: z.enum(["provider", "tool", "core", "db"]),
    code: z.string().max(128),
    message: z.string().max(10_000),
    retryable: z.boolean(),
    retry: z.strictObject({ attempt: z.number().int().positive(), maxAttempts: z.number().int().positive().optional() }).optional(),
    /** P14b: the same warning in its four parts, for the window. */
    notice: Notice.optional(),
  }),
  /**
   * P14b: the session stopped working because the path to the model is closed, the provider refuses this network, or a
   * sign-in ended. Nothing is lost: the turn stays open, and `connection.resumed` follows when the work goes on.
   */
  "connection.waiting": z.strictObject({
    reason: WaitReason,
    accountId: z.string().max(64),
    provider: z.string().max(200),
    failure: ProviderFailure,
    attempt: z.number().int().positive().optional(),
    offline: z.boolean().optional(),
    notice: Notice,
  }),
  /** P14b: the wait is over and the same request is sent again (or the person stopped it: `stopped`). */
  "connection.resumed": z.strictObject({
    reason: WaitReason,
    waitedMs: z.number().nonnegative(),
    /** Cheap checks made while waiting (no model call). */
    checks: z.number().int().nonnegative(),
    how: z.enum(["path_open", "network_changed", "signed_in", "woke", "stopped", "restart"]),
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
