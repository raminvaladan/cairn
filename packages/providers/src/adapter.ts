/**
 * What an adapter is: a pure translator between the internal format (`@cairn/protocol` model.ts) and one wire format.
 * It builds requests and reads responses; it never sends anything itself (the runner and the transport do), so the
 * same adapter is driven by recorded fixtures, the local fake provider and, later, a real provider.
 */
import type { GeneratedMedia, ApiFormat, ChatMessage, ChatRequest, ModelPassport, StopReason } from "@cairn/protocol";
import type { ProviderError } from "./errors.js";
import type { HttpRequest } from "./transport.js";

/** Where an account's requests go and what they carry. `apiKey` is secret-bearing: it is only ever put in a header. */
export interface Endpoint {
  /** Including the version path, e.g. `https://api.example.com/v1`. No trailing slash needed. */
  baseUrl: string;
  apiKey: string;
}

/** The normalised pieces an adapter reads out of a response, in arrival order. */
export type AdapterEvent =
  | { type: "start"; requestId?: string | undefined; model?: string | undefined }
  | { type: "text"; delta: string }
  | { type: "media"; mediaType: GeneratedMedia["mediaType"]; data: string }
  | { type: "refusal"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "thinking.signature"; signature: string }
  | { type: "thinking.redacted"; data: string }
  /** L1: structured reasoning state to send back unchanged (OpenRouter-style `reasoning_details`), whole, once. */
  | { type: "thinking.details"; details: Record<string, unknown>[] }
  | { type: "tool.start"; index: number; id: string; name: string }
  | { type: "tool.delta"; index: number; delta: string }
  /** Counts as the provider reports them; later reports replace earlier fields (both formats send cumulative counts). */
  | { type: "usage"; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number; reportedCost?: number }
  | { type: "stop"; reason: StopReason; raw: string };

/** A model the provider says this key can use. Only what the listing reports; the rest comes from the catalog. */
export interface ListedModel {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** L1: what an OpenRouter-style listing also says (prices per token there, per million here). */
  prices?: { inputPerMTok: number; outputPerMTok: number; cachedInputPerMTok: number };
  tools?: { supported: boolean; parallel: boolean; forced: boolean };
  vision?: boolean;
  chatImageOutput?: boolean;
  /** The model reasons (an effort is accepted); `mandatory` when it cannot be turned off. */
  reasoning?: { mandatory: boolean; efforts: string[] };
}

export interface Adapter {
  readonly format: ApiFormat;
  chatRequest(endpoint: Endpoint, request: ChatRequest, passport: ModelPassport, stream: boolean): HttpRequest;
  /** Reads a streamed body. Throws a {@link ProviderError} for an error event, or when the stream ends unfinished. */
  parseStream(body: AsyncIterable<Uint8Array>): AsyncGenerator<AdapterEvent>;
  /** Reads a whole (non-streamed) JSON response. */
  parseResponse(json: unknown): AdapterEvent[];
  /** A non-2xx answer as one typed error, with plain words and no key or header in it. */
  mapError(status: number, headers: Record<string, string>, body: string): ProviderError;
  modelsRequest(endpoint: Endpoint, cursor?: string): HttpRequest;
  parseModels(json: unknown): { models: ListedModel[]; next?: string | undefined };
  /**
   * The request that continues a reply cut short, by sending what arrived as the start of the assistant's turn
   * (prefill), or undefined where the format or the passport cannot continue (the runner then asks again).
   */
  continuation(request: ChatRequest, partial: ChatMessage, passport: ModelPassport): ChatRequest | undefined;
}

/** Joins a base address and a path without doubling or dropping a slash. */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

/** Parses JSON or returns undefined (a provider's error body is not always JSON: proxies answer with HTML). */
export function tryJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Reads `obj.a.b…` from unknown JSON without trusting its shape. */
export function dig(obj: unknown, ...path: (string | number)[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined);
