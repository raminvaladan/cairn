/**
 * The rows of the session's timeline (brief §6.2 principle 4): the person's messages, the model's replies streaming
 * in, and every step as a collapsible row with its state and duration: file reads, edits with their exact diff,
 * commands with their output, fetches, questions. A permission question sits on its step in plain words with the
 * exact command or diff and a risk colour; a refusal says plainly what was refused and why. Every row that changed
 * something can take the project back to that point (rewind).
 */
import { Bot, Check, Copy, Paperclip, Compass, Gauge, Network, Wifi, Sparkles, CircleAlert, CircleCheck, CircleStop, FileX2, GraduationCap, History, KeyRound, Layers, ListOrdered, MessageCircleQuestion, MessageSquareText, RotateCcw, ShieldAlert, ShieldCheck, ShieldQuestion, SlidersHorizontal, Target, Undo2, Workflow } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import type { FileDiff } from "@cairn/protocol";
import { KnowledgeRowView } from "./Knowledge";
import { MemoryRowView } from "./Memory";
import { KnownRowView } from "./Project";
import { blockDirection } from "../lib/bidi";
import { Screenshot } from "./Screenshot";
import { CHECK_NAMES, clockWords, expectedWords, formatDuration, isWrite, runningDuration, scopeWords, toolSubject, toolTitle, type AssistantRow, type CheckRow, type FeedbackRow, type NoticeRow, type ProofRow, type Row, type ThinkingRow, type ToolRow, type UserRow } from "../lib/timeline";
import { ProofCard, resultWords } from "./ProofCard";
import { ContractCard } from "./Contract";
import { AskCard, AssumptionCard } from "./Ask";
import { HeldCard } from "./Held";
import { OfferCard, ResultCard, WorkerStep } from "./Orchestra";
import { Content, copyText } from "../ui/content";
import { useToast } from "../ui/dialog";
import { Badge, Button, IconButton, StepRow, type StepState } from "../ui/controls";
import { DiffBlock } from "../ui/diff-block";
import { cx } from "../ui/presence";
import { AUTO, type PickModel } from "../lib/models";
import { Picker, PICKER_TRIGGER } from "../ui/menu";
import { modelOptions } from "./ModelOptions";
import { NoticeParts } from "../ui/notice";

export const COLUMN = "mx-auto w-full max-w-[46rem] px-6";

export interface RowActions {
  sessionId: string;
  /** The row is open (its body shown). */
  open: boolean;
  onToggle: () => void;
  /** Restores the project's files to just after this row (asks first). Absent when rewind is not possible now. */
  onRewind?: (() => void) | undefined;
  onAnswer: (text: string) => void;
  loadDiff: (callId: string) => Promise<FileDiff[]>;
  loadOutput: (callId: string) => Promise<string>;
  modelName: (id: string) => string;
  models?: readonly PickModel[] | undefined;
  onChooseModel?: ((value: string) => void) | undefined;
  /** This row is the call the session waits on now. */
  waiting: boolean;
  /** The session's folders: paths inside them are shown short. */
  folders: readonly string[];
  /** Opens a tab of the right panel (the proof card's "Review changes"). */
  onOpenTab?: ((tab: string, proofId?: string) => void) | undefined;
  /** Lessons the log says were applied in this session (learning mode names them, or says none). */
  lessons?: readonly string[] | undefined;
  /** P14: opens another session (a worker from its leader's timeline). */
  onOpenSession?: ((id: string) => void) | undefined;
  /** SP2: runs every check now (only on the latest card, when the session is not working). */
  onRunChecks?: (() => void) | undefined;
}

