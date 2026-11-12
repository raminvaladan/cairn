import { ChevronDown, FolderGit2, Pin, Plus, Search, Settings } from "lucide-react";
import { useState } from "react";
import { ENVIRONMENTS, type MockSession } from "../mock/data";
import { IconButton, Kbd } from "../ui/controls";
import { cx } from "../ui/presence";
import { CoreStatusRow } from "./CoreStatus";

/** UpFork's side-menu row (frontend/src/components/sidebar/sidebar-parts.tsx): icon and label on a soft pill when current. */
const ROW = "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] font-medium tracking-[-0.01em] transition-colors duration-150";

function SessionDot({ state }: { state: MockSession["state"] }) {
  if (state === "running") return <span role="img" aria-label="Working" className="size-1.5 shrink-0 animate-pulse-soft rounded-full bg-info motion-reduce:animate-none" />;
  if (state === "thinking") return <span role="img" aria-label="Thinking" className="size-1.5 shrink-0 animate-pulse-soft rounded-full bg-info motion-reduce:animate-none" />;
  if (state === "reconnecting") return <span role="img" aria-label="Reconnecting" className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />;
  if (state === "waiting") return <span role="img" aria-label="Waiting for you" className="size-1.5 shrink-0 rounded-full bg-warning" />;
  if (state === "failed") return <span role="img" aria-label="Something went wrong" className="size-1.5 shrink-0 rounded-full bg-danger" />;
  return <span aria-hidden className="size-1.5 shrink-0" />;
}

function SessionRow({ session, active, onOpen }: { session: MockSession; active: boolean; onOpen: () => void }) {
  return (
    <li>
      {/* Clickable anywhere on the row (house rule): the whole row is the button. */}
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={onOpen}
        className={cx(
          "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] tracking-[-0.01em] transition-colors duration-150",
          active ? "bg-muted font-medium text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <SessionDot state={session.state} />
        {/* A Persian title keeps its own letter order (dir=auto) but lines up with the English ones (left). */}
        <span className="min-w-0 flex-1 truncate text-left" dir="auto">
          {session.title}
        </span>
        <span className="shrink-0 text-[11.5px] font-normal text-muted-foreground">{session.when}</span>
      </button>
    </li>
  );
}

/**
 * The left sidebar (brief §6.1): search, pinned sessions, environments and their sessions, settings, and the core's
 * state at the bottom. Mock data in P2.
 */
export function Sidebar({
  activeSession,
  onOpenSession,
  onNewSession,
  onSearch,
  onSettings,
}: {
  activeSession: string;
  onOpenSession: (id: string) => void;
  onNewSession: () => void;
  onSearch: () => void;
  onSettings: () => void;
}) {
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const pinned = ENVIRONMENTS.flatMap((e) => e.sessions).filter((s) => s.pinned);
  return (
    <nav aria-label="Sessions" className="flex h-full min-h-0 flex-col" data-region="sidebar">
      <div className="flex shrink-0 flex-col gap-1 px-2 pt-2">
        <button type="button" onClick={onNewSession} aria-keyshortcuts="Control+N" className={cx(ROW, "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}>
          <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">New session</span>
          <Kbd>Ctrl N</Kbd>
        </button>
        <button type="button" onClick={onSearch} aria-keyshortcuts="Control+K" className={cx(ROW, "text-foreground/80 hover:bg-muted/60 hover:text-foreground")}>
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Search and commands</span>
          <Kbd>Ctrl K</Kbd>
        </button>
      </div>

      <div className="fade-y min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-3 [--fade:10px]">
        <h2 className="flex h-7 items-center gap-1.5 pl-2 text-xs font-medium tracking-[-0.01em] text-muted-foreground">
          <Pin aria-hidden className="size-3.5" />
          Pinned
        </h2>
        <ul className="flex flex-col gap-px">
          {pinned.map((s) => (
            <SessionRow key={s.id} session={s} active={s.id === activeSession} onOpen={() => onOpenSession(s.id)} />
          ))}
        </ul>

        <h2 className="mt-4 flex h-7 items-center gap-1.5 pl-2 text-xs font-medium tracking-[-0.01em] text-muted-foreground">Environments</h2>
        <div className="flex flex-col gap-1">
          {ENVIRONMENTS.map((env) => {
            const open = !folded[env.id];
            return (
              <section key={env.id} aria-label={env.name}>
                <div className="group flex items-center">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setFolded((f) => ({ ...f, [env.id]: open }))}
                    className={cx(ROW, "flex-1 text-foreground/80 hover:bg-muted/60 hover:text-foreground")}
                  >
                    <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{env.name}</span>
                    <ChevronDown aria-hidden className={cx("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", !open && "-rotate-90")} />
                  </button>
                  <IconButton size="sm" label={`New session in ${env.name}`} onClick={onNewSession}>
                    <Plus aria-hidden className="size-3.5" />
                  </IconButton>
                </div>
                <div data-open={open || undefined} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-open:grid-rows-[1fr]">
                  <div className="min-h-0 overflow-hidden" inert={!open || undefined}>
                    <ul className="relative ml-[1.05rem] flex flex-col gap-px border-l pt-px pb-1 pl-1.5">
                      {env.sessions.map((s) => (
                        <SessionRow key={s.id} session={s} active={s.id === activeSession} onOpen={() => onOpenSession(s.id)} />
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
        <CoreStatusRow />
      </div>
    </nav>
  );
}
