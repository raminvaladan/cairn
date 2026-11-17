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

/**
 * P14b: what a failure calls for (Ramin's decision of 2026-11-13), decided by code, never by the model.
 *  - `path_closed`: no internet, the name did not resolve, the connection was refused, reset or timed out, the stream
 *    was cut: waiting fixes it, so the session waits with no time limit and resumes the same request by itself.
 *  - `refused_here`: the provider answered 403 or 451: it refuses this request from here (a country or an IP, or this key
 *    lacks access; the provider's words say which when they can). Retrying from the same network fixes nothing, so the
 *    session waits for the network to change.
 *  - `sign_in`: the key was not accepted (401): the session waits for the person to enter it again.
 *  - `unavailable` (L1, D-L1-03): the provider answered that it has nothing to serve the request with now (503/502
 *    unavailable, a 429 rate limit or overload, 529): the session waits for the provider and sends the same request again.
 *  - `busy`: the provider's own fault (a 500), after the runner's bounded retries: it stops, and says so.
 *  - `negative`: a negative answer (quota, a malformed request, an unknown model, too long, a content refusal): it stops
 *    at once and says what is needed, because waiting fixes nothing.
 */
export type FailureClass = "path_closed" | "unavailable" | "refused_here" | "sign_in" | "busy" | "negative" | "cancelled";

/**
 * L1 (D-L1-03): the provider answered, but has nothing to serve this request with right now, and says waiting helps: a
 * router's `503 provider_unavailable` ("no provider is available"), a service turning requests away with Retry-After,
 * model or worker concurrency full (`429 provider_overloaded`), a rate limit (429 that is not about quota), Anthropic's
 * 529. A closed path by Ramin's rule: the session waits, visibly and with no time limit, and sends the same request
 * again. A 500 (a fault on the provider's side) stays `busy`: it stops after the runner's bounded retries.
 */
const UNAVAILABLE_CODES = new Set([
  "provider_unavailable",
  "service_unavailable",
  "routing_unavailable",
  "catalogue_unavailable",
  "authentication_unavailable",
  "rate_limit_unavailable",
  "provider_overloaded",
  "overloaded_error",
  "server_is_overloaded",
]);

export function classifyFailure(f: Pick<ProviderFailure, "kind" | "status" | "code">): FailureClass {
  switch (f.kind) {
    case "network":
    case "timeout":
      return "path_closed";
    case "auth":
      return "sign_in";
    case "refused":
      // A 403 about the request or the account (blocked input, an unverified e-mail) is not about this network.
      if (f.code === "input_blocked" || f.code === "verified_email_required" || f.code === "cors_forbidden") return "negative";
      return f.status === 403 || f.status === 451 ? "refused_here" : "negative";
    case "rate_limited":
      return "unavailable";
    case "provider":
      if (f.status === 502 || f.status === 503 || f.status === 529 || (f.code !== undefined && UNAVAILABLE_CODES.has(f.code))) return "unavailable";
      return "busy";
    case "cancelled":
      return "cancelled";
    default:
      return "negative";
  }
}

/** Words in a provider's 403 that say it is about where the request comes from (not a guess then). */
export function saysRegion(message: string): boolean {
  return /\b(region|country|countries|territor(y|ies)|location|unsupported_country|not available in your|geo)/i.test(message);
}
