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

/**
 * Q1 (items 32.8, 26.4): the work really stopped for the person (`work.waiting`): a question it cannot go on without,
 * a permission question, a held check. The notification carries the question's own words. A question open while the
 * work goes on writes no `work.waiting`, so it never comes here: the session gets a quiet badge in the sidebar instead.
 */
export function waitingWords(title: string, w: { kind: "question" | "permission" | "hold"; text: string }): { title: string; body: string } {
  const name = title.trim() === "" ? "A session" : title.length > 60 ? `${title.slice(0, 59)}…` : title;
  const text = w.text.length > 160 ? `${w.text.slice(0, 159)}…` : w.text;
  switch (w.kind) {
    case "question":
      return { title: "Cairn Code: a question for you", body: `${name}: ${text}` };
    case "permission":
      return { title: "Cairn Code: waiting for your permission", body: `${name}: ${text}` };
    case "hold":
      return { title: "Cairn Code: a check waits for you", body: `${name}: ${text}` };
  }
}

/** Called for every `work.waiting` event. The log records the kind, never the session's title or the question. */
export async function notifyWaiting(deps: NotifyDeps, sessionId: string, w: { kind: "question" | "permission" | "hold"; text: string }): Promise<void> {
  if (deps.anyWindowFocused()) {
    deps.log({ status: "waiting", kind: w.kind, notified: false, why: "window in front" });
    return;
  }
  let on = true;
  try {
    on = await deps.enabled();
  } catch {
    /* the core is busy or gone: the default (on) */
  }
  if (!on) {
    deps.log({ status: "waiting", kind: w.kind, notified: false, why: "turned off" });
    return;
  }
  let title = "";
  try {
    title = await deps.titleOf(sessionId);
  } catch {
    /* unnamed */
  }
  const shown = deps.show(waitingWords(title, w), () => deps.focus());
  deps.log({ status: "waiting", kind: w.kind, notified: shown, why: shown ? "shown" : "not supported" });
}
