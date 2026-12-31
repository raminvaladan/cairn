/**
 * Renders a scripted reply in each provider's wire format, following the documented shapes (read 2026-11-12; see
 * `anthropic.ts` and `openai.ts`). Usage is deterministic: input is the request body's length / 4, cached input is the
 * part of the body shared byte-for-byte with the previous request of the same format (how a provider's prompt cache
 * behaves), output is the reply's length / 4.
 */
import type { ApiFormat } from "@cairn/protocol";
import type { FakeDelivery, FakeReply } from "./script.js";

export interface WireResponse {
  status: number;
  headers: Record<string, string>;
  events?: string[];
  body?: string;
  delivery?: FakeDelivery;
}

export interface RenderContext {
  requestNumber: number;
  inputChars: number;
  cachedChars: number;
  /** L1: the OpenAI format as an OpenRouter-style router speaks it (see the script's `dialect`). */
  dialect?: "openai" | "router";
  /** L1, router dialect: the reply's `usage.cost`. */
  cost?: number;
}

/** L1: a router's error envelope (numes.ai api-reference/errors, read 2026-11-17): `error.code` is the HTTP status. */
const ROUTER_ERRORS: Record<Extract<FakeReply, { kind: "error" }>["error"], [number, string, string]> = {
  provider_unavailable: [503, "provider_unavailable", "no provider is available"],
  insufficient_credits: [402, "insufficient_credits", "insufficient credits"],
  provider_overloaded: [429, "provider_overloaded", "model concurrency is full"],
  rate_limited: [429, "rate_limited", "rate limit reached"],
  auth: [401, "invalid_credentials", "invalid credentials"],
  context_too_long: [400, "invalid_request", "request exceeds the model's context length"],
  server: [500, "server", "internal server error"],
  overloaded: [503, "service_unavailable", "service temporarily unavailable"],
  quota: [402, "insufficient_credits", "insufficient credits"],
  region: [403, "forbidden", "forbidden"],
};

function routerError(kind: Extract<FakeReply, { kind: "error" }>["error"]): { status: number; envelope: Record<string, unknown> } {
  const [status, type, message] = ROUTER_ERRORS[kind];
  return { status, envelope: { error: { code: status, message, metadata: { error_type: type } } } };
}

const SSE = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" };
const JSON_H = { "content-type": "application/json" };
const tokens = (chars: number): number => Math.ceil(chars / 4);

