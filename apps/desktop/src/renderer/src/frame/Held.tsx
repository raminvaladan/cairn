/**
 * SP2 (Ramin's answer to SP1's question 3): a check the person marked timing-sensitive, held because the machine guard
 * warned. Cairn asks once per task: wait until the machine is on mains and quiet, or run it now anyway. Nothing is
 * skipped: the card says what happened next (released by the person, or by the machine). Built from `check.held`,
 * `check.hold.answered` and `check.released` only.
 */
import { Gauge } from "lucide-react";
import { useState } from "react";
import { CHECK_NAMES, formatDuration, type HeldRow } from "../lib/timeline";
import { useLive } from "../live/store";
import { Button } from "../ui/controls";
import { useToast } from "../ui/dialog";
import { cx } from "../ui/presence";

export function HeldCard({ row, sessionId, waiting }: { row: HeldRow; sessionId: string; waiting: boolean }) {
  const store = useLive();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const name = CHECK_NAMES[row.check];
  // The question is open while the check is held, the person has not answered, and the session still works.
  const open = !row.released && row.choice === undefined && row.asked && waiting;
  const answer = async (choice: "wait" | "now") => {
    setBusy(true);
    try {
      const r = await store.op({ op: "checks.hold", sessionId, choice });
      if (!r.answered) toast("The check is no longer held: nothing to answer.");
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const status = row.released
    ? row.released.by === "person"
      ? `Ran at your word, after ${formatDuration(row.released.waitedMs)}. Its row and the card say why its time cannot be trusted.`
      : `Ran once the machine was on mains and quiet again, after ${formatDuration(row.released.waitedMs)}.`
    : row.choice === "wait" || !row.asked
      ? "Waiting for mains power and a quiet machine. Cairn looks again every 30 seconds; Stop ends the wait."
      : row.choice === "now"
        ? "Starting now."
        : "Held until you choose. It is not skipped.";
  return (
    <section aria-label={`${name} held`} data-testid="held-check" data-released={row.released?.by ?? "no"} data-choice={row.choice ?? "none"} className={cx("rounded-xl border bg-card shadow-xs", open ? "border-warning/40" : "")}>
      <header className="flex items-start gap-2.5 px-3.5 pt-3 pb-2.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-warning-soft text-warning">
          <Gauge aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="pt-0.5 text-[13.5px] font-medium">
            {name} is marked timing-sensitive, and the machine is not ready for it
          </p>
          <p className="mt-0.5 text-[12.5px] text-warning" data-testid="held-warning">
            {row.warning}
          </p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground" data-testid="held-status">
            {status}
          </p>
        </div>
      </header>
      {open && (
        <footer className="flex min-h-11 flex-wrap items-center justify-end gap-2 border-t px-3.5 py-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer("now")} data-testid="held-now">
            Run it now anyway
          </Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer("wait")} data-testid="held-wait">
            Wait for mains and a quiet machine
          </Button>
        </footer>
      )}
    </section>
  );
}
