/**
 * The scripted fake provider's script format. A script is a JSON file: the keys it accepts, the models it lists, and
 * the replies it gives, one per chat request, in order. Each reply is written in the internal vocabulary (text, tool
 * calls, an error…) and rendered into whichever wire format the request used, or is a raw recorded fixture. Delivery
 * controls (delays, throttling, a stall, a dropped connection) apply to any reply. See the P4 Handover for usage.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

const ToolCall = z.strictObject({
  name: z.string().min(1),
  /** The arguments exactly as the model "sends" them: a JSON text (invalid JSON is allowed, to test that case). */
  arguments: z.string(),
  id: z.string().optional(),
});

/** Provider errors the fake can answer with. The last three are an OpenRouter-style router's (L1, numes.ai's docs). */
export const FakeErrorKind = z.enum(["auth", "rate_limited", "quota", "context_too_long", "overloaded", "server", "region", "provider_unavailable", "insufficient_credits", "provider_overloaded"]);

/** L1: structured reasoning state as a router streams it (`reasoning_details` entries). */
const ReasoningDetail = z.record(z.string(), z.unknown());

export const FakeReply = z.discriminatedUnion("kind", [
  /** `cutAtLimit`: the reply stops at the output-token limit (Anthropic `max_tokens`, OpenAI `length`). */
  z.strictObject({ kind: z.literal("text"), text: z.string(), thinking: z.string().optional(), reasoningDetails: z.array(ReasoningDetail).optional(), cutAtLimit: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("tool_calls"), cutAtLimit: z.boolean().optional(), text: z.string().optional(), calls: z.array(ToolCall).min(1), thinking: z.string().optional(), reasoningDetails: z.array(ReasoningDetail).optional() }),
  z.strictObject({ kind: z.literal("refusal"), text: z.string() }),
  z.strictObject({ kind: z.literal("empty") }),
  /** A provider error, rendered in the format's own error shape. */
  z.strictObject({
    kind: z.literal("error"),
    error: FakeErrorKind,
    retryAfterSeconds: z.number().nonnegative().optional(),
  }),
  /**
   * L1: a stream that starts (status 200), sends `text`, then fails in-band: a final chunk with a top-level `error`
   * and `finish_reason: "error"`, then `[DONE]` (the router's shape; OpenAI format only).
   */
  z.strictObject({ kind: z.literal("stream_error"), text: z.string(), error: FakeErrorKind }),
  /** Replay a recorded fixture file (relative to the script, or absolute) as it is. */
  z.strictObject({ kind: z.literal("fixture"), file: z.string() }),
]);
export type FakeReply = z.infer<typeof FakeReply>;

export const FakeDelivery = z.strictObject({
  /** Wait before sending the response's headers. */
  headersDelayMs: z.number().int().nonnegative().optional(),
  /** Wait between two stream events. */
  eventDelayMs: z.number().int().nonnegative().optional(),
  /** Throttle the body to this many bytes per second, written in `sliceBytes` pieces. */
  bytesPerSecond: z.number().int().positive().optional(),
  sliceBytes: z.number().int().positive().optional(),
  /** After this many stream events, destroy the connection (a reset mid-stream). */
  dropAfterEvents: z.number().int().nonnegative().optional(),
  /** After this many stream events, end the response cleanly but early (the stream never finishes). */
  endAfterEvents: z.number().int().nonnegative().optional(),
  /** After `afterEvents` events, go silent for `ms` (to trip an idle timeout), then carry on. */
  stall: z.strictObject({ afterEvents: z.number().int().nonnegative(), ms: z.number().int().positive() }).optional(),
});
export type FakeDelivery = z.infer<typeof FakeDelivery>;

export const FakeTurn = z.strictObject({
  reply: FakeReply,
  delivery: FakeDelivery.optional(),
  /** Chunk the text into pieces of this many characters (default 8): more pieces, more stream events. */
  chunkChars: z.number().int().positive().optional(),
  /** L1, router dialect: the `usage.cost` this reply reports (default 0: a free model). */
  cost: z.number().nonnegative().optional(),
});
export type FakeTurn = z.infer<typeof FakeTurn>;

export const FakeScript = z.strictObject({
  /** Keys the fake accepts. A request with any other key gets the format's 401. Empty: every key is accepted. */
  acceptKeys: z.array(z.string()).default([]),
  /**
   * L1: `openai` speaks OpenAI's own shapes; `router` an OpenRouter-style router's (numes.ai, read 2026-11-17):
   * reasoning in `delta.reasoning` beside `reasoning_details`, `usage.cost`, errors as `{ error: { code: <status>,
   * message, metadata: { error_type } } }`, and a model listing with limits, prices and capabilities.
   */
  dialect: z.enum(["openai", "router"]).default("openai"),
  /** Model ids the listing returns; `listing` is merged into a router's row (context_length, pricing, and so on). */
  models: z.array(z.strictObject({ id: z.string(), displayName: z.string().optional(), listing: z.record(z.string(), z.unknown()).optional() })).default([]),
  /** Make the model listing (`GET /v1/models`, what the connection test calls) fail with this provider error. */
  modelsError: FakeErrorKind.optional(),
  /** L1: only the first N listings fail with `modelsError` (or are cut, without one); the rest answer. */
  modelsFailFirst: z.number().int().nonnegative().optional(),
  /** Hold the model listing's headers this long (to trip a first-byte timeout). */
  modelsDelayMs: z.number().int().nonnegative().optional(),
  /** Replies to chat requests, in order. */
  turns: z.array(FakeTurn).default([]),
  /** Independent response for Cairn's short follow-up suggestion request; does not consume turns. */
  followupSuggestion: z.string().max(240).default(""),
  sessionTitleSuggestion: z.string().max(80).default(""),
  /** When the turns run out: repeat the last one (default) or answer with a provider error. */
  whenExhausted: z.enum(["repeat_last", "error"]).default("repeat_last"),
});
export type FakeScript = z.infer<typeof FakeScript>;
export type FakeScriptInput = z.input<typeof FakeScript>;

export function loadFakeScript(path: string): FakeScript {
  return FakeScript.parse(JSON.parse(readFileSync(path, "utf8")) as unknown);
}
