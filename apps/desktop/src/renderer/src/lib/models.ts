/**
 * Executable models of the person's own keys, ticked for the picker, and Auto's choice among them.
 * Subscription catalog previews enter the picker independently and cannot become an Auto choice.
 *
 * Auto picks by a fixed, stated rule (D-P7-06): the strongest tier the person has enabled, and among those the
 * cheapest by output price (unknown prices last). It is the conservative reading of "by task and budget" until Ramin
 * decides the real policy: the rule is one function, easy to replace.
 */
import type { AccountView, ModelView } from "@cairn/protocol";

export interface PickModel extends ModelView {
  accountId: string;
  accountLabel: string;
  accountProvider?: string;
  /** `${accountId}/${modelKey}`: the picker's and favourites' id. */
  ref: string;
  /** The account's base address (B1: to tell a router's free offer from a model on the person's own machine). */
  accountBaseUrl?: string;
}

export const AUTO = "auto";

/**
 * Q1 (item 28.4): whether the model takes a message while it works: its passport's measured switch, else the tier's safe
 * default (D-Q1-01, the same rule as the protocol's `workingOf`). Kept here, not imported: a value from `@cairn/protocol`
 * brings zod into the renderer, whose no-eval CSP then reports violations (LESSONS P9.3).
 */
export function takesMidWork(m: Pick<PickModel, "tier" | "working">): boolean {
  return m.working ? m.working.midWorkMessages : m.tier === "frontier" || m.tier === "strong";
}

const TIER_RANK: Record<string, number> = { frontier: 0, strong: 1, fast: 2, unknown: 3 };
export const TIER_NAMES: Record<string, string> = { frontier: "Frontier", strong: "Strong", fast: "Fast", unknown: "Unknown tier" };

export function mineModels(accounts: readonly AccountView[]): PickModel[] {
  const out: PickModel[] = [];
  for (const a of accounts) {
    if (!a.hasKey) continue;
    for (const m of a.models) if (m.enabled) out.push({ ...m, accountId: a.id, accountLabel: a.label, accountProvider: a.provider, ref: `${a.id}/${m.modelKey}`, accountBaseUrl: a.baseUrl });
  }
  return out;
}

export function autoChoice(models: readonly PickModel[]): { model: PickModel; reason: string } | undefined {
  const candidates = models.filter(m => !m.provisionedAccess || m.provisionedAccess === "confirmed");
  if (candidates.length === 0) return undefined;
  const sorted = candidates.sort((a, b) => {
    const t = (TIER_RANK[a.tier] ?? 9) - (TIER_RANK[b.tier] ?? 9);
    if (t !== 0) return t;
    const pa = a.prices?.outputPerMTok ?? Number.POSITIVE_INFINITY;
    const pb = b.prices?.outputPerMTok ?? Number.POSITIVE_INFINITY;
    if (pa !== pb) return pa - pb;
    return a.displayName.localeCompare(b.displayName);
  });
  const model = sorted[0]!;
  const peers = models.filter((m) => m.tier === model.tier).length;
  const reason =
    `Auto chose ${model.displayName}: ${model.tier === "unknown" ? "none of your models has a known tier" : `the strongest tier you have enabled (${TIER_NAMES[model.tier]})`}` +
    (peers > 1 ? `, and the cheapest of the ${peers} at that tier.` : ".");
  return { model, reason };
}

/** "$3 / $15" per million tokens, or "Price unknown". */
export function priceWords(m: Pick<ModelView, "prices">): string {
  if (!m.prices) return "Price unknown";
  const f = (n: number) => n > 0 && n < 0.000001 ? "<$0.000001" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
  return `${f(m.prices.inputPerMTok)} / ${f(m.prices.outputPerMTok)}`;
}

export function contextWords(tokens: number): string {
  return tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M` : `${Math.round(tokens / 1000)}k`;
}

export { isRoutedFree, ROUTED_FREE_NOTE } from "@cairn/protocol/model-routing";