/** One timeline row. Memoised: a row re-renders when its own data changed (the projection replaces only those). */
export const TimelineRow = memo(function TimelineRow({ row, ...a }: { row: Row } & RowActions) {
  switch (row.kind) {
    case "user":
      return <UserMessage row={row} onRewind={a.onRewind} />;
    case "assistant":
      return <AssistantMessage row={row} lessons={a.lessons} />;
    case "thinking":
      return <Thinking row={row} open={a.open} onToggle={a.onToggle} />;
    case "tool":
      return <ToolStep row={row} {...a} />;
    case "notice":
      return <Notice row={row} actions={a} />;
    case "check":
      return <CheckStep row={row} open={a.open} onToggle={a.onToggle} />;
    case "feedback":
      return <Feedback row={row} open={a.open} onToggle={a.onToggle} />;
    case "proof":
      return <ProofRowView row={row} folders={a.folders} onOpenTab={a.onOpenTab} sessionId={a.sessionId} onRunChecks={a.onRunChecks} />;
    case "knowledge":
      return <KnowledgeRowView row={row} sessionId={a.sessionId} />;
    case "memory":
      return <MemoryRowView row={row} />;
    case "known":
      return <KnownRowView row={row} />;
    case "held":
      return (
        <div className={cx(COLUMN, "py-1")} data-row="held">
          <HeldCard row={row} sessionId={a.sessionId} waiting={a.waiting} />
        </div>
      );
    case "contract":
      return (
        <div className={cx(COLUMN, "py-1")} data-row="contract">
          <ContractCard row={row} sessionId={a.sessionId} waiting={a.waiting} />
        </div>
      );
    case "ask":
      return (
        <div className={cx(COLUMN, "py-1")} data-row="ask">
          <details className="rounded-lg border px-3 py-2 text-sm">
            <summary className="cursor-pointer break-words" dir="auto">{row.title} · {row.answered?.by === "cancelled" ? "Closed" : "Decision recorded"}</summary>
            <AskCard row={row} sessionId={a.sessionId} stopped={false} />
          </details>
        </div>
      );
    case "assumption":
      return (
        <div className={cx(COLUMN, "py-1")} data-row="assumption">
          <AssumptionCard row={row} sessionId={a.sessionId} live={a.waiting} />
        </div>
      );
    case "result":
      return (
        <div className={cx(COLUMN, "py-1")} data-row="result">
          <ResultCard row={row} modelName={a.modelName} />
        </div>
      );
  }
});

/** A check the verify loop ran: its name and round, the command, the result in words, and the end of its output. */
function CheckStep({ row, open, onToggle }: { row: CheckRow; open: boolean; onToggle: () => void }) {
  const elapsed = useElapsed(row.at, row.state === "running");
  const ms = row.durationMs ?? (row.state === "running" ? elapsed : undefined);
  const result =
    row.state === "running"
      ? "running"
      : resultWords({ kind: row.check, result: row.state === "stopped" ? "stopped" : { ok: row.state === "done", ...(row.counts ?? { passed: 0, failed: 0, skipped: 0 }) }, ...(row.unit ? { unit: row.unit } : {}), countsFound: row.countsFound ?? true });
  const state: StepState = row.state === "running" ? "running" : row.state === "done" ? "done" : row.state === "stopped" ? "unfinished" : "failed";
  const scope = scopeWords(row);
  // SP1: a run that stopped at its first failure counted only what ran before it.
  const early = row.stoppedEarly ? " · stopped at the first failure" : row.notRerun ? ` · green on this version at ${clockWords(row.notRerun.at)}, not re-run` : "";
  return (
    <div className={cx(COLUMN, "py-px")} data-row="check" data-check={row.check} data-state={row.state} data-scope={row.scope}>
      <StepRow
        state={state}
        title={`${CHECK_NAMES[row.check]} · round ${row.round}${scope ? ` · ${scope}` : ""}${row.notRerun ? ` · not re-run, green at ${clockWords(row.notRerun.at)}` : ""}${row.readFrom ? " · read from the whole run" : ""}`}
        detail={`${row.command} · ${result}${early}${row.exitCode !== undefined ? ` · exit ${row.exitCode}` : ""}`}
        duration={row.notRerun || row.readFrom ? undefined : runningDuration(ms, row.expectedMs, row.state === "running")}
        open={open}
        onToggle={onToggle}
      >
        <CheckFacts row={row} />
        {row.excerpt && row.state === "failed" ? (
          <>
            <p className="pb-1 text-[12px] text-muted-foreground">The first failure, as the runner reported it. This is what the model was given; the end of the output is below it.</p>
            <pre dir="ltr" data-selectable data-testid="check-excerpt" className="mb-2 max-h-80 overflow-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words">
              {row.excerpt}
            </pre>
          </>
        ) : null}
        {row.tail ? (
          <pre dir="ltr" data-selectable className="max-h-80 overflow-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words text-muted-foreground">
            {row.tail}
          </pre>
        ) : (
          <p className="text-[12.5px] text-muted-foreground">{row.state === "running" ? "Running…" : row.stopped === "timeout" ? "Stopped at its time limit." : "No output."}</p>
        )}
      </StepRow>
      {row.machineWarning && <MachineLine words={row.machineWarning} />}
    </div>
  );
}

