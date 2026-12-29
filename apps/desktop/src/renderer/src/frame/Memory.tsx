/**
 * Cairn's memory in the window (M1, Ramin's policy item 10). The Memory page: every memory with where it came from and
 * when, edit and delete, filters by layer, kind and project, search; a switch for all of memory and one per project;
 * "Forget everything about this project" and "Forget everything", each asked first with what it means; the texts
 * skipped because they looked like a secret; and when memory was last tidied. In a session: "N memories were used",
 * opening to which ones and why each came, and what the filing step kept.
 *
 * A memory is data Cairn keeps, never an instruction and never a permission: the page says so, and nothing on it can
 * change a mode, a rule or a lock.
 */
import { Archive, Brain, ChevronDown, ChevronRight, Filter, FolderClosed, PenLine, Search, ShieldAlert, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MemoryLayer, MemoryOverview, MemoryType, MemoryView } from "@cairn/protocol";
import type { MemoryRow } from "../lib/timeline";
import { WorkspaceHeader, WorkspacePage, WorkspaceMessage } from "../ui/workspace-page";
import { useLive } from "../live/store";
import { Badge, Button, Segmented } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { cx } from "../ui/presence";
import { when } from "./Sidebar";
import { Switch } from "./Skills";
import { COLUMN } from "./TimelineRows";

const FIELD =
  "w-full min-w-0 rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15";

export const LAYER_WORD: Record<MemoryLayer, string> = { person: "You", project: "This project", history: "History" };
const TYPE_WORD: Record<MemoryType, string> = { correction: "Correction", preference: "Preference", decision: "Decision", forbidden: "Not to do", command: "Command", location: "Where things are", lesson: "Lesson", task: "Past task", note: "Note", note_decision: "Project note: decision", note_forbidden: "Project note: never", note_reason: "Project note: why", answer: "Your answer to a question" };
const ORIGIN_WORD: Record<MemoryView["origin"], string> = { person: "your own words or actions", tool: "a command's result", file: "a file", web: "a web page", mcp: "UpFork", model: "the model's proposal", app: "Cairn" };
const KIND_WORD = { card: "on the memory card", task: "recalled for this task", tool: "found by the model's recall" } as const;

// ─── In a session ────────────────────────────────────────────────────────────────────────────────────────────

