/**
 * The proof card (brief §5.7, §6.2 principle 1): how a task ends, drawn exactly from the `proof.card` event the core
 * built from the log. It says only what that event says: a check that did not run reads "Not run", one stopped reads
 * "Stopped", counts the output did not report read "Counts not reported" (never zeros), and no screenshot is claimed:
 * one is shown only when the event carries its hash (P10). Since P13 the app takes it itself (D-P13-07), and a task the
 * verify loop could not finish says where it is stuck (D-P13-05).
 */
import { BadgeCheck, BadgeX, CircleHelp, FileDiff as FileDiffIcon, FlaskConical, Gauge, Quote, WifiOff } from "lucide-react";
import type { EventPayload, Pauses } from "@cairn/protocol";
import { CHECK_NAMES, clockWords, formatDuration, shortPath, waitedWords } from "../lib/timeline";
import { useLive } from "../live/store";
import { useState } from "react";
import { Button, StateIcon } from "../ui/controls";
import { cx } from "../ui/presence";
import { Screenshot } from "./Screenshot";
import { proofWords } from "./Contract";

type Card = EventPayload<"proof.card">;
type Line = Card["checks"][number];

const VERDICT = {
  done: { icon: BadgeCheck, title: "Done", tone: "text-success", ring: "border-success/30", line: "Every check that defines done passed." },
  failed: { icon: BadgeX, title: "Not done", tone: "text-danger", ring: "border-danger/30", line: "A check that defines done did not pass." },
  not_verified: { icon: CircleHelp, title: "Not verified", tone: "text-warning", ring: "border-warning/30", line: "No check defined done for this task, so nothing confirms it works." },
} as const;

/** "3 passed · 1 failed · 2 skipped", "2 errors", "Counts not reported". */
export function resultWords(l: Line): string {
  if (l.result === "not_run") return "Not run";
  if (l.result === "stopped") return "Stopped before it finished";
  const r = l.result;
  // SP1 (item 21.6): green on exactly this version earlier; its counts are that run's.
  const again = l.notRerun ? ` · green on this version at ${clockWords(l.notRerun)}, not re-run` : "";
  return `${countWords(l, r)}${again}`;
}

function countWords(l: Line, r: Exclude<Line["result"], "not_run" | "stopped">): string {
  if (l.countsFound === false) return r.ok ? "Passed · counts not reported" : "Failed · counts not reported";
  if (l.unit === "errors") return `${r.ok ? "Passed" : "Failed"} · ${r.failed} ${r.failed === 1 ? "error" : "errors"}`;
  if (l.unit === "problems") return `${r.ok ? "Passed" : "Failed"} · ${r.failed} ${r.failed === 1 ? "problem" : "problems"}`;
  // SP1: a run that stopped at its first failure counted only the tests before it.
  if (l.unit === "tests") return `${r.passed} passed · ${r.failed} failed${r.skipped > 0 ? ` · ${r.skipped} skipped` : ""}${l.stoppedEarly ? " · stopped at the first failure" : ""}`;
  return r.ok ? "Passed" : "Failed";
}

/**
 * SP2 (item 22.2): every number on the card says its sample and its conditions: how many times the check ran in this
 * task and under what conditions its own run was measured. A time whose conditions were not recorded (an older log, or
 * no reading) is said to be unsupported.
 */
export function sampleWords(l: Line): { words: string; supported: boolean } | undefined {
  if (typeof l.result !== "object" || l.notRerun) return undefined;
  const runs = l.runs === undefined ? undefined : l.runs === 1 ? "1 run in this task" : `${l.runs} runs in this task`;
  const when = l.at ? `the last ended at ${clockWords(l.at)}` : undefined;
  if (!l.conditions) return { words: [runs, when, "its conditions were not recorded, so its time is unsupported"].filter(Boolean).join(" · "), supported: false };
  return { words: [runs, when, l.conditions].filter(Boolean).join(" · "), supported: true };
}

