/**
 * Git and GitHub in the window (P12): the session's repository (its worktree when it has one) — branch, changes,
 * staging, a commit, branches, push — and its pull request on GitHub; the GitHub sign-in (device flow); the branch
 * and pull-request lines of a project's home page.
 *
 * What the person does here is their own decision, so it is not asked about again. Nothing here holds the GitHub
 * token: the window only ever sees the login. A pull request's title and description are drafted by the session's
 * model and shown in fields the person reads and edits before anything is sent.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpFromLine, Check, Copy, ExternalLink, FolderGit2, GitBranch, GitCommitHorizontal, GitPullRequest, LogIn, Minus, Plus, RefreshCw, Sparkles } from "lucide-react";
import type { DeviceFlowStart, GitFile, GitHubAccount, GitHubRepo, GitStatus, GitTarget, PullRequestView } from "@cairn/protocol";
import { useLive } from "../live/store";
import { Badge, Button, IconButton, StateIcon } from "../ui/controls";
import { Dialog } from "../ui/dialog";
import { Picker } from "../ui/menu";
import { DiffBlock } from "../ui/diff-block";
import { cx } from "../ui/presence";
import { CairnMark } from "../brand/CairnMark";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The GitHub account as the window knows it (the login only), shared by every surface that shows it. */
export function useGitHubAccount(): { account: GitHubAccount | undefined; reload: () => void } {
  const store = useLive();
  const [account, setAccount] = useState<GitHubAccount | undefined>(undefined);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    store.op({ op: "github.account" }).then(
      (r) => live && setAccount(r.account),
      () => live && setAccount(undefined),
    );
    const onChange = () => setN((x) => x + 1);
    window.addEventListener("cairn:github-account", onChange);
    return () => {
      live = false;
      window.removeEventListener("cairn:github-account", onChange);
    };
  }, [store, n]);
  return { account, reload: () => window.dispatchEvent(new Event("cairn:github-account")) };
}

// ─── The Git tab ───────────────────────────────────────────────────────────────────────────────────────────────

