/**
 * The "work ended" notification (brief §6.2 principle 6, P8): when a run ends while no Cairn window is in front, the
 * system shows one notification saying how it ended, in plain words; clicking it brings the window back. Off when the
 * person turned it off (the `notify` preference, on by default, D-P8-08). The log records that one was shown and
 * the outcome's status, never the session's title (it is the person's own text).
 */
import type { RunOutcome } from "@cairn/protocol";

/** What the notification says for an outcome (pure, so it is tested without Electron). */
export function workEndedWords(title: string, outcome: RunOutcome): { title: string; body: string } {
  const name = title.trim() === "" ? "A session" : title.length > 60 ? `${title.slice(0, 59)}…` : title;
  switch (outcome.status) {
    case "done":
      return { title: "Cairn Code: work finished", body: `${name}: done.` };
    case "failed":
      return { title: "Cairn Code: work ended, not done", body: outcome.reason === "checks_failed" ? `${name}: the checks still fail. The proof card shows what failed.` : `${name}: it stopped on an error.` };
    case "needs_user":
      return { title: "Cairn Code: waiting for you", body: `${name}: a question needs your answer.` };
    case "stopped":
      return { title: "Cairn Code: work stopped", body: `${name}: it stopped at a limit. You can continue it.` };
    case "cancelled":
      return { title: "Cairn Code: work stopped", body: `${name}: stopped.` };
  }
}

export interface NotifyDeps {
  anyWindowFocused(): boolean;
  enabled(): Promise<boolean>;
  titleOf(sessionId: string): Promise<string>;
  show(words: { title: string; body: string }, onClick: () => void): boolean;
  focus(): void;
  log(fields: Record<string, unknown>): void;
}

/** Called for every run outcome. Cancelled runs were stopped by the person in the window, so they are not announced. */
export async function notifyWorkEnded(deps: NotifyDeps, sessionId: string, outcome: RunOutcome): Promise<void> {
  if (outcome.status === "cancelled") return;
  if (deps.anyWindowFocused()) {
    deps.log({ status: outcome.status, notified: false, why: "window in front" });
    return;
  }
  let on = true;
  try {
    on = await deps.enabled();
  } catch {
    /* the core is busy or gone: the default (on) */
  }
  if (!on) {
    deps.log({ status: outcome.status, notified: false, why: "turned off" });
    return;
  }
  let title = "";
  try {
    title = await deps.titleOf(sessionId);
  } catch {
    /* unnamed */
  }
  const shown = deps.show(workEndedWords(title, outcome), () => deps.focus());
  deps.log({ status: outcome.status, notified: shown, why: shown ? "shown" : "not supported" });
}
