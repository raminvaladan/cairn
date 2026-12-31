/**
 * The OpenAI-compatible adapter (brief §4.1): Chat Completions with streaming and tools — the wide door that OpenAI,
 * routers and local servers share.
 *
 * Written from OpenAI's documentation read on 2026-11-12 (developers.openai.com/api/reference/…/chat/completions
 * create and streaming-events, …/models list, …/docs/guides/error-codes, rate-limits, prompt-caching, function-calling;
 * docs/STACK.md lists each). Where the docs name a field but show no literal example (the error body, the final usage
 * chunk, a streamed refusal), the shape is built from the documented field names and marked so in the fixtures.
 * Nothing about a model is here: limits, prices and wire quirks come from the passport.
 *
 * L1 (2026-11-17): OpenRouter-style routers' fields, from numes.ai's docs read that day (features/streaming,
 * features/reasoning, api-reference/errors, quickstart) and what its free models sent: `reasoning` / `reasoning_details`,
 * `usage.cost`, the error envelope with a numeric `code` and `metadata.error_type`, and the richer model list (D-L1-01).
 */
import type { ChatMessage, ContentPart, StopReason } from "@cairn/protocol";
import { dig, int, joinUrl, str, tryJson, type Adapter, type AdapterEvent, type Endpoint, type ListedModel } from "./adapter.js";
import { sarvamPassport, sarvamPolicy } from "./sarvam.js";
import { PLAIN, ProviderError, parseRetryAfter, safeProviderText } from "./errors.js";
import { parseSse } from "./sse.js";
import type { HttpRequest } from "./transport.js";

const FINISH: Record<string, StopReason> = {
  stop: "end",
  length: "max_tokens",
  max_tokens: "max_tokens",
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

/**
 * A PDF in Chat Completions (developers.openai.com/api/docs/guides/file-inputs, read 2026-11-27): a `file` part with
 * `filename` and `file_data` as a data URL; Chat Completions accepts only application/pdf there.
 */
function documentPart(p: Extract<ContentPart, { type: "document" }>): Record<string, unknown> {
  return { type: "file", file: { filename: p.name || "attachment.pdf", file_data: `data:${p.mediaType};base64,${p.data}` } };
}

/** One internal message can become several wire messages: tool results are `tool` messages of their own. */
function wireMessages(m: ChatMessage, sarvam: ReturnType<typeof sarvamPolicy>): Record<string, unknown>[] {
  if (m.role === "assistant") {
    const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
    const calls = m.content.flatMap((p) =>
      p.type === "tool_call" ? [{ id: p.id, type: "function", function: { name: p.name, arguments: p.rawInput ?? JSON.stringify(p.input) } }] : [],
    );
    // Routers replay structured reasoning_details. Sarvam v2 carries reasoning_content on the
    // tool turn itself. The session builder restricts that trace to its original model row.
    const details = sarvam ? [] : m.content.flatMap((p) => (p.type === "thinking" && p.details ? p.details : []));
    const reasoning = sarvam?.thinking === "effort" && calls.length > 0
      ? m.content.map((p) => p.type === "thinking" && !p.redacted ? p.text : "").join("")
      : "";
    return [
      {
        role: "assistant",
        content: text === "" && calls.length > 0 ? null : text,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(details.length > 0 ? { reasoning_details: details } : {}),
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      },
    ];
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
        : rest.flatMap((p) => (p.type === "text" ? [{ type: "text", text: p.text }] : p.type === "image" ? [imagePart(p)] : p.type === "document" ? [documentPart(p)] : [])),
    });
  }
  return out;
}

// OpenRouter returns structured images. Compatible extensions can carry a self-contained video the same way.
function* mediaEvents(message: unknown): Generator<AdapterEvent> {
  for (const [field, type] of [["images", "image_url"], ["videos", "video_url"]] as const) {
    const parts = dig(message, field);
    if (!Array.isArray(parts)) continue;
    for (const part of parts.slice(0, 4)) {
      if (dig(part, "type") !== type) continue;
      const url = str(dig(part, type, "url"));
      if (!url || url.length > 8_000_100) continue;
      const match = /^data:(image\/(?:png|jpeg|webp)|video\/(?:mp4|webm));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
      if (!match || !match[2] || match[2].length > 8_000_000 || !match[1]?.startsWith(field === "images" ? "image/" : "video/")) continue;
      const mediaType = match[1] as Extract<AdapterEvent, { type: "media" }>["mediaType"];
      yield { type: "media", mediaType, data: match[2] };
    }
  }
}

