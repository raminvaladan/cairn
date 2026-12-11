/**
 * Repositories (brief §3.5): typed create/read access to the domain tables. The event store ({@link ./event-store})
 * owns `events`; these own the rest. Rows are mapped to camelCase domain objects so callers never touch SQL column
 * names. Every write goes through one guarded path (`Ctx.write`, which calls {@link assertNoSecret} on each bound
 * parameter), so no repository can slip a key into a domain column (brief §5.8); the only writers that bypass it are
 * the `events` log (redacted upstream) and the `secrets` table (ciphertext), which never use these repositories.
 *
 * Each repository offers the create and read methods the later phases need first; more queries are added by the
 * phase that needs them, not speculatively here.
 */
import { assertNoSecret } from "./guard.js";
import type { CairnDatabase, Row, SQLInputValue } from "./sqlite.js";
import { ulid as defaultUlid } from "./ulid.js";

const bit = (b: boolean): number => (b ? 1 : 0);
const bool = (n: unknown): boolean => Number(n) !== 0;
const str = (v: unknown): string => v as string;
const nstr = (v: unknown): string | null => (v == null ? null : (v as string));
const num = (v: unknown): number => Number(v);
const nnum = (v: unknown): number | null => (v == null ? null : Number(v));

interface Ctx {
  db: CairnDatabase;
  ulid: () => string;
  now: () => string;
  /**
   * The one write path every repository uses (brief §5.8). It scans each bound parameter and refuses a secret-shaped
   * value before the row reaches the table, so no repository can write a key to a domain column by going around the
   * guard. The two exceptions — the `events` log (the session record, redacted upstream) and the `secrets` table
   * (ciphertext) — write through `db` directly and never through this function.
   */
  write: (sql: string, ...params: SQLInputValue[]) => number;
}

// ─── Environments and folders ──────────────────────────────────────────────────────────────────────────────────

export interface Environment {
  id: string;
  name: string;
  runsIn: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnvironmentFolder {
  id: string;
  environmentId: string;
  path: string;
  worktree: boolean;
  createdAt: string;
}

class EnvironmentsRepo {
  constructor(private readonly c: Ctx) {}

  create(input: { name: string; runsIn?: string }): Environment {
    const id = this.c.ulid();
    const now = this.c.now();
    const runsIn = input.runsIn ?? "local";
    this.c.write(
      "INSERT INTO environments (id, name, runs_in, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      id,
      input.name,
      runsIn,
      now,
      now,
    );
    return { id, name: input.name, runsIn, createdAt: now, updatedAt: now };
  }

  get(id: string): Environment | undefined {
    const row = this.c.db.get<Row>("SELECT * FROM environments WHERE id = ?", id);
    return row && mapEnvironment(row);
  }

  list(): Environment[] {
    return this.c.db.all<Row>("SELECT * FROM environments ORDER BY created_at ASC").map(mapEnvironment);
  }

  addFolder(input: { environmentId: string; path: string; worktree?: boolean }): EnvironmentFolder {
    const id = this.c.ulid();
    const now = this.c.now();
    const worktree = input.worktree ?? false;
    this.c.write(
      "INSERT INTO environment_folders (id, environment_id, path, worktree, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      input.environmentId,
      input.path,
      bit(worktree),
      now,
    );
    return { id, environmentId: input.environmentId, path: input.path, worktree, createdAt: now };
  }

  folders(environmentId: string): EnvironmentFolder[] {
    return this.c.db
      .all<Row>("SELECT * FROM environment_folders WHERE environment_id = ? ORDER BY created_at ASC, rowid ASC", environmentId)
      .map(mapFolder);
  }

  rename(id: string, name: string): void {
    this.c.write("UPDATE environments SET name = ?, updated_at = ? WHERE id = ?", name, this.c.now(), id);
  }

  setFolderWorktree(folderId: string, worktree: boolean): void {
    this.c.write("UPDATE environment_folders SET worktree = ? WHERE id = ?", bit(worktree), folderId);
  }

  removeFolder(folderId: string): void {
    this.c.write("DELETE FROM environment_folders WHERE id = ?", folderId);
  }

  /** Removes the environment row; its folders, variables, worktree rows and rules go with it (cascade). */
  delete(id: string): void {
    this.c.write("DELETE FROM environments WHERE id = ?", id);
  }

  /** The variables' names and secret names, never a value (the values are in the secret store). */
  variables(environmentId: string): EnvironmentVariable[] {
    return this.c.db
      .all<Row>("SELECT * FROM environment_variables WHERE environment_id = ? ORDER BY name ASC", environmentId)
      .map((r) => ({ id: str(r["id"]), environmentId: str(r["environment_id"]), name: str(r["name"]), secretRef: str(r["secret_ref"]), createdAt: str(r["created_at"]), updatedAt: str(r["updated_at"]) }));
  }

