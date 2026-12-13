/**
 * Q1 (Ramin's policy items 32.2, 32.3, 26.5): the question card and the assumption card on the timeline.
 *
 * The question card has the app's fixed shape: a title, then each question in one sentence with 2 to 4 options, each
 * with one line of what follows from it; the recommended option first, labelled, with its reason; always room for an
 * answer of the person's own; a status line (the work stopped for it, or how many other steps go on meanwhile); and
 * "Remember for this project". A card with one question answers with one click on an option. The card ends in its
 * button. Built from `ask.opened` and `ask.answered` only.
 *
 * The assumption card: "I assumed … because …" with "Change it". The work did not stop for it; a change reaches the
 * model at its next safe point and only what depended on it is redone.
 */
import { Check, Lightbulb, MessageCircleQuestion, Pencil } from "lucide-react";
import { useState } from "react";
import type { AskRow, AssumptionRow } from "../lib/timeline";
import { useLive } from "../live/store";
import { Badge, Button } from "../ui/controls";
import { useToast } from "../ui/dialog";
import { cx } from "../ui/presence";
import { DecisionStepper } from "./DecisionStepper";

/** The clock time a card goes on with its default, in the person's own clock (pure, for the tests). */
export function defaultLine(row: Pick<AskRow, "defaultAt" | "questions">): string | undefined {
  if (!row.defaultAt) return undefined;
  const t = new Date(row.defaultAt);
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  return `If nobody answers by ${hh}:${mm}, Cairn goes on with the recommended ${row.questions.length > 1 ? "answers" : "answer"}; you can still change it after.`;
}

/** The card's status line, in plain words. */
export function statusLine(row: Pick<AskRow, "going" | "others" | "answered" | "replacement">, stopped = false): string {
  if (row.answered?.by === "user") return row.answered.remember ? "You answered. Cairn remembers it for this project (Memory page)." : "You answered.";
  if (row.answered?.by === "default") return "Nobody answered in time, so the work went on with the recommended answer. It is marked on the proof card.";
  if (row.answered?.by === "cancelled") return "Closed with the task: it was not answered.";
  if (row.replacement) return "This task waits for a model. Other sessions can keep working.";
  if (row.going && stopped) return "The work has stopped: the steps that did not need this are done, and it waits for your answer.";
  return row.going ? `The work goes on meanwhile: ${row.others === 1 ? "1 other step" : `${row.others} other steps`} in progress, the ones that need this wait.` : "The work has stopped: it waits for your answer.";
}

type Pick1 = { option?: number; text: string; skipped?: boolean };

