/**
 * Two pages beside the session (P8): a project's home page (brief §6.2: checks, branch, open work, recent sessions)
 * and the overnight board (principle 6: everything working, waiting, queued and finished, in one place, with the
 * work-ended notification's switch). Both are read from the core; rows open their session wherever they are clicked.
 */
import { Activity, BadgeCheck, BadgeX, Bell, BellOff, CircleHelp, CirclePause, FolderGit2, Gauge, GitBranch, ListChecks, Plus } from "lucide-react";
import { TimingSuggestionCards } from "./TimingSuggestions";
import { useEffect, useState, type ReactNode } from "react";
import type { HomeView, SessionState, SessionSummary } from "@cairn/protocol";
import { CHECK_NAMES, formatDuration } from "../lib/timeline";
import { useLive } from "../live/store";
import { Badge, Button, StateIcon } from "../ui/controls";
import { useToast } from "../ui/dialog";
import { cx } from "../ui/presence";
import { ChecksCard } from "./ChecksCard";
import { when } from "./Sidebar";
import { HomeGit } from "./Git";
import { HomeArchitecture } from "./Architecture";
import { blockDirection, persianLetters } from "../lib/bidi";
import { LoadError } from "../ui/notice";

const STATE_WORDS: Record<SessionState, string> = {
  new: "New",
  running: "Working",
  waiting: "Waiting for you",
  interrupted: "Did not finish",
  done: "Done",
  stopped: "Stopped at a limit",
  failed: "Not done",
  cancelled: "Stopped",
};

function Verdict({ s }: { s: SessionSummary }) {
  if (s.verdict === "done") return <Badge tone="success">Proof: done</Badge>;
  if (s.verdict === "failed") return <Badge tone="danger">Proof: not done</Badge>;
  if (s.verdict === "not_verified") return <Badge tone="warning">Not verified</Badge>;
  return null;
}

/** A session as a row: clickable anywhere (house rule). */
function SessionLine({ s, onOpen, showEnv = false }: { s: SessionSummary; onOpen: (id: string) => void; showEnv?: boolean }) {
  const state = s.state === "running" ? "running" : s.state === "done" ? "done" : s.state === "failed" ? "failed" : s.state === "waiting" || s.state === "interrupted" || s.state === "stopped" ? "unfinished" : "waiting";
  return (
    <li>
      <button type="button" onClick={() => onOpen(s.id)} data-testid="page-session-row" data-session={s.id} data-state={s.state} className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-muted/60">
        <StateIcon state={state} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium" dir={blockDirection(s.title)}>
            {persianLetters(s.title)}
          </span>
          <span className="block truncate text-[12px] text-muted-foreground">
            {STATE_WORDS[s.state]}
            {showEnv ? ` · ${s.environmentName}` : ""}
            {s.lastTurnMs !== undefined ? ` · last turn ${formatDuration(s.lastTurnMs)}` : ""}
            {(s.queued ?? 0) > 0 ? ` · ${s.queued} queued` : ""}
          </span>
        </span>
        <Verdict s={s} />
        <span className="w-16 shrink-0 text-right text-[11.5px] text-muted-foreground">{when(s.updatedAt)}</span>
      </button>
    </li>
  );
}