  /** Records that `name` exists (its value is stored by the caller under `secretRef`). */
  upsertVariable(input: { environmentId: string; name: string; secretRef: string }): void {
    const now = this.c.now();
    this.c.write(
      `INSERT INTO environment_variables (id, environment_id, name, secret_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(environment_id, name) DO UPDATE SET secret_ref = excluded.secret_ref, updated_at = excluded.updated_at`,
      this.c.ulid(),
      input.environmentId,
      input.name,
      input.secretRef,
      now,
      now,
    );
  }

  deleteVariable(environmentId: string, name: string): void {
    this.c.write("DELETE FROM environment_variables WHERE environment_id = ? AND name = ?", environmentId, name);
  }

  // Worktrees (P11): one per session and folder.
  worktrees(filter: { environmentId?: string; sessionId?: string }): WorktreeRow[] {
    const rows = filter.sessionId
      ? this.c.db.all<Row>("SELECT * FROM worktrees WHERE session_id = ? ORDER BY created_at ASC, rowid ASC", filter.sessionId)
      : this.c.db.all<Row>("SELECT * FROM worktrees WHERE environment_id = ? ORDER BY created_at ASC, rowid ASC", filter.environmentId ?? "");
    return rows.map((r) => ({
      id: str(r["id"]),
      environmentId: str(r["environment_id"]),
      sessionId: str(r["session_id"]),
      sourcePath: str(r["source_path"]),
      path: str(r["path"]),
      branch: str(r["branch"]),
      baseCommit: str(r["base_commit"]),
      createdAt: str(r["created_at"]),
    }));
  }

  addWorktree(input: Omit<WorktreeRow, "id" | "createdAt">): WorktreeRow {
    const id = this.c.ulid();
    const now = this.c.now();
    this.c.write(
      "INSERT INTO worktrees (id, environment_id, session_id, source_path, path, branch, base_commit, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      input.environmentId,
      input.sessionId,
      input.sourcePath,
      input.path,
      input.branch,
      input.baseCommit,
      now,
    );
    return { ...input, id, createdAt: now };
  }

  removeWorktree(id: string): void {
    this.c.write("DELETE FROM worktrees WHERE id = ?", id);
  }
}

export interface EnvironmentVariable {
  id: string;
  environmentId: string;
  name: string;
  secretRef: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorktreeRow {
  id: string;
  environmentId: string;
  sessionId: string;
  sourcePath: string;
  path: string;
  branch: string;
  baseCommit: string;
  createdAt: string;
}

const mapEnvironment = (r: Row): Environment => ({
  id: str(r["id"]),
  name: str(r["name"]),
  runsIn: str(r["runs_in"]),
  createdAt: str(r["created_at"]),
  updatedAt: str(r["updated_at"]),
});

const mapFolder = (r: Row): EnvironmentFolder => ({
  id: str(r["id"]),
  environmentId: str(r["environment_id"]),
  path: str(r["path"]),
  worktree: bool(r["worktree"]),
  createdAt: str(r["created_at"]),
});

// ─── Sessions ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface Session {
  id: string;
  environmentId: string | null;
  parentSessionId: string | null;
  title: string;
  brief: string | null;
  result: string | null;
  mode: string;
  modelId: string;
  createdAt: string;
  updatedAt: string;
  /** ST1 (item 31): when the session was archived, and by whom; null when it is in the sidebar. */
  archivedAt?: string | null;
  archivedBy?: "person" | "auto" | null;
  /** ST1: the last time the person restored it (the automatic archive counts from then). */
  restoredAt?: string | null;
}

class SessionsRepo {
  constructor(private readonly c: Ctx) {}

