/**
 * The architecture gate in the window (P13, D-P13-02): "decide the architecture before the first line of code".
 *
 * - `ArchitectureCard`: in a session whose write was turned away in a new, empty project, a card above the composer
 *   with the two ways on: decide it, or "Skip: I will decide the stack myself" (one click, recorded).
 * - `ArchitectureDialog`: the steps, each done by the core and written to the log: the questionnaire (a form, from a
 *   data file), the model's comparison of at least three stacks with its assumptions, the challenge pass that attacks
 *   the preferred one, and the person's choice, written to the project's docs/DECISIONS.md.
 * - `HomeArchitecture`: the decision on the project's home page.
 */
import { Check, Compass, FileText, ShieldQuestion } from "lucide-react";
import { useEffect, useState } from "react";
import type { ArchitectureQuestion, ArchitectureRecord, ArchitectureState, EventPayload } from "@cairn/protocol";
import { CairnMark } from "../brand/CairnMark";
import { useLive } from "../live/store";
import { Badge, Button } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { cx } from "../ui/presence";
import { when } from "./Sidebar";

type Proposal = EventPayload<"architecture.proposed">;
type Challenge = EventPayload<"architecture.challenged">;

const FIELDS: { key: keyof Proposal["options"][number]; label: string }[] = [
  { key: "load", label: "Under heavy load" },
  { key: "cost", label: "Hosting cost" },
  { key: "maintenance", label: "Maintenance and developers" },
  { key: "aiFluency", label: "How well AI models write it" },
  { key: "breaks", label: "Where it breaks" },
  { key: "changeCost", label: "Cost of changing it later" },
];

