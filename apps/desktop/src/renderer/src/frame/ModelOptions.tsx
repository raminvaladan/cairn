import { Bot, Eye, Globe, Wrench } from "lucide-react";
import { AUTO, ROUTED_FREE_NOTE, TIER_NAMES, contextWords, isRoutedFree, priceWords, type PickModel } from "../lib/models";
import type { PickerOption } from "../ui/menu";

const MARK_ICON = { tools: Wrench, vision: Eye, search: Globe } as const;

export function modelOptions(models: readonly PickModel[]): PickerOption[] {
  return [
    { id: AUTO, label: "Auto", icon: <Bot aria-hidden className="size-4" />, hint: "Picks among your models by a stated rule", favourable: false, testId: "model-option-auto" },
    ...models.map((m) => {
      const marks = (["tools", "vision", "search"] as const).filter((k) => m[k]);
      return {
        id: m.ref,
        label: m.displayName,
        group: "Mine",
        testId: `model-option-${m.modelKey}`,
        hint: [m.slow ? `${TIER_NAMES[m.tier]} · Slow` : TIER_NAMES[m.tier], `${contextWords(m.contextWindow)} context${m.contextWindowSource === "default" ? " (estimated)" : ""}`, priceWords(m), m.accountLabel].join(" · "),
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
