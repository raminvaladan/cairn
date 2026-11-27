import { Boxes, Brain, CircleHelp, Map as MapIcon, Plug, Sparkles, FolderOpen, GitBranch, GraduationCap, House, MessageSquare, Moon, MoreHorizontal, PanelLeft, PanelRight, Plus, RefreshCw, Search, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SessionState } from "@cairn/protocol";
import { CairnMark, Wordmark, type MarkMotion } from "../brand/CairnMark";
import { useLive } from "../live/store";
import { Badge, Button, IconButton } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { bridge, cx, useLayer, usePresence, useScrim } from "../ui/presence";
import { PANEL_TABS, Panel } from "./Panel";
import { Palette, type Command } from "./Palette";
import { Session, folderName, type SessionTarget } from "./Session";
import { EnvironmentEditor, EnvironmentsPage } from "./Environments";
import { Sidebar } from "./Sidebar";
import { BoardPage, HomePage } from "./Pages";
import { DecisionsPage } from "./Decisions";
import { SettingsDialog } from "./Settings";
import type { SectionId } from "../lib/settings";
import { SkillsPage } from "./Skills";
import { McpPage } from "./Mcp";
import { MemoryPage } from "./Memory";
import { ProjectKnowledgePage } from "./Project";
import { FirstRun, ProjectLessons } from "./FirstRun";
import { Help } from "./Help";
import { blockDirection, persianLetters } from "../lib/bidi";

/** A page shown in the centre instead of a session (P8). */
type Page = { kind: "decisions" } | { kind: "board" } | { kind: "home"; environmentId: string } | { kind: "environments" } | { kind: "environment"; id: string | null } | { kind: "skills" } | { kind: "mcp" } | { kind: "memory" } | { kind: "knowing" };

/** Below these widths a column stops sharing the row and opens over the session instead (a drawer). */
const SIDEBAR_INLINE_MIN = 920;
const PANEL_INLINE_MIN = 1240;

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