/** SP1: how the check was run, in plain lines: the command as run, what it is expected to take, why it ran whole. */
function CheckFacts({ row }: { row: CheckRow }) {
  const facts: string[] = [];
  if (row.notRerun) facts.push(`Not run again: it passed on exactly this version at ${clockWords(row.notRerun.at)}. The version is ${row.notRerun.rule}.`);
  if (row.fingerprintWhy) facts.push(`${row.fingerprintWhy}.`);
  if (row.ran && row.ran !== row.command) facts.push(`Ran as ${row.ran}`);
  if (row.expectedMs !== undefined) facts.push(`It takes ${expectedWords(row.expectedMs, row.expectedRuns ?? 1)}.`);
  if (row.scope === "whole" && row.scopeWhy) facts.push(`Whole suite: ${row.scopeWhy}.`);
  if (row.scope === "final") facts.push("The affected tests passed, so the whole suite ran once before done.");
  if (row.stoppedEarly) facts.push(`Stopped at the first failure (${row.stoppedEarly}): the counts are of what ran before it.`);
  if (row.bailRerun) facts.push("It stopped at its first failure without reporting one, so Cairn ran it again whole.");
  if (row.bailWhy && row.scope !== "final") facts.push(`Not stopped at the first failure: ${row.bailWhy}.`);
  if (row.scope === "criteria") facts.push(`The tests named by the task's criteria (${(row.criteria ?? []).join(", ")}), each read by name from the runner's report${row.readFrom ? ": read from this round's whole test run, so nothing ran again" : ""}.`);
  for (const t of (row.tests ?? []).slice(0, 12)) facts.push(`${t.state === "passed" ? "Passed" : t.state === "failed" ? "Failed" : "Skipped"}: ${t.name}`);
  if ((row.tests?.length ?? 0) > 12) facts.push(`and ${row.tests!.length - 12} more tests.`);
  if (facts.length === 0) return null;
  return (
    <ul className="mb-1.5 flex flex-col gap-0.5 text-[12px] text-muted-foreground" data-testid="check-facts">
      {facts.map((f) => (
        <li key={f} className="min-w-0 break-words">
          {f}
        </li>
      ))}
    </ul>
  );
}

/** SP1: the machine guard's words beneath a row: shown, never hidden in the body. */
export function MachineLine({ words }: { words: string }) {
  return (
    <p className="flex min-w-0 items-start gap-1.5 pl-10 text-[12px] text-warning" data-testid="machine-warning">
      <Gauge aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{words}</span>
    </p>
  );
}

/** The failing checks sent back to the model: one quiet row, the exact text a click away. */
function Feedback({ row, open, onToggle }: { row: FeedbackRow; open: boolean; onToggle: () => void }) {
  return (
    <div className={cx(COLUMN, "py-px")} data-row="feedback">
      <StepRow state="done" title="Sent the failing checks to the model" detail={row.text.includes("The first failure, as the runner reported it") ? "with the first failure of each" : "with the end of their output"} open={open} onToggle={onToggle}>
        <pre dir="ltr" data-selectable className="max-h-80 overflow-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words text-muted-foreground">
          {row.text}
        </pre>
      </StepRow>
    </div>
  );
}

function ProofRowView({ row, folders, onOpenTab, sessionId, onRunChecks }: { row: ProofRow; folders: readonly string[]; onOpenTab?: ((tab: string, proofId?: string) => void) | undefined; sessionId: string; onRunChecks?: (() => void) | undefined }) {
  return (
    <div className={cx(COLUMN, "py-2")} data-row="proof">
      <ProofCard card={row.card} folders={folders} sessionId={sessionId} onReview={onOpenTab && row.card.files.length > 0 ? () => onOpenTab("changes") : undefined} onReviewChecks={onOpenTab && row.card.checks.length > 0 ? () => onOpenTab("proof", row.id) : undefined} onRunChecks={onRunChecks} />
    </div>
  );
}

