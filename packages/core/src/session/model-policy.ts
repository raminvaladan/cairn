import type { Model } from "@cairn/db";
import type { ModelPassport, ModelPrices } from "@cairn/protocol";
import { isRoutedFree } from "@cairn/protocol/model-routing";

export const AUTO_REPLACE_KEY = "models.autoReplace";
export const BACKUP_MODEL_KEY = "models.backup";
export const CHECKER_MODEL_KEY = "checker.model";

export type ConfiguredModel = Model & { passport: ModelPassport };
const tierRank = { unknown: 0, fast: 1, strong: 2, frontier: 3 } as const;

export function sameOrBetter(candidate: ConfiguredModel, original: ConfiguredModel): boolean {
  return candidate.passport.tier !== "unknown" && tierRank[candidate.passport.tier] >= tierRank[original.passport.tier];
}

function rates(prices: ModelPrices): number[] {
  return [prices.inputPerMTok, prices.outputPerMTok, prices.cachedInputPerMTok, prices.cacheWritePerMTok ?? prices.inputPerMTok];
}

export function replacementFor(original: ConfiguredModel, models: readonly ConfiguredModel[], baseUrl: string | undefined): ConfiguredModel | undefined {
  const allowed = models.filter((candidate) => {
    if (candidate.id === original.id || candidate.providerAccountId !== original.providerAccountId || !sameOrBetter(candidate, original)) return false;
    if (candidate.passport.tools.supported === "no" && original.passport.tools.supported === "yes") return false;
    const current = original.passport.prices;
    const next = candidate.passport.prices;
    if (!current || !next || !rates(next).every((rate, i) => rate <= rates(current)[i]!)) return false;
    const routed = (m: ConfiguredModel) => isRoutedFree({ modelKey: m.modelKey, prices: m.passport.prices, accountBaseUrl: baseUrl });
    return routed(original) === routed(candidate);
  });
  return allowed.sort((a, b) =>
    tierRank[b.passport.tier] - tierRank[a.passport.tier] ||
    a.passport.prices!.outputPerMTok - b.passport.prices!.outputPerMTok ||
    a.modelKey.localeCompare(b.modelKey)
  )[0];
}

export function replacementCost(prices: ModelPrices | null): string {
  if (!prices) return "The provider's price is unknown.";
  const estimate = (prices.inputPerMTok + prices.outputPerMTok) / 1000;
  const cost = estimate === 0 ? "$0" : estimate < 0.000001 ? "less than $0.000001" : `about $${estimate.toPrecision(2)}`;
  return `Estimated ${cost} per 1,000 input and 1,000 output tokens. The task's cost depends on its usage.`;
}

export function checkerModelFor(builder: ConfiguredModel, configured: unknown, models: readonly ConfiguredModel[]): ConfiguredModel {
  return models.find((m) => m.id === configured && m.modelKey !== builder.modelKey && sameOrBetter(m, builder)) ?? builder;
}
