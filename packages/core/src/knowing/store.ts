/**
 * The project index's rows (M2, migration 7), beside M1's store and under M1's keys (D-M2-02): every word that came
 * from the project (a path, a symbol's name and signature, a summary, the map, the last session's snapshot) is in an
 * AES-256-GCM body under the master key; lookups go by a 48-bit HMAC under M1's index key, in a domain of their own
 * (`know:`), so no project name is on disk in plaintext and none collides with a memory's word. `know_uses` holds HMACs
 * and line numbers only.
 */
import type { CairnDatabase, Encryptor, Row } from "@cairn/db";
import type { MapData } from "./map.js";
import type { Def } from "./parse.js";

export interface FileRow {
  rel: string;
  pathMac: number;
  size: number;
  mtimeMs: number;
  fpMac: number;
  lang: string;
  symbols: number;
  hasSummary: boolean;
  /** The file's first comment block (quoted in its outline), when it was read with the row. */
  leading?: string;
  summaryFp: number | null;
}

export interface Snapshot {
  sessionId: string;
  at: string;
  head: string | null;
  /** HMAC of `git status` at that time, so uncommitted changes that were already there are not news. */
  dirtyMac: number | null;
  lastTask?: { at: string; files: { rel: string; fp: string }[] };
}

export interface ProjectRow {
  structureMac: number | null;
  map: MapData | null;
  mapAt: string | null;
  files: number;
  symbols: number;
  indexedAt: string | null;
  indexMs: number | null;
  indexHow: "worker" | "in-process" | null;
  snapshot: Snapshot | null;
}

export interface StoredFile {
  rel: string;
  size: number;
  mtimeMs: number;
  fp: string;
  lang: string;
  defs: Def[];
  uses: Record<string, number[]>;
  summary?: string | undefined;
  leading?: string | undefined;
}

export class KnowStore {
  readonly #db: CairnDatabase;
  readonly #enc: Encryptor;
  readonly #mac: (v: string) => number;

  constructor(o: { db: CairnDatabase; encryptor: Encryptor; mac: (value: string) => number }) {
    this.#db = o.db;
    this.#enc = o.encryptor;
    this.#mac = o.mac;
  }

  pathMac(rel: string): number {
    return this.#mac(`know:path:${rel.replace(/\\/g, "/").toLowerCase()}`);
  }
  nameMac(name: string): number {
    return this.#mac(`know:name:${name}`);
  }
  fpMac(fp: string): number {
    return this.#mac(`know:fp:${fp}`);
  }
  structureMac(key: string): number {
    return this.#mac(`know:structure:${key}`);
  }
  dirtyMac(text: string): number {
    return this.#mac(`know:dirty:${text}`);
  }

