/**
 * SP2 (Ramin's policy items 15, 22.1): the task's contract on the timeline, "This task is done when…", in plain words,
 * each criterion with how it is proved (a named test the model wrote first, one of the project's checks, or nothing yet:
 * yellow). The person adds, removes and edits criteria here: before work starts when Cairn waits for them (the reason is
 * on the card, and "Start work" confirms), or while the work goes on (the model is told). The words a person writes
 * are theirs: the model may later add a test to them, never change them. Built from `criteria.defined` events only.
 */
import { FlaskConical, ListChecks, Plus, Target, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Criterion } from "@cairn/protocol";
import { CHECK_NAMES, type ContractRow } from "../lib/timeline";
import { useLive } from "../live/store";
import { Badge, Button, IconButton } from "../ui/controls";
import { cx } from "../ui/presence";
import { useToast } from "../ui/dialog";

/** How a criterion is proved, in plain words. */
export function proofWords(c: Pick<Criterion, "proof">): string {
  if (!c.proof) return "No check yet";
  if ("check" in c.proof) return `Proved by the ${CHECK_NAMES[c.proof.check].toLowerCase()} check`;
  return `Proved by the test "${c.proof.test.name}"`;
}

type Draft = { key: string; id?: string | undefined; text: string };

export function ContractCard({ row, sessionId, waiting }: { row: ContractRow; sessionId: string; waiting: boolean }) {
  const store = useLive();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>(() => row.criteria.map((c) => ({ key: c.id, id: c.id, text: c.text })));
  const next = useRef(0);
  const editable = !row.closed;
  const open = editable && (editing || waiting);
  // A new list from the core (the model's call, an edit) replaces the drafts unless the person is in the middle of one.
  useEffect(() => {
    if (!editing) setDrafts(row.criteria.map((c) => ({ key: c.id, id: c.id, text: c.text })));
  }, [row.criteria, editing]);

  const send = async (confirm: boolean) => {
    setBusy(true);
    try {
      await store.op({ op: "criteria", sessionId, criteria: drafts.filter((d) => d.text.trim() !== "").map((d) => ({ ...(d.id ? { id: d.id } : {}), text: d.text.trim() })), confirm });
      setEditing(false);
      if (!confirm) toast("Criteria saved. The model reads them in its next request.");
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const unproved = row.criteria.filter((c) => !c.proof).length;
  const empty = drafts.every((d) => d.text.trim() === "");

  return (
    <section aria-label="This task is done when" data-testid="contract" data-waiting={String(waiting)} data-closed={String(row.closed)} className={cx("my-1.5 rounded-xl border bg-card shadow-xs", waiting ? "border-info/35" : "")}>
      <header className="flex items-start gap-2.5 px-3.5 pt-3 pb-2">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info">
          <Target aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="pt-0.5 text-[14px] font-semibold tracking-[-0.01em]">This task is done when…</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground" data-testid="contract-why">
            {waiting && row.wait
              ? row.wait
              : row.closed
                ? "The contract this task was judged by. The proof card below ticks each one."
                : row.confirmed
                  ? "Confirmed. The work runs until exactly these are green."
                  : "Set before the first change. The work goes on; you can change these at any time."}
          </p>
        </div>
        {unproved > 0 && <Badge tone="warning">{unproved === 1 ? "1 without a check" : `${unproved} without a check`}</Badge>}
      </header>
      {row.estimate && <p className="px-3.5 pb-2 text-[12.5px] text-muted-foreground break-words" data-testid="contract-estimate" dir="auto">Model estimate · {row.estimate.size === "large" ? "Large" : "Small"}. {row.estimate.reason}</p>}
      {!open ? (
        <ol className="flex flex-col border-t px-3.5 py-1.5">
          {row.criteria.map((c, i) => (
            <li key={c.id} className="flex min-w-0 items-start gap-2.5 py-1.5 text-[13px]" data-testid="contract-criterion" data-id={c.id} data-by={c.by} data-proof={c.proof ? ("test" in c.proof ? "test" : "check") : "none"}>
              <span className="mt-px w-4 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <p className="break-words" dir="auto">
                  {c.text}
                </p>
                <p className={cx("mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px]", c.proof ? "text-muted-foreground" : "text-warning")}>
                  {c.proof && "test" in c.proof ? <FlaskConical aria-hidden className="size-3 shrink-0" /> : <ListChecks aria-hidden className="size-3 shrink-0" />}
                  <span className="min-w-0 truncate" title={c.proof && "test" in c.proof ? `${c.proof.test.file}: ${c.proof.test.name}` : undefined}>
                    {proofWords(c)}
                    {c.proof && "test" in c.proof ? ` in ${c.proof.test.file}` : ""}
                  </span>
                  {c.by === "user" && <span className="shrink-0 text-muted-foreground">· your words</span>}
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <div className="border-t px-3.5 py-2">
          <ol className="flex flex-col gap-1.5">
            {drafts.map((d, i) => {
              const was = d.id ? row.criteria.find((c) => c.id === d.id) : undefined;
              // A reworded criterion loses its proof (D-SP2-08): what it will have is said under it.
              const proof = was && was.text === d.text.trim() ? was : undefined;
              return (
                <li key={d.key} className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-4 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums">{i + 1}.</span>
                    <label className="visually-hidden" htmlFor={`criterion-${d.key}`}>
                      Criterion {i + 1}
                    </label>
                    <input
                      id={`criterion-${d.key}`}
                      value={d.text}
                      dir="auto"
                      maxLength={300}
                      data-testid="contract-input"
                      onChange={(e) => {
                        setEditing(true);
                        setDrafts((list) => list.map((x) => (x.key === d.key ? { ...x, text: e.target.value } : x)));
                      }}
                      placeholder="What you will see or be able to do"
                      className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15 focus-visible:outline-none"
                    />
                    <IconButton
                      size="sm"
                      label={`Remove criterion ${i + 1}`}
                      disabled={drafts.length <= 1}
                      onClick={() => {
                        setEditing(true);
                        setDrafts((list) => list.filter((x) => x.key !== d.key));
                      }}
                    >
                      <X aria-hidden className="size-3.5" />
                    </IconButton>
                  </div>
                  <p className={cx("pl-6 text-[12px]", proof?.proof ? "text-muted-foreground" : "text-warning")} data-testid="contract-input-proof">
                    {proof ? `${proofWords(proof)}${proof.proof && "test" in proof.proof ? ` in ${proof.proof.test.file}` : ""}` : "No check yet: the model is told and may name the test that proves it."}
                  </p>
                </li>
              );
            })}
          </ol>
          {drafts.length < 12 && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1.5 ml-4"
              data-testid="contract-add"
              onClick={() => {
                setEditing(true);
                setDrafts((list) => [...list, { key: `new-${next.current++}`, text: "" }]);
              }}
            >
              <Plus aria-hidden className="size-3.5" />
              Add a criterion
            </Button>
          )}
        </div>
      )}
      {editable && (
        <footer className="flex min-h-11 items-center gap-2 border-t px-3.5 py-2">
          <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
            {waiting ? "Nothing changes in the project until you start the work." : open ? "Words you write are yours: the model may add a test to them, never change them." : "Each criterion is ticked on the proof card with the check that proves it."}
          </p>
          {waiting ? (
            <Button size="sm" variant="primary" disabled={busy || empty} onClick={() => void send(true)} data-testid="contract-start">
              Start work
            </Button>
          ) : open ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setDrafts(row.criteria.map((c) => ({ key: c.id, id: c.id, text: c.text })));
                }}
              >
                Cancel
              </Button>
              <Button size="sm" variant="primary" disabled={busy || empty} onClick={() => void send(false)} data-testid="contract-save">
                Save criteria
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => setEditing(true)} data-testid="contract-edit">
              Change criteria
            </Button>
          )}
        </footer>
      )}
    </section>
  );
}