export function AskCard({ row, sessionId, stopped }: { row: AskRow; sessionId: string; stopped: boolean }) {
  const store = useLive();
  const toast = useToast();
  const [picks, setPicks] = useState<Record<string, Pick1>>({});
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const open = !row.answered;
  const single = row.questions.length === 1;
  const currentQuestion = row.questions[step];
  const currentPick = currentQuestion ? picks[currentQuestion.id] : undefined;
  const hasAnswer = (pick: Pick1 | undefined): boolean => !!pick && (pick.skipped === true || pick.option !== undefined || pick.text.trim() !== "");
  const ready = row.questions.every((q) => {
    const p = picks[q.id];
    return hasAnswer(p) && (!p?.skipped || (q.optional === true && !q.fixed && !row.replacement));
  });

  const send = async (given: Record<string, Pick1>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (row.workChoices) {
        const q = row.questions[0]!;
        const pick = given[q.id];
        const option = pick?.option;
        const selected = option === undefined ? undefined : row.workChoices[option];
        if (!selected) throw new Error("Choose one of the listed work items to continue.");
        const answers = row.questions.map((question) => ({ questionId: question.id, option: question.id === q.id ? option! : 0 }));
        await store.op({ op: "ask.answer", sessionId, askId: row.askId, answers, remember: false });
        await store.run({ action: "resume_work", sessionId, workId: selected.workId });
        return;
      }
      const answers = row.questions.map((q) => {
        const p = given[q.id] ?? { text: "" };
        if (p.skipped && q.optional && !q.fixed && !row.replacement) return { questionId: q.id, skipped: true };
        return { questionId: q.id, ...(p.text.trim() ? { text: p.text.trim() } : p.option !== undefined ? { option: p.option } : {}) };
      });
      await store.op({ op: "ask.answer", sessionId, askId: row.askId, answers, remember });
      // If the work ended while a card that had gone on remained open, keep the saved answer and continue the task.
      // A still-open turn needs the answer action; an ended turn already has the ask.answered event in its history.
      if (!store.isRunning(sessionId)) {
        const timeline = store.timelines.get(sessionId);
        if (timeline?.openTurn) {
          const text = row.questions.map((q) => {
            const p = given[q.id]!;
            return p.skipped ? "Skipped" : p.text.trim() || q.options[p.option ?? 0]!.label;
          });
          await store.run({ action: "answer", sessionId, text: text.join("\n") });
        } else {
          await store.run({ action: "continue", sessionId });
        }
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      if (store.timelines.get(sessionId)?.rows.some((item) => item.kind === "ask" && item.askId === row.askId && item.answered)) {
        toast(message, { tone: "danger" });
      } else {
        setError(message);
      }
      setBusy(false);
    }
  };

  const choose = (qid: string, option: number) => {
    const next = { ...picks, [qid]: { option, text: "" } };
    setPicks(next);
    // Item 26.5: one click answers a card with one question.
    if (single) void send(next);
  };
  const skipCurrent = () => {
    const q = currentQuestion;
    if (!q?.optional || q.fixed || row.replacement) return;
    const next: Record<string, Pick1> = { ...picks, [q.id]: { text: "", skipped: true } };
    setPicks(next);
    if (step < row.questions.length - 1) setStep((n) => n + 1);
    else if (row.questions.every((item) => item.id === q.id || hasAnswer(next[item.id]) && (!next[item.id]?.skipped || item.optional === true && !item.fixed))) void send(next);
  };

  return (
    <section
      aria-label={`Question: ${row.title}`}
      data-testid="ask-card"
      data-state={row.answered?.by ?? (row.going && !stopped ? "open-going" : "open-stopped")}
      className={cx("rounded-xl border bg-card shadow-xs animate-pop-in motion-reduce:animate-none", open && (!row.going || stopped) ? "border-info/40" : "")}
    >
      <header className="flex items-start gap-2 px-3 pt-2.5 pb-1.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info">
          <MessageCircleQuestion aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="pt-0.5 text-[13.5px] font-medium" dir="auto">
            {row.title}
          </p>
          {open && !row.replacement && row.questions.length > 1 && <p aria-live="polite" className="mt-0.5 text-[11px] text-muted-foreground" data-testid="ask-progress">Question {step + 1} of {row.questions.length}</p>}
          <p className={cx("mt-0.5 text-[12.5px]", open && (!row.going || stopped) ? "text-info" : "text-muted-foreground")} data-testid="ask-status">
            {statusLine(row, stopped)}
          </p>
          {open && defaultLine(row) && (
            <p className="mt-0.5 text-[12px] text-muted-foreground" data-testid="ask-default">
              {defaultLine(row)}
            </p>
          )}
        </div>
      </header>
      <ol className={cx("flex flex-col gap-2 px-3 pb-2", open ? "max-h-[min(26vh,13rem)] overflow-y-auto overscroll-contain" : "")}>
        {(open && !row.replacement ? row.questions.slice(step, step + 1).map((q) => [q, step] as const) : row.questions.map((q, qi) => [q, qi] as const)).map(([q, qi]) => {
          const answer = row.answered?.answers.find((a) => a.questionId === q.id);
          const pick = picks[q.id];
          return (
            <li key={q.id} data-testid="ask-question" className="min-w-0">
              {!open && answer?.skipped ? <p className="text-[13px] text-muted-foreground" data-testid="ask-skipped">Skipped</p> : <p className="text-[13px]" dir="auto">
                {!single && <span className="mr-1 text-muted-foreground tabular-nums">{qi + 1}.</span>}
                {q.text}
              </p>}
              {(!answer?.skipped) && <div className="mt-1.5 flex flex-col gap-1" role="radiogroup" aria-label={q.text}>
                {q.options.map((o, oi) => {
                  const chosen = answer ? answer.option === oi || (answer.option === undefined && answer.text === o.label) : pick?.option === oi;
                  return (
                    <button
                      key={o.label}
                      type="button"
                      role="radio"
                      aria-checked={chosen}
                      disabled={!open || busy}
                      data-testid="ask-option"
                      data-recommended={oi === 0 ? "yes" : "no"}
                      onClick={() => choose(q.id, oi)}
                      onKeyDown={(event) => {
                        const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1
                          : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
                        if (!step) return;
                        event.preventDefault();
                        const next = (oi + step + q.options.length) % q.options.length;
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
                        if (!single) choose(q.id, next);
                      }}
                      className={cx(
                        "flex min-h-10 w-full min-w-0 items-start gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors disabled:cursor-default",
                        chosen ? "border-primary/60 bg-primary/5" : "border-border",
                        open && !busy ? "hover:bg-accent" : "",
                        !open && !chosen ? "opacity-60" : "",
                      )}
                    >
                      <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", chosen ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background")}>
                        {chosen && <Check aria-hidden className="size-3" strokeWidth={3} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium" dir="auto">
                          {o.label}
                          {oi === 0 && <Badge tone="info">Recommended</Badge>}
                        </span>
                        <span className="block text-[12px] text-muted-foreground" dir="auto">
                          {o.consequence}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>}
              <p className="mt-1 text-[12px] text-muted-foreground" dir="auto" data-testid="ask-reason">
                Recommended because {q.reason.replace(/^[A-Z]/, (c) => c.toLowerCase()).replace(/\.?$/, ".")}
              </p>
              {q.fixed && <p className="mt-0.5 text-[12px] text-warning">{q.fixed.replace(/^Never assumed or answered by a default: /, "Always asked, never assumed: ")}</p>}
              {open ? (
                <>
                  <label className="visually-hidden" htmlFor={`ask-${row.askId}-${q.id}`}>
                    Your own answer
                  </label>
                  <input
                    id={`ask-${row.askId}-${q.id}`}
                    data-testid="ask-own"
                    value={pick?.text ?? ""}
                    dir="auto"
                    disabled={busy}
                    onChange={(e) => setPicks({ ...picks, [q.id]: { text: e.target.value } })}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229 || !ready || busy) return;
                      event.preventDefault();
                      void send(picks);
                    }}
                    placeholder="Or write your own answer"
                    className="mt-1.5 h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15 focus-visible:outline-none"
                  />
                </>
              ) : (
                answer &&
                answer.option === undefined &&
                !q.options.some((o) => o.label === answer.text) && (
                  <p className="mt-1 text-[12.5px] text-muted-foreground" data-testid="ask-own-answer">
                    {row.answered?.by === "default" ? "Went on with: " : "You answered: "}
                    <span className="text-foreground" dir="auto">
                      {answer.text}
                    </span>
                  </p>
                )
              )}
            </li>
          );
        })}
      </ol>
      {error && <p className="px-3.5 py-1 text-xs text-danger break-words" role="alert">{error}</p>}
      {open && (
        <footer className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2">
          {!row.replacement && <button
            type="button"
            role="checkbox"
            aria-checked={remember}
            data-testid="ask-remember"
            onClick={() => setRemember((r) => !r)}
            className="flex min-h-8 items-center gap-2 rounded-lg px-1 text-[12.5px] transition-colors hover:bg-accent"
          >
            <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border transition-colors", remember ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background")}>
              {remember && <Check aria-hidden className="size-3" strokeWidth={3} />}
            </span>
            Remember for this project
          </button>}
          {row.questions.length > 1 && !row.replacement ? <DecisionStepper current={step} total={row.questions.length} canGoBack={step > 0} canAdvance={hasAnswer(currentPick)} canSkip={!!currentQuestion?.optional && !currentQuestion.fixed} busy={busy} submitLabel="Send answers" onBack={() => setStep((n) => Math.max(0, n - 1))} onNext={() => setStep((n) => Math.min(row.questions.length - 1, n + 1))} onSkip={skipCurrent} onSubmit={() => { if (ready) void send(picks); }} /> : <Button size="sm" variant="primary" disabled={!ready || busy} onClick={() => void send(picks)} data-testid="ask-send">{single ? "Send answer" : "Send answers"}</Button>}
        </footer>
      )}
    </section>
  );
}

