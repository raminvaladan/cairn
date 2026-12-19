import { Bot, Cpu, Eye, Globe, Wrench } from "lucide-react";
import type { HostedCatalogView } from "@cairn/protocol";
import { UpForkMark } from "../brand/UpForkMark";
import { ProviderMark } from "../brand/ProviderMark";
import { AUTO, ROUTED_FREE_NOTE, TIER_NAMES, contextWords, isRoutedFree, priceWords, type PickModel } from "../lib/models";
import type { PickerOption } from "../ui/menu";

const MARK_ICON = { tools: Wrench, vision: Eye, search: Globe } as const;

export function hostedCatalogStatus(view: HostedCatalogView | undefined): string {
  if (!view) return "Checking subscription models…";
  switch (view.status) {
    case "signed_out": return "Sign in to UpFork to see models included in your plan.";
    case "unsupported": return "This server or Cairn version does not support the subscription catalog.";
    case "offline": return "UpFork is offline. Recent catalog entries are previews only.";
    case "stale": return "The cached catalog expired. Reconnect to refresh it.";
    case "unavailable": return "The subscription catalog is unavailable.";
    case "current":
      if (!view.catalog?.enabled) return "Subscription model access is off for this plan.";
      if (!view.catalog.models.length) return "There are no eligible subscription models for this plan.";
      return "Subscription catalog previews. Hosted execution will be available in a later release.";
  }
}

export function modelOptions(models: readonly PickModel[], hosted?: HostedCatalogView): PickerOption[] {
  return [
    { id: AUTO, label: "Auto", icon: <Bot aria-hidden className="size-4" />, hint: "Picks among your models by a stated rule", favourable: false, testId: "model-option-auto" },
    ...(hosted?.catalog?.models ?? []).map((m): PickerOption => ({
      id: `upfork/${m.id}`, label: m.label, group: "UpFork subscription", disabled: true, filterIds: ["subscription"],
      icon: m.icon === "/email/mark.png" ? <UpForkMark className="size-5" /> : <Cpu aria-hidden className="size-5" />,
      testId: `hosted-model-${m.id}`,
      hint: `${m.provider} · ${m.tier[0]!.toUpperCase()}${m.tier.slice(1)} · ${contextWords(m.contextWindow)} context · ${contextWords(m.maxOutput)} output`,
      keywords: `${m.id} ${m.capabilities.join(" ")} ${m.tags.join(" ")} ${m.description}`,
      below: <div className="mt-2 space-y-1.5 pl-12 text-xs text-muted-foreground">
        {m.description && <p className="break-words">{m.description}</p>}
        <p className="flex flex-wrap gap-1.5">
          {m.capabilities.map((c) => <span key={c} className="rounded border px-1.5 py-0.5">{c}</span>)}
          {m.supportsCache && <span className="rounded border px-1.5 py-0.5">cache</span>}
        </p>
      </div>,
      trailing: <span className="shrink-0 rounded-md border px-2 py-1 text-[11px] text-muted-foreground">Preview</span>,
    })),
    ...models.map((m) => {
      const marks = (["tools", "vision", "search"] as const).filter((k) => m[k]);
      return {
        id: m.ref,
        label: m.displayName,
        group: "Your API keys",
        filterIds: ["own", ...(m.prices?.inputPerMTok === 0 && m.prices.outputPerMTok === 0 ? ["free"] : [])],
        icon: <ProviderMark baseUrl={m.accountBaseUrl} />,
        testId: `model-option-${m.modelKey}`,
        hint: [m.accountLabel, ...(m.accountProvider && m.accountProvider !== "custom" && m.accountProvider.toLowerCase() !== m.accountLabel.toLowerCase() ? [m.accountProvider] : []), m.slow ? `${TIER_NAMES[m.tier]} · Slow` : TIER_NAMES[m.tier], `${contextWords(m.contextWindow)} context${m.contextWindowSource === "default" ? " (estimated)" : ""}`, m.prices ? `${priceWords(m)} per 1M tokens${m.example ? " (catalog)" : ""}` : "Price unknown"].join(" · "),
        keywords: `${m.modelKey} ${marks.join(" ")} ${m.tier}`,
        // B1: a router's free offer says, under its name, who may see the prompts (one plain line, no choice taken).
        ...(isRoutedFree(m)
          ? { below: <p className="mt-1 text-xs leading-snug text-muted-foreground" data-testid={`model-note-${m.modelKey}`}>{ROUTED_FREE_NOTE}</p> }
          : {}),
        trailing: (
          <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
            {marks.map((mark) => {
              const Icon = MARK_ICON[mark];
              return <Icon key={mark} role="img" aria-label={mark === "tools" ? "Uses tools" : mark === "vision" ? "Reads images" : "Searches the web"} className="size-3.5" />;
            })}
          </span>
        ),
      };
    }),
  ];
}
