/**
 * The honest forecast of brief §6.2 principle 5: before work starts, what the next turn will probably take, labelled
 * as an estimate and saying what it is based on. Nothing is invented: with turns behind it in this session, the range
 * is what those turns took; with none, only what is known now (the size of the request and the model's prices) is
 * given, and steps and time are said to be unknown until the first turn ends.
 */
import type { TurnStat } from "./timeline";

export interface Prices {
  inputPerMTok: number;
  outputPerMTok: number;
  cachedInputPerMTok: number;
}

export interface Forecast {
  steps?: [number, number];
  timeMs?: [number, number];
  cost?: [number, number];
  /** Tokens the next request will send (context + system + tools), estimated. */
  nextTokens: number;
  /** The price of sending that request once, when the model's prices are known. */
  nextCost?: number;
  basis: string;
}

/** How many recent turns the range is taken from. */
export const FORECAST_TURNS = 5;

export function forecast(input: { turns: readonly TurnStat[]; nextTokens: number; prices: Prices | null }): Forecast {
  const nextCost = input.prices ? (input.nextTokens / 1_000_000) * input.prices.inputPerMTok : undefined;
  const base = { nextTokens: input.nextTokens, ...(nextCost !== undefined ? { nextCost } : {}) };
  const recent = input.turns.filter((t) => t.steps > 0).slice(-FORECAST_TURNS);
  if (recent.length === 0) {
    return { ...base, basis: "Steps and time are unknown until this session has finished a turn." };
  }
  const range = (f: (t: TurnStat) => number): [number, number] => {
    const values = recent.map(f);
    return [Math.min(...values), Math.max(...values)];
  };
  const costs = range((t) => t.cost);
  return {
    ...base,
    steps: range((t) => t.steps),
    timeMs: range((t) => t.durationMs),
    ...(costs[1] > 0 ? { cost: costs } : {}),
    basis: `From ${recent.length === 1 ? "the last turn" : `the last ${recent.length} turns`} in this session.`,
  };
}
