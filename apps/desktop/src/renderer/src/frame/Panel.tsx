import { BadgeCheck, FileDiff as FileDiffIcon, Globe, Layers, ListChecks, MessageSquare, Paperclip, SquareTerminal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ContextItemView, SessionSummary } from "@cairn/protocol";
import { formatDuration, isActivityRow, shortPath, taskState, toolSubject, type Row, type ToolRow } from "../lib/timeline";
import { Changes as SessionChanges } from "./Changes";
import { ProofCard } from "./ProofCard";
import { useLive } from "../live/store";
import { ContextChip, ContextMeter, Segmented, StateIcon, Tabs, formatTokens } from "../ui/controls";
import { BrowserTab } from "./Browser";
import { GitTab } from "./Git";
import { useToast } from "../ui/dialog";
import { NoticeParts } from "../ui/notice";
import { cx } from "../ui/presence";

export const PANEL_TABS = [
  { id: "changes", label: "Changes", icon: <FileDiffIcon aria-hidden className="size-3.5" /> },
  { id: "chats", label: "Created chats", icon: <MessageSquare aria-hidden className="size-3.5" /> },
  { id: "sources", label: "Sources", icon: <Paperclip aria-hidden className="size-3.5" /> },
  { id: "browser", label: "Browser", icon: <Globe aria-hidden className="size-3.5" /> },
  { id: "context", label: "Context", icon: <Layers aria-hidden className="size-3.5" /> },
  { id: "tasks", label: "Tasks", icon: <ListChecks aria-hidden className="size-3.5" /> },
  { id: "output", label: "Output", icon: <SquareTerminal aria-hidden className="size-3.5" /> },
  { id: "proof", label: "Proof", icon: <BadgeCheck aria-hidden className="size-3.5" /> },
];

export function sessionSources(rows: readonly Row[]) {
  const attachments = rows.flatMap((row) => row.kind === "user" ? row.attachments ?? [] : []);
  return [...new Map(attachments.map((source) => [source.ref, source])).values()];
}

function Sources({ rows }: { rows: readonly Row[] }) {
  const sources = sessionSources(rows);
  return sources.length ? <ul className="divide-y p-3">{sources.map((source) => (
    <li key={source.ref} className="flex items-start gap-2 py-2 text-sm">
      <Paperclip aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <bdi>{source.name ?? source.ref}</bdi>
        {source.name && !source.stored && <p className="text-xs text-muted-foreground" dir="auto">{source.ref}</p>}
      </div>
    </li>
  ))}</ul> : <Empty icon={<Paperclip aria-hidden className="size-4" />} title="No sources">Files and links attached to messages appear here.</Empty>;
}

/** A quiet empty state: what this place will hold, in one line, and nothing that pretends to work. */
function Empty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-8 text-center">
      <span className="flex size-9 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs">{icon}</span>
      <p className="text-[13px] font-medium">{title}</p>
      <p className="max-w-64 text-[12.5px] text-pretty text-muted-foreground">{children}</p>
    </div>
  );
}


const KIND_WORD: Record<string, string> = {
  read_file: "File",
  write_file: "File",
  edit_file: "File",
  list_dir: "Folder",
  glob: "Files",
  grep: "Search",
  run_command: "Command",
  fetch_url: "Page",
  browser_open: "Page",
  browser_read: "Page",
  browser_console: "Console",
  browser_network: "Requests",
  read_output: "Output",
  ask_user: "Answer",
};

function chipKind(item: ContextItemView): string {
  // A refused call never ran: what is in context is the refusal, not a file (P8, defect c).
  if (item.kind === "result" && item.status === "refused") return "Refused";
  if (item.kind === "result") return KIND_WORD[item.tool ?? ""] ?? "Result";
  return item.kind === "user" ? "Message" : item.kind === "assistant" ? "Reply" : "Summary";
}

/**
 * Context you can touch (brief §6.2 principle 2): every item the model is sent, as a chip with its share of the budget;
 * pin keeps it through compaction, drop takes it out. The system prompt and tools are always in and said once.
 */