  #seal(value: unknown): Uint8Array {
    return this.#enc.encrypt(Buffer.from(JSON.stringify(value), "utf8"));
  }
  #open<T>(blob: unknown): T {
    return JSON.parse(Buffer.from(this.#enc.decrypt(blob as Uint8Array)).toString("utf8")) as T;
  }

  #ensure(projectId: string): void {
    this.#db.run("INSERT OR IGNORE INTO know_projects (project_id) VALUES (?)", projectId);
  }

  project(projectId: string): ProjectRow | undefined {
    const r = this.#db.get("SELECT * FROM know_projects WHERE project_id = ?", projectId);
    if (!r) return undefined;
    return {
      structureMac: (r["structure_mac"] as number | null) ?? null,
      map: r["map"] ? this.#open<MapData>(r["map"]) : null,
      mapAt: (r["map_at"] as string | null) ?? null,
      files: Number(r["files"] ?? 0),
      symbols: Number(r["symbols"] ?? 0),
      indexedAt: (r["indexed_at"] as string | null) ?? null,
      indexMs: r["index_ms"] === null || r["index_ms"] === undefined ? null : Number(r["index_ms"]),
      indexHow: (r["index_how"] as "worker" | "in-process" | null) ?? null,
      snapshot: r["snapshot"] ? this.#open<Snapshot>(r["snapshot"]) : null,
    };
  }

  /** When the index was last brought up to date (a cheap read: nothing decrypted). */
  indexedAt(projectId: string): string | null {
    return (this.#db.get("SELECT indexed_at FROM know_projects WHERE project_id = ?", projectId)?.["indexed_at"] as string | null | undefined) ?? null;
  }

  saveMap(projectId: string, structureMac: number, map: MapData, at: string): void {
    this.#ensure(projectId);
    this.#db.run("UPDATE know_projects SET structure_mac = ?, map = ?, map_at = ? WHERE project_id = ?", structureMac, this.#seal(map), at, projectId);
  }

  saveSnapshot(projectId: string, s: Snapshot): void {
    this.#ensure(projectId);
    this.#db.run("UPDATE know_projects SET snapshot = ?, snapshot_at = ? WHERE project_id = ?", this.#seal(s), s.at, projectId);
  }

  setIndexed(projectId: string, o: { at: string; ms: number; how: "worker" | "in-process" }): void {
    this.#ensure(projectId);
    const c = this.#db.get("SELECT COUNT(*) AS files, COALESCE(SUM(symbols), 0) AS symbols FROM know_files WHERE project_id = ? AND lang != 'other'", projectId);
    this.#db.run("UPDATE know_projects SET files = ?, symbols = ?, indexed_at = ?, index_ms = ?, index_how = ? WHERE project_id = ?", Number(c?.["files"] ?? 0), Number(c?.["symbols"] ?? 0), o.at, Math.round(o.ms), o.how, projectId);
  }

  /** Every indexed file of the project, its path decrypted (the incremental update compares these with the walk). */
  files(projectId: string): Map<string, FileRow> {
    const out = new Map<string, FileRow>();
    for (const r of this.#db.all("SELECT path_mac, body, size, mtime_ms, fp_mac, lang, symbols, summary_fp, summary IS NOT NULL AS has_summary FROM know_files WHERE project_id = ?", projectId)) {
      const body = this.#open<{ path: string }>(r["body"]);
      out.set(body.path, this.#fileRow(body.path, r));
    }
    return out;
  }

  #fileRow(rel: string, r: Row): FileRow {
    return { rel, pathMac: Number(r["path_mac"]), size: Number(r["size"]), mtimeMs: Number(r["mtime_ms"]), fpMac: Number(r["fp_mac"]), lang: r["lang"] as string, symbols: Number(r["symbols"]), hasSummary: !!r["has_summary"], summaryFp: r["summary_fp"] === null ? null : Number(r["summary_fp"]) };
  }

  file(projectId: string, rel: string): FileRow | undefined {
    const r = this.#db.get("SELECT path_mac, body, size, mtime_ms, fp_mac, lang, symbols, summary_fp, summary IS NOT NULL AS has_summary FROM know_files WHERE project_id = ? AND path_mac = ?", projectId, this.pathMac(rel));
    if (!r) return undefined;
    const body = this.#open<{ path: string; leading?: string }>(r["body"]);
    return { ...this.#fileRow(rel, r), ...(body.leading ? { leading: body.leading } : {}) };
  }

  /** Only the time changed (the bytes are the same): keep the rest. */
  touch(projectId: string, rel: string, size: number, mtimeMs: number): void {
    this.#db.run("UPDATE know_files SET size = ?, mtime_ms = ? WHERE project_id = ? AND path_mac = ?", size, mtimeMs, projectId, this.pathMac(rel));
  }

  /** Write files' rows, their definitions and uses, in one transaction. */
  put(projectId: string, files: readonly StoredFile[]): void {
    if (files.length === 0) return;
    this.#ensure(projectId);
    this.#db.transaction(() => {
      const delDefs = this.#db.prepare("DELETE FROM know_defs WHERE project_id = ? AND path_mac = ?");
      const delUses = this.#db.prepare("DELETE FROM know_uses WHERE project_id = ? AND path_mac = ?");
      const putFile = this.#db.prepare("INSERT OR REPLACE INTO know_files (project_id, path_mac, body, size, mtime_ms, fp_mac, lang, symbols, summary, summary_fp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const putDef = this.#db.prepare("INSERT INTO know_defs (project_id, name_mac, path_mac, line, body) VALUES (?, ?, ?, ?, ?)");
      const putUse = this.#db.prepare("INSERT INTO know_uses (project_id, name_mac, path_mac, lines) VALUES (?, ?, ?, ?)");
      for (const f of files) {
        const pm = this.pathMac(f.rel);
        const fpm = this.fpMac(f.fp);
        delDefs.run(projectId, pm);
        delUses.run(projectId, pm);
        putFile.run(projectId, pm, this.#seal({ path: f.rel, ...(f.leading ? { leading: f.leading } : {}) }), f.size, f.mtimeMs, fpm, f.lang, f.defs.length, f.summary ? this.#seal(f.summary) : null, f.summary ? fpm : null);
        for (const d of f.defs) putDef.run(projectId, this.nameMac(d.name), pm, d.line, this.#seal(d));
        for (const [name, lines] of Object.entries(f.uses)) putUse.run(projectId, this.nameMac(name), pm, lines.join(","));
      }
    });
  }

  remove(projectId: string, rels: readonly string[]): void {
    if (rels.length === 0) return;
    this.#db.transaction(() => {
      for (const rel of rels) {
        const pm = this.pathMac(rel);
        this.#db.run("DELETE FROM know_files WHERE project_id = ? AND path_mac = ?", projectId, pm);
        this.#db.run("DELETE FROM know_defs WHERE project_id = ? AND path_mac = ?", projectId, pm);
        this.#db.run("DELETE FROM know_uses WHERE project_id = ? AND path_mac = ?", projectId, pm);
      }
    });
  }

  /** Everything Cairn knows about the project (rebuild, forget, the switch's "forget"). */
  clear(projectId: string): void {
    this.#db.transaction(() => {
      for (const t of ["know_defs", "know_uses", "know_files", "know_projects"]) this.#db.run(`DELETE FROM ${t} WHERE project_id = ?`, projectId);
    });
  }

  #pathOf(projectId: string, pathMac: number): string | undefined {
    const r = this.#db.get("SELECT body FROM know_files WHERE project_id = ? AND path_mac = ?", projectId, pathMac);
    return r ? this.#open<{ path: string }>(r["body"]).path : undefined;
  }

  definitions(projectId: string, name: string, limit = 20): { rel: string; def: Def }[] {
    // No ORDER BY in SQL: with it SQLite walked the path index of the whole project to avoid a sort (14.6 ms median at
    // 2,000 files); by the name index and sorted here it reads only the rows for this name.
    const rows = this.#db.all("SELECT path_mac, body FROM know_defs INDEXED BY idx_know_defs_name WHERE project_id = ? AND name_mac = ? LIMIT ?", projectId, this.nameMac(name), limit);
    const out: { rel: string; def: Def }[] = [];
    for (const r of rows) {
      const rel = this.#pathOf(projectId, Number(r["path_mac"]));
      if (rel) out.push({ rel, def: this.#open<Def>(r["body"]) });
    }
    return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.def.line - b.def.line));
  }

  outline(projectId: string, rel: string): Def[] {
    return this.#db
      .all("SELECT body FROM know_defs WHERE project_id = ? AND path_mac = ? ORDER BY line", projectId, this.pathMac(rel))
      .map((r) => this.#open<Def>(r["body"]));
  }

  uses(projectId: string, name: string, limit = 60): { rel: string; lines: number[] }[] {
    const rows = this.#db.all("SELECT path_mac, lines FROM know_uses INDEXED BY idx_know_uses_name WHERE project_id = ? AND name_mac = ? LIMIT ?", projectId, this.nameMac(name), limit);
    const out: { rel: string; lines: number[] }[] = [];
    for (const r of rows) {
      const rel = this.#pathOf(projectId, Number(r["path_mac"]));
      if (rel) out.push({ rel, lines: String(r["lines"]).split(",").filter(Boolean).map(Number) });
    }
    return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  }

  summary(projectId: string, rel: string): { text: string; fpMac: number } | undefined {
    const r = this.#db.get("SELECT summary, summary_fp FROM know_files WHERE project_id = ? AND path_mac = ? AND summary IS NOT NULL", projectId, this.pathMac(rel));
    return r ? { text: this.#open<string>(r["summary"]), fpMac: Number(r["summary_fp"]) } : undefined;
  }

  languages(projectId: string): { lang: string; files: number }[] {
    return this.#db.all("SELECT lang, COUNT(*) AS n FROM know_files WHERE project_id = ? GROUP BY lang ORDER BY n DESC", projectId).map((r) => ({ lang: r["lang"] as string, files: Number(r["n"]) }));
  }

  projects(): string[] {
    return this.#db.all("SELECT project_id FROM know_projects").map((r) => r["project_id"] as string);
  }
}
