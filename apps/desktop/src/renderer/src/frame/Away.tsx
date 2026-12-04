/**
 * Q1 (Ramin's policy item 26.6): the three lines when the person comes back to a session that moved while they were not
 * looking: what happened, what is left, what decision is needed. "Looking" is this session shown in a focused, visible
 * window; what was last seen is kept per session for as long as the window lives. "Got it" closes the card.
 */
import { CornerDownLeft, ChevronDown } from "lucide-react";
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
  const [activeSession, setActiveSession] = useState<string | undefined>(undefined);
  const lastSeq = timeline?.lastSeq ?? -1;
  useEffect(() => {
    if (!sessionId || !timeline) return;
    const showReturn = (): void => {
      if (!looking()) return;
      const was = seen.get(sessionId);
      if (was !== undefined && timeline.lastSeq > was) {
        const s = awaySummary(timeline, was);
        seen.set(sessionId, timeline.lastSeq);
        if (s) setSummary(s);
      }
    };
    const focus = (): void => { if (!document.hasFocus()) return; showReturn(); };
    const visibility = (): void => { if (document.visibilityState !== "visible") return; showReturn(); };
    const wasActive = activeSession === sessionId;
    if (!wasActive && looking()) showReturn();
    setActiveSession(sessionId);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      if (seen.get(sessionId) === undefined) seen.set(sessionId, timeline.lastSeq);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [sessionId, timeline, activeSession]);
  // Timeline updates while this session is already visible are not a return event.
  useEffect(() => {
    if (!sessionId || !timeline) return;
    if (looking() && activeSession === sessionId && summary === undefined) seen.set(sessionId, lastSeq);
  }, [sessionId, timeline, lastSeq, summary, activeSession]);
  return {
    summary,
    dismiss: () => {
      if (sessionId && timeline) seen.set(sessionId, timeline.lastSeq);
      setSummary(undefined);
    },
  };
}

export function AwayCard({ summary, onDismiss }: { summary: AwaySummary; onDismiss: () => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section aria-label="While you were away" data-testid="away-card" className={cx("rounded-xl border bg-card animate-pop-in motion-reduce:animate-none", summary.needed ? "border-info/40" : "")}>
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <CornerDownLeft aria-hidden className="size-4" />
        </span>
        <p className="min-w-0 flex-1 truncate text-[12.5px]" data-testid="away-happened">{summary.happened}</p>
        {summary.needed && <span className="shrink-0 text-[11px] font-medium text-info" data-testid="away-needed">Needs you</span>}
        <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} data-testid="away-expand"><ChevronDown aria-hidden className={cx("size-3.5 transition-transform motion-reduce:transition-none", expanded ? "rotate-180" : "")} />{expanded ? "Less" : "Details"}</Button>
        <Button size="sm" onClick={onDismiss} data-testid="away-dismiss">Got it</Button>
      </div>
      {expanded && <>
        <ul className="min-w-0 space-y-0.5 px-12 pb-2 text-[12.5px]">
          <li data-testid="away-left" className="text-muted-foreground">
            {summary.left}
          </li>
          <li data-testid="away-decision" className={summary.needed ? "font-medium text-info" : "text-muted-foreground"}>
            {summary.decision}
          </li>
        </ul>
      </>}
    </section>
  );
}