export function GitTab({ sessionId }: { sessionId: string }) {
  const store = useLive();
  const target: GitTarget = { sessionId };
  const [status, setStatus] = useState<GitStatus | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [open, setOpen] = useState<{ path: string; staged: boolean } | undefined>(undefined);
  const [commitText, setCommitText] = useState("");
  const [newBranch, setNewBranch] = useState(false);
  const [pr, setPr] = useState<PullRequestView | undefined>(undefined);
  const [prTick, setPrTick] = useState(0);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await store.op({ op: "git.status", target: { sessionId } });
      if (mine === seq.current) {
        setStatus(r.status);
        setError(undefined);
      }
    } catch (e) {
      if (mine === seq.current) setError(message(e));
    }
  }, [store, sessionId]);

  // Read again when a run ends or writes (the session list changes) and when the session changes.
  useEffect(() => {
    void load();
  }, [load, store.sessions]);

  useEffect(() => {
    let live = true;
    store.op({ op: "github.pr", target: { sessionId } }).then(
      (r) => live && setPr(r.view),
      () => live && setPr(undefined),
    );
    return () => {
      live = false;
    };
  }, [store, sessionId, prTick, status?.branch, status?.ahead, status?.upstream]);

  const act = async (label: string, run: () => Promise<{ result: { ok: boolean; message: string; status: GitStatus } }>) => {
    setBusy(label);
    try {
      const { result } = await run();
      setStatus(result.status);
      setNote({ ok: result.ok, text: result.message });
      return result.ok;
    } catch (e) {
      setNote({ ok: false, text: message(e) });
      return false;
    } finally {
      setBusy(undefined);
    }
  };

  if (error) return <Quiet>{error}</Quiet>;
  if (!status) return <Quiet>Reading local Git…</Quiet>;
  if (!status.repo)
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-10 text-center" data-testid="git-none">
        <GitBranch aria-hidden className="size-5 text-muted-foreground" />
        <p className="text-[13px] font-medium">No local Git repository</p>
        <p className="max-w-[18rem] text-[12.5px] text-muted-foreground">{status.why}</p>
      </div>
    );

  const staged = status.files.filter((f) => f.staged);
  const changed = status.files.filter((f) => f.unstaged || f.untracked);
  const canPush = Boolean(status.branch) && !status.unborn && status.remote !== null && (status.upstream === null || status.ahead > 0);

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="git-tab">
      {/* Branch, where it stands, push. */}
      <div className="rounded-xl border bg-card p-3 shadow-xs">
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">Local Git</h3>
        <div className="flex items-center gap-2">
          <Picker
            label="Switch branch"
            options={status.branches.map((b) => ({ id: b, label: b, icon: <GitBranch aria-hidden className="size-3.5" /> }))}
            value={status.branch ?? ""}
            onChange={(b) => b !== status.branch && void act(`switch:${b}`, () => store.op({ op: "git.branch", target, action: "switch", name: b }))}
            prefer="below"
            width={280}
            searchPlaceholder="Find a branch"
            testId="git-branch-picker"
            triggerClassName="min-w-0 flex-1"
            trigger={
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium" data-testid="git-branch">
                <GitBranch aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{status.branch ?? (status.detachedAt ? `Detached at ${status.detachedAt}` : "No branch")}</span>
              </span>
            }
          />
          <IconButton label="New branch" size="sm" onClick={() => setNewBranch(true)} data-testid="git-new-branch">
            <Plus aria-hidden className="size-4" />
          </IconButton>
          <IconButton label="Read the repository again" size="sm" onClick={() => void load()}>
            <RefreshCw aria-hidden className="size-3.5" />
          </IconButton>
        </div>
        <p className="mt-1 truncate text-[12px] text-muted-foreground" data-testid="git-tracking">
          {status.unborn ? "No commits yet." : status.upstream ? `${status.ahead} to push, ${status.behind} to pull · ${status.upstream}` : status.remote ? `Not pushed yet · ${status.remote.name}` : "No remote to push to."}
          {status.worktree ? " · Cairn's worktree for this session" : ""}
        </p>
        <div className="mt-2.5 flex justify-end">
          <Button size="sm" variant={canPush ? "primary" : "secondary"} disabled={!canPush || busy !== undefined} onClick={() => void act("push", () => store.op({ op: "git.push", target }))} data-testid="git-push">
            <ArrowUpFromLine aria-hidden className="size-3.5" />
            {busy === "push" ? "Pushing…" : status.upstream ? "Push" : "Push branch"}
          </Button>
        </div>
      </div>

      {note && (
        <p role="status" className={cx("rounded-lg px-3 py-2 text-[12.5px]", note.ok ? "bg-success-soft text-foreground" : "bg-danger-soft text-danger")} data-testid="git-note" data-ok={note.ok}>
          {note.text}
        </p>
      )}

      <FileGroup
        title="Staged"
        files={staged}
        empty="Nothing staged. Stage the changes the next commit should hold."
        action={{ label: "Unstage all", run: () => void act("unstage", () => store.op({ op: "git.unstage", target, paths: staged.map((f) => f.path) })) }}
        each={{ label: "Unstage", icon: <Minus aria-hidden className="size-3.5" />, run: (f) => void act("unstage", () => store.op({ op: "git.unstage", target, paths: [f.path] })) }}
        staged
        open={open}
        onOpen={setOpen}
        sessionId={sessionId}
        testId="git-staged"
        busy={busy !== undefined}
      />
      <FileGroup
        title="Changes"
        files={changed}
        empty="No changes: the working tree is clean."
        action={{ label: "Stage all", run: () => void act("stage", () => store.op({ op: "git.stage", target, paths: changed.map((f) => f.path) })) }}
        each={{ label: "Stage", icon: <Plus aria-hidden className="size-3.5" />, run: (f) => void act("stage", () => store.op({ op: "git.stage", target, paths: [f.path] })) }}
        staged={false}
        open={open}
        onOpen={setOpen}
        sessionId={sessionId}
        testId="git-changes"
        busy={busy !== undefined}
      />

      {/* The commit. */}
      <div className="rounded-xl border bg-card p-3 shadow-xs" data-testid="git-commit-box">
        <label htmlFor="git-commit-message" className="text-[12.5px] font-medium text-muted-foreground">
          Commit message
        </label>
        <textarea
          id="git-commit-message"
          value={commitText}
          onChange={(e) => setCommitText(e.target.value)}
          rows={3}
          placeholder="Summarise the change in one line"
          className="mt-1.5 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="git-commit-message"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[12px] text-muted-foreground">{staged.length === 0 ? "Stage something to commit." : `${staged.length} file${staged.length === 1 ? "" : "s"} staged`}</span>
          <Button
            size="sm"
            variant="primary"
            disabled={staged.length === 0 || commitText.trim() === "" || busy !== undefined}
            onClick={() =>
              void act("commit", () => store.op({ op: "git.commit", target, message: commitText })).then((ok) => {
                if (ok) setCommitText("");
              })
            }
            data-testid="git-commit"
          >
            <GitCommitHorizontal aria-hidden className="size-3.5" />
            {busy === "commit" ? "Committing…" : "Commit"}
          </Button>
        </div>
      </div>

      <PullRequestCard sessionId={sessionId} view={pr} onChanged={() => setPrTick((x) => x + 1)} />

      <NewBranchDialog
        open={newBranch}
        onClose={() => setNewBranch(false)}
        onCreate={async (name) => {
          const ok = await act("branch", () => store.op({ op: "git.branch", target, action: "create", name }));
          if (ok) setNewBranch(false);
        }}
      />
    </div>
  );
}

