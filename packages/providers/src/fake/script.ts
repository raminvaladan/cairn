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

export const FakeReply = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string(), thinking: z.string().optional() }),
  z.strictObject({ kind: z.literal("tool_calls"), text: z.string().optional(), calls: z.array(ToolCall).min(1) }),
  z.strictObject({ kind: z.literal("refusal"), text: z.string() }),
  z.strictObject({ kind: z.literal("empty") }),
  /** A provider error, rendered in the format's own error shape. */
  z.strictObject({
    kind: z.literal("error"),
    error: z.enum(["auth", "rate_limited", "quota", "context_too_long", "overloaded", "server", "region"]),
    retryAfterSeconds: z.number().nonnegative().optional(),
  }),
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
});
export type FakeTurn = z.infer<typeof FakeTurn>;

export const FakeScript = z.strictObject({
  /** Keys the fake accepts. A request with any other key gets the format's 401. Empty: every key is accepted. */
  acceptKeys: z.array(z.string()).default([]),
  /** Model ids the listing returns. */
  models: z.array(z.strictObject({ id: z.string(), displayName: z.string().optional() })).default([]),
  /** Make the model listing (`GET /v1/models`, what the connection test calls) fail with this provider error. */
  modelsError: z.enum(["auth", "rate_limited", "quota", "context_too_long", "overloaded", "server", "region"]).optional(),
  /** Hold the model listing's headers this long (to trip a first-byte timeout). */
  modelsDelayMs: z.number().int().nonnegative().optional(),
  /** Replies to chat requests, in order. */
  turns: z.array(FakeTurn).default([]),
  /** When the turns run out: repeat the last one (default) or answer with a provider error. */
  whenExhausted: z.enum(["repeat_last", "error"]).default("repeat_last"),
});
export type FakeScript = z.infer<typeof FakeScript>;
export type FakeScriptInput = z.input<typeof FakeScript>;

export function loadFakeScript(path: string): FakeScript {
  return FakeScript.parse(JSON.parse(readFileSync(path, "utf8")) as unknown);
}
