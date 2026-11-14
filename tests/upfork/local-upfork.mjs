// A local UpFork API for Cairn's P9 proofs (never upfork.dev). It plays the two parts a test cannot otherwise play:
// the person's browser on UpFork's consent page (the site sends the consent to the API's /api/v1/oauth/approve with
// the member's site session, and the browser follows the redirect it returns), and the database rows a proof needs
// (a throwaway member, a plan with a small quota, a published bare lesson). Every secret is made here; nothing real.
//
// It needs the API built from UpFork's repository into a folder outside both repositories and running against a
// database of its own (P9 used `upfork_p9`; never Ramin's `upfork`). Settings from the environment:
//   CAIRN_UPFORK_API   the API's address (default http://127.0.0.1:5781)
//   PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE   (default localhost 5433 postgres postgres upfork_p9b; P9 used upfork_p9)
//   PSQL               psql.exe (default PostgreSQL 18 under Program Files)
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";

export const API = (process.env.CAIRN_UPFORK_API ?? "http://127.0.0.1:5781").replace(/\/$/, "");
const PSQL = process.env.PSQL ?? "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe";
const pg = {
  PGHOST: process.env.PGHOST ?? "localhost",
  PGPORT: process.env.PGPORT ?? "5433",
  PGUSER: process.env.PGUSER ?? "postgres",
  PGPASSWORD: process.env.PGPASSWORD ?? "postgres",
  PGDATABASE: process.env.PGDATABASE ?? "upfork_p9b",
};
if (pg.PGDATABASE === "upfork") throw new Error("local-upfork: refusing to touch the database `upfork` (it is Ramin's own). Use a database of your own.");

export function sql(text) {
  try {
    return execFileSync(PSQL, ["-v", "ON_ERROR_STOP=1", "-tA", "-c", text], { env: { ...process.env, ...pg }, encoding: "utf8", stdio: "pipe" }).trim();
  } catch (error) {
    throw new Error(`psql: ${String(error.stderr ?? error.message).trim()}`, { cause: error });
  }
}

export const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
const hashHex = (token) => createHash("sha256").update(token).digest("hex");

/** Is the local API up? */
export async function apiUp() {
  try {
    const r = await fetch(`${API}/api/cairn/v1/config`, { signal: AbortSignal.timeout(3000) });
    return r.status === 200;
  } catch {
    return false;
  }
}

/** A throwaway member with a site session, on a plan whose knowledge quota is `quota` calls a week. */
export function createMember({ quota = 50, tag = randomBytes(4).toString("hex") } = {}) {
  const member = { id: randomUUID(), session: randomBytes(32).toString("base64url"), email: `cairn-p9-${tag}@upfork.test`, plan: `p9${tag}`, tag };
  sql(`begin;
    insert into users (id, email, role, display_name) values (${quote(member.id)}, ${quote(member.email)}, 'customer', 'Cairn P9 ${tag}');
    insert into sessions (user_id, token_hash, expires_at) values (${quote(member.id)}, decode(${quote(hashHex(member.session))}, 'hex'), now() + interval '2 hours');
    insert into cairn_plans (key, name, features, knowledge_quota, knowledge_period) values (${quote(member.plan)}, 'Cairn P9', array['knowledge'], ${Number(quota)}, interval '7 days');
    insert into cairn_entitlements (user_id, plan_key, source, starts_at) values (${quote(member.id)}, ${quote(member.plan)}, 'grant', now() - interval '1 minute');
    commit;`);
  return member;
}

/** Spends the member's knowledge quota (the window's `used` at its limit), so the next metered call is refused. */
export function spendQuota(member) {
  sql(`insert into cairn_quota_windows (user_id, meter, window_start, window_end, used)
       select ${quote(member.id)}, 'knowledge', now(), now() + interval '7 days', knowledge_quota from cairn_plans where key = ${quote(member.plan)}
       on conflict (user_id, meter) do update set used = excluded.used, window_end = excluded.window_end`);
}

