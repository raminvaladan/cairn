import { Boxes, Brain, ChevronDown, Inbox, Map as MapIcon, Plug, Sparkles, FolderGit2, House, Moon, Pin, Plus, Search, Settings, X } from "lucide-react";
import { useDecisions, waitingCount } from "./Decisions";
import { useMemo, useState } from "react";
import type { SessionState, SessionSummary } from "@cairn/protocol";
import { IconButton, Kbd } from "../ui/controls";
import { cx } from "../ui/presence";
import { ConnectionRow, CoreStatusRow } from "./CoreStatus";

/** UpFork's side-menu row (frontend/src/components/sidebar/sidebar-parts.tsx): icon and label on a soft pill when current. */
const ROW = "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] font-medium tracking-[-0.01em] transition-colors duration-150";

const STATE_WORDS: Record<SessionState, string> = {
  new: "New",
  running: "Working",
  waiting: "Waiting for you",
  interrupted: "Did not finish",
  done: "Done",
  stopped: "Stopped at a limit",
  failed: "Stopped on an error",
  cancelled: "Stopped",
};

function SessionDot({ state }: { state: SessionState }) {
  const label = STATE_WORDS[state];
  if (state === "running") return <span role="img" aria-label={label} className="size-1.5 shrink-0 animate-pulse-soft rounded-full bg-info motion-reduce:animate-none" />;
  if (state === "waiting") return <span role="img" aria-label={label} className="size-1.5 shrink-0 rounded-full bg-warning" />;
  if (state === "failed") return <span role="img" aria-label={label} className="size-1.5 shrink-0 rounded-full bg-danger" />;
  if (state === "interrupted" || state === "stopped") return <span role="img" aria-label={label} className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />;
  return <span aria-hidden className="size-1.5 shrink-0" />;
}

