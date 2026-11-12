/**
 * The one error type every provider call fails with (brief §4.5). Its message is plain English for a person and never
 * holds a key, a header or a response body; `code` is a short technical word for the log.
 */
import type { ProviderErrorKind, ProviderFailure } from "@cairn/protocol";

export class ProviderError extends Error {
  override readonly name = "ProviderError";
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly extra: { status?: number; retryAfterMs?: number; code?: string; requestId?: string } = {},
  ) {
    super(message);
  }

  /** Worth another attempt within the runner's bounds. */
  get retryable(): boolean {
    return this.kind === "network" || this.kind === "timeout" || this.kind === "provider" || this.kind === "rate_limited";
  }

  toFailure(): ProviderFailure {
    return {
      kind: this.kind,
      message: this.message.slice(0, 500),
      ...(this.extra.status !== undefined ? { status: this.extra.status } : {}),
      ...(this.extra.retryAfterMs !== undefined ? { retryAfterMs: Math.round(this.extra.retryAfterMs) } : {}),
      ...(this.extra.code !== undefined ? { code: this.extra.code.slice(0, 64) } : {}),
      ...(this.extra.requestId !== undefined ? { requestId: this.extra.requestId.slice(0, 128) } : {}),
    };
  }
}

/** The plain words for each kind, used when the provider's own text is not safe or not useful to show. */
export const PLAIN: Record<ProviderErrorKind, string> = {
  auth: "The provider did not accept this API key. Check that it is complete and still active.",
  rate_limited: "The provider asked Cairn to slow down (rate limit).",
  quota: "This account's credit or quota with the provider is used up. Add credit or switch to another model.",
  context_too_long: "The conversation is longer than this model accepts. Shorten it or switch to a model with a larger context.",
  network: "Cairn could not reach the provider.",
  timeout: "The provider did not answer in time.",
  provider: "The provider had a problem on its side. Trying again usually works.",
  refused: "The provider refused this request.",
  bad_request: "The provider rejected the request as malformed.",
  not_found: "The provider does not know this model or address. Check the model and the base address.",
  cancelled: "Stopped.",
};

/** Message text a provider sent, made safe to show: one line, short, with anything key-shaped removed. */
export function safeProviderText(text: unknown): string | undefined {
  if (typeof text !== "string" || text.trim() === "") return undefined;
  const oneLine = text.replace(/\s+/g, " ").trim().slice(0, 300);
  // A provider sometimes echoes part of a wrong key ("Incorrect API key provided: sk-ab***yz"). Drop any such run.
  return oneLine.replace(/\b(sk|key|token)[-_][A-Za-z0-9*_.-]{4,}/gi, "[key]").replace(/[A-Za-z0-9_*+/=-]{24,}/g, "[…]");
}

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date (RFC 9110 §10.2.3). */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
