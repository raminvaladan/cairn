/**
 * The OpenAI-compatible adapter (brief §4.1): Chat Completions with streaming and tools — the wide door that OpenAI,
 * routers and local servers share.
 *
 * Written from OpenAI's documentation read on 2026-11-12 (developers.openai.com/api/reference/…/chat/completions
 * create and streaming-events, …/models list, …/docs/guides/error-codes, rate-limits, prompt-caching, function-calling;
 * docs/STACK.md lists each). Where the docs name a field but show no literal example (the error body, the final usage
 * chunk, a streamed refusal), the shape is built from the documented field names and marked so in the fixtures.
 * Nothing about a model is here: limits, prices and wire quirks come from the passport.
 */
import type { ChatMessage, ContentPart, StopReason } from "@cairn/protocol";
import { dig, int, joinUrl, str, tryJson, type Adapter, type AdapterEvent, type Endpoint, type ListedModel } from "./adapter.js";
import { PLAIN, ProviderError, parseRetryAfter, safeProviderText } from "./errors.js";
import { parseSse } from "./sse.js";
import type { HttpRequest } from "./transport.js";

const FINISH: Record<string, StopReason> = {
  stop: "end",
  length: "max_tokens",
  tool_calls: "tool_use",
  function_call: "tool_use",
  content_filter: "refusal",
};

/** Billing and quota 429s are told apart by `error.code` ("inspect `error.code`", error-codes guide). */
const QUOTA_CODES = new Set([
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "insufficient_quota",
]);

function headers(endpoint: Endpoint): Record<string, string> {
  return { authorization: `Bearer ${endpoint.apiKey}`, "content-type": "application/json", accept: "application/json" };
}

function imagePart(p: Extract<ContentPart, { type: "image" }>): Record<string, unknown> {
  return { type: "image_url", image_url: { url: `data:${p.mediaType};base64,${p.data}` } };
}

/** One internal message can become several wire messages: tool results are `tool` messages of their own. */
function wireMessages(m: ChatMessage): Record<string, unknown>[] {
  if (m.role === "assistant") {
    const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
    const calls = m.content.flatMap((p) =>
      p.type === "tool_call" ? [{ id: p.id, type: "function", function: { name: p.name, arguments: p.rawInput ?? JSON.stringify(p.input) } }] : [],
    );
    // "content … Required unless tool_calls … is specified." Thinking does not travel back in this format.
    return [{ role: "assistant", content: text === "" && calls.length > 0 ? null : text, ...(calls.length > 0 ? { tool_calls: calls } : {}) }];
  }
  const out: Record<string, unknown>[] = [];
  const rest: ContentPart[] = [];
  for (const p of m.content) {
    if (p.type !== "tool_result") {
      rest.push(p);
      continue;
    }
    if (typeof p.content === "string") {
      out.push({ role: "tool", tool_call_id: p.toolCallId, content: p.isError ? `Error: ${p.content}` : p.content });
    } else {
      const text = p.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      out.push({ role: "tool", tool_call_id: p.toolCallId, content: p.isError ? `Error: ${text}` : text });
      // Images from a tool go in a user message after it: a `tool` message carries text parts only.
      for (const c of p.content) if (c.type === "image") rest.push(c);
    }
  }
  if (rest.length > 0) {
    const onlyText = rest.every((p) => p.type === "text");
    out.push({
      role: "user",
      content: onlyText
        ? rest.map((p) => (p.type === "text" ? p.text : "")).join("")
        : rest.flatMap((p) => (p.type === "text" ? [{ type: "text", text: p.text }] : p.type === "image" ? [imagePart(p)] : [])),
    });
  }
  return out;
}

