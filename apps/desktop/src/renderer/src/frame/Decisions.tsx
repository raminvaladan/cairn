/**
 * Q1 (Ramin's policy item 26.7): one page with the open decisions of every session: question cards (whether the work
 * stopped for them or goes on meanwhile), permission questions, held checks, and the assumptions the model made that
 * can still be changed. Each row opens its session, where the card is answered. Read from the core (`decisions`)
 * whenever a session changes. Shaped so other things waiting for the person (item 33's drafts) can sit here later.
 */
import { CirclePause, Lightbulb, MessageCircleQuestion, ShieldQuestion, Timer } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { OpenDecision } from "@cairn/protocol";
import { useLive } from "../live/store";
import { Segmented } from "../ui/controls";
import { Switch } from "./Skills";
import { useToast } from "../ui/dialog";
import { cx } from "../ui/presence";

const KIND: Record<OpenDecision["kind"], { word: string; icon: ReactNode }> = {
  question: { word: "Question", icon: <MessageCircleQuestion aria-hidden className="size-4 text-info" /> },
  permission: { word: "Permission", icon: <ShieldQuestion aria-hidden className="size-4 text-warning" /> },
  hold: { word: "Held check", icon: <Timer aria-hidden className="size-4 text-warning" /> },
  assumption: { word: "Assumption", icon: <Lightbulb aria-hidden className="size-4 text-muted-foreground" /> },
};

/** How many decisions wait for the person (the sidebar's count): everything but assumptions, which never stop the work. */
export function waitingCount(list: readonly OpenDecision[]): number {
  return list.filter((d) => d.kind !== "assumption").length;
}

export function useDecisions(): OpenDecision[] | undefined {
  const store = useLive();
  const [list, setList] = useState<OpenDecision[] | undefined>(undefined);
  const key = store.sessions.map((s) => `${s.id}:${s.state}:${s.updatedAt}:${s.asking ?? 0}`).join("|");
  useEffect(() => {
    let live = true;
    store.op({ op: "decisions" }).then(
      (r) => {
        if (live) setList(r.decisions);
      },
      () => {
        if (live) setList([]);
      },
    );
    return () => {
      live = false;
    };
  }, [store, key]);
  return list;
}

export function DecisionsPage({ onOpenSession }: { onOpenSession: (id: string) => void }) {
  const list = useDecisions();
  const stopped = list?.filter((d) => d.stopped) ?? [];
  const going = list?.filter((d) => !d.stopped) ?? [];
  return (
    <div className="h-full overflow-y-auto" data-testid="decisions-page">
      <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-6 py-6">
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Waiting for you</h2>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            Every session's open decisions, in one place. Open a row to answer it in its session.
          </p>
        </div>
        <AskSettings />
        <Group title="The work stopped for these" icon={<CirclePause aria-hidden className="size-4 text-warning" />} rows={stopped} empty="Nothing has stopped for you." onOpen={onOpenSession} testId="decisions-stopped" loading={list === undefined} />
        <Group title="The work goes on meanwhile" icon={<MessageCircleQuestion aria-hidden className="size-4 text-info" />} rows={going} empty="No open question or assumption while work goes on." onOpen={onOpenSession} testId="decisions-going" loading={list === undefined} />
      </div>
    </div>
  );
}

/**
 * Q1 (items 32.5, 20): how Cairn asks. The minutes before a card that can be undone goes on with its recommended answer
 * (or never), and two stricter choices: never an assumption card, every question stops the work. Here, beside the
 * decisions they shape, until the settings page (item 30) gathers every setting.
 */
function AskSettings() {
  const store = useLive();
  const toast = useToast();
  const set = (patch: Parameters<typeof store.setPrefs>[0]) => void store.setPrefs(patch).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }));
  const minutes = String(store.askDefaultMinutes) as "0" | "5" | "15" | "30" | "60";
  return (
    <section aria-label="How Cairn asks" data-testid="ask-settings" className="rounded-xl border bg-card px-3.5 py-3 shadow-xs">
      <h3 className="text-[13.5px] font-medium">How Cairn asks</h3>
      <p className="mt-0.5 text-[12.5px] text-muted-foreground">A question whose answer can be undone goes on with the recommended answer when nobody answers in time; deleting, publishing, paying and sending always wait for you.</p>
      <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12.5px]">
        <span className="shrink-0 text-muted-foreground">Go on with the recommended answer after</span>
        <Segmented<"0" | "5" | "15" | "30" | "60">
          label="Minutes before an unanswered question goes on with its recommended answer"
          testId="ask-default-minutes"
          value={minutes}
          onChange={(v) => set({ askDefaultMinutes: Number(v) })}
          options={[
            { value: "5", label: "5 min" },
            { value: "15", label: "15 min" },
            { value: "30", label: "30 min" },
            { value: "60", label: "1 h" },
            { value: "0", label: "Never" },
          ]}
        />
      </div>
      <div className="mt-2 flex flex-col gap-1.5">
        {(
          [
            ["Never assume: ask me every question", "ask-no-assume", store.askNoAssumptions, (on: boolean) => set({ askNoAssumptions: on })],
            ["Every question stops the work", "ask-stops", store.askStopsWork, (on: boolean) => set({ askStopsWork: on })],
          ] as const
        ).map(([label, id, on, change]) => (
          <div key={id} className="flex min-h-8 items-center gap-2.5 text-[12.5px]">
            <Switch on={on} label={label} onChange={change} testId={id} />
            <span aria-hidden>{label}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Group({ title, icon, rows, empty, onOpen, testId, loading }: { title: string; icon: ReactNode; rows: OpenDecision[]; empty: string; onOpen: (id: string) => void; testId: string; loading: boolean }) {
  return (
    <section aria-label={title} data-testid={testId} className="rounded-xl border bg-card shadow-xs">
      <header className="flex items-center gap-2 border-b px-3.5 py-2.5">
        {icon}
        <h3 className="min-w-0 flex-1 text-[13.5px] font-medium">{title}</h3>
        <span className="text-[12px] text-muted-foreground tabular-nums">{rows.length}</span>
      </header>
      {loading ? (
        <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">Reading every session…</p>
      ) : rows.length === 0 ? (
        <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col py-1">
          {rows.map((d) => (
            <li key={`${d.sessionId}:${d.kind}:${d.id}`}>
              <button
                type="button"
                onClick={() => onOpen(d.sessionId)}
                data-testid="decision-row"
                data-kind={d.kind}
                className={cx("flex min-h-11 w-full min-w-0 items-start gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-accent")}
              >
                <span className="mt-0.5 shrink-0">{KIND[d.kind].icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]" dir="auto">
                    {d.text}
                  </span>
                  <span className="block truncate text-[11.5px] text-muted-foreground" dir="auto">
                    {KIND[d.kind].word} · {d.sessionTitle}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
