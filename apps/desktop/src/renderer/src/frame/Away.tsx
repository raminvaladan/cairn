/**
 * Q1 (Ramin's policy item 26.6): the three lines when the person comes back to a session that moved while they were not
 * looking: what happened, what is left, what decision is needed. "Looking" is this session shown in a focused, visible
 * window; what was last seen is kept per session for as long as the window lives. "Got it" closes the card.
 */
import { CornerDownLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { awaySummary, type AwaySummary } from "../lib/away";
import type { Timeline } from "../lib/timeline";
import { Button } from "../ui/controls";
import { cx } from "../ui/presence";

/** The last row seq the person saw of each session (this window's life). */
const seen = new Map<string, number>();

const looking = (): boolean => document.visibilityState === "visible" && document.hasFocus();

/** The summary to show on coming back, or undefined. Marks the session seen while the person looks at it. */
export function useAway(sessionId: string | undefined, timeline: Timeline | undefined): { summary: AwaySummary | undefined; dismiss: () => void } {
  const [summary, setSummary] = useState<AwaySummary | undefined>(undefined);
  const lastSeq = timeline?.lastSeq ?? -1;
  useEffect(() => {
    if (!sessionId || !timeline) return;
    const check = (): void => {
      if (!looking()) return;
      const was = seen.get(sessionId);
      if (was !== undefined && timeline.lastSeq > was) {
        const s = awaySummary(timeline, was);
        if (s) setSummary(s);
      }
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      // Leaving this session (or the window going away): what is on screen now was seen.
      if (looking() || seen.get(sessionId) === undefined) seen.set(sessionId, timeline.lastSeq);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [sessionId, timeline]);
  // While the person looks, everything that arrives is seen.
  useEffect(() => {
    if (!sessionId || !timeline) return;
    const mark = (): void => {
      if (looking() && summary === undefined) seen.set(sessionId, timeline.lastSeq);
    };
    mark();
    const blur = (): void => {
      if (seen.get(sessionId) === undefined) seen.set(sessionId, timeline.lastSeq);
    };
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, [sessionId, timeline, lastSeq, summary]);
  return {
    summary,
    dismiss: () => {
      if (sessionId && timeline) seen.set(sessionId, timeline.lastSeq);
      setSummary(undefined);
    },
  };
}

export function AwayCard({ summary, onDismiss }: { summary: AwaySummary; onDismiss: () => void }) {
  return (
    <section aria-label="While you were away" data-testid="away-card" className={cx("rounded-xl border bg-card shadow-xs animate-pop-in motion-reduce:animate-none", summary.needed ? "border-info/40" : "")}>
      <div className="flex items-start gap-2.5 px-3.5 pt-3 pb-2.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <CornerDownLeft aria-hidden className="size-4" />
        </span>
        <ul className="min-w-0 flex-1 space-y-0.5 pt-0.5 text-[13px]">
          <li data-testid="away-happened">{summary.happened}</li>
          <li data-testid="away-left" className="text-muted-foreground">
            {summary.left}
          </li>
          <li data-testid="away-decision" className={summary.needed ? "font-medium text-info" : "text-muted-foreground"}>
            {summary.decision}
          </li>
        </ul>
      </div>
      <footer className="flex min-h-11 items-center justify-end border-t px-3.5 py-2">
        <Button size="sm" onClick={onDismiss} data-testid="away-dismiss">
          Got it
        </Button>
      </footer>
    </section>
  );
}