function Section({ title, icon, count, children, testId }: { title: string; icon: ReactNode; count?: number; children: ReactNode; testId?: string }) {
  return (
    <section className="rounded-xl border bg-card shadow-xs" data-testid={testId}>
      <h3 className="flex h-10 items-center gap-2 border-b px-3.5 text-[13px] font-medium">
        <span className="text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count !== undefined && <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{count}</span>}
      </h3>
      <div className="p-1.5">{children}</div>
    </section>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="px-2 py-2 text-[12.5px] text-muted-foreground">{children}</p>;
}

const OPEN_STATES = new Set<SessionState>(["running", "waiting", "interrupted", "stopped", "failed"]);

/** A project's home page: its checks with their latest results, its branch, its open work, its recent sessions. */
export function HomePage({ environmentId, onOpenSession, onNewIn }: { environmentId: string; onOpenSession: (id: string) => void; onNewIn: (folder: string) => void }) {
  const store = useLive();
  const [home, setHome] = useState<{ home: HomeView; sessions: SessionSummary[] } | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const folder = home?.home.folders[0];
  const confirmedAt = folder ? store.checks.get(folder)?.confirmedAt : undefined;
  useEffect(() => {
    let active = true;
    void store.op({ op: "home", environmentId }).then(
      (r) => {
        if (!active) return;
        setFailed(false);
        setHome({ home: r.home, sessions: r.sessions });
        if (r.home.folders[0]) store.checks.set(r.home.folders[0], r.home.checks);
      },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
    // Read again when the session list changes (a run ended, a card was written) or the checks were confirmed.
  }, [environmentId, store, store.sessions, confirmedAt, attempt]);
  const reload = () => { setFailed(false); setAttempt((value) => value + 1); };
  const loadError = failed && (
    <LoadError message={home ? "Cairn couldn’t refresh this project. Showing the last loaded details." : "Cairn couldn’t open the project overview."} retry={reload} />
  );
  if (!home) return <div className="mx-auto max-w-[46rem] px-6 py-6">{loadError || <p role="status" className="text-[12.5px] text-muted-foreground">Reading the project…</p>}</div>;
  const h = home.home;
  const checks = (folder ? store.checks.get(folder) : undefined) ?? h.checks;
  const sessions = [...home.sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const open = sessions.filter((s) => OPEN_STATES.has(s.state) || (s.queued ?? 0) > 0);
  const last = new Map(h.lastResults.map((r) => [r.kind, r]));
  return (
    <div className="h-full overflow-y-auto" data-testid="home-page">
      <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-6 py-6">
        {loadError}
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs">
            <FolderGit2 aria-hidden className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-left text-[17px] font-semibold tracking-[-0.015em]" dir={blockDirection(h.name)}>{persianLetters(h.name)}</h2>
            <p className="truncate font-mono text-[12px] text-muted-foreground" title={h.folders.join(", ")}>
              {h.folders.join(", ")}
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-[12.5px] text-muted-foreground" data-testid="home-branch">
              <GitBranch aria-hidden className="size-3.5" />
              {h.branch ?? "Not a git repository"}
            </p>
            <HomeGit environmentId={environmentId} />
            <HomeArchitecture record={h.architecture} />
          </div>
          {folder && (
            <Button variant="primary" onClick={() => onNewIn(folder)}>
              <Plus aria-hidden className="size-3.5" />
              New session here
            </Button>
          )}
        </div>

        {folder && (checks.confirmed === null || editing) ? (
          <ChecksCard folder={folder} force={editing} onDone={() => setEditing(false)} />
        ) : (
          <Section title="Checks" icon={<ListChecks aria-hidden className="size-4" />} testId="home-checks">
            {checks.confirmed && checks.confirmed.length === 0 && <Quiet>You confirmed no checks for this project: tasks here end unverified.</Quiet>}
            <ul className="flex flex-col">
              {(checks.confirmed ?? []).map((c) => {
                const r = last.get(c.kind);
                return (
                  <li key={c.kind} className="flex min-h-10 min-w-0 items-center gap-3 px-2 text-[12.5px]">
                    <StateIcon state={!r ? "waiting" : r.stopped ? "unfinished" : r.ok ? "done" : "failed"} />
                    <span className="w-20 shrink-0 font-medium">{CHECK_NAMES[c.kind]}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground" title={c.command}>
                      {c.command}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{!r ? "Not run yet" : r.stopped ? "Stopped" : `${r.ok ? "Passed" : "Failed"} ${when(r.at)}`}</span>
                    {/* SP2: the person's own mark: held when the machine is not ready for it, asked once. Off by default. */}
                    {folder && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={c.timingSensitive === true}
                        title={c.timingSensitive ? "Timing-sensitive: on battery or a busy machine Cairn holds it and asks you first. Turn off" : "Mark timing-sensitive: on battery or a busy machine Cairn holds it and asks you first"}
                        data-testid={`timing-${c.kind}`}
                        onClick={() => store.markCheck(folder, c.kind, !c.timingSensitive).catch(() => undefined)}
                        className={cx("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11.5px] transition-colors", c.timingSensitive ? "border-warning/40 bg-warning-soft text-warning" : "border-input text-muted-foreground hover:bg-accent")}
                      >
                        <Gauge aria-hidden className="size-3" />
                        Timing-sensitive
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {folder && !!checks.timingSuggestions?.length && <TimingSuggestionCards folder={folder} suggestions={checks.timingSuggestions} />}
            <div className="flex justify-end px-1.5 pt-1 pb-0.5">
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)} data-testid="home-edit-checks">
                Change checks
              </Button>
            </div>
          </Section>
        )}

        <Section title="Open work" icon={<CircleHelp aria-hidden className="size-4" />} count={open.length} testId="home-open">
          {open.length === 0 ? <Quiet>Nothing open: every session here finished.</Quiet> : <ul className="flex flex-col">{open.map((s) => <SessionLine key={s.id} s={s} onOpen={onOpenSession} />)}</ul>}
        </Section>

        <Section title="Recent sessions" icon={<BadgeCheck aria-hidden className="size-4" />} count={sessions.length} testId="home-recent">
          {sessions.length === 0 ? <Quiet>No sessions in this project yet.</Quiet> : <ul className="flex flex-col">{sessions.slice(0, 8).map((s) => <SessionLine key={s.id} s={s} onOpen={onOpenSession} />)}</ul>}
        </Section>
      </div>
    </div>
  );
}

/** The overnight board (principle 6): what works, waits, is queued or finished, across every project. */
export function BoardPage({ onOpenSession }: { onOpenSession: (id: string) => void }) {
  const store = useLive();
  const toast = useToast();
  const all = [...store.sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const groups: { id: string; title: string; icon: ReactNode; rows: SessionSummary[]; empty: string }[] = [
    { id: "working", title: "Working now", icon: <Activity aria-hidden className="size-4 text-info" />, rows: all.filter((s) => s.state === "running"), empty: "Nothing is working now." },
    { id: "waiting", title: "Waiting for you", icon: <CirclePause aria-hidden className="size-4 text-warning" />, rows: all.filter((s) => s.state === "waiting" || s.state === "interrupted" || s.state === "stopped"), empty: "Nothing waits on you." },
    { id: "queued", title: "Queued", icon: <ListChecks aria-hidden className="size-4" />, rows: all.filter((s) => (s.queued ?? 0) > 0), empty: "No queued messages." },
    { id: "done", title: "Finished and proven", icon: <BadgeCheck aria-hidden className="size-4 text-success" />, rows: all.filter((s) => s.state === "done" && s.verdict === "done"), empty: "No task finished with a passing proof yet." },
    { id: "failed", title: "Finished, not done", icon: <BadgeX aria-hidden className="size-4 text-danger" />, rows: all.filter((s) => s.state === "failed" || s.verdict === "failed"), empty: "No task ended with failing checks." },
    { id: "unverified", title: "Finished, not verified", icon: <CircleHelp aria-hidden className="size-4 text-warning" />, rows: all.filter((s) => s.state === "done" && s.verdict !== "done" && s.verdict !== "failed"), empty: "Every finished task here was verified." },
  ];
  const counts = groups.slice(0, 3).map((g) => `${g.rows.length} ${g.title.toLowerCase()}`).join(" · ");
  return (
    <div className="h-full overflow-y-auto" data-testid="board-page">
      <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-6 py-6">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Overnight board</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">{counts}. Leave work running or queued; this board and a notification tell you how it ended.</p>
          </div>
          <Button
            variant="secondary"
            aria-pressed={store.notify}
            data-testid="notify-toggle"
            onClick={() => store.setPrefs({ notify: !store.notify }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }))}
          >
            {store.notify ? <Bell aria-hidden className="size-3.5" /> : <BellOff aria-hidden className="size-3.5" />}
            {store.notify ? "Notify me when work ends" : "Notifications off"}
          </Button>
        </div>
        {groups.map((g) => (
          <Section key={g.id} title={g.title} icon={g.icon} count={g.rows.length} testId={`board-${g.id}`}>
            {g.rows.length === 0 ? <Quiet>{g.empty}</Quiet> : <ul className="flex flex-col">{g.rows.map((s) => <SessionLine key={s.id} s={s} onOpen={onOpenSession} showEnv />)}</ul>}
          </Section>
        ))}
      </div>
    </div>
  );
}

