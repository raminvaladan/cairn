import { MessageSquare, MoreHorizontal, PanelLeft, PanelRight, Plus, RefreshCw, Search, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ENVIRONMENTS, makeTranscript, type TranscriptEvent } from "../mock/data";
import { CairnMark, Wordmark, type MarkMotion } from "../brand/CairnMark";
import type { SessionState } from "../mock/data";
import { Badge, Button, IconButton, Segmented } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { cx, useLayer, usePresence, useScrim } from "../ui/presence";
import { THEME_OPTIONS, useThemeChoice } from "../ui/theme";
import { PANEL_TABS, Panel } from "./Panel";
import { Palette, type Command } from "./Palette";
import { Session } from "./Session";
import { Sidebar } from "./Sidebar";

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
    <div className="absolute inset-0 z-40">
      {/* Over the whole window, top bar included; main dims the caption buttons' backdrop to match (D-P2b-06). */}
      <div aria-hidden data-state={presence.state} data-anim="fade" className="app-no-drag absolute inset-0 bg-scrim" />
      <aside
        ref={ref}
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

const NO_EVENTS: TranscriptEvent[] = [];

const STATUS: Record<SessionState, { motion: MarkMotion; tone: "neutral" | "info" | "warning" | "success" | "danger"; text: string }> = {
  thinking: { motion: "thinking", tone: "info", text: "Thinking" },
  running: { motion: "working", tone: "info", text: "Working" },
  reconnecting: { motion: "loading", tone: "neutral", text: "Reconnecting" },
  waiting: { motion: "waiting", tone: "warning", text: "Waiting for you" },
  done: { motion: "done", tone: "success", text: "Done" },
  failed: { motion: "failed", tone: "danger", text: "Something went wrong" },
};

/**
 * The session's state in its header: the moving mark beside the existing badge. The badge's word carries the meaning;
 * the mark only adds motion (and is still under reduced motion), so nothing is told by motion alone.
 */
