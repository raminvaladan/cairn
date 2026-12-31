/**
 * Runs one model call to the end (brief §4.5): timeouts per phase, bounded retries with backoff and jitter, and a
 * resume path, delivering partial output as it arrives. A call never throws for a provider failure: its last event is
 * `done` (with the whole reply) or `failed` (with the failure and everything that arrived), so the turn is never lost.
 *
 * Resume: when a stream is cut after some text arrived and the passport allows it, the next attempt sends that text as
 * the start of the assistant's turn and appends what follows (`prefill`). Otherwise the call is asked again from the
 * start (`restart`): the caller is told, keeps the earlier partial in its log, and replaces what it shows.
 */
import type { ChatMessage, ChatRequest, ContentPart, ModelPassport, ProviderFailure, StopReason, ToolCallPart, Usage } from "@cairn/protocol";
import type { Adapter, AdapterEvent, Endpoint } from "./adapter.js";
import { ProviderError } from "./errors.js";
import { NETWORK_CHANGED, send, type Route, type SendOptions } from "./transport.js";
import type { NetworkTimeouts } from "@cairn/protocol";

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "refusal"; delta: string }
  /** A tool call whose arguments have fully arrived. */
  | { type: "tool_call"; call: ToolCallPart }
  /** An attempt failed and another follows after `waitMs`. `kept` is everything that attempt delivered. */
  | { type: "retry"; attempt: number; maxAttempts?: number; failure: ProviderFailure; waitMs: number; kept: ChatMessage }
  /** The next attempt began: continuing the kept text, or from the start (replace what was shown). */
  | { type: "resumed"; attempt: number; mode: "prefill" | "restart" }
  | { type: "done"; result: ChatResult }
  | { type: "failed"; failure: ProviderFailure; partial: ChatMessage; attempts: AttemptRecord[]; retryFromPartial?: true };

export interface AttemptRecord {
  attempt: number;
  requestId?: string | undefined;
  usage?: Usage | undefined;
  failure?: ProviderFailure | undefined;
  /** What this attempt delivered (for a failed attempt, what was kept). */
  delivered: ChatMessage;
}

export interface ChatResult {
  message: ChatMessage;
  media?: Extract<AdapterEvent, { type: "media" }>[];
  stopReason: StopReason;
  /** The successful attempt's usage (each attempt's is in `attempts`). */
  usage: Usage;
  refusal?: string | undefined;
  attempts: AttemptRecord[];
  timing: { firstTokenMs?: number | undefined; totalMs: number };
}

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** A provider-requested wait above this is not waited out silently: the call fails with it (the person decides). */
  maxRetryAfterMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 12, baseDelayMs: 500, maxDelayMs: 8_000, maxRetryAfterMs: 60_000 };

export interface CallOptions {
  adapter: Adapter;
  endpoint: Endpoint;
  passport: ModelPassport;
  request: ChatRequest;
  route: Route;
  timeouts: NetworkTimeouts;
  retry?: RetryPolicy;
  /** Ask the session loop to rebuild and budget the next request when a plain restart would erase visible output. */
  preservePartial?: boolean;
  attemptsUsed?: number;
  stopOn503?: () => Promise<boolean>;
  stream?: boolean;
  signal?: AbortSignal;
  /** Injectable for deterministic tests. */
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  lookup?: SendOptions["lookup"];
  /** Extra certificate authority to trust (see {@link SendOptions.ca}). */
  ca?: string;
  /**
   * P14b: the signal of the network's current state, asked for at each attempt; it aborts when the network changes.
   * A network change drops the in-flight request; its replacement consumes an attempt from `maxAttempts`.
   */
  interrupt?: () => AbortSignal | undefined;
}