type Contract = NonNullable<Card["contract"]>;
type ContractLine = Contract["criteria"][number];

const CRITERION_STATE: Record<ContractLine["state"], { icon: "done" | "failed" | "waiting" | "unfinished"; words: string }> = {
  proved: { icon: "done", words: "Proved" },
  failed: { icon: "failed", words: "Failed" },
  not_seen: { icon: "failed", words: "Not seen" },
  not_run: { icon: "waiting", words: "Not run" },
  no_check: { icon: "unfinished", words: "No check" },
};

/** The header's sentence: the checks' verdict, said again when the contract is what decided it. */
function verdictLine(card: Card, fallback: string): string {
  const c = card.contract;
  if (!c) return fallback;
  const bad = c.criteria.filter((x) => x.state === "failed" || x.state === "not_seen" || x.state === "not_run").length;
  const yellow = c.criteria.filter((x) => x.state === "no_check").length;
  if (card.verdict === "done") return `Every criterion was proved by its check, and every check that defines done passed.`;
  if (bad > 0 && card.verdict === "failed") return `${bad === 1 ? "1 criterion is" : `${bad} criteria are`} not proved.`;
  if (yellow > 0 && card.verdict === "not_verified") return `Every check passed, but ${yellow === 1 ? "1 criterion has" : `${yellow} criteria have`} no check, so Cairn cannot call the task done.`;
  return fallback;
}

function evidenceWords(e: NonNullable<ContractLine["evidence"]>): string {
  return [e.test ? `"${e.test}"` : undefined, e.command, `exit ${e.exitCode}`, `${e.passed} passed · ${e.failed} failed`, formatDuration(e.durationMs), e.runs === 1 ? "1 run" : `${e.runs} runs`, e.conditions, clockWords(e.at)].filter(Boolean).join(" · ");
}

