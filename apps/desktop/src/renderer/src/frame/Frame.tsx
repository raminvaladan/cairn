import { BadgeCheck, FileDiff, Maximize2, Minimize2, X, Boxes, Brain, CircleHelp, Map as MapIcon, Plug, Sparkles, FolderOpen, GitBranch, GraduationCap, House, MessageSquare, Moon, MoreHorizontal, PanelLeft, PanelRight, Plus, RefreshCw, Search, Settings, Users } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SessionState } from "@cairn/protocol";
import { CairnMark, Wordmark, type MarkMotion } from "../brand/CairnMark";
import { useLive } from "../live/store";
import { Badge, Button, IconButton } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { bridge, cx, useLayer, usePresence } from "../ui/presence";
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
import { DesktopMenus } from "./DesktopMenus";
import { blockDirection, persianLetters } from "../lib/bidi";

/** A page shown in the centre instead of a session (P8). */
type Page = { kind: "decisions" } | { kind: "board" } | { kind: "home"; environmentId: string } | { kind: "environments" } | { kind: "environment"; id: string | null } | { kind: "skills" } | { kind: "mcp" } | { kind: "memory" } | { kind: "knowing" };

const SIDEBAR_INLINE_MIN = 960;
const LAST_PROJECT_KEY = "cairn.last-project";
type SavedProject = { folder: string; environmentId?: string };
function saveProject(folder: string, environmentId?: string): void {
  if (!folder) return;
  localStorage.setItem(LAST_PROJECT_KEY, JSON.stringify({ folder, ...(environmentId ? { environmentId } : {}) } satisfies SavedProject));
}
function readProject(): SavedProject | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_PROJECT_KEY) ?? "null");
    if (typeof value !== "object" || value === null || typeof (value as SavedProject).folder !== "string" || !(value as SavedProject).folder || ((value as SavedProject).environmentId !== undefined && typeof (value as SavedProject).environmentId !== "string")) return undefined;
    return value as SavedProject;
  } catch { return undefined; }
}

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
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

