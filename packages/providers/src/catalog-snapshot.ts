/**
 * The catalog snapshot bundled with the app (brief §4.2). Its shape is the one UpFork's configuration endpoint will
 * serve (`CatalogSnapshot` in `@cairn/protocol`), so a runtime copy replaces it without code changes.
 *
 * EVERY ENTRY HERE IS A LABELLED EXAMPLE (`example: true`). Which providers and models Cairn offers by default, and the
 * prices it shows, are Ramin's decision (brief §2.4). The examples exist so the mechanism (discovery joined with
 * passports, cost from prices, behaviour from capabilities) runs end to end. Each number was read from the provider's
 * own pages on 2026-11-12 (`sourceUrl`); none is from memory. Standard (non-batch, short-context) prices, USD per
 * million tokens; the Anthropic cache-write price is the 5-minute one.
 */
import type { CatalogSnapshot } from "@cairn/protocol";

const ANTHROPIC_PRICING = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENAI_PRICING = "https://developers.openai.com/api/docs/pricing";
const READ = "2026-11-12";

const NO_FORCED_TOOLS = 'Rejects forced tool use (tool_choice "any" or "tool") with a 400; Cairn asks with "auto".';
const THINKING_ALWAYS_ON = 'Thinking is always on: thinking.type "disabled" is a 400, so Cairn leaves the field out.';
const NO_PREFILL = "No assistant prefill (Claude 4.6 and later): a cut stream is asked again from the start.";

export const BUNDLED_SNAPSHOT: CatalogSnapshot = {
  version: "2026.11.12-1",
  generatedOn: READ,
  providers: [
    { id: "anthropic", displayName: "Anthropic", format: "anthropic", defaultBaseUrl: "https://api.anthropic.com/v1", docsUrl: "https://platform.claude.com/docs/en/api/overview", example: true },
    { id: "openai", displayName: "OpenAI", format: "openai", defaultBaseUrl: "https://api.openai.com/v1", docsUrl: "https://developers.openai.com/api/reference/overview", example: true },
  ],
  models: [
    {
      modelKey: "claude-opus-5-5",
      displayName: "Claude Opus 5.5",
      format: "anthropic",
      provider: "anthropic",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      tools: { supported: "yes", parallel: true, forced: false },
      vision: true,
      thinking: "adaptive",
      builtInSearch: false,
      promptCache: "explicit",
      prices: { currency: "USD", inputPerMTok: 4, outputPerMTok: 20, cachedInputPerMTok: 0.2, cacheWritePerMTok: 5 },
      tier: "frontier",
      roles: ["leader", "worker"],
      quirks: [NO_FORCED_TOOLS, THINKING_ALWAYS_ON, NO_PREFILL],
      resume: "restart",
      example: true,
      sourceUrl: ANTHROPIC_PRICING,
      readOn: READ,
    },
    {
      modelKey: "claude-sonnet-5-5",
      displayName: "Claude Sonnet 5.5",
      format: "anthropic",
      provider: "anthropic",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      tools: { supported: "yes", parallel: true, forced: false },
      vision: true,
      thinking: "adaptive",
      builtInSearch: false,
      promptCache: "explicit",
      prices: { currency: "USD", inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1, cacheWritePerMTok: 2.5 },
      tier: "strong",
      roles: ["leader", "worker"],
      quirks: [NO_FORCED_TOOLS, NO_PREFILL],
      resume: "restart",
      example: true,
      sourceUrl: ANTHROPIC_PRICING,
      readOn: READ,
    },
    {
      modelKey: "claude-haiku-5-5",
      displayName: "Claude Haiku 5.5",
      format: "anthropic",
      provider: "anthropic",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      tools: { supported: "yes", parallel: true, forced: true },
      vision: true,
      thinking: "adaptive",
      builtInSearch: false,
      promptCache: "explicit",
      prices: { currency: "USD", inputPerMTok: 0.1, outputPerMTok: 0.5, cachedInputPerMTok: 0.01, cacheWritePerMTok: 0.125 },
      tier: "fast",
      roles: ["worker"],
      quirks: ["Prices above are for prompts up to 100,000 tokens; above that it is $0.50 in / $2.50 out.", NO_PREFILL],
      resume: "restart",
      example: true,
      sourceUrl: ANTHROPIC_PRICING,
      readOn: READ,
    },
    {
      modelKey: "gpt-6-astra",
      displayName: "GPT-6 Astra",
      format: "openai",
      provider: "openai",
      contextWindow: 1_050_000,
      maxOutputTokens: 128_000,
      tools: { supported: "yes", parallel: true, forced: true },
      vision: false,
      thinking: "effort",
      builtInSearch: false,
      promptCache: "automatic",
      prices: { currency: "USD", inputPerMTok: 10, outputPerMTok: 50, cachedInputPerMTok: 1, cacheWritePerMTok: 12.5 },
      tier: "frontier",
      roles: ["leader", "worker"],
      quirks: ["Vision not checked for this entry."],
      resume: "restart",
      wire: { maxTokensField: "max_completion_tokens", streamUsage: true },
      example: true,
      sourceUrl: OPENAI_PRICING,
      readOn: READ,
    },
    {
      modelKey: "gpt-6.1-sol",
      displayName: "GPT-6.1 Sol",
      format: "openai",
      provider: "openai",
      contextWindow: 1_050_000,
      maxOutputTokens: 128_000,
      tools: { supported: "yes", parallel: true, forced: true },
      vision: false,
      thinking: "effort",
      builtInSearch: false,
      promptCache: "automatic",
      prices: { currency: "USD", inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1, cacheWritePerMTok: 2.5 },
      tier: "strong",
      roles: ["leader", "worker"],
      quirks: ["Vision not checked for this entry."],
      resume: "restart",
      wire: { maxTokensField: "max_completion_tokens", streamUsage: true },
      example: true,
      sourceUrl: OPENAI_PRICING,
      readOn: READ,
    },
  ],
};
