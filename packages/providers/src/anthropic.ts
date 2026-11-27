/**
 * The Anthropic adapter (brief §4.1): the Messages API with streaming, tool use, thinking and cache control.
 *
 * Written from Anthropic's documentation read on 2026-11-12 (docs/STACK.md lists each page):
 *   platform.claude.com/docs/en/api/overview, …/api/messages, …/api/versioning, …/api/errors, …/api/rate-limits,
 *   …/build-with-claude/streaming, …/prompt-caching, …/working-with-messages, …/handling-stop-reasons,
 *   …/context-windows, …/api/models/list.
 * Nothing about a model (name, limit, price, which thinking it takes) is here: it comes from the passport.
 */
import type { ChatMessage, ContentPart, StopReason } from "@cairn/protocol";
import { dig, int, joinUrl, str, tryJson, type Adapter, type AdapterEvent, type Endpoint, type ListedModel } from "./adapter.js";
import { PLAIN, ProviderError, parseRetryAfter, safeProviderText } from "./errors.js";
import { parseSse } from "./sse.js";
import type { HttpRequest } from "./transport.js";

/**
 * The API version sent on every request ("For example, `anthropic-version: 2026-10-21`", versioning page, read
 * 2026-11-12). This version removes `temperature`, `top_p` and `top_k`: sending any of them is a 400, so none is sent.
 */
export const ANTHROPIC_VERSION = "2026-10-21";

const STOP: Record<string, StopReason> = {
  end_turn: "end",
  stop_sequence: "end",
  tool_use: "tool_use",
  max_tokens: "max_tokens",
  refusal: "refusal",
  pause_turn: "pause",
  model_context_window_exceeded: "context_overflow",
};

function headers(endpoint: Endpoint): Record<string, string> {
  // Every example in the docs authenticates with `x-api-key`; `Authorization: Bearer` is also accepted.
  return { "x-api-key": endpoint.apiKey, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json", accept: "application/json" };
}

const EPHEMERAL = { type: "ephemeral" } as const;

function block(part: ContentPart): Record<string, unknown> | undefined {
  switch (part.type) {
    case "text":
      return part.text === "" ? undefined : { type: "text", text: part.text }; // text blocks have minLength 1
    case "image":
      return { type: "image", source: { type: "base64", media_type: part.mediaType, data: part.data } };
    case "document":
      // PDF support page (platform.claude.com/docs/en/build-with-claude/pdf-support, read 2026-11-27): a `document`
      // block with a base64 source of media type application/pdf.
      return { type: "document", source: { type: "base64", media_type: part.mediaType, data: part.data } };
    case "thinking":
      // Thinking blocks travel back unchanged, signature and all (a modified block is a 400). Reasoning state from
      // another format (L1: an OpenAI-compatible router's `details`, no Anthropic signature) is that provider's: not sent.
      if (!part.redacted && part.signature === undefined) return undefined;
      return part.redacted ? { type: "redacted_thinking", data: part.data ?? "" } : { type: "thinking", thinking: part.text, signature: part.signature ?? "" };
    case "tool_call":
      return { type: "tool_use", id: part.id, name: part.name, input: part.input };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: part.toolCallId,
        content: typeof part.content === "string" ? part.content : part.content.map((p) => block(p)).filter(Boolean),
        ...(part.isError ? { is_error: true } : {}),
      };
  }
}

function message(m: ChatMessage): Record<string, unknown> {
  return { role: m.role, content: m.content.map(block).filter((b): b is Record<string, unknown> => b !== undefined) };
}

