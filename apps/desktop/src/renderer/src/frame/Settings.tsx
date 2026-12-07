/**
 * ST1 (Ramin's item 30): the settings window. The sections at the side, a search over every setting's name and line,
 * one plain line under each setting, a lock and its reason on a setting that cannot be loosened (item 20), and for the
 * open project its own values beside the general ones with the words for which one wins there. Every setting is read
 * and written through the operation that already owned it (D-ST1-01); the list and its words are `lib/settings.ts`.
 * Pages with more to them (Memory, Skills, MCP servers, Project knowledge) stay where they are: their row opens them.
 */
import { Download, ExternalLink, Lock, Search, Upload, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { AccountView, KnowOverview, KnowledgeView, MemoryOverview, NetworkSettings, UpForkAccount } from "@cairn/protocol";
import { searchSettings, sectionsOf, winsWords, type SectionId, type SettingDef } from "../lib/settings";
import { AUTO, mineModels } from "../lib/models";
import { modelOptions } from "./ModelOptions";
import { useLive } from "../live/store";
import { Button, Segmented } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Picker, PICKER_TRIGGER, TriggerLabel } from "../ui/menu";
import { cx } from "../ui/presence";
import { THEME_OPTIONS, useThemeChoice } from "../ui/theme";
import { WorkspaceMessage } from "../ui/workspace-page";
import { GitHubSettingsRow } from "./Git";
import { Switch } from "./Skills";

export type SettingsPage = "skills" | "mcp" | "memory" | "knowing";

const FIELD = "h-8 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-4 focus:ring-ring/15";

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** One setting: its label and line on the left, its control on the right; a locked one says so and why. */
function Row({ def, locked, children, below, wins }: { def: SettingDef; locked?: string | undefined; children?: ReactNode; below?: ReactNode; wins?: string | undefined }) {
  return (
    <li className="py-3" data-testid="setting-row" data-setting={def.id} data-locked={locked ? "true" : undefined}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <p className="flex items-center gap-1.5 text-[13.5px] font-medium">
            {locked && <Lock aria-label="Locked" className="size-3.5 shrink-0 text-muted-foreground" />}
            <span>{def.label}</span>
            {def.scope === "project" && <span className="rounded-md border px-1.5 text-[11px] leading-5 font-normal text-muted-foreground">General and per project</span>}
          </p>
          <p className="mt-0.5 text-[12.5px] text-pretty text-muted-foreground" data-testid="setting-line">
            {def.line}
          </p>
          {locked && (
            <p className="mt-1 text-[12.5px] text-pretty text-foreground/80" data-testid="setting-locked">
              Locked: {locked}
            </p>
          )}
        </div>
        {children && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{children}</div>}
      </div>
      {below}
      {wins && (
        <p className="mt-2 rounded-lg bg-muted/60 px-2.5 py-1.5 text-[12.5px] text-pretty" data-testid="setting-wins">
          {wins}
        </p>
      )}
    </li>
  );
}

/** A per-project switch under a general one: the project's own value and which one wins for it. */
function ProjectSwitch({ label, on, onChange, testId }: { label: string; on: boolean; onChange: (on: boolean) => void; testId: string }) {
  return (
    <div className="mt-2 flex min-h-8 items-center gap-2.5 text-[12.5px]">
      <Switch on={on} label={label} onChange={onChange} testId={testId} />
      <span aria-hidden>{label}</span>
    </div>
  );
}

function LinkButton({ onClick, children, testId }: { onClick: () => void; children: ReactNode; testId?: string }) {
  return (
    <Button size="sm" onClick={onClick} data-testid={testId}>
      <ExternalLink aria-hidden className="size-3.5" />
      {children}
    </Button>
  );
}

