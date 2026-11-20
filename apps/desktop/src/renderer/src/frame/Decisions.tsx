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
        <Group title="The work stopped for these" icon={<CirclePause aria-hidden className="size-4 text-warning" />} rows={stopped} empty="Nothing has stopped for you." onOpen={onOpenSession} testId="decisions-stopped" loading={list === undefined} />
        <Group title="The work goes on meanwhile" icon={<MessageCircleQuestion aria-hidden className="size-4 text-info" />} rows={going} empty="No open question or assumption while work goes on." onOpen={onOpenSession} testId="decisions-going" loading={list === undefined} />
      </div>
    </div>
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
