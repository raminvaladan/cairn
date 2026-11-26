/**
 * Environments (brief §6.5, P11): the list with its search, and the editor of one environment — its name, where it
 * runs, its folders with a Worktree tick each, its variables, its sessions' worktrees, and removing it.
 *
 * A variable's value is shown only when the person asks ("Show"), and only for as long as they look: it is read from
 * secure storage then, held in this component's state, and dropped when the editor closes. The list never has values.
 */
import { Eye, EyeOff, FolderGit2, FolderOpen, GitBranch, KeyRound, Laptop, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { EnvironmentView, FolderView, RemovalPlan, WorktreeView } from "@cairn/protocol";
import { useLive } from "../live/store";
import { blockDirection, persianLetters } from "../lib/bidi";
import { LoadError } from "../ui/notice";
import { Badge, Button, IconButton } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { cx } from "../ui/presence";

const FIELD =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15";

const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function words(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The last part of a path, for a short label. */
function leaf(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

function Card({ title, icon, children, testId, aside }: { title: string; icon: ReactNode; children: ReactNode; testId?: string; aside?: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card shadow-xs" data-testid={testId}>
      <h3 className="flex h-10 items-center gap-2 border-b px-3.5 text-[13px] font-medium">
        <span className="text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {aside}
      </h3>
      <div className="p-3">{children}</div>
    </section>
  );
}

/** A themed tick (never a native checkbox look): disabled with its reason beside it when it cannot be set. */
function Tick({ on, disabled, onChange, label, testId }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void; label: string; testId?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-testid={testId}
      className="inline-flex h-7 shrink-0 items-center gap-2 rounded-lg px-1.5 text-[12.5px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent"
    >
      <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border transition-colors duration-150", on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background")}>
        {on && (
          <svg viewBox="0 0 12 12" aria-hidden className="size-3">
            <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
      {label}
    </button>
  );
}

// ─── The list ────────────────────────────────────────────────────────────────────────────────────────────────────

export function EnvironmentsPage({ onEdit, onNew }: { onEdit: (id: string) => void; onNew: () => void }) {
  const store = useLive();
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    store.refreshEnvironments().catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [store, attempt]);
  const q = persianLetters(query.trim()).toLowerCase();
  const shown = store.environments.filter((e) => q === "" || persianLetters(`${e.name} ${e.folders.map((f) => f.path).join(" ")} ${e.variables.join(" ")}`).toLowerCase().includes(q));
  return (
    <div className="h-full overflow-y-auto" data-testid="environments-page">
      <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-6 py-6">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Environments</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">Where sessions work: folders, a worktree per session if you want one, and variables for the commands Cairn runs.</p>
          </div>
          <Button variant="primary" onClick={onNew} data-testid="environment-new">
            <Plus aria-hidden className="size-3.5" />
            New environment
          </Button>
        </div>
        <label className="flex h-9 items-center gap-2 rounded-lg border border-input bg-card px-2.5 shadow-xs focus-within:border-ring focus-within:ring-4 focus-within:ring-ring/15">
          <Search aria-hidden className="size-4 shrink-0 text-subtle-foreground" />
          <span className="sr-only">Search environments</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} dir="auto" placeholder="Search by name, folder or variable" className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-subtle-foreground" data-testid="environment-search" />
        </label>
        {failed && <LoadError message="Cairn couldn’t load the environments." retry={() => { setFailed(false); setAttempt((value) => value + 1); }} />}
        {!failed && !store.environmentsLoaded && <p role="status" className="px-1 text-[12.5px] text-muted-foreground">Loading environments…</p>}
        {!failed && store.environmentsLoaded && shown.length === 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2">
            <p role="status" className="min-w-0 flex-1 break-words text-[12.5px] text-muted-foreground">{q ? <>No environment matches “<bdi>{query}</bdi>”.</> : "Open a folder to create an environment, or use New environment to set up folders and variables together."}</p>
            {q && <Button size="sm" variant="ghost" onClick={() => setQuery("")}>Clear search</Button>}
          </div>
        )}
        <ul className="flex flex-col gap-2" data-testid="environment-list">
          {shown.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => onEdit(e.id)}
                data-testid="environment-row"
                data-environment={e.id}
                className="flex w-full min-w-0 items-center gap-3 rounded-xl border bg-card px-3.5 py-3 text-left shadow-xs transition-colors hover:bg-accent/60"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
                  <FolderGit2 aria-hidden className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium" dir={blockDirection(e.name)}>{persianLetters(e.name)}</span>
                  <span className="block truncate font-mono text-[11.5px] text-muted-foreground" title={e.folders.map((f) => f.path).join(", ")}>
                    {e.folders.length === 0 ? "No folder yet" : e.folders.map((f) => f.path).join(", ")}
                  </span>
                </span>
                <span className="hidden shrink-0 flex-col items-end gap-1 text-[11.5px] text-muted-foreground sm:flex">
                  <span>
                    {plural(e.variables.length, "variable")} · {plural(e.sessions, "session")}
                  </span>
                  {e.folders.some((f) => f.worktree) && <Badge tone="info">Worktrees</Badge>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ─── The editor ──────────────────────────────────────────────────────────────────────────────────────────────────

interface VarRow {
  name: string;
  /** A saved variable (its value is in secure storage) or one added here. */
  saved: boolean;
  /** A new value typed here (for a new one, its value). */
  value?: string | undefined;
  /** The saved value, read because the person asked to see it. */
  revealed?: string | undefined;
  showTyped?: boolean;
  removed?: boolean;
}

export function EnvironmentEditor({ id, onClose, onNewSession }: { id: string | null; onClose: (removed?: boolean) => void; onNewSession: (environmentId: string) => void }) {
  const store = useLive();
  const toast = useToast();
  const [loaded, setLoaded] = useState<EnvironmentView | undefined>(undefined);
  const [name, setName] = useState("");
  const [folders, setFolders] = useState<FolderView[]>([]);
  const [vars, setVars] = useState<VarRow[]>([]);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [plan, setPlan] = useState<RemovalPlan | undefined>(undefined);
  const [wtAsk, setWtAsk] = useState<WorktreeView | undefined>(undefined);

  const apply = (v: EnvironmentView): void => {
    setLoaded(v);
    setName(v.name);
    setFolders(v.folders);
    setVars(v.variables.map((n) => ({ name: n, saved: true })));
  };
  useEffect(() => {
    if (!id) return;
    store.refreshEnvironments().then(
      (list) => {
        const v = list.find((e) => e.id === id);
        if (v) apply(v);
        else setError("That environment does not exist any more.");
      },
      (e: unknown) => setError(words(e)),
    );
  }, [id, store]);

  const dirty = useMemo(() => {
    if (!loaded) return name.trim() !== "" || folders.length > 0 || vars.length > 0;
    const sameFolders = loaded.folders.length === folders.length && loaded.folders.every((f, i) => f.path === folders[i]?.path && f.worktree === folders[i]?.worktree);
    return name.trim() !== loaded.name || !sameFolders || vars.some((v) => v.removed || v.value !== undefined);
  }, [loaded, name, folders, vars]);

  const addFolder = async (): Promise<void> => {
    const reply = await window.cairn?.sessions.pickFolder();
    if (!reply) return;
    if (!reply.ok) return toast(reply.error, { tone: "danger" });
    if (!reply.path) return;
    const path = reply.path;
    if (folders.some((f) => f.path.toLowerCase() === path.toLowerCase())) return toast("That folder is already in this environment.");
    try {
      const probed = (await store.op({ op: "folder.probe", path })).folder;
      setFolders((list) => [...list, { ...probed, id: `new:${path}` }]);
      if (!name.trim()) setName(leaf(path));
    } catch (e) {
      toast(words(e), { tone: "danger" });
    }
  };

  const addVar = (): void => {
    const n = newName.trim();
    if (!VAR_NAME.test(n)) return setError("A variable name starts with a letter or _ and has only letters, digits and _.");
    if (/^CAIRN_/i.test(n)) return setError("Names starting with CAIRN_ belong to Cairn itself and are never passed to a command.");
    setError(undefined);
    setVars((list) => {
      const at = list.findIndex((v) => v.name === n);
      if (at >= 0) return list.map((v, i) => (i === at ? { ...v, value: newValue, removed: false, revealed: undefined } : v));
      return [...list, { name: n, saved: false, value: newValue }].sort((a, b) => a.name.localeCompare(b.name));
    });
    setNewName("");
    setNewValue("");
    setShowNew(false);
  };

  const reveal = async (row: VarRow): Promise<void> => {
    if (!loaded) return;
    if (row.revealed !== undefined) return setVars((list) => list.map((v) => (v.name === row.name ? { ...v, revealed: undefined } : v)));
    try {
      const value = (await store.op({ op: "environment.reveal", environmentId: loaded.id, name: row.name })).value;
      setVars((list) => list.map((v) => (v.name === row.name ? { ...v, revealed: value } : v)));
    } catch (e) {
      toast(words(e), { tone: "danger" });
    }
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await store.op({
        op: "environment.save",
        environment: {
          ...(loaded ? { id: loaded.id } : {}),
          name: name.trim(),
          runsIn: "local",
          folders: folders.map((f) => ({ path: f.path, worktree: f.worktree })),
          set: vars.filter((v) => !v.removed && v.value !== undefined).map((v) => ({ name: v.name, value: v.value! })),
          unset: vars.filter((v) => v.removed && v.saved).map((v) => v.name),
        },
      });
      apply(r.environment);
      void store.refreshEnvironments();
      void store.refreshList();
      toast(loaded ? "Environment saved." : "Environment made.", { tone: "success" });
      if (!loaded) onClose();
    } catch (e) {
      setError(words(e));
    } finally {
      setBusy(false);
    }
  };

  const askRemove = async (): Promise<void> => {
    if (!loaded) return;
    try {
      setPlan((await store.op({ op: "environment.removal", environmentId: loaded.id })).plan);
    } catch (e) {
      toast(words(e), { tone: "danger" });
    }
  };
  const remove = async (): Promise<void> => {
    if (!loaded) return;
    setBusy(true);
    try {
      const report = (await store.op({ op: "environment.remove", environmentId: loaded.id })).report;
      setPlan(undefined);
      await Promise.all([store.refreshEnvironments(), store.refreshList()]);
      const kept = report.keptBranches.length > 0 ? ` Kept ${plural(report.keptBranches.length, "branch")} with commits.` : "";
      if (report.problems.length > 0) toast(`Removed, with ${plural(report.problems.length, "problem")}: ${report.problems[0]}`, { tone: "danger" });
      else toast(`Removed ${loaded.name}.${kept}`, { tone: "success" });
      onClose(true);
    } catch (e) {
      toast(words(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const removeWorktree = async (sessionId: string): Promise<void> => {
    setWtAsk(undefined);
    try {
      const report = (await store.op({ op: "worktree.remove", sessionId })).report;
      const v = (await store.refreshEnvironments()).find((e) => e.id === loaded?.id);
      if (v) setLoaded(v);
      toast(report.keptBranches.length > 0 ? `Worktree removed; its branch ${report.keptBranches[0]} is kept (it has commits).` : "Worktree removed.", { tone: "success" });
    } catch (e) {
      toast(words(e), { tone: "danger" });
    }
  };

  if (id && !loaded) return <p className="px-6 py-6 text-[12.5px] text-muted-foreground">{error ?? "Reading the environment…"}</p>;
  const canSave = name.trim() !== "" && folders.length > 0 && dirty && !busy;
  return (
    <div className="h-full overflow-y-auto" data-testid="environment-editor">
      <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-6 py-6">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[17px] font-semibold tracking-[-0.015em]" dir={loaded ? blockDirection(loaded.name) : "ltr"}>{loaded ? persianLetters(loaded.name) : "New environment"}</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">{loaded ? `${plural(loaded.sessions, "session")} · made ${loaded.createdAt.slice(0, 10)}` : "Name it, add its folders, and give its commands the variables they need."}</p>
          </div>
          {loaded && (
            <Button variant="secondary" onClick={() => onNewSession(loaded.id)} disabled={dirty} title={dirty ? "Save the changes first" : undefined} data-testid="environment-start">
              <Plus aria-hidden className="size-3.5" />
              New session here
            </Button>
          )}
        </div>

        <Card title="Name and place" icon={<Laptop aria-hidden className="size-4" />}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1.5 text-[12.5px] font-medium">
              Name
              <input className={FIELD} value={name} dir="auto" onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Shop website" data-testid="environment-name-input" />
            </label>
            <div className="flex min-w-0 flex-col gap-1.5 text-[12.5px] font-medium">
              Runs in
              <div className="flex h-8 items-center gap-2 rounded-lg border border-input bg-muted/50 px-2.5 text-[13px] font-normal" data-testid="environment-runs-in">
                <Laptop aria-hidden className="size-3.5 text-muted-foreground" />
                This computer
              </div>
              <span className="text-[11.5px] font-normal text-muted-foreground">The only place in this release. Remote machines come later.</span>
            </div>
          </div>
        </Card>

        <Card
          title="Folders"
          icon={<FolderOpen aria-hidden className="size-4" />}
          testId="environment-folders"
          aside={
            <Button size="sm" variant="ghost" onClick={() => void addFolder()} data-testid="environment-add-folder">
              <Plus aria-hidden className="size-3.5" />
              Add a folder…
            </Button>
          }
        >
          {folders.length === 0 && <p className="text-[12.5px] text-muted-foreground">An environment needs at least one folder. Cairn's file tools stay inside these folders.</p>}
          <ul className="flex flex-col gap-2">
            {folders.map((f) => (
              <li key={f.id || f.path} className="rounded-lg border bg-background px-3 py-2" data-testid="environment-folder" data-path={f.path}>
                <div className="flex min-w-0 items-center gap-2">
                  <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1" title={f.path}>
                    <span className="block truncate text-[13px] font-medium">{leaf(f.path)}</span>
                    <span className="block truncate font-mono text-[11.5px] text-muted-foreground" dir="rtl">
                      <bdi dir="ltr">{f.path}</bdi>
                    </span>
                  </span>
                  <Tick on={f.worktree} disabled={!f.git} label="Worktree" testId="worktree-tick" onChange={(on) => setFolders((list) => list.map((x) => (x.path === f.path ? { ...x, worktree: on } : x)))} />
                  <IconButton size="sm" label={`Remove ${leaf(f.path)} from this environment`} onClick={() => setFolders((list) => list.filter((x) => x.path !== f.path))}>
                    <X aria-hidden className="size-3.5" />
                  </IconButton>
                </div>
                <p className="mt-1 pl-6 text-[11.5px] text-muted-foreground" data-testid="worktree-why">
                  {!f.exists ? "This folder is not on this computer any more." : f.git ? (f.worktree ? "Each session works in its own git worktree of this repository; your checkout is not touched." : "Sessions work in this folder itself.") : f.whyNoWorktree}
                </p>
              </li>
            ))}
          </ul>
        </Card>

        <Card
          title="Variables"
          icon={<KeyRound aria-hidden className="size-4" />}
          testId="environment-variables"
          aside={
            !showNew && (
              <Button size="sm" variant="ghost" onClick={() => setShowNew(true)} data-testid="variable-add">
                <Plus aria-hidden className="size-3.5" />
                Add a variable
              </Button>
            )
          }
        >
          <p className="mb-2 text-[12px] text-muted-foreground">Kept in secure storage. Only the commands Cairn runs here receive them; the model, the logs and the browser never do, and a value a command prints is hidden.</p>
          {vars.length === 0 && !showNew && <p className="text-[12.5px] text-muted-foreground">No variables.</p>}
          <ul className="flex flex-col gap-1.5">
            {vars.map((v) => (
              <li key={v.name} className={cx("flex min-h-9 min-w-0 items-center gap-2 rounded-lg border bg-background px-2.5", v.removed && "opacity-55")} data-testid="variable-row" data-name={v.name}>
                <span className="w-44 shrink-0 truncate font-mono text-[12px] font-medium" title={v.name}>
                  {v.name}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted-foreground" data-testid="variable-value">
                  {v.removed ? "Removed when you save" : v.value !== undefined ? (v.showTyped ? v.value || "(empty)" : "•".repeat(Math.min(12, Math.max(4, v.value.length)))) : v.revealed !== undefined ? v.revealed || "(empty)" : "••••••••"}
                </span>
                {!v.removed && v.value !== undefined && <Badge tone="info">{v.saved ? "Changed" : "New"}</Badge>}
                {!v.removed && (
                  <IconButton
                    size="sm"
                    label={(v.value !== undefined ? v.showTyped : v.revealed !== undefined) ? `Hide the value of ${v.name}` : `Show the value of ${v.name}`}
                    onClick={() => (v.value !== undefined ? setVars((list) => list.map((x) => (x.name === v.name ? { ...x, showTyped: !x.showTyped } : x))) : void reveal(v))}
                    data-testid="variable-reveal"
                  >
                    {(v.value !== undefined ? v.showTyped : v.revealed !== undefined) ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
                  </IconButton>
                )}
                <IconButton
                  size="sm"
                  label={v.removed ? `Keep ${v.name}` : `Remove ${v.name}`}
                  onClick={() => setVars((list) => (!v.saved ? list.filter((x) => x.name !== v.name) : list.map((x) => (x.name === v.name ? { ...x, removed: !x.removed, value: undefined, revealed: undefined } : x))))}
                  data-testid="variable-remove"
                >
                  {v.removed ? <Plus aria-hidden className="size-3.5" /> : <Trash2 aria-hidden className="size-3.5" />}
                </IconButton>
              </li>
            ))}
          </ul>
          {showNew && (
            <form
              className="mt-2 flex min-w-0 flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                addVar();
              }}
            >
              <input className={cx(FIELD.replace("w-full", ""), "w-44 flex-none font-mono")} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="API_URL" aria-label="Variable name" autoFocus data-testid="variable-name-input" spellCheck={false} />
              <input className={cx(FIELD.replace("w-full", ""), "w-auto min-w-[10rem] flex-1 font-mono")} type="password" value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder="Value" aria-label="Variable value" autoComplete="off" data-testid="variable-value-input" />
              <Button size="sm" variant="ghost" onClick={() => setShowNew(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="secondary" type="submit" disabled={newName.trim() === ""} data-testid="variable-add-confirm">
                Add
              </Button>
            </form>
          )}
        </Card>

        {loaded && loaded.worktrees.length > 0 && (
          <Card title="Worktrees of its sessions" icon={<GitBranch aria-hidden className="size-4" />} testId="environment-worktrees">
            <ul className="flex flex-col gap-1.5">
              {loaded.worktrees.map((w) => (
                <li key={w.path} className="flex min-w-0 items-center gap-2 rounded-lg border bg-background px-2.5 py-1.5" data-testid="worktree-row">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium">{w.sessionTitle}</span>
                    <span className="block truncate font-mono text-[11.5px] text-muted-foreground" title={w.path}>
                      {w.branch} · {w.path}
                    </span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setWtAsk(w)} data-testid="worktree-remove">
                    Remove worktree
                  </Button>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11.5px] text-muted-foreground">A removed worktree is made again from its branch if its session runs again. A branch with commits is kept.</p>
          </Card>
        )}

        {error && (
          <p className="text-[12.5px] text-danger" role="alert" data-testid="environment-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {loaded && (
            <Button variant="danger" onClick={() => void askRemove()} data-testid="environment-remove">
              <Trash2 aria-hidden className="size-3.5" />
              Remove environment…
            </Button>
          )}
          <span className="flex-1" />
          <Button variant="ghost" onClick={() => onClose()}>
            {dirty ? "Discard" : "Close"}
          </Button>
          <Button variant="primary" disabled={!canSave} onClick={() => void save()} data-testid="environment-save">
            {loaded ? "Save" : "Make environment"}
          </Button>
        </div>
      </div>

      <Dialog
        open={wtAsk !== undefined}
        onClose={() => setWtAsk(undefined)}
        title="Remove this worktree?"
        description={wtAsk ? `The worktree of "${wtAsk.sessionTitle}" at ${wtAsk.path}.` : undefined}
        width="sm"
        testId="worktree-remove-dialog"
        actions={
          <>
            <Button variant="ghost" onClick={() => setWtAsk(undefined)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => wtAsk && void removeWorktree(wtAsk.sessionId)} data-testid="worktree-remove-confirm">
              Remove worktree
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] text-muted-foreground">Changes not committed in it are lost. Its branch {wtAsk?.branch} is kept if it has commits. Your own folder is not touched, and the session can make the worktree again.</p>
      </Dialog>

      <Dialog
        open={plan !== undefined}
        onClose={() => setPlan(undefined)}
        title={`Remove ${plan?.name ?? "this environment"}?`}
        description="Nothing is removed until you confirm."
        width="md"
        testId="environment-remove-dialog"
        actions={
          <>
            <Button variant="ghost" onClick={() => setPlan(undefined)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={busy || plan?.blocked !== undefined} onClick={() => void remove()} data-testid="environment-remove-confirm">
              Remove environment
            </Button>
          </>
        }
      >
        {plan?.blocked && <p className="mb-3 rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-[12.5px] text-warning">{plan.blocked}</p>}
        <p className="text-[12.5px] font-medium">What goes</p>
        <ul className="mt-1 mb-3 flex list-disc flex-col gap-1 pl-5 text-[12.5px] text-muted-foreground" data-testid="removal-goes">
          {plan?.goes.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
        <p className="text-[12.5px] font-medium">What stays</p>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-[12.5px] text-muted-foreground" data-testid="removal-stays">
          {plan?.stays.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
