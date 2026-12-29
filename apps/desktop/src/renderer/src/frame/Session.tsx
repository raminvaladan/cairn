import { Bookmark, FolderGit2, FolderOpen, ListChecks, Plus } from "lucide-react";
import { PICKER_TRIGGER, Picker, TriggerLabel } from "../ui/menu";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CheckKind, Mode } from "@cairn/protocol";
import { CairnMark } from "../brand/CairnMark";
import { AUTO, autoChoice, mineModels, type PickModel } from "../lib/models";
import { formatDuration, isActivityRow, taskState, turnActivity, type Row, type TaskView, type Timeline } from "../lib/timeline";
import { useLive } from "../live/store";
import { Button, StateIcon } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { cx } from "../ui/presence";
import { Transcript } from "../ui/transcript";
import { Tooltip } from "../ui/tooltip";
import { Composer, followupForTurn, type ComposerProps } from "./Composer";
import { COLUMN, QuestionCard, TimelineRow } from "./TimelineRows";
import { TimingSuggestionCards } from "./TimingSuggestions";
import { ChecksCard } from "./ChecksCard";
import { ParentLine, StandingBanner } from "./Orchestra";
import { AskCard } from "./Ask";
import { WaitingBanner } from "./Waiting";
import { AwayCard, useAway } from "./Away";
import { SignInEndsSoonLive } from "./KeepAwake";
import { ArchitectureCard, useArchitectureGate } from "./Architecture";

const EMPTY: readonly string[] = [];

function TurnActivity({ activity, onOutput }: { activity: ReturnType<typeof turnActivity>; onOutput: () => void }) {
  return (
    <div className={cx(COLUMN, "flex min-h-7 items-center gap-2 text-xs text-muted-foreground")} data-testid="turn-activity">
      {activity && <StateIcon state={activity.paused ? "waiting" : "running"} />}
      <span className="min-w-0 flex-1 truncate" role="status" title={activity?.label}>
        {activity && <span key={activity.label} className="motion-safe:animate-fade-in">{activity.label}</span>}
      </span>
      {activity && <button type="button" className="shrink-0 rounded px-1 hover:bg-accent focus-visible:outline-ring" onClick={onOutput}>Activity details</button>}
    </div>
  );
}

/** What the centre shows: an existing session, or a new one being set up (its folder chosen or not yet). */
export type SessionTarget = { kind: "session"; id: string } | { kind: "draft"; folder: string | null; environmentId?: string };

export function folderName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || path;
}

/** Elapsed time of a task: finished ones their time, the one in progress ticking from one shared clock while it runs. */
function TaskTime({ task, now, running }: { task: TaskView; now: number | undefined; running: boolean }) {
  // A task the turn left in progress never finished: it says so in words, with no clock (P8, defect b).
  if (taskState(task, running) === "unfinished") return <span className="shrink-0 text-warning">Not finished</span>;
  if (task.startedAt === undefined) return null;
  const end = task.endedAt ?? now;
  if (end === undefined) return null;
  return <span className="shrink-0 text-muted-foreground tabular-nums">{formatDuration(end - task.startedAt)}</span>;
}

function useClock(live: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  return live ? now : undefined;
}

