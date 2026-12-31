/**
 * The internal model format (brief §4.1) and the model passport (brief §4.2). Schemas and types only, no logic.
 *
 * Every provider adapter (`@cairn/providers`) translates this one format to its wire format and back, so the rest of
 * Cairn never sees a provider's shapes. Model names, limits and prices are never in an adapter: they live in a
 * passport, which comes from the catalog (a bundled snapshot now, UpFork's configuration endpoint later).
 */
import { z } from "zod";

// ─── Content ───────────────────────────────────────────────────────────────────────────────────────────────────

export const TextPart = z.strictObject({ type: z.literal("text"), text: z.string() });
export const ImageMediaType = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const ImagePart = z.strictObject({
  type: z.literal("image"),
  mediaType: ImageMediaType,
  /** Base64, no data-URL prefix. */
  data: z.string(),
});
export const GeneratedMediaType = z.enum(["image/png", "image/jpeg", "image/webp", "video/mp4", "video/webm"]);
export const GeneratedMedia = z.strictObject({
  mediaType: GeneratedMediaType,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type GeneratedMedia = z.infer<typeof GeneratedMedia>;

/**
 * A model's thinking. `signature` is the provider's opaque proof that must travel back unchanged with the block
 * (Anthropic); `redacted` blocks carry only provider-encrypted `data` and no readable text.
 */
export const ThinkingPart = z.strictObject({
  type: z.literal("thinking"),
  text: z.string(),
  signature: z.string().optional(),
  redacted: z.boolean().optional(),
  data: z.string().optional(),
  /**
   * L1: OpenRouter-style `reasoning_details` (signed, summarised or encrypted reasoning state) exactly as the provider
   * sent them, kept only when they carry state beyond plain text, and sent back unchanged on the same assistant message.
   */
  details: z.array(z.record(z.string(), z.unknown())).max(256).optional(),
});
/**
 * A tool call. `input` is the parsed arguments. When the model sent arguments that are not valid JSON, `input` is
 * `{}`, `rawInput` holds what arrived and `inputError` says why; the caller decides (P5 answers it with an error result).
 */
export const ToolCallPart = z.strictObject({
  type: z.literal("tool_call"),
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(128),
  input: z.record(z.string(), z.unknown()),
  rawInput: z.string().optional(),
  inputError: z.string().max(500).optional(),
});
export const ToolResultPart = z.strictObject({
  type: z.literal("tool_result"),
  toolCallId: z.string().min(1).max(256),
  content: z.union([z.string(), z.array(z.union([TextPart, ImagePart]))]),
  isError: z.boolean().optional(),
});

/** A user-attached PDF (P19 follow-up): sent natively as a document (Anthropic) or a file part (OpenAI). */
export const DocumentPart = z.strictObject({
  type: z.literal("document"),
  mediaType: z.literal("application/pdf"),
  /** Base64, no data-URL prefix. */
  data: z.string(),
  name: z.string().max(256),
});
export type DocumentPart = z.infer<typeof DocumentPart>;

export const ContentPart = z.discriminatedUnion("type", [TextPart, ImagePart, DocumentPart, ThinkingPart, ToolCallPart, ToolResultPart]);
export type TextPart = z.infer<typeof TextPart>;
export type ImagePart = z.infer<typeof ImagePart>;
export type ThinkingPart = z.infer<typeof ThinkingPart>;
export type ToolCallPart = z.infer<typeof ToolCallPart>;
export type ToolResultPart = z.infer<typeof ToolResultPart>;
export type ContentPart = z.infer<typeof ContentPart>;

/** One conversation message. The system prompt is not a message: it is the request's layered `system`. */
export const ChatMessage = z.strictObject({
  role: z.enum(["user", "assistant"]),
  content: z.array(ContentPart),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ToolDefinition = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  description: z.string().max(10_000),
  /** A JSON Schema object for the tool's input. */
  inputSchema: z.record(z.string(), z.unknown()),
});
export type ToolDefinition = z.infer<typeof ToolDefinition>;

/**
 * One block of the system prompt with its layer (brief §4.4): `stable` (rules, tool guidance) changes almost never,
 * `slow` (project map, lessons) changes now and then, and the conversation follows. Adapters place cache breakpoints
 * at the end of each layer so a provider's prompt cache hits on everything before the conversation's new turn.
 */
export const SystemBlock = z.strictObject({ text: z.string(), layer: z.enum(["stable", "slow"]) });
export type SystemBlock = z.infer<typeof SystemBlock>;

export const ChatRequest = z.strictObject({
  /** The provider's model id (a passport's `modelKey`). */
  model: z.string().min(1).max(200),
  system: z.array(SystemBlock),
  tools: z.array(ToolDefinition),
  messages: z.array(ChatMessage),
  maxOutputTokens: z.number().int().positive(),
  requestImageOutput: z.boolean().optional(),
  /**
   * Ask for thinking. How it is sent depends on the passport's `thinking` style: an effort level (adaptive thinking,
   * reasoning effort) or a token budget. Ignored for a model that does not think.
   */
  reasoning: z
    .strictObject({ effort: z.enum(["low", "medium", "high"]).optional(), budgetTokens: z.number().int().positive().optional() })
    .optional(),
  toolChoice: z.union([z.enum(["auto", "none", "required"]), z.strictObject({ name: z.string() })]).optional(),
  parallelToolCalls: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
});
export type ChatRequest = z.infer<typeof ChatRequest>;

// ─── Results ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Tokens of one request. `cachedInputTokens` were read from the provider's cache; `cacheWriteTokens` were written. */
export const Usage = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  /**
   * L1: what the provider says it charged for this request (`usage.cost`, in the key's currency, USD here), when it
   * reports one. It replaces the figure computed from the passport's prices: 0 then means free, read from the provider.
   */
  reportedCost: z.number().nonnegative().optional(),
  /** True when the provider did not report usage and Cairn counted it from characters (brief §4.4). */
  estimated: z.boolean(),
});
export type Usage = z.infer<typeof Usage>;