function Context({ sessionId }: { sessionId: string }) {
  const store = useLive();
  const toast = useToast();
  const ctx = store.contexts.get(sessionId);
  useEffect(() => {
    void store.refreshContext(sessionId);
  }, [sessionId, store]);
  const folders = store.timelines.get(sessionId)?.folders ?? [];
  const items = useMemo(() => [...(ctx?.items ?? [])].sort((a, b) => b.tokens - a.tokens), [ctx]);
  if (!ctx)
    return (
      <Empty icon={<Layers aria-hidden className="size-4" />} title="Context not available">
        The context shows once the session's model can be reached.
      </Empty>
    );
  const touch = async (item: ContextItemView, action: "pinned" | "unpinned" | "dropped") => {
    try {
      await store.op({ op: "touch", sessionId, itemId: item.id, action });
      await store.refreshContext(sessionId);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    }
  };
  const inside = items.filter((i) => i.state === "in" || i.state === "trimmed");
  const outside = items.filter((i) => i.state === "dropped" || i.state === "summarised");
  const used = ctx.fixedTokens + inside.reduce((n, i) => n + i.tokens, 0);
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="context-panel">
      <div className="flex items-start justify-between gap-3 px-1">
        <p className="min-w-0 text-[12px] text-muted-foreground">
          {inside.length} items in context · system prompt and {ctx.toolCount} tools always in ({formatTokens(ctx.fixedTokens)})
        </p>
        <span className="shrink-0">
          <ContextMeter used={used} total={ctx.budget} />
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {inside.map((item) => (
          <ContextChip
            key={item.id}
            wide
            kind={chipKind(item)}
            label={chipLabel(item, folders)}
            share={item.tokens / ctx.budget}
            pinned={item.pinned}
            onPin={() => void touch(item, item.pinned ? "unpinned" : "pinned")}
            onDrop={() => void touch(item, "dropped")}
          />
        ))}
      </div>
      {outside.length > 0 && (
        <>
          <p className="mt-1 px-1 text-[12px] text-muted-foreground">Out of context: dropped by you, or summarised to save room. Pin one to keep it in full.</p>
          <ul className="flex flex-col gap-0.5">
            {outside.map((item) => (
              <li key={item.id} className="flex h-7 min-w-0 items-center gap-2 rounded-lg px-1 text-[12px] text-muted-foreground">
                <span className="w-16 shrink-0 text-[10.5px] font-medium tracking-[0.02em] uppercase">{chipKind(item)}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{shortPath(item.label, folders)}</span>
                <span className="shrink-0">{item.state === "dropped" ? "Dropped" : "Summarised"}</span>
                <button type="button" onClick={() => void touch(item, "pinned")} className="shrink-0 rounded-md px-1.5 py-0.5 text-foreground/80 hover:bg-accent">
                  Pin
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** What a chip says: the path or command, or for a refused read what it is: a refusal, with no file content. */
function chipLabel(item: ContextItemView, folders: readonly string[]): string {
  const subject = shortPath(item.label, folders);
  if (item.kind !== "result" || item.status !== "refused") return subject;
  // Kind "Refused" says what it is; the label says the file was not read, so no content of it is in context.
  return `${subject} · ${item.tool === "read_file" ? "not read" : "not run"}`;
}

function Tasks({ sessionId }: { sessionId: string }) {
  const store = useLive();
  const tasks = store.timelines.get(sessionId)?.tasks ?? [];
  const running = store.isRunning(sessionId);
  if (tasks.length === 0)
    return (
      <Empty icon={<ListChecks aria-hidden className="size-4" />} title="No task list yet">
        When the model plans its work, its steps show here with their state and time.
      </Empty>
    );
  return (
    <ol className="flex flex-col p-2">
      {tasks.map((t) => (
        <li key={t.id} className="flex h-9 items-center gap-2.5 rounded-lg px-2 text-[13px]">
          <StateIcon state={taskState(t, running)} />
          <span className={cx("min-w-0 flex-1 truncate", t.state === "pending" && "text-muted-foreground")} dir="auto">
            {t.text}
          </span>
          {taskState(t, running) === "unfinished" && <span className="shrink-0 text-[11.5px] text-warning">Not finished</span>}
          {t.startedAt !== undefined && t.endedAt !== undefined && <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">{formatDuration(t.endedAt - t.startedAt)}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Every command of the session, newest first, with its output. */
function Output({ rows, history }: { rows: ToolRow[]; history: Row[] }) {
  const commands = rows.filter((r) => r.tool === "run_command").reverse();
  if (commands.length === 0 && history.length === 0)
    return (
      <Empty icon={<SquareTerminal aria-hidden className="size-4" />} title="No commands yet">
        Commands the agent runs show here with their output.
      </Empty>
    );
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="output-panel">
      {history.length > 0 && (
        <details className="min-w-0 rounded-lg border px-2 py-1.5" data-testid="activity-history">
          <summary className="cursor-pointer text-sm">Model activity ({history.length})</summary>
          {history.map((row) => row.kind === "thinking" ? (
            <details className="py-1 text-xs" key={row.id} data-row="thinking">
              <summary className="cursor-pointer">Thinking</summary>
              <p className="whitespace-pre-wrap break-words" dir="auto">{row.text || "Reasoning details unavailable."}</p>
            </details>
          ) : row.kind === "notice" ? (
            <details className="py-1 text-xs" key={row.id} data-row="notice" data-notice={row.icon}>
              <summary className="cursor-pointer break-words">{row.text}</summary>
              {row.notice ? <NoticeParts notice={row.notice} /> : <p className="break-words">{row.detail}</p>}
            </details>
          ) : null)}
        </details>
      )}
      {commands.map((c) => (
        <section key={c.callId} className="min-w-0">
          <p className="flex min-w-0 items-center gap-2 px-1 pb-1 text-[12px]">
            <span className="min-w-0 flex-1 truncate font-mono">$ {toolSubject(c)}</span>
            {c.exitCode !== undefined && <span className={cx("shrink-0 font-mono", c.exitCode === 0 ? "text-success" : "text-danger")}>exit {c.exitCode}</span>}
          </p>
          <pre dir="ltr" data-selectable className="max-h-72 overflow-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[11.5px] leading-[1.65] whitespace-pre-wrap break-words text-muted-foreground">
            {c.output || (c.refused ? `Refused: ${c.refused.reason}` : c.state === "running" ? "No output yet." : "No output.")}
          </pre>
        </section>
      ))}
    </div>
  );
}

/** Every proof card of the session, newest first (principle 1). */
function Proof({ sessionId, onOpenTab, proofId }: { sessionId: string; onOpenTab: (tab: string) => void; proofId: string | undefined }) {
  const store = useLive();
  const t = store.timelines.get(sessionId);
  const cards = [...(t?.cards ?? [])].reverse();
  const selected = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [proofId, cards.length]);
  if (cards.length === 0)
    return (
      <Empty icon={<BadgeCheck aria-hidden className="size-4" />} title="No proof yet">
        A task that changes files ends here with its proof: the checks that ran, their real results, and what changed.
      </Empty>
    );
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="proof-panel">
      {cards.map((c, i) => (
        <div key={c.id} ref={c.id === proofId ? selected : undefined} className="flex flex-col gap-1">
          <p className="px-1 text-[11.5px] text-muted-foreground">{`${i === 0 ? "Latest task · " : ""}${new Date(c.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}</p>
          <ProofCard card={c.card} folders={t?.folders ?? []} sessionId={sessionId} compact onReview={c.card.files.length > 0 ? () => onOpenTab("changes") : undefined} />
        </div>
      ))}
    </div>
  );
}

/** The right panel (brief §6.1): Changes, Browser, Context, Tasks, Output, Proof, for the open session. */
const CHANGES_VIEWS = [
  { value: "session", label: "This session" },
  { value: "git", label: "Git" },
] as const;

export function Panel({ tab, onTab, sessionId, active = true, proofId, changesEntry = 0, workers = [], onOpenSession }: { tab: string; onTab: (id: string) => void; sessionId: string | undefined; active?: boolean; proofId?: string | undefined; changesEntry?: number; workers?: SessionSummary[]; onOpenSession?: (id: string) => void }) {
  const store = useLive();
  const [changesChoice, setChangesChoice] = useState<{ entry: number; view: "session" | "git" }>();
  const changesView = changesChoice?.entry === changesEntry ? changesChoice.view : "session";
  const rows = (sessionId ? store.timelines.get(sessionId)?.rows : undefined) ?? [];
  const tools = rows.filter((r): r is ToolRow => r.kind === "tool");
  const environmentId = sessionId ? store.timelines.get(sessionId)?.environmentId || undefined : undefined;
  // P11: a session whose environment was removed has no browser any more (the list's environment is then null).
  const removed = sessionId !== undefined && store.sessions.find((s) => s.id === sessionId)?.environmentId === null;
  const none = (icon: ReactNode) => (
    <Empty icon={icon} title="No session open">
      Open or start a session to see it here.
    </Empty>
  );
  return (
    <Tabs
      label="Session panel"
      tabs={PANEL_TABS.map(({ id, label }) => ({ id, label }))}
      value={tab}
      onChange={onTab}
      className="h-full"
      listClassName="session-details-tabs h-10 shrink-0 border-b px-2"
    >
      {/* A scroller is reachable by keyboard (it may hold nothing focusable), so it is a named region with a ring. */}
      <div className="h-full overflow-x-hidden overflow-y-auto outline-offset-[-2px]" tabIndex={0} role="region" aria-label={`${PANEL_TABS.find((t) => t.id === tab)?.label ?? ""} panel`}>
        {tab === "changes" &&
          (sessionId ? (
            <div className="flex h-full flex-col">
              <div className="flex shrink-0 justify-center border-b px-3 py-2">
                <Segmented label="Show" options={CHANGES_VIEWS} value={changesView} onChange={(view) => setChangesChoice({ entry: changesEntry, view })} testId="changes-view" />
              </div>
              {changesView === "git" ? (
                <GitTab key={sessionId} sessionId={sessionId} />
              ) : (
                <div className="min-h-0 flex-1">
                  <SessionChanges
                    sessionId={sessionId}
                    onEmpty={
                      <Empty icon={<FileDiffIcon aria-hidden className="size-4" />} title="No changes yet">
                        Every file this session changes shows here as one diff, from before the session to now.
                      </Empty>
                    }
                  />
                </div>
              )}
            </div>
          ) : (
            none(<FileDiffIcon aria-hidden className="size-4" />)
          ))}
        {tab === "browser" &&
          (removed ? (
            <Empty icon={<Globe aria-hidden className="size-4" />} title="No browser">
              This session's environment was removed, and its browser with it.
            </Empty>
          ) : environmentId ? (
            <BrowserTab key={environmentId} environmentId={environmentId} active={active} />
          ) : (
            <Empty icon={<Globe aria-hidden className="size-4" />} title="No session open">
              Each environment has its own browser, with its own cookies. Open a session to use it.
            </Empty>
          ))}
        {tab === "chats" && (workers.length ? <ul className="divide-y p-3">{workers.map((worker) => (
          <li key={worker.id}><button type="button" className="overview-entry" onClick={() => onOpenSession?.(worker.id)}>
            <bdi className="min-w-0 flex-1 truncate">{worker.title}</bdi><span className="capitalize">{worker.state}</span>
          </button></li>
        ))}</ul> : <Empty icon={<MessageSquare aria-hidden className="size-4" />} title="No created chats">Worker chats appear here when the session creates them.</Empty>)}
        {tab === "sources" && <Sources rows={rows} />}
        {tab === "context" && (sessionId ? <Context sessionId={sessionId} /> : none(<Layers aria-hidden className="size-4" />))}
        {tab === "tasks" && (sessionId ? <Tasks sessionId={sessionId} /> : none(<ListChecks aria-hidden className="size-4" />))}
        {tab === "output" && (sessionId ? <Output rows={tools} history={rows.filter(isActivityRow)} /> : none(<SquareTerminal aria-hidden className="size-4" />))}
        {tab === "proof" && (sessionId ? <Proof sessionId={sessionId} onOpenTab={(id) => { setChangesChoice(undefined); onTab(id); }} proofId={proofId} /> : none(<BadgeCheck aria-hidden className="size-4" />))}
      </div>
    </Tabs>
  );
}