/** "now", "5m", "3h", "yesterday", "Mon", "12 Oct": how long ago, in the sidebar's few characters. */
export function when(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const minutes = Math.floor((now - t) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const d = new Date(t);
  const days = Math.floor(hours / 24);
  if (days < 2) return "yesterday";
  if (days < 7) return d.toLocaleDateString("en-GB", { weekday: "short" });
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function SessionRow({ session, active, onOpen, child = false }: { session: SessionSummary; active: boolean; onOpen: () => void; child?: boolean }) {
  return (
    <li>
      {/* Clickable anywhere on the row (house rule): the whole row is the button. */}
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={onOpen}
        data-testid="session-row"
        data-session={session.id}
        data-state={session.state}
        data-worker={child || undefined}
        title={`${child ? "Worker · " : ""}${session.title} · ${STATE_WORDS[session.state]}`}
        className={cx(
          "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] tracking-[-0.01em] transition-colors duration-150",
          // P14: a worker sits under its leader, indented, so parent and children read as one task.
          child && "pl-5 text-[12.5px]",
          active ? "bg-muted font-medium text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <SessionDot state={session.state} />
        {/* A Persian title keeps its own letter order (dir=auto) but lines up with the English ones (left). */}
        <span className="min-w-0 flex-1 truncate text-left" dir="auto">
          {session.title}
        </span>
        {(session.asking ?? 0) > 0 && session.state === "running" && (
          // Q1 (item 32.8): a question waits while the work goes on: a quiet badge, never a notification.
          <span role="img" aria-label={`${session.asking} open question${session.asking === 1 ? "" : "s"}; the work goes on`} title="A question waits for you; the work goes on meanwhile" data-testid="asking-badge" className="flex h-4 shrink-0 items-center rounded-full bg-info-soft px-1.5 text-[10.5px] font-medium text-info tabular-nums">
            ?{(session.asking ?? 0) > 1 ? ` ${session.asking}` : ""}
          </span>
        )}
        <span className="shrink-0 text-[11.5px] font-normal text-muted-foreground">{when(session.updatedAt)}</span>
      </button>
    </li>
  );
}

interface EnvGroup {
  id: string;
  name: string;
  folder: string | undefined;
  sessions: SessionSummary[];
}

/**
 * The left sidebar (brief §6.1): search, pinned sessions, each environment with its sessions (newest first), settings,
 * and the core's state at the bottom. All from the core's session list.
 */
export function Sidebar({
  sessions,
  activeSession,
  error,
  onOpenSession,
  onNewSession,
  onNewIn,
  onPalette,
  onSettings,
  onBoard,
  onDecisions,
  onHome,
  onEnvironments,
  onSkills,
  onMcp,
  onMemory,
  onKnowing,
  activePage,
}: {
  sessions: SessionSummary[];
  activeSession: string | undefined;
  error: string | undefined;
  onOpenSession: (id: string) => void;
  onNewSession: () => void;
  onNewIn: (folder: string | null, environmentId?: string) => void;
  /** P11: the Environments page. */
  onEnvironments: () => void;
  /** P13: the Skills page. */
  onSkills: () => void;
  /** P9: the MCP servers page (UpFork and the servers the person adds). */
  onMcp: () => void;
  /** M1: the Memory page. */
  onMemory: () => void;
  onKnowing: () => void;
  onPalette: () => void;
  onSettings: () => void;
  /** P8: the overnight board, and an environment's home page. */
  onBoard: () => void;
  /** Q1 (item 26.7): the page with every session's open decisions. */
  onDecisions: () => void;
  onHome: (environmentId: string) => void;
  activePage: { kind: "decisions" } | { kind: "board" } | { kind: "home"; environmentId: string } | { kind: "environments" } | { kind: "environment"; id: string | null } | { kind: "skills" } | { kind: "mcp" } | { kind: "memory" } | { kind: "knowing" } | undefined;
}) {
  const decisions = useDecisions();
  const waitingNow = decisions ? waitingCount(decisions) : 0;
  const busy = sessions.filter((s) => s.state === "running" || s.state === "waiting" || (s.queued ?? 0) > 0).length;
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const sorted = useMemo(() => [...sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)), [sessions]);
  const matching = q === "" ? sorted : sorted.filter((s) => `${s.title} ${s.environmentName} ${s.folders.join(" ")}`.toLowerCase().includes(q));
  const pinned = matching.filter((s) => s.pinned);
  const groups = useMemo(() => {
    const map = new Map<string, EnvGroup>();
    for (const s of matching) {
      const key = s.environmentId ?? "none";
      const g = map.get(key) ?? { id: key, name: s.environmentName, folder: s.folders.length === 1 ? (s.sources?.[0] ?? s.folders[0]) : undefined, sessions: [] };
      g.sessions.push(s);
      map.set(key, g);
    }
    // P14: a leader's workers follow it in its environment (newest leader first, its workers in the order they began).
    for (const g of map.values()) {
      const ids = new Set(g.sessions.map((s) => s.id));
      const kids = new Map<string, SessionSummary[]>();
      for (const s of g.sessions) if (s.parentSessionId && ids.has(s.parentSessionId)) kids.set(s.parentSessionId, [...(kids.get(s.parentSessionId) ?? []), s]);
      g.sessions = g.sessions
        .filter((s) => !s.parentSessionId || !ids.has(s.parentSessionId))
        .flatMap((s) => [s, ...(kids.get(s.id) ?? []).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))]);
    }
    return [...map.values()];
  }, [matching]);

  return (
    <nav aria-label="Sessions" className="flex h-full min-h-0 flex-col" data-region="sidebar">
      <div className="flex shrink-0 flex-col gap-1 px-2 pt-2">
        <button type="button" onClick={onNewSession} aria-keyshortcuts="Control+N" className={cx(ROW, "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}>
          <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">New session</span>
          <Kbd>Ctrl N</Kbd>
        </button>
        <button
          type="button"
          onClick={onDecisions}
          aria-current={activePage?.kind === "decisions" ? "page" : undefined}
          data-testid="decisions-button"
          className={cx(ROW, activePage?.kind === "decisions" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Inbox aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Waiting for you</span>
          {waitingNow > 0 && <span data-testid="decisions-count" className="shrink-0 rounded-full bg-warning-soft px-1.5 text-[11px] font-medium text-warning tabular-nums">{waitingNow}</span>}
        </button>
        <button
          type="button"
          onClick={onBoard}
          aria-current={activePage?.kind === "board" ? "page" : undefined}
          data-testid="board-button"
          className={cx(ROW, activePage?.kind === "board" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Moon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Overnight board</span>
          {busy > 0 && <span className="shrink-0 rounded-full bg-info-soft px-1.5 text-[11px] font-medium text-info tabular-nums">{busy}</span>}
        </button>
        <button
          type="button"
          onClick={onEnvironments}
          aria-current={activePage?.kind === "environments" || activePage?.kind === "environment" ? "page" : undefined}
          data-testid="environments-button"
          className={cx(ROW, activePage?.kind === "environments" || activePage?.kind === "environment" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Boxes aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Environments</span>
        </button>
        <button
          type="button"
          onClick={onSkills}
          aria-current={activePage?.kind === "skills" ? "page" : undefined}
          data-testid="skills-button"
          className={cx(ROW, activePage?.kind === "skills" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Sparkles aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Skills</span>
        </button>
        <button
          type="button"
          onClick={onMemory}
          aria-current={activePage?.kind === "memory" ? "page" : undefined}
          data-testid="memory-button"
          className={cx(ROW, activePage?.kind === "memory" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Brain aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Memory</span>
        </button>
        <button
          type="button"
          onClick={onKnowing}
          aria-current={activePage?.kind === "knowing" ? "page" : undefined}
          data-testid="knowing-button"
          className={cx(ROW, activePage?.kind === "knowing" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <MapIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Project knowledge</span>
        </button>
        <button
          type="button"
          onClick={onMcp}
          aria-current={activePage?.kind === "mcp" ? "page" : undefined}
          data-testid="mcp-button"
          className={cx(ROW, activePage?.kind === "mcp" ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Plug aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">MCP servers</span>
        </button>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
          <label className="visually-hidden" htmlFor="session-search">
            Search sessions
          </label>
          <input
            id="session-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
            placeholder="Search sessions"
            data-testid="session-search"
            className="h-8 w-full rounded-lg bg-transparent pr-8 pl-8 text-[13px] text-foreground transition-colors outline-offset-[-2px] placeholder:text-muted-foreground hover:bg-muted/60 focus:bg-muted/60"
          />
          {query ? (
            <button type="button" aria-label="Clear the search" onClick={() => setQuery("")} className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground">
              <X aria-hidden className="size-3.5" />
            </button>
          ) : (
            <button type="button" onClick={onPalette} aria-label="Command palette (Ctrl+K)" aria-keyshortcuts="Control+K" className="absolute top-1/2 right-1.5 -translate-y-1/2">
              <Kbd>Ctrl K</Kbd>
            </button>
          )}
        </div>
      </div>

      <div className="fade-y min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-3 [--fade:10px]" data-testid="session-list">
        {error && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">Sessions could not be read: {error}</p>}
        {!error && sessions.length === 0 && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No sessions yet. Start one with New session.</p>}
        {q !== "" && matching.length === 0 && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No session matches “{query}”.</p>}
        {pinned.length > 0 && (
          <>
            <h2 className="flex h-7 items-center gap-1.5 pl-2 text-xs font-medium tracking-[-0.01em] text-muted-foreground">
              <Pin aria-hidden className="size-3.5" />
              Pinned
            </h2>
            <ul className="mb-4 flex flex-col gap-px" data-testid="pinned-list">
              {pinned.map((s) => (
                <SessionRow key={s.id} session={s} active={s.id === activeSession} onOpen={() => onOpenSession(s.id)} />
              ))}
            </ul>
          </>
        )}

        {groups.length > 0 && <h2 className="flex h-7 items-center gap-1.5 pl-2 text-xs font-medium tracking-[-0.01em] text-muted-foreground">Environments</h2>}
        <div className="flex flex-col gap-1">
          {groups.map((env) => {
            const open = q !== "" || !folded[env.id];
            return (
              <section key={env.id} aria-label={env.name}>
                <div className="group flex items-center">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setFolded((f) => ({ ...f, [env.id]: open }))}
                    title={env.folder}
                    className={cx(ROW, "flex-1 text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
                  >
                    <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{env.name}</span>
                    <ChevronDown aria-hidden className={cx("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", !open && "-rotate-90")} />
                  </button>
                  {env.id !== "none" && (
                    <IconButton size="sm" label={`Home of ${env.name}: checks, branch, open work`} onClick={() => onHome(env.id)} aria-pressed={activePage?.kind === "home" && activePage.environmentId === env.id} data-testid="home-button">
                      <House aria-hidden className="size-3.5" />
                    </IconButton>
                  )}
                  {env.folder && (
                    <IconButton size="sm" label={`New session in ${env.name}`} onClick={() => onNewIn(env.folder ?? null, env.id !== "none" ? env.id : undefined)}>
                      <Plus aria-hidden className="size-3.5" />
                    </IconButton>
                  )}
                </div>
                <div data-open={open || undefined} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-open:grid-rows-[1fr]">
                  <div className="min-h-0 overflow-hidden" inert={!open || undefined}>
                    <ul className="relative ml-[1.05rem] flex flex-col gap-px border-l pt-px pb-1 pl-1.5">
                      {env.sessions.map((s) => (
                        <SessionRow key={s.id} session={s} active={s.id === activeSession} onOpen={() => onOpenSession(s.id)} child={s.parentSessionId !== undefined} />
                      ))}
                    </ul>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>

      <div className="shrink-0 border-t px-2 py-2">
        <button type="button" onClick={onSettings} aria-keyshortcuts="Control+Comma" className={cx(ROW, "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
          <Settings aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Settings</span>
          <Kbd>Ctrl ,</Kbd>
        </button>
        <ConnectionRow />
        <CoreStatusRow />
      </div>
    </nav>
  );
}
