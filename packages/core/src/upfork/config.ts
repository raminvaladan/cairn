/**
 * UpFork's remote configuration (brief §9.1, §7 item 1; U1's `GET /api/cairn/v1/config`, shape read from
 * `irinlayer/docs/cairn-api.md` on 2026-11-14). Cairn **never waits on it**: it starts from the last copy it kept, or
 * from the copy bundled below, and reads the server's in the background (with `If-None-Match`, every `refreshSeconds`).
 *
 * What it changes in the app, and only ever towards caution (no setting may loosen a decision already made):
 *  - `features.knowledge` / `features.install_before_writing`: off for everyone turns the engine (or the offer) off;
 *  - `knowledgeTools`: which UpFork tools count against the quota (shown on the MCP page);
 *  - `commands.destructive`: added to Guard 3's list (`setServerDestructiveRules`), never removing a bundled entry;
 *    `commands.safe` is **not** applied: a server rule must not let Auto mode run a command without asking;
 *  - `app.minVersion`: an older app says so and does not sign in;
 *  - the locks on UpFork's tools in Cairn (`settings["cairn.mcp_locks"]`, served since U1c): they can only add to the
 *    bundled locks below (`remoteLocks`).
 */
import { z } from "zod";
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import type { Logger } from "@cairn/logging";
import { setServerDestructiveRules } from "@cairn/tools";
import type { UpForkHttp } from "./http.js";

const Rule = z.object({ id: z.string().max(80), category: z.string().max(20).nullable(), program: z.string().max(80), argsPattern: z.string().max(500).nullable(), reason: z.string().max(500), consequence: z.string().max(2000) });

/** The locks on UpFork's tools, as data. Each list can only grow from the remote copy. */
export const Locks = z.object({
  /** App-driven tools: no per-tool switch (the master switch turns them off with everything else). */
  fixed: z.array(z.string().max(128)).max(200),
  /** Tools that are never "always allow" (they send something to UpFork): needs approval or blocked. */
  askAtMost: z.array(z.string().max(128)).max(200),
  /** Every tool that is not read-only is treated as sending something (the rule the bundled copy states). */
  writeAskAtMost: z.boolean(),
  /** Tools never shown in Cairn (UpFork's guest sign-in tool: Cairn signs in itself). */
  hidden: z.array(z.string().max(128)).max(200),
});
export type Locks = z.infer<typeof Locks>;

export const RemoteConfigBody = z.object({
  version: z.string().max(64),
  refreshSeconds: z.number().int().min(60).max(86_400),
  app: z.object({ minVersion: z.string().max(40), latestVersion: z.string().max(40).nullable(), downloadUrl: z.string().max(2000).nullable() }),
  features: z.record(z.string().max(64), z.boolean()),
  commands: z.object({ safe: z.array(Rule).max(500), destructive: z.array(Rule).max(500) }),
  knowledgeTools: z.array(z.string().max(128)).max(100),
  settings: z.record(z.string().max(128), z.unknown()),
});
export type RemoteConfigBody = z.infer<typeof RemoteConfigBody>;

/** The bundled copy (taken from the U1 API on 2026-11-14), and the bundled locks of Ramin's decision of 2026-11-14. */
export const BUNDLED_CONFIG: RemoteConfigBody = {
  version: "bundled-2026-11-14",
  refreshSeconds: 3600,
  app: { minVersion: "0.0.0", latestVersion: null, downloadUrl: null },
  features: { donated_keys: false, free_pool: false, install_before_writing: true, knowledge: true, upfork_models: false },
  commands: { safe: [], destructive: [] },
  knowledgeTools: ["preflight", "search_lessons", "get_lesson"],
  settings: {},
};

export const BUNDLED_LOCKS: Locks = {
  fixed: ["preflight", "search_lessons"],
  askAtMost: ["draft_lesson", "confirm_lesson", "dispute_lesson", "draft_team_lesson", "install_product"],
  writeAskAtMost: true,
  // P9b: a lesson leaves Cairn only from the draft dialog's two buttons (Ramin's decision of 2026-11-14), so UpFork's
  // lesson-writing tools are never shown to a model; a call to one is refused as an unknown tool.
  hidden: ["sign_in", "draft_lesson", "draft_team_lesson"],
};

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * UpFork's `cairn.mcp_locks` (U1c §5: `{ fixed?, askAtMost?, writeAskAtMost?, hidden? }`, each a list of tool names),
 * read so that it can only tighten. Each key is read on its own (one wrong key never drops the others) and each name
 * is checked (a wrong one is skipped):
 *  - `askAtMost` and `writeAskAtMost` (a list, as UpFork serves it): those tools are at most "needs approval";
 *  - `fixed`: a tool UpFork fixes that Cairn does not itself drive gets no "always allow" either (Cairn's own fixed
 *    tools run without a switch, which for any other tool would loosen it), so it joins `askAtMost`;
 *  - `hidden`: never shown to the model or on the page;
 *  - `writeAskAtMost: true` (the older boolean form) keeps the rule on; `false` cannot turn it off.
 */