export function MemoryRowView({ row }: { row: MemoryRow }) {
  const store = useLive();
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<MemoryView[] | undefined>(undefined);
  const ids = row.recalled?.items.map((i) => i.memoryId) ?? row.filed?.filed.map((f) => f.memoryId) ?? [];
  const toggle = () => {
    setOpen((o) => !o);
    if (!found && ids.length > 0) store.op({ op: "memory.get", ids: ids.slice(0, 50) }).then((r) => setFound(r.memories), () => setFound([]));
  };
  const n = ids.length;
  const title =
    row.variant === "used"
      ? n === 0
        ? "No memory was used"
        : `${n} ${n === 1 ? "memory was" : "memories were"} used`
      : n === 0
        ? "Nothing was remembered from this task"
        : `Cairn remembered ${n} ${n === 1 ? "thing" : "things"} from this task`;
  const sub = row.recalled ? KIND_WORD[row.recalled.kind] : "by its own rules, from this task's events";
  const stale = row.recalled?.stale ?? 0;
  const secret = row.filed?.skippedSecret ?? 0;
  return (
    <div className={cx(COLUMN, "py-1")} data-row="memory" data-testid={row.variant === "used" ? "memory-used-row" : "memory-filed-row"} data-count={n} data-kind={row.recalled?.kind ?? "filed"}>
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-left text-[12.5px] text-muted-foreground transition-colors duration-150 hover:text-foreground" data-testid="memory-row-toggle">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-info-soft text-info">
          <Brain aria-hidden className="size-3" />
        </span>
        <span className="min-w-0 truncate">
          <span className="font-medium text-foreground/90">{title}</span>
          <span> · {sub}</span>
          {stale > 0 && <span> · {stale} left out: {stale === 1 ? "it names" : "they name"} a file that no longer exists</span>}
          {secret > 0 && <span> · {secret} not stored: it looked like a password, key or token</span>}
        </span>
        {n > 0 && (open ? <ChevronDown aria-hidden className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0" />)}
      </button>
      {open && n > 0 && (
        <ul className="mt-1 ml-8 flex flex-col gap-1.5 border-l pl-3" data-testid="memory-row-items">
          {ids.map((id, i) => {
            const m = found?.find((x) => x.id === id);
            const why = row.recalled?.items[i]?.why ?? row.filed?.filed[i]?.how ?? "";
            return (
              <li key={id} className="text-[12.5px]" data-testid="memory-row-item">
                <p dir="auto" className={cx(m ? "text-foreground/90" : "text-muted-foreground italic")}>{found === undefined ? "Reading…" : m ? m.fact : "Deleted since, so it is no longer used."}</p>
                <p className="text-[11.5px] text-subtle-foreground">
                  {m ? `${LAYER_WORD[m.layer]} · ${TYPE_WORD[m.type]} · ` : ""}
                  {why}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ─── The page ────────────────────────────────────────────────────────────────────────────────────────────────

function Section({ title, count, children, testId, action }: { title: string; count?: number | undefined; children: ReactNode; testId: string; action?: ReactNode }) {
  return (
    <section className="workspace-panel" data-testid={testId}>
      <h3 className="flex min-h-10 items-center gap-2 border-b px-3.5 py-1.5 text-[13px] font-medium">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count !== undefined && <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{count}</span>}
        {action}
      </h3>
      {children}
    </section>
  );
}

function MemoryItem({ m, onEdit, onDelete, onOpenSession, onKind }: { m: MemoryView; onEdit: () => void; onDelete: () => void; onOpenSession?: ((id: string) => void) | undefined; onKind: (kind: NonNullable<MemoryView["profileKind"]>) => void }) {
  return (
    <li className="flex min-w-0 items-start gap-3 px-3.5 py-2.5" data-testid="memory-item" data-id={m.id} data-layer={m.layer} data-type={m.type} data-state={m.state}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] break-words" dir="auto" data-testid="memory-fact">
          {m.fact}
        </p>
        {m.detail && (
          <p className="mt-0.5 text-[12.5px] break-words text-muted-foreground" dir="auto">
            {m.detail}
          </p>
        )}
        <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-subtle-foreground">
          <Badge tone={m.layer === "person" ? "info" : "neutral"}>{m.layer === "project" && m.projectName ? m.projectName : LAYER_WORD[m.layer]}</Badge>
          <Badge>{TYPE_WORD[m.type]}</Badge>
          {m.state === "archived" && <Badge tone="warning">Archived</Badge>}
          {m.state === "stale" && <Badge tone="warning">Stale</Badge>}
          {m.edited && <Badge>Edited by you</Badge>}
          {m.proposed && <Badge tone="warning">Proposed: waiting for you</Badge>}
          {m.profileKind && <Badge>{({ standing: "Standing profile", candidate: "Inferred candidate", temporary: "Temporary context", unclassified: "Unclassified legacy entry" } as const)[m.profileKind]}</Badge>}
          <span>
            {m.how} · from {ORIGIN_WORD[m.origin]} · {when(m.createdAt)}
            {m.usedAt ? ` · last used ${when(m.usedAt)}` : " · not used yet"}
          </span>
          {m.sourceSessionId && m.sourceTitle && (
            <button type="button" className="max-w-full truncate underline decoration-dotted underline-offset-2 hover:text-foreground" onClick={() => onOpenSession?.(m.sourceSessionId!)} data-testid="memory-source">
              in “{m.sourceTitle}”
            </button>
          )}
        </p>
        {m.stateWhy && m.state !== "active" && <p className="mt-0.5 text-[11.5px] text-warning">{m.stateWhy}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1 pt-0.5">
        {m.layer === "person" && <Menu label="Profile category" trigger={<span>Category</span>} items={[
          { id: "standing", label: "Standing profile", onSelect: () => onKind("standing") },
          { id: "candidate", label: "Inferred candidate", onSelect: () => onKind("candidate") },
          { id: "temporary", label: "Temporary context", onSelect: () => onKind("temporary") },
          { id: "unclassified", label: "Unclassified", onSelect: () => onKind("unclassified") },
        ]} />}
        <Button size="sm" variant="ghost" onClick={onEdit} aria-label="Edit this memory" data-testid="memory-edit">
          <PenLine aria-hidden className="size-3.5" />
          Edit
        </Button>
        <Button size="sm" variant="ghost" onClick={onDelete} aria-label="Delete this memory" data-testid="memory-delete">
          <Trash2 aria-hidden className="size-3.5" />
          Delete
        </Button>
      </div>
    </li>
  );
}

type LayerFilter = "all" | MemoryLayer;

function ProjectActivity({ projectId, onOpenSession }: { projectId: string; onOpenSession?: ((id: string) => void) | undefined }) {
  const store = useLive();
  const [view, setView] = useState<Extract<import("@cairn/protocol").SessionOpResult, { op: "memory.sharing" }> | undefined>();
  const [error, setError] = useState("");
  const load = useCallback(() => { void store.op({ op: "memory.sharing", projectId }).then(setView, (e: unknown) => setError(String(e))); }, [projectId, store]);
  useEffect(load, [load]);
  const save = (enabled: boolean, entityId?: string) => {
    void store.op({ op: "memory.share", projectId, enabled, ...(entityId ? { entityId } : {}) }).then(load, (e: unknown) => setError(String(e)));
  };
  if (!view) return <p className="px-3 py-2 text-xs text-muted-foreground">{error || "Reading project activity…"}</p>;
  return <div className="w-full space-y-3 px-3 py-2 text-[12.5px]" data-testid="project-activity">
    {error && <p role="alert">{error}</p>}
    <div className="flex items-center gap-2"><Switch on={view.shared} label="Allow this project to be visible to other projects" onChange={(on) => save(on)} /><span>Share this project’s name and work status with other projects. Share references individually below.</span></div>
    <div><p className="font-medium">Work</p>{view.work.length === 0 ? <p className="text-muted-foreground">No recorded work.</p> : <ul>{view.work.map((item) => <li key={item.workId} className="py-1 break-words"><Badge>{item.status === "open" ? "Active" : item.status}</Badge> {item.title}<span className="block text-subtle-foreground">{when(item.eventTime)} · source {item.sourceEventId} · work {item.workId} · <button type="button" className="underline" onClick={() => onOpenSession?.(item.sourceSessionId)}>Open source session</button></span></li>)}</ul>}</div>
    <div><p className="font-medium">References</p>{view.references.length === 0 ? <p className="text-muted-foreground">No current references.</p> : <ul>{view.references.map((ref) => <li key={ref.entityId} className="flex items-start gap-2 py-1"><span className="min-w-0 flex-1 break-words">{ref.text}<span className="block text-subtle-foreground">{ref.kind} · {ref.sourceKind} · revision {ref.revision} · {ref.eventTime ? when(ref.eventTime) : "time unknown"} · recorded {when(ref.recordedAt)} · source {ref.sourceEventId} · <button type="button" className="underline" onClick={() => onOpenSession?.(ref.sourceSessionId)}>Open source session</button></span></span><Switch on={ref.shared} label="Share this reference with other projects" onChange={(on) => save(on, ref.entityId)} /></li>)}</ul>}</div>
  </div>;
}

export function MemoryPage({ onOpenSession }: { onOpenSession?: (id: string) => void }) {
  const store = useLive();
  const toast = useToast();
  const [overview, setOverview] = useState<MemoryOverview | undefined>(undefined);
  const [memories, setMemories] = useState<MemoryView[] | undefined>(undefined);
  const [total, setTotal] = useState(0);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [layer, setLayer] = useState<LayerFilter>("all");
  const [type, setType] = useState<MemoryType | undefined>(undefined);
  const [project, setProject] = useState<string | undefined>(undefined);
  const [activityProject, setActivityProject] = useState<string | undefined>(undefined);
  const [warmup, setWarmup] = useState(false);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<MemoryView | undefined>(undefined);
  const [addingProfile, setAddingProfile] = useState(false);
  const [draft, setDraft] = useState({ fact: "", detail: "" });
  const [deleting, setDeleting] = useState<MemoryView | undefined>(undefined);
  const [forgetting, setForgetting] = useState<{ scope: "project" | "all"; id?: string; name?: string } | undefined>(undefined);
  const fail = useCallback((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }), [toast]);
  const seq = useRef(0);
  useEffect(() => { void store.op({ op: "memory.warm-setting" }).then((result) => setWarmup(result.enabled), () => undefined); }, [store]);

  const loadOverview = useCallback(() => {
    setOverviewFailed(false);
    return store.op({ op: "memory.overview" }).then(
      (r) => setOverview(r.overview),
      () => setOverviewFailed(true),
    );
  }, [store]);
  const loadList = useCallback(() => {
    const mine = ++seq.current;
    setListFailed(false);
    void store
      .op({ op: "memory.list", filter: { ...(layer !== "all" ? { layer } : {}), ...(type ? { type } : {}), ...(project ? { projectId: project } : {}), ...(query.trim() ? { query: query.trim() } : {}), includeArchived: archived, limit: 200 } })
      .then(
        (r) => {
          if (mine !== seq.current) return;
          setMemories(r.memories);
          setTotal(r.total);
        },
        () => {
          if (mine === seq.current) setListFailed(true);
        },
      );
  }, [store, layer, type, project, query, archived]);

  useEffect(() => void loadOverview(), [loadOverview]);
  useEffect(() => {
    const t = setTimeout(loadList, query ? 150 : 0);
    return () => {
      clearTimeout(t);
      seq.current++;
    };
  }, [loadList, query]);
  const refresh = () => {
    void loadOverview();
    loadList();
  };

  // Every project, with memories or not, so its switch can be turned off before anything is filed there.
  const projects = overview?.projects ?? [];
  const projectName = useMemo(() => new Map(overview?.projects.map((p) => [p.id, p.name]) ?? []), [overview]);
  const master = overview?.enabled ?? true;
  const counts = overview?.counts;

  const saveEdit = async () => {
    if (!editing) return;
    try {
      await store.op({ op: "memory.edit", id: editing.id, fact: draft.fact.trim(), ...(draft.detail.trim() ? { detail: draft.detail.trim() } : {}) });
      toast("Saved. The model reads it as you wrote it from the next request on.", { tone: "success" });
      setEditing(undefined);
      refresh();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <WorkspacePage testId="memory-page">
      <WorkspaceHeader title="Memory" icon={<Brain />} actions={
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <span className="text-[12.5px] text-muted-foreground">{master ? "On" : "Off"}</span>
            <Switch on={master} label={`Memory is ${master ? "on" : "off"}`} testId="memory-master" onChange={(on) => store.op({ op: "memory.switch", enabled: on }).then((r) => setOverview(r.overview), fail)} />
          </div>
        }>
        What Cairn remembers about how you work, about each project, and every past task, kept on this computer only and encrypted. Cairn files it by its own rules at the end of each task, mostly from your corrections. A memory is data the model reads, never an instruction: it cannot change a permission, a mode or a lock, and a command in one is always asked about first.
      </WorkspaceHeader>

      {overviewFailed && <WorkspaceMessage retry={() => void loadOverview()}>Cairn couldn’t load the memory settings.</WorkspaceMessage>}
      {overview && !overview.available && (
        <p className="rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-[12.5px]">Memory is encrypted with the key secure storage keeps, and secure storage is locked, so Cairn can neither read nor write memories now. Nothing else stops working.</p>
      )}
      {overview && !master && (
        <p className="rounded-lg border bg-muted/50 px-3 py-2 text-[12.5px] text-muted-foreground" data-testid="memory-off-note">
          Memory is off: Cairn reads nothing from it and files nothing new. What it already holds stays here until you delete it. Sessions show “Memory off”.
        </p>
      )}
      <div className="flex items-center gap-3 rounded-lg border px-3 py-2 text-[12.5px]">
        <Switch on={warmup} label="Prepare suggestions when a session opens" testId="memory-warmup" onChange={(enabled) => { void store.op({ op: "memory.warm-setting", enabled }).then((result) => setWarmup(result.enabled), fail); }} />
        <span>Prepare suggestions when a session opens. This can send an extra model request before you type.</span>
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-[12.5px]">
        <p className="min-w-0 flex-1">Introduce yourself and describe your work or a standing preference. This is kept locally as information you provided.</p>
        <Button size="sm" data-testid="profile-add" disabled={!overview?.available || !master} onClick={() => { setDraft({ fact: "", detail: "" }); setAddingProfile(true); }}>Add to your profile</Button>
      </div>
      {overview && overview.skipped.length > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-[12.5px]" data-testid="memory-skipped">
          <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            {overview.skipped.length === 1 ? "One text was" : `${overview.skipped.length} times a text was`} not stored because it looked like a password, key or token (last {when(overview.skipped[0]!.at)}). Memory never keeps one.
          </span>
        </p>
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Segmented<LayerFilter>
          label="Which memories"
          value={layer}
          onChange={setLayer}
          testId="memory-layer"
          options={[
            { value: "all", label: `All${counts ? ` ${counts.person + counts.project + counts.history}` : ""}` },
            { value: "person", label: `You${counts ? ` ${counts.person}` : ""}` },
            { value: "project", label: `Projects${counts ? ` ${counts.project}` : ""}` },
            { value: "history", label: `History${counts ? ` ${counts.history}` : ""}` },
          ]}
        />
        <Menu
          label="Kind of memory"
          width={200}
          triggerClassName="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[12.5px] text-foreground/85 shadow-xs hover:bg-muted/60"
          trigger={
            <>
              <Filter aria-hidden className="size-3.5 text-muted-foreground" />
              {type ? TYPE_WORD[type] : "Any kind"}
            </>
          }
          items={[{ id: "any", label: "Any kind", onSelect: () => setType(undefined) }, "separator", ...(Object.keys(TYPE_WORD) as MemoryType[]).map((t) => ({ id: t, label: TYPE_WORD[t], onSelect: () => setType(t) }))]}
        />
        <Menu
          label="Project"
          width={240}
          triggerClassName="inline-flex h-8 max-w-[14rem] items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[12.5px] text-foreground/85 shadow-xs hover:bg-muted/60"
          trigger={
            <>
              <FolderClosed aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{project ? (projectName.get(project) ?? "A project") : "Every project"}</span>
            </>
          }
          items={[{ id: "every", label: "Every project", onSelect: () => setProject(undefined) }, ...(projects.length > 0 ? ["separator" as const] : []), ...projects.map((p) => ({ id: p.id, label: p.name, onSelect: () => setProject(p.id) }))]}
        />
        <label className="flex min-w-[10rem] flex-1 items-center gap-2 rounded-lg border bg-card px-2.5 shadow-xs focus-within:border-ring focus-within:ring-4 focus-within:ring-ring/15">
          <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} dir="auto" placeholder="Search memory, e.g. migrations" aria-label="Search memory" className="h-8 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-subtle-foreground" data-testid="memory-search" />
        </label>
        <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <Switch on={archived} label="Show archived memories" onChange={setArchived} testId="memory-archived" />
          Archived
        </span>
      </div>

      <Section title={query.trim() ? `Found for “${query.trim()}”` : "Memories"} count={memories ? total : undefined} testId="memory-list">
        {layer === "person" && <p className="px-3.5 py-2 text-[12px] text-muted-foreground">Profile entries keep their source. Candidates and temporary context are not automatically recalled; classify standing preferences explicitly. Older entries remain unclassified.</p>}
        {listFailed && <WorkspaceMessage retry={loadList}>Cairn couldn’t read the memories.</WorkspaceMessage>}
        {!memories ? (
          !listFailed && <WorkspaceMessage loading>Reading memory…</WorkspaceMessage>
        ) : memories.length === 0 ? (
          <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground" data-testid="memory-empty">
            {query.trim() || type || project || layer !== "all" ? "Nothing matches. Try other words or another filter." : "Nothing yet. Cairn files a memory at the end of a task, for example when you correct the model or state a decision with its reason."}
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {memories.map((m) => (
              <MemoryItem
                key={m.id}
                m={m}
                onOpenSession={onOpenSession}
                onKind={(kind) => { void store.op({ op: "memory.profile-kind", id: m.id, kind }).then(() => refresh(), fail); }}
                onEdit={() => {
                  setDraft({ fact: m.fact, detail: m.detail ?? "" });
                  setEditing(m);
                }}
                onDelete={() => setDeleting(m)}
              />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Projects" count={overview ? projects.length : undefined} testId="memory-projects">
        {!overview ? (
          !overviewFailed && <WorkspaceMessage loading>Reading memory settings…</WorkspaceMessage>
        ) : projects.length === 0 ? (
          <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">No project yet. A project appears here once a session opens its folder.</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {projects.map((p) => {
              const on = !overview?.offProjects.includes(p.id);
              return (
                <li key={p.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3.5 py-2" data-testid="memory-project" data-project={p.name}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{p.name}</span>
                    <span className="text-[11.5px] text-subtle-foreground">{p.count === 1 ? "1 memory" : `${p.count} memories`}{on ? "" : " · memory off for this project"}</span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setForgetting({ scope: "project", id: p.id, name: p.name })} disabled={p.count === 0} data-testid="memory-forget-project">
                    <Archive aria-hidden className="size-3.5" />
                    Forget this project…
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setActivityProject(activityProject === p.id ? undefined : p.id)} aria-expanded={activityProject === p.id}>Work and sharing</Button>
                  <Switch on={on} label={`Memory for ${p.name} is ${on ? "on" : "off"}`} testId="memory-project-switch" onChange={(v) => store.op({ op: "memory.switch", enabled: v, projectId: p.id }).then((r) => setOverview(r.overview), fail)} />
                  {activityProject === p.id && <ProjectActivity projectId={p.id} onOpenSession={onOpenSession} />}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Tidying" testId="memory-tidying">
        <div className="px-3.5 py-2.5 text-[12.5px] text-muted-foreground">
          <p>When the app is idle, never during a task, Cairn merges memories that say the same thing and archives what has not been used for 90 days. A newer memory that says the opposite of an older one archives the older one at once.</p>
          {overview && overview.consolidations.length > 0 ? (
            <ul className="mt-1.5 flex flex-col gap-0.5" data-testid="memory-consolidations">
              {overview.consolidations.slice(0, 5).map((c) => (
                <li key={c.at} className="tabular-nums">
                  {when(c.at)}: merged {c.merged}, archived {c.archived}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5">Not tidied yet.</p>
          )}
        </div>
      </Section>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 px-3.5 py-3">
        <p className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">Forget everything: every memory of you, of every project and of every past task. Your sessions themselves are kept.</p>
        <Button size="sm" onClick={() => setForgetting({ scope: "all" })} data-testid="memory-forget-all">
          <Trash2 aria-hidden className="size-3.5" />
          Forget everything…
        </Button>
      </div>

      <Dialog
        open={addingProfile}
        onClose={() => setAddingProfile(false)}
        title="Add to your profile"
        description="Describe yourself, your work or a standing preference. Cairn records that you entered it here. It remains data, not permission to act."
        width="lg"
        testId="profile-add-dialog"
        actions={<><Button onClick={() => setAddingProfile(false)}>Cancel</Button><Button variant="primary" disabled={!draft.fact.trim()} data-testid="profile-add-save" onClick={() => {
          void store.op({ op: "memory.profile-add", fact: draft.fact.trim(), ...(draft.detail.trim() ? { detail: draft.detail.trim() } : {}) }).then(() => { setAddingProfile(false); refresh(); toast("Added to your profile.", { tone: "success" }); }, fail);
        }}>Save</Button></>}
      >
        <div className="flex flex-col gap-2.5"><label className="flex flex-col gap-1 text-[12px] font-medium text-muted-foreground">About you or how you work
          <textarea value={draft.fact} onChange={(e) => setDraft({ ...draft, fact: e.target.value })} rows={2} maxLength={400} dir="auto" placeholder="For example: I design mobile apps." className={cx(FIELD, "resize-none")} data-testid="profile-add-fact" />
        </label><label className="flex flex-col gap-1 text-[12px] font-medium text-muted-foreground">More detail (optional)
          <textarea value={draft.detail} onChange={(e) => setDraft({ ...draft, detail: e.target.value })} rows={3} maxLength={2000} dir="auto" className={cx(FIELD, "resize-none")} data-testid="profile-add-detail" />
        </label></div>
      </Dialog>

      <Dialog
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
        title="Edit this memory"
        description="Write it as a short fact. The model reads exactly this, marked as something Cairn remembers."
        width="lg"
        testId="memory-edit-dialog"
        actions={
          <>
            <Button onClick={() => setEditing(undefined)}>Cancel</Button>
            <Button variant="primary" onClick={() => void saveEdit()} disabled={!draft.fact.trim()} data-testid="memory-edit-save">
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2.5">
          <label className="flex flex-col gap-1 text-[12px] font-medium text-muted-foreground">
            The fact
            <textarea value={draft.fact} onChange={(e) => setDraft({ ...draft, fact: e.target.value })} rows={2} maxLength={400} dir="auto" className={cx(FIELD, "resize-none")} data-testid="memory-edit-fact" />
          </label>
          <label className="flex flex-col gap-1 text-[12px] font-medium text-muted-foreground">
            More (optional): a reason, an error it fixed
            <textarea value={draft.detail} onChange={(e) => setDraft({ ...draft, detail: e.target.value })} rows={3} maxLength={2000} dir="auto" placeholder="For example: because the deploy reads that folder." className={cx(FIELD, "resize-none")} data-testid="memory-edit-detail" />
          </label>
        </div>
      </Dialog>

      <Dialog
        open={deleting !== undefined}
        onClose={() => setDeleting(undefined)}
        title="Delete this memory?"
        description="It is deleted for good, with anything else Cairn kept from the same message (its task's record). Cairn never files it again from the session it came from, and no session reads it from now on."
        width="sm"
        testId="memory-delete-dialog"
        actions={
          <>
            <Button onClick={() => setDeleting(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              data-testid="memory-delete-confirm"
              onClick={() => {
                const m = deleting;
                setDeleting(undefined);
                if (m) store.op({ op: "memory.delete", id: m.id }).then(() => (toast("Deleted.", { tone: "success" }), refresh()), fail);
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        {deleting && (
          <p className="rounded-lg border bg-muted/50 px-3 py-2 text-[12.5px]" dir="auto">
            {deleting.fact}
          </p>
        )}
      </Dialog>

      <Dialog
        open={forgetting !== undefined}
        onClose={() => setForgetting(undefined)}
        title={forgetting?.scope === "all" ? "Forget everything?" : `Forget everything about ${forgetting?.name ?? "this project"}?`}
        description={
          forgetting?.scope === "all"
            ? "Every memory is deleted for good: how you work, every project's decisions and commands, and every past task's record. Cairn starts again knowing nothing. Your sessions and their files are not touched. This cannot be undone."
            : "This project's memories and its past tasks' records are deleted for good. What Cairn remembers about you in every project stays. Its sessions and files are not touched. This cannot be undone."
        }
        width="sm"
        testId="memory-forget-dialog"
        actions={
          <>
            <Button onClick={() => setForgetting(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              data-testid="memory-forget-confirm"
              onClick={() => {
                const f = forgetting;
                setForgetting(undefined);
                if (f) store.op({ op: "memory.forget", scope: f.scope, ...(f.id ? { projectId: f.id } : {}) }).then((r) => (toast(r.deleted === 1 ? "1 memory forgotten." : `${r.deleted} memories forgotten.`, { tone: "success" }), refresh()), fail);
              }}
            >
              {forgetting?.scope === "all" ? "Forget everything" : "Forget this project"}
            </Button>
          </>
        }
      />
    </WorkspacePage>
  );
}
