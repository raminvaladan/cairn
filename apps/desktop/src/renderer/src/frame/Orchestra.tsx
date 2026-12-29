/**
 * The orchestra on screen (brief §10, P14): the three-way offer with its forecasts, a worker's step in its leader's
 * timeline (its child session one click away, judged by its checks), the standing permission while it is in force with
 * the way to take it back (D-P14-01), the result that sets the forecast beside the real cost split by model, and a
 * worker session's line back to its leader. Everything drawn here comes from the log's own events.
 */
import { ArrowUpRight, Network, ShieldCheck, Users, X } from "lucide-react";
import type { EventPayload, OrchestraSetting } from "@cairn/protocol";
import { dismissKey, useDismissed } from "../lib/dismissed";
import { shortPath, type ResultRow, type ToolRow } from "../lib/timeline";
import { Badge, Button, IconButton, StateIcon } from "../ui/controls";
import { Picker } from "../ui/menu";
import { cx } from "../ui/presence";
import { PausesLine } from "./ProofCard";

type Offered = EventPayload<"orchestra.offered">;
type Choice = Offered["options"][number]["choice"];

const CHOICE_TITLE: Record<Choice, string> = {
  alone: "The strong model alone",
  cheap: "One cheaper model",
  orchestra: "The orchestra",
};

/** "$0.0123" below a cent, "$1.23" above; "price unknown" when a model's price is not known. */
export function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return "price unknown";
  if (n === 0) return "$0";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

function tokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}

/** The offer: the parts, then three equal cards (each ends in its button), then what the forecast rests on. */
export function OfferCard({ row, waiting, onAnswer, modelName }: { row: ToolRow; waiting: boolean; onAnswer: (text: string) => void; modelName: (id: string) => string }) {
  const { offered, chosen } = row.offer!;
  const models: Record<Choice, string> = {
    alone: modelName(offered.leaderModelId),
    cheap: modelName(offered.workerModelId),
    orchestra: `${modelName(offered.leaderModelId)} leads · ${modelName(offered.workerModelId)} works`,
  };
  return (
    <section aria-label="How should this task be done?" data-testid="orchestra-offer" data-chosen={chosen?.choice} className="@container my-2 ml-8 rounded-xl border bg-card shadow-xs">
      <header className="flex items-start gap-2.5 px-3.5 pt-3 pb-2">
        <Network aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold tracking-[-0.01em]">How should this task be done?</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">The model split it into {offered.parts.length} parts. Each way is forecast before any work starts.</p>
        </div>
      </header>
      <ol className="mx-3.5 mb-2.5 flex flex-col gap-1" data-testid="orchestra-parts">
        {offered.parts.map((p, i) => (
          <li key={i} className="flex min-w-0 items-baseline gap-2 text-[12.5px]">
            <span className="w-4 shrink-0 text-right text-[11.5px] text-muted-foreground tabular-nums">{i + 1}.</span>
            <span className="min-w-0 flex-1 truncate" dir="auto" title={p.brief}>
              {p.title}
            </span>
            {p.folder && <span className="max-w-[14rem] min-w-0 shrink truncate font-mono text-[11.5px] text-muted-foreground" title={p.folder}>{p.folder}</span>}
          </li>
        ))}
      </ol>
      <div className="grid grid-cols-1 gap-2 border-t px-3.5 py-3 @lg:grid-cols-3 @lg:grid-rows-[auto_auto_auto_auto_1fr_auto] @lg:gap-y-0" data-testid="orchestra-options">
        {offered.options.map((o) => {
          const picked = chosen?.choice === o.choice;
          const recommended = offered.recommended === o.choice;
          const notCheaper = o.choice === "orchestra" && !offered.cheaper;
          return (
            <div
              key={o.choice}
              data-testid="orchestra-option"
              data-choice={o.choice}
              data-picked={picked || undefined}
              // A subgrid on wide columns: every card's title, price, note and button sit on the same lines (no unequal cards).
              className={cx("grid min-w-0 grid-cols-1 rounded-lg border p-2.5 transition-[opacity,border-color] duration-200 @lg:row-span-6 @lg:grid-rows-subgrid", picked ? "border-ring" : recommended && !chosen ? "border-ring/50" : "", chosen && !picked && "opacity-60")}
            >
              <div className="flex min-h-6 flex-wrap items-center gap-1.5 self-start">
                <p className="text-[12.5px] font-semibold">{CHOICE_TITLE[o.choice]}</p>
                {recommended && <Badge tone="info">Recommended</Badge>}
                {notCheaper && <Badge tone="warning">Not cheaper here</Badge>}
              </div>
              <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground" title={models[o.choice]}>
                {models[o.choice]}
              </p>
              <p className="mt-2 text-[18px] font-semibold tracking-[-0.02em] tabular-nums" data-testid="orchestra-cost">
                ≈ {money(o.cost)}
              </p>
              <p className="text-[11.5px] text-muted-foreground tabular-nums">
                about {o.calls} model calls · {tokens(o.tokensIn)} in · {tokens(o.tokensOut)} out
              </p>
              <p className="mt-2 text-[12px] leading-[1.45] text-foreground/85">{o.note}</p>
              <Button
                size="sm"
                variant={picked || (!chosen && recommended) ? "primary" : "secondary"}
                className="mt-2.5 h-full min-h-7 w-full py-1 leading-tight whitespace-normal!"
                disabled={!waiting}
                onClick={() => onAnswer(o.choice)}
                data-testid={`orchestra-choose-${o.choice}`}
              >
                {picked ? "Chosen" : o.choice === "orchestra" ? "Use the orchestra" : o.choice === "alone" ? "Use the strong model" : "Use the cheaper model"}
              </Button>
            </div>
          );
        })}
      </div>
      <footer className="border-t px-3.5 py-2 text-[12px] text-muted-foreground">
        {chosen ? (
          <span data-testid="orchestra-chosen">
            {chosen.by === "user" ? "You chose" : "Cairn chose"} {CHOICE_TITLE[chosen.choice].toLowerCase()}.{chosen.reason ? ` ${chosen.reason}` : ""}{" "}
          </span>
        ) : null}
        {offered.basis}
      </footer>
    </section>
  );
}

