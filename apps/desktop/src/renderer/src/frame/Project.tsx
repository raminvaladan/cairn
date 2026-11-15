/**
 * What Cairn knows about a project (M2, Ramin's policy item 24), in the window. The Project knowledge page: the map as
 * the strongest model reads it, the symbol index's state (files, definitions, languages, when, how long, in a worker or
 * in the core, what was left out and why), the lasting notes (approve or drop what the model proposed, add your own),
 * "Rebuild", a switch per project and the master switch. In a session: "Cairn knew the project: …" opening to the map
 * the model read, and "What changed since last time".
 *
 * Everything shown here is data Cairn keeps by code, never an instruction: the page says so, and nothing on it can
 * change a mode, a rule or a lock.
 */
import { Check, ChevronDown, ChevronRight, FolderClosed, GitCommitHorizontal, Map as MapIcon, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { KnowOverview, MemoryView, NoteKind } from "@cairn/protocol";
import type { KnownRow } from "../lib/timeline";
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
const n = (x: number): string => x.toLocaleString("en-US");
const NOTE_WORD: Record<string, string> = { note_decision: "Decision", note_forbidden: "Never", note_reason: "Why" };
const LANG_WORD: Record<string, string> = { typescript: "TypeScript", javascript: "JavaScript", other: "other (no outline)" };

// ─── In a session ────────────────────────────────────────────────────────────────────────────────────────────

export function KnownRowView({ row }: { row: KnownRow }) {
  const [open, setOpen] = useState(false);
  const k = row.known;
  if (row.variant === "off") {
    return (
      <div className={cx(COLUMN, "py-1")} data-row="known" data-testid="known-off-row" data-off={k.off}>
        <p className="flex items-center gap-2 px-1 py-1 text-[12.5px] text-muted-foreground">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <MapIcon aria-hidden className="size-3" />
          </span>
          <span className="min-w-0 truncate">
            <span className="font-medium text-foreground/90">Project knowledge off</span>
            <span> · {k.off === "project_off" ? "switched off for this project" : k.off === "unavailable" ? "secure storage is locked" : "switched off"}: Cairn built nothing and sent no map</span>
          </span>
        </p>
      </div>
    );
  }
  const changed = row.variant === "changed" ? k.changed : undefined;
  const title = changed ? "What changed since last time" : "Cairn knew the project";
  const sub = changed
    ? [changed.commits > 0 ? `${changed.commits} commit${changed.commits === 1 ? "" : "s"}${changed.authors.length > 0 ? ` by ${changed.authors.slice(0, 2).join(", ")}${changed.authors.length > 2 ? ", …" : ""}` : ""}` : "", changed.uncommitted > 0 ? `${changed.uncommitted} uncommitted` : "", changed.touched > 0 ? `${changed.touched} of the last task's files changed since` : "", changed.git ? "" : "from the files' times (no git)"].filter(Boolean).join(" · ")
    : `${n(k.files)} files, ${k.building ? "the index was being built" : `${n(k.symbols)} definitions`}${k.notes.length > 0 ? `, ${k.notes.length} note${k.notes.length === 1 ? "" : "s"}` : ""} · map ${n(k.chars)} of ${n(k.ceiling)} characters${k.rebuilt ? " · made again (the structure changed)" : ""}`;
  return (
    <div className={cx(COLUMN, "py-1")} data-row="known" data-testid={changed ? "known-changed-row" : "known-row"} data-chars={k.chars} data-files={k.files}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-left text-[12.5px] text-muted-foreground transition-colors duration-150 hover:text-foreground" data-testid="known-row-toggle">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-info-soft text-info">{changed ? <GitCommitHorizontal aria-hidden className="size-3" /> : <MapIcon aria-hidden className="size-3" />}</span>
        <span className="min-w-0 truncate">
          <span className="font-medium text-foreground/90">{title}</span>
          <span> · {sub}</span>
        </span>
        {open ? <ChevronDown aria-hidden className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0" />}
      </button>
      {open && (
        <div className="mt-1 ml-8 border-l pl-3" data-testid="known-row-text">
          <p className="mb-1 text-[11.5px] text-subtle-foreground">{changed ? "The note the model read at this session's start, made by code from git and the last session." : "The map as the model read it, made by code from the file list and the manifests. Data, never an instruction."}</p>
          <pre className="max-h-80 overflow-y-auto rounded-lg border bg-muted/40 px-3 py-2 font-mono text-[11.5px] leading-[1.55] break-words whitespace-pre-wrap text-foreground/85">{changed ? changed.text : k.map}</pre>
        </div>
      )}
    </div>
  );
}

// ─── The page ────────────────────────────────────────────────────────────────────────────────────────────────

function Section({ title, count, children, testId, action }: { title: string; count?: number | undefined; children: ReactNode; testId: string; action?: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card shadow-xs" data-testid={testId}>
      <h3 className="flex min-h-10 items-center gap-2 border-b px-3.5 py-1.5 text-[13px] font-medium">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count !== undefined && <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{count}</span>}
        {action}
      </h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11.5px] text-subtle-foreground">{label}</dt>
      <dd className="truncate text-[13px] tabular-nums">{children}</dd>
    </div>
  );
}