export function remoteLocks(value: unknown): { askAtMost: string[]; hidden: string[]; writeAskAtMost: boolean } {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const names = (x: unknown): string[] => (Array.isArray(x) ? x.filter((n): n is string => typeof n === "string" && TOOL_NAME.test(n)).slice(0, 100) : []);
  const fixed = names(v["fixed"]).filter((n) => !BUNDLED_LOCKS.fixed.includes(n));
  return {
    askAtMost: [...new Set([...names(v["askAtMost"]), ...names(v["writeAskAtMost"]), ...fixed])],
    hidden: names(v["hidden"]),
    writeAskAtMost: v["writeAskAtMost"] === true,
  };
}

const CACHE_KEY = "upfork.config.cache";

export interface ConfigState {
  body: RemoteConfigBody;
  source: "bundled" | "remote" | "cached";
  fetchedAt: string | null;
  locks: Locks;
}

export class RemoteConfig {
  #state: ConfigState;
  #timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly o: { opened: OpenedDatabase; http: UpForkHttp; baseUrl: string; log: Logger; appVersion: string },
  ) {
    const cached = RemoteConfigBody.safeParse((new SettingsService(o.opened.db).get(CACHE_KEY) as { body?: unknown } | undefined)?.body);
    const fetchedAt = (new SettingsService(o.opened.db).get(CACHE_KEY) as { fetchedAt?: string } | undefined)?.fetchedAt ?? null;
    this.#state = cached.success ? this.#build(cached.data, "cached", fetchedAt) : this.#build(BUNDLED_CONFIG, "bundled", null);
  }

  get state(): ConfigState {
    return this.#state;
  }

  feature(key: string): boolean {
    return this.#state.body.features[key] ?? true;
  }

  /** "Update Cairn Code" words when this version is older than the server's minimum, else undefined. */
  updateWords(): string | undefined {
    const min = this.#state.body.app.minVersion;
    if (compareVersions(this.o.appVersion, min) >= 0) return undefined;
    return `This version of Cairn Code (${this.o.appVersion}) is older than the oldest UpFork still supports (${min}). Update Cairn Code to sign in; your own keys keep working meanwhile.`;
  }

  #build(body: RemoteConfigBody, source: ConfigState["source"], fetchedAt: string | null): ConfigState {
    const extra = remoteLocks(body.settings["cairn.mcp_locks"]);
    const union = (a: readonly string[], b: readonly string[] | undefined) => [...new Set([...a, ...(b ?? [])])];
    const locks: Locks = {
      // Only Cairn's own app-driven tools are fixed (they run without a switch); the server cannot add to this list.
      fixed: [...BUNDLED_LOCKS.fixed],
      askAtMost: union(BUNDLED_LOCKS.askAtMost, extra.askAtMost),
      // Stricter only: the remote copy may turn this on, never off.
      writeAskAtMost: BUNDLED_LOCKS.writeAskAtMost || extra.writeAskAtMost === true,
      hidden: union(BUNDLED_LOCKS.hidden, extra.hidden),
    };
    const taken = setServerDestructiveRules(body.commands.destructive);
    if (source !== "bundled") this.o.log.info("remote configuration in force", { source, version: body.version, destructiveRules: taken });
    return { body, source, fetchedAt, locks };
  }

  /** Reads the server's copy once. Never throws: a failure keeps what is in force and says why in the log. */
  async refresh(signal?: AbortSignal): Promise<void> {
    try {
      const etag = this.#state.source === "bundled" ? undefined : `"${this.#state.body.version}"`;
      const res = await this.o.http.request(`${this.o.baseUrl}/api/cairn/v1/config`, { headers: { accept: "application/json", ...(etag ? { "if-none-match": etag } : {}) }, ...(signal ? { signal } : {}), firstByteMs: 30_000 });
      if (res.status === 304) {
        await res.text();
        return;
      }
      if (res.status !== 200) {
        this.o.log.warn("remote configuration not read", { status: res.status });
        await res.text();
        return;
      }
      const parsed = RemoteConfigBody.safeParse(await res.json());
      if (!parsed.success) {
        this.o.log.warn("remote configuration did not match its shape; keeping the copy in force");
        return;
      }
      const fetchedAt = new Date().toISOString();
      new SettingsService(this.o.opened.db).set(CACHE_KEY, { body: parsed.data, fetchedAt });
      this.#state = this.#build(parsed.data, "remote", fetchedAt);
    } catch (error) {
      this.o.log.info("remote configuration not reachable; keeping the copy in force", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Reads it now in the background, then every `refreshSeconds`. Never awaited by startup (§7 item 1). */
  start(): void {
    if (this.#timer) return;
    const tick = (): void => {
      const active = this.#timer;
      void this.refresh().finally(() => {
        if (this.#timer !== active) return;
        this.#timer = setTimeout(tick, this.#state.body.refreshSeconds * 1000);
        this.#timer.unref?.();
      });
    };
    this.#timer = setTimeout(tick, 0);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}

/** Compares dotted versions numerically ("0.10.0" > "0.9.3"); a pre-release suffix is ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}