/** A column that opens over the session on a narrow window: it slides in from its side and closes on Escape or a press outside. */
function Drawer({ side, open, onClose, label, children }: { side: "left" | "right"; open: boolean; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const presence = usePresence(open, 180);
  useLayer(open, [ref], onClose);
  useScrim(open);
  if (!presence.mounted) return null;
  return (
    <div className={cx("absolute inset-0 z-40", !open && "pointer-events-none")} inert={!open}>
      {/* Over the whole window, top bar included; main dims the caption buttons' backdrop to match (D-P2b-06). */}
      <div aria-hidden data-state={presence.state} data-anim="fade" className="app-no-drag absolute inset-0 bg-scrim" />
      <aside
        ref={ref}
        data-drawer
        aria-label={label}
        data-state={presence.state}
        data-side={side}
        onAnimationEnd={(e) => e.target === e.currentTarget && presence.onAnimationEnd()}
        className={cx(
          "drawer absolute inset-y-0 flex flex-col bg-background shadow-dialog",
          side === "left" ? "left-0 w-72 max-w-[85vw] border-r" : "right-0 w-[26rem] max-w-[90vw] border-l",
        )}
      >
        {children}
      </aside>
    </div>
  );
}

/** What the header says a session is doing; the motions are the mark's eight (D-P2b-10), mapped to real events (D-P7-07). */
type HeaderState = "thinking" | "working" | "waiting" | "connection" | "provider_refused" | "sign_in" | "provider_busy" | "done" | "notdone" | "failed" | "stopped" | "interrupted";

const STATUS: Record<HeaderState, { motion: MarkMotion | undefined; tone: "neutral" | "info" | "warning" | "success" | "danger"; text: string }> = {
  thinking: { motion: "thinking", tone: "info", text: "Thinking" },
  working: { motion: "working", tone: "info", text: "Working" },
  waiting: { motion: "waiting", tone: "warning", text: "Waiting for you" },
  // P14b: waiting, not stopped.
  connection: { motion: "waiting", tone: "warning", text: "Waiting for the connection" },
  provider_refused: { motion: "waiting", tone: "warning", text: "Waiting for a different network" },
  sign_in: { motion: "waiting", tone: "warning", text: "Waiting for you to sign in again" },
  // L1: the provider has no model server free now; waiting, not stopped.
  provider_busy: { motion: "waiting", tone: "warning", text: "Waiting for the provider" },
  done: { motion: "done", tone: "success", text: "Done" },
  // P13: the checks still fail when the work stopped (no progress): the work is not done, nothing "went wrong".
  notdone: { motion: "failed", tone: "danger", text: "Not done" },
  // P14b: never "Something went wrong": the transcript's last row says what, why and what to do.
  failed: { motion: "failed", tone: "danger", text: "Stopped on an error" },
  stopped: { motion: undefined, tone: "neutral", text: "Stopped" },
  interrupted: { motion: undefined, tone: "warning", text: "Did not finish" },
};

/** The header's state, from the live run and the last turn. */
function headerState(running: boolean, summary: SessionState | undefined, waiting: boolean, toolRunning: boolean, lastReason?: string, connection?: HeaderState): HeaderState | undefined {
  if (running) return waiting ? "waiting" : connection ? connection : toolRunning ? "working" : "thinking";
  switch (summary) {
    case "done":
      return "done";
    case "failed":
      return lastReason === "checks_failed" ? "notdone" : "failed";
    case "stopped":
    case "cancelled":
      return "stopped";
    case "interrupted":
      return "interrupted";
    default:
      return undefined;
  }
}

/**
 * The session's state in its header: the moving mark beside the existing badge. The badge's word carries the meaning;
 * the mark only adds motion (and is still under reduced motion), so nothing is told by motion alone.
 */
function SessionStatus({ state }: { state: HeaderState }) {
  const s = STATUS[state];
  return (
    <span className="flex shrink-0 items-center gap-2" data-testid="session-status" data-state={state}>
      <CairnMark size={16} state={s.motion} restAfter={state === "waiting" ? 3 : undefined} />
      <Badge tone={s.tone}>{s.text}</Badge>
    </span>
  );
}

/**
 * The frame of brief §6.1, with mock data: the left sidebar (environments, sessions, search, pinned), the session in
 * the centre, the right panel with its six tabs, the composer with its pickers and context meter, and the command
 * palette over everything. Every column has a 44 px header on one hairline; Windows draws its caption buttons over the
 * top right (titleBarOverlay, main/theme.ts), in the page's own colours.
 *
 * Narrow windows: under 1,240 px the right panel opens over the session instead of beside it, under 920 px the
 * sidebar does too, so nothing ever scrolls sideways down to the minimum window size (800 × 560).
 */
export function Frame() {
  const width = useWindowWidth();
  const sidebarInline = width >= SIDEBAR_INLINE_MIN;
  const panelInline = width >= PANEL_INLINE_MIN;
  const [sidebarWanted, setSidebarWanted] = useState(true);
  const [panelWanted, setPanelWanted] = useState(true);
  const [sidebarDrawer, setSidebarDrawer] = useState(false);
  const [panelDrawer, setPanelDrawer] = useState(false);
  const [tab, setTab] = useState("changes");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  const openSettings = (section?: SectionId) => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };
  const [renameOpen, setRenameOpen] = useState(false);
  const [target, setTarget] = useState<SessionTarget>({ kind: "draft", folder: null });
  const [page, setPage] = useState<Page | undefined>(undefined);
  const [setupDone, setSetupDone] = useState(() => localStorage.getItem("cairn.setup-done") === "yes");
  const [project, setProject] = useState<{ folder: string; environmentId?: string; parentInGit?: boolean | undefined }>();
  const [projectParent, setProjectParent] = useState<string>();
  const [projectName, setProjectName] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState("");
  const folderLock = useRef(false);
  const store = useLive();
  // The mark's opening plays once, at launch, on whichever wordmark is showing (D-P2b-08).
  const [opening, setOpening] = useState(true);
  const endOpening = useCallback(() => setOpening(false), []);
  const toast = useToast();

  // The store reads the core when it is ready, and again after a restart (sessions resume from the log).
  useEffect(() => {
    const b = window.cairn as Window["cairn"] | undefined;
    if (!b) return;
    const start = () => void store.init().then(() => store.refreshList());
    start();
    // Keys can be added from elsewhere (another window, the CLI): the picker's models are read again on focus.
    const onFocus = () => void store.refreshAccounts();
    window.addEventListener("focus", onFocus);
    const stop = b.onCoreStatus((status) => {
      if (status.state === "ready") start();
    });
    return () => {
      stop();
      window.removeEventListener("focus", onFocus);
    };
  }, [store]);

  // At launch the most recent session opens, so a person returns to where they left off; with none, a new one.
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || !store.ready) return;
    placed.current = true;
    const latest = [...store.sessions].sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1))[0];
    if (latest) setTarget({ kind: "session", id: latest.id });
  }, [store.ready, store.sessions]);

  const activeSession = target.kind === "session" ? target.id : undefined;
  const session = activeSession ? store.sessions.find((s) => s.id === activeSession) : undefined;
  const timeline = activeSession ? store.timelines.get(activeSession) : undefined;
  const running = activeSession ? store.isRunning(activeSession) : false;
  const toolRunning = timeline?.rows.some((r) => r.kind === "tool" && r.state === "running") ?? false;
  const status = activeSession && !page ? headerState(running, session?.state, timeline?.waiting !== undefined || timeline?.heldOpen !== undefined || timeline?.stoppedFor !== undefined, toolRunning, timeline?.lastTurnEnd?.reason, timeline?.connection?.reason) : undefined;
  const homeName = page?.kind === "home" ? (store.sessions.find((s) => s.environmentId === page.environmentId)?.environmentName ?? "Project") : undefined;
  const envName = page?.kind === "environment" ? (page.id ? (store.environments.find((e) => e.id === page.id)?.name ?? "Environment") : "New environment") : undefined;
  const title = page?.kind === "decisions" ? "Waiting for you" : page?.kind === "board" ? "Overnight board" : page?.kind === "skills" ? "Skills" : page?.kind === "memory" ? "Memory" : page?.kind === "knowing" ? "Project knowledge" : page?.kind === "mcp" ? "MCP servers" : page?.kind === "environments" ? "Environments" : envName !== undefined ? envName : homeName !== undefined ? `${homeName}: home` : target.kind === "draft" ? "New session" : (session?.title ?? timeline?.title ?? "");
  const showSidebar = sidebarInline && sidebarWanted;
  const showPanel = panelInline && panelWanted;

  const toggleSidebar = useCallback(() => (sidebarInline ? setSidebarWanted((v) => !v) : setSidebarDrawer((v) => !v)), [sidebarInline]);
  const togglePanel = useCallback(() => (panelInline ? setPanelWanted((v) => !v) : setPanelDrawer((v) => !v)), [panelInline]);
  const openSession = (id: string) => {
    placed.current = true;
    setPage(undefined);
    setTarget({ kind: "session", id });
    setSidebarDrawer(false);
  };
  const focusDraft = useRef(false);
  const showDraft = useCallback((folder: string | null, environmentId?: string) => {
    placed.current = true;
    focusDraft.current = true;
    setPage(undefined);
    setTarget(environmentId ? { kind: "draft", folder, environmentId } : { kind: "draft", folder });
    setSidebarDrawer(false);
  }, []);
  useEffect(() => {
    if (target.kind !== "draft" || !focusDraft.current) return;
    // The closing project dialog has removed the app's inert attribute by this point.
    focusDraft.current = false;
    document.getElementById("composer")?.focus();
  }, [target]);
  const finishSetup = useCallback(() => {
    localStorage.setItem("cairn.setup-done", "yes");
    setSetupDone(true);
  }, []);
  const checkProject = useCallback(async (folder: string, environmentId?: string) => {
    const scope = environmentId ? { environmentId } : {};
    const r = await store.op({ op: "knowledge.lessons.open", path: folder, ...scope });
    if (r.decided) {
      finishSetup();
      showDraft(folder, environmentId);
    } else {
      setFolderError("");
      setProject({ folder, ...scope, parentInGit: r.parentInGit });
    }
  }, [store, finishSetup, showDraft]);
  const newSession = useCallback((folder: string | null = null, environmentId?: string) => {
    if (!folder) return showDraft(folder, environmentId);
    if (folderLock.current) return;
    folderLock.current = true;
    void checkProject(folder, environmentId)
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }))
      .finally(() => { folderLock.current = false; });
  }, [checkProject, showDraft, toast]);
  // A repository cloned from Settings → GitHub opens as a project, the same way as a picked folder.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const folder = (e as CustomEvent<{ folder?: unknown }>).detail?.folder;
      if (typeof folder !== "string" || !folder) return;
      setSettingsOpen(false);
      newSession(folder);
    };
    window.addEventListener("cairn:open-project", onOpen);
    return () => window.removeEventListener("cairn:open-project", onOpen);
  }, [newSession]);
  const pickFolder = useCallback(async (create = false) => {
    if (folderLock.current) return;
    folderLock.current = true;
    try {
      const reply = await window.cairn?.sessions.pickFolder();
      if (reply && !reply.ok) throw new Error(reply.error);
      if (!reply?.path) return;
      if (create) {
        setProjectName("");
        setFolderError("");
        setProjectParent(reply.path);
      } else await checkProject(reply.path);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      folderLock.current = false;
    }
  }, [checkProject, toast]);
  const saveProjectChoice = async (enabled: boolean) => {
    if (!project || folderLock.current) return;
    folderLock.current = true;
    setFolderBusy(true);
    setFolderError("");
    const { folder, environmentId } = project;
    try {
      await store.op({ op: "knowledge.lessons.open", path: folder, ...(environmentId ? { environmentId } : {}), enabled });
      setProject(undefined);
      finishSetup();
      showDraft(folder, environmentId);
    } catch (e) {
      setFolderError(e instanceof Error ? e.message : String(e));
    } finally {
      setFolderBusy(false);
      folderLock.current = false;
    }
  };
  const makeProject = async () => {
    if (!projectParent || !projectName.trim() || folderLock.current) return;
    folderLock.current = true;
    setFolderBusy(true);
    setFolderError("");
    try {
      const r = await store.op({ op: "project.create", parent: projectParent, name: projectName.trim() });
      setProjectParent(undefined);
      setProject({ folder: r.path });
    } catch (e) {
      setFolderError(e instanceof Error ? e.message : String(e));
    } finally {
      setFolderBusy(false);
      folderLock.current = false;
    }
  };
  const openTab = (id: string) => {
    setTab(id);
    if (panelInline) setPanelWanted(true);
    else setPanelDrawer(true);
  };
  // When the model uses the browser pane of the session on screen, its tab comes to the front, so the person sees
  // what the model does (P10). A drawer is not opened over the person's work: on a narrow window the tab is only
  // selected.
  const environmentId = timeline?.environmentId;
  useEffect(() => {
    const off = bridge()?.browser.onReveal((r) => {
      if (!environmentId || r.environmentId !== environmentId) return;
      setTab("browser");
      if (panelInline) setPanelWanted(true);
    });
    return off;
  }, [environmentId, panelInline]);

  // Window-wide shortcuts. Each is also a command in the palette.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "F6" && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        cycleRegion(event.shiftKey ? -1 : 1);
        return;
      }
      if (!event.ctrlKey || event.altKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === "k") setPaletteOpen((o) => !o);
      else if (key === "b" && !event.shiftKey) toggleSidebar();
      else if (key === "j" || (key === "b" && event.shiftKey)) togglePanel();
      else if (key === ",") openSettings();
      else if (key === "n") newSession();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, togglePanel, newSession]);

  const commands = useMemo<Command[]>(
    () => [
      { id: "new", group: "Actions", label: "New session", shortcut: "Ctrl N", icon: <Plus aria-hidden className="size-4" />, run: () => newSession() },
      { id: "open", group: "Actions", label: "Open a folder…", icon: <FolderOpen aria-hidden className="size-4" />, run: () => void pickFolder() },
      { id: "project-new", group: "Actions", label: "New project…", icon: <Plus aria-hidden className="size-4" />, run: () => void pickFolder(true) },
      { id: "sidebar", group: "Actions", label: "Toggle the sidebar", shortcut: "Ctrl B", icon: <PanelLeft aria-hidden className="size-4" />, run: toggleSidebar },
      { id: "panel", group: "Actions", label: "Toggle the right panel", shortcut: "Ctrl J", icon: <PanelRight aria-hidden className="size-4" />, run: togglePanel },
      { id: "board", group: "Actions", label: "Show the overnight board", icon: <Moon aria-hidden className="size-4" />, run: () => setPage({ kind: "board" }) },
      { id: "environments", group: "Actions", label: "Show environments", keywords: "worktree variables folders", icon: <Boxes aria-hidden className="size-4" />, run: () => setPage({ kind: "environments" }) },
      { id: "environment-new", group: "Actions", label: "New environment…", keywords: "worktree variables folders", icon: <Boxes aria-hidden className="size-4" />, run: () => setPage({ kind: "environment", id: null }) },
      {
        id: "learning",
        group: "Actions",
        label: store.learning ? "Turn learning mode off" : "Turn learning mode on",
        icon: <GraduationCap aria-hidden className="size-4" />,
        run: () => void store.setPrefs({ learning: !store.learning }),
      },
      ...(session?.environmentId ? [{ id: "home", group: "Actions", label: `Show the home of ${session.environmentName}`, icon: <House aria-hidden className="size-4" />, run: () => setPage({ kind: "home", environmentId: session.environmentId! }) }] : []),
      { id: "skills", group: "Actions", label: "Open skills", icon: <Sparkles aria-hidden className="size-4" />, run: () => setPage({ kind: "skills" }) },
      { id: "memory", group: "Actions", label: "Open memory", icon: <Brain aria-hidden className="size-4" />, run: () => setPage({ kind: "memory" }) },
      { id: "knowing", group: "Actions", label: "Open project knowledge", icon: <MapIcon aria-hidden className="size-4" />, run: () => setPage({ kind: "knowing" }) },
      { id: "mcp", group: "Actions", label: "Open MCP servers and UpFork", icon: <Plug aria-hidden className="size-4" />, run: () => setPage({ kind: "mcp" }) },
      { id: "settings", group: "Actions", label: "Open settings", shortcut: "Ctrl ,", icon: <Settings aria-hidden className="size-4" />, run: () => openSettings() },
      { id: "help", group: "Actions", label: "Open Cairn help", keywords: "guide getting started keyboard shortcuts troubleshooting", icon: <CircleHelp aria-hidden className="size-4" />, run: () => setHelpOpen(true) },
      {
        id: "ping",
        group: "Actions",
        label: "Ping the core",
        icon: <RefreshCw aria-hidden className="size-4" />,
        run: () => document.querySelector<HTMLButtonElement>("[data-testid=ping-button]")?.click(),
      },
      ...PANEL_TABS.map((t) => ({ id: `tab-${t.id}`, group: "Panel", label: `Show ${t.label}`, icon: t.icon, run: () => openTab(t.id) })),
      ...store.sessions.map((s) => ({ id: `go-${s.id}`, group: "Sessions", label: s.title, keywords: s.environmentName, icon: <MessageSquare aria-hidden className="size-4" />, run: () => openSession(s.id) })),
    ],
    // openTab and openSession close over setters and panelInline only.
    [toggleSidebar, togglePanel, newSession, pickFolder, panelInline, store.sessions, store.learning, session],
  );

  const sidebar = (
    <Sidebar
      sessions={store.sessions}
      activeSession={activeSession}
      error={store.error}
      onOpenSession={openSession}
      onNewSession={() => newSession()}
      onNewIn={(folder, environmentId) => newSession(folder, environmentId)}
      onPalette={() => setPaletteOpen(true)}
      onEnvironments={() => {
        setPage({ kind: "environments" });
        setSidebarDrawer(false);
      }}
      onSettings={() => openSettings()}
      onDeleted={(id) => {
        if (activeSession === id) newSession();
      }}
      onSkills={() => {
        setPage({ kind: "skills" });
        setSidebarDrawer(false);
      }}
      onMcp={() => {
        setPage({ kind: "mcp" });
        setSidebarDrawer(false);
      }}
      onMemory={() => {
        setPage({ kind: "memory" });
        setSidebarDrawer(false);
      }}
      onKnowing={() => {
        setPage({ kind: "knowing" });
        setSidebarDrawer(false);
      }}
      onBoard={() => {
        setPage({ kind: "board" });
        setSidebarDrawer(false);
      }}
      onDecisions={() => {
        setPage({ kind: "decisions" });
        setSidebarDrawer(false);
      }}
      onHome={(environmentId) => {
        setPage({ kind: "home", environmentId });
        setSidebarDrawer(false);
      }}
      activePage={page}
    />
  );
  const panel = <Panel tab={tab} onTab={setTab} sessionId={activeSession} />;
  const panelTitle = PANEL_TABS.find((t) => t.id === tab)?.label ?? "";

  return (
    <div className="relative flex h-full min-w-0 overflow-hidden bg-background" data-testid="frame">
      {showSidebar && (
        <aside aria-label="Sidebar" className="flex w-64 shrink-0 flex-col border-r" data-testid="sidebar">
          <div className="app-drag flex h-11 shrink-0 items-center gap-1 border-b pr-2 pl-3.5">
            <Wordmark opening={opening} onOpened={endOpening} />
            <span className="flex-1" />
            <IconButton label="Hide the sidebar (Ctrl+B)" onClick={toggleSidebar} className="app-no-drag" aria-keyshortcuts="Control+B">
              <PanelLeft aria-hidden className="size-4" />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1">{sidebar}</div>
        </aside>
      )}

      <main className="flex min-w-0 flex-1 flex-col" aria-label="Session">
        <header className={cx("app-drag flex h-11 shrink-0 items-center gap-2 border-b pl-3", showPanel ? "pr-2" : "caption-gap")}>
          {!showSidebar && (
            <>
              <IconButton label="Show the sidebar (Ctrl+B)" onClick={toggleSidebar} className="app-no-drag" aria-keyshortcuts="Control+B">
                <PanelLeft aria-hidden className="size-4" />
              </IconButton>
              <Wordmark opening={opening} onOpened={endOpening} className="ml-0.5" />
              <span aria-hidden className="text-foreground/25">
                /
              </span>
            </>
          )}
          <h2 className="min-w-0 truncate text-[13.5px] font-medium tracking-[-0.01em]" dir={blockDirection(title)} data-testid="session-title">
            {persianLetters(title)}
          </h2>
          {session && !page && (
            <span className="hidden min-w-0 max-w-40 truncate text-[12.5px] text-muted-foreground sm:inline" title={session.folders.join(", ")}>
              <bdi dir={blockDirection(session.environmentName)}>{persianLetters(session.environmentName)}</bdi>
            </span>
          )}
          {session && !page && timeline?.knowledgeOff && (
            // P9: the small "knowledge off" mark: this task started with UpFork knowledge switched off.
            <span className="hidden shrink-0 items-center rounded-md border px-1.5 text-[11px] leading-5 text-muted-foreground sm:inline-flex" title="UpFork knowledge is off: Cairn sent nothing to UpFork for this task." data-testid="knowledge-off-mark">
              Knowledge off
            </span>
          )}
          {session && !page && timeline?.memoryOff && (
            // M1: the small "memory off" mark: memory read and wrote nothing for this session.
            <span
              className="hidden shrink-0 items-center rounded-md border px-1.5 text-[11px] leading-5 text-muted-foreground sm:inline-flex"
              title={timeline.memoryOff === "unavailable" ? "Memory is unavailable: secure storage is locked, so Cairn read and wrote no memory here." : timeline.memoryOff === "project_off" ? "Memory is off for this project: Cairn read and wrote no memory here." : "Memory is off: Cairn read and wrote no memory here."}
              data-testid="memory-off-mark"
              data-off={timeline.memoryOff}
            >
              Memory off
            </span>
          )}
          {session && !page && session.environmentId !== null && session.branches?.some(Boolean) && (
            <span className="hidden min-w-0 shrink items-center gap-1 truncate font-mono text-[11.5px] text-muted-foreground lg:inline-flex" title={`Works in its own worktree: ${session.folders.join(", ")}`} data-testid="session-worktree">
              <GitBranch aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{session.branches.filter(Boolean).join(", ")}</span>
            </span>
          )}
          {target.kind === "draft" && !page && target.environmentId && (
            <span className="hidden shrink-0 text-[12.5px] text-muted-foreground sm:inline">{store.environments.find((e) => e.id === target.environmentId)?.name ?? ""}</span>
          )}
          {target.kind === "draft" && !target.environmentId && target.folder && (
            <span className="hidden shrink-0 text-[12.5px] text-muted-foreground sm:inline" title={target.folder}>
              {folderName(target.folder)}
            </span>
          )}
          {status && <SessionStatus state={status} />}
          <span className="flex-1" />
          <div className="app-no-drag flex items-center gap-0.5">
            <IconButton label="Cairn help" onClick={() => setHelpOpen(true)}>
              <CircleHelp aria-hidden className="size-4" />
            </IconButton>
            <IconButton label="Command palette (Ctrl+K)" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Control+K">
              <Search aria-hidden className="size-4" />
            </IconButton>
            {session && !page && (
            <Menu
              label="Session actions"
              align="end"
              triggerClassName="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
              trigger={<MoreHorizontal aria-hidden className="size-4" />}
              items={[
                { id: "rename", label: "Rename…", onSelect: () => setRenameOpen(true) },
                {
                  id: "pin",
                  label: session.pinned ? "Unpin" : "Pin",
                  onSelect: () =>
                    void store
                      .op({ op: "pin", sessionId: session.id, pinned: !session.pinned })
                      .then(() => store.refreshList())
                      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" })),
                },
              ]}
            />
            )}
            {!showPanel && (
              <IconButton label="Show the panel (Ctrl+J)" onClick={togglePanel} aria-keyshortcuts="Control+J">
                <PanelRight aria-hidden className="size-4" />
              </IconButton>
            )}
          </div>
        </header>
        <div className="min-h-0 flex-1">
          {page?.kind === "decisions" ? (
            <DecisionsPage onOpenSession={openSession} onOpenSettings={() => openSettings("work")} />
          ) : page?.kind === "board" ? (
            <BoardPage onOpenSession={openSession} />
          ) : page?.kind === "skills" ? (
            <SkillsPage />
          ) : page?.kind === "mcp" ? (
            <McpPage />
          ) : page?.kind === "memory" ? (
            <MemoryPage onOpenSession={openSession} />
          ) : page?.kind === "knowing" ? (
            <ProjectKnowledgePage />
          ) : page?.kind === "environments" ? (
            <EnvironmentsPage onEdit={(id) => setPage({ kind: "environment", id })} onNew={() => setPage({ kind: "environment", id: null })} />
          ) : page?.kind === "environment" ? (
            <EnvironmentEditor
              key={page.id ?? "new"}
              id={page.id}
              onClose={() => setPage({ kind: "environments" })}
              onNewSession={(environmentId) => newSession(store.environments.find((e) => e.id === environmentId)?.folders[0]?.path ?? null, environmentId)}
            />
          ) : page?.kind === "home" ? (
            <HomePage key={page.environmentId} environmentId={page.environmentId} onOpenSession={openSession} onNewIn={(folder) => newSession(folder)} />
          ) : (
            // Folder selection updates the draft in place so the composer keeps its input and selection.
            <Session key={target.kind === "session" ? `session:${target.id}` : "draft"} target={target} onStarted={openSession} onPickFolder={() => void pickFolder()} onPickEnvironment={(id, folder) => newSession(folder, id)} onNewEnvironment={() => setPage({ kind: "environment", id: null })} onOpenTab={openTab} onConnect={() => openSettings("models")}
              welcome={!setupDone && store.ready && !store.error && store.sessions.length === 0 ? <FirstRun onPickFolder={() => void pickFolder()} onNewProject={() => void pickFolder(true)} onNetwork={() => openSettings("network")} onSkip={finishSetup} /> : undefined} />
          )}
        </div>
      </main>

      {showPanel && (
        <aside aria-label="Panel" className="flex w-[26rem] shrink-0 flex-col border-l" data-testid="panel">
          <div className="min-h-0 flex-1">
            <PanelWithClose title={panelTitle} onClose={togglePanel}>
              {panel}
            </PanelWithClose>
          </div>
        </aside>
      )}

      {!sidebarInline && (
        <Drawer side="left" label="Sidebar" open={sidebarDrawer} onClose={() => setSidebarDrawer(false)}>
          <div className="app-drag flex h-11 shrink-0 items-center border-b px-3.5">
            <Wordmark as="h2" />
          </div>
          <div className="min-h-0 flex-1">{sidebar}</div>
        </Drawer>
      )}
      {!panelInline && (
        <Drawer side="right" label="Panel" open={panelDrawer} onClose={() => setPanelDrawer(false)}>
          <PanelWithClose title={panelTitle} onClose={() => setPanelDrawer(false)}>
            {panel}
          </PanelWithClose>
        </Drawer>
      )}

      <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      <SettingsDialog
        open={settingsOpen}
        section={settingsSection}
        onClose={() => setSettingsOpen(false)}
        projectId={page?.kind === "home" ? page.environmentId : (session?.environmentId ?? (target.kind === "draft" ? target.environmentId : undefined) ?? undefined)}
        onOpenPage={(p) => {
          setPage({ kind: p });
          setSidebarDrawer(false);
        }}
      />

      {project && <ProjectLessons folder={project.folder} parentInGit={project.parentInGit} busy={folderBusy} error={folderError} onClose={() => { if (!folderLock.current) setProject(undefined); }} onChoose={(on) => void saveProjectChoice(on)} />}
      <Dialog open={projectParent !== undefined} onClose={() => { if (!folderLock.current) setProjectParent(undefined); }} title="Create a project"
        description="Cairn creates a private folder for your notes and an inner Git repository for the files you work on."
        testId="project-create" actions={<Button variant="primary" disabled={folderBusy || !projectName.trim()} onClick={() => void makeProject()}>{folderBusy ? "Creating…" : "Create project"}</Button>}
      >
        <p className="mb-3 break-all text-muted-foreground">{projectParent}</p>
        <label className="flex flex-col gap-1">Project name
          <input className="rounded-lg border bg-background px-3 py-2" dir="auto" value={projectName} maxLength={80} onChange={(e) => setProjectName(e.target.value)} />
        </label>
        {folderError && <p role="alert" className="mt-2 text-danger">{folderError}</p>}
      </Dialog>
      <Dialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename session"
        width="sm"
        actions={
          <>
            <Button onClick={() => setRenameOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                const value = (document.getElementById("rename-input") as HTMLInputElement | null)?.value.trim() ?? "";
                setRenameOpen(false);
                if (!session || value === "") return;
                void store
                  .op({ op: "rename", sessionId: session.id, title: value.slice(0, 400) })
                  .then(() => store.refreshList())
                  .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
              }}
            >
              Rename
            </Button>
          </>
        }
      >
        <label className="mb-1.5 block text-[12.5px] font-medium" htmlFor="rename-input">
          Name
        </label>
        <input
          id="rename-input"
          defaultValue={session?.title}
          dir="auto"
          className="h-9 w-full rounded-lg border border-input bg-background px-3 text-[13px] outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-4 focus:ring-ring/15 focus-visible:outline-none"
        />
      </Dialog>
      <Help open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

