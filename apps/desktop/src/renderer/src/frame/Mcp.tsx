/**
 * The MCP servers page (P9; Ramin's decision of 2026-11-14, policy item 20), laid out like Claude's connector page:
 * per server a title row (its name, its address with a copy button, Disconnect, a "…" menu), its tools grouped
 * read-only / write with a count and one permission menu per group, and each tool a row separated by a rule: a readable
 * title, its description with "Show more", its inputs, "The whole schema", and three buttons opposite it: always allow,
 * needs approval, blocked. The levels are enforced by the permission gate in the core, not only shown here.
 *
 * UpFork is built in. Its locks come with the remote configuration (a bundled copy otherwise) and can only be stricter:
 * a locked row shows a lock and one line saying why. "UpFork knowledge" is one master switch, on by default; a project
 * can turn it off for itself. A tool's description, as every server's text, is data shown as it came.
 */
import { ArrowLeft, Ban, BookOpen, Check, ChevronDown, Copy, ExternalLink, Hand, Lock, LogIn, LogOut, MoreHorizontal, Plug, Plus, RefreshCw, Search, Share2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KnowledgeView, LessonHit, McpLevel, McpServerView, McpToolView, SentLesson, UpForkAccount } from "@cairn/protocol";
import { Voice } from "./Voice";
import { useLive } from "../live/store";
import { WorkspaceHeader, WorkspacePage, WorkspaceMessage } from "../ui/workspace-page";
import { Badge, Button } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Menu } from "../ui/menu";
import { cx } from "../ui/presence";
import { TRUST } from "./Knowledge";
import { Switch } from "./Skills";
import { UpForkMark } from "../brand/UpForkMark";

const FIELD =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15";

function safeHost(address: string): string {
  try { return new URL(address).host; } catch { return ""; }
}

const LEVELS: { level: McpLevel; label: string; Icon: typeof Check }[] = [
  { level: "allow", label: "Always allow", Icon: Check },
  { level: "ask", label: "Needs approval", Icon: Hand },
  { level: "block", label: "Blocked", Icon: Ban },
];
const LEVEL_LABEL: Record<McpLevel, string> = { allow: "Always allow", ask: "Needs approval", block: "Blocked" };