function pieces(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

export function renderAuthError(format: ApiFormat): WireResponse {
  return format === "anthropic"
    ? {
        status: 401,
        headers: { ...JSON_H, "request-id": "req_fake_auth" },
        body: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" }, request_id: "req_fake_auth" }),
      }
    : {
        status: 401,
        headers: { ...JSON_H, "x-request-id": "req_fake_auth" },
        body: JSON.stringify({ error: { message: "Incorrect API key provided.", type: "invalid_request_error", param: null, code: "invalid_api_key" } }),
      };
}

export function renderModels(format: ApiFormat, models: { id: string; displayName?: string | undefined; listing?: Record<string, unknown> | undefined }[], dialect: "openai" | "router" = "openai"): WireResponse {
  if (format === "openai" && dialect === "router")
    return { status: 200, headers: JSON_H, body: JSON.stringify({ data: models.map((m) => ({ id: m.id, name: m.displayName ?? m.id, ...m.listing })) }) };
  if (format === "anthropic") {
    const data = models.map((m) => ({
      type: "model",
      id: m.id,
      display_name: m.displayName ?? m.id,
      created_at: "2026-09-21T00:00:00Z",
      max_input_tokens: null,
      max_tokens: null,
      capabilities: null,
    }));
    return { status: 200, headers: JSON_H, body: JSON.stringify({ data, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null, has_more: false }) };
  }
  return {
    status: 200,
    headers: JSON_H,
    body: JSON.stringify({ object: "list", data: models.map((m) => ({ id: m.id, object: "model", created: 1_686_935_002, owned_by: "organization-owner", shutdown_date: null })) }),
  };
}

const ERRORS: Record<"auth" | "rate_limited" | "quota" | "context_too_long" | "overloaded" | "server" | "region", { anthropic: [number, string, string, Record<string, unknown>?]; openai: [number, string, string | null, string] }> = {
  auth: { anthropic: [401, "authentication_error", "invalid x-api-key"], openai: [401, "invalid_request_error", "invalid_api_key", "Incorrect API key provided."] },
  rate_limited: { anthropic: [429, "rate_limit_error", "Number of request tokens has exceeded your per-minute rate limit"], openai: [429, "rate_limit_error", null, "Rate limit reached for requests"] },
  quota: {
    anthropic: [429, "rate_limit_error", "You have reached your API usage limits.", { error_code: "enforced_spend_limit_reached" }],
    openai: [429, "insufficient_quota", "credit_balance_exhausted", "Your organization has no prepaid credits remaining."],
  },
  context_too_long: { anthropic: [400, "invalid_request_error", "prompt is too long"], openai: [400, "invalid_request_error", "context_length_exceeded", "This model's maximum context length was exceeded."] },
  overloaded: { anthropic: [529, "overloaded_error", "Overloaded"], openai: [503, "service_unavailable_error", "server_is_overloaded", "The server is overloaded."] },
  server: { anthropic: [500, "api_error", "Internal server error"], openai: [500, "server_error", null, "The server had an error while processing your request."] },
  region: { anthropic: [403, "permission_error", "Your account does not have permission to use this API."], openai: [403, "invalid_request_error", null, "Country, region, or territory not supported."] },
};

export function renderReply(format: ApiFormat, reply: Exclude<FakeReply, { kind: "fixture" }>, stream: boolean, chunkChars: number, ctx: RenderContext): WireResponse {
  if (reply.kind === "error") {
    const retry = reply.retryAfterSeconds !== undefined ? { "retry-after": String(reply.retryAfterSeconds) } : {};
    if (format === "anthropic") {
      const [status, type, message, details] = ERRORS[(reply.error in ERRORS ? reply.error : "server") as keyof typeof ERRORS].anthropic;
      const id = `req_fake_${ctx.requestNumber}`;
      return { status, headers: { ...JSON_H, "request-id": id, ...retry }, body: JSON.stringify({ type: "error", error: { type, message, ...(details ? { details } : {}) }, request_id: id }) };
    }
    if (ctx.dialect === "router" || !(reply.error in ERRORS)) {
      const { status, envelope } = routerError(reply.error);
      return { status, headers: { ...JSON_H, "x-request-id": `req_fake_${ctx.requestNumber}`, ...retry }, body: JSON.stringify(envelope) };
    }
    const [status, type, code, message] = ERRORS[reply.error as keyof typeof ERRORS].openai;
    return { status, headers: { ...JSON_H, "x-request-id": `req_fake_${ctx.requestNumber}`, ...retry }, body: JSON.stringify({ error: { message, type, param: null, code } }) };
  }
  if (reply.kind === "stream_error") {
    const { envelope } = routerError(reply.error);
    const id = `gen-fake-${ctx.requestNumber}`;
    const chunk = (extra: Record<string, unknown>): string => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1_794_000_000, model: "fake-model", ...extra })}`;
    const events = [chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })];
    for (const p of pieces(reply.text, chunkChars)) events.push(chunk({ choices: [{ index: 0, delta: { content: p }, finish_reason: null }] }));
    events.push(chunk({ ...envelope, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] }), "data: [DONE]");
    return { status: 200, headers: { ...SSE, "x-request-id": `req_fake_${ctx.requestNumber}` }, events };
  }
  return format === "anthropic" ? anthropic(reply, stream, chunkChars, ctx) : openai(reply, stream, chunkChars, ctx);
}

function outputChars(reply: Exclude<FakeReply, { kind: "fixture" | "error" | "stream_error" }>): number {
  switch (reply.kind) {
    case "text":
      return reply.text.length + (reply.thinking?.length ?? 0);
    case "tool_calls":
      return (reply.text?.length ?? 0) + (reply.thinking?.length ?? 0) + reply.calls.reduce((n, c) => n + c.name.length + c.arguments.length, 0);
    case "refusal":
      return reply.text.length;
    case "empty":
      return 0;
  }
}

function anthropic(reply: Exclude<FakeReply, { kind: "fixture" | "error" | "stream_error" }>, stream: boolean, size: number, ctx: RenderContext): WireResponse {
  const id = `msg_fake_${ctx.requestNumber}`;
  const requestId = `req_fake_${ctx.requestNumber}`;
  const cached = tokens(ctx.cachedChars);
  const fresh = Math.max(0, tokens(ctx.inputChars) - cached);
  const out = tokens(outputChars(reply));
  const stopReason = (reply.kind === "text" || reply.kind === "tool_calls") && reply.cutAtLimit ? "max_tokens" : reply.kind === "tool_calls" ? "tool_use" : reply.kind === "refusal" ? "refusal" : "end_turn";
  const stopDetails = reply.kind === "refusal" ? { type: "refusal", category: null, explanation: reply.text } : null;
  const usageStart = { input_tokens: fresh, cache_creation_input_tokens: 0, cache_read_input_tokens: cached, output_tokens: 1 };
  const blocks: Record<string, unknown>[] = [];
  if (reply.kind === "text" && reply.thinking) blocks.push({ type: "thinking", thinking: reply.thinking, signature: `sig_fake_${ctx.requestNumber}` });
  if ((reply.kind === "text" || reply.kind === "tool_calls") && reply.text) blocks.push({ type: "text", text: reply.text });
  if (reply.kind === "tool_calls")
    reply.calls.forEach((c, i) => blocks.push({ type: "tool_use", id: c.id ?? `toolu_fake_${ctx.requestNumber}_${i}`, name: c.name, input: c.arguments }));

  if (!stream) {
    return {
      status: 200,
      headers: { ...JSON_H, "request-id": requestId },
      body: JSON.stringify({
        id,
        type: "message",
        role: "assistant",
        content: blocks.map((b) => (b["type"] === "tool_use" ? { ...b, input: safeParse(b["input"] as string) } : b)),
        model: "fake-model",
        stop_reason: stopReason,
        stop_sequence: null,
        stop_details: stopDetails,
        usage: { ...usageStart, output_tokens: out },
      }),
    };
  }
  const ev = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}`;
  const events = [ev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", content: [], model: "fake-model", stop_reason: null, stop_sequence: null, usage: usageStart } })];
  blocks.forEach((b, index) => {
    if (b["type"] === "thinking") {
      events.push(ev("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } }));
      for (const p of pieces(b["thinking"] as string, size)) events.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: p } }));
      events.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "signature_delta", signature: b["signature"] } }));
    } else if (b["type"] === "text") {
      events.push(ev("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }));
      if (index === 0) events.push(ev("ping", { type: "ping" }));
      for (const p of pieces(b["text"] as string, size)) events.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: p } }));
    } else {
      events.push(ev("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b["id"], name: b["name"], input: {} } }));
      events.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: "" } }));
      for (const p of pieces(b["input"] as string, size)) events.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: p } }));
    }
    events.push(ev("content_block_stop", { type: "content_block_stop", index }));
  });
  events.push(ev("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null, ...(stopDetails ? { stop_details: stopDetails } : {}) }, usage: { output_tokens: out } }));
  events.push(ev("message_stop", { type: "message_stop" }));
  return { status: 200, headers: { ...SSE, "request-id": requestId }, events };
}

function openai(reply: Exclude<FakeReply, { kind: "fixture" | "error" | "stream_error" }>, stream: boolean, size: number, ctx: RenderContext): WireResponse {
  const id = `chatcmpl-fake${ctx.requestNumber}`;
  const usage = {
    prompt_tokens: tokens(ctx.inputChars),
    completion_tokens: tokens(outputChars(reply)),
    total_tokens: tokens(ctx.inputChars) + tokens(outputChars(reply)),
    prompt_tokens_details: { cached_tokens: tokens(ctx.cachedChars), audio_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 },
    ...(ctx.dialect === "router" ? { cost: ctx.cost ?? 0, cost_details: { upstream_inference_cost: ctx.cost ?? 0 } } : {}),
  };
  // L1, router dialect: visible reasoning as `reasoning` beside `reasoning_details` entries carrying the same text.
  const router = ctx.dialect === "router";
  const thinking = router && (reply.kind === "text" || reply.kind === "tool_calls") ? (reply.thinking ?? "") : "";
  const details = router && (reply.kind === "text" || reply.kind === "tool_calls") ? (reply.reasoningDetails ?? []) : [];
  const finish = (reply.kind === "text" || reply.kind === "tool_calls") && reply.cutAtLimit ? "length" : reply.kind === "tool_calls" ? "tool_calls" : "stop";
  const text = reply.kind === "text" || reply.kind === "tool_calls" ? (reply.text ?? "") : "";
  const calls = reply.kind === "tool_calls" ? reply.calls.map((c, i) => ({ id: c.id ?? `call_fake_${ctx.requestNumber}_${i}`, name: c.name, arguments: c.arguments })) : [];
  const headers = { "x-request-id": `req_fake_${ctx.requestNumber}` };

  if (!stream) {
    return {
      status: 200,
      headers: { ...JSON_H, ...headers },
      body: JSON.stringify({
        id,
        object: "chat.completion",
        created: 1_741_569_952,
        model: "fake-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: calls.length > 0 && text === "" ? null : text,
              refusal: reply.kind === "refusal" ? reply.text : null,
              ...(thinking ? { reasoning: thinking } : {}),
              ...(details.length > 0 ? { reasoning_details: details } : thinking ? { reasoning_details: [{ type: "reasoning.text", text: thinking }] } : {}),
              ...(calls.length > 0 ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) } : {}),
            },
            logprobs: null,
            finish_reason: finish,
          },
        ],
        usage,
      }),
    };
  }
  const chunk = (delta: Record<string, unknown>, finishReason: string | null = null): string =>
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1_694_268_190, model: "fake-model", choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }], usage: null })}`;
  const events = [chunk({ role: "assistant", content: "" })];
  for (const p of pieces(thinking, size)) events.push(chunk({ reasoning: p, reasoning_details: [{ type: "reasoning.text", text: p }] }));
  // Signature-only and other stateful entries come after the text they belong to (numes.ai reasoning, "From a stream").
  for (const d of details) events.push(chunk({ reasoning_details: [d] }));
  for (const p of pieces(text, size)) events.push(chunk({ content: p }));
  if (reply.kind === "refusal") for (const p of pieces(reply.text, size)) events.push(chunk({ refusal: p }));
  calls.forEach((c, index) => {
    events.push(chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: "" } }] }));
    for (const p of pieces(c.arguments, size)) events.push(chunk({ tool_calls: [{ index, function: { arguments: p } }] }));
  });
  events.push(chunk({}, finish));
  events.push(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1_694_268_190, model: "fake-model", choices: [], usage })}`);
  events.push("data: [DONE]");
  return { status: 200, headers: { ...SSE, ...headers }, events };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}