  create(input: {
    title: string;
    mode: string;
    modelId: string;
    environmentId?: string | null;
    parentSessionId?: string | null;
    brief?: string | null;
  }): Session {
    const id = this.c.ulid();
    const now = this.c.now();
    const row: Session = {
      id,
      environmentId: input.environmentId ?? null,
      parentSessionId: input.parentSessionId ?? null,
      title: input.title,
      brief: input.brief ?? null,
      result: null,
      mode: input.mode,
      modelId: input.modelId,
      createdAt: now,
      updatedAt: now,
    };
    this.c.write(
      `INSERT INTO sessions (id, environment_id, parent_session_id, title, brief, result, mode, model_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      row.environmentId,
      row.parentSessionId,
      row.title,
      row.brief,
      row.result,
      row.mode,
      row.modelId,
      row.createdAt,
      row.updatedAt,
    );
    return row;
  }

  get(id: string): Session | undefined {
    const row = this.c.db.get<Row>("SELECT * FROM sessions WHERE id = ?", id);
    return row && mapSession(row);
  }

  /** Children of a session (orchestration, brief §3.5). */
  children(parentSessionId: string): Session[] {
    return this.c.db
      .all<Row>("SELECT * FROM sessions WHERE parent_session_id = ? ORDER BY created_at ASC", parentSessionId)
      .map(mapSession);
  }

  list(): Session[] {
    return this.c.db.all<Row>("SELECT * FROM sessions ORDER BY created_at DESC").map(mapSession);
  }

  /** Update mutable fields (title, result, brief). Touches `updated_at`. */
  update(id: string, patch: { title?: string; result?: string | null; brief?: string | null }): void {
    const sets: string[] = [];
    const params: (string | null)[] = [];
    if (patch.title !== undefined) {
      sets.push("title = ?");
      params.push(patch.title);
    }
    if (patch.result !== undefined) {
      sets.push("result = ?");
      params.push(patch.result);
    }
    if (patch.brief !== undefined) {
      sets.push("brief = ?");
      params.push(patch.brief);
    }
    if (sets.length === 0) return;
    sets.push("updated_at = ?");
    params.push(this.c.now());
    params.push(id);
    this.c.write(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`, ...params);
  }

  /** A person's rename owns the title, even when it matches the current fallback. */
  rename(id: string, title: string): void {
    this.c.write("UPDATE sessions SET title = ?, title_source = 'manual', updated_at = ? WHERE id = ?", title, this.c.now(), id);
  }

  /** Apply a suggestion only once, while the initial fallback is still current. */
  suggestTitle(id: string, expectedTitle: string, title: string): boolean {
    const changed = this.c.write(
      "UPDATE sessions SET title = ?, title_source = 'suggested', updated_at = ? WHERE id = ? AND title = ? AND title_source = 'initial'",
      title, this.c.now(), id, expectedTitle,
    );
    return changed === 1;
  }

  /** Replace the initial placeholder while leaving the session eligible for a later model title. */
  fallbackTitle(id: string, expectedTitle: string, title: string): boolean {
    return this.c.write(
      "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ? AND title = ? AND title_source = 'initial'",
      title, this.c.now(), id, expectedTitle,
    ) === 1;
  }

  /** Initial title eligibility check; the final mutation must still use a compare-and-set. */
  canSuggestTitle(id: string, expectedTitle: string): boolean {
    return this.c.db.get<Row>("SELECT id FROM sessions WHERE id = ? AND parent_session_id IS NULL AND title = ? AND title_source = 'initial'", id, expectedTitle) !== undefined;
  }

  /**
   * ST1 (item 31): archive a session (`by` the person or Cairn's automatic archive) or restore it. Not `updated_at`:
   * archiving is not activity. A restore records when, so the automatic archive counts from then.
   */
  archive(id: string, by: "person" | "auto"): void {
    this.c.write("UPDATE sessions SET archived_at = ?, archived_by = ? WHERE id = ?", this.c.now(), by, id);
  }

  restore(id: string): void {
    this.c.write("UPDATE sessions SET archived_at = NULL, archived_by = NULL, restored_at = ? WHERE id = ?", this.c.now(), id);
  }