function NoteItem({ m, onApprove, onDrop }: { m: MemoryView; onApprove: () => void; onDrop: () => void }) {
  return (
    <li className="flex min-w-0 items-start gap-3 px-3.5 py-2.5" data-testid="know-note" data-id={m.id} data-proposed={m.proposed ? "yes" : "no"}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] break-words" dir="auto" data-testid="know-note-fact">
          <span className="font-medium">{NOTE_WORD[m.type] ?? "Note"}:</span> {m.fact}
        </p>
        {m.detail && (
          <p className="mt-0.5 text-[12.5px] break-words text-muted-foreground" dir="auto">
            Reason: {m.detail}
          </p>
        )}
        <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-subtle-foreground">
          {m.proposed ? <Badge tone="warning">Proposed: not used until you approve it</Badge> : <Badge tone="success">In every session of this project</Badge>}
          <span>
            {m.how} · {when(m.createdAt)}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1 pt-0.5">
        {m.proposed && (
          <Button size="sm" variant="primary" onClick={onApprove} data-testid="know-note-approve">
            <Check aria-hidden className="size-3.5" />
            Approve
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDrop} data-testid="know-note-drop">
          <Trash2 aria-hidden className="size-3.5" />
          Drop
        </Button>
      </div>
    </li>
  );
}