/** Why a response ended, in the app's words. */
export const StopReason = z.enum(["end", "tool_use", "max_tokens", "refusal", "context_overflow", "pause", "other"]);
export type StopReason = z.infer<typeof StopReason>;

/**
 * The small set of failures the rest of the app acts on (brief §4.5). Every provider error maps to one of these.
 * `retryable` failures are retried by the runner within its bounds; the others go straight to the person.
 */
export const ProviderErrorKind = z.enum([
  "auth", // wrong or revoked key
  "rate_limited", // slow down; `retryAfterMs` when the provider said how long
  "quota", // the account's credit or quota is used up
  "context_too_long", // the request is bigger than the model takes
  "network", // name not resolved, refused, reset, TLS, proxy
  "timeout", // connect, first byte, idle between chunks, or total
  "provider", // the provider's own fault (5xx, overloaded, malformed stream)
  "refused", // the provider will not serve this (403: region or permission; content policy)
  "bad_request", // the provider rejected the request's shape (a bug on our side)
  "not_found", // unknown model or endpoint (wrong base address or model id)
  "cancelled", // the person or the app stopped it
]);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKind>;

/** A failure as it may cross a process boundary or reach the person: plain words, never a key or a header. */
export const ProviderFailure = z.strictObject({
  kind: ProviderErrorKind,
  message: z.string().max(500),
  status: z.number().int().optional(),
  retryAfterMs: z.number().int().nonnegative().optional(),
  /** A short technical code for the log (`ECONNRESET`, `idle`, `overloaded_error`), never a value. */
  code: z.string().max(64).optional(),
  requestId: z.string().max(128).optional(),
});
export type ProviderFailure = z.infer<typeof ProviderFailure>;

// ─── The model passport (brief §4.2) ───────────────────────────────────────────────────────────────────────────

export const ApiFormat = z.enum(["openai", "anthropic"]);
export type ApiFormat = z.infer<typeof ApiFormat>;