/** The task list under the latest message (brief §6.3): one line folded, every step with its state and time unfolded. */
export function TaskStrip({ tasks, running }: { tasks: TaskView[]; running: boolean }) {
  const [open, setOpen] = useState(false);
  // One clock for the strip, so its folded line and its list never disagree; stopped when the turn is not running.
  const now = useClock(running && tasks.some((t) => t.state === "in_progress"));
  if (tasks.length === 0) return null;
  const done = tasks.filter((t) => t.state === "completed").length;
  const current = tasks.find((t) => t.state === "in_progress");
  return (
    <div className={cx(COLUMN, "pb-2")} data-testid="task-strip">
      <div className="rounded-xl border bg-card">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-xl px-3 text-left text-[12.5px] transition-colors hover:bg-muted/50"
        >
          <ListChecks aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">Tasks</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {done} of {tasks.length}
          </span>
          {current && <span className="min-w-0 flex-1 truncate text-muted-foreground">· {current.text}</span>}
          {!current && <span className="flex-1" />}
          {current && <TaskTime task={current} now={now} running={running} />}
        </button>
        <div data-open={open || undefined} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-open:grid-rows-[1fr]">
          <ol className="min-h-0 overflow-hidden" inert={!open || undefined}>
            {tasks.map((t) => (
              <li key={t.id} className="flex h-8 items-center gap-2.5 px-3 text-[12.5px] first:border-t">
                <StateIcon state={taskState(t, running)} />
                <span className={cx("min-w-0 flex-1 truncate", t.state === "pending" && "text-muted-foreground")} dir="auto">
                  {t.text}
                </span>
                <TaskTime task={t} now={now} running={running} />
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

/** A session with nothing in it yet, or one being opened: the mark, and one line. */
function Empty({ state, title, line, action }: { state: "empty" | "loading"; title: string; line: string; action?: { label: string; run: () => void } }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 pb-10 text-center" data-testid={state === "empty" ? "session-empty" : "session-loading"}>
      <CairnMark size={56} state={state} restAfter={state === "empty" ? 3 : undefined} />
      <div>
        <p className="text-[15px] font-medium tracking-[-0.01em]">{title}</p>
        <p className="mt-1 text-[13px] text-muted-foreground">{line}</p>
      </div>
      {action && (
        <Button variant="primary" onClick={action.run} data-testid="empty-action">
          {action.label}
        </Button>
      )}
    </div>
  );
}

/** For each row index: the files changed after it (what a rewind to that point restores). */
function filesAfter(rows: readonly Row[]): string[][] {
  const out: string[][] = new Array(rows.length);
  const seen: string[] = [];
  const set = new Set<string>();
  for (let i = rows.length - 1; i >= 0; i--) {
    out[i] = seen.slice();
    const r = rows[i]!;
    if (r.kind === "tool") for (const f of r.files) if (!set.has(f.path)) {
      set.add(f.path);
      seen.push(f.path);
    }
  }
  return out;
}

export interface SessionProps {
  target: SessionTarget;
  onStarted: (sessionId: string) => void;
  onPickFolder: () => void;
  /** P11: a new session in this environment (from the composer's picker), and the editor for a new one. */
  onPickEnvironment: (environmentId: string, folder: string | null) => void;
  onNewEnvironment: () => void;
  onOpenTab: (tab: string, proofId?: string) => void;
  onConnect?: () => void;
  welcome?: ReactNode;
}

function SessionActivity({ sessionId, onOpenSession }: { sessionId: string; onOpenSession: (id: string) => void }) {
  const store = useLive();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Extract<import("@cairn/protocol").SessionOpResult, { op: "memory.activity" }> | undefined>();
  const [error, setError] = useState(false);
  const toggle = () => {
    setOpen(!open);
    if (!open) void store.op({ op: "memory.activity", sessionId }).then(setView, () => setError(true));
  };
  return <div className={cx(COLUMN, "pb-1 text-[12px]")} data-testid="session-activity">
    <button type="button" className="text-muted-foreground underline decoration-dotted" aria-expanded={open} onClick={toggle}>Current memory activity</button>
    {open && <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border p-2">
      <p className="text-muted-foreground">Current permitted sources; these may have changed since the opening request.</p>
      {error ? <p>Activity is unavailable.</p> : !view ? <p>Reading…</p> : !view.activity ? <p>Memory is off or unavailable.</p> : <>
        {view.warmSourceIds.length > 0 && <p className="mt-1 text-muted-foreground">Warm-up selected these source events as possible grounds for suggestions: {view.warmSourceIds.join(", ")}.</p>}
        {view.activity.sharedProjects.map((project) => <p key={project.projectId} className="mt-1">Shared project: {project.projectName}</p>)}
        {view.activity.sources.concat(view.activity.shared).map((source) => <p key={`${source.entityId}:${source.revision}`} className="mt-1 break-words"><span>{source.projectName ?? "This project"} · {source.kind} · {source.eventTime ?? "time unknown"} · revision {source.revision}: {source.text}</span>{" "}<button type="button" className="underline" onClick={() => onOpenSession(source.sourceSessionId)}>Source {source.sourceEventId}</button></p>)}
        {view.activity.work.concat(view.activity.sharedWork).map((item) => <p key={item.workId} className="mt-1 break-words">{item.projectName ?? "This project"} · {item.status} · {item.title} · work {item.workId} · {item.eventTime} · <button type="button" className="underline" onClick={() => onOpenSession(item.sourceSessionId)}>Source {item.sourceEventId}</button></p>)}
        {!view.activity.sources.length && !view.activity.shared.length && !view.activity.work.length && !view.activity.sharedProjects.length && <p>No current activity.</p>}
      </>}
    </div>}
  </div>;
}

/** The centre of the frame: the session's timeline, its task list and the composer, all from the live store. */
export function Session({ target, onStarted, onPickFolder, onPickEnvironment, onNewEnvironment, onOpenTab, onConnect, welcome }: SessionProps) {
  const store = useLive();
  const toast = useToast();
  const sessionId = target.kind === "session" ? target.id : undefined;
  const [openingId] = useState(() => globalThis.crypto.randomUUID());
  const openingSent = useRef(false);
  const opening = () => {
    if (openingSent.current) return {};
    openingSent.current = true;
    return { openingId };
  };
  const timeline: Timeline | undefined = sessionId ? store.timelines.get(sessionId) : undefined;
  const shutdownAt = timeline?.desktopPower?.state === "countdown" ? timeline.desktopPower.at : undefined;
  const shutdownClock = useClock(shutdownAt !== undefined);
  // Ramin, 2026-12-08: the countdown is three minutes, so no fixed placeholder: the time left is read from the deadline
  // itself at every render (15 s was once hard-coded here and would have shown a wrong number on the first frame).
  const shutdownSeconds = shutdownAt === undefined ? 0 : Math.max(0, Math.ceil((shutdownAt - (shutdownClock ?? Date.now())) / 1000));
  useEffect(() => {
    if (!sessionId || !shutdownAt || shutdownSeconds > 0) return;
    const timer = setTimeout(() => { void store.open(sessionId, true).catch(() => undefined); }, 5_500);
    return () => clearTimeout(timer);
  }, [sessionId, shutdownAt, shutdownSeconds, store]);
  // Q1 (item 26.6): three lines when the person comes back to a session that moved while they were not looking.
  const away = useAway(sessionId, timeline);
  const summary = sessionId ? store.sessions.find((s) => s.id === sessionId) : undefined;
  const running = sessionId ? store.isRunning(sessionId) : false;
  const [followup, setFollowup] = useState<{ value: string; sessionId: string; modelMessageId: string }>();
  const modelMessageId = timeline?.rows.filter((row) => row.kind === "assistant" && !row.streaming).at(-1)?.id;
  const followupRequest = useRef(0);
  const outcome = sessionId ? store.outcomes.get(sessionId) : undefined;
  const completed = !running && (outcome?.status === "done" || (!outcome && timeline?.lastTurnEnd?.reason === "stop"));
  const expectedTitle = summary?.title;
  const titleReady = useRef<Promise<void> | undefined>(undefined);
  const listed = expectedTitle !== undefined;
  useEffect(() => {
    titleReady.current = sessionId && modelMessageId && completed && expectedTitle
      ? store.suggestTitle(sessionId, modelMessageId, expectedTitle)
      : undefined;
  }, [sessionId, modelMessageId, completed, expectedTitle, store]);
  useEffect(() => {
    const request = ++followupRequest.current;
    setFollowup(undefined);
    if (!sessionId || !modelMessageId || !completed || !listed || outcome?.status !== "done") return;
    void (titleReady.current ?? Promise.resolve()).then(() => {
      if (request === followupRequest.current) return store.op({ op: "session.suggest-followup", sessionId });
      return undefined;
    }).then((result) => {
      if (request === followupRequest.current && result?.suggestion) setFollowup({ value: result.suggestion, sessionId, modelMessageId });
    }).catch(() => undefined);
    return () => { followupRequest.current++; };
  }, [sessionId, modelMessageId, completed, listed, outcome?.status, store]);
  const models = useMemo(() => mineModels(store.accounts), [store.accounts]);
  const loadHostedModels = useCallback(async (refresh: boolean) => (await store.op({ op: "upfork.models", refresh })).view, [store]);
  const modelName = useCallback((id: string) => models.find((m) => m.id === id)?.displayName ?? "a model no longer configured", [models]);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  // What the person just did is followed: sending or answering takes the transcript to its end, where it then stays.
  const scroller = useRef<HTMLDivElement | null>(null);
  const setScroller = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el;
  }, []);
  const follow = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    setLoadError(undefined);
    store.open(sessionId).catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)));
  }, [sessionId, store]);

  // A draft starts on Auto. An existing session replays its picker choice from the log.
  const draftModel = store.draft.model;
  const draftMode = store.draft.mode;
  const setDraftModel = (model: string) => store.setDraft({ model });
  const setDraftMode = (mode: Mode) => store.setDraft({ mode });
  const current = timeline ? models.find((m) => m.id === timeline.modelId) : undefined;
  const followsAuto = timeline?.autoModel ?? false;
  const modelValue = sessionId ? (followsAuto ? AUTO : (current?.ref ?? "")) : draftModel;
  const mode = (timeline?.mode ?? draftMode) as Mode;

  const currentAutoChoice = () => autoChoice(models.filter((m) => !timeline?.withdrawnModels.has(m.id)));
  const resolve = (value: string): PickModel | undefined => (value === AUTO ? currentAutoChoice()?.model : models.find((m) => m.ref === value));
  const warmModel = sessionId ? current : resolve(draftModel);
  const warmProject = target.kind === "draft" ? target.environmentId : undefined;
  const warmFolder = target.kind === "draft" ? target.folder : undefined;
  const warmed = useRef("");
  useEffect(() => {
    if (openingSent.current || !warmModel || (!sessionId && !warmProject && !warmFolder)) return;
    const key = `${sessionId ?? warmProject ?? warmFolder}:${warmModel.id}`;
    if (warmed.current === key) return;
    warmed.current = key;
    if (running) return;
    void store.op({ op: "session.memory-warm", openingId, ...(sessionId ? { sessionId } : {}), ...(warmProject ? { projectId: warmProject } : {}),
      ...(warmFolder ? { folder: warmFolder } : {}), model: { accountId: warmModel.accountId, modelKey: warmModel.modelKey } }).catch(() => undefined);
  }, [sessionId, warmProject, warmFolder, warmModel, running, store, openingId]);

  const onModel = async (value: string) => {
    if (!sessionId || !timeline) {
      setDraftModel(value);
      return;
    }
    if (running) {
      toast("The model can be switched when this turn ends.");
      return;
    }
    try {
      if (value === AUTO) {
        const choice = currentAutoChoice();
        if (choice) {
          await store.op({ op: "model", sessionId, model: { accountId: choice.model.accountId, modelKey: choice.model.modelKey }, by: "auto", reason: choice.reason });
          setDraftModel(AUTO);
        }
      } else {
        const m = models.find((x) => x.ref === value);
        if (!m) return;
        await store.op({ op: "model", sessionId, model: { accountId: m.accountId, modelKey: m.modelKey }, by: "user", reason: "Switched by the person." });
        setDraftModel(value);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    }
  };

  const chooseReplacement = useCallback((value: string): void => {
    const selected = models.find((m) => m.ref === value);
    if (!sessionId || !selected) return;
    void store.op({ op: "model", sessionId, model: { accountId: selected.accountId, modelKey: selected.modelKey }, by: "user", reason: "Switched by the person." }).then(() => {
      store.setDraft({ model: value });
      if (running) toast("Cairn will switch models before the next step.");
    }).catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: "danger" }));
  }, [models, running, sessionId, store, toast]);

  const onMode = async (next: Mode) => {
    if (!sessionId) {
      setDraftMode(next);
      return;
    }
    try {
      await store.setMode(sessionId, next);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    }
  };

  const onSend: ComposerProps["onSend"] = async (text, attachments) => {
    const message = { text, ...(attachments.length ? { attachments } : {}) };
    if (!sessionId) {
      const folder = target.kind === "draft" ? target.folder : null;
      const environmentId = target.kind === "draft" ? target.environmentId : undefined;
      const model = resolve(draftModel);
      if ((!folder && !environmentId) || !model) throw new Error("Choose a project and model before sending.");
      const id = await store.run({ action: "start", title: "New session", autoTitle: true, model: { accountId: model.accountId, modelKey: model.modelKey }, folders: environmentId ? [] : [folder!], ...(environmentId ? { environmentId } : {}), mode: draftMode, autoModel: draftModel === AUTO, ...opening(), ...message });
      onStarted(id);
      return;
    }
    // Ramin, 2026-12-08 (0.1.6): it used to refuse here ("Continue it first") with no way to send at all. The core now
    // adds the message to the turn Cairn left open and finishes that work, so the words are never lost.
    if (followsAuto && timeline) {
      const choice = currentAutoChoice();
      if (choice && choice.model.id !== timeline.modelId) await store.op({ op: "model", sessionId, model: { accountId: choice.model.accountId, modelKey: choice.model.modelKey }, by: "auto", reason: choice.reason });
    }
    follow();
    await store.run({ action: "send", sessionId, ...opening(), ...message });
  };

  const onAnswer = useCallback(
    (text: string) => {
      if (!sessionId) return;
      follow();
      store.run({ action: "answer", sessionId, text }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
    },
    [sessionId, store, toast],
  );

  // ─── The timeline ───
  const allRows = timeline?.rows;
  const rows = useMemo(() => allRows?.filter((row) => !isActivityRow(row) && !(row.kind === "ask" && !row.answered)) ?? [], [allRows]);
  const userMessages = useMemo(() => {
    const messages: { index: number; id: string; text: string; reply?: string }[] = [];
    rows.forEach((row, index) => {
      if (row.kind === "user") messages.push({ index, id: row.id, text: row.text });
      if (row.kind === "assistant" && !row.learning && row.text.trim()) {
        const message = messages.at(-1);
        if (message) message.reply = row.text;
      }
    });
    return messages;
  }, [rows]);
  const [activeMessageId, setActiveMessageId] = useState<string>();
  const [jumpTo, setJumpTo] = useState<{ index: number }>();
  useEffect(() => { setJumpTo(undefined); setActiveMessageId(undefined); }, [sessionId]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || userMessages.length === 0) return;
    const syncActive = () => {
      const articles = [...el.querySelectorAll<HTMLElement>('[role="article"][data-index]')];
      const top = el.getBoundingClientRect().top;
      const firstVisible = articles.find((article) => article.getBoundingClientRect().bottom > top + 8);
      const visibleIndex = Number(firstVisible?.dataset["index"] ?? 0);
      const current = userMessages.findLast((message) => message.index <= visibleIndex) ?? userMessages[0];
      if (current) setActiveMessageId(current.id);
    };
    syncActive();
    el.addEventListener("scroll", syncActive, { passive: true });
    const observer = new MutationObserver(syncActive);
    observer.observe(el, { childList: true, subtree: true });
    return () => { el.removeEventListener("scroll", syncActive); observer.disconnect(); };
  }, [rows, userMessages]);
  const openAsks = allRows?.filter((row) => row.kind === "ask" && !row.answered) ?? [];
  const legacyQuestion = running ? allRows?.find((row) => row.kind === "tool" && row.callId === timeline?.waiting?.callId && row.question && !row.offer && !openAsks.some((ask) => ask.kind === "ask" && ask.callId === row.callId)) : undefined;
  const activity = turnActivity(timeline, running);
  const folders = timeline?.folders ?? EMPTY;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = useCallback((id: string) => {
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const canRewind = !!timeline && !running && !timeline.openTurn;
  const after = useMemo(() => filesAfter(rows), [rows]);
  const [rewindAsk, setRewindAsk] = useState<{ toSeq: number; files: string[] } | undefined>(undefined);
  const loadDiff = useCallback((callId: string) => store.diff(sessionId ?? "", callId), [store, sessionId]);
  const loadOutput = useCallback((callId: string) => store.output(sessionId ?? "", callId), [store, sessionId]);
  const waitingCall = timeline?.waiting?.callId;
  const lessonList = timeline?.lessons;
  const lessons = useMemo(() => [...new Set((lessonList ?? []).map((l) => l.lessonNumber))], [lessonList]);

  // SP2: "Run the checks now" on the session's latest card, when it is not working.
  const lastCard = timeline?.cards.at(-1)?.id;
  const runChecks = useCallback(() => {
    if (!sessionId) return;
    store.run({ action: "checks", sessionId }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
  }, [store, sessionId, toast]);
  const renderRow = useCallback(
    (i: number) => {
      const row = rows[i]!;
      const files = after[i] ?? [];
      const rewindable = canRewind && files.length > 0 && (row.kind === "user" || row.kind === "tool");
      return (
        <TimelineRow
          row={row}
          sessionId={sessionId ?? ""}
          open={open.has(row.id)}
          onToggle={() => toggle(row.id)}
          onRewind={rewindable ? () => setRewindAsk({ toSeq: row.lastSeq, files }) : undefined}
          onAnswer={onAnswer}
          loadDiff={loadDiff}
          loadOutput={loadOutput}
          modelName={modelName}
          models={row.kind === "notice" && row.icon === "fallback" ? models : undefined}
          onChooseModel={row.kind === "notice" && row.icon === "fallback" ? chooseReplacement : undefined}
          waiting={((row.kind === "tool" || row.kind === "contract") && row.callId === waitingCall && (running || (row.kind === "tool" && !!row.offer))) || (row.kind === "held" && running) || (row.kind === "assumption" && running) || (row.kind === "ask" && running && !!timeline?.stoppedFor)}
          onRunChecks={row.kind === "proof" && !running && row.id === lastCard ? runChecks : undefined}
          folders={folders}
          onOpenTab={onOpenTab}
          lessons={lessons}
          onOpenSession={onStarted}
        />
      );
    },
    [rows, timeline, after, canRewind, open, toggle, onAnswer, loadDiff, loadOutput, modelName, waitingCall, running, sessionId, folders, onOpenTab, lessons, onStarted, lastCard, runChecks, models, chooseReplacement],
  );
  const rowKey = useCallback((i: number) => rows[i]?.id ?? String(i), [rows]);

  const doRewind = async () => {
    const ask = rewindAsk;
    setRewindAsk(undefined);
    if (!ask || !sessionId) return;
    try {
      const r = await store.op({ op: "rewind", sessionId, toSeq: ask.toSeq });
      const n = r.restored.length + r.deleted.length;
      if (r.skipped.length > 0) toast(`Rewound ${n} file${n === 1 ? "" : "s"}; ${r.skipped.length} could not be restored: ${r.skipped.map((s) => s.path).join(", ")}`, { tone: "danger" });
      else toast(`Rewound ${n} file${n === 1 ? "" : "s"} to that point.`, { tone: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    }
  };

  // P11: a draft in an environment works in its folders; a session in a worktree has its checks from the person's folder.
  const draftEnv = target.kind === "draft" && target.environmentId ? store.environments.find((e) => e.id === target.environmentId) : undefined;
  const folder = target.kind === "draft" ? (target.folder ?? draftEnv?.folders[0]?.path ?? null) : (summary?.sources?.[0] ?? summary?.folders[0] ?? timeline?.folders[0] ?? null);
  const folderLabel = sessionId ? (summary?.environmentName ?? (folder ? folderName(folder) : "This computer")) : draftEnv ? draftEnv.name : folder ? folderName(folder) : "";
  useEffect(() => {
    if (target.kind === "draft" && !store.environmentsLoaded) store.refreshEnvironments().catch(() => undefined);
  }, [target.kind, store]);
  const environmentPicker =
    target.kind === "draft" ? (
      <Picker
        label="Environment"
        testId="folder-picker"
        value={target.environmentId ?? store.environments.find((e) => e.folders.length === 1 && target.folder !== null && e.folders[0]!.path.toLowerCase() === target.folder.toLowerCase())?.id ?? ""}
        onChange={(id) => {
          if (id === "__open") onPickFolder();
          else if (id === "__new") onNewEnvironment();
          else onPickEnvironment(id, store.environments.find((e) => e.id === id)?.folders[0]?.path ?? null);
        }}
        searchPlaceholder="Search environments"
        width={360}
        options={[
          ...store.environments
            .filter((e) => e.folders.length > 0)
            .map((e) => ({
              id: e.id,
              label: e.name,
              hint: e.folders.map((f) => folderName(f.path)).join(", ") + (e.folders.some((f) => f.worktree) ? " · a worktree per session" : ""),
              keywords: e.folders.map((f) => f.path).join(" "),
              group: "Environments",
              icon: <FolderGit2 aria-hidden className="size-4" />,
              testId: "environment-option",
            })),
          { id: "__open", label: "Open a folder…", group: "More", icon: <FolderOpen aria-hidden className="size-4" />, testId: "environment-open-folder" },
          { id: "__new", label: "New environment…", hint: "Several folders, worktrees, variables", group: "More", icon: <Plus aria-hidden className="size-4" />, testId: "environment-option-new" },
        ]}
        trigger={<TriggerLabel icon={folder ? <FolderGit2 aria-hidden className="size-3.5" /> : <FolderOpen aria-hidden className="size-3.5" />}>{folder ? folderLabel : "Choose where to work…"}</TriggerLabel>}
        triggerClassName={cx(PICKER_TRIGGER, "min-w-[4.5rem] shrink")}
      />
    ) : undefined;
  const context = sessionId ? store.contexts.get(sessionId) : undefined;
  const pinnedMessages = new Set(context?.items.filter((item) => item.pinned).map((item) => item.id));
  const checks = folder ? store.checks.get(folder) : undefined;
  useEffect(() => {
    if (folder && !store.checks.has(folder)) store.loadChecks(folder).catch(() => undefined);
  }, [folder, store]);
  const timingSuggestionSeq = timeline?.timingSuggestionSeq ?? 0;
  useEffect(() => {
    if (folder && timingSuggestionSeq) void store.loadChecks(folder).catch(() => undefined);
  }, [folder, store, timingSuggestionSeq]);
  const confirmed = checks?.confirmed ?? [];
  const doneKinds = timeline?.done ? timeline.done.checks.map((c) => c.kind) : confirmed.map((c) => c.kind);
  const done =
    sessionId && confirmed.length > 0
      ? {
          confirmed,
          kinds: doneKinds,
          onChange: (kinds: CheckKind[]) => {
            store.op({ op: "done", sessionId, kinds }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
          },
          contractWait: store.contractWait,
          onContractWait: (on: boolean) => {
            store.setPrefs({ contractWait: on }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
            toast(on ? "Each task's criteria now wait for your confirmation before work starts." : "Criteria wait for you only when Cairn's rule says so (a large task, or plan mode).");
          },
          checkerAlways: store.checkerAlways,
          onCheckerAlways: (on: boolean) => {
            store.setPrefs({ checkerAlways: on }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
            toast(on ? "Every task with criteria is now checked by a separate checker too." : "A separate checker judges large tasks only, as Cairn's rule says.");
          },
        }
      : undefined;

  // P13: the architecture gate's card, when this session's write was turned away and the project is still undecided.
  const gate = useArchitectureGate(sessionId, timeline?.architecture.required ?? false, timeline?.architecture.resolved ?? false);
  const showGate = sessionId !== undefined && timeline?.architecture.required === true && !timeline.architecture.resolved && gate?.gated === true;

  let body;
  if (loadError) body = <Empty state="empty" title="This session could not be opened" line={`${loadError.replace(/\.?$/, ".")} Its log is kept and nothing was changed. Try again, or open another session.`} />;
  else if (sessionId && !timeline) body = <Empty state="loading" title="Opening the session" line="Reading its log." />;
  else if (rows.length === 0 && target.kind === "draft" && !target.folder)
    body = welcome ?? <Empty state="empty" title="Open a folder to start" line="Cairn works inside the folder you open, and only there." action={{ label: "Open a folder…", run: onPickFolder }} />;
  else if (rows.length === 0 && target.kind === "draft" && store.ready && !store.accounts.some((account) => account.hasKey) && onConnect)
    body = <Empty state="empty" title="Connect a model to start" line="Add a provider key, then describe your first task below." action={{ label: "Manage model accounts", run: onConnect }} />;
  else if (rows.length === 0) body = <Empty state="empty" title="Nothing here yet" line="Describe a task below to start." />;
  else body = <div className="relative flex min-h-0 min-w-0 flex-1">
    <Transcript count={rows.length} renderRow={renderRow} rowKey={rowKey} label="Transcript" scrollerRef={setScroller} jumpTo={jumpTo} className="fade-bottom min-w-0 flex-1 pb-4 pl-8 [--fade:20px]" />
    {userMessages.length > 0 && <aside className="absolute inset-y-3 left-1 z-10 flex w-6 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden py-1" aria-label="Your messages">
      {userMessages.map((message, ordinal) => <Tooltip key={message.id} placement="right" delay={180} className="w-72 max-w-[calc(100vw-4rem)]" content={<div className="space-y-2">
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">You</p>
            {pinnedMessages.has(message.id) && <Bookmark aria-label="Pinned in context" role="img" className="size-3.5 text-info" />}
          </div>
          <p dir="auto" className="line-clamp-4 whitespace-pre-wrap text-start text-xs">{message.text || "Attachment"}</p>
        </div>
        {message.reply && <div className="border-t pt-2"><p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Reply</p><p dir="auto" className="line-clamp-3 whitespace-pre-wrap text-start text-xs">{message.reply}</p></div>}
      </div>}>
        <button type="button" aria-label={`Jump to message ${ordinal + 1}: ${message.text.slice(0, 100) || "Attachment"}`} aria-current={activeMessageId === message.id ? "location" : undefined}
          onClick={() => setJumpTo({ index: message.index })}
          className={cx("flex h-4 w-6 shrink-0 items-center justify-start rounded px-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring", activeMessageId === message.id && "text-info")}>
          <span className={cx("h-0.5 rounded-full bg-current", activeMessageId === message.id ? "w-4" : "w-2 opacity-60")} />
        </button>
      </Tooltip>)}
    </aside>}
  </div>;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="session" data-session={sessionId ?? "draft"}>
      <div className="flex min-h-0 flex-1 flex-col" data-region="transcript">
        {body}
      </div>
      {away.summary && (
        <div className={cx(COLUMN, "pb-2")}>
          <AwayCard summary={away.summary} onDismiss={away.dismiss} />
        </div>
      )}
      {timeline && <TaskStrip tasks={timeline.tasks} running={running} />}
      {/* P14: a worker's line back to its leader; the leader's standing permission while it is in force (D-P14-01). */}
      {timeline?.parentSessionId && (
        <div className={cx(COLUMN, "pb-2")}>
          <ParentLine title={store.sessions.find((s) => s.id === timeline.parentSessionId)?.title} onOpen={() => onStarted(timeline.parentSessionId!)} />
        </div>
      )}
      {/* P14b: waiting, not stopped: for the connection, a different network or a sign-in. */}
      {sessionId && running && timeline?.connection?.reason === "sign_in" && (
        <div className={cx(COLUMN, "pb-2")}>
          <WaitingBanner connection={timeline.connection} />
        </div>
      )}
      {!running && (
        <div className={cx(COLUMN, "empty:hidden pb-2")}>
          <SignInEndsSoonLive />
        </div>
      )}
      {sessionId && timeline?.standing?.state === "granted" && (
        <div className={cx(COLUMN, "pb-2")}>
          <StandingBanner
            sessionId={sessionId}
            permission={timeline.standing}
            onRevoke={() => {
              store
                .op({ op: "orchestra.revoke", sessionId })
                .then(() => toast("Standing permission taken back. Running workers go on; the next worker asks first."))
                .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
            }}
          />
        </div>
      )}
      {showGate && sessionId && (
        <div className={cx(COLUMN, "pb-2")}>
          <ArchitectureCard sessionId={sessionId} running={running} />
        </div>
      )}
      {/* Asked once per environment, and only when there is something to confirm (the home page says when there is not). */}
      {folder && checks && checks.confirmed === null && checks.detected.length > 0 && (
        <div className={cx(COLUMN, "pb-2")}>
          <ChecksCard folder={folder} />
        </div>
      )}
      {folder && !!checks?.timingSuggestions?.length && <div className={cx(COLUMN, "pb-2")}><TimingSuggestionCards folder={folder} suggestions={checks.timingSuggestions} /></div>}
      {sessionId && <SessionActivity sessionId={sessionId} onOpenSession={onStarted} />}
      <TurnActivity activity={activity} onOutput={() => onOpenTab("output")} />
      {sessionId && timeline?.desktopPower && timeline.desktopPower.state !== "cancelled" && (
        <div className={cx(COLUMN, "pb-2")}>
          <div className="flex items-center justify-between gap-2 rounded-lg bg-accent px-3 py-1 text-[13px]" data-testid="desktop-power">
            <span role="status">{{
              waiting: "Shutdown scheduled after this task succeeds.",
              countdown: shutdownSeconds > 0 ? `Shutdown in ${formatDuration(shutdownSeconds * 1000)}. Save any open work.` : "Waiting for Windows to confirm shutdown.",
              requested: "Windows received the shutdown request.",
              failed: "Windows shutdown could not be started.",
            }[timeline.desktopPower.state]}</span>
            {(timeline.desktopPower.state === "waiting" || timeline.desktopPower.state === "countdown") && (
              <Button size="sm" variant="ghost" onClick={() => {
                void store.op({ op: "desktop.shutdown.cancel", sessionId }).then(async ({ cancelled }) => {
                  if (cancelled) await store.open(sessionId, true);
                  else toast("No active Cairn shutdown can be cancelled.");
                }).catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: "danger" }));
              }}>Cancel shutdown</Button>
            )}
          </div>
        </div>
      )}
      {(openAsks.length > 0 || legacyQuestion) && sessionId && (
        <div data-testid="composer-decisions" className={cx(COLUMN, "space-y-2 py-1 mb-2")} role="region" aria-label="Questions awaiting answers">
          {openAsks.slice(-1).map((row) => row.kind === "ask" && <AskCard key={`${sessionId}:${row.id}`} row={row} sessionId={sessionId} stopped={!!timeline?.stoppedFor} />)}
          {openAsks.length > 1 && <details className="space-y-2">
            <summary className="cursor-pointer text-[12px] text-muted-foreground">Earlier questions ({openAsks.length - 1})</summary>
            <div className="max-h-[min(26vh,13rem)] overflow-y-auto overscroll-contain">
              {openAsks.slice(0, -1).map((row) => row.kind === "ask" && <AskCard key={`${sessionId}:${row.id}`} row={row} sessionId={sessionId} stopped={!!timeline?.stoppedFor} />)}
            </div>
          </details>}
          {legacyQuestion?.kind === "tool" && legacyQuestion.question && (
            <QuestionCard key={`${sessionId}:${legacyQuestion.id}`} question={legacyQuestion.question.question} options={legacyQuestion.question.options}
              onAnswer={async (text) => { follow(); await store.run({ action: "answer", sessionId, text }); }} />
          )}
        </div>
      )}
      <div data-region="composer">
        <Composer
          sessionId={sessionId}
          timeline={timeline}
          running={running}
          folder={folder}
          folderLabel={folderLabel}
          onPickFolder={target.kind === "draft" ? onPickFolder : undefined}
          environmentPicker={environmentPicker}
          models={models}
          loadHostedModels={loadHostedModels}
          voiceAgents={summary && store.sessions.filter(item =>
            item.id === summary.id || item.id === summary.parentSessionId || item.parentSessionId === summary.id)}
          onVoiceAgent={onStarted}
          voiceOffline={!store.ready || !!store.error || !!timeline?.gap || !!timeline?.connection || (!!sessionId && (!timeline || !summary))}
          voiceOp={store.op.bind(store)}
          hostedAccountKey={`${store.upforkAccount?.state ?? "unknown"}/${store.upforkAccount?.signedInAt ?? ""}/${store.upforkAccount?.email ?? ""}`}
          accountsLoaded={store.accountsLoaded}
          favourites={store.favourites}
          onReasoning={(modelId, choice) => void store.op({ op: "model.reasoning", modelId, choice }).then(() => store.refreshAccounts())}
          onFavourites={(ids) => void store.setFavourites(ids)}
          modelValue={modelValue}
          onModel={(v) => void onModel(v)}
          mode={mode}
          onMode={(m) => void onMode(m)}
          context={context}
          onOpenContext={() => onOpenTab("context")}
          onSend={onSend}
          followup={followupForTurn(followup, sessionId, modelMessageId)}
          onRefine={async (text) => {
            const model = (sessionId ? (followsAuto ? currentAutoChoice()?.model : undefined) ?? models.find((item) => item.id === timeline?.modelId) : resolve(draftModel));
            if (!model) return undefined;
            const result = await store.op({ op: "prompt.refine", original: text, model: { accountId: model.accountId, modelKey: model.modelKey } });
            return result.op === "prompt.refine" ? result.proposal ?? undefined : undefined;
          }}
          effectiveModel={sessionId ? (followsAuto ? currentAutoChoice()?.model : undefined) ?? models.find((model) => model.id === timeline?.modelId) : resolve(draftModel)}
          onStop={() => sessionId && void store.cancel(sessionId)}
          onContinue={sessionId && !running ? () => void store.run({ action: "continue", sessionId, ...opening() }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" })) : undefined}
          modelName={modelName}
          onQueue={sessionId ? (text, when) => void store.op({ op: "queue.add", sessionId, text, ...(when !== "after" ? { when } : {}) }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" })) : undefined}
          onQueueChange={sessionId ? (queueId, change) => void store.op({ op: "queue.change", sessionId, queueId, ...change }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" })) : undefined}
          onUnqueue={sessionId ? (queueId) => void store.op({ op: "queue.remove", sessionId, queueId }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" })) : undefined}
          done={done}
          learning={store.learning}
          orchestra={store.orchestra}
          onOrchestra={(v) => {
            store.setPrefs({ orchestra: v }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
          }}
          onLearning={(on) => {
            store.setPrefs({ learning: on }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
            toast(on ? "Learning mode is on: after each task the model explains what it did and why." : "Learning mode is off.");
          }}
        />
      </div>
      <Dialog
        open={rewindAsk !== undefined}
        onClose={() => setRewindAsk(undefined)}
        title="Rewind the files to this point?"
        description="Files changed after this step go back to exactly how they were then, from Cairn's backups. The conversation stays, and the model is told."
        testId="rewind-dialog"
        actions={
          <>
            <Button onClick={() => setRewindAsk(undefined)}>Cancel</Button>
            <Button variant="primary" onClick={() => void doRewind()} data-testid="rewind-confirm">
              Rewind files
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] font-medium text-muted-foreground">{rewindAsk?.files.length === 1 ? "1 file" : `${rewindAsk?.files.length ?? 0} files`}</p>
        <ul className="mt-1.5 flex max-h-48 flex-col gap-0.5 overflow-y-auto font-mono text-[12px]">
          {rewindAsk?.files.map((f) => (
            <li key={f} className="truncate" title={f}>
              {f}
            </li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