export const anthropicAdapter: Adapter = {
  format: "anthropic",

  chatRequest(endpoint, request, passport, stream): HttpRequest {
    // Key order is fixed and `messages` comes last, so two requests of one session serialise to the same bytes up to
    // where the conversation changed (brief §4.4; the cache test checks it).
    const body: Record<string, unknown> = { model: request.model, max_tokens: request.maxOutputTokens };
    if (request.reasoning && passport.thinking === "adaptive") {
      body["thinking"] = { type: "adaptive" };
      if (request.reasoning.effort) body["output_config"] = { effort: request.reasoning.effort };
    } else if (request.reasoning && passport.thinking === "budget") {
      // "Must be >=1024 and less than max_tokens."
      const budget = Math.max(1024, Math.min(request.reasoning.budgetTokens ?? 4096, request.maxOutputTokens - 1));
      body["thinking"] = { type: "enabled", budget_tokens: budget };
    }
    // Leaving `thinking` out lets a model whose thinking is always on use its default (it rejects "disabled").

    const explicit = passport.promptCache === "explicit";
    // Up to 4 breakpoints: the last tool, the end of each system layer, and the automatic one on the last block.
    if (explicit) body["cache_control"] = EPHEMERAL;
    if (request.tools.length > 0) {
      body["tools"] = request.tools.map((t, i) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
        ...(explicit && i === request.tools.length - 1 ? { cache_control: EPHEMERAL } : {}),
      }));
      const choice = request.toolChoice ?? "auto";
      const noParallel = request.parallelToolCalls === false || !passport.tools.parallel;
      if (choice === "none") body["tool_choice"] = { type: "none" };
      else if (choice === "required" && passport.tools.forced) body["tool_choice"] = { type: "any", ...(noParallel ? { disable_parallel_tool_use: true } : {}) };
      else if (typeof choice === "object" && passport.tools.forced)
        body["tool_choice"] = { type: "tool", name: choice.name, ...(noParallel ? { disable_parallel_tool_use: true } : {}) };
      // Models that "don't support forced tool use" get auto (errors page, read 2026-11-12).
      else body["tool_choice"] = { type: "auto", ...(noParallel ? { disable_parallel_tool_use: true } : {}) };
    }
    if (request.system.length > 0) {
      body["system"] = request.system.map((b, i) => {
        const lastOfLayer = request.system[i + 1]?.layer !== b.layer;
        return { type: "text", text: b.text, ...(explicit && lastOfLayer ? { cache_control: EPHEMERAL } : {}) };
      });
    }
    if (stream) body["stream"] = true;
    body["messages"] = request.messages.map(message);
    return { url: joinUrl(endpoint.baseUrl, "messages"), method: "POST", headers: headers(endpoint), body: JSON.stringify(body) };
  },

  async *parseStream(chunks) {
    const usage = new UsageState();
    let stop: { reason: StopReason; raw: string } | undefined;
    let refusal: string | undefined;
    for await (const sse of parseSse(chunks)) {
      const data = tryJson(sse.data);
      const type = str(dig(data, "type")) ?? sse.event;
      switch (type) {
        case "message_start":
          yield { type: "start", model: str(dig(data, "message", "model")) };
          usage.read(dig(data, "message", "usage"));
          if (usage.any) yield usage.event();
          break;
        case "content_block_start": {
          const index = int(dig(data, "index")) ?? 0;
          const cb = dig(data, "content_block");
          const t = str(dig(cb, "type"));
          if (t === "tool_use") yield { type: "tool.start", index, id: str(dig(cb, "id")) ?? `call_${index}`, name: str(dig(cb, "name")) ?? "" };
          else if (t === "redacted_thinking") yield { type: "thinking.redacted", data: str(dig(cb, "data")) ?? "" };
          else if (t === "text" && str(dig(cb, "text"))) yield { type: "text", delta: str(dig(cb, "text")) ?? "" };
          break;
        }
        case "content_block_delta": {
          const index = int(dig(data, "index")) ?? 0;
          const d = dig(data, "delta");
          const t = str(dig(d, "type"));
          if (t === "text_delta") yield { type: "text", delta: str(dig(d, "text")) ?? "" };
          else if (t === "thinking_delta") yield { type: "thinking", delta: str(dig(d, "thinking")) ?? "" };
          else if (t === "signature_delta") yield { type: "thinking.signature", signature: str(dig(d, "signature")) ?? "" };
          else if (t === "input_json_delta") yield { type: "tool.delta", index, delta: str(dig(d, "partial_json")) ?? "" };
          break;
        }
        case "message_delta": {
          const raw = str(dig(data, "delta", "stop_reason"));
          if (raw) stop = { reason: STOP[raw] ?? "other", raw };
          const explanation = str(dig(data, "delta", "stop_details", "explanation"));
          if (explanation) refusal = explanation;
          usage.read(dig(data, "usage"));
          if (usage.any) yield usage.event();
          break;
        }
        case "message_stop":
          // The reply is complete only here: a stream cut after `message_delta` is still unfinished.
          if (stop?.reason === "refusal") yield { type: "refusal", delta: refusal ?? "" };
          yield { type: "stop", reason: stop?.reason ?? "other", raw: stop?.raw ?? "" };
          return;
        case "error":
          // "an error can occur after the API returns a 200 response" (errors page).
          throw errorFrom(0, {}, data);
        default:
          break; // ping, and event types added later ("ignore unknown ones")
      }
    }
  },

  parseResponse(json) {
    const events: AdapterEvent[] = [{ type: "start", model: str(dig(json, "model")) }];
    const content = dig(json, "content");
    if (Array.isArray(content)) {
      content.forEach((cb: unknown, index) => {
        const t = str(dig(cb, "type"));
        if (t === "text") events.push({ type: "text", delta: str(dig(cb, "text")) ?? "" });
        else if (t === "thinking") {
          events.push({ type: "thinking", delta: str(dig(cb, "thinking")) ?? "" });
          const sig = str(dig(cb, "signature"));
          if (sig) events.push({ type: "thinking.signature", signature: sig });
        } else if (t === "redacted_thinking") events.push({ type: "thinking.redacted", data: str(dig(cb, "data")) ?? "" });
        else if (t === "tool_use") {
          events.push({ type: "tool.start", index, id: str(dig(cb, "id")) ?? `call_${index}`, name: str(dig(cb, "name")) ?? "" });
          events.push({ type: "tool.delta", index, delta: JSON.stringify(dig(cb, "input") ?? {}) });
        }
      });
    }
    const usage = new UsageState();
    usage.read(dig(json, "usage"));
    if (usage.any) events.push(usage.event());
    const raw = str(dig(json, "stop_reason")) ?? "";
    const reason = STOP[raw] ?? "other";
    if (reason === "refusal") events.push({ type: "refusal", delta: str(dig(json, "stop_details", "explanation")) ?? "" });
    events.push({ type: "stop", reason, raw });
    return events;
  },

  mapError(status, hdrs, body) {
    return errorFrom(status, hdrs, tryJson(body));
  },

  modelsRequest(endpoint, cursor) {
    const query = `?limit=1000${cursor ? `&after_id=${encodeURIComponent(cursor)}` : ""}`;
    const h = headers(endpoint);
    delete h["content-type"];
    return { url: joinUrl(endpoint.baseUrl, `models${query}`), method: "GET", headers: h };
  },

  parseModels(json) {
    const data = dig(json, "data");
    const models: ListedModel[] = Array.isArray(data)
      ? data.flatMap((m: unknown) => {
          const id = str(dig(m, "id"));
          if (!id) return [];
          const ctx = int(dig(m, "max_input_tokens"));
          const out = int(dig(m, "max_tokens"));
          const name = str(dig(m, "display_name"));
          return [{ id, ...(name ? { displayName: name } : {}), ...(ctx ? { contextWindow: ctx } : {}), ...(out ? { maxOutputTokens: out } : {}) }];
        })
      : [];
    return { models, next: dig(json, "has_more") === true ? str(dig(json, "last_id")) : undefined };
  },

  continuation(request, partial, passport) {
    // "Prefilling is not supported on Claude 4.6 and later models" (working-with-messages, read 2026-11-12): only a
    // passport that says `resume: "prefill"` gets one, and never with thinking on.
    if (passport.resume !== "prefill" || request.reasoning) return undefined;
    const text = partial.content.map((p) => (p.type === "text" ? p.text : "")).join("").trimEnd();
    if (text === "") return undefined;
    return { ...request, messages: [...request.messages, { role: "assistant", content: [{ type: "text", text }] }] };
  },
};

