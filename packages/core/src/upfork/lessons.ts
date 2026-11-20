/**
 * Cairn's side of UpFork's lesson intake (P9b; UpFork U1c, `irinlayer/docs/cairn-api.md` §2–§3, read 2026-11-14 at
 * `0cb0a9e`): sending a lesson the person read and chose to send, the sent-lessons list with its drop and take-off, and
 * the sharing deal.
 *
 * The one rule this file exists to keep: **a lesson leaves this computer only from `send`, and `send` is called only by
 * the `lesson.draft.send` op, which only the draft dialog's two buttons send.** `publish` is that click: "Send and
 * publish" (true) or "Draft only" (false). No setting, mode, model tool or standing permission reaches this code.
 *
 * Idempotent on a key: one UUID per drafted lesson, kept in the settings table with the draft until UpFork answers 2xx,
 * and sent again unchanged on every retry (a dropped link, P14b's network change, an app restart in between), so UpFork
 * makes one lesson however many times the request goes out.
 */
import { randomUUID } from "node:crypto";
import { SentLesson, type LessonDraftFields } from "@cairn/protocol";
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import type { Logger } from "@cairn/logging";
import type { UpForkAuth } from "./auth.js";
import { upforkCause, type UpForkHttp, type UpForkResponse } from "./http.js";

const KEYS = "upfork.lesson.keys";

export type SendRefusal = "signed_out" | "scope" | "conflict" | "daily_cap" | "check" | "unreachable" | "other";

export type SendAnswer =
  | { ok: true; words: string; id: string; state: string; number?: string; notPublished?: string; replayed: boolean }
  | { ok: false; words: string; reason: SendRefusal };

export interface LessonIntakeOptions {
  opened: OpenedDatabase;
  http: UpForkHttp;
  auth: UpForkAuth;
  baseUrl: string;
  log: Logger;
  appVersion: string;
  /** Pauses between tries when the path is closed (the same key each time). Tests shorten them. */
  retryDelaysMs?: readonly number[];
  /** Every request this class sends (tests read it as the request log). */
  onRequest?: (method: string, path: string, body?: unknown) => void;
}

const API = "/api/cairn/v1";

export class LessonIntake {
  readonly #o: LessonIntakeOptions;

  constructor(o: LessonIntakeOptions) {
    this.#o = o;
  }

  #settings(): SettingsService {
    return new SettingsService(this.#o.opened.db);
  }

  #keys(): Record<string, { key: string; at: string }> {
    return (this.#settings().get(KEYS) as Record<string, { key: string; at: string }> | undefined) ?? {};
  }

  /** The draft's key: made on its first send and kept until UpFork answers 2xx (or the person asks for a new one). */
  keyFor(draftId: string, fresh = false): string {
    const keys = this.#keys();
    const known = keys[draftId];
    if (known && !fresh) return known.key;
    const key = randomUUID();
    this.#settings().set(KEYS, { ...keys, [draftId]: { key, at: new Date().toISOString() } });
    return key;
  }

  #forget(draftId: string): void {
    const keys = { ...this.#keys() };
    delete keys[draftId];
    this.#settings().set(KEYS, keys);
  }

