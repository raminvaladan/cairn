/**
 * UpFork's knowledge in a session (P9, brief §8, principle 3: provenance). Each lesson the engine put in front of the
 * model is a row: where it came from (preflight for this project, or the error it was found for), its trust word as a
 * label of evidence, its rule, and "Helped" / "Did not help". Saying either records it here; sending it to UpFork is a
 * second, explicit choice. A solved error that no lesson covered becomes a draft the person reads, edits and sends, or
 * dismisses. Nothing on this page sends anything without the person's click.
 *
 * Everything a lesson or a product says is data from UpFork, shown as text, never acted on.
 */
import { BookOpen, CircleSlash, ExternalLink, Gauge, Lightbulb, Package, PenLine, PowerOff, ThumbsDown, ThumbsUp, WifiOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { LessonDraftFields, TrustWord } from "@cairn/protocol";
import type { KnowledgeRow } from "../lib/timeline";
import { useLive } from "../live/store";
import { Badge, Button, Segmented } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { cx } from "../ui/presence";
import { COLUMN } from "./TimelineRows";

const FIELD =
  "w-full min-w-0 rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15";

/** The trust word as a label of evidence (U1b): what UpFork knows about who stands behind the lesson. */
export const TRUST: Record<TrustWord, { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info"; words: string }> = {
  unverified: { label: "Unverified", tone: "warning", words: "Only its author stands behind it so far." },
  published: { label: "Published", tone: "neutral", words: "Published by the owner of what it is about." },
  confirmed: { label: "Confirmed", tone: "success", words: "Other accounts applied it and it held." },
  approved: { label: "Approved by UpFork", tone: "info", words: "UpFork checked it and approved it." },
  doubtful: { label: "Doubtful", tone: "danger", words: "Some who applied it say it did not hold." },
  outdated: { label: "Outdated", tone: "danger", words: "Written for an older version than yours." },
};

const open = (url: string) => void window.cairn?.sessions.openExternal(url);

function Card({ icon, title, badge, children, testId, data }: { icon: ReactNode; title: ReactNode; badge?: ReactNode; children: ReactNode; testId: string; data?: Record<string, string> }) {
  return (
    <div className={cx(COLUMN, "py-1.5")} data-row="knowledge" data-testid={testId} {...data}>
      <div className="rounded-xl border bg-card px-3.5 py-3 shadow-xs">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-info-soft text-info">{icon}</span>
          <span className="min-w-0">{title}</span>
          {badge}
        </p>
        <div className="mt-1.5 pl-8">{children}</div>
      </div>
    </div>
  );
}

export function KnowledgeRowView({ row, sessionId }: { row: KnowledgeRow; sessionId: string }) {
  switch (row.variant) {
    case "lesson":
      return <LessonCard row={row} sessionId={sessionId} />;
    case "state":
      return <StateNote row={row} />;
    case "products":
      return <ProductsCard row={row} />;
    case "draft":
      return <DraftCard row={row} sessionId={sessionId} />;
  }
}

function LessonCard({ row, sessionId }: { row: KnowledgeRow; sessionId: string }) {
  const store = useLive();
  const toast = useToast();
  const l = row.lesson!;
  const trust = TRUST[l.trust ?? "published"];
  const [asking, setAsking] = useState<boolean | undefined>(undefined);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const rate = async (helped: boolean, send: boolean) => {
    setBusy(true);
    try {
      const r = await store.op({ op: "lesson.rate", sessionId, lessonNumber: l.lessonNumber, helped, send, ...(note.trim() ? { note: note.trim().slice(0, 1000) } : {}) });
      toast(r.words, { tone: "success" });
      setAsking(undefined);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      icon={<BookOpen aria-hidden className="size-3.5" />}
      title={
        <>
          UpFork lesson <span className="font-mono">{l.lessonNumber}</span>
          <span className="font-normal text-muted-foreground">{l.trigger === "error" ? " · found for the error above" : " · found by preflight for this project"}</span>
        </>
      }
      badge={<Badge tone={trust.tone}>{trust.label}</Badge>}
      testId="lesson-row"
      data={{ "data-lesson": l.lessonNumber, "data-trust": l.trust ?? "published", "data-trigger": l.trigger }}
    >
      {l.title && <p className="text-[13px]">{l.title}</p>}
      {l.rule && <p className="mt-1 border-l-2 border-info/40 pl-2.5 text-[12.5px] text-foreground/85" data-testid="lesson-rule">{l.rule}</p>}
      <p className="mt-1.5 text-[11.5px] text-subtle-foreground">
        {trust.words} A label of evidence, not an instruction: Cairn never runs a command from a lesson without asking you.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {l.rated ? (
          <p className="mr-auto text-[12px] text-muted-foreground" data-testid="lesson-rated">
            {l.rated.helped ? "You said it helped" : "You said it did not help"}
            {l.rated.sent ? " · sent to UpFork" : " · noted here only"}
          </p>
        ) : (
          <>
            <Button size="sm" onClick={() => setAsking(true)} data-testid="lesson-helped">
              <ThumbsUp aria-hidden className="size-3.5" />
              Helped
            </Button>
            <Button size="sm" onClick={() => setAsking(false)} data-testid="lesson-not-helped">
              <ThumbsDown aria-hidden className="size-3.5" />
              Did not help
            </Button>
          </>
        )}
        {l.page && (
          <Button size="sm" variant="ghost" onClick={() => open(l.page!)} className={l.rated ? "" : "ml-auto"} data-testid="lesson-open">
            <ExternalLink aria-hidden className="size-3.5" />
            Open on UpFork
          </Button>
        )}
      </div>
      <Dialog
        open={asking !== undefined}
        onClose={() => setAsking(undefined)}
        title={asking ? `Did ${l.lessonNumber} help here?` : `${l.lessonNumber} did not help here?`}
        description="Cairn notes it in this session. You can also tell UpFork, in your name, so the lesson's page shows it."
        width="sm"
        testId="lesson-rate-dialog"
        actions={
          <>
            <Button onClick={() => void rate(asking === true, false)} disabled={busy} data-testid="lesson-rate-local">
              Only note it here
            </Button>
            <Button variant="primary" onClick={() => void rate(asking === true, true)} disabled={busy} data-testid="lesson-rate-send">
              Send to UpFork
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] text-muted-foreground">
          Sending tells UpFork the lesson's number, {asking ? "that it worked" : "that it did not hold, and why"}, the packages and versions of this project, and the model's name. Nothing else from this session.
        </p>
        <label className="mt-3 block text-[12px] font-medium text-muted-foreground" htmlFor="lesson-note">
          {asking ? "A note (optional)" : "What happened instead (sent with it)"}
        </label>
        <textarea id="lesson-note" className={cx(FIELD, "mt-1 h-20 resize-none")} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder={asking ? "It fixed the build on the first try." : "The same error came back after the fix."} />
      </Dialog>
    </Card>
  );
}

const STATE_ICON = { off: PowerOff, project_off: PowerOff, spent: Gauge, unreachable: WifiOff, unavailable: CircleSlash, signed_out: CircleSlash } as const;

function StateNote({ row }: { row: KnowledgeRow }) {
  const s = row.state!;
  const Icon = STATE_ICON[s.state ?? "unavailable"];
  return (
    <div className={cx(COLUMN, "py-1.5")} data-row="knowledge" data-testid="knowledge-state" data-state={s.state}>
      <p className="flex items-start gap-2 px-2 text-[12.5px] text-muted-foreground">
        <Icon aria-hidden className="mt-[3px] size-3.5 shrink-0" />
        <span>{s.words ?? "UpFork's knowledge was not used for this step."}</span>
      </p>
    </div>
  );
}

function ProductsCard({ row }: { row: KnowledgeRow }) {
  const list = row.products ?? [];
  return (
    <Card icon={<Package aria-hidden className="size-3.5" />} title="UpFork has something for this, before Cairn writes it" testId="products-row">
      <ul className="flex flex-col divide-y">
        {list.map((p) => (
          <li key={p.slug} className="flex min-w-0 items-start gap-3 py-2 first:pt-0.5" data-product={p.slug}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{p.title}</p>
              <p className="text-[12px] text-muted-foreground">{[p.price, p.license].filter(Boolean).join(" · ")}</p>
              {p.summary && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-foreground/80">{p.summary}</p>}
            </div>
            {p.url && (
              <Button size="sm" onClick={() => open(p.url)} data-testid="product-open">
                <ExternalLink aria-hidden className="size-3.5" />
                Open on UpFork
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[11.5px] text-subtle-foreground">The model was told these exist. Ask it to install one if you want it; installing always asks you first.</p>
    </Card>
  );
}

const DRAFT_FIELDS: { key: keyof LessonDraftFields; label: string; rows: number; max: number; hint?: string }[] = [
  { key: "title", label: "The surprise, in a line", rows: 1, max: 120 },
  { key: "rule", label: "Rule: if you see this, do that", rows: 2, max: 200 },
  { key: "topic", label: "Topic (one or two lower-case words)", rows: 1, max: 40, hint: "networking, postgresql, docker" },
  { key: "applies_to", label: "Applies to", rows: 1, max: 600, hint: "next@>=16.3 <17, or other: PostgreSQL 16" },
  { key: "assumed", label: "What was assumed", rows: 2, max: 2000 },
  { key: "happened", label: "What happened, with the exact error", rows: 3, max: 4000 },
  { key: "why", label: "Why (if known)", rows: 2, max: 2000 },
  { key: "fix", label: "The fix", rows: 2, max: 2000 },
  { key: "snippet", label: "Before and after (Markdown)", rows: 4, max: 1500 },
  { key: "check", label: "The check that proves it", rows: 1, max: 400 },
  { key: "evidence", label: "Evidence", rows: 3, max: 2000 },
];
const KINDS = [
  { value: "tools", label: "Tools" },
  { value: "not-in-docs", label: "Not in the docs" },
  { value: "newer", label: "Newer" },
  { value: "my-mistake", label: "A mistake" },
] as const;

/**
 * The draft's own check in the window, the same limits as `LessonDraftFields` (which the core parses where the op
 * enters). Not the zod schema itself: zod 4 probes `new Function` for its fast path, and the window's CSP forbids eval,
 * so a parse here reports a CSP violation (LESSONS P9.3).
 */
function checkDraft(fields: Record<string, string>): { ok: true; value: LessonDraftFields } | { ok: false; problem: string } {
  const v = (k: string) => (fields[k] ?? "").trim();
  for (const f of DRAFT_FIELDS) {
    if (f.key !== "why" && v(f.key).length === 0) return { ok: false, problem: `“${f.label}” is empty.` };
    if (v(f.key).length > f.max) return { ok: false, problem: `“${f.label}” is longer than ${f.max} characters.` };
  }
  if (!/^[a-z0-9.+#-]+( [a-z0-9.+#-]+)?$/.test(v("topic"))) return { ok: false, problem: "The topic is one or two lower-case words." };
  const kind = v("kind");
  if (kind !== "newer" && kind !== "not-in-docs" && kind !== "my-mistake" && kind !== "tools") return { ok: false, problem: "Choose the kind of lesson." };
  return {
    ok: true,
    value: {
      title: v("title"), kind, rule: v("rule"), snippet: v("snippet"), check: v("check"), applies_to: v("applies_to"), assumed: v("assumed"),
      happened: v("happened"), fix: v("fix"), evidence: v("evidence"), topic: v("topic"),
      ...(v("why") ? { why: v("why") } : {}),
      ...(v("packages") ? { packages: v("packages") } : {}),
    },
  };
}

function DraftCard({ row, sessionId }: { row: KnowledgeRow; sessionId: string }) {
  const store = useLive();
  const toast = useToast();
  const d = row.draft!;
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>(() => ({ ...d.fields }));
  const [busy, setBusy] = useState(false);
  const parsed = checkDraft(fields);
  const done = d.outcome === "sent" || d.outcome === "dismissed";
  const send = async () => {
    if (!parsed.ok) return;
    setBusy(true);
    try {
      const r = await store.op({ op: "lesson.draft.send", sessionId, draftId: d.draftId, fields: parsed.value });
      toast(r.words, { tone: r.words.startsWith("Sent") ? "success" : "danger" });
      if (r.words.startsWith("Sent")) setEditing(false);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const dismiss = () => store.op({ op: "lesson.draft.dismiss", sessionId, draftId: d.draftId }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
  return (
    <Card icon={<Lightbulb aria-hidden className="size-3.5" />} title="No UpFork lesson covered this error, and it is solved now" testId="draft-row" data={{ "data-draft": d.draftId, "data-outcome": d.outcome ?? "waiting" }}>
      <p className="font-mono text-[12px] break-words text-foreground/80" dir="auto">
        {d.query}
      </p>
      {done ? (
        <p className="mt-2 text-[12px] text-muted-foreground" data-testid="draft-outcome">
          {d.words}
        </p>
      ) : (
        <>
          <p className="mt-1.5 text-[12px] text-muted-foreground">Cairn drafted a lesson from this session so the next builder does not lose the time. Nothing is sent until you read it and press Send.{d.outcome === "failed" && d.words ? ` Last try: ${d.words}` : ""}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" onClick={() => setEditing(true)} data-testid="draft-open">
              <PenLine aria-hidden className="size-3.5" />
              Read and send…
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void dismiss()} data-testid="draft-dismiss">
              Dismiss
            </Button>
          </div>
        </>
      )}
      <Dialog
        open={editing}
        onClose={() => setEditing(false)}
        title="Send this lesson to UpFork?"
        description="It goes as a draft, about no product, in your name. It stays yours alone until you publish it on upfork.dev, where UpFork checks it first."
        width="lg"
        testId="draft-dialog"
        actions={
          <>
            <Button onClick={() => setEditing(false)}>Not now</Button>
            <Button variant="primary" onClick={() => void send()} disabled={busy || !parsed.ok} data-testid="draft-send">
              Send to UpFork
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2.5">
          <div>
            <p className="text-[12px] font-medium text-muted-foreground">Kind</p>
            <div className="mt-1">
              <Segmented label="Kind of lesson" options={KINDS} value={fields["kind"] as (typeof KINDS)[number]["value"]} onChange={(k) => setFields((f) => ({ ...f, kind: k }))} />
            </div>
          </div>
          {DRAFT_FIELDS.map((f) => (
            <div key={f.key}>
              <label className="text-[12px] font-medium text-muted-foreground" htmlFor={`draft-${f.key}`}>
                {f.label}
              </label>
              {f.rows === 1 ? (
                <input id={`draft-${f.key}`} className={cx(FIELD, "mt-1 h-8 py-0")} value={fields[f.key] ?? ""} maxLength={f.max} placeholder={f.hint} onChange={(e) => setFields((x) => ({ ...x, [f.key]: e.target.value }))} data-testid={`draft-field-${f.key}`} spellCheck={false} />
              ) : (
                <textarea id={`draft-${f.key}`} className={cx(FIELD, "mt-1 resize-y font-[inherit]", f.key === "snippet" || f.key === "happened" || f.key === "evidence" ? "font-mono text-[12px]" : "")} rows={f.rows} value={fields[f.key] ?? ""} maxLength={f.max} onChange={(e) => setFields((x) => ({ ...x, [f.key]: e.target.value }))} data-testid={`draft-field-${f.key}`} />
              )}
            </div>
          ))}
          {!parsed.ok && (
            <p className="text-[12px] text-warning" data-testid="draft-invalid">
              {parsed.problem}
            </p>
          )}
        </div>
      </Dialog>
    </Card>
  );
}