/** Usage as Anthropic reports it, normalised: `inputTokens` is all input (fresh + cache read + cache written). */
class UsageState {
  private input: number | undefined;
  private read_: number | undefined;
  private written: number | undefined;
  private output: number | undefined;
  private thinking: number | undefined;
  any = false;

  read(u: unknown): void {
    if (!u || typeof u !== "object") return;
    const pick = (k: string): number | undefined => int(dig(u, k));
    this.input = pick("input_tokens") ?? this.input;
    this.read_ = pick("cache_read_input_tokens") ?? this.read_;
    this.written = pick("cache_creation_input_tokens") ?? this.written;
    // "The token counts shown in the usage field of the message_delta event are cumulative."
    this.output = pick("output_tokens") ?? this.output;
    this.thinking = int(dig(u, "output_tokens_details", "thinking_tokens")) ?? this.thinking;
    this.any = true;
  }

  event(): AdapterEvent {
    const read = this.read_ ?? 0;
    const written = this.written ?? 0;
    return {
      type: "usage",
      inputTokens: (this.input ?? 0) + read + written,
      outputTokens: this.output ?? 0,
      cachedInputTokens: read,
      cacheWriteTokens: written,
      ...(this.thinking !== undefined ? { reasoningTokens: this.thinking } : {}),
    };
  }
}

