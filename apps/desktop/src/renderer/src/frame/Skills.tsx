/**
 * The Skills page (P13, brief §8): what is installed, where each came from, on or off, and remove; and adding a skill
 * by hand from a folder, with a clear warning first. A skill is text the model reads and nothing more (U6): the page
 * says so, and nothing on it can change a permission.
 */
import { FolderOpen, Package, Plus, Search, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SkillPreview, SkillView } from "@cairn/protocol";
import { useLive } from "../live/store";
import { WorkspaceHeader, WorkspacePage, WorkspaceMessage } from "../ui/workspace-page";
import { Badge, Button } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { Content } from "../ui/content";
import { cx } from "../ui/presence";
import { when } from "./Sidebar";
import { blockDirection, persianLetters } from "../lib/bidi";

/** A themed on/off switch (never a native checkbox). */
export function Switch({ on, label, onChange, testId }: { on: boolean; label: string; onChange: (on: boolean) => void; testId?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      data-testid={testId}
      onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150", on ? "border-primary bg-primary" : "border-input bg-muted")}
    >
      <span className={cx("absolute size-3.5 rounded-full shadow-xs transition-[left,background-color] duration-150 motion-reduce:transition-none", on ? "left-[18px] bg-primary-foreground" : "left-[2px] bg-muted-foreground")} />
    </button>
  );
}