  /** One request to Cairn's API with the member's token; one refresh and one repeat after a 401 (U1's rule). */
  async #api(method: "GET" | "PUT" | "POST" | "DELETE", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<UpForkResponse | undefined> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = attempt === 0 ? await this.#o.auth.accessToken() : await this.#o.auth.afterUnauthorized();
      if (!token) return undefined;
      this.#o.onRequest?.(method, path, body);
      const res = await this.#o.http.request(`${this.#o.baseUrl}${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (res.status !== 401) return res;
      await res.text();
    }
    return undefined;
  }

  /**
   * Sends one lesson the person read, may have edited, and chose to send with one of the dialog's two buttons. Retries
   * a closed path with the same key; every refusal comes back in the warning rule's four parts.
   */
  async send(input: { draftId: string; fields: LessonDraftFields; publish: boolean; model: string; freshKey?: boolean }): Promise<SendAnswer> {
    if (!this.#o.auth.signedIn) return { ok: false, reason: "signed_out", words: "Not signed in to UpFork, so the lesson was not sent. Cairn keeps it here. Sign in under Settings → MCP servers, then send it." };
    const key = this.keyFor(input.draftId, input.freshKey === true);
    const f = input.fields;
    const body = {
      key,
      source: "cairn",
      appVersion: this.#o.appVersion,
      model: input.model.slice(0, 60),
      publish: input.publish,
      title: f.title,
      kind: f.kind,
      learnedBy: "ai",
      topic: f.topic,
      ...(f.packages ? { packages: f.packages } : {}),
      rule: f.rule,
      snippet: f.snippet,
      check: f.check,
      appliesTo: f.applies_to,
      assumed: f.assumed,
      happened: f.happened,
      ...(f.why ? { why: f.why } : {}),
      fix: f.fix,
      evidence: f.evidence,
    };
    const delays = this.#o.retryDelaysMs ?? [1_000, 3_000, 8_000, 20_000];
    let lastCause = "UpFork could not be reached";
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, delays[attempt - 1]));
      let res: UpForkResponse | undefined;
      try {
        res = await this.#api("POST", "/lessons", body, { "idempotency-key": key });
      } catch (error) {
        const cause = upforkCause(error);
        lastCause = (cause?.message ?? (error instanceof Error ? error.message : String(error))).replace(/\.$/, "");
        if (cause && !cause.closedPath) break;
        this.#o.log.info("lesson send: path closed, trying again with the same key", { attempt });
        continue;
      }
      if (!res) return { ok: false, reason: "signed_out", words: "UpFork ended this sign-in, so the lesson was not sent. Cairn keeps it here with its key. Sign in again under Settings → MCP servers, then send it: UpFork will not make it twice." };
      const json = ((await res.json()) ?? {}) as Record<string, unknown>;
      const desc = typeof json["error_description"] === "string" ? json["error_description"].slice(0, 400) : "";
      if (res.status >= 500) {
        lastCause = `UpFork answered ${res.status}`;
        continue;
      }
      if (res.status === 200 || res.status === 201) {
        this.#forget(input.draftId);
        const state = String(json["state"] ?? "waiting").slice(0, 40);
        const number = typeof json["number"] === "string" ? json["number"].slice(0, 16) : undefined;
        const notPublished = typeof json["notPublished"] === "string" && json["notPublished"] ? json["notPublished"].slice(0, 800) : undefined;
        const replayed = json["replayed"] === true;
        const again = replayed ? " UpFork already had it from an earlier try, so it was not made twice." : "";
        const words =
          state === "published"
            ? `Published on UpFork as ${number ?? "a lesson"}, in your name, labelled “unverified” until others confirm it.${again} You can take it off the site from Sent lessons.`
            : notPublished
              ? `Saved on UpFork as a draft, not published: ${notPublished}${again}`
              : input.publish
                ? `Saved on UpFork as a draft, not published: an earlier try of this lesson had reached UpFork as a draft.${again} Publish it at upfork.dev (Account → Lessons), or drop it from Sent lessons.`
                : `Saved on UpFork as a draft on your account. It stays yours alone until you publish it at upfork.dev (Account → Lessons); you can drop it from Sent lessons.${again}`;
        return { ok: true, words: words.slice(0, 800), id: String(json["id"] ?? "").slice(0, 64), state, ...(number ? { number } : {}), ...(notPublished ? { notPublished } : {}), replayed };
      }
      if (res.status === 409) {
        return { ok: false, reason: "conflict", words: "UpFork already holds a different lesson under this lesson's key: an earlier try reached it before the text was changed. Cairn did not send it again, so nothing was made twice. Look in Sent lessons and drop the earlier one if you like, then choose “Send as a new lesson”." };
      }
      if (res.status === 429) {
        return { ok: false, reason: "daily_cap", words: `UpFork took no lesson: ${desc || "the day's number of lessons is reached"} Cairn keeps this one here with its key. Send it again tomorrow; nothing is lost.` };
      }
      if (res.status === 403) {
        this.#o.auth.markScopeRefused();
        return { ok: false, reason: "scope", words: "UpFork did not take the lesson: this sign-in was not given the permission to record lessons. Cairn keeps the lesson here. Sign in again and allow “Record lessons in your name”, then send it; you stay signed in meanwhile." };
      }
      if (res.status === 400) {
        return { ok: false, reason: "check", words: `UpFork's checks did not take the lesson: ${desc || "a field is not right"} Cairn keeps it here: change what it names and send it again.` };
      }
      return { ok: false, reason: "other", words: `UpFork answered ${res.status}${desc ? `: ${desc}` : ""}. Nothing was published. Cairn keeps the lesson here; try again later.` };
    }
    return {
      ok: false,
      reason: "unreachable",
      words: `${lastCause}. Cairn tried ${delays.length + 1} times with the same key, so UpFork cannot make the lesson twice, and keeps it here. Press the button again when the connection is back.`.slice(0, 800),
    };
  }

  /** The lessons Cairn sent from this account (`GET /lessons`), newest first. */
  async list(): Promise<{ lessons: SentLesson[]; words: string }> {
    if (!this.#o.auth.signedIn) return { lessons: [], words: "Sign in to UpFork to see the lessons you sent." };
    try {
      const res = await this.#api("GET", "/lessons");
      if (!res) return { lessons: [], words: "UpFork ended this sign-in. Sign in again to see the lessons you sent." };
      const json = (await res.json()) as { lessons?: unknown[] } | null;
      if (res.status !== 200) return { lessons: [], words: `UpFork answered ${res.status} for the list. Try again in a moment.` };
      const lessons: SentLesson[] = [];
      for (const raw of (json?.lessons ?? []).slice(0, 200)) {
        const r = raw as Record<string, unknown>;
        const s = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
        const parsed = SentLesson.safeParse({
          id: s(r["id"], 64),
          state: s(r["state"], 40),
          number: typeof r["number"] === "string" ? r["number"].slice(0, 16) : null,
          title: s(r["title"], 300),
          topic: s(r["topic"], 60),
          appVersion: s(r["appVersion"], 40),
          model: s(r["model"], 80),
          createdAt: s(r["createdAt"], 40),
          decidedAt: typeof r["decidedAt"] === "string" ? r["decidedAt"].slice(0, 40) : null,
          takenOffAt: typeof r["takenOffAt"] === "string" ? r["takenOffAt"].slice(0, 40) : null,
        });
        if (parsed.success) lessons.push(parsed.data);
      }
      return { lessons, words: lessons.length === 0 ? "No lesson sent from Cairn yet." : `${lessons.length} lesson${lessons.length === 1 ? "" : "s"} sent from Cairn.` };
    } catch (error) {
      return { lessons: [], words: `${(upforkCause(error)?.message ?? "UpFork could not be reached").replace(/\.$/, "")}. The list could not be read; nothing changed. Try again when the connection is back.` };
    }
  }

  /** Drops a waiting lesson, or takes a published one off the site (`DELETE /lessons/{id}`): the person confirmed it. */
  async remove(id: string): Promise<{ lessons: SentLesson[]; words: string }> {
    const before = (await this.list()).lessons.find((l) => l.id === id);
    let words: string;
    try {
      const res = await this.#api("DELETE", `/lessons/${encodeURIComponent(id)}`);
      if (!res) words = "UpFork ended this sign-in, so nothing changed. Sign in again, then try.";
      else if (res.status === 204) words = before?.state === "published" ? `Taken off the site: ${before.number ?? "the lesson"}'s page now answers “not found” and searches drop it. Its number stays yours.` : "Dropped: the draft is gone from your UpFork account.";
      else {
        const json = ((await res.json()) ?? {}) as Record<string, unknown>;
        words = `UpFork did not change it (${res.status}${typeof json["error_description"] === "string" ? `: ${json["error_description"].slice(0, 300)}` : ""}). Nothing changed.`;
      }
    } catch (error) {
      words = `${(upforkCause(error)?.message ?? "UpFork could not be reached").replace(/\.$/, "")}. Nothing changed; try again when the connection is back.`;
    }
    const after = await this.list();
    return { lessons: after.lessons, words };
  }

  /**
   * ST1 (the Cairn side of U1d): the author's own "Publish" of a lesson Cairn sent from their account that still waits
   * as a draft (`POST /lessons/{id}/publish`, UpFork's docs/cairn-api.md §1, read 2026-11-21 at 89a492e). Only on the
   * person's click; idempotent on UpFork's side (`replayed: true` is the same success). A refusal is said in UpFork's
   * own sentence; `409 publishing_off` keeps the row waiting; a 404 reads the list again.
   */
  async publish(id: string): Promise<{ lessons: SentLesson[]; words: string; refused?: string }> {
    let words: string;
    let refused: string | undefined;
    try {
      const res = await this.#api("POST", `/lessons/${encodeURIComponent(id)}/publish`, { appVersion: this.#o.appVersion });
      if (!res) {
        words = "UpFork ended this sign-in, so nothing was published. Sign in again, then try.";
        refused = "signed_out";
      } else {
        const json = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
        const said = typeof json["error_description"] === "string" ? json["error_description"].slice(0, 600) : undefined;
        if (res.status === 200) {
          const number = typeof json["number"] === "string" ? json["number"].slice(0, 16) : undefined;
          words = json["replayed"] === true ? `Already published${number ? ` as ${number}` : ""}.` : `Published${number ? ` as ${number}` : ""}.`;
        } else {
          refused = typeof json["error"] === "string" ? json["error"].slice(0, 40) : String(res.status);
          words =
            refused === "publishing_off"
              ? (said ?? "UpFork isn't publishing lessons from Cairn right now. It keeps waiting on your account.")
              : res.status === 403
                ? "This sign-in cannot publish lessons. Sign in to UpFork again, then try."
                : res.status === 404
                  ? "That lesson isn't one Cairn sent from this account any more. The list was read again."
                  : (said ?? `UpFork did not publish it (${res.status}). Nothing changed.`);
        }
      }
    } catch (error) {
      words = `${(upforkCause(error)?.message ?? "UpFork could not be reached").replace(/\.$/, "")}. Nothing was published; try again when the connection is back.`;
      refused = "unreachable";
    }
    const after = await this.list();
    return { lessons: after.lessons, words, ...(refused ? { refused } : {}) };
  }

  /** The sharing deal: the person's choice (`PUT /sharing`), read back from UpFork's answer. */
  async setSharing(enabled: boolean): Promise<{ ok: boolean; sharing?: { enabled: boolean; unlimited: boolean; ruleOn: boolean; changedAt: string | null }; words: string }> {
    if (!this.#o.auth.signedIn) return { ok: false, words: "Sign in to UpFork first: the choice is kept on your UpFork account." };
    try {
      const res = await this.#api("PUT", "/sharing", { enabled, appVersion: this.#o.appVersion });
      if (!res) return { ok: false, words: "UpFork ended this sign-in, so the choice was not saved. Sign in again, then choose." };
      const json = ((await res.json()) ?? {}) as Record<string, unknown>;
      if (res.status !== 200) return { ok: false, words: `UpFork did not save the choice (${res.status}). Nothing changed; try again.` };
      const sharing = readSharing(json);
      const words = enabled
        ? sharing.unlimited
          ? "Sharing on: UpFork's knowledge has no quota while you share. Nothing is sent by itself: each lesson still goes only when you press a button in its dialog."
          : "Sharing on. UpFork has the no-quota deal off for everyone right now, so your plan's quota applies. Nothing is sent by itself."
        : "Sharing off: your plan's quota applies. You can still send a lesson when you choose to.";
      return { ok: true, sharing, words };
    } catch (error) {
      return { ok: false, words: `${(upforkCause(error)?.message ?? "UpFork could not be reached").replace(/\.$/, "")}. The choice was not saved; nothing changed. Try again when the connection is back.` };
    }
  }
}

export function readSharing(json: Record<string, unknown>): { enabled: boolean; unlimited: boolean; ruleOn: boolean; changedAt: string | null } {
  return {
    enabled: json["enabled"] === true,
    unlimited: json["unlimited"] === true,
    ruleOn: json["ruleOn"] !== false,
    changedAt: typeof json["changedAt"] === "string" ? json["changedAt"].slice(0, 40) : null,
  };
}