/** One Anthropic error (an HTTP status with its JSON body, or a mid-stream `error` event) as a typed error. */
function errorFrom(status: number, hdrs: Record<string, string>, json: unknown): ProviderError {
  const type = str(dig(json, "error", "type")) ?? "";
  const text = str(dig(json, "error", "message")) ?? "";
  const detail = str(dig(json, "error", "details", "error_code")) ?? "";
  const requestId = hdrs["request-id"] ?? str(dig(json, "request_id"));
  const retryAfterMs = parseRetryAfter(hdrs["retry-after"]);
  const extra = { ...(status ? { status } : {}), code: type || `http_${status}`, ...(requestId ? { requestId } : {}) };
  const said = safeProviderText(text);
  const words = (kind: keyof typeof PLAIN): string => (said && kind !== "auth" ? `${PLAIN[kind]} The provider said: "${said}"` : PLAIN[kind]);

  if (status === 401 || type === "authentication_error") return new ProviderError("auth", words("auth"), extra);
  if (status === 402 || type === "billing_error") return new ProviderError("quota", words("quota"), extra);
  if (status === 403 || type === "permission_error") return new ProviderError("refused", words("refused"), extra);
  if (status === 404 || type === "not_found_error") return new ProviderError("not_found", words("not_found"), extra);
  if (status === 413 || type === "request_too_large") return new ProviderError("context_too_long", words("context_too_long"), extra);
  if (status === 429 || type === "rate_limit_error") {
    // A tier spend-cap 429 "has no retry-after header and keeps failing until access resumes" (errors page).
    if (detail === "enforced_spend_limit_reached") return new ProviderError("quota", words("quota"), extra);
    const wait = retryAfterMs !== undefined ? ` It asked to wait ${Math.ceil(retryAfterMs / 1000)} s.` : "";
    return new ProviderError("rate_limited", `${PLAIN.rate_limited}${wait}`, { ...extra, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
  }
  if (type === "invalid_request_error" || status === 400) {
    if (/prompt is too long/i.test(text)) return new ProviderError("context_too_long", PLAIN.context_too_long, extra);
    if (/reached your specified (workspace )?API usage limits|credit balance/i.test(text)) return new ProviderError("quota", words("quota"), extra);
    return new ProviderError("bad_request", words("bad_request"), extra);
  }
  if (type === "overloaded_error" || status === 529) return new ProviderError("provider", "The provider is overloaded right now. Trying again shortly usually works.", { ...extra, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
  if (type === "timeout_error" || type === "api_error" || status >= 500) return new ProviderError("provider", PLAIN.provider, extra);
  return new ProviderError("bad_request", words("bad_request"), extra);
}