export function ArchitectureCard({ sessionId, running }: { sessionId: string; running: boolean }) {
  const store = useLive();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const skip = async () => {
    setBusy(true);
    try {
      await store.op({ op: "architecture.skip", sessionId });
      toast("Skipped: writing is open. Continue the session when you are ready.", { tone: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Architecture first" data-testid="architecture-card" className="rounded-xl border bg-card p-3.5 shadow-xs animate-pop-in motion-reduce:animate-none">
      <div className="flex items-start gap-2.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info">
          <Compass aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium">Decide the architecture before the first line of code</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            This project is new and empty, so Cairn Code keeps writing closed until its stack is chosen. A few short questions, then the model compares at least three options and attacks its own choice. You confirm, and the decision is written to docs/DECISIONS.md.
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => void skip()} disabled={busy || running} data-testid="architecture-skip">
          Skip: I will decide the stack myself
        </Button>
        <Button size="sm" variant="primary" onClick={() => setOpen(true)} disabled={running} data-testid="architecture-start">
          Decide the architecture
        </Button>
      </div>
      <ArchitectureDialog sessionId={sessionId} open={open} onClose={() => setOpen(false)} />
    </section>
  );
}

type Step = "questions" | "comparing" | "options" | "challenging" | "challenge" | "writing";

export function ArchitectureDialog({ sessionId, open, onClose }: { sessionId: string; open: boolean; onClose: () => void }) {
  const store = useLive();
  const toast = useToast();
  const [questions, setQuestions] = useState<ArchitectureQuestion[] | undefined>(undefined);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [other, setOther] = useState<Record<string, boolean>>({});
  const [step, setStep] = useState<Step>("questions");
  const [proposal, setProposal] = useState<Proposal | undefined>(undefined);
  const [rejected, setRejected] = useState<string | undefined>(undefined);
  const [challenge, setChallenge] = useState<Challenge | undefined>(undefined);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open || questions) return;
    store.op({ op: "architecture.questions" }).then(
      (r) => setQuestions(r.questions),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [open, questions, store]);

  const answered = questions?.every((q) => (answers[q.id] ?? "").trim() !== "") ?? false;
  const compare = async () => {
    if (!questions) return;
    setError(undefined);
    setRejected(undefined);
    setStep("comparing");
    try {
      await store.op({ op: "architecture.answer", sessionId, answers: questions.map((q) => ({ id: q.id, answer: (answers[q.id] ?? "").trim() })) });
      const r = await store.op({ op: "architecture.propose", sessionId });
      const last = r.events.map((e) => e as { type: string; payload: unknown }).filter((e) => e.type === "architecture.proposed").at(-1);
      if (r.accepted && last) {
        const p = last.payload as Proposal;
        setProposal(p);
        setChosen(p.preferred);
        setStep("options");
      } else {
        setRejected(r.reason ?? "The comparison was not accepted.");
        setStep("questions");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep("questions");
    }
  };
  const attack = async () => {
    setError(undefined);
    setStep("challenging");
    try {
      const r = await store.op({ op: "architecture.challenge", sessionId });
      const last = r.events.map((e) => e as { type: string; payload: unknown }).find((e) => e.type === "architecture.challenged");
      if (last) setChallenge(last.payload as Challenge);
      setStep("challenge");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep("options");
    }
  };
  const confirm = async () => {
    if (!chosen) return;
    setError(undefined);
    setStep("writing");
    try {
      await store.op({ op: "architecture.confirm", sessionId, chosen });
      toast(`Architecture decided: ${chosen}. Written to docs/DECISIONS.md, and writing is open.`, { tone: "success" });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep("challenge");
    }
  };

  const waiting = step === "comparing" || step === "challenging" || step === "writing";
  const actions =
    step === "questions" || step === "comparing" ? (
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={() => void compare()} disabled={!answered || waiting} data-testid="architecture-compare">
          {rejected ? "Ask again" : "Compare options"}
        </Button>
      </>
    ) : step === "options" || step === "challenging" ? (
      <>
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" onClick={() => void attack()} disabled={waiting} data-testid="architecture-challenge">
          Challenge the preferred option
        </Button>
      </>
    ) : (
      <>
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" onClick={() => void confirm()} disabled={!chosen || waiting} data-testid="architecture-confirm">
          Confirm and write docs/DECISIONS.md
        </Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={step === "questions" || step === "comparing" ? "A few questions before any code" : step === "options" || step === "challenging" ? "The options compared" : "Choose, and confirm"}
      description={
        step === "questions" || step === "comparing"
          ? "Your answers decide the stack, not what is popular. Cairn Code asks the model for at least three options."
          : step === "options" || step === "challenging"
            ? `Written by ${proposal?.modelId ?? "the model"}. Next, a separate pass attacks the preferred option.`
            : "The challenge is below. Pick the option to build on; it is written to the project's docs/DECISIONS.md."
      }
      width="lg"
      testId="architecture-dialog"
      actions={actions}
    >
      {error && <p className="mb-3 rounded-lg border border-danger/35 bg-danger-soft px-3 py-2 text-[12.5px] text-danger">{error}</p>}
      {rejected && (step === "questions" || step === "comparing") && (
        <p className="mb-3 rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-[12.5px]" data-testid="architecture-rejected">
          <span className="font-medium text-warning">Not accepted. </span>
          {rejected}
        </p>
      )}
      {waiting && (
        <p className="mb-3 flex items-center gap-2 text-[12.5px] text-muted-foreground" role="status" data-testid="architecture-waiting">
          <CairnMark size={14} state="thinking" priority={0} />
          {step === "comparing" ? "The model is comparing at least three candidate stacks…" : step === "challenging" ? "A separate pass is attacking the preferred option…" : "Writing docs/DECISIONS.md…"}
        </p>
      )}
      {(step === "questions" || step === "comparing") && (
        <ol className="flex flex-col gap-4" data-testid="architecture-questions">
          {!questions && !error && <li className="text-[12.5px] text-muted-foreground">Reading the questions…</li>}
          {questions?.map((q, i) => (
            <li key={q.id} data-testid="architecture-question" data-question={q.id}>
              <p className="text-[13px] font-medium">
                <span className="mr-1.5 text-muted-foreground tabular-nums">{i + 1}.</span>
                {q.text}
              </p>
              {q.help && <p className="mt-0.5 text-[12px] text-muted-foreground">{q.help}</p>}
              {q.kind === "choice" ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label={q.text}>
                  {q.options?.map((o) => {
                    const on = !other[q.id] && answers[q.id] === o.label;
                    return (
                      <button
                        key={o.label}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        disabled={step === "comparing"}
                        onClick={() => {
                          setOther((s) => ({ ...s, [q.id]: false }));
                          setAnswers((s) => ({ ...s, [q.id]: o.label }));
                        }}
                        className={cx("inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card hover:bg-accent")}
                      >
                        {on && <Check aria-hidden className="size-3.5" strokeWidth={2.5} />}
                        {o.label}
                      </button>
                    );
                  })}
                  {q.other && (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={other[q.id] === true}
                      disabled={step === "comparing"}
                      onClick={() => {
                        setOther((s) => ({ ...s, [q.id]: true }));
                        setAnswers((s) => ({ ...s, [q.id]: "" }));
                      }}
                      className={cx("inline-flex h-8 items-center rounded-lg border px-3 text-[12.5px] transition-colors", other[q.id] ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card hover:bg-accent")}
                    >
                      Something else
                    </button>
                  )}
                </div>
              ) : null}
              {(q.kind === "text" || other[q.id]) && (
                <input
                  aria-label={q.text}
                  dir="auto"
                  value={answers[q.id] ?? ""}
                  disabled={step === "comparing"}
                  placeholder={q.placeholder ?? ""}
                  onChange={(e) => setAnswers((s) => ({ ...s, [q.id]: e.target.value }))}
                  data-testid="architecture-text"
                  className="mt-1.5 h-9 w-full rounded-lg border border-input bg-background px-3 text-[13px] outline-none transition-[border-color,box-shadow] placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15 focus-visible:outline-none"
                />
              )}
            </li>
          ))}
        </ol>
      )}
      {(step === "options" || step === "challenging") && proposal && <Comparison proposal={proposal} />}
      {(step === "challenge" || step === "writing") && proposal && (
        <div className="flex flex-col gap-3">
          {challenge && (
            <div className="rounded-lg border bg-muted/40 p-3" data-testid="architecture-challenge-text">
              <p className="flex items-center gap-2 text-[12.5px] font-medium">
                <ShieldQuestion aria-hidden className="size-4 text-muted-foreground" />
                The challenge to {challenge.target}
              </p>
              {/* P14 (D-P14-02): which model wrote the comparison and which attacked it. */}
              <p className="mt-1 text-[12px] text-muted-foreground" data-testid="architecture-challenge-models" data-same={challenge.sameModel === undefined ? undefined : String(challenge.sameModel)}>
                {challenge.sameModel === undefined
                  ? `Attacked by ${challenge.modelId}.`
                  : challenge.sameModel
                    ? `Written and attacked by ${challenge.modelId}: only one model is set up, so the same model did both.`
                    : `Written by ${challenge.writerModelId ?? "the session's model"} · attacked by ${challenge.modelId}, a different model.`}
              </p>
              <p className="mt-1.5 text-[12.5px] break-words whitespace-pre-wrap text-foreground/85" dir="auto">
                {challenge.text}
              </p>
            </div>
          )}
          <div role="radiogroup" aria-label="The option to build on" className="flex flex-col gap-1.5">
            {proposal.options.map((o) => {
              const on = chosen === o.name;
              return (
                <button
                  key={o.name}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setChosen(o.name)}
                  data-testid="architecture-choice"
                  className={cx("flex min-h-11 w-full min-w-0 items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors", on ? "border-primary bg-accent" : "border-input bg-card hover:bg-accent/60")}
                >
                  <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-primary bg-primary text-primary-foreground" : "border-input")}>{on && <Check aria-hidden className="size-3" strokeWidth={3} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                      {o.name}
                      {o.name === proposal.preferred && <Badge tone="info">Preferred by the model</Badge>}
                    </span>
                    <span className="block text-[12px] text-muted-foreground">{o.summary}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Dialog>
  );
}

function Comparison({ proposal }: { proposal: Proposal }) {
  return (
    <div className="flex flex-col gap-3" data-testid="architecture-options">
      {proposal.options.map((o) => (
        <section key={o.name} className="rounded-lg border p-3" data-testid="architecture-option">
          <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
            {o.name}
            {o.name === proposal.preferred && <Badge tone="info">Preferred</Badge>}
          </p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">{o.summary}</p>
          <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <div key={f.key} className="min-w-0">
                <dt className="text-[11.5px] font-medium text-subtle-foreground">{f.label}</dt>
                <dd className="text-[12.5px] break-words">{o[f.key]}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <section className="rounded-lg border bg-muted/40 p-3">
        <p className="text-[12.5px] font-medium">Assumptions it made</p>
        <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5 text-[12.5px]">
          {proposal.assumptions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
        {proposal.spikes && (
          <p className="mt-2 text-[12.5px]">
            <span className="font-medium">Spikes to measure: </span>
            {proposal.spikes}
          </p>
        )}
      </section>
    </div>
  );
}

/** The decision on a project's home page. */
export function HomeArchitecture({ record }: { record: ArchitectureRecord | null | undefined }) {
  if (!record) return null;
  return (
    <p
      className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-muted-foreground"
      data-testid="home-architecture"
      title={record.outcome === "decided" ? `Decided ${new Date(record.at).toLocaleString()}, written to ${record.path ?? "docs/DECISIONS.md"}` : `Skipped ${new Date(record.at).toLocaleString()}`}
    >
      <FileText aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {record.outcome === "decided" ? (
          <>
            Architecture: <span className="font-medium text-foreground">{record.chosen}</span> · {record.path ?? "docs/DECISIONS.md"}
          </>
        ) : (
          <>Architecture: you chose the stack yourself (skipped {when(record.at)})</>
        )}
      </span>
    </p>
  );
}

/** Whether a session's card should show: its write was turned away and the environment is not decided yet. */
export function useArchitectureGate(sessionId: string | undefined, required: boolean, decided: boolean): ArchitectureState | undefined {
  const store = useLive();
  const [state, setState] = useState<ArchitectureState | undefined>(undefined);
  useEffect(() => {
    if (!sessionId || !required) return setState(undefined);
    store.op({ op: "architecture.state", sessionId }).then(
      (r) => setState(r.state),
      () => setState(undefined),
    );
  }, [sessionId, required, decided, store]);
  return state;
}