export const ModelPrices = z.strictObject({
  currency: z.literal("USD"),
  inputPerMTok: z.number().nonnegative(),
  outputPerMTok: z.number().nonnegative(),
  /** Price of input read from the provider's cache. */
  cachedInputPerMTok: z.number().nonnegative(),
  /** Price of input written to the cache, where the provider charges for it. */
  cacheWritePerMTok: z.number().nonnegative().optional(),
});
export type ModelPrices = z.infer<typeof ModelPrices>;

export const ContextWindowSource = z.enum(["provider", "default"]);
export type ContextWindowSource = z.infer<typeof ContextWindowSource>;

export const ModelPassport = z.strictObject({
  /** The provider's model id. */
  modelKey: z.string().min(1).max(200),
  displayName: z.string().min(1).max(200),
  format: ApiFormat,
  /** A known provider's id from the catalog (`openai`, `anthropic`, …) or `custom`. */
  provider: z.string().min(1).max(64),
  contextWindow: z.number().int().positive(),
  contextWindowSource: ContextWindowSource.optional(),
  maxOutputTokensSource: ContextWindowSource.optional(),
  maxOutputTokens: z.number().int().positive(),
  /** `forced`: the model accepts "you must call a tool" (some reject it with a 400; the adapter then asks with auto). */
  tools: z.strictObject({ supported: z.enum(["yes", "no", "unknown"]), parallel: z.boolean(), forced: z.boolean() }),
  vision: z.boolean(),
  chatImageOutput: z.boolean().optional(),
  /**
   * How the model thinks, which sets the request's shape: `adaptive` (the model decides, steered by an effort level),
   * `budget` (a token budget), `effort` (an OpenAI-style reasoning effort), or `none`.
   */
  thinking: z.enum(["none", "adaptive", "budget", "effort"]),
  builtInSearch: z.boolean(),
  /** `automatic`: the provider caches identical prefixes itself; `explicit`: breakpoints are marked in the request. */
  promptCache: z.enum(["automatic", "explicit", "none"]),
  /** Null when the price is not known: cost is then shown as unknown, never as zero. */
  prices: ModelPrices.nullable(),
  tier: z.enum(["frontier", "strong", "fast", "unknown"]),
  slow: z.boolean().optional(),
  roles: z.array(z.enum(["leader", "worker"])),
  quirks: z.array(z.string().max(300)),
  /** How a dropped stream is resumed: continue from what arrived (`prefill`) or ask again from the start. */
  resume: z.enum(["prefill", "restart"]),
  /** Wire details that differ between servers of one format (OpenAI-compatible servers vary). */
  wire: z
    .strictObject({
      /** Which output-limit field the server reads. */
      maxTokensField: z.enum(["max_completion_tokens", "max_tokens"]).optional(),
      /** Whether the server accepts `stream_options.include_usage`. */
      streamUsage: z.boolean().optional(),
      /** Replay the same model’s reasoning alongside its tool calls. */
      replayToolReasoning: z.boolean().optional(),
    })
    .optional(),
  /**
   * Q1 (items 32.9, 28.4): how this model works while the person decides. `openQuestion`: it goes on with other steps
   * while a question is open; `assumptions`: a decision that can be undone becomes an assumption card instead of a
   * question; `midWorkMessages`: it takes a message while it works ("Tell it now", "Stop and read this"). Measured by
   * Bench later (`by: "bench"`); absent, the tier's safe default ({@link workingOf}).
   */
  working: z.strictObject({ openQuestion: z.boolean(), assumptions: z.boolean(), midWorkMessages: z.boolean(), by: z.enum(["default", "bench"]) }).optional(),
  /** `catalog` (from the snapshot), `conservative` (unknown model, safe defaults), `probed` (after the probe). */
  source: z.enum(["catalog", "conservative", "probed"]),
  /** True for the labelled example entries shipped until Ramin chooses the defaults (brief §2.4). */
  example: z.boolean().optional(),
  /** Where the limits and prices were read, and when. */
  sourceUrl: z.string().max(500).optional(),
  readOn: z.string().max(10).optional(),
});
export type ModelPassport = z.infer<typeof ModelPassport>;

