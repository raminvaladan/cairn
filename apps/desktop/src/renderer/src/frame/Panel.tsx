import { ArrowLeft, ArrowRight, BadgeCheck, FileDiff, Globe, Layers, ListChecks, RotateCw, SquareTerminal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { CONTEXT_ITEMS, OUTPUT_LINES, SAMPLE_DIFF, SAMPLE_DIFF_2, TASKS } from "../mock/data";
import { ContextChip, ContextMeter, IconButton, StateIcon, Tabs } from "../ui/controls";
import { DiffBlock } from "../ui/diff-block";

export const PANEL_TABS = [
  { id: "changes", label: "Changes", icon: <FileDiff aria-hidden className="size-3.5" /> },
  { id: "browser", label: "Browser", icon: <Globe aria-hidden className="size-3.5" /> },
  { id: "context", label: "Context", icon: <Layers aria-hidden className="size-3.5" /> },
  { id: "tasks", label: "Tasks", icon: <ListChecks aria-hidden className="size-3.5" /> },
  { id: "output", label: "Output", icon: <SquareTerminal aria-hidden className="size-3.5" /> },
  { id: "proof", label: "Proof", icon: <BadgeCheck aria-hidden className="size-3.5" /> },
];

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

function Changes() {
  return (
    <div className="flex flex-col gap-3 p-3">
      <p className="px-1 text-[12px] text-muted-foreground">2 files changed in this session</p>
      <DiffBlock path="src/editor/sync.ts" diff={SAMPLE_DIFF} />
      <DiffBlock path="src/editor/store.ts" diff={SAMPLE_DIFF_2} />
    </div>
  );
}

function Browser() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <IconButton size="sm" label="Back" disabled>
          <ArrowLeft aria-hidden className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label="Forward" disabled>
          <ArrowRight aria-hidden className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label="Reload" disabled>
          <RotateCw aria-hidden className="size-3.5" />
        </IconButton>
        <div className="ml-1 flex h-7 min-w-0 flex-1 items-center rounded-lg bg-muted px-2.5 text-[12px] text-subtle-foreground">localhost:3000</div>
      </div>
      <Empty icon={<Globe aria-hidden className="size-4" />} title="No page open">
        Pages the agent opens to check its work appear here.
      </Empty>
    </div>
  );
}

function Context() {
  const [items, setItems] = useState(CONTEXT_ITEMS);
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between px-1">
        <p className="text-[12px] text-muted-foreground">{items.length} items in context</p>
        <ContextMeter used={58_400} total={200_000} />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <ContextChip
            key={item.id}
            kind={item.kind}
            label={item.label}
            share={item.share}
            pinned={item.pinned}
            onPin={() => setItems((all) => all.map((i) => (i.id === item.id ? { ...i, pinned: !i.pinned } : i)))}
            onDrop={() => setItems((all) => all.filter((i) => i.id !== item.id))}
          />
        ))}
      </div>
    </div>
  );
}

function Tasks() {
  return (
    <ol className="flex flex-col p-2">
      {TASKS.map((t) => (
        <li key={t.title} className="flex h-9 items-center gap-2.5 rounded-lg px-2 text-[13px]">
          <StateIcon state={t.state} />
          <span className="min-w-0 flex-1 truncate">{t.title}</span>
          {t.elapsed && <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">{t.elapsed}</span>}
        </li>
      ))}
    </ol>
  );
}

function Output() {
  return (
    <pre dir="ltr" data-selectable className="h-full overflow-auto p-3 font-mono text-[11.5px] leading-[1.65] text-muted-foreground">
      {OUTPUT_LINES.join("\n")}
    </pre>
  );
}

/** The right panel (brief §6.1): Changes, Browser, Context, Tasks, Output, Proof. Mock content in P2. */
export function Panel({ tab, onTab }: { tab: string; onTab: (id: string) => void }) {
  return (
    <Tabs
      label="Session panel"
      tabs={PANEL_TABS.map(({ id, label }) => ({ id, label }))}
      value={tab}
      onChange={onTab}
      className="h-full"
      listClassName="h-10 shrink-0 border-b px-2 fade-x-end"
    >
      <div className="h-full overflow-y-auto">
        {tab === "changes" && <Changes />}
        {tab === "browser" && <Browser />}
        {tab === "context" && <Context />}
        {tab === "tasks" && <Tasks />}
        {tab === "output" && <Output />}
        {tab === "proof" && (
          <Empty icon={<BadgeCheck aria-hidden className="size-4" />} title="No proof yet">
            A finished task ends here with its proof: the checks that ran, their results and what changed.
          </Empty>
        )}
      </div>
    </Tabs>
  );
}
