/**
 * Cost of a request from its usage and the model's passport (brief §4.4). Prices are per million tokens and live in the
 * passport (from the catalog), never here. A model with no known price costs "unknown", never zero.
 *
 * Usage is normalised by the adapters so that `inputTokens` is all input the model processed; `cachedInputTokens` and
 * `cacheWriteTokens` are the parts of it read from and written to the provider's cache.
 */
import type { ModelPrices, Usage } from "@cairn/protocol";

export interface Cost {
  amount: number;
  currency: "USD";
  /** True when the token counts were estimated (the provider reported none) — shown as an estimate. */
  estimated: boolean;
}

const PER = 1_000_000;

export function costOf(usage: Usage, prices: ModelPrices | null): Cost | undefined {
  // L1: the provider's own figure for what it charged wins over the passport's prices (a free call reads as free).
  if (usage.reportedCost !== undefined) return { amount: Math.round(usage.reportedCost * PER) / PER, currency: "USD", estimated: false };
  if (!prices) return undefined;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  const written = Math.min(usage.cacheWriteTokens, usage.inputTokens - cached);
  const fresh = usage.inputTokens - cached - written;
  const amount =
    (fresh * prices.inputPerMTok +
      cached * prices.cachedInputPerMTok +
      written * (prices.cacheWritePerMTok ?? prices.inputPerMTok) +
      usage.outputTokens * prices.outputPerMTok) /
    PER;
  // Rounded to a millionth of a dollar: below that a sum of many requests would only carry float noise.
  return { amount: Math.round(amount * PER) / PER, currency: "USD", estimated: usage.estimated };
}

/**
 * An estimate before the work starts (brief §4.4): input from the request's size, output from the expected reply
 * length. Always labelled `estimated`, and later compared with the real figure.
 */
export function estimateCost(inputChars: number, expectedOutputTokens: number, prices: ModelPrices | null): Cost | undefined {
  return costOf(
    { inputTokens: Math.ceil(inputChars / 4), outputTokens: expectedOutputTokens, cachedInputTokens: 0, cacheWriteTokens: 0, estimated: true },
    prices,
  );
}