/** The member's metered calls and refusals this window, and every MCP call the API recorded for them (tool, outcome). */
export function usage(member) {
  const used = Number(sql(`select coalesce(sum(used), 0) from cairn_quota_windows where user_id = ${quote(member.id)}`) || 0);
  const calls = sql(`select tool || ':' || outcome from mcp_calls where user_id = ${quote(member.id)} order by called_at`)
    .split(/\r?\n/)
    .filter(Boolean);
  // A metered call refused because the quota was spent never reaches the tool: UpFork counts it per day as `refused`.
  const refused = Number(sql(`select coalesce(sum(refused), 0) from cairn_usage_daily where user_id = ${quote(member.id)} and meter = 'knowledge'`) || 0);
  return { used, calls, refused };
}

/**
 * Plays the person's browser: reads the authorize address Cairn opened, sends the consent the site would send for a
 * signed-in member who pressed Allow (or Cancel), and returns the address the browser goes to next (Cairn's loopback
 * or `cairn://`). The caller then loads that address, as the browser would.
 */
export async function consent(authorizeUrl, member, { allow = true } = {}) {
  const u = new URL(authorizeUrl);
  const q = (k) => u.searchParams.get(k);
  const request = {
    responseType: q("response_type"),
    clientId: q("client_id"),
    redirectUri: q("redirect_uri"),
    scope: q("scope"),
    state: q("state"),
    codeChallenge: q("code_challenge"),
    codeChallengeMethod: q("code_challenge_method"),
    resource: q("resource"),
  };
  const r = await fetch(`${API}/api/v1/oauth/${allow ? "approve" : "deny"}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${member.session}`, "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = await r.json().catch(() => null);
  if (!body?.redirect) throw new Error(`consent: no redirect (${r.status} ${JSON.stringify(body)})`);
  return body.redirect;
}

/** Signs a member in as Cairn would, without Cairn: PKCE, the consent, the code traded. Returns the tokens. */
export async function cairnTokens(member) {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const redirect = "http://127.0.0.1:53999/callback";
  const url = `${API}/oauth/authorize?response_type=code&client_id=cairn&redirect_uri=${encodeURIComponent(redirect)}&scope=read%20install%20articles&state=s&code_challenge=${challenge}&code_challenge_method=S256`;
  const code = new URL(await consent(url, member)).searchParams.get("code") ?? "";
  const r = await fetch(`${API}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: "cairn", code, redirect_uri: redirect, code_verifier: verifier }) });
  return r.json();
}

/** One MCP tools/call with a Cairn token; the JSON-RPC answer. */
export async function mcpCall(token, name, args) {
  const r = await fetch(`${API}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const t = await r.text();
  return JSON.parse(t.trimStart().startsWith("{") ? t : (t.split(/\r?\n/).find((l) => l.startsWith("data:")) ?? "data:{}").slice(5));
}

/**
 * A published bare lesson (no product) whose text quotes `errorText`, made through UpFork itself: a member drafts it with
 * `draft_lesson` and publishes it on the site (`/api/v1/account/lesson-drafts/{id}/publish`), as a person would. Kept
 * between runs (UpFork refuses to delete a lesson's author), so it is made once per database. Returns its number.
 */
export async function ensureBareLesson(errorText) {
  const found = sql(`select number from article_lessons where happened like ${quote(`%${errorText}%`)} order by number limit 1`);
  if (found) return found;
  const author = createMember({ quota: 50, tag: `author${randomBytes(3).toString("hex")}` });
  const tok = await cairnTokens(author);
  const d = await mcpCall(tok.access_token, "draft_lesson", {
    title: "The gadget index rejects reticulate with GX-5518 until the index is seeded",
    kind: "tools",
    rule: "If you see GX-5518 from the gadget index, seed it with seed-index first, then run reticulate again.",
    snippet: ["```", "seed-index && reticulate", "```"].join("\n"),
    check: "reticulate prints ready after seed-index",
    applies_to: "other: Cairn P9 local proof fixture",
    assumed: "That reticulate works on an empty index.",
    happened: errorText,
    fix: "Seeded the index first.",
    evidence: "reticulate printed ready.",
    model: "Cairn P9 fixture",
    topic: "testing",
  });
  const id = d?.result?.structuredContent?.id;
  if (!id) throw new Error(`draft_lesson gave no id: ${JSON.stringify(d).slice(0, 300)}`);
  const pub = await fetch(`${API}/api/v1/account/lesson-drafts/${id}/publish`, { method: "POST", headers: { Authorization: `Bearer ${author.session}`, "Content-Type": "application/json" }, body: "{}" });
  if (pub.status !== 200) throw new Error(`publish: ${pub.status} ${(await pub.text()).slice(0, 400)}`);
  return sql(`select number from article_lessons where happened like ${quote(`%${errorText}%`)} order by number limit 1`);
}

/** The member's lesson drafts on UpFork (what Cairn sent with draft_lesson). */
export function draftsOf(member) {
  return sql(`select title from lesson_drafts where author_id = ${quote(member.id)} order by created_at`).split(/\r?\n/).filter(Boolean);
}

/** Removes the member and everything the API wrote for them. */
export function removeMember(member) {
  const id = quote(member.id);
  // A member who published a lesson stays (UpFork keeps a lesson's author, as for `ensureBareLesson`'s): a throwaway
  // row in this proof's own database, signed out (its grants and sessions removed).
  if (sql(`select count(*) from lesson_drafts where author_id = ${id} and lesson_id is not null`) !== "0") {
    sql(`begin; delete from oauth_grants where user_id = ${id}; delete from oauth_codes where user_id = ${id}; delete from sessions where user_id = ${id}; commit;`);
    return;
  }
  sql(`begin;
    delete from cairn_lesson_sharing where user_id = ${id};
    delete from mcp_calls where user_id = ${id};
    delete from lesson_vouches where user_id = ${id};
    delete from lesson_drafts where author_id = ${id};
    delete from search_queries where user_id = ${id};
    delete from cairn_usage_daily where user_id = ${id};
    delete from cairn_quota_windows where user_id = ${id};
    delete from oauth_grants where user_id = ${id};
    delete from oauth_codes where user_id = ${id};
    delete from sessions where user_id = ${id};
    delete from cairn_entitlements where user_id = ${id};
    delete from users where id = ${id};
    delete from cairn_plans where key = ${quote(member.plan)};
    commit;`);
}

// ─── P9b: the lesson intake (U1c) ───────────────────────────────────────────────────────────────────────────────

/** A lesson setting in `site_settings` (`lessons.intake_publish` on/off, `lessons.bare_drafts_per_day`), or removed. */
export function setSiteSetting(key, value) {
  if (value === null) sql(`delete from site_settings where key = ${quote(key)}`);
  else sql(`insert into site_settings (key, value) values (${quote(key)}, ${quote(value)}) on conflict (key) do update set value = excluded.value, updated_at = now()`);
}

/** A Cairn setting (`cairn.mcp_locks`, `cairn.sharing_unlimited`), as an operator would set it; JSON. */
export function setCairnSetting(key, value) {
  sql(`update cairn_settings set value = ${quote(JSON.stringify(value))}::jsonb where key = ${quote(key)}`);
}

/** What UpFork holds of the member's lessons from Cairn, read from its own tables. */
export function intakeRows(member) {
  return sql(`select d.intake_key || '|' || d.state || '|' || coalesce(l.number, '') || '|' || (l.published_in_app_at is not null) || '|' || (l.owner_approved_at is not null) || '|' || coalesce(l.published_app_version, '') || '|' || (l.removed_by_author_at is not null) || '|' || d.title
              from lesson_drafts d left join article_lessons l on l.id = d.lesson_id
              where d.author_id = ${quote(member.id)} and d.source = 'cairn' order by d.created_at`)
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [key, state, number, inApp, ownerApproved, version, takenOff, ...title] = line.split("|");
      return { key, state, number: number || null, publishedInApp: inApp === "true", ownerApproved: ownerApproved === "true", version, takenOff: takenOff === "true", title: title.join("|") };
    });
}

/** The member's sharing row (U1c §3). */
export function sharingRow(member) {
  return sql(`select enabled from cairn_lesson_sharing where user_id = ${quote(member.id)}`) || null;
}
