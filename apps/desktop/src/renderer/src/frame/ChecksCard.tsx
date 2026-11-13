/**
 * Confirming a project's checks (brief §5.7, P8): Cairn shows what it found in the project's own scripts and config,
 * the person ticks what should run and confirms, once per environment. Until then nothing runs. Each tick is a themed
 * checkbox (role="checkbox"), never a native one; the card ends in its buttons.
 */
import { Check, ListChecks } from "lucide-react";
import { useEffect, useState } from "react";
import type { CheckKind } from "@cairn/protocol";
import { CHECK_NAMES } from "../lib/timeline";
import { useLive } from "../live/store";
import { Button } from "../ui/controls";
import { useToast } from "../ui/dialog";
import { cx } from "../ui/presence";

export function ChecksCard({ folder, className, force = false, onDone }: { folder: string; className?: string; force?: boolean; onDone?: () => void }) {
  const store = useLive();
  const toast = useToast();
  const checks = store.checks.get(folder);
  // Changing confirmed checks starts from what was confirmed.
  const [off, setOff] = useState<Set<CheckKind>>(() => {
    const c = store.checks.get(folder);
    return new Set(force && c?.confirmed ? c.detected.filter((d) => !c.confirmed!.some((x) => x.kind === d.kind)).map((d) => d.kind) : []);
  });
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    store.loadChecks(folder).catch(() => undefined);
  }, [folder, store]);
  if (!checks || (checks.confirmed !== null && !force) || later) return null;
  const found = checks.detected;
  const confirm = async () => {
    setBusy(true);
    try {
      await store.confirmChecks(folder, found.filter((c) => !off.has(c.kind)));
      onDone?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Checks for this project" data-testid="checks-card" className={cx("rounded-xl border bg-card p-3.5 shadow-xs animate-pop-in motion-reduce:animate-none", className)}>
      <div className="flex items-start gap-2.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info">
          <ListChecks aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium">{found.length > 0 ? "Confirm this project's checks" : "No checks found in this project"}</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            {found.length > 0
              ? "Found in the project's own scripts. Confirmed checks run after every change, failures go back to the model, and they decide when a task is done. You confirm this once for this folder."
              : `Cairn looked for test, type check, lint and build scripts (${checks.manager ?? "no package.json"}) and found none. Tasks here end without verification.`}
          </p>
        </div>
      </div>
      {found.length > 0 && (
        <ul className="mt-2.5 flex flex-col gap-0.5 pl-9">
          {found.map((c) => {
            const on = !off.has(c.kind);
            return (
              <li key={c.kind}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  data-testid={`check-option-${c.kind}`}
                  onClick={() =>
                    setOff((s) => {
                      const next = new Set(s);
                      if (next.has(c.kind)) next.delete(c.kind);
                      else next.add(c.kind);
                      return next;
                    })
                  }
                  className="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 text-left text-[12.5px] transition-colors hover:bg-accent"
                >
                  <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background")}>
                    {on && <Check aria-hidden className="size-3" strokeWidth={3} />}
                  </span>
                  <span className="w-20 shrink-0 font-medium">{CHECK_NAMES[c.kind]}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={c.command}>
                    {c.command}
                  </span>
                  <span className="hidden max-w-[13rem] shrink truncate text-[11.5px] text-muted-foreground md:inline" title={c.source}>
                    {c.source}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => (onDone ? onDone() : setLater(true))}>
          {force ? "Cancel" : "Not now"}
        </Button>
        <Button size="sm" variant="primary" onClick={() => void confirm()} disabled={busy} data-testid="checks-confirm">
          {found.length === 0 ? "Continue without checks" : off.size === found.length ? "Confirm: no checks" : "Confirm checks"}
        </Button>
      </div>
    </section>
  );
}