/** A worker in its leader's timeline: its part, its model, how it was started, and how its checks judged it. */
export function WorkerStep({ row, modelName, onOpenSession, folders }: { row: ToolRow; modelName: (id: string) => string; onOpenSession?: ((id: string) => void) | undefined; folders: readonly string[] }) {
  const w = row.worker!;
  const r = w.report;
  const state = !r ? (row.state === "failed" ? "failed" : "running") : r.verified ? "done" : "failed";
  const words = !r ? (row.state === "failed" ? "Stopped" : "Working") : r.verified ? "Checks passed" : r.stuck?.startsWith("The worker is waiting") ? "Waiting for you" : r.verdict === "not_verified" ? "Not verified" : "Checks failed";
  const cost = r?.byModel?.reduce((s, m) => s + m.cost, 0);
  const lied = r && r.claimed && !r.verified;
  return (
    <div className="my-1.5 ml-8 rounded-xl border bg-card px-3 py-2.5 shadow-xs" data-testid="worker-step" data-child={w.childSessionId} data-work-id={w.workId} data-work-step-id={w.workStepId} data-verified={r ? String(r.verified) : undefined}>
      <div className="flex min-w-0 items-center gap-2.5">
        <StateIcon state={state} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium" dir="auto">
            Worker · {w.title}
          </p>
          <p className="truncate text-[11.5px] text-muted-foreground">
            {w.modelId ? modelName(w.modelId) : "Worker model"} · {placeWords(w.folders, folders)} · {w.by === "standing" ? "started under the standing permission" : "started with your yes"}
          </p>
        </div>
        <Badge tone={state === "done" ? "success" : state === "failed" ? (words === "Waiting for you" ? "warning" : "danger") : "info"}>{words}</Badge>
        {onOpenSession && (
          <Button size="sm" variant="ghost" onClick={() => onOpenSession(w.childSessionId)} data-testid="worker-open" aria-label={`Open the worker session for ${w.title}`}>
            Open
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>
      {r && (
        <div className="mt-2 border-t pt-2 text-[12px]">
          <p className="break-words text-foreground/85" data-testid="worker-checks">
            {r.checks}
          </p>
          {lied && (
            <p className="mt-1 rounded-md border border-danger/25 bg-danger-soft px-2 py-1.5 text-danger" data-testid="worker-lied">
              Its own report said it succeeded. The checks say otherwise, and the checks decide.
            </p>
          )}
          {r.stuck && !r.verified && <p className="mt-1 break-words text-muted-foreground">{r.stuck}</p>}
          {cost !== undefined && (
            <p className="mt-1 text-[11.5px] text-muted-foreground tabular-nums">
              Cost {money(cost)}
              {r.byModel && r.byModel.length > 0 ? ` · ${r.byModel.map((m) => `${m.requests} request${m.requests === 1 ? "" : "s"} on ${modelName(m.modelId)}`).join(", ")}` : ""}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Where a worker works, in words: "in this project" for the leader's own folders, else the folder's last name. */
function placeWords(workerFolders: readonly string[], leaderFolders: readonly string[]): string {
  const f = workerFolders[0];
  if (!f || leaderFolders.some((l) => l.toLowerCase() === f.toLowerCase())) return "in this project";
  return `in ${shortPath(f, leaderFolders).split(/[\\/]/).filter(Boolean).at(-1) ?? f}`;
}

/** The forecast beside the real cost, with the real cost split by model (the leader's requests and every worker's). */
export function ResultCard({ row, modelName }: { row: ResultRow; modelName: (id: string) => string }) {
  const r = row.result;
  const diff = r.forecast !== null && r.forecast > 0 ? Math.round(((r.actual - r.forecast) / r.forecast) * 100) : undefined;
  return (
    <section aria-label="Forecast and real cost" data-testid="orchestra-result" className="my-2 rounded-xl border bg-card shadow-xs">
      <header className="flex items-start gap-2.5 px-3.5 pt-3 pb-2.5">
        <Users aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold tracking-[-0.01em]">Forecast and real cost</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            {CHOICE_TITLE[r.choice]}
            {r.workers > 0 ? ` · ${r.workers} worker${r.workers === 1 ? "" : "s"}` : ""}
            {r.failingWorkers > 0 ? ` · ${r.failingWorkers} still failing` : ""}
          </p>
        </div>
      </header>
      <div className="grid grid-cols-3 border-t">
        <Figure label="Forecast (estimate)" value={money(r.forecast)} testId="orchestra-forecast" />
        <Figure label="Real cost" value={money(r.actual)} testId="orchestra-actual" />
        <Figure label="Difference" value={diff === undefined ? "–" : `${diff > 0 ? "+" : ""}${diff}%`} testId="orchestra-diff" />
      </div>
      <div className="border-t px-3.5 py-2.5">
        <p className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground uppercase">Cost by model</p>
        <ul className="mt-1 flex flex-col" data-testid="cost-by-model">
          {r.byModel.map((m) => (
            <li key={m.modelId} className="flex min-h-7 min-w-0 items-center gap-2.5 text-[12.5px]" data-testid="cost-model">
              <span className="min-w-0 flex-1 truncate font-medium">{modelName(m.modelId)}</span>
              <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
                {m.requests} request{m.requests === 1 ? "" : "s"} · {tokens(m.tokensIn)} in · {tokens(m.tokensOut)} out
              </span>
              <span className="w-20 shrink-0 text-right font-mono text-[12px] tabular-nums">{m.priced ? money(m.cost) : "unpriced"}</span>
            </li>
          ))}
        </ul>
      </div>
      {r.pauses && <PausesLine pauses={r.pauses} />}
      <footer className="border-t px-3.5 py-2 text-[12px] text-muted-foreground">The forecast was an estimate made before the work; the real cost is the sum of every request the leader and its workers made, from the log.</footer>
    </section>
  );
}

function Figure({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="min-w-0 border-r px-3.5 py-2.5 last:border-r-0">
      <p className="truncate text-[11.5px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-[16px] font-semibold tracking-[-0.01em] tabular-nums" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

/** The standing permission while it is in force (D-P14-01): what it covers, and the way to take it back. */
export function StandingBanner({ permission, onRevoke, sessionId }: { permission: EventPayload<"orchestra.permission">; onRevoke: () => void; sessionId?: string }) {
  const [hidden, hide] = useDismissed(dismissKey("standing", `${sessionId ?? ""}:${permission.covers}`));
  if (hidden) return null;
  return (
    <div className="flex min-w-0 items-start gap-2.5 rounded-xl border border-info/25 bg-info-soft px-3 py-2.5" data-testid="standing-permission" role="status">
      <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-info" />
      <div className="min-w-0 flex-1 text-[12.5px]">
        <p className="font-medium text-foreground">Standing permission in force for this task</p>
        <p className="mt-0.5 break-words text-muted-foreground">{permission.covers}</p>
      </div>
      <Button size="sm" onClick={onRevoke} data-testid="standing-revoke">
        Take it back
      </Button>
      <IconButton label="Hide this notice" size="sm" data-testid="standing-hide" onClick={hide}>
        <X aria-hidden className="size-3.5" />
      </IconButton>
    </div>
  );
}

/** A worker session's line back to its leader. */
export function ParentLine({ title, onOpen }: { title: string | undefined; onOpen?: (() => void) | undefined }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xl border bg-card px-3 py-2 text-[12.5px] shadow-xs" data-testid="parent-line">
      <Users aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 truncate text-muted-foreground">
        A worker of <span className="text-foreground">{title ?? "its leader"}</span>. Its work is judged by its checks, not its words.
      </p>
      {onOpen && (
        <Button size="sm" variant="ghost" onClick={onOpen} data-testid="parent-open">
          Open the leader
          <ArrowUpRight aria-hidden className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

const SETTING_WORDS: Record<OrchestraSetting, { label: string; hint: string }> = {
  ask: { label: "Always ask", hint: "Show the three ways and their forecasts first" },
  auto: { label: "Automatic", hint: "The orchestra only when the forecast says cheaper" },
  never: { label: "Never", hint: "One model does the whole task" },
};

/** The setting of brief §10: always ask, automatic, never. A themed picker, never a native select. */
export function OrchestraMenu({ value, onChange }: { value: OrchestraSetting; onChange: (v: OrchestraSetting) => void }) {
  return (
    <Picker
      label="Orchestra"
      testId="orchestra-setting"
      value={value}
      onChange={(id) => onChange(id as OrchestraSetting)}
      searchPlaceholder="Search"
      width={340}
      align="end"
      options={(Object.keys(SETTING_WORDS) as OrchestraSetting[]).map((k) => ({ id: k, label: `Orchestra: ${SETTING_WORDS[k].label}`, hint: SETTING_WORDS[k].hint, testId: `orchestra-setting-${k}` }))}
      trigger={<Network aria-label={`Orchestra: ${SETTING_WORDS[value].label}`} className="size-3.5" />}
      triggerClassName={cx(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
        value === "never" ? "text-subtle-foreground" : "text-muted-foreground",
      )}
    />
  );
}
