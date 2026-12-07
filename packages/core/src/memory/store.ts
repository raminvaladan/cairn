/**
 * The memory store (M1): rows in the app's own database (migration 6), the words encrypted at rest, three local
 * indexes that hold no plaintext.
 *
 * - **Encryption.** A memory's fact, detail and links are one JSON body, encrypted with AES-256-GCM by the same
 *   {@link Encryptor} the secret store uses (its key is the master key main protects with `safeStorage`, Windows DPAPI).
 *   The database file itself is not encrypted (`node:sqlite` has no SQLCipher, D-P3-01), so this is per memory.
 * - **By words.** `memory_terms` keeps an HMAC-SHA-256 (truncated to 48 bits, a safe JavaScript integer) of each
 *   normalised, stemmed word under an index key of its own (32 random bytes kept in `secrets`, so encrypted with the
 *   master key too). A search hashes its words the same way. This is a blind index: it finds equal words without the
 *   words being on disk. What it leaks is how often an (unknown) word occurs, written in THREAT-MODEL.
 * - **By links.** `memory_links`: the same HMAC of each file path, package, command and linked memory id.
 * - **By time and type.** Plain columns of `memories` (layer, type, project, state, dates) with their own indexes.
 *
 * Nothing here calls a model or the network.
 */
import { createHmac } from "node:crypto";
import type { CairnDatabase, Encryptor, Row, StatementSync } from "@cairn/db";
import type { MemoryLayer, MemoryLink, MemoryOrigin, MemoryState, MemoryType } from "@cairn/protocol";
import { normalise, terms } from "./text.js";

export interface MemoryRecord {
  id: string;
  layer: MemoryLayer;
  type: MemoryType;
  origin: MemoryOrigin;
  state: MemoryState;
  projectId: string | null;
  strength: number;
  fact: string;
  detail?: string | undefined;
  links: MemoryLink[];
  contentMac: number;
  sourceSessionId: string | null;
  sourceEventId: string | null;
  how: string;
  createdAt: string;
  confirmedAt: string | null;
  usedAt: string | null;
  stateWhy: string | null;
  supersededBy: string | null;
  edited: boolean;
  /** M2: a lasting note the model proposed, not used until the person approves it. */
  proposed: boolean;
}

export interface NewMemory {
  layer: MemoryLayer;
  type: MemoryType;
  origin: MemoryOrigin;
  projectId: string | null;
  strength: number;
  fact: string;
  detail?: string | undefined;
  links: MemoryLink[];
  sourceSessionId: string | null;
  sourceEventId: string | null;
  how: string;
  /** M2: a lasting note the model proposed (waits for the person). */
  proposed?: boolean;
}

/** M2: lasting project notes (policy item 24, part 3). Never on the card, in recall or in consolidation. */
export const NOTE_TYPES: readonly MemoryType[] = ["note_decision", "note_forbidden", "note_reason"];

export interface SearchQuery {
  text: string;
  links?: readonly MemoryLink[];
  /** The project whose memories may come (with the person layer); null: the person layer only. */
  projectId: string | null;
  layers?: readonly MemoryLayer[];
  types?: readonly MemoryType[];
  exclude?: ReadonlySet<string>;
  limit: number;
  includeArchived?: boolean;
  /** Every project's (the Memory page's search), not only `projectId`'s. */
  anyProject?: boolean;
}

export interface SearchHit {
  id: string;
  score: number;
  words: number;
  links: number;
}

const BODY_COLUMNS = "id, layer, type, origin, state, project_id, strength, body, content_mac, source_session_id, source_event_id, how, created_at, confirmed_at, used_at, state_why, superseded_by, edited, proposed";

export class MemoryStore {
  readonly #db: CairnDatabase;
  readonly #enc: Encryptor;
  readonly #key: Buffer;
  readonly #now: () => string;
  readonly #ulid: () => string;

