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
import { WorkspaceHeader, WorkspaceMessage, WorkspacePage } from "../ui/workspace-page";
import { Button } from "../ui/controls";
import { cx } from "../ui/presence";
import { blockDirection, persianLetters } from "../lib/bidi";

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

export function useDecisions() {
  const store = useLive();
  const [list, setList] = useState<OpenDecision[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const key = store.sessions.map((s) => `${s.id}:${s.state}:${s.updatedAt}:${s.asking ?? 0}`).join("|");
  useEffect(() => {
    let live = true;
    void store.op({ op: "decisions" }).then(
      (r) => {
        if (!live) return;
        setList(r.decisions);
        setFailed(false);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [store, key, attempt]);
  return { list, failed, retry: () => { setFailed(false); setAttempt((value) => value + 1); } };
}

export function DecisionsPage({ onOpenSession, onOpenSettings }: { onOpenSession: (id: string) => void; onOpenSettings: () => void }) {
  const { list, failed, retry } = useDecisions();
  const stopped = list?.filter((d) => d.stopped) ?? [];
  const going = list?.filter((d) => !d.stopped) ?? [];
  return (
    <WorkspacePage testId="decisions-page">
      <WorkspaceHeader title="Waiting for you" icon={<CirclePause />}>
        Every session's open decisions, in one place. Open a row to answer it in its session.
      </WorkspaceHeader>
      <AskSettings onOpenSettings={onOpenSettings} />
      {failed && <WorkspaceMessage retry={retry}>Cairn couldn’t refresh the decisions for your sessions.</WorkspaceMessage>}
      {(!failed || list) && <>
        <Group title="The work stopped for these" icon={<CirclePause aria-hidden className="size-4 text-warning" />} rows={stopped} empty="Nothing has stopped for you." onOpen={onOpenSession} testId="decisions-stopped" loading={list === undefined} />
        <Group title="The work goes on meanwhile" icon={<MessageCircleQuestion aria-hidden className="size-4 text-info" />} rows={going} empty="No open question or assumption while work goes on." onOpen={onOpenSession} testId="decisions-going" loading={list === undefined} />
      </>}
    </WorkspacePage>
  );
}

/**
 * Q1 (items 32.5, 20): how Cairn asks. The minutes before a card that can be undone goes on with its recommended answer
 * (or never), and two stricter choices: never an assumption card, every question stops the work. Here, beside the
 * decisions they shape, until the settings page (item 30) gathers every setting.
 */
/**
 * Q1's "How Cairn asks" moved to Settings (ST1, item 30): the page keeps a line saying what it is and a link to it.
 */
function AskSettings({ onOpenSettings }: { onOpenSettings: () => void }) {
  const store = useLive();
  const minutes = store.askDefaultMinutes;
  return (
    <section aria-label="How Cairn asks" data-testid="ask-settings" className="workspace-panel flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="text-[13.5px] font-medium">How Cairn asks</h3>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground" data-testid="ask-settings-summary">
          {minutes === 0 ? "An unanswered question waits for you." : `An unanswered question that can be undone goes on with its recommended answer after ${minutes} minutes.`}
          {store.askNoAssumptions ? " Never an assumption." : ""}
          {store.askStopsWork ? " Every question stops the work." : ""} Deleting, publishing, paying and sending always wait for you.
        </p>
      </div>
      <Button size="sm" onClick={onOpenSettings} data-testid="ask-settings-open">
        Change in Settings
      </Button>
    </section>
  );
}

function Group({ title, icon, rows, empty, onOpen, testId, loading }: { title: string; icon: ReactNode; rows: OpenDecision[]; empty: string; onOpen: (id: string) => void; testId: string; loading: boolean }) {
  return (
    <section aria-label={title} data-testid={testId} className="workspace-panel">
      <header className="flex items-center gap-2 border-b px-3.5 py-2.5">
        {icon}
        <h3 className="min-w-0 flex-1 text-[13.5px] font-medium">{title}</h3>
        <span className="text-[12px] text-muted-foreground tabular-nums">{rows.length}</span>
      </header>
      {loading ? (
        <WorkspaceMessage loading>Reading every session…</WorkspaceMessage>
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
                  <span className="block truncate text-[13px]" dir={blockDirection(d.text)}>
                    {persianLetters(d.text)}
                  </span>
                  <span className="block truncate text-[11.5px] text-muted-foreground">
                    {KIND[d.kind].word} · <bdi dir={blockDirection(d.sessionTitle)}>{persianLetters(d.sessionTitle)}</bdi>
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