export function AssumptionCard({ row, sessionId, live }: { row: AssumptionRow; sessionId: string; live: boolean }) {
  const store = useLive();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [own, setOwn] = useState("");
  const now = row.changedTo ?? row.assumed;
  const change = async (to: string) => {
    if (busy || !to.trim() || to.trim() === now) return;
    setBusy(true);
    try {
      await store.op({ op: "assumption.change", sessionId, assumptionId: row.assumptionId, to: to.trim() });
      setEditing(false);
      setOwn("");
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Assumption" data-testid="assumption-card" data-changed={row.changedTo ? "yes" : "no"} className="rounded-xl border bg-card shadow-xs">
      <header className="flex items-start gap-2.5 px-3.5 py-3">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Lightbulb aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="pt-0.5 text-[13px]" dir="auto">
            {row.changedTo ? (
              <>
                You changed it: <span className="font-medium">{row.changedTo}</span>
                <span className="text-muted-foreground"> (the model had assumed {row.assumed})</span>
              </>
            ) : (
              <>
                I assumed <span className="font-medium">{row.assumed}</span> because {row.reason.replace(/^[A-Z]/, (c) => c.toLowerCase()).replace(/\.?$/, ".")}
              </>
            )}
          </p>
          <p className="mt-0.5 text-[12px] text-muted-foreground" dir="auto">
            For “{row.question}”. The work did not stop for it; if you change it, only what depended on it is redone.
          </p>
        </div>
      </header>
      {editing && (
        <div className="flex flex-col gap-1 px-3.5 pb-2.5" role="radiogroup" aria-label="Change the assumption">
          {row.options
            .filter((o) => o !== now)
            .map((o) => (
              <button key={o} type="button" role="radio" aria-checked={false} disabled={busy} data-testid="assumption-option" onClick={() => void change(o)} className="flex min-h-9 items-center rounded-lg border px-2.5 text-left text-[13px] transition-colors hover:bg-accent" dir="auto">
                {o}
              </button>
            ))}
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void change(own);
            }}
          >
            <input value={own} dir="auto" onChange={(e) => setOwn(e.target.value)} placeholder="Or write what it should be" aria-label="What it should be" className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15 focus-visible:outline-none" />
            <Button size="sm" type="submit" disabled={busy || !own.trim()}>
              Use this
            </Button>
          </form>
        </div>
      )}
      {live && (
        <footer className="flex min-h-11 items-center justify-end gap-2 border-t px-3.5 py-2">
          {editing ? (
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Keep it
            </Button>
          ) : (
            <Button size="sm" onClick={() => setEditing(true)} data-testid="assumption-change">
              <Pencil aria-hidden className="size-3.5" />
              Change it
            </Button>
          )}
        </footer>
      )}
    </section>
  );
}