/** The shared desktop frame and the current session's on-demand tools. */
export function Frame() {
  const width = useWindowWidth();
  const sidebarInline = width >= SIDEBAR_INLINE_MIN;
  const [sidebarWanted, setSidebarWanted] = useState<boolean>();
  const showSidebar = sidebarWanted ?? sidebarInline;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsWide, setDetailsWide] = useState(false);
  const [tab, setTab] = useState("changes");
  const [proofId, setProofId] = useState<string>();
  const [changesEntry, setChangesEntry] = useState(0);
  const detailsRef = useRef<HTMLElement>(null);
  const sessionHeader = useRef<HTMLElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const overviewRef = useRef<HTMLElement>(null);
  const overviewButton = useRef<HTMLButtonElement>(null);
  const dismissOverview = useCallback((reason: "escape" | "outside") => {
    setOverviewOpen(false);
    if (reason === "escape") overviewButton.current?.focus({ preventScroll: true });
  }, []);
  useLayer(overviewOpen, [overviewRef, overviewButton], dismissOverview, { floating: true });
  const detailsReturnFocus = useRef<HTMLElement | null>(null);
  const detailsFocused = useRef(false);
  const detailsPresence = usePresence(detailsOpen, 180);
  const closeDetails = useCallback(() => setDetailsOpen(false), []);
  const openTab = useCallback((id?: string, proofTarget?: string) => {
    if (!detailsFocused.current) {
      detailsReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDetailsWide(false);
    }
    if (id) setTab(id);
    setProofId(proofTarget);
    if (id === "changes") setChangesEntry((entry) => entry + 1);
    setDetailsOpen(true);
  }, []);
  const togglePanel = useCallback(() => {
    if (detailsOpen) closeDetails();
    else openTab();
  }, [detailsOpen, closeDetails, openTab]);
  const toggleSidebar = useCallback(() => setSidebarWanted((v) => !(v ?? sidebarInline)), [sidebarInline]);
  useLayer(detailsOpen, [detailsRef, sessionHeader], closeDetails);
  useLayoutEffect(() => {
    if (detailsOpen && !detailsFocused.current) {
      detailsFocused.current = true;
      detailsRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    } else if (!detailsOpen && detailsFocused.current) {
      detailsFocused.current = false;
      const previous = detailsReturnFocus.current;
      detailsReturnFocus.current = null;
      if (previous?.isConnected && previous !== document.body && previous.getClientRects().length > 0) previous.focus({ preventScroll: true });
      else detailsButton.current?.focus({ preventScroll: true });
    }
  }, [detailsOpen]);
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
    const start = () => {
      void store.init().then(() => store.refreshList());
      void store.op({ op: "upfork.profile" }).catch(() => undefined);
    };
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

  const placed = useRef(false);
  const restoring = useRef(false);
  useEffect(() => {
    if (placed.current || restoring.current || !store.ready || store.error) return;
    restoring.current = true;
    void (async () => {
      try {
        const saved = readProject();
        const recent = [...store.sessions]
          .filter((s) => !s.parentSessionId && (s.sources?.[0] ?? s.folders[0]))
          .sort((a, b) => a.updatedAt < b.updatedAt ? 1 : -1)
          .map((s) => ({ folder: s.sources?.[0] ?? s.folders[0]!, ...(s.environmentId ? { environmentId: s.environmentId } : {}) }));
        const candidates = saved ? [saved] : recent;
        if (candidates.length === 0) return;
        const environments = await store.refreshEnvironments();
        if (placed.current) return;
        const pathMatches = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
        const chosen = candidates.find((candidate) => environments.some((e) =>
          (!candidate.environmentId || e.id === candidate.environmentId) &&
          e.folders.some((f) => f.exists && pathMatches(f.path, candidate.folder))));
        if (placed.current) return;
        placed.current = true;
        if (!chosen) {
          if (saved) toast("Your last project is unavailable. Choose a folder to start a new session.");
          return;
        }
        if (!saved) saveProject(chosen.folder, chosen.environmentId);
        setTarget(chosen.environmentId ? { kind: "draft", folder: chosen.folder, environmentId: chosen.environmentId } : { kind: "draft", folder: chosen.folder });
      } catch { /* A temporary project-list failure must not discard the saved choice. */ }
      finally { restoring.current = false; }
    })();
  }, [store.ready, store.error, store.sessions, store, toast]);

  const activeSession = target.kind === "session" ? target.id : undefined;
  const session = activeSession ? store.sessions.find((s) => s.id === activeSession) : undefined;
  const decisionCount = store.sessions.reduce((sum, item) => sum + (item.state === "waiting" ? 1 : item.state === "running" ? item.asking ?? 0 : 0), 0);
  const workers = activeSession ? store.sessions.filter((s) => s.parentSessionId === activeSession) : [];
  useEffect(() => { setOverviewOpen(false); }, [activeSession, page, detailsOpen]);
  const timeline = activeSession ? store.timelines.get(activeSession) : undefined;
  const running = activeSession ? store.isRunning(activeSession) : false;
  const toolRunning = timeline?.rows.some((r) => r.kind === "tool" && r.state === "running") ?? false;
  const status = activeSession && !page ? headerState(running, session?.state, timeline?.waiting !== undefined || timeline?.heldOpen !== undefined || timeline?.stoppedFor !== undefined, toolRunning, timeline?.lastTurnEnd?.reason, timeline?.connection?.reason) : undefined;
  const homeName = page?.kind === "home" ? (store.sessions.find((s) => s.environmentId === page.environmentId)?.environmentName ?? "Project") : undefined;
  const envName = page?.kind === "environment" ? (page.id ? (store.environments.find((e) => e.id === page.id)?.name ?? "Environment") : "New environment") : undefined;
  const title = page?.kind === "decisions" ? "Waiting for you" : page?.kind === "board" ? "Overnight board" : page?.kind === "skills" ? "Skills" : page?.kind === "memory" ? "Memory" : page?.kind === "knowing" ? "Project knowledge" : page?.kind === "mcp" ? "MCP servers" : page?.kind === "environments" ? "Environments" : envName !== undefined ? envName : homeName !== undefined ? `${homeName}: home` : target.kind === "draft" ? "New session" : (session?.title ?? timeline?.title ?? "");
  const openSession = (id: string) => {
    placed.current = true;
    const opened = store.sessions.find((item) => item.id === id);
    if (opened) saveProject(opened.sources?.[0] ?? opened.folders[0] ?? "", opened.environmentId ?? undefined);
    setPage(undefined);
    setTarget({ kind: "session", id });
  };
  const focusDraft = useRef(false);
  const showDraft = useCallback((folder: string | null, environmentId?: string) => {
    placed.current = true;
    if (folder) saveProject(folder, environmentId);
    focusDraft.current = true;
    setPage(undefined);
    setTarget(environmentId ? { kind: "draft", folder, environmentId } : { kind: "draft", folder });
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
  // Browser activity takes the Browser tab to the front while the user has details open.
  const environmentId = timeline?.environmentId;
  useEffect(() => {
    if (!detailsOpen) return;
    const browser = bridge()?.browser;
    const stopReveal = browser?.onReveal((r) => {
      if (environmentId && r.environmentId === environmentId) setTab("browser");
    });
    const stopDismiss = browser?.onDismiss((r) => {
      if (environmentId && r.environmentId === environmentId) closeDetails();
    });
    return () => { stopReveal?.(); stopDismiss?.(); };
  }, [environmentId, detailsOpen, closeDetails]);

  useEffect(() => {
    if (page) closeDetails();
  }, [page, closeDetails]);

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
      else if (key === "j" || (key === "b" && event.shiftKey)) {
        if (!page) togglePanel();
      }
      else if (key === ",") openSettings();
      else if (key === "n") newSession();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, togglePanel, newSession, page]);

  const commands = useMemo<Command[]>(
    () => [
      { id: "new", group: "Actions", label: "New session", shortcut: "Ctrl N", icon: <Plus aria-hidden className="size-4" />, run: () => newSession() },
      { id: "open", group: "Actions", label: "Open a folder…", icon: <FolderOpen aria-hidden className="size-4" />, run: () => void pickFolder() },
      { id: "project-new", group: "Actions", label: "New project…", icon: <Plus aria-hidden className="size-4" />, run: () => void pickFolder(true) },
      { id: "sidebar", group: "Actions", label: "Toggle the sidebar", shortcut: "Ctrl B", icon: <PanelLeft aria-hidden className="size-4" />, run: toggleSidebar },
      ...(!page ? [{ id: "panel", group: "Actions", label: "Toggle Session details", shortcut: "Ctrl J", icon: <PanelRight aria-hidden className="size-4" />, run: togglePanel }] : []),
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
      ...(!page ? PANEL_TABS : []).map((t) => ({ id: `tab-${t.id}`, group: "Panel", label: `Show ${t.label}`, icon: t.icon, run: () => openTab(t.id) })),
      ...store.sessions.map((s) => ({ id: `go-${s.id}`, group: "Sessions", label: s.title, keywords: s.environmentName, icon: <MessageSquare aria-hidden className="size-4" />, run: () => openSession(s.id) })),
    ],
    [toggleSidebar, togglePanel, newSession, pickFolder, openTab, store.sessions, store.learning, session, page],
  );

  const sidebar = (
    <Sidebar
      compact={false}
      onAccount={() => openSettings("account")}
      sessions={store.sessions}
      activeSession={activeSession}
      error={store.error}
      onOpenSession={openSession}
      onNewSession={() => newSession()}
      onNewIn={(folder, environmentId) => newSession(folder, environmentId)}
      onPalette={() => setPaletteOpen(true)}
      onDeleted={(id) => {
        if (activeSession === id) newSession();
      }}
      onHome={(environmentId) => setPage({ kind: "home", environmentId })}
      activePage={page}
    />
  );
  const latestProof = timeline?.cards.at(-1);
  const lastProof = latestProof?.card;
  const changedFiles = lastProof?.files.length ?? 0;
  const checks = lastProof?.checks.filter((check) => typeof check.result === "object") ?? [];
  const checksPassed = checks.length > 0 && checks.every((check) => typeof check.result === "object" && check.result.ok);
  const checksFailed = checks.some((check) => typeof check.result === "object" && !check.result.ok);

  return (
    <div className="relative flex h-full min-w-0 flex-col overflow-hidden bg-background" data-testid="frame">
      <div className="app-drag caption-gap flex h-11 shrink-0 items-center gap-5 border-b pl-4 shell-plane">
        <Wordmark opening={opening} onOpened={endOpening} />
        <DesktopMenus commands={commands} detailsOpen={detailsOpen} sidebarOpen={showSidebar} onPalette={() => setPaletteOpen(true)} />
        <span className="min-w-2 flex-1" />
      </div>
      <div className="relative flex min-h-0 flex-1 overflow-hidden shell-plane">
        <nav aria-label="Cairn destinations" className="destination-rail flex w-12 shrink-0 flex-col items-center gap-1 border-r py-2" data-testid="destination-rail" data-region="sidebar">
          <IconButton label={showSidebar ? "Hide session navigation (Ctrl+B)" : "Show session navigation (Ctrl+B)"} tooltipPlacement="right" onClick={toggleSidebar} aria-keyshortcuts="Control+B" aria-expanded={showSidebar} aria-controls="workspace-navigation">
            <PanelLeft aria-hidden className="size-4" />
          </IconButton>
          <div className="my-1 h-px w-7 bg-border" />
          {([
            { label: "Waiting for you", testId: "decisions-button", icon: <CircleHelp aria-hidden className="size-4" />, active: page?.kind === "decisions", run: () => setPage({ kind: "decisions" }), count: decisionCount },
            { label: "Overnight board", testId: "board-button", icon: <MapIcon aria-hidden className="size-4" />, active: page?.kind === "board", run: () => setPage({ kind: "board" }) },
            { label: "Environments", testId: "environments-button", icon: <Boxes aria-hidden className="size-4" />, active: page?.kind === "environments" || page?.kind === "environment", run: () => setPage({ kind: "environments" }) },
            { label: "Skills", testId: "skills-button", icon: <Sparkles aria-hidden className="size-4" />, active: page?.kind === "skills", run: () => setPage({ kind: "skills" }) },
            { label: "Memory", testId: "memory-button", icon: <Brain aria-hidden className="size-4" />, active: page?.kind === "memory", run: () => setPage({ kind: "memory" }) },
            { label: "Project knowledge", testId: "knowing-button", icon: <GraduationCap aria-hidden className="size-4" />, active: page?.kind === "knowing", run: () => setPage({ kind: "knowing" }) },
            { label: "MCP", testId: "mcp-button", icon: <Plug aria-hidden className="size-4" />, active: page?.kind === "mcp", run: () => setPage({ kind: "mcp" }) },
            { label: "Settings", testId: "settings-button", icon: <Settings aria-hidden className="size-4" />, active: false, run: () => openSettings() },
          ] satisfies { label: string; testId: string; icon: React.ReactNode; active: boolean; run: () => void; count?: number }[]).map((destination) => <span key={destination.label} className="relative">
            <IconButton label={destination.label} tooltipPlacement="right" onClick={destination.run} aria-current={destination.active ? "page" : undefined} data-testid={destination.testId} className={destination.active ? "bg-info-soft text-info" : undefined}>{destination.icon}</IconButton>
            {destination.count !== undefined && destination.count > 0 && <span data-testid="decisions-count" className="absolute -top-1 -right-1 min-w-4 rounded-full bg-warning px-1 text-center text-[10px] leading-4 text-white tabular-nums">{destination.count}</span>}
          </span>)}
        </nav>
        <aside hidden={!showSidebar} aria-label="Session navigation" inert={detailsOpen && detailsWide} className={`workspace-sidebar flex min-w-0 shrink-0 flex-col border-r ${showSidebar && !sidebarInline ? "workspace-sidebar-drawer" : ""}`} data-testid="sidebar">
          <div className="min-h-0 flex-1" id="workspace-navigation">{sidebar}</div>
        </aside>

        <main className="workspace-main relative flex min-w-0 flex-1 flex-col" aria-label="Session">
          <header ref={sessionHeader} className="session-header flex h-12 shrink-0 items-center gap-2 border-b px-3 sm:px-4">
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
              {!page && (
                <>
                  {activeSession && <button ref={overviewButton} type="button" className="session-details-trigger session-overview-compact" onClick={() => setOverviewOpen((open) => !open)} aria-label="Session overview" aria-expanded={overviewOpen} aria-controls="session-overview" title="Session overview">
                    <Users aria-hidden className="size-4" />
                  </button>}
                  <button ref={detailsButton} type="button" className="session-details-trigger" onClick={togglePanel} aria-label="Session details" aria-expanded={detailsOpen} aria-controls={detailsOpen ? "session-details" : undefined} aria-keyshortcuts="Control+J" title="Session details (Ctrl+J)">
                    <PanelRight aria-hidden className="size-4" />
                  </button>
                </>
              )}
            </div>
          </header>
          <div className="relative flex min-h-0 flex-1">
            <div className="min-h-0 min-w-0 flex-1" inert={detailsOpen}>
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
            {activeSession && !page && <aside ref={overviewRef} id="session-overview" data-compact-open={overviewOpen || undefined} className="session-overview" aria-label="Session overview" inert={detailsOpen}>
              <header className="session-overview-header">
                <h2>Session overview</h2>
              </header>
              <div className="session-overview-content">
                <div className="session-overview-label">Current work</div>
                <div className="session-overview-row">{status ? STATUS[status].text : "No active work"}</div>
                {changedFiles > 0 && <button type="button" className="session-overview-row session-summary" onClick={() => openTab("changes")}>
                  <FileDiff aria-hidden className="size-4" /><span>{changedFiles} {changedFiles === 1 ? "file" : "files"} changed</span>
                </button>}
                {(checksPassed || checksFailed) && <button type="button" className={cx("session-overview-row session-summary", checksPassed ? "text-success" : "text-danger")} onClick={() => openTab("proof", latestProof?.id)}>
                  <BadgeCheck aria-hidden className="size-4" /><span>{checksPassed ? "Checks passed" : "Checks failed"}</span>
                </button>}
                {workers.length > 0 && <section aria-label="Worker sessions">
                  <div className="session-overview-label">Workers</div>
                  <ul className="max-h-64 overflow-y-auto p-1">
                    {workers.map((worker) => <li key={worker.id}><button type="button" className="session-overview-row worker-status-row" onClick={() => openSession(worker.id)}>
                      <span className={`worker-dot worker-dot-${worker.state}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-left" dir={blockDirection(worker.title)}>{worker.title}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{worker.state === "done" ? "Complete" : worker.state === "running" ? "Working" : worker.state === "waiting" ? "Waiting" : worker.state === "failed" ? "Failed" : worker.state === "stopped" || worker.state === "cancelled" ? "Stopped" : worker.state === "interrupted" ? "Interrupted" : "New"}</span>
                    </button></li>)}
                  </ul>
                </section>}
                <Menu label="More session views" align="start" triggerClassName="session-overview-row" trigger={<><MoreHorizontal aria-hidden className="size-4" /><span>More views</span></>} items={PANEL_TABS.map((item) => ({ id: item.id, label: item.label, onSelect: () => openTab(item.id) }))} />
              </div>
            </aside>}
          </div>
        </main>

        {detailsPresence.mounted && (
          <aside
            ref={detailsRef}
            id="session-details"
            aria-label="Session details"
            inert={!detailsOpen}
            data-testid="panel"
            data-state={detailsPresence.state}
            data-wide={detailsWide || undefined}
            className="session-details absolute bottom-0 right-0 top-12 z-30 flex min-w-0 flex-col bg-card"
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) detailsPresence.onAnimationEnd();
            }}
          >
            <div className="flex h-12 shrink-0 items-center gap-1 border-b pl-4 pr-2.5">
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Session details</h2>
              {(tab === "changes" || tab === "browser" || detailsWide) && (
                <IconButton label={detailsWide ? "Restore details width" : "Expand details to full width"} onClick={() => setDetailsWide((wide) => !wide)} aria-pressed={detailsWide}>
                  {detailsWide ? <Minimize2 aria-hidden className="size-4" /> : <Maximize2 aria-hidden className="size-4" />}
                </IconButton>
              )}
              <IconButton label="Close Session details (Ctrl+J)" onClick={closeDetails} aria-keyshortcuts="Control+J">
                <X aria-hidden className="size-4" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1" data-region="panel">
              <Panel tab={tab} onTab={(id) => { setTab(id); setProofId(undefined); }} sessionId={activeSession} active={detailsOpen} proofId={proofId} changesEntry={changesEntry} />
            </div>
          </aside>
        )}
      </div>

      <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      <SettingsDialog
        open={settingsOpen}
        section={settingsSection}
        onClose={() => setSettingsOpen(false)}
        projectId={page?.kind === "home" ? page.environmentId : (session?.environmentId ?? (target.kind === "draft" ? target.environmentId : undefined) ?? undefined)}
        onOpenPage={(p) => setPage({ kind: p })}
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
    const target = region === "sidebar"
      ? document.querySelector<HTMLElement>(`[data-testid="destination-rail"] button`)
      : document.querySelector<HTMLElement>(`[data-region="${region}"] ${REGION_TARGET[region]}`);
    if (target && !target.closest("[inert]") && target.getClientRects().length > 0) {
      target.focus();
      return;
    }
  }
}