/**
 * Q1 (D-Q1-01): a model's working switches. Until Bench measures a model, the safe default is by tier: a frontier or
 * strong model goes on with an open question, makes assumption cards and takes a message mid-work; a fast model or one
 * of unknown capability does none of it (it asks and stops, and every message waits for the end of the task).
 */
export function workingOf(p: Pick<ModelPassport, "tier" | "working">): { openQuestion: boolean; assumptions: boolean; midWorkMessages: boolean; by: "default" | "bench" } {
  if (p.working) return p.working;
  const on = p.tier === "frontier" || p.tier === "strong";
  return { openQuestion: on, assumptions: on, midWorkMessages: on, by: "default" };
}

// ─── Network settings (brief §7.2) ─────────────────────────────────────────────────────────────────────────────

export const ProxySetting = z.discriminatedUnion("mode", [
  /** The operating system's proxy (in the app: Chromium's resolution of Windows' settings, PAC included). */
  z.strictObject({ mode: z.literal("system") }),
  z.strictObject({ mode: z.literal("none") }),
  z.strictObject({
    mode: z.literal("manual"),
    /** `http`: an HTTP proxy that tunnels with CONNECT (for http and https targets). `socks5`: names resolved by the proxy. */
    scheme: z.enum(["http", "socks5"]),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65_535),
  }),
]);
export type ProxySetting = z.infer<typeof ProxySetting>;

export const NetworkTimeouts = z.strictObject({
  connectMs: z.number().int().positive(),
  /** Request sent until the response's headers (a thinking model can be slow to start). */
  firstByteMs: z.number().int().positive(),
  /** Longest silence between two chunks of a stream. */
  idleMs: z.number().int().positive(),
  totalMs: z.number().int().positive(),
});
export type NetworkTimeouts = z.infer<typeof NetworkTimeouts>;

export const NetworkSettings = z.strictObject({
  proxy: ProxySetting,
  timeouts: NetworkTimeouts,
  /** Attempts per call, the first included. */
  maxAttempts: z.number().int().min(1).max(12),
});
export type NetworkSettings = z.infer<typeof NetworkSettings>;

/** One step of a connection test, in order, with plain words for the person. */
export const ConnectionStep = z.strictObject({
  step: z.enum(["proxy", "dns", "connect", "tls", "http", "models"]),
  ok: z.boolean(),
  ms: z.number().nonnegative(),
  detail: z.string().max(300),
});
export const ConnectionReport = z.strictObject({
  ok: z.boolean(),
  /** One sentence: what worked, or what failed and what to try. */
  summary: z.string().max(500),
  failure: ProviderFailure.optional(),
  steps: z.array(ConnectionStep),
  /** How many models the key can use, when the listing worked. */
  models: z.number().int().nonnegative().optional(),
});
export type ConnectionStep = z.infer<typeof ConnectionStep>;
export type ConnectionReport = z.infer<typeof ConnectionReport>;

// ─── The catalog (brief §4.2) ──────────────────────────────────────────────────────────────────────────────────

/** A provider the catalog knows: how to reach it by default and which wire format it speaks. */
export const CatalogProvider = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  displayName: z.string().min(1).max(100),
  format: ApiFormat,
  defaultBaseUrl: z.url().max(500),
  docsUrl: z.url().max(500).optional(),
  example: z.boolean().optional(),
});
export type CatalogProvider = z.infer<typeof CatalogProvider>;

/**
 * The catalog: bundled with the app as a snapshot, later replaced at runtime by UpFork's configuration endpoint
 * (same shape). Model entries are passports without the per-account parts.
 */
export const CatalogSnapshot = z.strictObject({
  /** Bumped whenever an entry changes, so a newer runtime copy can be told from the bundled one. */
  version: z.string().min(1).max(32),
  generatedOn: z.string().max(10),
  providers: z.array(CatalogProvider),
  models: z.array(ModelPassport.omit({ source: true })),
});
export type CatalogSnapshot = z.infer<typeof CatalogSnapshot>;