export const openaiAdapter: Adapter = {
  format: "openai",

  chatRequest(endpoint, request, passport, stream): HttpRequest {
    // Fixed key order with `messages` last: the cache test checks two requests share their bytes up to the change.
    const body: Record<string, unknown> = { model: request.model };
    body[passport.wire?.maxTokensField ?? "max_completion_tokens"] = request.maxOutputTokens;
    if (request.reasoning && passport.thinking === "effort" && request.reasoning.effort) body["reasoning_effort"] = request.reasoning.effort;
    if (request.temperature !== undefined && passport.thinking !== "effort") body["temperature"] = request.temperature;
    if (request.tools.length > 0) {
      body["tools"] = request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
      const choice = request.toolChoice ?? "auto";
      body["tool_choice"] =
        typeof choice === "object" ? (passport.tools.forced ? { type: "function", function: { name: choice.name } } : "auto") : choice === "required" && !passport.tools.forced ? "auto" : choice;
      body["parallel_tool_calls"] = request.parallelToolCalls ?? passport.tools.parallel;
    }
    if (stream) {
      body["stream"] = true;
      // "an additional chunk will be streamed before the data: [DONE] message" with the whole request's usage.
      if (passport.wire?.streamUsage !== false) body["stream_options"] = { include_usage: true };
    }
    body["messages"] = [...request.system.map((b) => ({ role: "system", content: b.text })), ...request.messages.flatMap(wireMessages)];
    return { url: joinUrl(endpoint.baseUrl, "chat/completions"), method: "POST", headers: headers(endpoint), body: JSON.stringify(body) };
  },

  async *parseStream(chunks) {
    let stop: { reason: StopReason; raw: string } | undefined;
    let started = false;
    let refused = false;
    const tools = new Set<number>();
    for await (const sse of parseSse(chunks)) {
      if (sse.data === "[DONE]") {
        yield { type: "stop", reason: stop?.reason ?? "other", raw: stop?.raw ?? "" };
        return;
      }
      const data = tryJson(sse.data);
      if (data === undefined) continue;
      if (dig(data, "error") !== undefined) throw errorFrom(0, {}, data);
      if (!started) {
        started = true;
        yield { type: "start", model: str(dig(data, "model")) };
      }
      const usage = dig(data, "usage");
      if (usage && typeof usage === "object") yield usageEvent(usage);
      const choice = dig(data, "choices", 0);
      if (!choice) continue;
      const delta = dig(choice, "delta");
      const content = str(dig(delta, "content"));
      if (content) yield { type: "text", delta: content };
      const refusal = str(dig(delta, "refusal"));
      if (refusal) {
        refused = true;
        yield { type: "refusal", delta: refusal };
      }
      const calls = dig(delta, "tool_calls");
      if (Array.isArray(calls)) {
        for (const call of calls) {
          const index = int(dig(call, "index")) ?? 0;
          if (!tools.has(index)) {
            tools.add(index);
            yield { type: "tool.start", index, id: str(dig(call, "id")) ?? `call_${index}`, name: str(dig(call, "function", "name")) ?? "" };
          }
          const args = str(dig(call, "function", "arguments"));
          if (args) yield { type: "tool.delta", index, delta: args };
        }
      }
      const finish = str(dig(choice, "finish_reason"));
      if (finish) stop = { reason: refused ? "refusal" : (FINISH[finish] ?? "other"), raw: finish };
    }
    // Some compatible servers end without `[DONE]`: a clean end after a finish reason is complete; before one it is not.
    if (stop) yield { type: "stop", reason: stop.reason, raw: stop.raw };
  },

  parseResponse(json) {
    const events: AdapterEvent[] = [{ type: "start", model: str(dig(json, "model")) }];
    const msg = dig(json, "choices", 0, "message");
    const content = str(dig(msg, "content"));
    if (content) events.push({ type: "text", delta: content });
    const refusal = str(dig(msg, "refusal"));
    if (refusal) events.push({ type: "refusal", delta: refusal });
    const calls = dig(msg, "tool_calls");
    if (Array.isArray(calls)) {
      calls.forEach((call: unknown, index) => {
        events.push({ type: "tool.start", index, id: str(dig(call, "id")) ?? `call_${index}`, name: str(dig(call, "function", "name")) ?? "" });
        events.push({ type: "tool.delta", index, delta: str(dig(call, "function", "arguments")) ?? "" });
      });
    }
    const usage = dig(json, "usage");
    if (usage && typeof usage === "object") events.push(usageEvent(usage));
    const raw = str(dig(json, "choices", 0, "finish_reason")) ?? "";
    events.push({ type: "stop", reason: refusal ? "refusal" : (FINISH[raw] ?? "other"), raw });
    return events;
  },

  mapError(status, hdrs, body) {
    return errorFrom(status, hdrs, tryJson(body));
  },

  modelsRequest(endpoint) {
    const h = headers(endpoint);
    delete h["content-type"];
    return { url: joinUrl(endpoint.baseUrl, "models"), method: "GET", headers: h };
  },

  parseModels(json) {
    const data = dig(json, "data");
    const models: ListedModel[] = Array.isArray(data) ? data.flatMap((m: unknown) => (str(dig(m, "id")) ? [{ id: str(dig(m, "id")) as string }] : [])) : [];
    return { models };
  },

  continuation() {
    // Chat Completions has no documented way to continue an assistant turn: a cut reply is asked again.
    return undefined;
  },
};