export const openaiAdapter: Adapter = {
  format: "openai",

  chatRequest(endpoint, request, passport, stream): HttpRequest {
    // Fixed key order with `messages` last: the cache test checks two requests share their bytes up to the change.
    const policy = sarvamPolicy(endpoint.baseUrl, request.model);
    if (policy?.chat === false) throw new ProviderError("bad_request", "This Sarvam model does not support chat or workers.");
    if (policy) passport = sarvamPassport(endpoint.baseUrl, { ...passport, modelKey: request.model });
    const body: Record<string, unknown> = { model: request.model };
    body[passport.wire?.maxTokensField ?? "max_completion_tokens"] = request.maxOutputTokens;
    const effort = request.reasoning?.effort;
    if (passport.thinking === "effort" && effort) {
      const useDefault = effort === "medium" && policy?.noMedium;
      if (!useDefault) body["reasoning_effort"] = effort;
    }
    if (request.temperature !== undefined && passport.thinking !== "effort") body["temperature"] = request.temperature;
    if (request.tools.length > 0) {
      body["tools"] = request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
      const choice = policy ? "auto" : request.toolChoice ?? "auto";
      body["tool_choice"] =
        typeof choice === "object" ? (passport.tools.forced ? { type: "function", function: { name: choice.name } } : "auto") : choice === "required" && !passport.tools.forced ? "auto" : choice;
      body["parallel_tool_calls"] = policy ? false : request.parallelToolCalls ?? passport.tools.parallel;
    }
    if (passport.chatImageOutput && request.requestImageOutput) body["modalities"] = ["text", "image"];
    if (stream) {
      body["stream"] = true;
      // "an additional chunk will be streamed before the data: [DONE] message" with the whole request's usage.
      if (passport.wire?.streamUsage !== false) body["stream_options"] = { include_usage: true };
    }
    body["messages"] = [...request.system.map((b) => ({ role: "system", content: b.text })), ...request.messages.flatMap((m) => wireMessages(m, policy))];
    return { url: joinUrl(endpoint.baseUrl, "chat/completions"), method: "POST", headers: headers(endpoint), body: JSON.stringify(body) };
  },

  async *parseStream(chunks) {
    let stop: { reason: StopReason; raw: string } | undefined;
    let started = false;
    let refused = false;
    const tools = new Set<number>();
    const fragments: Record<string, unknown>[] = [];
    const closing = function* (): Generator<AdapterEvent> {
      const details = keptDetails(fragments);
      if (details) yield { type: "thinking.details", details };
      // "Some endpoints report stop instead of tool_calls, so check for accumulated calls too" (numes.ai streaming).
      const reason: StopReason = stop?.reason === "end" && tools.size > 0 ? "tool_use" : (stop?.reason ?? "other");
      yield { type: "stop", reason, raw: stop?.raw ?? "" };
    };
    for await (const sse of parseSse(chunks)) {
      if (sse.data === "[DONE]") {
        yield* closing();
        return;
      }
      const data = tryJson(sse.data);
      if (data === undefined) continue;
      // An error after the stream started: a final chunk with a top-level `error` whose `code` is the HTTP status it
      // would have had, and `finish_reason: "error"` (numes.ai streaming, "Errors after streaming starts").
      if (dig(data, "error") !== undefined) throw errorFrom(int(dig(data, "error", "code")) ?? 0, {}, data);
      if (!started) {
        started = true;
        yield { type: "start", model: str(dig(data, "model")) };
      }
      const usage = dig(data, "usage");
      if (usage && typeof usage === "object") yield usageEvent(usage);
      const choice = dig(data, "choices", 0);
      if (!choice) continue;
      const delta = dig(choice, "delta");
      // Visible reasoning: `reasoning` (OpenRouter-style), or `reasoning_content` (DeepSeek-style) when that is absent.
      // Each fragment also comes as a `reasoning_details` entry with the same text: read one for display, never both.
      const reasoning = str(dig(delta, "reasoning")) || str(dig(delta, "reasoning_content"));
      if (reasoning) yield { type: "thinking", delta: reasoning };
      const rd = dig(delta, "reasoning_details");
      if (Array.isArray(rd)) for (const f of rd) if (f && typeof f === "object") fragments.push(f as Record<string, unknown>);
      const content = str(dig(delta, "content"));
      if (content) yield { type: "text", delta: content };
      const refusal = str(dig(delta, "refusal"));
      if (refusal) {
        refused = true;
        yield { type: "refusal", delta: refusal };
      }
      yield* mediaEvents(delta);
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
    if (stop) yield* closing();
  },

  parseResponse(json) {
    const events: AdapterEvent[] = [{ type: "start", model: str(dig(json, "model")) }];
    const msg = dig(json, "choices", 0, "message");
    const reasoning = str(dig(msg, "reasoning")) || str(dig(msg, "reasoning_content"));
    if (reasoning) events.push({ type: "thinking", delta: reasoning });
    const rd = dig(msg, "reasoning_details");
    const details = Array.isArray(rd) ? keptDetails(rd.filter((f): f is Record<string, unknown> => !!f && typeof f === "object")) : undefined;
    if (details) events.push({ type: "thinking.details", details });
    const content = str(dig(msg, "content"));
    if (content) events.push({ type: "text", delta: content });
    const refusal = str(dig(msg, "refusal"));
    if (refusal) events.push({ type: "refusal", delta: refusal });
    events.push(...mediaEvents(msg));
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
    const reason: StopReason = refusal ? "refusal" : (FINISH[raw] ?? "other");
    events.push({ type: "stop", reason: reason === "end" && Array.isArray(calls) && calls.length > 0 ? "tool_use" : reason, raw });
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
    const models: ListedModel[] = Array.isArray(data) ? data.flatMap((m: unknown) => (str(dig(m, "id")) ? [listedModel(m)] : [])) : [];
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
    // "usage.cost is what you were charged", in the key's currency (numes.ai quickstart and usage accounting, read
    // 2026-11-17; OpenRouter sends the same field). Only a USD key is handled (Known gaps, L1).
    ...(reportedCost(u) !== undefined ? { reportedCost: reportedCost(u) as number } : {}),
  };
}

function reportedCost(u: unknown): number | undefined {
  const c = dig(u, "cost");
  return typeof c === "number" && Number.isFinite(c) && c >= 0 ? c : undefined;
}

/**
 * Rebuilds streamed `reasoning_details` fragments into whole details (the merge rule of numes.ai's reasoning docs,
 * "From a stream", read 2026-11-17), and keeps them only when they carry state beyond plain text: a signature, an id,
 * a provider format, encrypted data or a summary. Plain unsigned text is the visible reasoning again: not sent back.
 */
export function keptDetails(fragments: readonly Record<string, unknown>[]): Record<string, unknown>[] | undefined {
  const merged: Record<string, unknown>[] = [];
  const latestText = (unsignedOnly: boolean): Record<string, unknown> | undefined => {
    for (let i = merged.length - 1; i >= 0; i--) {
      const d = merged[i] as Record<string, unknown>;
      if (d["type"] === "reasoning.text" && !(unsignedOnly && "signature" in d)) return d;
    }
    return undefined;
  };
  for (const f of fragments) {
    const hasText = typeof f["text"] === "string" && f["text"] !== "";
    const signed = "signature" in f;
    if (f["type"] !== "reasoning.text" || (hasText && signed)) merged.push({ ...f });
    else if (hasText) {
      const last = merged.at(-1);
      if (last && last["type"] === "reasoning.text" && !("signature" in last)) last["text"] = `${typeof last["text"] === "string" ? last["text"] : ""}${f["text"] as string}`;
      else merged.push({ ...f });
    } else {
      const target = latestText(signed);
      if (!target) {
        if (signed) merged.push({ ...f });
        continue;
      }
      for (const k of ["signature", "id", "format", "index"]) if (k in f && !(k in target)) target[k] = f[k];
    }
  }
  const stateful = (d: Record<string, unknown>): boolean =>
    d["type"] !== "reasoning.text" || typeof d["signature"] === "string" || typeof d["id"] === "string" || (typeof d["format"] === "string" && d["format"] !== "unknown");
  return merged.some(stateful) ? merged.slice(0, 256) : undefined;
}

function contextTokens(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(value.trim());
  if (!match) return undefined;
  const unit = match[2]?.toLowerCase();
  const tokens = Number(match[1]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1);
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

/** One row of `GET /models`: OpenAI lists ids; OpenRouter-style routers add limits, prices and capabilities. */
function listedModel(m: unknown): ListedModel {
  const out: ListedModel = { id: str(dig(m, "id")) as string };
  const name = str(dig(m, "name"));
  if (name) out.displayName = name.slice(0, 200);
  const fields = ["context_length", "context_window", "contextLength", "contextWindow"];
  const ctx = fields.map((field) => contextTokens(dig(m, field))).find((value) => value !== undefined)
    ?? contextTokens(dig(m, "top_provider", "context_length"));
  if (ctx) out.contextWindow = ctx;
  const maxOut = int(dig(m, "top_provider", "max_completion_tokens")) ?? int(dig(m, "maximum_output_length"))
    ?? int(dig(m, "max_output_tokens")) ?? int(dig(m, "max_completion_tokens"));
  if (maxOut) out.maxOutputTokens = maxOut;
  // Prices are strings of dollars per token ("0.00000033"); a missing or unparsable one leaves the price unknown.
  const perMTok = (k: string): number | undefined => {
    const v = dig(m, "pricing", k);
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : typeof v === "number" ? v : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e12) / 1e6 : undefined;
  };
  const input = perMTok("prompt");
  const output = perMTok("completion");
  if (input !== undefined && output !== undefined) out.prices = { inputPerMTok: input, outputPerMTok: output, cachedInputPerMTok: perMTok("input_cache_read") ?? input };
  const params = dig(m, "supported_parameters");
  if (Array.isArray(params)) {
    const has = (p: string): boolean => params.includes(p);
    out.tools = { supported: has("tools"), parallel: has("parallel_tool_calls"), forced: has("tool_choice") };
    const r = dig(m, "reasoning");
    if (has("reasoning") || (r !== null && typeof r === "object")) {
      const efforts = dig(r, "supported_efforts");
      out.reasoning = { mandatory: dig(r, "mandatory") === true, efforts: Array.isArray(efforts) ? efforts.filter((e): e is string => typeof e === "string").slice(0, 12) : [] };
    }
  }
  const outputs = dig(m, "architecture", "output_modalities");
  if (Array.isArray(outputs) && outputs.includes("text") && outputs.includes("image")) out.chatImageOutput = true;
  const inputs = dig(m, "architecture", "input_modalities");
  if (Array.isArray(inputs)) out.vision = inputs.includes("image");
  return out;
}

function errorFrom(status: number, hdrs: Record<string, string>, json: unknown): ProviderError {
  // OpenAI sends `error.type` and a string `error.code`; OpenRouter-style routers send a numeric `error.code` (the
  // status) and the stable category in `error.metadata.error_type` (numes.ai api-reference/errors, read 2026-11-17).
  const category = str(dig(json, "error", "metadata", "error_type"));
  const type = str(dig(json, "error", "type")) ?? category ?? "";
  const code = str(dig(json, "error", "code")) ?? category ?? "";
  const text = str(dig(json, "error", "message")) ?? "";
  const requestId = hdrs["x-request-id"];
  const retryAfterMs = parseRetryAfter(hdrs["retry-after"]);
  const extra = { ...(status ? { status } : {}), code: code || type || `http_${status}`, ...(requestId ? { requestId } : {}) };
  const said = safeProviderText(text);
  const words = (kind: keyof typeof PLAIN): string => (said && kind !== "auth" ? `${PLAIN[kind]} The provider said: "${said}"` : PLAIN[kind]);

  if (status === 401) return new ProviderError("auth", PLAIN.auth, extra);
  // 402: the request's cost does not fit the credit or a spending limit (`insufficient_credits`), or funding is held
  // (`funding_held`): waiting brings no credit back.
  if (status === 402) return new ProviderError("quota", words("quota"), extra);
  // 408 `timeout` is the router's own time limit for the request; `cancelled` means the delivery to Cairn failed.
  if (status === 408) return new ProviderError("timeout", code === "cancelled" ? PLAIN.network : PLAIN.timeout, extra);
  // These 403s are about the request or the account, not about where it comes from: no new network fixes them.
  if (status === 403 && (code === "input_blocked" || code === "verified_email_required" || code === "cors_forbidden"))
    return new ProviderError("refused", `${PLAIN.refused}${said ? ` The provider said: "${said}"` : ""}`, extra);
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
  const accessMessage = "This model runs on Provisioned Throughput and is not enabled for your organisation.";
  const accessHelp = "To request access, contact us: https://docs.sarvam.ai/api/getting-started/help";
  const message = text.trim();
  if (status === 400 && (message === accessMessage || message === `${accessMessage} ${accessHelp}`)) {
    return new ProviderError("bad_request", "This organisation lacks access to the selected model.", {
      status, code: "provisioned_throughput_disabled",
    });
  }
  if (status === 400 || status === 422) return new ProviderError("bad_request", words("bad_request"), extra);
  if (status >= 500 || status === 0)
    return new ProviderError(
      "provider",
      code === "server_is_overloaded" || code === "provider_overloaded"
        ? "The provider is overloaded right now. Trying again shortly usually works."
        : code === "provider_unavailable"
          ? "The provider has no model server available for this request right now. Trying again shortly usually works."
          : PLAIN.provider,
      {
      ...extra,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  return new ProviderError("bad_request", words("bad_request"), extra);
}