function RewindButton({ onRewind, what }: { onRewind?: (() => void) | undefined; what: string }) {
  // Always takes its place (no layout shift); it shows on hover or keyboard focus of the row.
  if (!onRewind) return <span aria-hidden className="size-7 shrink-0" />;
  return (
    <IconButton size="sm" label={`Rewind files to ${what}`} onClick={onRewind} className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100">
      <Undo2 aria-hidden className="size-3.5" />
    </IconButton>
  );
}

function CopyMessage({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button size="sm" variant="ghost" aria-label="Copy message" onClick={async () => {
      if (await copyText(text)) setCopied(true);
      else toast("Could not copy the message. Select its text and press Ctrl+C.", { tone: "danger" });
    }}>
      {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </Button>
  );
}

function UserMessage({ row, onRewind }: { row: UserRow; onRewind?: (() => void) | undefined }) {
  const dir = blockDirection(row.text);
  return (
    <div className={cx(COLUMN, "group flex items-start gap-1 pt-5 pb-2", dir === "rtl" ? "flex-row-reverse" : "")} dir="ltr" data-row="user" data-source={row.source} data-midwork={row.midwork}>
      <span className="flex-1" />
      <RewindButton onRewind={onRewind} what="just after this message" />
      <div className="flex max-w-[85%] flex-col items-end gap-1">
        {row.midwork && (
          // Q1 (item 28): sent while the model worked, read between two steps (or after stopping its step).
          <span className="flex items-center gap-1 px-1 text-[11.5px] text-muted-foreground" data-testid="midwork-label">
            <ListOrdered aria-hidden className="size-3" />
            {row.midwork === "stop" ? "You stopped the step to say this; read at once" : "Sent while it worked; read at its next step"}
          </span>
        )}
        {row.source && (
          <span className="flex items-center gap-1 px-1 text-[11.5px] text-muted-foreground">
            {row.source === "queue" ? <ListOrdered aria-hidden className="size-3" /> : <MessageSquareText aria-hidden className="size-3" />}
            {row.source === "queue" ? "From your queue" : "Your comments on the changes"}
          </span>
        )}
        <div className="rounded-2xl bg-muted px-3.5 py-2" dir={dir}>
          <Content text={row.text} />
          {row.attachments?.length ? (
            <ul aria-label="Attachments" className="mt-1 space-y-1 text-xs text-muted-foreground">
              {row.attachments.map((file, i) => <li className="flex items-center gap-1 break-all" key={i}><Paperclip aria-hidden className="size-3 shrink-0" /><bdi>{file.name ?? "Attachment"}</bdi></li>)}
            </ul>
          ) : null}
        </div>
        <CopyMessage text={row.text} />
      </div>
    </div>
  );
}

function AssistantMessage({ row, lessons }: { row: AssistantRow; lessons?: readonly string[] | undefined }) {
  if (row.learning) {
    // Learning mode (principle 8): the model's explanation, and the lessons the log says were used, never its claim.
    return (
      <div className={cx(COLUMN, "py-2")} data-row="assistant" data-learning data-streaming={row.streaming || undefined}>
        <div className="rounded-xl border border-info/25 bg-info-soft/50 px-3.5 py-3">
          <p className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-info">
            <GraduationCap aria-hidden className="size-3.5" />
            What was done, and why
          </p>
          <Content text={row.text} />
          <CopyMessage text={row.text} />
          <p className="mt-2 border-t border-info/20 pt-2 text-[12px] text-muted-foreground" data-testid="lessons-used">
            {lessons && lessons.length > 0 ? `Lessons used in this session: ${lessons.join(", ")}.` : "Lessons used: none recorded in this session's log."}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className={cx(COLUMN, "py-2")} data-row="assistant" data-streaming={row.streaming || undefined}>
      <Content text={row.text} />
      {!row.streaming && <CopyMessage text={row.text} />}
      {row.cut && <p className="mt-1 text-[12px] text-muted-foreground">Stopped here by you.</p>}
    </div>
  );
}

/** Seconds since `since`, ticking once a second while `live`. */
function useElapsed(since: number | undefined, live: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  return since === undefined ? undefined : Math.max(0, (live ? now : Date.now()) - since);
}

function Thinking({ row, open, onToggle }: { row: ThinkingRow; open: boolean; onToggle: () => void }) {
  const elapsed = useElapsed(row.at, row.streaming);
  const ms = row.streaming ? elapsed : row.endAt - row.at;
  return (
    <div className={cx(COLUMN, "py-px")} data-row="thinking">
      <StepRow state={row.streaming ? "running" : "done"} title="Thinking" duration={ms !== undefined ? formatDuration(ms) : undefined} open={open} onToggle={onToggle}>
        {row.text ? <p className="text-[12.5px] whitespace-pre-wrap text-muted-foreground">{row.text}</p> : <p className="text-[12.5px] text-muted-foreground">The provider did not show this thinking.</p>}
      </StepRow>
    </div>
  );
}

const RISK = {
  low: { tone: "info" as const, words: "Low risk" },
  medium: { tone: "warning" as const, words: "Medium risk" },
  high: { tone: "danger" as const, words: "High risk" },
};

function stepState(row: ToolRow): StepState {
  if (row.refused || row.code === "denied") return "failed";
  return row.state;
}

function ToolStep({ row, sessionId, open, onToggle, onRewind, onAnswer, loadDiff, loadOutput, waiting, folders, modelName, onOpenSession }: { row: ToolRow } & RowActions) {
  const elapsed = useElapsed(row.startedAt, row.state === "running");
  const ms = row.durationMs ?? (row.state === "running" ? elapsed : undefined);
  const subject = toolSubject(row, folders);
  const counts = row.files.length > 0 ? ` +${row.files.reduce((n, f) => n + f.added, 0)} −${row.files.reduce((n, f) => n + f.removed, 0)}` : "";
  const asking = waiting && row.permission && row.permission.decision === undefined;
  const questioning = waiting && row.question && row.question.answer === undefined;
  // SP2: a criteria call that Cairn accepted is shown by the contract's own card; one it refused stays as a step, with why.
  if (row.tool === "criteria" && row.state !== "failed") return null;
  return (
    <div className={cx(COLUMN, "py-px")} data-row="tool" data-tool={row.tool} data-state={row.refused ? "refused" : row.state} data-call={row.callId}>
      <div className="group flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <StepRow
            state={stepState(row)}
            title={row.refused ? `Refused · ${toolTitle(row)}` : toolTitle(row)}
            detail={subject ? `${subject}${counts}` : counts.trim() || undefined}
            duration={runningDuration(ms, row.expectedMs, row.state === "running")}
            open={open}
            onToggle={onToggle}
          >
            <ToolBody row={row} open={open} loadDiff={loadDiff} loadOutput={loadOutput} />
            {row.screenshotRef && open && <Screenshot sessionId={sessionId} hash={row.screenshotRef} label="Screenshot of the browser pane" className="mt-1.5 max-w-xl" />}
          </StepRow>
        </div>
        <RewindButton onRewind={onRewind} what="just after this step" />
      </div>
      {row.refused && <Refusal row={row} />}
      {asking && row.permission && <PermissionCard row={row} onAnswer={onAnswer} />}
      {row.offer ? (
        // P14: the three-way offer replaces the plain question; the person answers with one of its buttons.
        <OfferCard row={row} waiting={!!questioning} onAnswer={onAnswer} modelName={modelName} />
      ) : null}
      {row.worker && <WorkerStep row={row} modelName={modelName} onOpenSession={onOpenSession} folders={folders} />}
      {!asking && row.permission?.decision && <Answered row={row} />}
      {!row.offer && row.question?.answer !== undefined && row.question.by === "user" && (
        <p className="pl-10 text-[12.5px] text-muted-foreground">
          You answered: <span className="text-foreground" dir="auto">{row.question.answer}</span>
        </p>
      )}
    </div>
  );
}

/** What the step's body shows, by tool: the diff of a write, a command's output, a read's text. Loaded when opened. */
function ToolBody({ row, open, loadDiff, loadOutput }: { row: ToolRow; open: boolean; loadDiff: RowActions["loadDiff"]; loadOutput: RowActions["loadOutput"] }) {
  const [diffs, setDiffs] = useState<FileDiff[] | undefined>(undefined);
  const [whole, setWhole] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const wrote = isWrite(row) && row.files.length > 0;
  useEffect(() => {
    if (!open || !wrote || diffs) return;
    let live = true;
    loadDiff(row.callId).then(
      (d) => live && setDiffs(d),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [open, wrote, diffs, loadDiff, row.callId, row.files.length]);

  if (wrote) {
    if (error) return <p className="text-[12.5px] text-danger">{error}</p>;
    if (!diffs) return <p className="text-[12.5px] text-muted-foreground">Loading the change…</p>;
    return (
      <div className="flex flex-col gap-2" data-testid="step-diff">
        {diffs.map((d) => (d.diff ? <DiffBlock key={d.path} path={d.path} diff={d.diff} /> : <p key={d.path} className="text-[12.5px] text-muted-foreground"><span className="font-mono">{d.path}</span>: {d.note}</p>))}
      </div>
    );
  }
  if (isWrite(row) && row.permission?.detail && row.state !== "done") {
    return <DetailBlock text={row.permission.detail} diffish={row.tool === "edit_file"} />;
  }
  const text = whole ?? row.output;
  return (
    <div className="flex flex-col gap-1.5">
      {text ? (
        <pre dir="ltr" data-selectable data-testid="step-output" className="max-h-80 overflow-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words text-muted-foreground">
          {text}
        </pre>
      ) : (
        <p className="text-[12.5px] text-muted-foreground">{row.state === "running" ? "No output yet." : "No output."}</p>
      )}
      {row.outputRef && whole === undefined && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => loadOutput(row.callId).then(setWhole, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))}
        >
          Show the whole output
        </Button>
      )}
      {error && <p className="text-[12.5px] text-danger">{error}</p>}
    </div>
  );
}

/** A command or a diff preview as the engine wrote it, in mono; diff lines coloured and signed. */
function DetailBlock({ text, diffish }: { text: string; diffish: boolean }) {
  return (
    <pre dir="ltr" data-selectable className="max-h-64 overflow-auto rounded-lg border bg-background px-3 py-2 font-mono text-[12px] leading-[1.6] whitespace-pre-wrap break-words">
      {diffish
        ? text.split("\n").map((line, i) => (
            <span key={i} className={cx("block", line.startsWith("+ ") ? "bg-diff-add text-diff-add-fg" : line.startsWith("- ") ? "bg-diff-del text-diff-del-fg" : "")}>
              {line.startsWith("+ ") || line.startsWith("- ") ? <span className="sr-only">{line.startsWith("+") ? "Added: " : "Removed: "}</span> : null}
              {line || " "}
            </span>
          ))
        : text}
    </pre>
  );
}

function Refusal({ row }: { row: ToolRow }) {
  const r = row.refused!;
  return (
    <div className="mt-1 mb-1 ml-8 flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px]" data-testid="refusal" role="note">
      <ShieldAlert aria-hidden className="mt-px size-4 shrink-0 text-danger" />
      <div className="min-w-0">
        <p className="font-medium text-danger">{r.guard === "destructive" ? "Cairn refused to run this destructive command: wiping a whole disk or a drive root is refused in every mode." : r.guard === "mcp_blocked" ? "Cairn refused this tool: it is blocked on the MCP servers page." : "Cairn refused this: it is outside the session's folder."}</p>
        <p className="mt-0.5 text-foreground/80" dir="auto">
          {r.reason}
        </p>
        <p className="mt-0.5 text-muted-foreground">No mode lifts this guard.</p>
      </div>
    </div>
  );
}

function Answered({ row }: { row: ToolRow }) {
  const p = row.permission!;
  const words =
    p.by === "standing" ? "Started under this task's standing permission: not asked again." : p.by === "rule" ? "Allowed by a rule you saved for this folder." : p.decision === "allow" ? (p.remember ? "Allowed by you, and always allowed here from now on." : "Allowed by you, once.") : p.by === "user" ? "Not allowed by you." : "Not allowed in this mode.";
  return (
    <p className="flex items-center gap-1.5 pl-10 text-[12px] text-muted-foreground" data-testid="permission-answered" data-decision={p.decision}>
      {p.decision === "allow" ? <ShieldCheck aria-hidden className="size-3.5" /> : <CircleStop aria-hidden className="size-3.5" />}
      {words}
    </p>
  );
}

/**
 * A permission question (brief §5.5): the engine's one plain sentence, the exact command or diff beneath it, the risk
 * in a colour and in words, and three answers. Reading a file that looks like credentials is asked in its own look:
 * it is high-risk in every mode, and allowing it sends the file to the model.
 */
export function PermissionCard({ row, onAnswer }: { row: ToolRow; onAnswer: (text: string) => void }) {
  const p = row.permission!;
  const credentials = row.tool === "read_file" && p.risk === "high";
  const risk = RISK[p.risk];
  const [sent, setSent] = useState(false);
  const answer = (text: string) => {
    if (sent) return;
    setSent(true);
    onAnswer(text);
  };
  return (
    <section
      aria-label={credentials ? "Credentials question" : "Permission question"}
      data-testid={credentials ? "credentials-question" : "permission-question"}
      data-risk={p.risk}
      className={cx("my-2 ml-8 rounded-xl border p-3.5 shadow-xs animate-pop-in motion-reduce:animate-none", credentials ? "border-danger/40 bg-danger-soft" : "bg-card")}
    >
      <div className="flex items-start gap-2.5">
        <span className={cx("mt-px flex size-7 shrink-0 items-center justify-center rounded-lg", credentials ? "bg-danger text-background" : p.risk === "high" ? "bg-danger-soft text-danger" : p.risk === "medium" ? "bg-warning-soft text-warning" : "bg-info-soft text-info")}>
          {credentials ? <KeyRound aria-hidden className="size-4" /> : <ShieldQuestion aria-hidden className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-[13.5px] font-medium" dir="auto">
              {credentials ? "This file looks like it holds credentials" : p.sentence}
            </p>
            <Badge tone={risk.tone}>{risk.words}</Badge>
          </div>
          {credentials && (
            <p className="mt-1 text-[12.5px] text-foreground/80" dir="auto">
              {p.sentence}
            </p>
          )}
        </div>
      </div>
      {!credentials && p.detail && (
        <div className="mt-2.5">
          <DetailBlock text={p.detail} diffish={row.tool === "edit_file"} />
        </div>
      )}
      {credentials && <p className="mt-2 font-mono text-[12px] break-all">{p.detail}</p>}
      {p.consequence && (
        <div className="mt-2.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5" data-testid="permission-consequence">
          <p className="text-[12px] font-medium text-danger">What happens if you allow it</p>
          <p className="mt-0.5 text-[13px] text-foreground" dir="auto">
            {p.consequence}
          </p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
        <Button size="sm" variant={credentials ? "secondary" : "ghost"} onClick={() => answer("deny")} disabled={sent}>
          {credentials ? "Don't read it" : "Deny"}
        </Button>
        {p.always !== false && (
          <Button size="sm" onClick={() => answer("always")} disabled={sent}>
            {credentials ? "Always allow this file" : "Always allow here"}
          </Button>
        )}
        <Button size="sm" variant={credentials || p.consequence ? "danger" : "primary"} onClick={() => answer("allow")} disabled={sent} data-testid="permission-allow">
          {p.consequence ? "Yes, run it" : "Allow once"}
        </Button>
      </div>
    </section>
  );
}

export function QuestionCard({ question, options, onAnswer }: { question: string; options: string[]; onAnswer: (text: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const answer = async (value: string) => {
    if (sent || value.trim() === "") return;
    setText(value);
    setError("");
    setSent(true);
    try {
      await onAnswer(value.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSent(false);
    }
  };
  return (
    <section aria-label="Question from the model" data-testid="question" className="rounded-xl border bg-card p-2.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info">
          <MessageCircleQuestion aria-hidden className="size-4" />
        </span>
        <p className="min-w-0 flex-1 pt-1 text-[13.5px] font-medium" dir="auto">
          {question}
        </p>
      </div>
      {options.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5 pl-9">
          {options.map((o) => (
            <Button key={o} size="sm" onClick={() => void answer(o)} disabled={sent}>
              {o}
            </Button>
          ))}
        </div>
      )}
      <form
        className="mt-2.5 flex items-center gap-1.5 pl-9"
        onSubmit={(e) => {
          e.preventDefault();
          void answer(text);
        }}
      >
        <label className="visually-hidden" htmlFor="question-answer">
          Your answer
        </label>
        <input
          id="question-answer"
          value={text}
          readOnly={sent}
          dir="auto"
          onChange={(e) => setText(e.target.value)}
          placeholder="Or write an answer"
          className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15 focus-visible:outline-none"
        />
        <Button size="sm" variant="primary" type="submit" disabled={sent || text.trim() === ""}>
          Answer
        </Button>
      </form>
      {error && <p className="mt-1 break-words text-xs text-danger" role="alert">{error}</p>}
    </section>
  );
}

const NOTICE_ICON: Record<NoticeRow["icon"], ReactNode> = {
  model: <Workflow aria-hidden className="size-3.5" />,
  auto: <Bot aria-hidden className="size-3.5" />,
  fallback: <Bot aria-hidden className="size-3.5" />,
  mode: <SlidersHorizontal aria-hidden className="size-3.5" />,
  rewind: <History aria-hidden className="size-3.5" />,
  stopped: <CircleAlert aria-hidden className="size-3.5" />,
  cancelled: <CircleStop aria-hidden className="size-3.5" />,
  failed: <CircleAlert aria-hidden className="size-3.5" />,
  retry: <RotateCcw aria-hidden className="size-3.5" />,
  resumed: <RotateCcw aria-hidden className="size-3.5" />,
  compacted: <Layers aria-hidden className="size-3.5" />,
  done: <Target aria-hidden className="size-3.5" />,
  verify: <CircleCheck aria-hidden className="size-3.5" />,
  comment: <MessageSquareText aria-hidden className="size-3.5" />,
  revert: <FileX2 aria-hidden className="size-3.5" />,
  learning: <GraduationCap aria-hidden className="size-3.5" />,
  skill: <Sparkles aria-hidden className="size-3.5" />,
  architecture: <Compass aria-hidden className="size-3.5" />,
  orchestra: <Network aria-hidden className="size-3.5" />,
  connection: <Wifi aria-hidden className="size-3.5" />,
  queue: <ListOrdered aria-hidden className="size-3.5" />,
  ask: <MessageCircleQuestion aria-hidden className="size-3.5" />,
};

const NOTICE_TONE: Record<NoticeRow["tone"], string> = {
  neutral: "text-muted-foreground",
  info: "text-info",
  warning: "text-warning",
  danger: "text-danger",
  success: "text-success",
};

function Notice({ row, actions: { modelName, models, onChooseModel } }: { row: NoticeRow; actions: RowActions }) {
  const [open, setOpen] = useState(false);
  const long = (row.detail?.length ?? 0) > 160 || (row.detail?.includes("\n") ?? false);
  const text =
    row.icon === "model" ? `Switched to ${modelName(row.modelId ?? "")}. The conversation is kept.` : (row.icon === "auto" || row.icon === "fallback") ? `${row.text.replace(/\.$/, "")}: ${modelName(row.modelId ?? "")}.` : row.text;
  return (
    <div className={cx(COLUMN, "py-1.5")} data-row="notice" data-notice={row.icon}>
      <div className="flex items-start gap-2 px-2 text-[12.5px]">
        <span className={cx("mt-[3px] shrink-0", NOTICE_TONE[row.tone])}>{NOTICE_ICON[row.icon]}</span>
        <div className="min-w-0 flex-1">
          <p className={cx(row.tone === "neutral" ? "text-muted-foreground" : "text-foreground/85")}>{text}</p>
          {row.icon === "fallback" && models?.length && onChooseModel ? (
            <Picker label="Choose another model" testId="fallback-choose-model" value="" width={380} prefer="below"
              options={modelOptions(models).filter((m) => m.id !== AUTO)} onChange={onChooseModel}
              trigger="Choose another model" triggerClassName={cx(PICKER_TRIGGER, "mt-1.5")} />
          ) : null}
          {row.notice && (row.icon === "retry" || row.icon === "connection") ? (
            <>
              {open && <NoticeParts notice={row.notice} />}
              <button type="button" onClick={() => setOpen((o) => !o)} className="mt-0.5 text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" data-testid="notice-toggle">
                {open ? "Show less" : "Why, and what to do"}
              </button>
            </>
          ) : (
            row.notice && <NoticeParts notice={row.notice} />
          )}
          {row.detail && (
            <>
              <p className={cx("mt-0.5 text-muted-foreground whitespace-pre-wrap break-words", !open && long && "line-clamp-2")} dir="auto">
                {row.detail}
              </p>
              {long && (
                <button type="button" onClick={() => setOpen((o) => !o)} className="mt-0.5 text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                  {open ? "Show less" : "Show all"}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