function ContractList({ contract }: { contract: Contract }) {
  return (
    <div className="border-t px-3.5 py-2.5" data-testid="proof-contract" data-before-change={String(contract.setBeforeChange)}>
      <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">This task is done when…</p>
      <ul className="mt-1 flex flex-col">
        {contract.criteria.map((c) => {
          const st = CRITERION_STATE[c.state];
          return (
            <li key={c.id} className="flex min-w-0 items-start gap-2.5 py-1 text-[12.5px]" data-testid="proof-criterion" data-id={c.id} data-state={c.state}>
              <StateIcon state={st.icon} className="mt-px" />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 flex-1 break-words" dir="auto">
                    {c.text}
                  </span>
                  <span className={cx("shrink-0 text-[12px] font-medium", c.state === "proved" ? "text-success" : c.state === "no_check" ? "text-warning" : c.state === "not_run" ? "text-muted-foreground" : "text-danger")}>{st.words}</span>
                </p>
                <p className="mt-0.5 text-[12px] break-words text-muted-foreground" data-testid="proof-criterion-evidence">
                  {c.evidence && c.state === "proved" ? evidenceWords(c.evidence) : c.state === "no_check" ? (c.why ?? proofWords(c)) : `${proofWords(c)}${c.why ? `. ${c.why}` : ""}`}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {!contract.setBeforeChange && <p className="mt-1 text-[12px] text-warning">These criteria were set after the first change to the code.</p>}
    </div>
  );
}

/** SP2 (item 22.3): the separate checker's verdict on each criterion, beside Cairn's own evidence (never instead of it). */
function CheckerLines({ checker, contract }: { checker: NonNullable<Card["checker"]>; contract: Contract | undefined }) {
  const text = (id: string) => contract?.criteria.find((c) => c.id === id)?.text ?? id;
  return (
    <div className="border-t px-3.5 py-2.5" data-testid="proof-checker" data-error={String(!!checker.error)}>
      <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">Checked separately</p>
      <p className="mt-1 text-[12px] text-muted-foreground">
        {checker.why} A fresh session{checker.modelName ? ` on ${checker.modelName}` : ""} reviewed the criteria, diff and check results.
      </p>
      {checker.error ? (
        <p className="mt-1 text-[12.5px] text-warning">{checker.error}</p>
      ) : (
        <ul className="mt-1 flex flex-col">
          {checker.verdicts.map((x) => (
            <li key={x.id} className="flex min-w-0 items-start gap-2.5 py-1 text-[12.5px]" data-testid="proof-checker-verdict" data-met={String(x.met)}>
              <StateIcon state={x.met ? "done" : "failed"} className="mt-px" />
              <div className="min-w-0 flex-1">
                <p className="break-words" dir="auto">
                  {text(x.id)}
                </p>
                <p className={cx("mt-0.5 text-[12px] break-words", x.met ? "text-muted-foreground" : "text-danger")} dir="auto">
                  {x.met ? "Met" : "Not met"}
                  {x.reason ? `: ${x.reason}` : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** SP2 (item 22.4): what the final report claimed with a number, kept apart from what Cairn saw. */
function SaidAndSeen({ said }: { said: NonNullable<Card["said"]> }) {
  // A sentence can claim two things ("all tests pass, and it is 2x faster"): it is quoted once, with each claim's line.
  const sentences: { text: string; claims: typeof said }[] = [];
  for (const x of said) {
    const last = sentences.at(-1);
    if (last && last.text === x.text) last.claims.push(x);
    else sentences.push({ text: x.text, claims: [x] });
  }
  return (
    <div className="border-t px-3.5 py-2.5" data-testid="proof-said">
      <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">Said and seen</p>
      <ul className="mt-1 flex flex-col">
        {sentences.map((s, i) => (
          <li key={i} className="flex min-w-0 items-start gap-2.5 py-1 text-[12.5px]">
            <Quote aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="break-words" dir="auto">
                <span className="text-muted-foreground">Said: </span>
                {s.text}
              </p>
              {s.claims.map((x, j) => (
                <p key={j} className={cx("mt-0.5 text-[12px] break-words", x.supported ? "text-muted-foreground" : "text-warning")} data-testid="proof-claim" data-kind={x.kind} data-supported={String(x.supported)}>
                  {x.kind === "tests" ? `Seen: ${x.seen ?? "nothing"}${x.supported ? "" : ". It does not match."}` : x.supported ? "Names its sample and conditions." : `Unsupported: it ${x.why ?? "names no sample"}.`}
                </p>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function lineState(l: Line): "done" | "failed" | "waiting" | "unfinished" {
  if (l.result === "not_run") return "waiting";
  if (l.result === "stopped") return "unfinished";
  return l.result.ok ? "done" : "failed";
}

export function ProofCard({ card, folders, onReview, onReviewChecks, compact = false, sessionId, onRunChecks }: { card: Card; folders: readonly string[]; onReview?: (() => void) | undefined; onReviewChecks?: (() => void) | undefined; compact?: boolean; sessionId?: string | undefined; onRunChecks?: (() => void) | undefined }) {
  const v = VERDICT[card.verdict ?? "not_verified"];
  const Icon = v.icon;
  const stats = card.fileStats ?? card.files.map((path) => ({ path, added: 0, removed: 0 }));
  const ran = card.checks.filter((l) => l.result !== "not_run").length;
  return (
    <section aria-label={`Proof: ${v.title}`} data-testid="proof-card" data-verdict={card.verdict ?? "not_verified"} className={cx("rounded-xl border bg-card shadow-xs", v.ring)}>
      <header className="flex items-start gap-2.5 px-3.5 pt-3 pb-2.5">
        <Icon aria-hidden className={cx("mt-px size-5 shrink-0", v.tone)} />
        <div className="min-w-0 flex-1">
          <p className={cx("text-[14px] font-semibold tracking-[-0.01em]", v.tone)}>{v.title}</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            {verdictLine(card, v.line)} {card.rounds && !card.ranNow ? `Checked ${card.rounds === 1 ? "once" : `${card.rounds} times`}${card.ceiling ? ` (at most ${card.ceiling})` : ""}; ${ran === 1 ? "1 check" : `${ran} checks`} ran in the last round.` : ""}
          </p>
        </div>
      </header>
      {card.ranNow && (
        // SP2 (Ramin's answer to SP1's question 2): this card is of a run the person asked for.
        <p className="mx-3.5 mb-2.5 rounded-lg border bg-muted px-2.5 py-2 text-[12.5px] text-muted-foreground" data-testid="proof-ran-now">
          You ran the checks now: each ran whole on the files as they were, whatever an earlier green said. Nothing went to the model.
        </p>
      )}
      {card.contract && <ContractList contract={card.contract} />}
      {card.stuck && (
        // P13: the loop has no ceiling; when it stops before the checks pass, the card says where it is stuck and what is next.
        <p className="mx-3.5 mb-2.5 rounded-lg border border-danger/25 bg-danger-soft px-2.5 py-2 text-[12.5px] break-words" data-testid="proof-stuck" data-stopped={card.stopped}>
          {card.stuck}
        </p>
      )}
      <div className="border-t px-3.5 py-2.5">
        <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">Checks</p>
        {card.checks.length === 0 ? (
          <p className="mt-1 text-[12.5px] text-muted-foreground">No checks are confirmed for this project.</p>
        ) : (
          <ul className="mt-1 flex flex-col">
            {card.checks.map((l) => (
              <li key={l.kind} className="flex min-w-0 flex-col text-[12.5px]" data-testid="proof-check" data-kind={l.kind} data-result={typeof l.result === "object" ? (l.result.ok ? "passed" : "failed") : l.result}>
                <div className="flex min-h-8 min-w-0 items-center gap-2.5">
                  <StateIcon state={lineState(l)} />
                  <span className="w-20 shrink-0 font-medium">{CHECK_NAMES[l.kind]}</span>
                  <span className={cx("min-w-0 flex-1 truncate", l.result === "not_run" ? "text-muted-foreground" : "")}>{typeof l.result === "object" ? countWords(l, l.result) : resultWords(l)}</span>
                  {!compact && l.command && <span className="max-w-[14rem] min-w-0 shrink truncate font-mono text-[11.5px] text-muted-foreground" title={l.command}>{l.command}</span>}
                  {l.exitCode !== undefined && <span className={cx("shrink-0 font-mono text-[11.5px] tabular-nums", l.exitCode === 0 ? "text-muted-foreground" : "text-danger")}>exit {l.exitCode}</span>}
                  {l.durationMs !== undefined && !l.notRerun && <span className="w-14 shrink-0 text-right text-[11.5px] text-muted-foreground tabular-nums">{formatDuration(l.durationMs)}</span>}
                  {l.notRerun && <span className="w-14 shrink-0" />}
                </div>
                {/* SP1: what the counts mean when they are not a whole run of now, on a line of its own so it is never cut. */}
                {sampleWords(l) && (
                  <p className={cx("pb-1 pl-[30px] text-[12px] break-words", sampleWords(l)!.supported ? "text-muted-foreground" : "text-warning")} data-testid="proof-check-sample" data-supported={String(sampleWords(l)!.supported)}>
                    {sampleWords(l)!.words}
                  </p>
                )}
                {(l.notRerun || l.stoppedEarly) && (
                  <p className="pb-1 pl-[30px] text-[12px] text-muted-foreground" data-testid="proof-check-note">
                    {l.notRerun ? `Green on this version at ${clockWords(l.notRerun)}, not re-run: these are that run's counts.` : `Stopped at the first failure (${l.stoppedEarly}): the counts are of what ran before it.`}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {card.checker && <CheckerLines checker={card.checker} contract={card.contract} />}
      {card.said && card.said.length > 0 && <SaidAndSeen said={card.said} />}
      {card.testScope && <ScopeLine scope={card.testScope} />}
      {card.checks.some((l) => l.notRerun) && folders[0] && <NotRerunLine folder={folders[0]} />}
      {card.decisions && card.decisions.length > 0 && (
        // Q1 (items 32.3, 32.5): every decision taken in this task without the person's own answer.
        <div className="border-t px-3.5 py-2.5" data-testid="proof-decisions">
          <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">Decided without your answer</p>
          <ul className="mt-1 flex flex-col">
            {card.decisions.map((d, i) => (
              <li key={i} className="py-0.5 text-[12.5px]" data-testid="proof-decision" data-kind={d.kind} data-changed={d.changedTo ? "yes" : "no"}>
                <span dir="auto">“{d.question}”</span>{" "}
                <span className="text-muted-foreground">
                  {d.kind === "assumption" ? (d.changedTo ? `assumed ${d.answer}; you changed it to ${d.changedTo}` : `assumed ${d.answer} (an assumption you can still change)`) : `no answer in time, went on with the recommended ${d.answer}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {card.machineWarning && (
        <p className="flex min-w-0 items-start gap-2 border-t px-3.5 py-2 text-[12.5px] text-warning" data-testid="proof-machine">
          <Gauge aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{card.machineWarning}</span>
        </p>
      )}
      {card.workers && card.workers.length > 0 && (
        // P14: an orchestrated task rests on its workers, each judged by its own checks.
        <div className="border-t px-3.5 py-2.5" data-testid="proof-workers">
          <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">{card.workers.length === 1 ? "1 worker" : `${card.workers.length} workers`}</p>
          <ul className="mt-1 flex flex-col">
            {card.workers.map((w) => (
              <li key={w.sessionId} className="flex min-h-7 min-w-0 items-center gap-2.5 text-[12.5px]" data-testid="proof-worker" data-verified={String(w.verified)}>
                <StateIcon state={w.verified ? "done" : w.verdict === "not_verified" ? "waiting" : "failed"} />
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {w.title}
                </span>
                <span className="shrink-0 text-[12px] text-muted-foreground">{w.verified ? "Its checks passed" : w.verdict === "not_verified" ? "Not verified" : "Its checks failed"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {card.pauses && <PausesLine pauses={card.pauses} />}
      <div className="border-t px-3.5 py-2.5">
        <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">
          {stats.length === 0 && card.workers?.length ? "No files changed by the leader itself: its workers' changes are in their own sessions" : stats.length === 1 ? "1 file changed" : `${stats.length} files changed`}
        </p>
        <ul className="mt-1 flex flex-col">
          {stats.slice(0, compact ? 6 : 50).map((f) => (
            <li key={f.path} className="flex h-6 min-w-0 items-center gap-2 text-[12.5px]">
              <FileDiffIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={f.path}>
                {shortPath(f.path, folders)}
              </span>
              <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
                <span className="text-success">+{f.added}</span> <span className="text-danger">−{f.removed}</span>
              </span>
            </li>
          ))}
          {stats.length > (compact ? 6 : 50) && <li className="text-[12px] text-muted-foreground">and {stats.length - (compact ? 6 : 50)} more</li>}
        </ul>
      </div>
      {card.screenshotRef && sessionId && (
        <div className="border-t px-3.5 py-3">
          <p className="pb-2 text-[12px] font-medium text-muted-foreground">The page after the change</p>
          <Screenshot sessionId={sessionId} hash={card.screenshotRef} label="Screenshot of the page in the browser pane after the task's last change" className={compact ? "max-h-56" : "max-h-96"} />
        </div>
      )}
      <footer className="flex min-h-11 items-center gap-2 border-t px-3.5 py-2">
        <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
          {card.screenshotRef ? (card.screenshotAuto ? "Screenshot taken by Cairn Code after the last change, from the browser pane." : "Screenshot from the browser pane, taken after the last change.") : "No screenshot of the result was taken."} Built from the session's log, not from the model's words.
        </p>
        {onReviewChecks && <Button size="sm" variant="ghost" onClick={onReviewChecks}>Review checks</Button>}
        {onRunChecks && (
          <Button size="sm" variant="ghost" onClick={onRunChecks} data-testid="proof-run-now">
            Run the checks now
          </Button>
        )}
        {onReview && (
          <Button size="sm" onClick={onReview} data-testid="proof-review">
            Review changes
          </Button>
        )}
      </footer>
    </section>
  );
}

/** SP1 (item 21.6): why a check was not run again, and the person's way to have every check run at the next round. */
function NotRerunLine({ folder }: { folder: string }) {
  const store = useLive();
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const forget = async () => {
    setState("busy");
    try {
      await store.op({ op: "checks.forgetGreen", folder });
      setState("done");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="flex min-h-11 min-w-0 items-center gap-2 border-t px-3.5 py-2 text-[12.5px] text-muted-foreground" data-testid="proof-not-rerun" data-state={state}>
      <p className="min-w-0 flex-1 break-words">
        {state === "done"
          ? "Every check of this project runs at the next round, whatever it passed on before."
          : state === "failed"
            ? "Cairn could not forget the green runs. Try again."
            : "A check marked green on this version passed on exactly these files earlier, so Cairn did not run it again."}
      </p>
      {state !== "done" && (
        <Button size="sm" variant="secondary" onClick={() => void forget()} disabled={state === "busy"} data-testid="proof-forget-green">
          Run every check next time
        </Button>
      )}
    </div>
  );
}

/** SP1: "Affected tests: 1 changed file, 2 times; whole suite: once, at the end." */
export function scopeLineWords(s: NonNullable<Card["testScope"]>): string {
  const affected = `Affected tests: ${s.affectedFiles === 1 ? "1 changed file" : `${s.affectedFiles} changed files`}, ${s.affectedRuns === 1 ? "once" : `${s.affectedRuns} times`}`;
  const whole = s.wholeRuns === 0 ? "the whole suite did not run" : s.wholeAtEnd ? `whole suite: ${s.wholeRuns === 1 ? "once" : `${s.wholeRuns} times`}, at the end` : `whole suite: ${s.wholeRuns === 1 ? "once" : `${s.wholeRuns} times`}, not after the last change`;
  return `${affected}; ${whole}.`;
}

function ScopeLine({ scope }: { scope: NonNullable<Card["testScope"]> }) {
  return (
    <p className="flex min-w-0 items-start gap-2 border-t px-3.5 py-2 text-[12.5px] text-muted-foreground" data-testid="proof-scope" data-whole-at-end={String(scope.wholeAtEnd)}>
      <FlaskConical aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{scopeLineWords(scope)}</span>
    </p>
  );
}

/** P14b: the waits of a task, as the proof card and an orchestrated result say them. */
export function pausesWords(p: Pauses): string {
  const reasons = p.byReason.map((r) => `${r.count === 1 ? "once" : `${r.count} times`} for ${r.reason === "connection" ? "the connection" : r.reason === "provider_refused" ? "a different network" : r.reason === "provider_busy" ? "the provider" : "a sign-in"}`);
  return `Waited ${reasons.join(", ")}, ${waitedWords(p.totalMs)} in all; the work went on by itself each time.`;
}

export function PausesLine({ pauses }: { pauses: Pauses }) {
  return (
    <p className="flex min-w-0 items-start gap-2 border-t px-3.5 py-2 text-[12.5px] text-muted-foreground" data-testid="proof-pauses" data-count={pauses.count} data-ms={pauses.totalMs}>
      <WifiOff aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{pausesWords(pauses)}</span>
    </p>
  );
}