function FileGroup({
  title,
  files,
  empty,
  action,
  each,
  staged,
  open,
  onOpen,
  sessionId,
  testId,
  busy,
}: {
  title: string;
  files: GitFile[];
  empty: string;
  action: { label: string; run: () => void };
  each: { label: string; icon: ReactNode; run: (f: GitFile) => void };
  staged: boolean;
  open: { path: string; staged: boolean } | undefined;
  onOpen: (o: { path: string; staged: boolean } | undefined) => void;
  sessionId: string;
  testId: string;
  busy: boolean;
}) {
  return (
    <section className="rounded-xl border bg-card shadow-xs" data-testid={testId}>
      <h3 className="flex h-10 items-center gap-2 border-b px-3 text-[13px] font-medium">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{files.length}</span>
        {files.length > 0 && (
          <Button size="sm" variant="ghost" onClick={action.run} disabled={busy} data-testid={`${testId}-all`}>
            {action.label}
          </Button>
        )}
      </h3>
      {files.length === 0 ? (
        <Quiet>{empty}</Quiet>
      ) : (
        <ul className="flex flex-col p-1">
          {files.map((f) => {
            const isOpen = open?.path === f.path && open.staged === staged;
            return (
              <li key={f.path}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  onClick={() => onOpen(isOpen ? undefined : { path: f.path, staged })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpen(isOpen ? undefined : { path: f.path, staged });
                    }
                  }}
                  className="group flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-[12.5px] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  data-testid="git-file"
                  data-path={f.path}
                >
                  <Code file={f} staged={staged} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={f.from ? `${f.from} → ${f.path}` : f.path}>
                    {f.from ? `${f.from} → ` : ""}
                    {f.path}
                  </span>
                  <IconButton
                    label={`${each.label} ${f.path}`}
                    size="sm"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      each.run(f);
                    }}
                    data-testid={`${testId}-one`}
                  >
                    {each.icon}
                  </IconButton>
                </div>
                {isOpen && <FileDiff sessionId={sessionId} path={f.path} staged={staged} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const CODE_WORDS: Record<string, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict", "?": "New" };

function Code({ file, staged }: { file: GitFile; staged: boolean }) {
  const code = file.conflicted ? "U" : staged ? file.index : file.untracked ? "?" : file.worktree;
  const tone = code === "D" ? "text-danger" : code === "A" || code === "?" ? "text-success" : code === "U" ? "text-warning" : "text-info";
  return (
    <span className={cx("w-4 shrink-0 text-center font-mono text-[11.5px] font-semibold", tone)} title={CODE_WORDS[code] ?? code} aria-label={CODE_WORDS[code] ?? code}>
      {code === "?" ? "N" : code}
    </span>
  );
}

function FileDiff({ sessionId, path, staged }: { sessionId: string; path: string; staged: boolean }) {
  const store = useLive();
  const [text, setText] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    store.op({ op: "git.diff", target: { sessionId }, path, staged }).then(
      (r) => live && setText(r.text),
      (e: unknown) => live && setText(message(e)),
    );
    return () => {
      live = false;
    };
  }, [store, sessionId, path, staged]);
  if (text === undefined) return <Quiet>Reading the diff…</Quiet>;
  if (!text.trim()) return <Quiet>No textual changes (a mode change or a binary file).</Quiet>;
  return (
    <div className="px-1 pb-2" data-testid="git-diff">
      <DiffBlock path={path} diff={text} />
    </div>
  );
}

function NewBranchDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (open) setName("");
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New branch"
      description="Made from where this branch is now, and switched to."
      width="sm"
      testId="git-new-branch-dialog"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={name.trim() === ""} onClick={() => void onCreate(name.trim())} data-testid="git-new-branch-create">
            Create branch
          </Button>
        </>
      }
    >
      <label htmlFor="git-branch-name" className="text-[12.5px] font-medium text-muted-foreground">
        Name
      </label>
      <input
        id="git-branch-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && name.trim()) void onCreate(name.trim());
        }}
        placeholder="feature/short-name"
        className="mt-1.5 h-9 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="git-branch-name"
      />
    </Dialog>
  );
}

