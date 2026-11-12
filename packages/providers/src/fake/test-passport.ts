/** A passport for tests against the fake provider: tools on (parallel and forced), a small made-up price. */
import type { ApiFormat, ModelPassport } from "@cairn/protocol";
import { conservativePassport } from "../catalog.js";

export function testPassport(format: ApiFormat, over: Partial<ModelPassport> = {}): ModelPassport {
  return {
    ...conservativePassport("custom", format, { id: "fake-model" }),
    tools: { supported: "yes", parallel: true, forced: true },
    prices: { currency: "USD", inputPerMTok: 1, outputPerMTok: 2, cachedInputPerMTok: 0.1 },
    ...over,
  };
}