  constructor(o: { db: CairnDatabase; encryptor: Encryptor; indexKey: Uint8Array; now: () => string; ulid: () => string }) {
    this.#db = o.db;
    this.#enc = o.encryptor;
    this.#key = Buffer.from(o.indexKey);
    this.#now = o.now;
    this.#ulid = o.ulid;
  }

  /** The 48-bit HMAC of a word or a link, under the index key. */
  mac(value: string): number {
    return createHmac("sha256", this.#key).update(value, "utf8").digest().readUIntBE(0, 6);
  }

  /** The HMAC that stands for a memory's words when looking for duplicates and tombstones (word order ignored). */
  contentMac(fact: string): number {
    const t = terms(fact).sort();
    return this.mac(`content:${t.length > 0 ? t.join(" ") : normalise(fact).trim()}`);
  }

  #linkMac(l: MemoryLink): number {
    return this.mac(`link:${l.kind}:${l.kind === "file" ? l.value.replace(/\\/g, "/").toLowerCase() : l.value.toLowerCase()}`);
  }

  #encrypt(body: { fact: string; detail?: string | undefined; links: MemoryLink[] }): Uint8Array {
    return this.#enc.encrypt(Buffer.from(JSON.stringify(body), "utf8"));
  }

  #index(id: string, fact: string, detail: string | undefined, links: readonly MemoryLink[]): number {
    this.#db.run("DELETE FROM memory_terms WHERE memory_id = ?", id);
    this.#db.run("DELETE FROM memory_links WHERE memory_id = ?", id);
    const words = new Set([...terms(fact), ...terms(detail ?? ""), ...links.flatMap((l) => (l.kind === "memory" ? [] : terms(l.value)))]);
    const termStmt = this.#db.prepare("INSERT OR IGNORE INTO memory_terms (term, memory_id) VALUES (?, ?)");
    for (const w of words) termStmt.run(this.mac(`term:${w}`), id);
    const linkStmt = this.#db.prepare("INSERT OR IGNORE INTO memory_links (link, memory_id, kind) VALUES (?, ?, ?)");
    for (const l of links) linkStmt.run(this.#linkMac(l), id, l.kind);
    return words.size;
  }

  insert(m: NewMemory): MemoryRecord {
    const id = this.#ulid();
    const now = this.#now();
    const contentMac = this.contentMac(m.fact);
    this.#count = undefined;
    this.#db.transaction(() => {
      this.#db.run(
        `INSERT INTO memories (id, layer, type, origin, state, project_id, strength, body, algo, content_mac, source_session_id, source_event_id, how, created_at, proposed)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        m.layer,
        m.type,
        m.origin,
        m.projectId,
        m.strength,
        this.#encrypt({ fact: m.fact, detail: m.detail, links: m.links }),
        this.#enc.algo,
        contentMac,
        m.sourceSessionId,
        m.sourceEventId,
        m.how.slice(0, 400),
        now,
        m.proposed ? 1 : 0,
      );
      const n = this.#index(id, m.fact, m.detail, m.links);
      this.#db.run("UPDATE memories SET term_count = ? WHERE id = ?", n, id);
    });
    return this.get(id)!;
  }

  #row(r: Row): MemoryRecord {
    const body = JSON.parse(Buffer.from(this.#enc.decrypt(r["body"] as Uint8Array)).toString("utf8")) as { fact: string; detail?: string; links?: MemoryLink[] };
    return {
      id: r["id"] as string,
      layer: r["layer"] as MemoryLayer,
      type: r["type"] as MemoryType,
      origin: r["origin"] as MemoryOrigin,
      state: r["state"] as MemoryState,
      projectId: (r["project_id"] as string | null) ?? null,
      strength: Number(r["strength"]),
      fact: body.fact,
      ...(body.detail ? { detail: body.detail } : {}),
      links: body.links ?? [],
      contentMac: Number(r["content_mac"]),
      sourceSessionId: (r["source_session_id"] as string | null) ?? null,
      sourceEventId: (r["source_event_id"] as string | null) ?? null,
      how: r["how"] as string,
      createdAt: r["created_at"] as string,
      confirmedAt: (r["confirmed_at"] as string | null) ?? null,
      usedAt: (r["used_at"] as string | null) ?? null,
      stateWhy: (r["state_why"] as string | null) ?? null,
      supersededBy: (r["superseded_by"] as string | null) ?? null,
      edited: Number(r["edited"]) === 1,
      proposed: Number(r["proposed"] ?? 0) === 1,
    };
  }

  get(id: string): MemoryRecord | undefined {
    const r = this.#db.get(`SELECT ${BODY_COLUMNS} FROM memories WHERE id = ?`, id);
    return r ? this.#row(r) : undefined;
  }

  /** The memories with these ids, in the order asked, the missing ones left out. */
  getMany(ids: readonly string[]): MemoryRecord[] {
    if (ids.length === 0) return [];
    const rows = this.#db.all(`SELECT ${BODY_COLUMNS} FROM memories WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
    const by = new Map(rows.map((r) => [r["id"] as string, r]));
    return ids.flatMap((id) => {
      const r = by.get(id);
      return r ? [this.#row(r)] : [];
    });
  }

  /** The strongest and newest active memories of a place, for the card (time and type index). */
  top(o: { layer: MemoryLayer; projectId: string | null; types?: readonly MemoryType[]; limit: number }): MemoryRecord[] {
    const types = o.types ?? [];
    const rows = this.#db.all(
      `SELECT ${BODY_COLUMNS} FROM memories WHERE layer = ? AND state = 'active' AND ${o.projectId === null ? "project_id IS NULL" : "project_id = ?"}
       ${types.length > 0 ? `AND type IN (${types.map(() => "?").join(",")})` : ""}
       ORDER BY strength DESC, COALESCE(confirmed_at, created_at) DESC LIMIT ?`,
      o.layer,
      ...(o.projectId === null ? [] : [o.projectId]),
      ...types,
      o.limit,
    );
    return rows.map((r) => this.#row(r));
  }

  /** The page's list: by layer, type and project, newest first, the archived ones only when asked. */
  list(o: { layer?: MemoryLayer | undefined; type?: MemoryType | undefined; projectId?: string | undefined; includeArchived?: boolean | undefined; limit: number; ids?: readonly string[] }): { rows: MemoryRecord[]; total: number } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (o.layer) {
      where.push("layer = ?");
      args.push(o.layer);
    }
    if (o.type) {
      where.push("type = ?");
      args.push(o.type);
    }
    if (o.projectId) {
      where.push("project_id = ?");
      args.push(o.projectId);
    }
    if (!o.includeArchived) where.push("state != 'archived'");
    if (o.ids) {
      if (o.ids.length === 0) return { rows: [], total: 0 };
      where.push(`id IN (${o.ids.map(() => "?").join(",")})`);
      args.push(...o.ids);
    }
    const w = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number(this.#db.get(`SELECT COUNT(*) AS n FROM memories ${w}`, ...args)?.["n"] ?? 0);
    const rows = this.#db.all(`SELECT ${BODY_COLUMNS} FROM memories ${w} ORDER BY COALESCE(confirmed_at, created_at) DESC, id DESC LIMIT ?`, ...args, o.limit);
    return { rows: rows.map((r) => this.#row(r)), total };
  }

  counts(): { person: number; project: number; history: number; archived: number } {
    const rows = this.#db.all("SELECT layer, state, COUNT(*) AS n FROM memories GROUP BY layer, state");
    const c = { person: 0, project: 0, history: 0, archived: 0 };
    for (const r of rows) {
      const n = Number(r["n"]);
      if (r["state"] === "archived") c.archived += n;
      else c[r["layer"] as MemoryLayer] += n;
    }
    return c;
  }

  projectCounts(): { id: string; count: number }[] {
    return this.#db.all("SELECT project_id, COUNT(*) AS n FROM memories WHERE project_id IS NOT NULL GROUP BY project_id").map((r) => ({ id: r["project_id"] as string, count: Number(r["n"]) }));
  }

  /**
   * Recall by words and links (the two blind indexes), scored: each word that matches counts by how rare it is, a link
   * that matches counts more, then the memory's strength and how recent it is. Only active memories of the person layer
   * and of this project (unless `anyProject`).
   */
  search(q: SearchQuery): SearchHit[] {
    const words = terms(q.text).slice(0, 40);
    const termMacs = words.map((w) => this.mac(`term:${w}`));
    const linkMacs = (q.links ?? []).slice(0, 32).map((l) => this.#linkMac(l));
    if (termMacs.length === 0 && linkMacs.length === 0) return [];
    // 1. The word index alone (its primary key covers it): which memories hold each word, and so how rare each word is.
    // The count is read as a count, not as rows: SQLite walks an index range cheaply, while handing back one JS object
    // per row is what a common word costs (measured: 0.07 ms against 1.4 ms for 1,900 rows, 2026-12-07).
    const total = this.#total();
    const howMany = this.#stmt("SELECT COUNT(*) AS n FROM memory_terms WHERE term = ?");
    const cand = new Map<string, { w: number; words: number; links: number }>();
    for (const mac of new Set(termMacs)) {
      const n = Number(howMany.get(mac)?.["n"] ?? 0);
      if (n === 0) continue;
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
      // A memory counted for this word at least once (the primary key makes each pair unique).
      for (const r of this.#stmt("SELECT memory_id FROM memory_terms WHERE term = ?").all(mac) as { memory_id: string }[]) {
        const h = cand.get(r.memory_id) ?? { w: 0, words: 0, links: 0 };
        h.w += idf;
        h.words += 1;
        cand.set(r.memory_id, h);
      }
    }
    const byLink = this.#stmt("SELECT memory_id FROM memory_links WHERE link = ?");
    for (const mac of new Set(linkMacs)) {
      for (const r of byLink.all(mac) as { memory_id: string }[]) {
        const h = cand.get(r.memory_id) ?? { w: 0, words: 0, links: 0 };
        h.links += 1;
        cand.set(r.memory_id, h);
      }
    }
    // 2. The best few hundred by words and links, then their place, state, type, strength and dates in one read.
    const pre = [...cand]
      .filter(([id, h]) => !q.exclude?.has(id) && (h.links > 0 || h.words >= 2 || h.w >= 2.5 || words.length <= 2))
      .sort((x, y) => y[1].w + 3 * y[1].links - (x[1].w + 3 * x[1].links))
      .slice(0, 400);
    if (pre.length === 0) return [];
    const ids = pre.map(([id]) => id);
    const meta = this.#db.all(`SELECT id, layer, type, state, project_id, strength, COALESCE(confirmed_at, created_at) AS at, term_count FROM memories WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
    const now = Date.parse(this.#now());
    const scored: SearchHit[] = [];
    for (const m of meta) {
      const id = m["id"] as string;
      const project = (m["project_id"] as string | null) ?? null;
      if (!q.includeArchived && m["state"] !== "active") continue;
      if (!q.anyProject && project !== null && project !== q.projectId) continue;
      if (q.layers && q.layers.length > 0 && !q.layers.includes(m["layer"] as MemoryLayer)) continue;
      if (q.types && q.types.length > 0 && !q.types.includes(m["type"] as MemoryType)) continue;
      // M2: a lasting note is given with the map in every session of its project, so recall never brings it.
      if (NOTE_TYPES.includes(m["type"] as MemoryType) && !q.types?.includes(m["type"] as MemoryType)) continue;
      const h = cand.get(id)!;
      const days = Math.max(0, (now - Date.parse(m["at"] as string)) / 86_400_000);
      const score = h.w / Math.sqrt(1 + Number(m["term_count"]) / 12) + 3 * h.links + 0.25 * Number(m["strength"]) + 1 / (1 + days / 30);
      scored.push({ id, score, words: h.words, links: h.links });
    }
    scored.sort((x, y) => y.score - x.score || (x.id < y.id ? 1 : -1));
    return scored.slice(0, q.limit);
  }

  #stmts = new Map<string, StatementSync>();
  #stmt(sql: string): StatementSync {
    let st = this.#stmts.get(sql);
    if (!st) {
      st = this.#db.prepare(sql);
      this.#stmts.set(sql, st);
    }
    return st;
  }

  #count: number | undefined;
  #total(): number {
    this.#count ??= Math.max(1, Number(this.#db.get("SELECT COUNT(*) AS n FROM memories")?.["n"] ?? 1));
    return this.#count;
  }

  edit(id: string, fact: string, detail: string | undefined): MemoryRecord | undefined {
    const m = this.get(id);
    if (!m) return undefined;
    this.#db.transaction(() => {
      this.#db.run(
        "UPDATE memories SET body = ?, content_mac = ?, edited = 1, confirmed_at = ?, state = CASE WHEN state = 'stale' THEN 'active' ELSE state END WHERE id = ?",
        this.#encrypt({ fact, detail, links: m.links }),
        this.contentMac(fact),
        this.#now(),
        id,
      );
      const n = this.#index(id, fact, detail, m.links);
      this.#db.run("UPDATE memories SET term_count = ? WHERE id = ?", n, id);
    });
    return this.get(id);
  }

  setState(id: string, state: MemoryState, why: string | null, supersededBy?: string): void {
    this.#db.run("UPDATE memories SET state = ?, state_why = ?, superseded_by = COALESCE(?, superseded_by) WHERE id = ?", state, why?.slice(0, 400) ?? null, supersededBy ?? null, id);
  }

  /** Used (shown to the model), confirmed (filed again), or weakened: dates and strength, clamped to 0–10. */
  touch(ids: readonly string[], o: { used?: boolean; confirmed?: boolean; strength?: number }): void {
    const now = this.#now();
    for (const id of ids) {
      this.#db.run(
        `UPDATE memories SET strength = MIN(10, MAX(0, strength + ?)), used_at = CASE WHEN ? THEN ? ELSE used_at END, confirmed_at = CASE WHEN ? THEN ? ELSE confirmed_at END WHERE id = ?`,
        o.strength ?? 0,
        o.used ? 1 : 0,
        now,
        o.confirmed ? 1 : 0,
        now,
        id,
      );
    }
  }

  /**
   * Deleted for good: the row and its index rows go; a tombstone keeps only the HMAC of its words and its source event.
   * The memories filed from the same message go with it (a correction and its task's history record carry the same
   * words: deleting one and keeping the other would let the words come back through recall). `twins: false` (forgetting
   * a project) deletes exactly these rows: the person layer's memory of the same message stays.
   */
  delete(ids: readonly string[], o: { twins?: boolean } = {}): number {
    if (ids.length === 0) return 0;
    const now = this.#now();
    let n = 0;
    this.#count = undefined;
    const all = new Set(ids);
    if (o.twins !== false) for (const id of ids) {
      const src = this.#db.get("SELECT source_event_id FROM memories WHERE id = ?", id)?.["source_event_id"] as string | null | undefined;
      if (src) for (const r of this.#db.all("SELECT id FROM memories WHERE source_event_id = ?", src)) all.add(r["id"] as string);
    }
    this.#db.transaction(() => {
      for (const id of all) {
        const r = this.#db.get("SELECT content_mac, source_event_id, project_id FROM memories WHERE id = ?", id);
        if (!r) continue;
        this.#db.run("INSERT INTO memory_tombstones (content_mac, source_event_id, project_id, deleted_at) VALUES (?, ?, ?, ?)", r["content_mac"] as number, (r["source_event_id"] as string | null) ?? null, (r["project_id"] as string | null) ?? null, now);
        n += this.#db.run("DELETE FROM memories WHERE id = ?", id);
      }
    });
    return n;
  }

  /** Every id of a project's memories (`null`: every memory). */
  ids(projectId: string | null): string[] {
    return (projectId === null ? this.#db.all("SELECT id FROM memories") : this.#db.all("SELECT id FROM memories WHERE project_id = ?", projectId)).map((r) => r["id"] as string);
  }

  /**
   * Whether a memory with these words, from this event, was deleted: from the same event always; the same words only
   * when the session it would come from began before the deletion (the person deleted it; an old log never refiles it).
   */
  tombstoned(contentMac: number, sourceEventId: string | null, sessionStartedAt: string | undefined): boolean {
    if (sourceEventId && this.#db.get("SELECT 1 AS one FROM memory_tombstones WHERE source_event_id = ?", sourceEventId)) return true;
    const r = this.#db.get("SELECT MAX(deleted_at) AS at FROM memory_tombstones WHERE content_mac = ?", contentMac);
    const at = r?.["at"] as string | null | undefined;
    return !!at && (sessionStartedAt === undefined || sessionStartedAt <= at);
  }

  /** Active memories whose last change is after `since` (the consolidation's work list), oldest first. */
  changedSince(since: string, limit: number): MemoryRecord[] {
    return this.#db.all(`SELECT ${BODY_COLUMNS} FROM memories WHERE state = 'active' AND type NOT IN ('note_decision', 'note_forbidden', 'note_reason') AND COALESCE(confirmed_at, created_at) > ? ORDER BY created_at LIMIT ?`, since, limit).map((r) => this.#row(r));
  }

  /** M2: a project's lasting notes (approved, and the model's proposals when asked), newest first. */
  projectNotes(projectId: string, withProposed: boolean): MemoryRecord[] {
    return this.#db
      .all(`SELECT ${BODY_COLUMNS} FROM memories WHERE project_id = ? AND state = 'active' AND type IN ('note_decision', 'note_forbidden', 'note_reason') ${withProposed ? "" : "AND proposed = 0"} ORDER BY proposed DESC, created_at DESC LIMIT 200`, projectId)
      .map((r) => this.#row(r));
  }

  /** M2: a proposed note approved (or set back to proposed), with how it came to be. */
  setProposed(id: string, proposed: boolean, how: string): void {
    this.#db.run("UPDATE memories SET proposed = ?, how = ?, confirmed_at = ? WHERE id = ?", proposed ? 1 : 0, how.slice(0, 400), this.#now(), id);
  }

  /** Archive the memories never used nor confirmed for `days` with little strength (never the history layer). */
  archiveUnused(days: number): number {
    const before = new Date(Date.parse(this.#now()) - days * 86_400_000).toISOString();
    return this.#db.run(
      "UPDATE memories SET state = 'archived', state_why = ? WHERE state = 'active' AND layer != 'history' AND type NOT IN ('note_decision', 'note_forbidden', 'note_reason') AND strength < 2 AND COALESCE(used_at, confirmed_at, created_at) < ?",
      `Not used for ${days} days`,
      before,
    );
  }

  /** A row in `memory_events` (skips, consolidations): what happened and when, never a memory's words. */
  note(kind: "skip" | "consolidation", sessionId: string | null, detail: Record<string, unknown>): void {
    this.#db.run("INSERT INTO memory_events (kind, at, session_id, detail) VALUES (?, ?, ?, ?)", kind, this.#now(), sessionId, JSON.stringify(detail));
  }

  notes(kind: "skip" | "consolidation", limit: number): { at: string; sessionId: string | null; detail: Record<string, unknown> }[] {
    return this.#db.all("SELECT at, session_id, detail FROM memory_events WHERE kind = ? ORDER BY id DESC LIMIT ?", kind, limit).map((r) => ({ at: r["at"] as string, sessionId: (r["session_id"] as string | null) ?? null, detail: JSON.parse(r["detail"] as string) as Record<string, unknown> }));
  }
}