  /**
   * ST1 (item 31.4): delete a session for ever: its events, the rows that cascade with it, and the session. The
   * deletion is written first (`session_deletions`), the only thing the append-only trigger lets through (migration 9);
   * it stays as the record that this session was deleted, with no content. Children are kept (their parent becomes
   * null, as the schema says).
   */
  delete(id: string): void {
    this.c.db.transaction(() => {
      this.c.write("INSERT OR REPLACE INTO session_deletions (session_id, asked_at) VALUES (?, ?)", id, this.c.now());
      this.c.write("DELETE FROM sessions WHERE id = ?", id);
    });
  }
}

const mapSession = (r: Row): Session => ({
  id: str(r["id"]),
  environmentId: nstr(r["environment_id"]),
  parentSessionId: nstr(r["parent_session_id"]),
  title: str(r["title"]),
  brief: nstr(r["brief"]),
  result: nstr(r["result"]),
  mode: str(r["mode"]),
  modelId: str(r["model_id"]),
  createdAt: str(r["created_at"]),
  updatedAt: str(r["updated_at"]),
  archivedAt: nstr(r["archived_at"]),
  archivedBy: r["archived_by"] === "auto" ? "auto" : r["archived_by"] === "person" ? "person" : null,
  restoredAt: nstr(r["restored_at"]),
});

// ─── Providers and models (no secrets) ─────────────────────────────────────────────────────────────────────────

export interface ProviderAccount {
  id: string;
  provider: string;
  /** The wire format the account speaks (`openai` or `anthropic`). */
  format: string;
  label: string;
  baseUrl: string | null;
  secretRef: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Model {
  id: string;
  providerAccountId: string;
  modelKey: string;
  displayName: string;
  passport: unknown;
  /** Ticked by the person to be offered in the picker (brief §4.3). */
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

class ProvidersRepo {
  constructor(private readonly c: Ctx) {}

  createAccount(input: {
    provider: string;
    format?: string;
    label: string;
    baseUrl?: string | null;
    secretRef?: string | null;
  }): ProviderAccount {
    // No column here is for a secret, and `secretRef` is a name, not a key; the shared write guard (Ctx.write)
    // refuses a secret-shaped value in any parameter.
    const id = this.c.ulid();
    const now = this.c.now();
    const row: ProviderAccount = {
      id,
      provider: input.provider,
      format: input.format ?? "openai",
      label: input.label,
      baseUrl: input.baseUrl ?? null,
      secretRef: input.secretRef ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.c.write(
      "INSERT INTO provider_accounts (id, provider, format, label, base_url, secret_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      row.id,
      row.provider,
      row.format,
      row.label,
      row.baseUrl,
      row.secretRef,
      row.createdAt,
      row.updatedAt,
    );
    return row;
  }

  accounts(): ProviderAccount[] {
    return this.c.db.all<Row>("SELECT * FROM provider_accounts ORDER BY created_at ASC").map(mapAccount);
  }

  getAccount(id: string): ProviderAccount | undefined {
    const row = this.c.db.get<Row>("SELECT * FROM provider_accounts WHERE id = ?", id);
    return row && mapAccount(row);
  }

  addModel(input: {
    providerAccountId: string;
    modelKey: string;
    displayName: string;
    passport: unknown;
    enabled?: boolean;
  }): Model {
    // The passport is public metadata (brief §4.2); the shared write guard refuses a secret-shaped value in it.
    const id = this.c.ulid();
    const now = this.c.now();
    const enabled = input.enabled ?? true;
    this.c.write(
      "INSERT INTO models (id, provider_account_id, model_key, display_name, passport, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      input.providerAccountId,
      input.modelKey,
      input.displayName,
      JSON.stringify(input.passport),
      bit(enabled),
      now,
      now,
    );
    return { id, providerAccountId: input.providerAccountId, modelKey: input.modelKey, displayName: input.displayName, passport: input.passport, enabled, createdAt: now, updatedAt: now };
  }

  /** Ticks exactly `modelKeys` of an account (the rest are kept, unticked). */
  setEnabledModels(providerAccountId: string, modelKeys: readonly string[]): void {
    const now = this.c.now();
    this.c.db.transaction(() => {
      this.c.write("UPDATE models SET enabled = 0, updated_at = ? WHERE provider_account_id = ?", now, providerAccountId);
      for (const key of modelKeys) {
        this.c.write("UPDATE models SET enabled = 1, updated_at = ? WHERE provider_account_id = ? AND model_key = ?", now, providerAccountId, key);
      }
    });
  }

  /** Replaces a model's passport (after the capability probe). */
  updatePassport(providerAccountId: string, modelKey: string, passport: unknown): void {
    this.c.write(
      "UPDATE models SET passport = ?, updated_at = ? WHERE provider_account_id = ? AND model_key = ?",
      JSON.stringify(passport),
      this.c.now(),
      providerAccountId,
      modelKey,
    );
  }

  /** Removes an account and (by the foreign key) its models. The caller deletes its stored key. */
  deleteAccount(id: string): void {
    this.c.write("DELETE FROM provider_accounts WHERE id = ?", id);
  }

  models(providerAccountId: string): Model[] {
    return this.c.db
      .all<Row>("SELECT * FROM models WHERE provider_account_id = ? ORDER BY display_name ASC", providerAccountId)
      .map(mapModel);
  }

  /** One model row by its id (a session records the row id as its model, P5). */
  getModel(id: string): Model | undefined {
    const row = this.c.db.get<Row>("SELECT * FROM models WHERE id = ?", id);
    return row && mapModel(row);
  }
}

const mapAccount = (r: Row): ProviderAccount => ({
  id: str(r["id"]),
  provider: str(r["provider"]),
  format: str(r["format"]),
  label: str(r["label"]),
  baseUrl: nstr(r["base_url"]),
  secretRef: nstr(r["secret_ref"]),
  createdAt: str(r["created_at"]),
  updatedAt: str(r["updated_at"]),
});

const mapModel = (r: Row): Model => ({
  id: str(r["id"]),
  providerAccountId: str(r["provider_account_id"]),
  modelKey: str(r["model_key"]),
  displayName: str(r["display_name"]),
  passport: JSON.parse(str(r["passport"])) as unknown,
  enabled: num(r["enabled"]) === 1,
  createdAt: str(r["created_at"]),
  updatedAt: str(r["updated_at"]),
});

// ─── Usage (brief §4.4) ────────────────────────────────────────────────────────────────────────────────────────

export interface UsageRecord {
  id: string;
  sessionId: string | null;
  requestId: string;
  modelId: string;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  cost: number;
  currency: string;
  estimated: boolean;
  createdAt: string;
}

class UsageRepo {
  constructor(private readonly c: Ctx) {}

  record(input: Omit<UsageRecord, "id" | "createdAt">): UsageRecord {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    this.c.write(
      `INSERT INTO usage (id, session_id, request_id, model_id, tokens_in, tokens_out, tokens_cached, cost, currency, estimated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.sessionId,
      input.requestId,
      input.modelId,
      input.tokensIn,
      input.tokensOut,
      input.tokensCached,
      input.cost,
      input.currency,
      bit(input.estimated),
      createdAt,
    );
    return { id, createdAt, ...input };
  }

  bySession(sessionId: string): UsageRecord[] {
    return this.c.db
      .all<Row>("SELECT * FROM usage WHERE session_id = ? ORDER BY created_at ASC", sessionId)
      .map(mapUsage);
  }

  /** Total cost and tokens for a session. */
  sessionTotals(sessionId: string): { cost: number; tokensIn: number; tokensOut: number; tokensCached: number } {
    const r = this.c.db.get<Row>(
      `SELECT COALESCE(SUM(cost),0) AS cost, COALESCE(SUM(tokens_in),0) AS ti,
              COALESCE(SUM(tokens_out),0) AS to2, COALESCE(SUM(tokens_cached),0) AS tc
       FROM usage WHERE session_id = ?`,
      sessionId,
    );
    return { cost: num(r?.["cost"]), tokensIn: num(r?.["ti"]), tokensOut: num(r?.["to2"]), tokensCached: num(r?.["tc"]) };
  }

  /**
   * Totals per model (brief §4.4: "this session, this month, by model"), optionally for one session and for a time
   * window `[since, until)` of ISO timestamps. `estimated` counts the rows whose tokens were estimated.
   */
  totalsByModel(filter: { sessionId?: string; since?: string; until?: string } = {}): UsageTotals[] {
    const where: string[] = [];
    const params: string[] = [];
    if (filter.sessionId !== undefined) {
      where.push("session_id = ?");
      params.push(filter.sessionId);
    }
    if (filter.since !== undefined) {
      where.push("created_at >= ?");
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      where.push("created_at < ?");
      params.push(filter.until);
    }
    return this.c.db
      .all<Row>(
        `SELECT model_id, currency, COUNT(*) AS n, SUM(cost) AS cost, SUM(tokens_in) AS ti, SUM(tokens_out) AS to2,
                SUM(tokens_cached) AS tc, SUM(estimated) AS est
         FROM usage ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         GROUP BY model_id, currency ORDER BY model_id ASC`,
        ...params,
      )
      .map((r) => ({
        modelId: str(r["model_id"]),
        currency: str(r["currency"]),
        requests: num(r["n"]),
        cost: num(r["cost"]),
        tokensIn: num(r["ti"]),
        tokensOut: num(r["to2"]),
        tokensCached: num(r["tc"]),
        estimatedRequests: num(r["est"]),
      }));
  }
}

export interface UsageTotals {
  modelId: string;
  currency: string;
  requests: number;
  cost: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  estimatedRequests: number;
}

const mapUsage = (r: Row): UsageRecord => ({
  id: str(r["id"]),
  sessionId: nstr(r["session_id"]),
  requestId: str(r["request_id"]),
  modelId: str(r["model_id"]),
  tokensIn: num(r["tokens_in"]),
  tokensOut: num(r["tokens_out"]),
  tokensCached: num(r["tokens_cached"]),
  cost: num(r["cost"]),
  currency: str(r["currency"]),
  estimated: bool(r["estimated"]),
  createdAt: str(r["created_at"]),
});

// ─── Permission rules, lessons, ratings, checks, proofs, task lists, backups, tool calls ───────────────────────

export interface PermissionRule {
  id: string;
  environmentId: string;
  tool: string;
  pattern: string;
  decision: string;
  createdAt: string;
}

class PermissionRulesRepo {
  constructor(private readonly c: Ctx) {}
  create(input: { environmentId: string; tool: string; pattern: string; decision: "allow" | "deny" }): PermissionRule {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    this.c.write(
      "INSERT INTO permission_rules (id, environment_id, tool, pattern, decision, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      input.environmentId,
      input.tool,
      input.pattern,
      input.decision,
      createdAt,
    );
    return { id, createdAt, ...input };
  }
  byEnvironment(environmentId: string): PermissionRule[] {
    return this.c.db
      .all<Row>("SELECT * FROM permission_rules WHERE environment_id = ? ORDER BY created_at ASC", environmentId)
      .map((r) => ({
        id: str(r["id"]),
        environmentId: str(r["environment_id"]),
        tool: str(r["tool"]),
        pattern: str(r["pattern"]),
        decision: str(r["decision"]),
        createdAt: str(r["created_at"]),
      }));
  }
  delete(id: string): void {
    this.c.write("DELETE FROM permission_rules WHERE id = ?", id);
  }
}

export interface LessonApplied {
  id: string;
  sessionId: string;
  lessonNumber: string;
  stepId: string | null;
  trigger: string;
  helped: boolean | null;
  createdAt: string;
}

class LessonsRepo {
  constructor(private readonly c: Ctx) {}
  record(input: { sessionId: string; lessonNumber: string; trigger: "preflight" | "error"; stepId?: string | null }): LessonApplied {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    const stepId = input.stepId ?? null;
    this.c.write(
      "INSERT INTO lessons_applied (id, session_id, lesson_number, step_id, trigger, helped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      input.sessionId,
      input.lessonNumber,
      stepId,
      input.trigger,
      null,
      createdAt,
    );
    return { id, sessionId: input.sessionId, lessonNumber: input.lessonNumber, stepId, trigger: input.trigger, helped: null, createdAt };
  }
  rate(id: string, helped: boolean): void {
    this.c.write("UPDATE lessons_applied SET helped = ? WHERE id = ?", bit(helped), id);
  }
  bySession(sessionId: string): LessonApplied[] {
    return this.c.db
      .all<Row>("SELECT * FROM lessons_applied WHERE session_id = ? ORDER BY created_at ASC", sessionId)
      .map((r) => ({
        id: str(r["id"]),
        sessionId: str(r["session_id"]),
        lessonNumber: str(r["lesson_number"]),
        stepId: nstr(r["step_id"]),
        trigger: str(r["trigger"]),
        helped: r["helped"] == null ? null : bool(r["helped"]),
        createdAt: str(r["created_at"]),
      }));
  }
}

export interface Rating {
  id: string;
  sessionId: string | null;
  targetType: string;
  targetId: string;
  rating: number;
  note: string | null;
  createdAt: string;
}

class RatingsRepo {
  constructor(private readonly c: Ctx) {}
  create(input: { targetType: string; targetId: string; rating: number; sessionId?: string | null; note?: string | null }): Rating {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    const row: Rating = {
      id,
      sessionId: input.sessionId ?? null,
      targetType: input.targetType,
      targetId: input.targetId,
      rating: input.rating,
      note: input.note ?? null,
      createdAt,
    };
    this.c.write(
      "INSERT INTO ratings (id, session_id, target_type, target_id, rating, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      row.id,
      row.sessionId,
      row.targetType,
      row.targetId,
      row.rating,
      row.note,
      row.createdAt,
    );
    return row;
  }
  byTarget(targetType: string, targetId: string): Rating[] {
    return this.c.db
      .all<Row>("SELECT * FROM ratings WHERE target_type = ? AND target_id = ? ORDER BY created_at ASC", targetType, targetId)
      .map((r) => ({
        id: str(r["id"]),
        sessionId: nstr(r["session_id"]),
        targetType: str(r["target_type"]),
        targetId: str(r["target_id"]),
        rating: num(r["rating"]),
        note: nstr(r["note"]),
        createdAt: str(r["created_at"]),
      }));
  }
}

export interface Check {
  id: string;
  sessionId: string;
  kind: string;
  command: string;
  ok: boolean | null;
  exitCode: number | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  durationMs: number | null;
  outputRef: string | null;
  createdAt: string;
}

class ChecksRepo {
  constructor(private readonly c: Ctx) {}
  start(input: { sessionId: string; kind: string; command: string }): Check {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    this.c.write(
      "INSERT INTO checks (id, session_id, kind, command, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      input.sessionId,
      input.kind,
      input.command,
      createdAt,
    );
    return { id, sessionId: input.sessionId, kind: input.kind, command: input.command, ok: null, exitCode: null, passed: null, failed: null, skipped: null, durationMs: null, outputRef: null, createdAt };
  }
  finish(id: string, result: { ok: boolean; exitCode: number; passed?: number; failed?: number; skipped?: number; durationMs: number; outputRef?: string | null }): void {
    this.c.write(
      "UPDATE checks SET ok = ?, exit_code = ?, passed = ?, failed = ?, skipped = ?, duration_ms = ?, output_ref = ? WHERE id = ?",
      bit(result.ok),
      result.exitCode,
      result.passed ?? null,
      result.failed ?? null,
      result.skipped ?? null,
      result.durationMs,
      result.outputRef ?? null,
      id,
    );
  }
  bySession(sessionId: string): Check[] {
    return this.c.db.all<Row>("SELECT * FROM checks WHERE session_id = ? ORDER BY created_at ASC", sessionId).map((r) => ({
      id: str(r["id"]),
      sessionId: str(r["session_id"]),
      kind: str(r["kind"]),
      command: str(r["command"]),
      ok: r["ok"] == null ? null : bool(r["ok"]),
      exitCode: nnum(r["exit_code"]),
      passed: nnum(r["passed"]),
      failed: nnum(r["failed"]),
      skipped: nnum(r["skipped"]),
      durationMs: nnum(r["duration_ms"]),
      outputRef: nstr(r["output_ref"]),
      createdAt: str(r["created_at"]),
    }));
  }
}

class ProofsRepo {
  constructor(private readonly c: Ctx) {}
  create(input: { sessionId: string; card: unknown }): { id: string; createdAt: string } {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    this.c.write("INSERT INTO proofs (id, session_id, card, created_at) VALUES (?, ?, ?, ?)", id, input.sessionId, JSON.stringify(input.card), createdAt);
    return { id, createdAt };
  }
  bySession(sessionId: string): { id: string; card: unknown; createdAt: string }[] {
    return this.c.db.all<Row>("SELECT * FROM proofs WHERE session_id = ? ORDER BY created_at ASC", sessionId).map((r) => ({
      id: str(r["id"]),
      card: JSON.parse(str(r["card"])) as unknown,
      createdAt: str(r["created_at"]),
    }));
  }
}

export interface TaskListSnapshot {
  id: string;
  sessionId: string;
  items: { id: string; text: string; state: string }[];
  inProgressId: string | null;
  createdAt: string;
}

class TaskListsRepo {
  constructor(private readonly c: Ctx) {}
  append(input: { sessionId: string; items: { id: string; text: string; state: string }[]; inProgressId?: string | null }): TaskListSnapshot {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    const inProgressId = input.inProgressId ?? null;
    this.c.write(
      "INSERT INTO task_lists (id, session_id, items, in_progress_id, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      input.sessionId,
      JSON.stringify(input.items),
      inProgressId,
      createdAt,
    );
    return { id, sessionId: input.sessionId, items: input.items, inProgressId, createdAt };
  }
  latest(sessionId: string): TaskListSnapshot | undefined {
    // `created_at` is millisecond-resolution, so two snapshots in the same millisecond tie; the ULID `id` is
    // monotonic and breaks the tie toward the one written last.
    const r = this.c.db.get<Row>(
      "SELECT * FROM task_lists WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
      sessionId,
    );
    if (!r) return undefined;
    return {
      id: str(r["id"]),
      sessionId: str(r["session_id"]),
      items: JSON.parse(str(r["items"])) as { id: string; text: string; state: string }[],
      inProgressId: nstr(r["in_progress_id"]),
      createdAt: str(r["created_at"]),
    };
  }
}

export interface BackupRecord {
  id: string;
  sessionId: string | null;
  path: string;
  hash: string;
  bytes: number;
  existed: boolean;
  createdAt: string;
}

class BackupsRepo {
  constructor(private readonly c: Ctx) {}
  record(input: { path: string; hash: string; bytes: number; existed: boolean; sessionId?: string | null }): BackupRecord {
    const id = this.c.ulid();
    const createdAt = this.c.now();
    const row: BackupRecord = {
      id,
      sessionId: input.sessionId ?? null,
      path: input.path,
      hash: input.hash,
      bytes: input.bytes,
      existed: input.existed,
      createdAt,
    };
    this.c.write(
      "INSERT INTO backups (id, session_id, path, hash, bytes, existed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      row.id,
      row.sessionId,
      row.path,
      row.hash,
      row.bytes,
      bit(row.existed),
      row.createdAt,
    );
    return row;
  }
  bySession(sessionId: string): BackupRecord[] {
    return this.c.db.all<Row>("SELECT * FROM backups WHERE session_id = ? ORDER BY created_at ASC", sessionId).map(mapBackup);
  }
  byHash(hash: string): BackupRecord[] {
    return this.c.db.all<Row>("SELECT * FROM backups WHERE hash = ? ORDER BY created_at ASC", hash).map(mapBackup);
  }
}

const mapBackup = (r: Row): BackupRecord => ({
  id: str(r["id"]),
  sessionId: nstr(r["session_id"]),
  path: str(r["path"]),
  hash: str(r["hash"]),
  bytes: num(r["bytes"]),
  existed: bool(r["existed"]),
  createdAt: str(r["created_at"]),
});

export interface ToolCall {
  id: string;
  sessionId: string;
  callId: string;
  tool: string;
  status: string;
  modelId: string | null;
  requestedSeq: number | null;
  resultSeq: number | null;
  createdAt: string;
  updatedAt: string;
}

class ToolCallsRepo {
  constructor(private readonly c: Ctx) {}
  create(input: { sessionId: string; callId: string; tool: string; modelId?: string | null; requestedSeq?: number | null }): ToolCall {
    const id = this.c.ulid();
    const now = this.c.now();
    const row: ToolCall = {
      id,
      sessionId: input.sessionId,
      callId: input.callId,
      tool: input.tool,
      status: "requested",
      modelId: input.modelId ?? null,
      requestedSeq: input.requestedSeq ?? null,
      resultSeq: null,
      createdAt: now,
      updatedAt: now,
    };
    this.c.write(
      `INSERT INTO tool_calls (id, session_id, call_id, tool, status, model_id, requested_seq, result_seq, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      row.sessionId,
      row.callId,
      row.tool,
      row.status,
      row.modelId,
      row.requestedSeq,
      row.resultSeq,
      row.createdAt,
      row.updatedAt,
    );
    return row;
  }
  setStatus(sessionId: string, callId: string, status: string, resultSeq?: number): void {
    this.c.write(
      "UPDATE tool_calls SET status = ?, result_seq = COALESCE(?, result_seq), updated_at = ? WHERE session_id = ? AND call_id = ?",
      status,
      resultSeq ?? null,
      this.c.now(),
      sessionId,
      callId,
    );
  }
  get(sessionId: string, callId: string): ToolCall | undefined {
    const r = this.c.db.get<Row>("SELECT * FROM tool_calls WHERE session_id = ? AND call_id = ?", sessionId, callId);
    if (!r) return undefined;
    return {
      id: str(r["id"]),
      sessionId: str(r["session_id"]),
      callId: str(r["call_id"]),
      tool: str(r["tool"]),
      status: str(r["status"]),
      modelId: nstr(r["model_id"]),
      requestedSeq: nnum(r["requested_seq"]),
      resultSeq: nnum(r["result_seq"]),
      createdAt: str(r["created_at"]),
      updatedAt: str(r["updated_at"]),
    };
  }
}

// ─── Aggregate ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface Repositories {
  environments: EnvironmentsRepo;
  sessions: SessionsRepo;
  providers: ProvidersRepo;
  usage: UsageRepo;
  permissionRules: PermissionRulesRepo;
  lessons: LessonsRepo;
  ratings: RatingsRepo;
  checks: ChecksRepo;
  proofs: ProofsRepo;
  taskLists: TaskListsRepo;
  backups: BackupsRepo;
  toolCalls: ToolCallsRepo;
}

/** Build every repository over one database. */
export function createRepositories(
  db: CairnDatabase,
  options: { ulid?: () => string; now?: () => string } = {},
): Repositories {
  const now = options.now ?? (() => new Date().toISOString());
  const c: Ctx = {
    db,
    ulid: options.ulid ?? defaultUlid,
    now,
    write: (sql, ...params) => {
      for (const p of params) assertNoSecret("a domain table", p);
      return db.run(sql, ...params);
    },
  };
  return {
    environments: new EnvironmentsRepo(c),
    sessions: new SessionsRepo(c),
    providers: new ProvidersRepo(c),
    usage: new UsageRepo(c),
    permissionRules: new PermissionRulesRepo(c),
    lessons: new LessonsRepo(c),
    ratings: new RatingsRepo(c),
    checks: new ChecksRepo(c),
    proofs: new ProofsRepo(c),
    taskLists: new TaskListsRepo(c),
    backups: new BackupsRepo(c),
    toolCalls: new ToolCallsRepo(c),
  };
}