function usageEvent(u: unknown): AdapterEvent {
  // `cached_tokens` "counts billed reads and excludes tokens charged as writes" (prompt-caching guide).
  return {
    type: "usage",
    inputTokens: int(dig(u, "prompt_tokens")) ?? 0,
    outputTokens: int(dig(u, "completion_tokens")) ?? 0,
    cachedInputTokens: int(dig(u, "prompt_tokens_details", "cached_tokens")) ?? 0,
    cacheWriteTokens: int(dig(u, "prompt_tokens_details", "cache_write_tokens")) ?? 0,
    ...(int(dig(u, "completion_tokens_details", "reasoning_tokens")) !== undefined ? { reasoningTokens: int(dig(u, "completion_tokens_details", "reasoning_tokens")) as number } : {}),
  };
}

function errorFrom(status: number, hdrs: Record<string, string>, json: unknown): ProviderError {
  const type = str(dig(json, "error", "type")) ?? "";
  const code = str(dig(json, "error", "code")) ?? "";
  const text = str(dig(json, "error", "message")) ?? "";
  const requestId = hdrs["x-request-id"];
  const retryAfterMs = parseRetryAfter(hdrs["retry-after"]);
  const extra = { ...(status ? { status } : {}), code: code || type || `http_${status}`, ...(requestId ? { requestId } : {}) };
  const said = safeProviderText(text);
  const words = (kind: keyof typeof PLAIN): string => (said && kind !== "auth" ? `${PLAIN[kind]} The provider said: "${said}"` : PLAIN[kind]);

  if (status === 401) return new ProviderError("auth", PLAIN.auth, extra);
  if (status === 403)
    return new ProviderError("refused", `${PLAIN.refused} Some providers do not serve every country or region; Cairn does not hide where you are.${said ? ` The provider said: "${said}"` : ""}`, extra);
  if (status === 404) return new ProviderError("not_found", words("not_found"), extra);
  if (status === 429) {
    if (QUOTA_CODES.has(code) || type === "insufficient_quota") return new ProviderError("quota", words("quota"), extra);
    const wait = retryAfterMs !== undefined ? ` It asked to wait ${Math.ceil(retryAfterMs / 1000)} s.` : "";
    return new ProviderError("rate_limited", `${PLAIN.rate_limited}${wait}`, { ...extra, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
  }
  // Context overflow has no documented code in today's docs; servers commonly say `context_length_exceeded` or
  // describe it in words. Unproved against a live server (PROGRESS, P4 "unproved").
  if (status === 413 || code === "context_length_exceeded" || /context length|context window|maximum context|too many tokens|prompt is too long/i.test(text))
    return new ProviderError("context_too_long", PLAIN.context_too_long, extra);
  if (status === 400 || status === 422) return new ProviderError("bad_request", words("bad_request"), extra);
  if (status >= 500 || status === 0)
    return new ProviderError("provider", code === "server_is_overloaded" ? "The provider is overloaded right now. Trying again shortly usually works." : PLAIN.provider, {
      ...extra,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  return new ProviderError("bad_request", words("bad_request"), extra);
}