/**
 * The panel's own 44 px header, on the window's top-bar line: what it shows, and the button that hides it, with room
 * on the right for Windows' caption buttons. The tabs sit on the row below, where nothing covers them.
 */
function PanelWithClose({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <div className="app-drag flex h-11 shrink-0 items-center gap-2 border-b pl-4 caption-gap">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium tracking-[-0.01em]">{title}</h2>
        <IconButton label="Hide the panel (Ctrl+J)" onClick={onClose} className="app-no-drag" aria-keyshortcuts="Control+J">
          <PanelRight aria-hidden className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1" data-region="panel">
        {children}
      </div>
    </div>
  );
}

const REGIONS = ["sidebar", "transcript", "composer", "panel"] as const;
/** Where the focus lands in each region. */
const REGION_TARGET: Record<(typeof REGIONS)[number], string> = {
  sidebar: "button",
  transcript: "[role=feed]",
  composer: "textarea",
  panel: '[role=tab][aria-selected="true"]',
};

/**
 * F6 and Shift+F6 move the focus between the frame's regions (sidebar, transcript, composer, panel), as in Windows
 * apps, so a keyboard user never has to Tab through a long transcript to reach the composer. Hidden regions are
 * skipped.
 */
function cycleRegion(delta: 1 | -1): void {
  const here = document.activeElement?.closest("[data-region]")?.getAttribute("data-region");
  let index = REGIONS.indexOf(here as (typeof REGIONS)[number]);
  for (let n = 0; n < REGIONS.length; n++) {
    index = (index + delta + REGIONS.length) % REGIONS.length;
    const region = REGIONS[index]!;
    const target = document.querySelector<HTMLElement>(`[data-region="${region}"] ${REGION_TARGET[region]}`);
    if (target && target.getClientRects().length > 0) {
      target.focus();
      return;
    }
  }
}
