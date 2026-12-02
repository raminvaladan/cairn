import { Archive, ArchiveRestore, Boxes, Brain, ChevronDown, Inbox, Map as MapIcon, MoreHorizontal, Plug, Sparkles, FolderGit2, House, Moon, Pin, PinOff, Plus, Search, Settings, Trash2, UserRound, X } from "lucide-react";
import { useDecisions, waitingCount } from "./Decisions";
import { useMemo, useRef, useState } from "react";
import type { SessionState, SessionSummary } from "@cairn/protocol";
import { Button, IconButton, Kbd } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { useLive } from "../live/store";
import { cx } from "../ui/presence";
import { ConnectionRow, CoreStatusRow } from "./CoreStatus";
import { blockDirection, persianLetters } from "../lib/bidi";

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

/** ST1 (item 31): what the person can do with a session from the sidebar, by its menu or a right-click. */
interface RowActions {
  onPin: (s: SessionSummary) => void;
  onArchive: (s: SessionSummary, archived: boolean) => void;
  onDelete: (s: SessionSummary) => void;
}

function SessionRow({ session, active, onOpen, child = false, actions }: { session: SessionSummary; active: boolean; onOpen: () => void; child?: boolean; actions: RowActions }) {
  const menu = useRef<(() => void) | null>(null);
  const archived = session.archived !== undefined;
  return (
    <li className="group/row relative">
      {/* Clickable anywhere on the row (house rule): the whole row is the button; a right-click opens its menu. */}
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={onOpen}
        onContextMenu={(e) => {
          e.preventDefault();
          menu.current?.();
        }}
        data-testid="session-row"
        data-session={session.id}
        data-state={session.state}
        data-worker={child || undefined}
        data-archived={archived || undefined}
        title={`${child ? "Worker · " : ""}${session.title} · ${STATE_WORDS[session.state]}${archived ? " · Archived" : ""}`}
        className={cx(
          "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] tracking-[-0.01em] transition-colors duration-150",
          // P14: a worker sits under its leader, indented, so parent and children read as one task.
          child && "pl-5 text-[12.5px]",
          active ? "bg-info-soft font-medium text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <SessionDot state={session.state} />
        <span className="min-w-0 flex-1 truncate text-left" dir={blockDirection(session.title)}>
          {persianLetters(session.title)}
        </span>
        {archived && (
          <span className="flex h-4 shrink-0 items-center rounded-full border px-1.5 text-[10.5px] font-normal text-muted-foreground" data-testid="archived-mark">
            Archived
          </span>
        )}
        {(session.asking ?? 0) > 0 && session.state === "running" && (
          // Q1 (item 32.8): a question waits while the work goes on: a quiet badge, never a notification.
          <span role="img" aria-label={`${session.asking} open question${session.asking === 1 ? "" : "s"}; the work goes on`} title="A question waits for you; the work goes on meanwhile" data-testid="asking-badge" className="flex h-4 shrink-0 items-center rounded-full bg-info-soft px-1.5 text-[10.5px] font-medium text-info tabular-nums">
            ?{(session.asking ?? 0) > 1 ? ` ${session.asking}` : ""}
          </span>
        )}
        {/* The time gives way to the row's menu button while the row is hovered or focused. */}
        <span className="w-7 shrink-0 text-right text-[11.5px] font-normal text-muted-foreground transition-opacity duration-150 group-focus-within/row:opacity-0 group-hover/row:opacity-0">{when(session.updatedAt)}</span>
      </button>
      <div className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 transition-opacity duration-150 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-[[aria-expanded=true]]:opacity-100">
        <Menu
          label={`Actions for ${session.title}`}
          align="end"
          openRef={menu}
          triggerTestId="session-row-menu"
          triggerClassName="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
          trigger={<MoreHorizontal aria-hidden className="size-3.5" />}
          items={[
            { id: "pin", label: session.pinned ? "Unpin" : "Pin to the top", icon: session.pinned ? <PinOff aria-hidden className="size-3.5" /> : <Pin aria-hidden className="size-3.5" />, onSelect: () => actions.onPin(session) },
            archived
              ? { id: "restore", label: "Restore to the sidebar", icon: <ArchiveRestore aria-hidden className="size-3.5" />, onSelect: () => actions.onArchive(session, false) }
              : { id: "archive", label: "Archive", icon: <Archive aria-hidden className="size-3.5" />, onSelect: () => actions.onArchive(session, true) },
            "separator",
            { id: "delete", label: "Delete for ever…", danger: true, icon: <Trash2 aria-hidden className="size-3.5" />, disabled: session.state === "running" || session.state === "waiting", onSelect: () => actions.onDelete(session) },
          ]}
        />
      </div>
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
  onDeleted,
  onEnvironments,
  onSkills,
  onMcp,
  onMemory,
  onKnowing,
  activePage,
  compact,
  onAccount,
}: {
  compact: boolean;
  onAccount: () => void;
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
  /** ST1: a session was deleted for ever (the frame leaves it if it was open). */
  onDeleted?: (id: string) => void;
  activePage: { kind: "decisions" } | { kind: "board" } | { kind: "home"; environmentId: string } | { kind: "environments" } | { kind: "environment"; id: string | null } | { kind: "skills" } | { kind: "mcp" } | { kind: "memory" } | { kind: "knowing" } | undefined;
}) {
  const { list: decisions } = useDecisions();
  const waitingNow = decisions ? waitingCount(decisions) : 0;
  const busy = sessions.filter((s) => s.state === "running" || s.state === "waiting" || (s.queued ?? 0) > 0).length;
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const q = persianLetters(query.trim()).toLowerCase();
  const sorted = useMemo(() => [...sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)), [sessions]);
  // ST1 (item 31.1): an archived session leaves the sidebar but is still found by search, marked as archived.
  const matching = q === "" ? sorted.filter((s) => !s.archived) : sorted.filter((s) => persianLetters(`${s.title} ${s.environmentName} ${s.folders.join(" ")}`).toLowerCase().includes(q));
  const archivedCount = q === "" ? sorted.filter((s) => s.archived).length : 0;
  const store = useLive();
  const toast = useToast();
  const [deleting, setDeleting] = useState<SessionSummary | undefined>(undefined);
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
  const actions: RowActions = {
    onPin: (s) => void store.op({ op: "pin", sessionId: s.id, pinned: !s.pinned }).then(() => store.refreshList(), fail),
    onArchive: (s, archived) =>
      void store.archive(s.id, archived).then(
        () => toast(archived ? `“${s.title}” archived. Search finds it.` : `“${s.title}” is back in the sidebar.`, archived ? { action: { label: "Undo", onClick: () => void store.archive(s.id, false).catch(fail) } } : undefined),
        fail,
      ),
    onDelete: (s) => setDeleting(s),
  };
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
    <nav aria-label="Sessions" className="flex h-full min-h-0 flex-col" data-region="sidebar" data-compact={compact || undefined}>
      <div className="sidebar-destinations flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2 pt-1.5">
        <button type="button" onClick={onNewSession} title="New session" aria-keyshortcuts="Control+N" className={cx(ROW, "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}>
          <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">New session</span>
          <Kbd>Ctrl N</Kbd>
        </button>
        <button
          type="button"
          onClick={onDecisions}
          aria-current={activePage?.kind === "decisions" ? "page" : undefined}
          data-testid="decisions-button"
          title="Waiting for you"
          className={cx(ROW, activePage?.kind === "decisions" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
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
          title="Overnight board"
          className={cx(ROW, activePage?.kind === "board" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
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
          title="Environments"
          className={cx(ROW, activePage?.kind === "environments" || activePage?.kind === "environment" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Boxes aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Environments</span>
        </button>
        <button
          type="button"
          onClick={onSkills}
          aria-current={activePage?.kind === "skills" ? "page" : undefined}
          data-testid="skills-button"
          title="Skills"
          className={cx(ROW, activePage?.kind === "skills" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Sparkles aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Skills</span>
        </button>
        <button
          type="button"
          onClick={onMemory}
          aria-current={activePage?.kind === "memory" ? "page" : undefined}
          data-testid="memory-button"
          title="Memory"
          className={cx(ROW, activePage?.kind === "memory" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Brain aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Memory</span>
        </button>
        <button
          type="button"
          onClick={onKnowing}
          aria-current={activePage?.kind === "knowing" ? "page" : undefined}
          data-testid="knowing-button"
          title="Project knowledge"
          className={cx(ROW, activePage?.kind === "knowing" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <MapIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Project knowledge</span>
        </button>
        <button
          type="button"
          onClick={onMcp}
          aria-current={activePage?.kind === "mcp" ? "page" : undefined}
          data-testid="mcp-button"
          title="MCP servers"
          className={cx(ROW, activePage?.kind === "mcp" ? "bg-info-soft text-info" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
        >
          <Plug aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">MCP servers</span>
        </button>
        <div className="relative" hidden={compact}>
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
            dir="auto"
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
        {compact && <button type="button" className={ROW} title="Find a session" onClick={onPalette}>
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">Find a session</span>
        </button>}
      </div>

      <div hidden={compact} className="fade-y min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-3 [--fade:10px]" data-testid="session-list">
        {error && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">Sessions could not be read: {error}</p>}
        {!error && q === "" && sessions.length === 0 && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No sessions yet. Start one with New session.</p>}
        {!error && q !== "" && matching.length === 0 && (
          <div className="space-y-1 px-2 py-2">
            <p role="status" className="break-words text-[12.5px] text-muted-foreground">No session matches “<bdi>{query}</bdi>”.</p>
            <Button size="sm" variant="ghost" onClick={() => setQuery("")}>Clear search</Button>
          </div>
        )}
        {!error && sessions.length > 0 && matching.length === 0 && q === "" && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">Every session is archived. Search finds them.</p>}
        {pinned.length > 0 && (
          <>
            <h2 className="flex h-7 items-center gap-1.5 pl-2 text-xs font-medium tracking-[-0.01em] text-muted-foreground">
              <Pin aria-hidden className="size-3.5" />
              Pinned
            </h2>
            <ul className="mb-4 flex flex-col gap-px" data-testid="pinned-list">
              {pinned.map((s) => (
                <SessionRow key={s.id} session={s} active={s.id === activeSession} onOpen={() => onOpenSession(s.id)} actions={actions} />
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
                    <span className="min-w-0 flex-1 truncate text-left" dir={blockDirection(env.name)}>{persianLetters(env.name)}</span>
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
                        <SessionRow key={s.id} session={s} active={s.id === activeSession} onOpen={() => onOpenSession(s.id)} child={s.parentSessionId !== undefined} actions={actions} />
                      ))}
                    </ul>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {!compact && archivedCount > 0 && (
        <p className="shrink-0 px-4 pb-2 text-[11.5px] text-muted-foreground" data-testid="archived-count">
          {archivedCount} archived session{archivedCount === 1 ? "" : "s"}: search finds them.
        </p>
      )}
      <Dialog
        open={deleting !== undefined}
        onClose={() => setDeleting(undefined)}
        title={`Delete “${deleting?.title ?? ""}” for ever?`}
        description="Its conversation, steps and checks are removed from this computer and cannot be brought back. The files it changed in your project stay as they are, and what Cairn learned from it stays in Memory (remove that on the Memory page). To keep it out of the way instead, archive it."
        width="sm"
        testId="delete-session-dialog"
        actions={
          <>
            <Button onClick={() => setDeleting(undefined)}>Cancel</Button>
            <Button
              variant="danger"
              data-primary
              data-testid="delete-session-confirm"
              onClick={() => {
                const s = deleting;
                setDeleting(undefined);
                if (!s) return;
                void store.deleteSession(s.id).then(() => {
                  onDeleted?.(s.id);
                  toast(`“${s.title}” was deleted.`);
                }, fail);
              }}
            >
              Delete for ever
            </Button>
          </>
        }
      />
      <div className="sidebar-footer mt-auto shrink-0 border-t px-2 py-2">
        <button type="button" onClick={onSettings} title="Settings" aria-keyshortcuts="Control+Comma" className={cx(ROW, "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
          <Settings aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Settings</span>
          <Kbd>Ctrl ,</Kbd>
        </button>
        <div className={cx(compact && "sidebar-status-compact")}>
          <ConnectionRow />
          <CoreStatusRow />
        </div>
        <SidebarAccount compact={compact} onAccount={onAccount} />
      </div>
    </nav>
  );
}

/** Uses the profile from the existing account operation. Older profiles and failed images use initials. */
function SidebarAccount({ compact, onAccount }: { compact: boolean; onAccount: () => void }) {
  const { upforkAccount: account } = useLive();
  const [failedPicture, setFailedPicture] = useState<string>();
  const signedIn = account?.state === "signed_in";
  const name = account?.displayName?.trim();
  const identity = name || account?.email?.split("@")[0] || "UpFork";
  const initials = identity.split(/[\s._-]+/u).filter(Boolean).slice(0, 2).map((part) => Array.from(part)[0]).join("").toLocaleUpperCase() || "U";
  const picture = signedIn && account?.avatarData && failedPicture !== account.avatarData ? account.avatarData : undefined;
  const label = signedIn ? "Account settings" : "UpFork account (signed out)";
  return (
    <button type="button" data-testid="sidebar-account" aria-label={label} title={label} onClick={onAccount} className={cx(ROW, "sidebar-account h-9 text-foreground hover:bg-accent")}>
      <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-full bg-info-soft text-[11px] font-semibold text-info" aria-hidden>
        {picture ? <img src={picture} alt="" className="size-full object-cover" onError={() => setFailedPicture(picture)} /> : signedIn ? initials : <UserRound className="size-4" />}
      </span>
      <span className={cx("min-w-0 flex-1 truncate", compact && "sr-only")} dir="auto">{signedIn ? persianLetters(identity) : "Sign in to UpFork"}</span>
    </button>
  );
}