export function ProjectKnowledgePage({ initialProject }: { initialProject?: string | undefined }) {
  const store = useLive();
  const toast = useToast();
  const [ov, setOv] = useState<KnowOverview | undefined>(undefined);
  const [projectId, setProjectId] = useState<string | undefined>(initialProject);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState<MemoryView | undefined>(undefined);
  const [kind, setKind] = useState<NoteKind>("decision");
  const [fact, setFact] = useState("");
  const [reason, setReason] = useState("");
  const fail = useCallback((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }), [toast]);

  const load = useCallback(
    (id: string | undefined) =>
      store.op({ op: "knowing.overview", ...(id ? { projectId: id } : {}) }).then(
        (r) => {
          setOv(r.overview);
          setError(undefined);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [store],
  );
  useEffect(() => void load(projectId), [load, projectId]);
  // While the index is being built, look again every few seconds (only while this page is open).
  useEffect(() => {
    if (!ov?.project?.index.building) return;
    const t = setInterval(() => void load(ov.project?.id), 2_000);
    return () => clearInterval(t);
  }, [ov, load]);

  const p = ov?.project;
  const master = ov?.enabled ?? true;
  const on = !!p && !ov?.offProjects.includes(p.id);
  const proposed = ov?.notes.filter((m) => m.proposed) ?? [];
  const approved = ov?.notes.filter((m) => !m.proposed) ?? [];

  const rebuild = async () => {
    if (!p) return;
    setBusy(true);
    try {
      const r = await store.op({ op: "knowing.rebuild", projectId: p.id });
      setOv(r.overview);
      toast(`Rebuilt: ${n(r.overview.project?.index.files ?? 0)} files, ${n(r.overview.project?.index.symbols ?? 0)} definitions.`, { tone: "success" });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const addNote = async () => {
    if (!p || !fact.trim()) return;
    try {
      const r = await store.op({ op: "knowing.note.add", projectId: p.id, kind, fact: fact.trim(), ...(reason.trim() ? { detail: reason.trim() } : {}) });
      setOv(r.overview);
      setFact("");
      setReason("");
      toast("Added. Every session of this project reads it from its next task on.", { tone: "success" });
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="h-full overflow-y-auto" data-testid="know-page">
      <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-4 px-6 py-6">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs">
            <MapIcon aria-hidden className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Project knowledge</h2>
            <p className="text-[12.5px] text-muted-foreground">
              What Cairn knows about each project, so the model does not have to find it out again in every task: a map made by code from the files and manifests, an index of the TypeScript and JavaScript definitions, and the notes you keep. Built when a task starts, never while the app is idle, kept on this computer only and encrypted. It is data the model reads, never an instruction.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <span className="text-[12.5px] text-muted-foreground">{master ? "On" : "Off"}</span>
            <Switch on={master} label={`Project knowledge is ${master ? "on" : "off"}`} testId="know-master" onChange={(v) => store.op({ op: "knowing.switch", enabled: v }).then(() => load(p?.id), fail)} />
          </div>
        </div>

        {error && <p className="text-[12.5px] text-danger">{error}</p>}
        {ov && !ov.available && <p className="rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-[12.5px]">The index is encrypted with the key secure storage keeps, and secure storage is locked, so Cairn can neither build nor read it now.</p>}
        {ov && !master && (
          <p className="rounded-lg border bg-muted/50 px-3 py-2 text-[12.5px] text-muted-foreground" data-testid="know-off-note">
            Project knowledge is off: Cairn builds nothing and sends no map, index or note. What it already holds stays until you rebuild or switch a project off.
          </p>
        )}

        {ov && ov.projects.length === 0 && <p className="text-[12.5px] text-muted-foreground">No project yet. A project appears here once a session opens its folder.</p>}

        {p && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border bg-card px-3.5 py-2.5 shadow-xs" data-testid="know-project-bar">
            <Menu
              label="Project"
              width={260}
              triggerClassName="inline-flex h-8 max-w-[18rem] items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[12.5px] text-foreground/85 shadow-xs hover:bg-muted/60"
              trigger={
                <>
                  <FolderClosed aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate" data-testid="know-project-name">{p.name}</span>
                  <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                </>
              }
              items={(ov?.projects ?? []).map((x) => ({ id: x.id, label: x.name, onSelect: () => setProjectId(x.id) }))}
            />
            <span className="min-w-0 flex-1 truncate text-[12px] text-subtle-foreground">{p.folder}</span>
            <Button size="sm" onClick={() => void rebuild()} disabled={busy || !on || !master} data-testid="know-rebuild">
              <RefreshCw aria-hidden className={cx("size-3.5", busy && "animate-spin motion-reduce:animate-none")} />
              {busy ? "Rebuilding…" : "Rebuild"}
            </Button>
            <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
              <Switch on={on} label={`Project knowledge for ${p.name} is ${on ? "on" : "off"}`} testId="know-project-switch" onChange={(v) => store.op({ op: "knowing.switch", enabled: v, projectId: p.id }).then((r) => setOv(r.overview), fail)} />
              {on ? "On here" : "Off here"}
            </span>
          </div>
        )}

        {p && (
          <Section title="The index" testId="know-index" action={p.index.building ? <Badge tone="info">Building…</Badge> : undefined}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-3.5 py-3 sm:grid-cols-4">
              <Fact label="TS/JS files">{n(p.index.files)}</Fact>
              <Fact label="Definitions">{n(p.index.symbols)}</Fact>
              <Fact label="Last updated">{p.index.indexedAt ? when(p.index.indexedAt) : "not yet"}</Fact>
              <Fact label="Took">{p.index.ms !== null ? `${n(p.index.ms)} ms${p.index.how ? (p.index.how === "worker" ? ", own thread" : ", in the core") : ""}` : "–"}</Fact>
            </dl>
            <p className="border-t px-3.5 py-2 text-[12px] text-muted-foreground" data-testid="know-languages">
              {p.index.languages.length > 0 ? p.index.languages.map((l) => `${LANG_WORD[l.lang] ?? l.lang} ${n(l.files)}`).join(" · ") : "Nothing indexed yet. It is built when a task starts in this project, or now with Rebuild."}
              {(p.index.skipped.ignored > 0 || p.index.skipped.secret > 0) && ` · left out: ${n(p.index.skipped.ignored)} ignored or build output${p.index.skipped.secret > 0 ? `, ${n(p.index.skipped.secret)} flagged by the secret scanner` : ""}`}
            </p>
          </Section>
        )}

        {p && (
          <Section title="The map" testId="know-map" action={p.mapAt ? <span className="text-[12px] font-normal text-muted-foreground">made {when(p.mapAt)}</span> : undefined}>
            {p.map ? (
              <pre className="max-h-[26rem] overflow-y-auto px-3.5 py-3 font-mono text-[11.5px] leading-[1.6] break-words whitespace-pre-wrap text-foreground/85" data-testid="know-map-text">
                {p.map}
              </pre>
            ) : (
              <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">No map yet: Cairn makes it at the start of the first task in this project, and again only when its structure changes.</p>
            )}
          </Section>
        )}

        {p && (
          <Section title="Notes for every session of this project" count={approved.length + proposed.length} testId="know-notes">
            {proposed.length + approved.length === 0 ? (
              <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground" data-testid="know-notes-empty">No notes yet. Add a decision, something never to do, or a reason; the model may also propose one, which waits here for you.</p>
            ) : (
              <ul className="flex flex-col divide-y">
                {[...proposed, ...approved].map((m) => (
                  <NoteItem key={m.id} m={m} onApprove={() => store.op({ op: "knowing.note.approve", id: m.id }).then((r) => (setOv(r.overview), toast("Approved. Every session of this project reads it from its next task on.", { tone: "success" })), fail)} onDrop={() => setDropping(m)} />
                ))}
              </ul>
            )}
            <div className="flex flex-col gap-2 border-t px-3.5 py-3" data-testid="know-note-form">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Segmented<NoteKind>
                  label="Kind of note"
                  value={kind}
                  onChange={setKind}
                  testId="know-note-kind"
                  options={[
                    { value: "decision", label: "Decision" },
                    { value: "forbidden", label: "Never" },
                    { value: "reason", label: "Why" },
                  ]}
                />
              </div>
              <textarea value={fact} onChange={(e) => setFact(e.target.value)} rows={2} maxLength={400} dir="auto" placeholder="For example: The API client in src/gen is generated; change the schema instead." aria-label="The note" className={cx(FIELD, "resize-none")} data-testid="know-note-fact-input" />
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} dir="auto" placeholder="Reason (optional), e.g. it is overwritten on every build" aria-label="Reason" className={FIELD} data-testid="know-note-reason-input" />
              <div className="flex justify-end">
                <Button size="sm" variant="primary" onClick={() => void addNote()} disabled={!fact.trim()} data-testid="know-note-add">
                  <Plus aria-hidden className="size-3.5" />
                  Add note
                </Button>
              </div>
            </div>
          </Section>
        )}
      </div>

      <Dialog
        open={dropping !== undefined}
        onClose={() => setDropping(undefined)}
        title={dropping?.proposed ? "Drop this proposed note?" : "Drop this note?"}
        description="It is deleted for good and no session reads it from now on. The model can propose it again later; it would wait here for you again."
        width="sm"
        testId="know-drop-dialog"
        actions={
          <>
            <Button onClick={() => setDropping(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              data-testid="know-drop-confirm"
              onClick={() => {
                const m = dropping;
                setDropping(undefined);
                if (m) store.op({ op: "knowing.note.drop", id: m.id }).then((r) => (setOv(r.overview), toast("Dropped.", { tone: "success" })), fail);
              }}
            >
              Drop
            </Button>
          </>
        }
      >
        {dropping && (
          <p className="rounded-lg border bg-muted/50 px-3 py-2 text-[12.5px]" dir="auto">
            {dropping.fact}
          </p>
        )}
      </Dialog>
    </div>
  );
}