export function SettingsDialog({ open, onClose, projectId, onOpenPage, section: startAt }: { open: boolean; onClose: () => void; projectId: string | undefined; onOpenPage: (page: SettingsPage) => void; section?: SectionId | undefined }) {
  const store = useLive();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<SectionId>("account");
  const [project, setProject] = useState<string | undefined>(projectId);
  const content = useRef<HTMLDivElement>(null);
  const searching = query.trim().length > 0;
  useEffect(() => {
    if (open) {
      setProject(projectId ?? store.environments[0]?.id);
      void store.refreshEnvironments().catch(() => undefined);
      setQuery("");
      setSection(startAt ?? "account");
      // Opened for a section (the "Waiting for you" page's link): it is brought into view once drawn.
      if (startAt) requestAnimationFrame(() => content.current?.querySelector(`[data-section="${startAt}"]`)?.scrollIntoView({ block: "start" }));
    }
  }, [open, projectId, store, startAt]);
  const rows = useMemo(() => searchSettings(query), [query]);
  const sections = sectionsOf(rows);
  const projectName = store.environments.find((e) => e.id === project)?.name;
  const go = (id: SectionId) => {
    setSection(id);
    setQuery("");
    if (content.current) content.current.scrollTop = 0;
  };
  const open_ = (page: SettingsPage) => {
    onClose();
    onOpenPage(page);
  };
  const fail = (e: unknown) => toast(message(e), { tone: "danger" });

  return (
    <Dialog open={open} onClose={onClose} title="Settings" description="Everything you can change in Cairn Code, with one line on what each does." width="xl" testId="settings-dialog" actions={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="workspace-settings-layout flex min-h-0 min-w-0 flex-1 flex-col">
        <nav aria-label="Settings sections" className="workspace-settings-nav" data-testid="settings-nav">
          {sections.map((s) => (
            <button key={s.id} type="button" onClick={() => go(s.id)} aria-current={section === s.id ? "true" : undefined} data-section-link={s.id} className={cx("flex min-h-8 shrink-0 items-center rounded-lg px-2.5 text-left text-[13px] transition-colors", section === s.id ? "bg-muted font-medium text-foreground" : "text-foreground/80 hover:bg-muted/60")}>
              {s.title}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background/50 px-4 py-3">
            <div className="relative min-w-0 flex-1 basis-48">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <label className="visually-hidden" htmlFor="settings-search">
                Search settings
              </label>
              <input id="settings-search" data-autofocus dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); } }} placeholder="Search settings" data-testid="settings-search" className={cx(FIELD, "w-full pr-8 pl-8")} />
              {query && (
                <button type="button" aria-label="Clear the search" onClick={() => setQuery("")} className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground">
                  <X aria-hidden className="size-3.5" />
                </button>
              )}
            </div>
            {store.environments.length > 0 && (
              <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
                <span className="shrink-0 text-muted-foreground">Project values for</span>
                <Picker
                  label="The project whose own values are shown"
                  prefer="below"
                  align="end"
                  value={project ?? ""}
                  onChange={setProject}
                  options={store.environments.map((e) => ({ id: e.id, label: e.name, hint: e.folders[0]?.path }))}
                  trigger={<TriggerLabel>{projectName ?? "Choose a project"}</TriggerLabel>}
                  triggerClassName={PICKER_TRIGGER}
                  testId="settings-project"
                />
              </div>
            )}
          </div>
          <div ref={content} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4" data-testid="settings-content">
            {sections.length === 0 && <div className="py-4"><WorkspaceMessage>No setting matches “<bdi>{query}</bdi>”.</WorkspaceMessage></div>}
            {sections.filter((s) => searching || s.id === section).map((s) => (
              <section key={s.id} aria-label={s.title} data-section={s.id} className="border-b py-4 last:border-b-0">
                <h3 className="mb-1 flex items-center justify-between gap-2 text-[15px] font-semibold tracking-[-0.01em]">
                  {s.title}
                  {searching && <Button size="sm" onClick={() => go(s.id)}>Open section</Button>}
                </h3>
                <ul className="divide-y">
                  {rows
                    .filter((r) => r.section === s.id)
                    .map((def) => (
                      <SettingControl key={def.id} def={def} open={open} project={project} projectName={projectName} openPage={open_} fail={fail} />
                    ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** Each setting's control, from the operation that owns it. */
function SettingControl({ def, open, project, projectName, openPage, fail }: { def: SettingDef; open: boolean; project: string | undefined; projectName: string | undefined; openPage: (p: SettingsPage) => void; fail: (e: unknown) => void }) {
  const store = useLive();
  const set = (patch: Parameters<typeof store.setPrefs>[0]) => void store.setPrefs(patch).catch(fail);
  switch (def.id) {
    case "upfork-account":
    case "knowledge":
    case "lessons":
    case "sharing":
      return <UpForkRows def={def} open={open} project={project} projectName={projectName} openPage={openPage} fail={fail} />;
    case "github-account":
      return (
        <Row def={def}>
          <div className="min-w-72">
            <GitHubSettingsRow />
          </div>
        </Row>
      );
    case "accounts":
      return <AccountsRow def={def} fail={fail} />;
    case "auto-replace-model":
      return <Row def={def}><Switch on={store.autoReplaceModel} label={def.label} onChange={(on) => set({ autoReplaceModel: on })} testId="setting-auto-replace-model" /></Row>;
    case "backup-model":
    case "checker-model": {
      const backup = def.id === "backup-model";
      const models = mineModels(store.accounts).filter((m) => backup || m.tier !== "unknown");
      const options = modelOptions(models).filter((m) => m.id !== AUTO).map((m) => ({ ...m, id: models.find((x) => x.ref === m.id)!.id }));
      const value = backup ? store.backupModel : store.checkerModel;
      const defaultLabel = backup ? "Use fallback rules" : "Use the builder's model";
      const current = models.find((m) => m.id === value);
      return (
        <Row def={def}>
          <Picker label={def.label} testId={`setting-${def.id}`} width={380} align="end" prefer="below" value={value}
            options={[{ id: "", label: defaultLabel }, ...options]}
            onChange={(id) => set(backup ? { backupModel: id || null } : { checkerModel: id || null })}
            trigger={<TriggerLabel>{current?.displayName ?? (value ? "Saved model unavailable" : defaultLabel)}</TriggerLabel>}
            triggerClassName={PICKER_TRIGGER} />
        </Row>
      );
    }
    case "theme":
      return <ThemeRow def={def} />;
    case "learning":
      return (
        <Row def={def}>
          <Switch on={store.learning} label={def.label} onChange={(on) => set({ learning: on })} testId="setting-learning" />
        </Row>
      );
    case "orchestra":
      return (
        <Row def={def}>
          <Segmented label={def.label} testId="setting-orchestra" value={store.orchestra} onChange={(v) => set({ orchestra: v })} options={[{ value: "ask", label: "Ask me" }, { value: "auto", label: "Decide" }, { value: "never", label: "Never" }]} />
        </Row>
      );
    case "no-progress":
      return (
        <Row def={def}>
          <Segmented<"2" | "3" | "5" | "10" | "20"> label={def.label} testId="setting-no-progress" value={String(store.noProgressRounds) as "3"} onChange={(v) => set({ noProgressRounds: Number(v) })} options={["2", "3", "5", "10", "20"].map((n) => ({ value: n as "3", label: `${n} rounds` }))} />
        </Row>
      );
    case "contract-wait":
      return (
        <Row def={def}>
          <Switch on={store.contractWait} label={def.label} onChange={(on) => set({ contractWait: on })} testId="setting-contract-wait" />
        </Row>
      );
    case "checker-always":
      return (
        <Row def={def}>
          <Switch on={store.checkerAlways} label={def.label} onChange={(on) => set({ checkerAlways: on })} testId="setting-checker-always" />
        </Row>
      );
    case "large":
      return (
        <Row
          def={def}
          below={
            <div className="mt-2 flex flex-col gap-2 text-[12.5px]" data-testid="setting-large">
              {(
                [
                  ["criteria", "Criteria", store.largeCriteria, [1, 2, 3, 4], (n: number) => set({ largeCriteria: n })],
                  ["words", "Words in the request", store.largeWords, [20, 40, 60, 80], (n: number) => set({ largeWords: n })],
                  ["files", "Changed files", store.largeFiles, [2, 3, 4, 5], (n: number) => set({ largeFiles: n })],
                ] as const
              ).map(([id, label, value, options, change]) => (
                <div key={id} className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="w-40 shrink-0 text-muted-foreground">{label}</span>
                  <Segmented label={`${label}: a task is large from`} testId={`setting-large-${id}`} value={String(value)} onChange={(v) => change(Number(v))} options={options.map((n) => ({ value: String(n), label: n === options[options.length - 1] ? `${n} (Cairn's)` : String(n) }))} />
                </div>
              ))}
            </div>
          }
          locked="higher numbers are not offered. Cairn's are the most it allows; yours can only make more tasks count as large (item 20)."
        />
      );
    case "ask-default":
      return (
        <Row def={def}>
          <Segmented<"0" | "5" | "15" | "30" | "60">
            label="Minutes before an unanswered question goes on with its recommended answer"
            testId="ask-default-minutes"
            value={String(store.askDefaultMinutes) as "15"}
            onChange={(v) => set({ askDefaultMinutes: Number(v) })}
            options={[{ value: "5", label: "5 min" }, { value: "15", label: "15 min" }, { value: "30", label: "30 min" }, { value: "60", label: "1 h" }, { value: "0", label: "Never" }]}
          />
        </Row>
      );
    case "ask-no-assume":
      return (
        <Row def={def}>
          <Switch on={store.askNoAssumptions} label={def.label} onChange={(on) => set({ askNoAssumptions: on })} testId="ask-no-assume" />
        </Row>
      );
    case "ask-stops":
      return (
        <Row def={def}>
          <Switch on={store.askStopsWork} label={def.label} onChange={(on) => set({ askStopsWork: on })} testId="ask-stops" />
        </Row>
      );
    case "never-assumed":
      return (
        <Row def={def} locked="always on. A setting may only make Cairn stricter than its own rule, never looser (item 20), so this cannot be turned off.">
          <Switch on label={`${def.label} (locked on)`} onChange={() => undefined} testId="setting-never-assumed" />
        </Row>
      );
    case "memory":
    case "map":
      return <SwitchPageRow def={def} open={open} project={project} projectName={projectName} openPage={openPage} fail={fail} />;
    case "skills":
      return (
        <Row def={def}>
          <LinkButton onClick={() => openPage("skills")} testId="setting-open-skills">
            Open Skills
          </LinkButton>
        </Row>
      );
    case "mcp":
      return (
        <Row def={def}>
          <LinkButton onClick={() => openPage("mcp")} testId="setting-open-mcp">
            Open MCP servers
          </LinkButton>
        </Row>
      );
    case "notify":
      return (
        <Row def={def}>
          <Switch on={store.notify} label={def.label} onChange={(on) => set({ notify: on })} testId="setting-notify" />
        </Row>
      );
    case "auto-archive":
      return (
        <Row def={def}>
          <Segmented<"0" | "7" | "14" | "30" | "60" | "90"> label={def.label} testId="setting-auto-archive" value={String(store.autoArchiveDays) as "30"} onChange={(v) => set({ autoArchiveDays: Number(v) })} options={[{ value: "7", label: "7 days" }, { value: "14", label: "14" }, { value: "30", label: "30" }, { value: "60", label: "60" }, { value: "90", label: "90" }, { value: "0", label: "Never" }]} />
        </Row>
      );
    case "proxy":
    case "attempts":
      return <NetworkRow def={def} open={open} fail={fail} />;
    case "keep-awake":
      return <KeepAwakeRow def={def} />;
    case "leaves":
      return <Row def={def} />;
    case "transfer":
      return <TransferRow def={def} fail={fail} />;
    default:
      return <Row def={def} />;
  }
}

function ThemeRow({ def }: { def: SettingDef }) {
  const theme = useThemeChoice();
  const toast = useToast();
  return (
    <Row def={def} below={!theme.saved ? <p className="mt-2 text-[12.5px] text-warning">Applied for now, but it could not be saved for the next start.</p> : undefined}>
      <Segmented
        label="Theme"
        options={THEME_OPTIONS}
        value={theme.choice}
        testId="theme-choice"
        onChange={(choice) => void theme.setChoice(choice).catch((e: unknown) => toast(`The theme was not changed: ${message(e).replace(/\.$/, "")}. Cairn keeps the current one.`, { tone: "danger" }))}
      />
    </Row>
  );
}

function KeepAwakeRow({ def }: { def: SettingDef }) {
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  const [on, setOn] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!bridge?.power) return;
    void bridge.power.get().then((s) => setOn(s.keepAwake));
    return bridge.power.onState((s) => setOn(s.keepAwake));
  }, [bridge]);
  if (on === undefined) return <Row def={def} />;
  return (
    <Row def={def}>
      <Switch on={on} label={def.label} onChange={(v) => void bridge?.power.set(v).then((s) => setOn(s.keepAwake))} testId="setting-keep-awake" />
    </Row>
  );
}

/** Memory and the project map: a general switch, the open project's own, which wins, and the page they live on. */
function SwitchPageRow({ def, open, project, projectName, openPage, fail }: { def: SettingDef; open: boolean; project: string | undefined; projectName: string | undefined; openPage: (p: SettingsPage) => void; fail: (e: unknown) => void }) {
  const store = useLive();
  const [view, setView] = useState<MemoryOverview | KnowOverview | undefined>(undefined);
  const memory = def.id === "memory";
  const load = useCallback(() => (memory ? store.op({ op: "memory.overview" }).then((r) => setView(r.overview)) : store.op({ op: "knowing.overview" }).then((r) => setView(r.overview))).catch(() => setView(undefined)), [memory, store]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  const toggle = (on: boolean, projectId?: string) =>
    (memory ? store.op({ op: "memory.switch", enabled: on, ...(projectId ? { projectId } : {}) }).then((r) => setView(r.overview)) : store.op({ op: "knowing.switch", enabled: on, ...(projectId ? { projectId } : {}) }).then((r) => setView(r.overview))).catch(fail);
  const locked = view && !view.available ? (memory ? "secure storage is locked, so memory cannot be read or changed now. Unlock it and Cairn turns memory back to your choice." : "secure storage is locked, so the project map cannot be read or changed now.") : undefined;
  const projectOn = view && project ? !view.offProjects.includes(project) : true;
  const page: SettingsPage = memory ? "memory" : "knowing";
  return (
    <Row
      def={def}
      locked={locked}
      below={view && project && projectName && !locked ? <ProjectSwitch label={`${def.label} for ${projectName}`} on={projectOn} onChange={(on) => void toggle(on, project)} testId={`setting-${def.id}-project`} /> : undefined}
      wins={view && project && projectName && !locked ? winsWords(view.enabled, projectOn, projectName).words : undefined}
    >
      {view && !locked && <Switch on={view.enabled} label={`${def.label}, for every project`} onChange={(on) => void toggle(on)} testId={`setting-${def.id}`} />}
      <LinkButton onClick={() => openPage(page)} testId={`setting-open-${page}`}>
        {memory ? "Open Memory" : "Open Project knowledge"}
      </LinkButton>
    </Row>
  );
}

/** UpFork's account, its knowledge (general and per project), lessons per project, and the sharing deal. */
function UpForkRows({ def, open, project, projectName, openPage, fail }: { def: SettingDef; open: boolean; project: string | undefined; projectName: string | undefined; openPage: (p: SettingsPage) => void; fail: (e: unknown) => void }) {
  const store = useLive();
  const [account, setAccount] = useState<UpForkAccount | undefined>(undefined);
  const [knowledge, setKnowledge] = useState<KnowledgeView | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!open) return;
    store.op({ op: "upfork.account" }).then(
      (r) => {
        setAccount(r.account);
        setKnowledge(r.knowledge);
        setError(undefined);
      },
      (e: unknown) => setError(message(e)),
    );
  }, [open, store]);
  const signedIn = account?.state === "signed_in";
  if (def.id === "upfork-account")
    return (
      <Row def={def} below={error ? <p className="mt-1 text-[12.5px] text-muted-foreground">{error}</p> : undefined}>
        <span className="text-[12.5px] text-muted-foreground" data-testid="setting-upfork-state">
          {account ? (signedIn ? `Signed in${account.email ? ` as ${account.email}` : ""}` : account.state === "needs_sign_in" ? "Needs signing in again" : "Not signed in") : "…"}
        </span>
        <LinkButton onClick={() => openPage("mcp")} testId="setting-open-upfork">
          {signedIn ? "Manage on MCP servers" : "Sign in on MCP servers"}
        </LinkButton>
      </Row>
    );
  if (!knowledge) return <Row def={def} />;
  if (def.id === "knowledge") {
    const projectOn = project ? !knowledge.offProjects.includes(project) : true;
    const locked = knowledge.available ? undefined : knowledge.words;
    return (
      <Row
        def={def}
        locked={locked}
        below={project && projectName && !locked ? <ProjectSwitch label={`UpFork knowledge for ${projectName}`} on={projectOn} onChange={(on) => void store.op({ op: "knowledge.project", environmentId: project, enabled: on }).then(() => store.op({ op: "upfork.account" })).then((r) => setKnowledge(r.knowledge), fail)} testId="setting-knowledge-project" /> : undefined}
        wins={project && projectName && !locked ? winsWords(knowledge.enabled, projectOn, projectName).words : undefined}
      >
        {!locked && <Switch on={knowledge.enabled} label="UpFork knowledge, for every project" onChange={(on) => void store.op({ op: "knowledge.set", enabled: on }).then((r) => setKnowledge(r.knowledge), fail)} testId="setting-knowledge" />}
      </Row>
    );
  }
  if (def.id === "lessons") {
    if (!project || !projectName) return <Row def={def} />;
    const on = !knowledge.lessonsOffProjects.includes(project);
    return (
      <Row def={def} wins={on ? `On for ${projectName}: Cairn may draft lessons here for you to send or dismiss.` : `Off for ${projectName}: no lesson is ever drafted or sent from it.`}>
        <Switch on={on} label={`Lessons from ${projectName}`} onChange={(v) => void store.op({ op: "knowledge.lessons.project", environmentId: project, enabled: v }).then(() => store.op({ op: "upfork.account" })).then((r) => setKnowledge(r.knowledge), fail)} testId="setting-lessons-project" />
      </Row>
    );
  }
  // Sharing: the deal lives on UpFork's side, so it needs the sign-in.
  const locked = signedIn ? undefined : "sign in to UpFork first: the sharing deal is kept with your UpFork account.";
  return (
    <Row def={def} locked={locked}>
      {!locked && knowledge.sharing && <Switch on={knowledge.sharing.enabled} label={def.label} onChange={(on) => void store.op({ op: "upfork.sharing", enabled: on }).then((r) => setKnowledge(r.knowledge), fail)} testId="setting-sharing" />}
    </Row>
  );
}

function NetworkRow({ def, open, fail }: { def: SettingDef; open: boolean; fail: (e: unknown) => void }) {
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  const [net, setNet] = useState<NetworkSettings | undefined>(undefined);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [manual, setManual] = useState(false);
  useEffect(() => {
    if (!open || !bridge) return;
    void bridge.network.get().then((r) => {
      if (!r.ok) return;
      setNet(r.settings);
      if (r.settings.proxy.mode === "manual") {
        setHost(r.settings.proxy.host);
        setPort(String(r.settings.proxy.port));
        setManual(true);
      }
    });
  }, [open, bridge]);
  if (!net || !bridge) return <Row def={def} />;
  const save = (next: NetworkSettings) =>
    void bridge.network.set(next).then((r) => {
      if (r.ok) setNet(r.settings);
      else fail(new Error(r.error));
    });
  if (def.id === "attempts")
    return (
      <Row def={def}>
        <Segmented<"1" | "2" | "3" | "5" | "8" | "12"> label={def.label} testId="setting-attempts" value={String(net.maxAttempts) as "1" | "2" | "3" | "5" | "8" | "12"} onChange={(v) => save({ ...net, maxAttempts: Number(v) })} options={["1", "2", "3", "5", "8", "12"].map((n) => ({ value: n as "1" | "2" | "3" | "5" | "8" | "12", label: n }))} />
      </Row>
    );
  const manualOk = host.trim() !== "" && Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535;
  return (
    <Row
      def={def}
      below={
        manual ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
            <label className="visually-hidden" htmlFor="proxy-host">Proxy host</label>
            <input id="proxy-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="proxy.example.com" className={cx(FIELD, "w-56")} data-testid="setting-proxy-host" />
            <label className="visually-hidden" htmlFor="proxy-port">Proxy port</label>
            <input id="proxy-port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder="8080" inputMode="numeric" className={cx(FIELD, "w-24")} data-testid="setting-proxy-port" />
            <Button size="sm" disabled={!manualOk} onClick={() => save({ ...net, proxy: { mode: "manual", scheme: net.proxy.mode === "manual" ? net.proxy.scheme : "http", host: host.trim(), port: Number(port) } })} data-testid="setting-proxy-save">
              Use this proxy
            </Button>
          </div>
        ) : undefined
      }
    >
      <Segmented<"system" | "none" | "manual">
        label={def.label}
        testId="setting-proxy"
        value={manual ? "manual" : net.proxy.mode}
        onChange={(mode) => {
          // "My proxy" shows its fields; it is used once its host and port are given.
          setManual(mode === "manual");
          if (mode !== "manual") save({ ...net, proxy: { mode } });
        }}
        options={[{ value: "system", label: "Windows' proxy" }, { value: "none", label: "None" }, { value: "manual", label: "My proxy" }]}
      />
    </Row>
  );
}

/** Provider keys: each account with its models, a connection test, replacing its key, removing it; and adding a key (brief §4.3). */
function AccountsRow({ def, fail }: { def: SettingDef; fail: (e: unknown) => void }) {
  const store = useLive();
  const toast = useToast();
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<AccountView | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const test = async (a: AccountView) => {
    if (!bridge) return;
    setBusy(a.id);
    try {
      const r = await bridge.providers.test(a.id);
      if (!r.ok) throw new Error(r.error);
      if (r.report.ok) await store.refreshAccounts();
      toast(r.report.summary, { tone: r.report.ok ? "success" : "danger" });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Row
      def={def}
      below={
        <>
          <ul className="mt-2 flex flex-col gap-1.5" data-testid="setting-accounts">
            {store.accounts.length === 0 && <li className="text-[12.5px] text-muted-foreground">No key yet. Add one to start a session.</li>}
            {store.accounts.map((a) => (
              <li key={a.id} className="workspace-panel flex flex-wrap items-center gap-2 px-3 py-2.5" data-testid="setting-account" data-account={a.id}>
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-[13px] font-medium" dir="auto">{a.label}</p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    {a.provider === "custom" ? a.baseUrl : a.provider} · {a.models.length} model{a.models.length === 1 ? "" : "s"}
                    {a.hasKey ? "" : " · no key"}
                  </p>
                </div>
                <Button size="sm" disabled={busy === a.id} onClick={() => void test(a)}>
                  {busy === a.id ? "Testing…" : "Test connection"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(a)} data-testid="setting-account-remove">
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          {adding ? <AddKeyForm onDone={() => setAdding(false)} fail={fail} /> : null}
        </>
      }
    >
      {!adding && (
        <Button size="sm" onClick={() => setAdding(true)} data-testid="setting-add-key">
          Add a key
        </Button>
      )}
      <Dialog
        open={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        title={`Remove ${removing?.label ?? "this account"}?`}
        description="Its key is deleted from secure storage and its models leave the model picker. Past sessions keep their record. To use it again you add the key again."
        width="sm"
        actions={
          <>
            <Button onClick={() => setRemoving(undefined)}>Cancel</Button>
            <Button
              variant="danger"
              data-primary
              onClick={() => {
                const a = removing;
                setRemoving(undefined);
                if (!a || !bridge) return;
                void bridge.providers.remove(a.id).then(
                  (r) => (r.ok ? store.refreshAccounts() : fail(new Error(r.error))),
                  fail,
                );
              }}
            >
              Remove
            </Button>
          </>
        }
      />
    </Row>
  );
}

const PROVIDERS = [
  { id: "openai", label: "OpenAI", format: "openai" as const },
  { id: "anthropic", label: "Anthropic", format: "anthropic" as const },
  { id: "custom", label: "Another (OpenAI-compatible)", format: "openai" as const },
];

export function AddKeyForm({ onDone, fail }: { onDone: () => void; fail: (e: unknown) => void }) {
  const store = useLive();
  const toast = useToast();
  const id = useId();
  const [provider, setProvider] = useState("openai");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const p = PROVIDERS.find((x) => x.id === provider)!;
  const ok = key.trim() !== "" && (provider !== "custom" || baseUrl.trim() !== "");
  const add = async () => {
    const bridge = window.cairn;
    setBusy(true);
    try {
      const r = await bridge.providers.add({ provider, format: p.format, label: label.trim() || p.label, baseUrl: baseUrl.trim(), apiKey: key.trim() });
      if (!r.ok) throw new Error(r.error);
      if (!r.outcome.ok) throw new Error(r.outcome.report.summary);
      // The recommendation (§4.3): add every model the key can use; cheap ones take easy steps and lower the bill.
      const models = await bridge.providers.setModels(r.outcome.account.id, r.outcome.account.models.map((m) => m.modelKey));
      if (!models.ok) throw new Error(models.error);
      await store.refreshAccounts();
      toast(r.outcome.recommendation || r.outcome.report.summary, { tone: "success" });
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      setKey("");
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-[12.5px]" data-testid="setting-add-key-form">
      <Segmented label="Provider" testId="setting-add-provider" value={provider} onChange={setProvider} options={PROVIDERS.map((x) => ({ value: x.id, label: x.label }))} />
      <div className="flex flex-wrap gap-2">
        <label className="visually-hidden" htmlFor={`${id}-label`}>Provider name (optional)</label>
        <input id={`${id}-label`} value={label} onChange={(e) => setLabel(e.target.value)} dir="auto" placeholder={provider === "custom" ? "Provider name" : p.label} className={cx(FIELD, "w-44 max-w-full")} />
        {provider === "custom" && (
          <>
            <label className="visually-hidden" htmlFor={`${id}-base`}>Base address</label>
            <input id={`${id}-base`} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" className={cx(FIELD, "w-64 max-w-full")} data-testid="setting-add-base" />
          </>
        )}
        <label className="visually-hidden" htmlFor={`${id}-key`}>Key</label>
        <input id={`${id}-key`} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the key" className={cx(FIELD, "min-w-48 flex-1")} data-testid="setting-add-key-input" />
      </div>
      <p className="text-muted-foreground">Cairn checks the key with the provider and adds every model it can use. The key goes to secure storage and only ever to this provider.</p>
      <div className="flex justify-end gap-2">
        <Button size="sm" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={!ok || busy} onClick={() => void add()} data-testid="setting-add-key-save">
          {busy ? "Checking…" : "Add the key"}
        </Button>
      </div>
    </div>
  );
}

/** The settings file: saved and read through the system's dialogs (main), built and checked by the core. */
function TransferRow({ def, fail }: { def: SettingDef; fail: (e: unknown) => void }) {
  const store = useLive();
  const toast = useToast();
  const [report, setReport] = useState<{ applied: string[]; refused: { key: string; why: string }[] } | undefined>(undefined);
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  if (!bridge) return <Row def={def} />;
  const exportFile = async () => {
    const r = await bridge.sessions.exportSettings();
    if (!r.ok) return fail(new Error(r.error));
    if (r.path) toast(`Saved to ${r.path}. It holds no key, sign-in or account.`, { tone: "success" });
  };
  const importFile = async () => {
    const r = await bridge.sessions.importSettings();
    if (!r.ok) return fail(new Error(r.error));
    if (!r.path) return;
    setReport({ applied: r.applied, refused: r.refused });
    // The prefs are read again; an imported theme was applied by main and reaches every window by itself.
    await store.reloadPrefs();
  };
  return (
    <Row
      def={def}
      below={
        report ? (
          <div className="mt-2 rounded-lg bg-muted/60 px-2.5 py-2 text-[12.5px]" data-testid="setting-import-report">
            <p>
              {report.applied.length} setting{report.applied.length === 1 ? "" : "s"} applied{report.refused.length > 0 ? `, ${report.refused.length} not` : ""}.
            </p>
            {report.refused.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                {report.refused.map((x) => (
                  <li key={x.key}>
                    <span className="font-mono text-[11.5px]">{x.key}</span>: {x.why}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : undefined
      }
    >
      <Button size="sm" onClick={() => void exportFile().catch(fail)} data-testid="setting-export">
        <Download aria-hidden className="size-3.5" />
        Export…
      </Button>
      <Button size="sm" onClick={() => void importFile().catch(fail)} data-testid="setting-import">
        <Upload aria-hidden className="size-3.5" />
        Import…
      </Button>
    </Row>
  );
}

