import { Bot, Cpu, Eye, Globe, Wrench } from "lucide-react";
import type { HostedCatalogView, HostedModel } from "@cairn/protocol";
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
      return "UpFork models are available to preview. Choose an API key to start a session.";
  }
}

const providerHosts = new Map([
  ["openai", "api.openai.com"], ["anthropic", "api.anthropic.com"], ["google", "generativelanguage.googleapis.com"],
  ["deepseek", "api.deepseek.com"], ["mistral", "api.mistral.ai"], ["mistral ai", "api.mistral.ai"],
]);

function hostedIcon(model: HostedModel) {
  const host = providerHosts.get(model.provider.toLowerCase());
  if (host) return <ProviderMark baseUrl={`https://${host}`} />;
  return model.icon ? <UpForkMark className="size-5" /> : <Cpu aria-hidden className="size-5" />;
}

function resetTime(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AccountSummary({ view }: { view: HostedCatalogView | undefined }) {
  const account = view?.catalog?.account;
  if (!account) return view?.catalog ? <p>Plan · {view.catalog.plan}</p> : null;
  return <div className="max-h-32 space-y-2 overflow-auto text-xs" data-testid="account-usage">
    {(["cairn", "studio"] as const).map(key => {
      const plan = account[key];
      if (!plan) return null;
      return <section key={key} className="space-y-1">
        <p className="font-medium text-foreground">{key === "cairn" ? "Cairn" : "Studio"} · {plan.name} · {plan.kind}
          {plan.endsAt && ` · Ends ${resetTime(plan.endsAt)}`}</p>
        {plan.usage.length === 0 && <p>Usage unavailable</p>}
        {plan.usage.map(item => <div key={item.window} className="flex flex-wrap justify-between gap-x-3 tabular-nums">
          <span>{item.window} · {item.usedUnits ?? "—"} / {item.limitUnits} units used</span>
          <span>{item.resetAt ? `Resets ${resetTime(item.resetAt)}` : "Starts on first use"}</span>
        </div>)}
      </section>;
    })}
  </div>;
}

export function modelOptions(models: readonly PickModel[], hosted?: HostedCatalogView): PickerOption[] {
  const plan = hosted?.catalog?.account?.cairn;
  const free = plan?.kind === "free";
  return [
    { id: AUTO, label: "Auto", icon: <Bot aria-hidden className="size-4" />, hint: "Picks among your models by a stated rule", favourable: false, testId: "model-option-auto" },
    ...(hosted?.catalog?.models ?? []).map((m): PickerOption => ({
      id: `upfork/${m.id}`, label: m.label, group: free ? "UpFork free pool" : "UpFork subscription", disabled: true, filterIds: free ? ["free"] : ["subscription"],
      icon: hostedIcon(m),
      testId: `hosted-model-${m.id}`,
      hint: `${m.provider} · ${m.tier[0]!.toUpperCase()}${m.tier.slice(1)} · ${contextWords(m.contextWindow)} context · ${contextWords(m.maxOutput)} output`,
      keywords: `${m.id} ${m.capabilities.join(" ")} ${m.tags.join(" ")} ${m.description}`,
      below: <div className="mt-2 space-y-1.5 pl-12 text-xs text-muted-foreground">
        {m.rate && <div className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
          {m.rate.components.map(c => <span key={c.kind}>{c.kind} · {m.rate?.currency} {c.amount} / {c.unit}</span>)}
        </div>}
        {m.allowance && <p>{m.allowance.remaining} / {m.allowance.limit} units left · Resets {resetTime(m.allowance.resetAt)}</p>}
        {plan?.caps.filter(c => c.modelId === m.id).map(c => <p key={c.window}>{c.window} limit · {c.units} units</p>)}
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
        below: <div className="mt-1 pl-12 text-xs text-muted-foreground">
          <p>{contextWords(m.maxOutputTokens)} output{m.thinking && m.thinking !== "none" ? ` · Reasoning ${m.reasoningChoice ?? "default"}` : ""}
            {m.prices && ` · Cache read $${m.prices.cachedInputPerMTok}${m.prices.cacheWritePerMTok !== undefined ? ` · Write $${m.prices.cacheWritePerMTok}` : ""}`}</p>
          {m.provisionedAccess && <p className="leading-snug">
            Provisioned Throughput · {m.provisionedAccess === "confirmed" ? "Access confirmed" :
              m.provisionedAccess === "denied" ? "Access denied. Ask your organisation to enable this model." :
                "Access unverified. Select explicitly to check."}
          </p>}
          {isRoutedFree(m) && <p className="leading-snug" data-testid={`model-note-${m.modelKey}`}>{ROUTED_FREE_NOTE}</p>}
        </div>,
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