function SkillRow({ s, onToggle, onRemove, onDetails }: { s: SkillView; onToggle: (on: boolean) => void; onRemove: () => void; onDetails: () => void }) {
  return (
    <li className="flex min-w-0 items-start gap-3 px-3 py-2.5" data-testid="skill-row" data-skill={s.name} data-enabled={s.enabled}>
      <button type="button" onClick={onDetails} aria-label={`Details for ${s.name}`} className={cx("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border", s.origin === "bundled" ? "bg-info-soft text-info" : "bg-muted text-muted-foreground")}>
        {s.origin === "bundled" ? <Sparkles aria-hidden className="size-4" /> : <Package aria-hidden className="size-4" />}
      </button>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <button type="button" onClick={onDetails} className="truncate font-mono text-[13px] font-medium text-left hover:underline">{s.name}</button>
          {s.origin === "bundled" ? <Badge tone="info">Bundled</Badge> : <Badge>Installed by you</Badge>}
          {!s.enabled && <Badge tone="warning">Off</Badge>}
        </p>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground" dir={blockDirection(s.description)}>{persianLetters(s.description)}</p>
        <p className="mt-1 truncate text-[11.5px] text-subtle-foreground" title={s.from}>
          {s.origin === "bundled" ? "Ships with Cairn Code" : `From ${s.from}`}
          {s.installedAt ? ` · added ${when(s.installedAt)}` : ""}
          {` · ${s.files.length === 0 ? "SKILL.md only" : `SKILL.md and ${s.files.length} file${s.files.length === 1 ? "" : "s"}`}`}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
        {s.origin === "installed" && (
          <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove ${s.name}`} data-testid="skill-remove">
            <Trash2 aria-hidden className="size-3.5" />
            Remove
          </Button>
        )}
        <Switch on={s.enabled} label={`${s.name} is ${s.enabled ? "on" : "off"}`} onChange={onToggle} testId="skill-switch" />
      </div>
    </li>
  );
}

export function SkillsPage() {
  const store = useLive();
  const toast = useToast();
  const [skills, setSkills] = useState<SkillView[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<SkillPreview | undefined>(undefined);
  const [removing, setRemoving] = useState<SkillView | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<{ skill: SkillView; body?: string; loading: boolean; error?: string }>();
  const detailRequest = useRef(0);
  const fail = useCallback((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }), [toast]);

  useEffect(() => {
    let active = true;
    void store.op({ op: "skills.list" }).then(
      (r) => { if (active) setSkills(r.skills); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [store, attempt]);

  const pick = async () => {
    const reply = await window.cairn?.sessions.pickFolder();
    if (!reply) return;
    if (!reply.ok) return fail(new Error(reply.error));
    if (!reply.path) return;
    try {
      setPreview((await store.op({ op: "skills.inspect", folder: reply.path })).preview);
    } catch (e) {
      fail(e);
    }
  };
  const install = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      setSkills((await store.op({ op: "skills.install", folder: preview.folder, sha256: preview.sha256 })).skills);
      toast(`Added the skill ${preview.name}.`, { tone: "success" });
      setPreview(undefined);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleSkills = skills?.filter((s) => !normalizedQuery || `${s.name} ${s.description}`.toLocaleLowerCase().includes(normalizedQuery)) ?? [];
  const bundled = visibleSkills.filter((s) => s.origin === "bundled");
  const installed = visibleSkills.filter((s) => s.origin === "installed");
  const row = (s: SkillView) => (
    <SkillRow
      key={s.name}
      s={s}
      onToggle={(on) => store.op({ op: "skills.enable", name: s.name, enabled: on }).then((r) => setSkills(r.skills), fail)}
      onRemove={() => setRemoving(s)}
      onDetails={async () => {
        const request = ++detailRequest.current;
        setDetail({ skill: s, loading: true });
        try {
          const result = await store.op({ op: "skills.detail", name: s.name });
          if (detailRequest.current === request) setDetail({ skill: s, body: result.body, loading: false });
        } catch (error) {
          if (detailRequest.current === request) setDetail({ skill: s, loading: false, error: error instanceof Error ? error.message : String(error) });
        }
      }}
    />
  );

  return (
    <WorkspacePage testId="skills-page">
      <WorkspaceHeader title="Skills" icon={<Sparkles />} actions={
          <>
            <label className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input aria-label="Search skills" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search skills…" className="h-9 w-40 rounded-md border bg-background pl-8 pr-2 text-[12.5px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            </label>
            <Button variant="primary" onClick={() => void pick()} data-testid="skill-add">
              <Plus aria-hidden className="size-3.5" />
              Add from a folder…
            </Button>
          </>
        }>
        Written methods the model reads for a kind of task, in the open SKILL.md format. A smaller model is given the one skill that matches its task; a stronger one sees the list and loads what it needs. A skill never changes what the model is allowed to do.
      </WorkspaceHeader>

      {failed && <WorkspaceMessage retry={() => { setFailed(false); setAttempt((value) => value + 1); }}>Cairn couldn’t load the skills list.</WorkspaceMessage>}
      {!skills && !failed && <WorkspaceMessage loading>Loading skills…</WorkspaceMessage>}
      {skills && (
        <>
          {normalizedQuery && visibleSkills.length === 0 && <WorkspaceMessage>No skills match “{query}”.</WorkspaceMessage>}
          <section className="workspace-panel" data-testid="skills-bundled">
            <h3 className="flex h-10 items-center gap-2 border-b px-3.5 text-[13px] font-medium">
              <span className="min-w-0 flex-1 truncate">Bundled with Cairn Code</span>
              <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{bundled.length}</span>
            </h3>
            <ul className="grid gap-2 xl:grid-cols-2">{bundled.map(row)}</ul>
          </section>
          <section className="workspace-panel" data-testid="skills-installed">
            <h3 className="flex h-10 items-center gap-2 border-b px-3.5 text-[13px] font-medium">
              <span className="min-w-0 flex-1 truncate">Installed by you</span>
              <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{installed.length}</span>
            </h3>
            {installed.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3">
                <p className="text-[12.5px] text-muted-foreground">None yet. A skill is a folder with a SKILL.md file in it.</p>
                <Button size="sm" onClick={() => void pick()}>
                  <FolderOpen aria-hidden className="size-3.5" />
                  Choose a folder…
                </Button>
              </div>
            ) : (
              <ul className="grid gap-2 xl:grid-cols-2">{installed.map(row)}</ul>
            )}
          </section>
        </>
      )}

      <Dialog
        open={detail !== undefined}
        onClose={() => { detailRequest.current++; setDetail(undefined); }}
        title={detail?.skill.name ?? "Skill details"}
        description={detail ? `${detail.skill.enabled ? "On" : "Off"} · ${detail.skill.origin === "bundled" ? "Bundled with Cairn Code" : `Installed by you from ${detail.skill.from}`}` : undefined}
        width="lg"
        testId="skill-detail-dialog"
      >
        {detail?.loading ? <WorkspaceMessage loading>Loading skill details…</WorkspaceMessage> : detail?.error ? <WorkspaceMessage>{detail.error}</WorkspaceMessage> : detail?.body ? <div className="max-h-[60vh] overflow-y-auto"><Content text={detail.body} /></div> : null}
      </Dialog>

      <Dialog
        open={preview !== undefined}
        onClose={() => setPreview(undefined)}
        title={preview ? `Add the skill ${preview.name}?` : "Add a skill"}
        description="Read this before you add it."
        width="lg"
        testId="skill-install-dialog"
        actions={
          <>
            <Button onClick={() => setPreview(undefined)}>Cancel</Button>
            <Button variant="primary" onClick={() => void install()} disabled={busy || preview?.clash === "bundled"} data-testid="skill-install-confirm">
              {preview?.clash === "installed" ? "Replace and add" : "Add skill"}
            </Button>
          </>
        }
      >
        {preview && (
          <div className="flex flex-col gap-3">
            <div className="rounded-lg border border-warning/35 bg-warning-soft p-3" data-testid="skill-warning">
              <p className="flex items-center gap-2 text-[13px] font-medium text-warning">
                <ShieldAlert aria-hidden className="size-4 shrink-0" />
                Add only skills from people you trust
              </p>
              <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-9 text-[12.5px] text-foreground/85">
                {preview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[12.5px] text-muted-foreground">{preview.description}</p>
              <p className="mt-1 truncate font-mono text-[11.5px] text-subtle-foreground" title={preview.folder}>
                {preview.folder}
              </p>
            </div>
            <div>
              <p className="text-[12px] font-medium text-muted-foreground">Files · {Math.max(1, Math.round(preview.bytes / 1024))} KB</p>
              <ul className="mt-1 flex max-h-28 flex-col gap-0.5 overflow-y-auto font-mono text-[12px]" data-testid="skill-files">
                <li>SKILL.md</li>
                {preview.files.map((f) => (
                  <li key={f} className="truncate" title={f}>
                    {f}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[12px] font-medium text-muted-foreground">What the model will read</p>
              <pre className="mt-1 max-h-52 overflow-y-auto rounded-lg border bg-muted/50 p-2.5 font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap" data-testid="skill-body">
                {preview.body.replace(/^(?:[ \t]*\r?\n)+/, "")}
              </pre>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        title={`Remove ${removing?.name ?? "this skill"}?`}
        description="Its copy in Cairn Code's data folder is deleted. The folder you added it from is not touched."
        width="sm"
        testId="skill-remove-dialog"
        actions={
          <>
            <Button onClick={() => setRemoving(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              data-testid="skill-remove-confirm"
              onClick={() => {
                const s = removing;
                setRemoving(undefined);
                if (s) store.op({ op: "skills.remove", name: s.name }).then((r) => setSkills(r.skills), fail);
              }}
            >
              Remove
            </Button>
          </>
        }
      />
    </WorkspacePage>
  );
}