// ─── Pull request ──────────────────────────────────────────────────────────────────────────────────────────────

const PR_TONE = { open: "success", closed: "neutral", merged: "info" } as const;

export function PullRequestCard({ sessionId, view, onChanged }: { sessionId: string; view: PullRequestView | undefined; onChanged: () => void }) {
  const { account, reload } = useGitHubAccount();
  const [editing, setEditing] = useState<"open" | "update" | undefined>(undefined);
  const [signIn, setSignIn] = useState(false);
  const pr = view?.pr ?? null;
  const bridgeOpen = (url: string) => void window.cairn?.sessions.openExternal(url);
  return (
    <section className="rounded-xl border bg-card shadow-xs" data-testid="git-pr">
      <h3 className="flex h-10 items-center gap-2 border-b px-3 text-[13px] font-medium">
        <GitPullRequest aria-hidden className="size-4 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">GitHub pull request</span>
        {pr && <Badge tone={PR_TONE[pr.state]}>{pr.state === "open" ? (pr.draft ? "Draft" : "Open") : pr.state === "merged" ? "Merged" : "Closed"}</Badge>}
      </h3>
      <div className="p-3">
        {!view ? (
          <Quiet>Reading GitHub…</Quiet>
        ) : pr ? (
          <div className="flex flex-col gap-2.5" data-testid="git-pr-view" data-number={pr.number} data-state={pr.state}>
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium" dir="auto">
                {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
              </p>
              <p className="mt-0.5 truncate font-mono text-[11.5px] text-muted-foreground">
                {pr.head} → {pr.base}
              </p>
            </div>
            <Checks checks={pr.checks} />
            <Commits commits={pr.commits} />
            <div className="flex flex-wrap justify-end gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => bridgeOpen(pr.url)} data-testid="git-pr-github">
                <ExternalLink aria-hidden className="size-3.5" />
                View on GitHub
              </Button>
              <Button size="sm" onClick={() => setEditing("update")} disabled={pr.state !== "open"} data-testid="git-pr-edit">
                Edit
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5" data-testid="git-pr-none">
            <p className="text-[12.5px] text-muted-foreground">{view.why ?? "No pull request yet."}</p>
            {view.commits.length > 0 && <Commits commits={view.commits} />}
            <div className="flex justify-end">
              {account && !account.signedIn && view.github ? (
                <Button size="sm" variant="primary" onClick={() => setSignIn(true)} data-testid="git-pr-signin">
                  <LogIn aria-hidden className="size-3.5" />
                  Sign in to GitHub
                </Button>
              ) : (
                <Button size="sm" variant="primary" disabled={!view.github || !view.branch || view.commits.length === 0 || !account?.signedIn} onClick={() => setEditing("open")} data-testid="git-pr-open">
                  <GitPullRequest aria-hidden className="size-3.5" />
                  Open pull request
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      <PullRequestDialog
        sessionId={sessionId}
        mode={editing}
        view={view}
        onClose={() => setEditing(undefined)}
        onDone={() => {
          setEditing(undefined);
          onChanged();
        }}
      />
      <SignInDialog
        open={signIn}
        onClose={() => setSignIn(false)}
        onSignedIn={() => {
          setSignIn(false);
          reload();
          onChanged();
        }}
      />
    </section>
  );
}

function Checks({ checks }: { checks: NonNullable<PullRequestView["pr"]>["checks"] }) {
  if (checks.total === 0) return <p className="text-[12.5px] text-muted-foreground">No checks reported on GitHub.</p>;
  const state = checks.failed > 0 ? "failed" : checks.pending > 0 ? "running" : "done";
  return (
    <div className="flex items-center gap-2 text-[12.5px]" data-testid="git-pr-checks" data-state={state}>
      <StateIcon state={state} />
      <span>{checks.failed > 0 ? `${checks.failed} of ${checks.total} checks failed` : checks.pending > 0 ? `${checks.pending} of ${checks.total} checks still running` : `All ${checks.total} check${checks.total === 1 ? "" : "s"} passed`}</span>
    </div>
  );
}

function Commits({ commits }: { commits: PullRequestView["commits"] }) {
  return (
    <ul className="flex flex-col gap-0.5" data-testid="git-pr-commits">
      {commits.slice(0, 12).map((c) => (
        <li key={c.sha} className="flex min-w-0 items-center gap-2 text-[12.5px]">
          <GitCommitHorizontal aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground">{c.short}</span>
          <span className="min-w-0 truncate" dir="auto">
            {c.subject}
          </span>
        </li>
      ))}
      {commits.length > 12 && <li className="pl-5.5 text-[12px] text-muted-foreground">and {commits.length - 12} more</li>}
    </ul>
  );
}

/**
 * Opening or editing a pull request. For a new one the session's model drafts the title and description from the
 * branch's commits; the person reads and changes them here, and nothing is sent until they press the button.
 */
function PullRequestDialog({ sessionId, mode, view, onClose, onDone }: { sessionId: string; mode: "open" | "update" | undefined; view: PullRequestView | undefined; onClose: () => void; onDone: () => void }) {
  const store = useLive();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [draftedBy, setDraftedBy] = useState<string | undefined>(undefined);

  const draft = useCallback(async () => {
    setDrafting(true);
    setError(undefined);
    try {
      const r = await store.op({ op: "github.pr.draft", sessionId });
      setTitle(r.draft.title);
      setBody(r.draft.body);
      setDraftedBy(r.draft.modelId);
    } catch (e) {
      setError(message(e));
    } finally {
      setDrafting(false);
    }
  }, [store, sessionId]);

  useEffect(() => {
    if (!mode) return;
    setError(undefined);
    setDraftedBy(undefined);
    if (mode === "update" && view?.pr) {
      setTitle(view.pr.title);
      setBody(view.pr.body);
      setBase(view.pr.base);
    } else {
      setTitle("");
      setBody("");
      setBase(view?.base ?? "");
      void draft();
    }
    // Only when the dialog opens.
  }, [mode]);

  const send = async () => {
    setSending(true);
    setError(undefined);
    try {
      if (mode === "update" && view?.pr) await store.op({ op: "github.pr.update", target: { sessionId }, number: view.pr.number, title, body, base });
      else await store.op({ op: "github.pr.open", target: { sessionId }, title, body, base });
      onDone();
    } catch (e) {
      setError(message(e));
    } finally {
      setSending(false);
    }
  };

  const field = "w-full rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
  return (
    <Dialog
      open={mode !== undefined}
      onClose={onClose}
      title={mode === "update" ? `Edit pull request #${view?.pr?.number ?? ""}` : "Open a pull request"}
      description={mode === "update" ? "Changes are sent to GitHub when you save them." : `From ${view?.branch ?? "this branch"} on ${view?.github ?? "GitHub"}. Read the draft and change anything before it is sent.`}
      width="lg"
      testId="git-pr-dialog"
      actions={
        <>
          {mode === "open" && (
            <Button variant="ghost" onClick={() => void draft()} disabled={drafting || sending} data-testid="git-pr-redraft">
              <Sparkles aria-hidden className="size-3.5" />
              {drafting ? "Drafting…" : "Draft again"}
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void send()} disabled={drafting || sending || title.trim() === "" || base.trim() === ""} data-testid="git-pr-send">
            {sending ? "Sending…" : mode === "update" ? "Save to GitHub" : "Open pull request"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {drafting && (
          <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground" role="status" data-testid="git-pr-drafting">
            <CairnMark size={14} state="thinking" priority={0} />
            The session's model is drafting the title and description…
          </p>
        )}
        {draftedBy && !drafting && <p className="text-[12px] text-muted-foreground">Drafted by {draftedBy}. Nothing has been sent yet.</p>}
        <div>
          <label htmlFor="git-pr-title" className="text-[12.5px] font-medium text-muted-foreground">
            Title
          </label>
          <input id="git-pr-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={drafting} className={cx(field, "mt-1.5 h-9")} data-testid="git-pr-title" dir="auto" />
        </div>
        <div>
          <label htmlFor="git-pr-body" className="text-[12.5px] font-medium text-muted-foreground">
            Description
          </label>
          <textarea id="git-pr-body" value={body} onChange={(e) => setBody(e.target.value)} disabled={drafting} rows={9} className={cx(field, "mt-1.5 resize-y py-2 font-mono text-[12.5px]")} data-testid="git-pr-body" dir="auto" />
        </div>
        <div>
          <label htmlFor="git-pr-base" className="text-[12.5px] font-medium text-muted-foreground">
            Merge into
          </label>
          <input id="git-pr-base" value={base} onChange={(e) => setBase(e.target.value)} className={cx(field, "mt-1.5 h-9 font-mono")} data-testid="git-pr-base" />
        </div>
        {error && (
          <p className="rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger" role="alert" data-testid="git-pr-error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ─── GitHub sign-in (device flow) ──────────────────────────────────────────────────────────────────────────────

/**
 * Sign-in by GitHub's device flow: Cairn shows a code, the person types it at GitHub's page in their own browser, and
 * Cairn waits (polling at GitHub's interval). The mark rests while it waits: nothing is happening on this side.
 */
export function SignInDialog({ open, onClose, onSignedIn }: { open: boolean; onClose: () => void; onSignedIn: () => void }) {
  const store = useLive();
  const [flow, setFlow] = useState<DeviceFlowStart | undefined>(undefined);
  const [state, setState] = useState<"starting" | "waiting" | "done" | "stopped">("starting");
  const [words, setWords] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The parent's callback changes on every render of the parent; the flow must not restart for that (LESSONS P12).
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  });

  useEffect(() => {
    if (!open) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setFlow(undefined);
    setState("starting");
    setWords(undefined);
    setCopied(false);
    const poll = (flowId: string, interval: number) => {
      timer = setTimeout(() => {
        store.op({ op: "github.signin.poll", flowId }).then(
          (r) => {
            if (!live) return;
            if (r.poll.state === "pending") return poll(flowId, r.poll.interval);
            if (r.poll.state === "done") {
              setState("done");
              setWords(r.poll.account?.login ? `Signed in as ${r.poll.account.login}.` : "Signed in.");
              window.dispatchEvent(new Event("cairn:github-account"));
              setTimeout(() => live && signedIn.current(), 900);
              return;
            }
            setState("stopped");
            setWords(r.poll.message ?? "The sign-in did not finish.");
          },
          (e: unknown) => {
            if (!live) return;
            setState("stopped");
            setWords(message(e));
          },
        );
      }, interval * 1000);
    };
    store.op({ op: "github.signin.start" }).then(
      (r) => {
        if (!live) return;
        setFlow(r.flow);
        setState("waiting");
        poll(r.flow.flowId, r.flow.interval);
      },
      (e: unknown) => {
        if (!live) return;
        setState("stopped");
        setWords(message(e));
      },
    );
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [open, attempt, store]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Sign in to GitHub"
      description="Cairn Code never sees your GitHub password. You approve it on GitHub's own page; the sign-in is kept in Windows' secure storage on this computer."
      width="sm"
      testId="github-signin-dialog"
      actions={
        state === "stopped" ? (
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" onClick={() => setAttempt((x) => x + 1)} data-testid="github-signin-retry">
              Try again
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{state === "done" ? "Close" : "Cancel"}</Button>
            <Button variant="primary" disabled={!flow || state !== "waiting"} onClick={() => flow && void window.cairn?.sessions.openExternal(flow.verificationUri)} data-testid="github-signin-open">
              <ExternalLink aria-hidden className="size-3.5" />
              Open GitHub
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col items-center gap-3 py-2 text-center" data-testid="github-signin-body" data-state={state}>
        {state === "starting" && <p className="text-[12.5px] text-muted-foreground">Asking GitHub for a code…</p>}
        {flow && state === "waiting" && (
          <>
            <p className="text-[12.5px] text-muted-foreground">Type this code at {new URL(flow.verificationUri).host + new URL(flow.verificationUri).pathname}:</p>
            <div className="flex items-center gap-2">
              <code className="rounded-lg border bg-muted px-3.5 py-2 font-mono text-[20px] font-semibold tracking-[0.18em]" data-testid="github-signin-code">
                {flow.userCode}
              </code>
              <IconButton
                label={copied ? "Copied" : "Copy the code"}
                onClick={() =>
                  void navigator.clipboard.writeText(flow.userCode).then(
                    () => setCopied(true),
                    () => setCopied(false),
                  )
                }
              >
                {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
              </IconButton>
            </div>
            <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground" role="status">
              <CairnMark size={14} priority={0} />
              Waiting for you to approve it on GitHub.
            </p>
          </>
        )}
        {state === "done" && (
          <p className="flex items-center gap-2 text-[13px] font-medium" role="status" data-testid="github-signin-done">
            <StateIcon state="done" />
            {words}
          </p>
        )}
        {state === "stopped" && (
          <p className="rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger" role="alert" data-testid="github-signin-error">
            {words}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** The GitHub row of the Settings dialog: who is signed in, sign in, sign out. */
export function GitHubSettingsRow() {
  const store = useLive();
  const { account, reload } = useGitHubAccount();
  const [signIn, setSignIn] = useState(false);
  const [repos, setRepos] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center justify-between gap-4" data-testid="settings-github" data-signed-in={account?.signedIn ?? false}>
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium">GitHub</p>
        <p className="truncate text-[12.5px] text-muted-foreground" data-testid="settings-github-state">
          {!account ? "Reading…" : !account.configured ? "Sign-in is not set up in this build." : account.signedIn ? `Signed in as ${account.login ?? "an unknown account"} on ${account.host}.` : "Not signed in. Needed for pull requests and for reading your other repositories."}
        </p>
      </div>
      <div className="flex flex-none items-center gap-2">
      {account?.signedIn && (
        <Button size="sm" onClick={() => setRepos(true)} data-testid="settings-github-repos">
          <FolderGit2 aria-hidden className="size-3.5" />
          Repositories
        </Button>
      )}
      {account?.signedIn ? (
        <Button
          variant="danger"
          size="sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            store.op({ op: "github.signout" }).finally(() => {
              setBusy(false);
              reload();
            });
          }}
          data-testid="settings-github-signout"
        >
          Sign out
        </Button>
      ) : (
        <Button size="sm" disabled={!account?.configured} onClick={() => setSignIn(true)} data-testid="settings-github-signin">
          <LogIn aria-hidden className="size-3.5" />
          Sign in
        </Button>
      )}
      </div>
      <RepositoriesDialog open={repos} onClose={() => setRepos(false)} />
      <SignInDialog
        open={signIn}
        onClose={() => setSignIn(false)}
        onSignedIn={() => {
          setSignIn(false);
          reload();
        }}
      />
    </div>
  );
}

// ─── The account's repositories ───────────────────────────────────────────────────────────────────────────────

const SEARCH = "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-4 focus:ring-ring/15";

/**
 * The signed-in account's repositories (P19 follow-up, D-P19-09): search, then clone one into a folder the person
 * chooses and open it as a project. The window sees names only; the clone runs in the core with the token there.
 */
export function RepositoriesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useLive();
  const [repos, setRepos] = useState<GitHubRepo[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setRepos(undefined);
    setError(undefined);
    store.op({ op: "github.repos" }).then(
      (r) => live && setRepos(r.repos),
      (e: unknown) => live && setError(message(e)),
    );
    return () => {
      live = false;
    };
  }, [open, store, n]);
  const q = query.trim().toLowerCase();
  const shown = (repos ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
  const cloneAndOpen = async (repo: GitHubRepo) => {
    if (busy) return;
    setError(undefined);
    try {
      const reply = await window.cairn?.sessions.pickFolder();
      if (reply && !reply.ok) throw new Error(reply.error);
      if (!reply?.path) return;
      setBusy(repo.fullName);
      const r = await store.op({ op: "github.clone", fullName: repo.fullName, parent: reply.path });
      window.dispatchEvent(new CustomEvent("cairn:open-project", { detail: { folder: r.path } }));
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Your GitHub repositories"
      description="Choose a repository to clone into a folder on this computer and open it as a project. The model can also read any of them on GitHub without cloning."
      width="md"
      testId="github-repos-dialog"
      actions={<Button onClick={onClose}>Close</Button>}
    >
      <div className="flex flex-col gap-2.5">
        <input className={SEARCH} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or description" aria-label="Search repositories" data-testid="github-repos-search" spellCheck={false} />
        {error && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger" role="alert" data-testid="github-repos-error">
            <span className="min-w-0">{error}</span>
            {!repos && (
              <Button size="sm" onClick={() => setN((x) => x + 1)}>
                <RefreshCw aria-hidden className="size-3.5" />
                Retry
              </Button>
            )}
          </div>
        )}
        {!repos && !error && <Quiet>Reading your repositories…</Quiet>}
        {repos && shown.length === 0 && <Quiet>{q ? "No repository matches. Clear the search to see all of them." : "This account has no repositories yet."}</Quiet>}
        {repos && shown.length > 0 && (
          <ul className="max-h-[22rem] overflow-y-auto overflow-x-hidden rounded-lg border" data-testid="github-repos-list">
            {shown.map((r) => (
              <li key={r.fullName} className="flex items-center justify-between gap-3 border-b px-3 py-2 last:border-b-0" data-testid="github-repo-row" data-repo={r.fullName}>
                <div className="min-w-0">
                  <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                    <span className="truncate">{r.fullName}</span>
                    <Badge tone={r.private ? "warning" : "neutral"}>{r.private ? "Private" : "Public"}</Badge>
                  </p>
                  {r.description && (
                    <p className="truncate text-[12px] text-muted-foreground" dir="auto">
                      {r.description}
                    </p>
                  )}
                </div>
                <Button size="sm" variant="primary" disabled={busy !== undefined} onClick={() => void cloneAndOpen(r)} data-testid="github-repo-clone">
                  {busy === r.fullName ? "Cloning…" : "Clone and open"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

// ─── The project home page's git lines ─────────────────────────────────────────────────────────────────────────

/** The branch and its pull request on a project's home page (from the environment's first folder). */
export function HomeGit({ environmentId }: { environmentId: string }) {
  const store = useLive();
  const [status, setStatus] = useState<GitStatus | undefined>(undefined);
  const [view, setView] = useState<PullRequestView | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const target = { environmentId };
    store.op({ op: "git.status", target }).then(
      (r) => live && setStatus(r.status),
      () => undefined,
    );
    store.op({ op: "github.pr", target }).then(
      (r) => live && setView(r.view),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [store, environmentId, store.sessions]);
  if (!status?.repo) return null;
  const pr = view?.pr;
  const dirty = status.files.length;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-muted-foreground" data-testid="home-git">
      <span className="flex items-center gap-1.5" data-testid="home-git-state">
        {dirty === 0 ? "Clean" : `${dirty} changed file${dirty === 1 ? "" : "s"}`}
        {status.upstream ? ` · ${status.ahead} to push, ${status.behind} to pull` : status.remote ? " · not pushed" : ""}
      </span>
      {pr ? (
        <button type="button" className="flex items-center gap-1.5 rounded-md hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={() => void window.cairn?.sessions.openExternal(pr.url)} data-testid="home-pr" data-state={pr.state}>
          <GitPullRequest aria-hidden className="size-3.5" />
          <span className="truncate">
            #{pr.number} {pr.title}
          </span>
          <Badge tone={PR_TONE[pr.state]}>{pr.state === "open" ? "Open" : pr.state === "merged" ? "Merged" : "Closed"}</Badge>
          {pr.checks.total > 0 && <span>{pr.checks.failed > 0 ? `${pr.checks.failed} checks failed` : pr.checks.pending > 0 ? "checks running" : "checks passed"}</span>}
        </button>
      ) : view?.github ? (
        <span className="flex items-center gap-1.5" data-testid="home-pr-none">
          <GitPullRequest aria-hidden className="size-3.5" />
          {view.why ?? "No pull request"}
        </span>
      ) : null}
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="px-3 py-2 text-[12.5px] text-muted-foreground">{children}</p>;
}
