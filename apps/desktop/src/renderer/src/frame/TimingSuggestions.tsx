import { Gauge } from "lucide-react";
import { useState } from "react";
import type { TimingSuggestion } from "@cairn/protocol";
import { CHECK_NAMES } from "../lib/timeline";
import { useLive } from "../live/store";
import { Button } from "../ui/controls";
import { useToast } from "../ui/dialog";

export function TimingSuggestionCards({ folder, suggestions }: { folder: string; suggestions: readonly TimingSuggestion[] }) {
  return <div className="flex flex-col gap-2">{suggestions.map((suggestion) => <SuggestionCard key={`${folder}:${suggestion.kind}:${suggestion.command}`} folder={folder} suggestion={suggestion} />)}</div>;
}

function SuggestionCard({ folder, suggestion }: { folder: string; suggestion: TimingSuggestion }) {
  const store = useLive();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const answer = async (accept: boolean) => {
    setBusy(true);
    try {
      await store.answerTiming(folder, suggestion.kind, suggestion.command, accept);
      if (accept) toast(`${CHECK_NAMES[suggestion.kind]} marked timing-sensitive.`);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Timing-sensitive check suggestion" data-testid={`timing-suggestion-${suggestion.kind}`} className="flex min-w-0 items-start gap-2.5 rounded-xl border bg-card p-3 shadow-xs">
      <Gauge aria-hidden className="mt-0.5 size-4 shrink-0 text-info" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">Mark {CHECK_NAMES[suggestion.kind]} as timing-sensitive?</p>
        <p dir="auto" className="mt-1 text-[12.5px] text-muted-foreground break-words">{suggestion.reason}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer(true)}>Mark timing-sensitive</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(false)}>No, don’t ask again</Button>
        </div>
      </div>
    </section>
  );
}