const fail = (toast: ReturnType<typeof useToast>) => (e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" });

export function McpPage() {
  const store = useLive();
  const toast = useToast();
  const [servers, setServers] = useState<McpServerView[] | undefined>(undefined);
  const [account, setAccount] = useState<UpForkAccount | undefined>(undefined);
  const [knowledge, setKnowledge] = useState<KnowledgeView | undefined>(undefined);
  const [selected, setSelected] = useState("upfork");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [accountFailed, setAccountFailed] = useState(false);
  const [view, setView] = useState<"servers" | "sent">("servers");
  const [failedIcons, setFailedIcons] = useState<Set<string>>(() => new Set());
  const [serverQuery, setServerQuery] = useState("");
  const onError = useMemo(() => fail(toast), [toast]);

  const loadAccount = useCallback(() => {
    setAccountFailed(false);
    return store.op({ op: "upfork.account" }).then((r) => {
      setAccount(r.account);
      setKnowledge(r.knowledge);
    }, () => setAccountFailed(true));
  }, [store]);
  const loadServers = useCallback(() => {
    setError(undefined);
    return store.op({ op: "mcp.servers" }).then(
      (r) => setServers(r.servers),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [store]);
  useEffect(() => {
    void loadAccount();
    void loadServers();
    void store.refreshEnvironments().catch(() => undefined);
  }, [loadAccount, loadServers, store]);

  const replace = (s: McpServerView) => setServers((list) => list?.map((x) => (x.id === s.id ? s : x)));
  const server = servers?.find((s) => s.id === selected) ?? servers?.[0];
  const visibleServers = servers?.filter((s) => `${s.name} ${safeHost(s.url)}`.toLocaleLowerCase().includes(serverQuery.trim().toLocaleLowerCase())) ?? [];

  if (view === "sent") return <SentLessonsPage host={account?.host} onBack={() => setView("servers")} />;
  return (
    <WorkspacePage testId="mcp-page" className="workspace-page-content-wide">
      <WorkspaceHeader title="MCP servers" icon={<Plug />} actions={
          <>
            <label className="relative"><Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" /><input aria-label="Search MCP servers" value={serverQuery} onChange={(event) => setServerQuery(event.target.value)} placeholder="Search servers…" className="h-9 w-40 rounded-md border bg-background pl-8 pr-2 text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" /></label>
            <Button variant="primary" onClick={() => setAdding(true)} data-testid="mcp-add"><Plus aria-hidden className="size-3.5" />Add a server…</Button>
          </>
        }>
        Tools from other services that a strong model may call. Choose for each tool whether it runs, asks you first, or never runs: Cairn enforces it in every permission mode. What a server says about its tools is its own text, not an instruction.
      </WorkspaceHeader>

      {accountFailed && <WorkspaceMessage retry={() => void loadAccount()}>Cairn couldn’t load the UpFork account.</WorkspaceMessage>}
      <KnowledgeCard account={account} accountFailed={accountFailed} knowledge={knowledge} onAccount={(a, k) => (setAccount(a), k && setKnowledge(k), void loadServers())} onKnowledge={setKnowledge} onSent={() => setView("sent")} />
      <SharingQuestion open={account?.state === "signed_in" && knowledge !== undefined && !knowledge.sharingAsked} onKnowledge={setKnowledge} />

      {error && <WorkspaceMessage retry={() => void loadServers()}>Cairn couldn’t load the MCP servers. {error}</WorkspaceMessage>}
      {!servers && !error && <WorkspaceMessage loading>Connecting to the servers…</WorkspaceMessage>}
      {servers?.length === 0 && !error && <WorkspaceMessage>No servers available. Add a server to connect its tools.</WorkspaceMessage>}
      {servers && visibleServers.length === 0 && <WorkspaceMessage>No servers match “{serverQuery}”. Clear the search or add a server.</WorkspaceMessage>}
      {servers && server && (
        <div className="flex min-w-0 flex-col gap-3 @3xl:flex-row @3xl:items-start @3xl:gap-4">
          <nav aria-label="MCP servers" className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 @3xl:w-64 @3xl:shrink-0 @3xl:grid-cols-1" data-testid="mcp-servers">
            {visibleServers.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelected(s.id)}
                aria-current={s.id === server.id ? "page" : undefined}
                data-testid="mcp-server-tab"
                data-server={s.id}
                className={cx(
                  "workspace-server-tab flex h-8 min-w-0 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150",
                  s.id === server.id ? "bg-muted text-foreground" : "text-foreground/80 hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <span className={cx("size-1.5 shrink-0 rounded-full", s.state === "connected" ? "bg-success" : s.state === "failed" ? "bg-danger" : "bg-subtle-foreground")} aria-hidden />
                <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden>{s.builtIn ? <UpForkMark className="size-4" /> : s.iconData && !failedIcons.has(s.id) ? <img src={s.iconData} alt="" className="size-4 object-contain" onError={() => setFailedIcons((old) => new Set(old).add(s.id))} /> : <Plug className="size-4" />}</span>
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                {s.builtIn && <span className="text-[11px] text-muted-foreground">Built in</span>}
              </button>
            ))}
          </nav>
          <ServerDetail
            key={server.id}
            server={server}
            onChanged={replace}
            onRemoved={() => {
              setSelected("upfork");
              void loadServers();
            }}
            onSignOut={() => void store.op({ op: "upfork.signout" }).then((r) => (setAccount(r.account), toast(r.words, { tone: "success" }), void loadServers()), onError)}
          />
        </div>
      )}
      <AddServerDialog
      open={adding}
      onClose={() => setAdding(false)}
      onAdded={(s) => {
        setServers((list) => [...(list ?? []).filter((x) => x.id !== s.id), s]);
        setSelected(s.id);
        setAdding(false);
      }}
      />
    </WorkspacePage>
  );
}

// ─── UpFork: the account and the knowledge switch ───────────────────────────────────────────────────────────────

function KnowledgeCard({ account, accountFailed, knowledge, onAccount, onKnowledge, onSent }: { account: UpForkAccount | undefined; accountFailed: boolean; knowledge: KnowledgeView | undefined; onAccount: (a: UpForkAccount, k?: KnowledgeView) => void; onKnowledge: (k: KnowledgeView) => void; onSent: () => void }) {
  const store = useLive();
  const toast = useToast();
  const [searching, setSearching] = useState(false);
  const setOn = (on: boolean) => store.op({ op: "knowledge.set", enabled: on }).then((r) => onKnowledge(r.knowledge), fail(toast));

  const q = knowledge?.quota;
  const signedIn = account?.state === "signed_in";
  return (
    <section className="workspace-panel" data-testid="knowledge-card">
      <div className="flex min-w-0 flex-wrap items-start gap-3 px-3.5 py-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex items-center gap-2 text-[13.5px] font-medium"><UpForkMark className="size-4 text-foreground" />UpFork knowledge</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground" data-testid="knowledge-words">
            {knowledge?.words ?? (accountFailed ? "Knowledge settings are unavailable." : "Reading knowledge settings…")}
          </p>
          {signedIn && q && (
            <p className="mt-1 text-[12px] text-muted-foreground tabular-nums" data-testid="knowledge-quota">
              {q.unlimitedBy === "sharing" ? "Unlimited while you share" : q.limit === null ? "No limit on lessons this week." : `${q.remaining ?? 0} of ${q.limit} lesson lookups left`}
              {q.renewsAt && q.unlimitedBy !== "sharing" ? ` · renews ${new Date(q.renewsAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : ""}
              {knowledge?.spentUntil ? " · used up: sessions carry on without lessons" : ""}
            </p>
          )}
        </div>
        <Switch on={knowledge?.enabled ?? true} label={`UpFork knowledge is ${knowledge?.enabled === false ? "off" : "on"}`} onChange={(on) => void setOn(on)} testId="knowledge-switch" />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-t px-3.5 py-2.5" data-testid="upfork-account" data-state={account?.state ?? "loading"}>
        <div className="min-w-0 flex-1 basis-56 text-[12.5px]">
          {signedIn ? (
            <>
              <p>
                Signed in as <span className="font-medium">{account.displayName ?? "your UpFork account"}</span>
                {account.email ? <span className="text-muted-foreground"> · {account.email}</span> : null}
              </p>
              <p className="text-[12px] text-muted-foreground">
                {account.deviceName ? `This computer shows as “Cairn Code · ${account.deviceName}”. ` : ""}
                {account.signInEndsAt ? `Stays signed in while you use Cairn; ends ${new Date(account.signInEndsAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} if unused.` : ""}
              </p>
              {account.refresh && !account.refresh.ok && (
                <p className="mt-0.5 text-[12px] text-warning" data-testid="upfork-refresh-words">
                  {account.refresh.words}
                </p>
              )}
            </>
          ) : account ? (
            <p className="text-muted-foreground">
              {account.state === "needs_sign_in" ? "UpFork ended this sign-in. Sign in again for its knowledge; your own keys keep working." : `Not signed in to ${account?.host ?? "UpFork"}. Signing in opens your browser.`}
              {account.revokePending ? " A sign-out is still to be confirmed with UpFork." : ""}
            </p>
          ) : !accountFailed && <p role="status" className="text-muted-foreground">Reading the UpFork account…</p>}
          {account?.update && <p className="mt-0.5 text-[12px] text-warning">{account.update}</p>}
          {signedIn && account.scopeWords && (
            <p className="mt-0.5 text-[12px] text-warning" data-testid="upfork-scope-words">
              {account.scopeWords}
            </p>
          )}
        </div>
        {signedIn && account.scopeWords ? <UpForkSignIn label="Sign in again" onDone={(a) => (onAccount(a), void store.op({ op: "upfork.account" }).then((x) => onAccount(x.account, x.knowledge)))} /> : null}
        {signedIn ? (
          <Button size="sm" onClick={onSent} data-testid="sent-lessons-open">
            <BookOpen aria-hidden className="size-3.5" />
            Sent lessons
          </Button>
        ) : null}
        <Button size="sm" onClick={() => setSearching(true)} data-testid="lesson-search-open">
          <Search aria-hidden className="size-3.5" />
          Search lessons…
        </Button>
        {signedIn ? null : <UpForkSignIn label={account?.state === "needs_sign_in" ? "Sign in again" : "Sign in to UpFork"} onDone={(a) => (onAccount(a), void store.op({ op: "upfork.account" }).then((x) => onAccount(x.account, x.knowledge)))} />}
      </div>
      {signedIn && knowledge && <SharingRow knowledge={knowledge} onKnowledge={onKnowledge} />}
      <ProjectSwitches knowledge={knowledge} onChanged={() => void store.op({ op: "upfork.account" }).then((r) => onKnowledge(r.knowledge))} />
      <SearchDialog open={searching} onClose={() => setSearching(false)} />
    </section>
  );
}

/**
 * Signing in to UpFork: opens the system browser on UpFork's consent page and waits (a slow link is fine), polling the
 * core; closes by itself when the browser comes back. Used on this page and by the waiting banner (P14b's hook).
 */
export function UpForkSignIn({ label, onDone, size = "sm" }: { label: string; onDone?: (a: UpForkAccount) => void; size?: "sm" | "md" }) {
  const store = useLive();
  const toast = useToast();
  const [signing, setSigning] = useState<{ flowId: string; url: string; words?: string; failed?: boolean } | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  const poll = useCallback(
    (flowId: string) => {
      if (!mounted.current) return;
      timer.current = window.setTimeout(() => {
        store.op({ op: "upfork.signin.poll", flowId }).then(
          (r) => {
            if (!mounted.current) return;
            if (r.poll.state === "waiting") return poll(flowId);
            if (r.poll.state === "done" && r.poll.account) {
              setSigning(undefined);
              onDone?.(r.poll.account);
              toast(`Signed in to UpFork${r.poll.account.displayName ? ` as ${r.poll.account.displayName}` : ""}.`, { tone: "success" });
            } else setSigning((x) => (x ? { ...x, failed: true, ...(r.poll.words ? { words: r.poll.words } : {}) } : x));
          },
          () => poll(flowId),
        );
      }, 1200);
    },
    [store, onDone, toast],
  );
  const start = async () => {
    setStarting(true);
    try {
      const r = await store.op({ op: "upfork.signin.start" });
      if (!mounted.current) {
        await store.op({ op: "upfork.signin.cancel", flowId: r.start.flowId });
        return;
      }
      setSigning({ flowId: r.start.flowId, url: r.start.authorizeUrl });
      void window.cairn?.sessions.openExternal(r.start.authorizeUrl);
      poll(r.start.flowId);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setStarting(false);
    }
  };
  const cancel = () => {
    window.clearTimeout(timer.current);
    if (signing) void store.op({ op: "upfork.signin.cancel", flowId: signing.flowId }).catch(() => undefined);
    setSigning(undefined);
  };
  return (
    <>
      <Button size={size} variant="primary" disabled={starting} onClick={() => void start()} data-testid="upfork-signin">
        <LogIn aria-hidden className="size-3.5" />
        {starting ? "Connecting…" : label}
      </Button>
      <Dialog
        open={signing !== undefined}
        onClose={cancel}
        title={signing?.failed ? "Sign-in did not finish" : "Finish signing in in your browser"}
        description={signing?.failed ? signing.words : "Cairn opened UpFork's sign-in page. Sign in there and press Allow; this closes by itself. A slow link is fine: it waits."}
        width="sm"
        testId="upfork-signin-dialog"
        actions={
          <>
            <Button onClick={cancel}>Cancel</Button>
            {signing?.failed ? (
              <Button variant="primary" onClick={() => (cancel(), void start())} data-testid="upfork-signin-retry">
                Try again
              </Button>
            ) : (
              <Button variant="primary" onClick={() => signing && void window.cairn?.sessions.openExternal(signing.url)} data-testid="upfork-signin-reopen">
                Open the page again
              </Button>
            )}
          </>
        }
      />
    </>
  );
}

function ProjectSwitches({ knowledge, onChanged }: { knowledge: KnowledgeView | undefined; onChanged: () => void }) {
  const store = useLive();
  const toast = useToast();
  const envs = store.environments;
  if (!knowledge || envs.length === 0) return null;
  const off = new Set(knowledge.offProjects);
  const noLessons = new Set(knowledge.lessonsOffProjects);
  return (
    <details className="group border-t" data-testid="knowledge-projects">
      <summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3.5 text-[12.5px] text-muted-foreground hover:text-foreground">
        <ChevronDown aria-hidden className="size-3.5 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
        Per project{off.size > 0 ? ` · knowledge off in ${off.size}` : ""}
        {noLessons.size > 0 ? ` · no lessons from ${noLessons.size}` : ""}
      </summary>
      <div className="flex items-center gap-3 border-t px-3.5 py-1.5 text-[11.5px] text-subtle-foreground">
        <span className="min-w-0 flex-1">Project</span>
        <span className="w-[4.5rem] text-center">Knowledge</span>
        <span className="w-[4.5rem] text-center">Lessons</span>
      </div>
      <ul className="flex flex-col divide-y border-t">
        {envs.map((e) => (
          <li key={e.id} className="flex min-w-0 items-center gap-3 px-3.5 py-2" data-testid="knowledge-project" data-environment={e.id} data-lessons={noLessons.has(e.id) ? "off" : "on"}>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{e.name}</span>
              {noLessons.has(e.id) || off.has(e.id) ? <span className="block text-[11.5px] text-muted-foreground">Cairn drafts and sends no lesson from this project.</span> : null}
            </span>
            <span className="flex w-[4.5rem] justify-center">
              <Switch on={!off.has(e.id)} label={`UpFork knowledge in ${e.name}`} onChange={(on) => void store.op({ op: "knowledge.project", environmentId: e.id, enabled: on }).then(onChanged, fail(toast))} />
            </span>
            <span className="flex w-[4.5rem] justify-center">
              <Switch on={!noLessons.has(e.id)} label={`Lessons from ${e.name}`} onChange={(on) => void store.op({ op: "knowledge.lessons.project", environmentId: e.id, enabled: on }).then(onChanged, fail(toast))} testId="lessons-project-switch" />
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ─── The sharing deal and the sent lessons (P9b, policy item 14) ────────────────────────────────────────────────

const DEAL = "Share the lessons you choose to send, and UpFork's knowledge has no quota. Off, your plan's quota applies. Nothing is sent by itself: each lesson goes only when you press a button in its dialog.";

function SharingRow({ knowledge, onKnowledge }: { knowledge: KnowledgeView; onKnowledge: (k: KnowledgeView) => void }) {
  const store = useLive();
  const toast = useToast();
  const sharing = knowledge.sharing;
  const set = (on: boolean) => store.op({ op: "upfork.sharing", enabled: on }).then((r) => (onKnowledge(r.knowledge), toast(r.words, { tone: "success" })), fail(toast));
  return (
    <div className="flex min-w-0 items-start gap-3 border-t px-3.5 py-2.5" data-testid="sharing-row" data-sharing={sharing?.enabled ? "on" : "off"}>
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-info-soft text-info">
        <Share2 aria-hidden className="size-3.5" />
      </span>
      <div className="min-w-[12rem] flex-1">
        <p className="text-[13px] font-medium">Share lessons</p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">{DEAL}</p>
        {sharing && !sharing.ruleOn && <p className="mt-0.5 text-[12px] text-warning">UpFork has the no-quota deal off for everyone right now, so your plan's quota applies either way.</p>}
      </div>
      <Switch on={sharing?.enabled ?? false} label={`Sharing lessons is ${sharing?.enabled ? "on" : "off"}`} onChange={(on) => void set(on)} testId="sharing-switch" />
    </div>
  );
}

/** Asked once, the first time the person signs in to UpFork on this computer; "share" is chosen to start with. */
export function SharingQuestion({ open, onKnowledge }: { open: boolean; onKnowledge: (k: KnowledgeView) => void }) {
  const store = useLive();
  const toast = useToast();
  const [choice, setChoice] = useState<"on" | "off">("on");
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await store.op({ op: "upfork.sharing", enabled: choice === "on" });
      onKnowledge(r.knowledge);
      toast(r.words, { tone: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const option = (value: "on" | "off", title: string, words: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={choice === value}
      onClick={() => setChoice(value)}
      data-testid={`sharing-choice-${value}`}
      className={cx("flex w-full min-w-0 items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors duration-150", choice === value ? "border-primary bg-primary/5" : "hover:bg-muted/50")}
    >
      <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", choice === value ? "border-primary" : "border-input")}>
        <span className={cx("size-2 rounded-full transition-opacity duration-150", choice === value ? "bg-primary opacity-100" : "opacity-0")} />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium">{title}</span>
        <span className="block text-[12px] text-muted-foreground">{words}</span>
      </span>
    </button>
  );
  return (
    <Dialog
      open={open && !later}
      onClose={() => setLater(true)}
      title="Share the lessons you choose to send?"
      description="You can change this any time on this page, and turn lessons off for any project."
      width="md"
      testId="sharing-question"
      actions={
        <Button variant="primary" onClick={() => void save()} disabled={busy} data-primary data-testid="sharing-save">
          Save my choice
        </Button>
      }
    >
      <div role="radiogroup" aria-label="Sharing lessons" className="flex flex-col gap-2">
        {option("on", "Share my lessons", "UpFork's knowledge with no quota. A lesson still goes only when you press a button in its dialog.")}
        {option("off", "Don't share", "Your plan's quota of lesson lookups. You can still send a lesson when you choose to.")}
      </div>
    </Dialog>
  );
}

const STATE_WORDS: Record<string, { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info" }> = {
  waiting: { label: "Draft on your account", tone: "neutral" },
  published: { label: "Published · unverified", tone: "warning" },
  dropped: { label: "Dropped", tone: "neutral" },
  also_seen: { label: "Confirmed another lesson", tone: "success" },
};

/** The lessons Cairn sent from this account (GET /lessons): each with its state; "Drop" or "Take off the site", asked first. */
function SentLessonsPage({ host, onBack }: { host: string | undefined; onBack: () => void }) {
  const store = useLive();
  const toast = useToast();
  const [list, setList] = useState<{ lessons: SentLesson[]; words: string } | undefined>(undefined);
  const [asking, setAsking] = useState<SentLesson | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    return store.op({ op: "upfork.lessons" }).then(
      (r) => setList({ lessons: r.lessons, words: r.words }),
      () => setFailed(true),
    );
  }, [store]);
  useEffect(() => void load(), [load]);
  const base = host ? `${host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https"}://${host}` : "https://upfork.dev";
  const live = (l: SentLesson) => l.state === "published" && !l.takenOffAt;
  const remove = async () => {
    if (!asking) return;
    setBusy(true);
    try {
      const r = await store.op({ op: "upfork.lessons.remove", id: asking.id });
      setList({ lessons: r.lessons, words: r.words });
      toast(r.words, { tone: "success" });
      setAsking(undefined);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  // ST1 (U1d): the author's own Publish of a waiting lesson, asked first; UpFork's own words when it refuses.
  const [publishing, setPublishing] = useState<SentLesson | undefined>(undefined);
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  const publish = async (l: SentLesson) => {
    setBusy(true);
    try {
      const r = await store.op({ op: "upfork.lessons.publish", id: l.id });
      setList({ lessons: r.lessons, words: r.words });
      if (r.refused) setRefusals((x) => ({ ...x, [l.id]: r.words }));
      else {
        setRefusals((x) => Object.fromEntries(Object.entries(x).filter(([id]) => id !== l.id)));
        toast(r.words, { tone: "success" });
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
      setPublishing(undefined);
    }
  };
  return (
    <WorkspacePage testId="sent-lessons-page">
      <div>
        <Button size="sm" variant="ghost" onClick={onBack} data-testid="sent-lessons-back">
          <ArrowLeft aria-hidden className="size-3.5" />
          MCP servers
        </Button>
      </div>
      <WorkspaceHeader title="Sent lessons" icon={<BookOpen />}>
        The lessons you sent to UpFork from Cairn, newest first. A draft stays yours alone; a published one is on UpFork in your name. You can drop a draft or take a published lesson off the site.
      </WorkspaceHeader>
      <section className="workspace-panel" data-testid="sent-lessons">
        {!list ? (
          failed
            ? <WorkspaceMessage retry={() => void load()}>Cairn couldn’t read the sent lessons from UpFork.</WorkspaceMessage>
            : <WorkspaceMessage loading>Reading the list from UpFork…</WorkspaceMessage>
        ) : list.lessons.length === 0 ? (
          <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground" data-testid="sent-lessons-words">
            {list.words}
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {list.lessons.map((l) => {
              const s = l.takenOffAt ? { label: "Taken off the site", tone: "neutral" as const } : (STATE_WORDS[l.state] ?? { label: l.state, tone: "neutral" as const });
              const page = live(l) && l.number ? `${base}/lessons/${l.number}` : undefined;
              return (
                <li
                  key={l.id}
                  className={cx("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-3", page && "cursor-pointer hover:bg-muted/40")}
                  onClick={page ? () => void window.cairn?.sessions.openExternal(page) : undefined}
                  data-testid="sent-lesson"
                  data-state={l.takenOffAt ? "taken_off" : l.state}
                >
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                      {l.number ? <span className="font-mono text-[12px] text-muted-foreground">{l.number}</span> : null}
                      <span className="min-w-0 break-words" dir="auto">
                        {l.title}
                      </span>
                      <Badge tone={s.tone}>{s.label}</Badge>
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">
                      {[l.topic, l.model, l.appVersion ? `Cairn ${l.appVersion}` : "", l.createdAt ? new Date(l.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ""].filter(Boolean).join(" · ")}
                    </p>
                    {refusals[l.id] && l.state === "waiting" && (
                      <p className="mt-1 text-[12.5px] text-pretty text-warning" data-testid="sent-lesson-refused">
                        {refusals[l.id]}
                      </p>
                    )}
                  </div>
                  {page && (
                    <Button size="sm" variant="ghost" onClick={(e) => (e.stopPropagation(), void window.cairn?.sessions.openExternal(page))} data-testid="sent-lesson-open">
                      <ExternalLink aria-hidden className="size-3.5" />
                      Open on UpFork
                    </Button>
                  )}
                  {l.state === "waiting" && (
                    <Button size="sm" onClick={(e) => (e.stopPropagation(), setAsking(l))} data-testid="sent-lesson-drop">
                      Drop
                    </Button>
                  )}
                  {l.state === "waiting" && (
                    <Button size="sm" variant="primary" disabled={busy} onClick={(e) => (e.stopPropagation(), setPublishing(l))} data-testid="sent-lesson-publish">
                      Publish
                    </Button>
                  )}
                  {live(l) && (
                    <Button size="sm" onClick={(e) => (e.stopPropagation(), setAsking(l))} data-testid="sent-lesson-takeoff">
                      Take off the site
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <Dialog
        open={publishing !== undefined}
        onClose={() => setPublishing(undefined)}
        title="Publish this lesson?"
        description="It goes on UpFork in your name, after UpFork's own checks, for others to find. You can take it off the site later; its number stays yours."
        width="sm"
        testId="sent-lesson-publish-confirm"
        actions={
          <>
            <Button onClick={() => setPublishing(undefined)}>Cancel</Button>
            <Button variant="primary" data-primary disabled={busy} onClick={() => publishing && void publish(publishing)} data-testid="sent-lesson-publish-yes">
              Publish
            </Button>
          </>
        }
      />
      <Dialog
        open={asking !== undefined}
        onClose={() => setAsking(undefined)}
        title={asking?.state === "published" ? `Take ${asking.number ?? "this lesson"} off the site?` : "Drop this draft?"}
        description={
          asking?.state === "published"
            ? "Its page on UpFork will answer “not found” and searches stop showing it. Its number stays yours; you cannot put it back from Cairn."
            : "It is removed from your UpFork account. Nothing was published, so nobody else saw it."
        }
        width="sm"
        testId="sent-lesson-confirm"
        actions={
          <>
            <Button onClick={() => setAsking(undefined)}>Keep it</Button>
            <Button variant="danger" onClick={() => void remove()} disabled={busy} data-testid="sent-lesson-confirm-button">
              {asking?.state === "published" ? "Take off the site" : "Drop"}
            </Button>
          </>
        }
      >
        {asking && (
          <p className="text-[12.5px] break-words" dir="auto">
            {asking.title}
          </p>
        )}
      </Dialog>
    </WorkspacePage>
  );
}

function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useLive();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<LessonHit>();
  const [result, setResult] = useState<{ words: string; lessons: LessonHit[] } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy || query.trim().length < 2) return;
    setSelected(undefined);
    setResult(undefined);
    setBusy(true);
    try {
      const r = await store.op({ op: "knowledge.search", query: query.trim() });
      setResult({ words: r.words, lessons: r.lessons });
    } catch (e) {
      setResult({ words: e instanceof Error ? e.message : String(e), lessons: [] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Search UpFork's lessons"
      description="A search you make yourself. It works even with UpFork knowledge off."
      width="lg"
      testId="lesson-search-dialog"
      actions={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" onClick={() => void run()} disabled={busy || query.trim().length < 2} data-testid="lesson-search-run">
            Search
          </Button>
        </>
      }
    >
      <div className="flex items-center gap-2">
        <input className={FIELD} value={query} disabled={busy} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void run()} placeholder="An error's text, or a package and what you are doing" aria-label="Search lessons" data-testid="lesson-search-input" autoFocus />
        {open && <Voice key={selected?.number ?? "search"} op={store.op} disabled={busy} canDictate
          sessionId={undefined} agents={undefined} onAgent={undefined} current={undefined}
          reply={selected?.rule} insert={setQuery} lessonSearch />}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Review the dictated query before searching. Select a verified rule to read it aloud.</p>
      {result && (
        <div className="mt-3" data-testid="lesson-search-result">
          <p className="text-[12px] text-muted-foreground">{result.words}</p>
          {!result.lessons.length && <p>No matching lessons found.</p>}
          <ul className="mt-1.5 flex flex-col divide-y rounded-lg border">
            {result.lessons.map((l) => (
              <li key={l.number} className="px-3 py-2">
                <p className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="font-mono text-[12px]">{l.number}</span>
                  <span className="min-w-0 flex-1 font-medium">{l.title}</span>
                  <Badge tone={TRUST[l.trust].tone}>{TRUST[l.trust].label}</Badge>
                </p>
                <p className="mt-0.5 text-[12.5px] text-muted-foreground">{l.rule}</p>
                {l.number.startsWith("L-") && (l.trust === "confirmed" || l.trust === "approved") &&
                  <Button size="sm" disabled={!l.rule.trim() || l.rule.length > 200} onClick={() => setSelected(l)}
                    aria-pressed={selected === l}>Select {l.number} for voice</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}

// ─── One server ────────────────────────────────────────────────────────────────────────────────────────────────

function ServerDetail({ server, onChanged, onRemoved, onSignOut }: { server: McpServerView; onChanged: (s: McpServerView) => void; onRemoved: () => void; onSignOut: () => void }) {
  const store = useLive();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const read = server.tools.filter((t) => t.readOnly);
  const write = server.tools.filter((t) => !t.readOnly);
  const level = (to: McpLevel, which: { tool?: string; group?: "read" | "write" }) =>
    store.op({ op: "mcp.level", serverId: server.id, level: to, ...which }).then((r) => onChanged(r.server), fail(toast));
  const refresh = () => store.op({ op: "mcp.refresh", serverId: server.id }).then((r) => onChanged(r.server), fail(toast));
  const copy = () => void navigator.clipboard.writeText(server.url).then(() => toast("Address copied.", { tone: "success" }), fail(toast));

  return (
    <section className="workspace-panel flex-1" data-testid="mcp-server" data-server={server.id} data-state={server.state}>
      <header className="flex min-w-0 items-center gap-2 border-b px-3.5 py-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
          {server.builtIn ? <UpForkMark className="size-4" /> : server.iconData ? <img src={server.iconData} alt="" className="size-4 object-contain" onError={(event) => { event.currentTarget.hidden = true; }} /> : <Plug aria-hidden className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] font-semibold">
            {server.name}
            {server.builtIn && <Badge tone="info">Built in</Badge>}
            {server.state === "failed" && <Badge tone="danger">Not connected</Badge>}
            {server.state === "signed_out" && <Badge tone="warning">Signed out</Badge>}
          </p>
          <p className="flex min-w-0 items-center gap-1 text-[12px] text-muted-foreground">
            <span className="truncate font-mono" title={server.url} data-testid="mcp-url">
              {server.url}
            </span>
            <button type="button" onClick={copy} aria-label="Copy the address" title="Copy the address" className="inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent hover:text-foreground" data-testid="mcp-copy">
              <Copy aria-hidden className="size-3.5" />
            </button>
          </p>
        </div>
        {(server.builtIn ? server.state !== "signed_out" : true) && (
          <Button size="sm" onClick={() => (server.builtIn ? onSignOut() : setRemoving(true))} data-testid="mcp-disconnect">
            <LogOut aria-hidden className="size-3.5" />
            {server.builtIn ? "Disconnect (sign out)" : "Disconnect"}
          </Button>
        )}
        <Menu
          label={`${server.name} actions`}
          align="end"
          trigger={<MoreHorizontal aria-hidden className="size-4" />}
          triggerClassName="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
          items={[
            { id: "refresh", label: "List its tools again", icon: <RefreshCw aria-hidden className="size-4" />, onSelect: () => void refresh() },
            { id: "copy", label: "Copy the address", icon: <Copy aria-hidden className="size-4" />, onSelect: copy },
            ...(server.builtIn ? [] : ["separator" as const, { id: "remove", label: "Remove this server", danger: true, icon: <Trash2 aria-hidden className="size-4" />, onSelect: () => setRemoving(true) }]),
          ]}
        />
      </header>
      {server.words && <p className={cx("border-b px-3.5 py-2 text-[12.5px]", server.state === "failed" ? "text-danger" : "text-muted-foreground")}>{server.words}</p>}
      {server.tools.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">{server.state === "failed" ? "No tools listed: the server could not be reached." : "This server lists no tools."}</p>
      ) : (
        <>
          <ToolGroup title="Read-only tools" tools={read} serverId={server.id} onLevel={level} group="read" />
          <ToolGroup title="Tools that can change or send something" tools={write} serverId={server.id} onLevel={level} group="write" />
        </>
      )}
      <Dialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Remove ${server.name}?`}
        description="Cairn stops connecting to it and forgets its tools' settings. Nothing on the server changes."
        width="sm"
        testId="mcp-remove-dialog"
        actions={
          <>
            <Button onClick={() => setRemoving(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void store.op({ op: "mcp.remove", serverId: server.id }).then(() => (setRemoving(false), onRemoved()), fail(toast))} data-testid="mcp-remove-confirm">
              Remove
            </Button>
          </>
        }
      />
    </section>
  );
}

function ToolGroup({ title, tools, serverId, onLevel, group }: { title: string; tools: McpToolView[]; serverId: string; onLevel: (to: McpLevel, which: { tool?: string; group?: "read" | "write" }) => void; group: "read" | "write" }) {
  if (tools.length === 0) return null;
  const levels = new Set(tools.filter((t) => !t.lock?.fixed).map((t) => t.level));
  const summary = levels.size === 1 ? LEVEL_LABEL[[...levels][0]!] : "Mixed";
  return (
    <div className="border-b last:border-b-0" data-testid="mcp-group" data-group={group}>
      <div className="flex h-10 items-center gap-2 bg-muted/40 px-3.5">
        <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
          {title} <span className="font-normal text-muted-foreground tabular-nums">{tools.length}</span>
        </p>
        <Menu
          label={`${title}: one level for all`}
          align="end"
          width={230}
          trigger={
            <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground" data-testid="mcp-group-menu">
              {summary}
              <ChevronDown aria-hidden className="size-3.5" />
            </span>
          }
          triggerClassName="inline-flex h-7 items-center rounded-md px-2 hover:bg-accent hover:text-foreground"
          items={LEVELS.map((l) => ({ id: l.level, label: `${l.label} for all`, icon: <l.Icon aria-hidden className="size-4" />, onSelect: () => onLevel(l.level, { group }) }))}
        />
      </div>
      <ul className="flex flex-col divide-y">
        {tools.map((t) => (
          <ToolRow key={t.name} tool={t} serverId={serverId} onLevel={(to) => onLevel(to, { tool: t.name })} />
        ))}
      </ul>
    </div>
  );
}

function ToolRow({ tool, onLevel }: { tool: McpToolView; serverId: string; onLevel: (to: McpLevel) => void }) {
  const [more, setMore] = useState(false);
  const [schema, setSchema] = useState(false);
  const long = tool.description.length > 180 || tool.description.includes("\n");
  const inputs = tool.inputs.length === 0 ? "Takes no inputs" : `Takes ${tool.inputs.length} input${tool.inputs.length === 1 ? "" : "s"}: ${tool.inputs.join(", ")}`;
  return (
    <li className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 px-3.5 py-3" data-testid="mcp-tool" data-tool={tool.name} data-level={tool.level} data-locked={tool.lock ? (tool.lock.fixed ? "fixed" : "limited") : "no"}>
      <div className="min-w-0">
        <p className="text-[13px] font-medium break-words">
          {tool.title} <span className="font-mono text-[11.5px] font-normal text-subtle-foreground">{tool.name}</span>
        </p>
        {tool.description && (
          <>
            <p className={cx("mt-0.5 text-[12.5px] text-muted-foreground whitespace-pre-wrap break-words", !more && long && "line-clamp-2")} dir="auto" data-testid="mcp-tool-description">
              {tool.description}
            </p>
            {long && (
              <button type="button" onClick={() => setMore((m) => !m)} className="text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" data-testid="mcp-show-more">
                {more ? "Show less" : "Show more"}
              </button>
            )}
          </>
        )}
        <p className="mt-1 text-[12px] text-subtle-foreground" data-testid="mcp-inputs">
          {inputs}
        </p>
        <button type="button" onClick={() => setSchema((s) => !s)} aria-expanded={schema} className="mt-0.5 inline-flex items-center gap-1 text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" data-testid="mcp-schema-toggle">
          <ChevronDown aria-hidden className={cx("size-3.5 transition-transform duration-150 motion-reduce:transition-none", schema && "rotate-180")} />
          The whole schema
        </button>
        {schema && (
          <pre className="mt-1.5 max-h-64 overflow-auto rounded-lg border bg-muted/50 p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words" data-testid="mcp-schema">
            {tool.schema}
          </pre>
        )}
        {tool.lock && (
          <p className="mt-1.5 flex items-start gap-1.5 text-[12px] text-muted-foreground" data-testid="mcp-lock">
            <Lock aria-hidden className="mt-[2px] size-3.5 shrink-0" />
            <span>{tool.lock.reason}</span>
          </p>
        )}
      </div>
      <div role="radiogroup" aria-label={`${tool.title}: permission`} className="flex shrink-0 items-center gap-0.5 rounded-lg border bg-background p-0.5">
        {LEVELS.map(({ level, label, Icon }) => {
          const chosen = tool.level === level;
          const allowed = !tool.lock || (!tool.lock.fixed && tool.lock.allowed.includes(level));
          return (
            <button
              key={level}
              type="button"
              role="radio"
              aria-checked={chosen}
              aria-label={label}
              title={allowed ? label : `${label}: not allowed for this tool`}
              disabled={!allowed && !chosen}
              onClick={() => allowed && !chosen && onLevel(level)}
              data-testid="mcp-level"
              data-level={level}
              className={cx(
                "inline-flex size-7 items-center justify-center rounded-md transition-colors duration-150 disabled:opacity-35",
                chosen ? (level === "block" ? "bg-danger-soft text-danger" : level === "ask" ? "bg-warning-soft text-warning" : "bg-success-soft text-success") : "text-muted-foreground hover:bg-accent hover:text-foreground",
                tool.lock?.fixed && "cursor-default",
              )}
            >
              <Icon aria-hidden className="size-4" />
            </button>
          );
        })}
      </div>
    </li>
  );
}

function AddServerDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (s: McpServerView) => void }) {
  const store = useLive();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const add = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await store.op({ op: "mcp.add", name: name.trim(), url: url.trim() });
      onAdded(r.server);
      setName("");
      setUrl("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add an MCP server"
      description="A server you trust, over Streamable HTTP. Its tools are listed for you to set, read-only ones allowed and the others asking first."
      width="sm"
      testId="mcp-add-dialog"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void add()} disabled={busy || !name.trim() || url.trim().length < 8} data-testid="mcp-add-confirm">
            {busy ? "Connecting…" : "Add server"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2.5">
        <label className="text-[12px] font-medium text-muted-foreground" htmlFor="mcp-name">
          Name
        </label>
        <input id="mcp-name" className={FIELD} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Team notes" data-testid="mcp-name-input" />
        <label className="text-[12px] font-medium text-muted-foreground" htmlFor="mcp-url">
          Address
        </label>
        <input id="mcp-url" className={cx(FIELD, "font-mono")} value={url} maxLength={2000} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" data-testid="mcp-url-input" spellCheck={false} />
        {error && (
          <p className="text-[12px] text-danger" data-testid="mcp-add-error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