function SessionStatus({ state }: { state: SessionState }) {
  const s = STATUS[state];
  return (
    <span className="flex shrink-0 items-center gap-2" data-testid="session-status" data-state={state}>
      <CairnMark size={16} state={s.motion} />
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [activeSession, setActiveSession] = useState("s1");
  // The mark's opening plays once, at launch, on whichever wordmark is showing (D-P2b-08).
  const [opening, setOpening] = useState(true);
  const endOpening = useCallback(() => setOpening(false), []);
  const theme = useThemeChoice();
  const [events, setEvents] = useState<TranscriptEvent[]>(() => makeTranscript(initialEventCount()));
  const toast = useToast();

  const session = ENVIRONMENTS.flatMap((e) => e.sessions.map((s) => ({ ...s, env: e.name }))).find((s) => s.id === activeSession);
  const showSidebar = sidebarInline && sidebarWanted;
  const showPanel = panelInline && panelWanted;

  const toggleSidebar = useCallback(() => (sidebarInline ? setSidebarWanted((v) => !v) : setSidebarDrawer((v) => !v)), [sidebarInline]);
  const togglePanel = useCallback(() => (panelInline ? setPanelWanted((v) => !v) : setPanelDrawer((v) => !v)), [panelInline]);
  const notYet = useCallback((what: string) => toast(`${what} is not built yet.`), [toast]);
  const openSession = (id: string) => {
    setActiveSession(id);
    setSidebarDrawer(false);
  };
  const openTab = (id: string) => {
    setTab(id);
    if (panelInline) setPanelWanted(true);
    else setPanelDrawer(true);
  };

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
      else if (key === ",") setSettingsOpen(true);
      else if (key === "n") notYet("Starting a session");
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, togglePanel, notYet]);

  const commands = useMemo<Command[]>(
    () => [
      { id: "new", group: "Actions", label: "New session", shortcut: "Ctrl N", icon: <Plus aria-hidden className="size-4" />, run: () => notYet("Starting a session") },
      { id: "sidebar", group: "Actions", label: "Toggle the sidebar", shortcut: "Ctrl B", icon: <PanelLeft aria-hidden className="size-4" />, run: toggleSidebar },
      { id: "panel", group: "Actions", label: "Toggle the right panel", shortcut: "Ctrl J", icon: <PanelRight aria-hidden className="size-4" />, run: togglePanel },
      { id: "settings", group: "Actions", label: "Open settings", shortcut: "Ctrl ,", icon: <Settings aria-hidden className="size-4" />, run: () => setSettingsOpen(true) },
      {
        id: "ping",
        group: "Actions",
        label: "Ping the core",
        icon: <RefreshCw aria-hidden className="size-4" />,
        run: () => document.querySelector<HTMLButtonElement>("[data-testid=ping-button]")?.click(),
      },
      ...PANEL_TABS.map((t) => ({ id: `tab-${t.id}`, group: "Panel", label: `Show ${t.label}`, icon: t.icon, run: () => openTab(t.id) })),
      ...ENVIRONMENTS.flatMap((e) =>
        e.sessions.map((s) => ({ id: `go-${s.id}`, group: "Sessions", label: s.title, keywords: e.name, icon: <MessageSquare aria-hidden className="size-4" />, run: () => openSession(s.id) })),
      ),
    ],
    // openTab and openSession close over setters and panelInline only.
    [toggleSidebar, togglePanel, notYet, panelInline],
  );

  const sidebar = (
    <Sidebar
      activeSession={activeSession}
      onOpenSession={openSession}
      onNewSession={() => notYet("Starting a session")}
      onSearch={() => setPaletteOpen(true)}
      onSettings={() => setSettingsOpen(true)}
    />
  );
  const panel = <Panel tab={tab} onTab={setTab} />;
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
          <h2 className="min-w-0 truncate text-[13.5px] font-medium tracking-[-0.01em]" dir="auto">
            {session?.title}
          </h2>
          <span className="hidden shrink-0 text-[12.5px] text-muted-foreground sm:inline">{session?.env} · main</span>
          {session?.state && <SessionStatus state={session.state} />}
          <span className="flex-1" />
          <div className="app-no-drag flex items-center gap-0.5">
            <IconButton label="Command palette (Ctrl+K)" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Control+K">
              <Search aria-hidden className="size-4" />
            </IconButton>
            <Menu
              label="Session actions"
              align="end"
              triggerClassName="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
              trigger={<MoreHorizontal aria-hidden className="size-4" />}
              items={[
                { id: "rename", label: "Rename…", onSelect: () => setRenameOpen(true) },
                { id: "pin", label: "Pin", onSelect: () => toast("Pinned.", { tone: "success" }) },
                { id: "export", label: "Export as JSONL", onSelect: () => notYet("Export") },
                "separator",
                { id: "archive", label: "Archive", danger: true, onSelect: () => toast("Archived.", { action: { label: "Undo", onClick: () => toast("Restored.") } }) },
              ]}
            />
            {!showPanel && (
              <IconButton label="Show the panel (Ctrl+J)" onClick={togglePanel} aria-keyshortcuts="Control+J">
                <PanelRight aria-hidden className="size-4" />
              </IconButton>
            )}
          </div>
        </header>
        <div className="min-h-0 flex-1">
          <Session events={session?.empty ? NO_EVENTS : events} onSend={(text) => setEvents((all) => [...all, { kind: "user", id: `u${all.length}`, text }])} />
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

      <Dialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Settings"
        description="Network and keys arrive with the phases that need them."
        testId="settings-dialog"
        actions={
          <Button variant="primary" onClick={() => setSettingsOpen(false)}>
            Done
          </Button>
        }
      >
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p id="theme-label" className="text-[13.5px] font-medium">
              Theme
            </p>
            <p className="text-[12.5px] text-muted-foreground">
              {theme.choice === "system" ? "Follows Windows' light or dark setting." : `Always ${theme.choice ?? "…"}, whatever Windows uses.`}
            </p>
          </div>
          <Segmented
            label="Theme"
            options={THEME_OPTIONS}
            value={theme.choice}
            testId="theme-choice"
            onChange={(choice) =>
              void theme.setChoice(choice).catch(() => toast("The theme could not be changed.", { tone: "danger" }))
            }
          />
        </div>
        {!theme.saved && <p className="mt-3 text-[12.5px] text-warning">Applied for now, but it could not be saved for the next start.</p>}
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
                setRenameOpen(false);
                toast("Renamed.", { tone: "success" });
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

/** `?events=5000` in the page URL sets the mock transcript's length (the scroll measurement); 120 otherwise. */
function initialEventCount(): number {
  const n = Number(new URLSearchParams(location.search).get("events"));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 20_000) : 120;
}