/** Exponential backoff with "equal jitter": half fixed, half random, so a retry never fires at once and storms spread. */
export function backoffMs(attempt: number, policy: RetryPolicy, random: () => number): number {
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ProviderError("cancelled", "Stopped.", { code: "cancelled" }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ProviderError("cancelled", "Stopped.", { code: "cancelled" }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Builds the assistant message from adapter events, in arrival order. */
export class Assembler {
  readonly parts: ContentPart[] = [];
  readonly media: Extract<AdapterEvent, { type: "media" }>[] = [];
  private readonly tools = new Map<number, { id: string; name: string; json: string; at: number }>();
  usage: Partial<Usage> = {};
  stop: { reason: StopReason; raw: string } | undefined;
  refusal = "";
  requestId: string | undefined;
  sawContent = false;

  constructor(prefill?: ChatMessage) {
    if (prefill) for (const p of prefill.content) this.parts.push(structuredClone(p));
  }

  /** Feeds one event; returns what the caller should see now. */
  push(event: AdapterEvent): StreamEvent[] {
    switch (event.type) {
      case "start":
        this.requestId = event.requestId ?? this.requestId;
        return [];
      case "media":
        this.sawContent = true;
        if (this.media.length < 4) this.media.push(event);
        return [];
      case "text": {
        if (event.delta === "") return [];
        this.sawContent = true;
        const last = this.parts.at(-1);
        if (last?.type === "text") last.text += event.delta;
        else this.parts.push({ type: "text", text: event.delta });
        return [{ type: "text", delta: event.delta }];
      }
      case "refusal":
        this.sawContent = true;
        this.refusal += event.delta;
        return [{ type: "refusal", delta: event.delta }];
      case "thinking": {
        this.sawContent = true;
        const last = this.parts.at(-1);
        if (last?.type === "thinking" && !last.redacted && last.signature === undefined) last.text += event.delta;
        else this.parts.push({ type: "thinking", text: event.delta });
        return [{ type: "thinking", delta: event.delta }];
      }
      case "thinking.signature": {
        const last = this.parts.at(-1);
        if (last?.type === "thinking") last.signature = event.signature;
        else this.parts.push({ type: "thinking", text: "", signature: event.signature });
        return [];
      }
      case "thinking.redacted":
        this.parts.push({ type: "thinking", text: "", redacted: true, data: event.data });
        return [];
      case "thinking.details": {
        // Attached to the reasoning it belongs to (the last thinking part), to travel back with that message.
        const last = [...this.parts].reverse().find((p) => p.type === "thinking");
        if (last?.type === "thinking") last.details = event.details;
        else this.parts.unshift({ type: "thinking", text: "", details: event.details });
        return [];
      }
      case "tool.start":
        this.sawContent = true;
        this.tools.set(event.index, { id: event.id, name: event.name, json: "", at: this.parts.length });
        // A placeholder keeps the call's place among the text parts; it is filled when the arguments are complete.
        this.parts.push({ type: "tool_call", id: event.id, name: event.name, input: {} });
        return [];
      case "tool.delta": {
        const tool = this.tools.get(event.index);
        if (tool) tool.json += event.delta;
        return [];
      }
      case "usage":
        for (const [k, v] of Object.entries(event)) if (k !== "type" && typeof v === "number") (this.usage as Record<string, number>)[k] = v;
        return [];
      case "stop":
        this.stop = { reason: event.reason, raw: event.raw };
        return [];
    }
  }

  /** Completes every tool call's arguments; a call with invalid JSON keeps what arrived and says why. */
  finishTools(): StreamEvent[] {
    const out: StreamEvent[] = [];
    for (const tool of [...this.tools.values()].sort((a, b) => a.at - b.at)) {
      const call = parseToolInput(tool.id, tool.name, tool.json);
      this.parts[tool.at] = call;
      out.push({ type: "tool_call", call });
    }
    this.tools.clear();
    return out;
  }

  message(): ChatMessage {
    return { role: "assistant", content: this.parts.map((p) => structuredClone(p)) };
  }

  /** Is everything that arrived plain text (so it can be sent back as a prefill)? */
  textOnly(): boolean {
    return this.parts.length > 0 && this.parts.every((p) => p.type === "text") && this.tools.size === 0;
  }
}

export function parseToolInput(id: string, name: string, json: string): ToolCallPart {
  const text = json.trim() === "" ? "{}" : json;
  try {
    const value = JSON.parse(text) as unknown;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return { type: "tool_call", id, name, input: value as Record<string, unknown> };
    return { type: "tool_call", id, name, input: {}, rawInput: json.slice(0, 100_000), inputError: "The arguments are JSON but not an object." };
  } catch (error) {
    return {
      type: "tool_call",
      id,
      name,
      input: {},
      rawInput: json.slice(0, 100_000),
      inputError: `The arguments are not valid JSON (${error instanceof Error ? error.message.slice(0, 200) : "parse error"}).`,
    };
  }
}

/** Rough count used only when a provider reports no usage; always labelled `estimated`. ~4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Usage counted from characters, for when the provider reported none. Always `estimated`. */
function countedUsage(a: Assembler, request: ChatRequest): Usage {
  const out = a.parts.map((p) => (p.type === "text" || p.type === "thinking" ? p.text : p.type === "tool_call" ? JSON.stringify(p.input) : "")).join("");
  return {
    inputTokens: estimateTokens(JSON.stringify(request.system) + JSON.stringify(request.tools) + JSON.stringify(request.messages)),
    outputTokens: estimateTokens(out + a.refusal),
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    estimated: true,
  };
}

function finalUsage(a: Assembler, request: ChatRequest): Usage {
  const u = a.usage;
  if (u.inputTokens === undefined && u.outputTokens === undefined) return countedUsage(a, request);
  return {
    inputTokens: u.inputTokens ?? 0,
    outputTokens: u.outputTokens ?? 0,
    cachedInputTokens: u.cachedInputTokens ?? 0,
    cacheWriteTokens: u.cacheWriteTokens ?? 0,
    ...(u.reasoningTokens !== undefined ? { reasoningTokens: u.reasoningTokens } : {}),
    ...(u.reportedCost !== undefined ? { reportedCost: u.reportedCost } : {}),
    estimated: false,
  };
}

/**
 * Usage of an attempt cut short: the provider never sent its final count, so the output is counted from what arrived
 * (or the provider's partial count, if higher) and the whole is labelled an estimate. Input is the provider's own
 * figure when it sent one at the start (Anthropic does), else counted too.
 */
function cutUsage(a: Assembler, request: ChatRequest): Usage {
  const counted = countedUsage(a, request);
  return {
    inputTokens: a.usage.inputTokens ?? counted.inputTokens,
    outputTokens: Math.max(a.usage.outputTokens ?? 0, counted.outputTokens),
    cachedInputTokens: a.usage.cachedInputTokens ?? 0,
    cacheWriteTokens: a.usage.cacheWriteTokens ?? 0,
    estimated: true,
  };
}

/** One model call with retries and resume. See the file comment. */
export async function* runChat(opts: CallOptions): AsyncGenerator<StreamEvent> {
  const policy = opts.retry ?? DEFAULT_RETRY;
  const random = opts.random ?? Math.random;
  const sleep = opts.sleep ?? abortableSleep;
  const stream = opts.stream ?? !(opts.passport.chatImageOutput && opts.request.requestImageOutput);
  const started = performance.now();
  let firstTokenMs: number | undefined;
  const attempts: AttemptRecord[] = [];
  let request = opts.request;
  let prefill: ChatMessage | undefined;

  for (let attempt = 1 + (opts.attemptsUsed ?? 0); ; attempt++) {
    const asm = new Assembler(prefill);
    try {
      const res = await send(opts.adapter.chatRequest(opts.endpoint, request, opts.passport, stream), {
        route: opts.route,
        timeouts: opts.timeouts,
        signal: opts.signal,
        lookup: opts.lookup,
        ca: opts.ca,
        interrupt: opts.interrupt?.(),
      });
      asm.requestId = res.headers["request-id"] ?? res.headers["x-request-id"];
      if (res.status < 200 || res.status >= 300) {
        const body = await res.text().catch(() => "");
        throw opts.adapter.mapError(res.status, res.headers, body);
      }
      const events: AsyncIterable<AdapterEvent> | AdapterEvent[] = stream
        ? opts.adapter.parseStream(res.body)
        : opts.adapter.parseResponse(JSON.parse(await res.text()) as unknown);
      for await (const event of events) {
        for (const out of asm.push(event)) {
          if (firstTokenMs === undefined) firstTokenMs = performance.now() - started;
          yield out;
        }
      }
      const toolEvents = asm.finishTools();
      for (const e of toolEvents) yield e;
      res.close();
      if (!asm.stop) throw new ProviderError("network", "The provider's answer ended before it was complete.", { code: "incomplete" });
      const usage = finalUsage(asm, request);
      const message = asm.message();
      attempts.push({ attempt, requestId: asm.requestId, usage, delivered: message });
      // An empty answer (no content, a normal stop) is a real outcome, reported as `done` with an empty message.
      yield {
        type: "done",
        result: {
          message,
          ...(asm.media.length ? { media: asm.media } : {}),
          stopReason: asm.stop.reason,
          usage,
          ...(asm.refusal ? { refusal: asm.refusal } : {}),
          attempts,
          timing: { firstTokenMs, totalMs: performance.now() - started },
        },
      };
      return;
    } catch (caught) {
      const error = caught instanceof ProviderError ? caught : new ProviderError("provider", "The provider's answer could not be read.", { code: "unreadable" });
      const kept = keptMessage(asm);
      const failure = error.toFailure();
      attempts.push({
        attempt,
        requestId: asm.requestId ?? error.extra.requestId,
        failure,
        delivered: kept,
        ...(asm.sawContent ? { usage: cutUsage(asm, request) } : {}),
      });
      const retryAfter = error.extra.retryAfterMs;
      const tooLong = retryAfter !== undefined && retryAfter > policy.maxRetryAfterMs;
      // A provider that refuses the continuation itself (a model that takes no prefill) gets one plain restart.
      const prefillRefused = prefill !== undefined && error.kind === "bad_request" && failure.code !== "provisioned_throughput_disabled";
      // P14b: the network changed under the call: the old connection is gone; ask again at once, from the start.
      if (error.extra.code === NETWORK_CHANGED && !opts.signal?.aborted) {
        if (attempt >= policy.maxAttempts) {
          yield { type: "failed", failure, partial: kept, attempts };
          return;
        }
        yield { type: "retry", attempt, maxAttempts: policy.maxAttempts, failure, waitMs: 0, kept };
        if (opts.preservePartial && kept.content.some(p => p.type === "text" && p.text.trim())) {
          yield { type: "failed", failure, partial: kept, attempts, retryFromPartial: true };
          return;
        }
        request = opts.request;
        prefill = undefined;
        if (kept.content.length > 0) yield { type: "resumed", attempt: attempt + 1, mode: "restart" };
        continue;
      }
      const withdrawn = failure.status === 503 && !opts.signal?.aborted && await opts.stopOn503?.();
      if (withdrawn || (!error.retryable && !prefillRefused) || attempt >= policy.maxAttempts || tooLong || opts.signal?.aborted) {
        yield { type: "failed", failure, partial: kept, attempts };
        return;
      }
      const waitMs = retryAfter ?? backoffMs(attempt, policy, random);
      yield { type: "retry", attempt, maxAttempts: policy.maxAttempts, failure, waitMs, kept };
      try {
        await sleep(waitMs, opts.signal);
      } catch {
        yield { type: "failed", failure: new ProviderError("cancelled", "Stopped.", { code: "cancelled" }).toFailure(), partial: kept, attempts };
        return;
      }
      // Continue what arrived where the passport and the format allow it; otherwise ask again from the start.
      const textSoFar = kept.content.length > 0 && kept.content.every((p) => p.type === "text");
      const continued = textSoFar && opts.passport.resume === "prefill" && !prefillRefused ? opts.adapter.continuation(opts.request, kept, opts.passport) : undefined;
      if (continued) {
        request = continued;
        // What was sent as the start of the turn (the adapter may trim it) is what the continuation is appended to.
        prefill = continued.messages.at(-1);
        yield { type: "resumed", attempt: attempt + 1, mode: "prefill" };
      } else {
        if (opts.preservePartial && kept.content.some(p => p.type === "text" && p.text.trim())) {
          yield { type: "failed", failure, partial: kept, attempts, retryFromPartial: true };
          return;
        }
        request = opts.request;
        prefill = undefined;
        if (kept.content.length > 0) yield { type: "resumed", attempt: attempt + 1, mode: "restart" };
      }
    }
  }
}

function keptMessage(asm: Assembler): ChatMessage {
  // Tool calls cut half-way are not kept as calls (their arguments are incomplete); text and thinking are kept whole.
  return { role: "assistant", content: asm.parts.filter((p) => p.type !== "tool_call").map((p) => structuredClone(p)) };
}

/** Drives {@link runChat} to the end and returns its last event (tests, the probe, the CLI). */
export async function runChatToEnd(opts: CallOptions, onEvent?: (e: StreamEvent) => void): Promise<Extract<StreamEvent, { type: "done" | "failed" }>> {
  for await (const event of runChat(opts)) {
    onEvent?.(event);
    if (event.type === "done" || event.type === "failed") return event;
  }
  throw new Error("runChat ended without a result");
}
