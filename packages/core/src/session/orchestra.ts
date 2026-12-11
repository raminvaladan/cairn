/**
 * Orchestration (brief §10, P14): a strong model leads; cheaper models do the pieces, each in a fresh child session with
 * a written brief. What code decides here, never the model (brief §5.2):
 *
 * - **Whether it is offered.** Only a strong or frontier leader, only when a cheaper model that uses tools and has a
 *   known price is set up, never inside a worker (a worker does not start workers), never with the setting on Never.
 * - **The forecast** of the three ways before work starts — the strong model alone, one cheaper model for the whole
 *   task, the orchestra — from the size of the conversation, the files each part names, the models' prices and stated
 *   assumptions. It says plainly when the orchestra is not cheaper: the leader's own calls cost, and every worker reads
 *   Cairn's instructions and its files again in its fresh context.
 * - **A worker's result**, judged by the checks that ran (the worker's proof card, or the checks Cairn runs itself when
 *   the worker has none), never by its report. What the worker said is kept only to show when it was wrong.
 *
 * Every number here is an estimate and is labelled so; the task's result puts the real cost beside it (§4.4).
 */
import type { CheckKind, EventPayload, ModelPassport, OrchestraSetting, StoredEvent } from "@cairn/protocol";
import { z } from "zod";
import { defineTool } from "@cairn/tools";

export const ORCHESTRA_KEY = "orchestra.mode";
export const DEFAULT_ORCHESTRA: OrchestraSetting = "ask";
export const SPLIT_TASK = "split_task";
export const SPAWN_WORKER = "spawn_worker";
export const ORCHESTRA_TOOLS = new Set([SPLIT_TASK, SPAWN_WORKER]);

/** The three choices, in the order the offer shows them. */
export const CHOICES = ["alone", "cheap", "orchestra"] as const;
export type Choice = (typeof CHOICES)[number];

/** The words of each choice, as the offer and the model see them. */
export const CHOICE_WORDS: Record<Choice, string> = {
  alone: "The strong model alone",
  cheap: "One cheaper model for the whole task",
  orchestra: "The orchestra: the strong model leads, cheaper workers do the parts",
};

// ─── The tools the leader sees ─────────────────────────────────────────────────────────────────────────────────

const Part = z.strictObject({
  title: z.string().trim().min(1).max(200).describe("A short name for this part, e.g. 'Add the price formatter'."),
  brief: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .describe("Everything a worker needs to do this part alone: what to change, in which files, and how to know it is done. The worker sees nothing else."),
  folder: z.string().trim().min(1).max(4096).optional().describe("Only when this part belongs in another project folder: its full path. Leave out to work in this project."),
  files: z.array(z.string().trim().min(1).max(4096)).max(32).optional().describe("Files this part will read or change, relative to its folder."),
});

/**
 * `split_task`: the leader describes the parts; Cairn forecasts the three ways and the person chooses (or, on
 * Automatic, Cairn does). The loop answers this tool itself; `run` is never reached.
 */
export const splitTaskTool = defineTool({
  name: SPLIT_TASK,
  description:
    "Use this once, before starting, when the task has two or more parts that could be done separately. Describe each part with a written brief. " +
    "Cairn then shows the person three ways to do the task, with cost forecasts: you alone, one cheaper model for all of it, or you leading cheaper workers (spawn_worker). " +
    "The answer says which way was chosen. Follow it.",
  input: z.strictObject({ parts: z.array(Part).min(2).max(12), reason: z.string().trim().max(2000).optional().describe("Why the task splits this way, in one sentence.") }),
  kind: "loop",
  origin: "app",
  run: () => Promise.resolve({ kind: "result", ok: false, output: "split_task is answered by Cairn itself." }),
});

/**
 * `spawn_worker`: one part to a cheaper worker in a fresh child session. The result is the worker's checks as they
 * ran, never its own words. The loop answers this tool itself; `run` is never reached.
 */
export const spawnWorkerTool = defineTool({
  name: SPAWN_WORKER,
  description:
    "Give one part of the task to a cheaper worker, after split_task chose the orchestra. The worker starts with a fresh context: it sees only your brief, so write everything it needs. " +
    "It works in the same permission mode as you, with the same guards. When it ends, Cairn runs the checks that define done and tells you whether they passed. " +
    "Trust that result, not the worker's own words. If a worker's checks fail, give the part to a worker again with a better brief, or do it yourself.",
  input: z.strictObject({
    title: z.string().trim().min(1).max(200).describe("The part's short name, as in split_task."),
    brief: z.string().trim().min(1).max(20_000).describe("The written brief: what to change, where, and how to know it is done."),
    folder: z.string().trim().min(1).max(4096).optional().describe("Only for a part that belongs in another project folder: its full path, as given in split_task."),
  }),
  kind: "loop",
  origin: "app",
  run: () => Promise.resolve({ kind: "result", ok: false, output: "spawn_worker is answered by Cairn itself." }),
});

// ─── Which models ──────────────────────────────────────────────────────────────────────────────────────────────

export interface Priced {
  id: string;
  displayName: string;
  modelKey: string;
  providerAccountId: string;
  passport: ModelPassport;
}

const RANK: Record<ModelPassport["tier"], number> = { frontier: 3, strong: 2, fast: 1, unknown: 0 };

/** Price of a million tokens in and a million out: one number to order models by. */
export function priceOf(p: ModelPassport): number | undefined {
  return p.prices ? p.prices.inputPerMTok + p.prices.outputPerMTok : undefined;
}

/** A leader must be a strong model (brief §10): a fast or unknown model is not offered the orchestra. */
export function canLead(p: ModelPassport): boolean {
  return p.tier === "strong" || p.tier === "frontier";
}

/**
 * The worker model for a leader: the cheapest enabled model that can take work and costs no more than the leader; among
 * equal prices the higher tier. Undefined only when the worker would be other than the leader and there is nothing to
 * give work to.
 *
 * Ramin, 2026-12-08 (0.1.6): two rules here each stopped his own machine from ever orchestrating, and every task he
 * approved as orchestra work was done by the leader alone:
 *
 * - Tool support that Cairn has not proved yet is not a refusal. His provider's list marks 534 of 581 enabled models
 *   "unknown", so requiring `tools.supported === "yes"` left no candidate at all. A worker runs with tools whatever a
 *   passport says, and its work is judged by the checks that ran (D-P14-03). A passport that says "no" is still left out.
 * - A free leader (priced 0) has nothing cheaper to give work to, so "cheaper than the leader" emptied the orchestra.
 *   His words: "when the model is free, the workers must be that same model" — so a free leader's workers are itself.
 *   Nothing is paid for them, whatever other models say their price is, and the quality is the one the person chose.
 *   A paid leader's worker may cost its price or less, and the offer still says honestly whether the orchestra comes out
 *   cheaper (D-P14-04).
 *
 * An untiered model is still refused: Cairn cannot judge its quality against the leader's.
 */
export function workerModel(leader: Priced, enabled: readonly Priced[]): Priced | undefined {
  const lead = priceOf(leader.passport);
  if (lead === undefined) return undefined;
  // A free leader's worker is the same model: nothing can cost less than nothing.
  if (lead === 0) return leader;
  const eligible = enabled.filter((m) => m.id !== leader.id && m.passport.tools.supported !== "no" && m.passport.tier !== "unknown" && (priceOf(m.passport) ?? Infinity) <= lead);
  eligible.sort((a, b) => priceOf(a.passport)! - priceOf(b.passport)! || RANK[b.passport.tier] - RANK[a.passport.tier] || a.displayName.localeCompare(b.displayName));
  return eligible[0];
}

/**
 * The second model for the architecture challenge (Ramin, D-P14-02): a different model attacks the preferred option.
 * The strongest enabled model that is not the writer (another model key), preferring another provider account, then
 * the name. Undefined when only one model is set up: the same model does both, and the card says so.
 */
export function secondModel(writer: Priced, enabled: readonly Priced[]): Priced | undefined {
  const key = writer.modelKey.toLowerCase();
  const others = enabled.filter((m) => m.id !== writer.id && m.modelKey.toLowerCase() !== key);
  others.sort(
    (a, b) =>
      RANK[b.passport.tier] - RANK[a.passport.tier] ||
      Number(b.providerAccountId !== writer.providerAccountId) - Number(a.providerAccountId !== writer.providerAccountId) ||
      a.displayName.localeCompare(b.displayName),
  );
  return others[0];
}

// ─── The forecast ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The stated assumptions behind every forecast (D-P14-04). They are not measured truths: the result of each orchestrated
 * task sets the real cost beside the forecast, so they can be corrected from evidence.
 */
export const FORECAST = {
  /** Model calls a part takes: read, change, check, finish. */
  callsPerPart: 4,
  /** Tokens a model writes per call (its words and tool arguments) and that come back as tool results. */
  tokensPerCall: 350,
  /** A part that names no files is assumed to read this many tokens of them. */
  defaultReadTokens: 1_500,
  /** A worker's result as the leader reads it. */
  resultTokens: 300,
  /** What the leader writes per call while it leads (short: a brief is counted as its own tokens). */
  leaderTokensPerCall: 150,
} as const;

export interface ForecastPart {
  title: string;
  /** Tokens of the part's brief. */
  briefTokens: number;
  /** Tokens of the files the part names, as read from disk (characters / 4), or the default when none are named. */
  readTokens: number;
}

export interface ForecastInput {
  parts: readonly ForecastPart[];
  /** The leader's next request now: the conversation so far with Cairn's instructions and tools. */
  leaderContextTokens: number;
  /** Cairn's instructions and tool definitions alone, for the leader and for a worker (read from the provider's cache). */
  leaderFixedTokens: number;
  workerFixedTokens: number;
  leader: ModelPassport;
  worker: ModelPassport;
  /**
   * The share of input this session's requests have read from the provider's cache so far (0 to 1), from its own
   * `usage.recorded`; absent when it has none yet, and the prefix cache Cairn lays requests out for is assumed.
   */
  cacheRate?: number | undefined;
}

export type Offer = Pick<EventPayload<"orchestra.offered">, "options" | "currency" | "cheaper" | "recommended" | "basis">;

interface Tokens {
  fresh: number;
  cached: number;
  out: number;
  calls: number;
}

function cost(t: Tokens, p: ModelPassport, cacheRate = 1): number | null {
  if (!p.prices) return null;
  // Tokens that could come from the cache are paid at the cached price only as often as the cache really hits.
  const hit = t.cached * Math.min(1, Math.max(0, cacheRate));
  const amount = ((t.fresh + t.cached - hit) * p.prices.inputPerMTok + hit * p.prices.cachedInputPerMTok + t.out * p.prices.outputPerMTok) / 1_000_000;
  return Math.round(amount * 1_000_000) / 1_000_000;
}

const add = (a: Tokens, b: Tokens): Tokens => ({ fresh: a.fresh + b.fresh, cached: a.cached + b.cached, out: a.out + b.out, calls: a.calls + b.calls });

/*
 * The cache, as Cairn's requests really meet it: each request repeats the previous one's bytes and adds to the end
 * (layout.ts), so what was sent before is read from the provider's prompt cache (Anthropic's automatic breakpoint,
 * OpenAI's prefix cache) at the cached price, and only what is new is paid in full. A worker's first call writes its
 * fixed prefix to the cache once for all workers (the prefix is the same bytes for each); its brief is new to it.
 */

/** One model doing every part in the conversation it already has: every call re-reads the context (cached) and adds to it. */
export function oneModel(i: ForecastInput): Tokens {
  const k = FORECAST.callsPerPart;
  const o = FORECAST.tokensPerCall;
  let context = i.leaderContextTokens;
  let cached = 0;
  let fresh = 0;
  for (const p of i.parts) {
    const step = (p.readTokens + k * o) / k;
    for (let c = 0; c < k; c++) {
      cached += context;
      fresh += step;
      context += step;
    }
  }
  const calls = k * i.parts.length;
  return { fresh: Math.round(fresh), cached: Math.round(cached), out: calls * o, calls };
}

/** The leader's own calls while it leads: one per worker (its result comes back) and one to finish. */
export function leading(i: ForecastInput): Tokens {
  const n = i.parts.length + 1;
  let context = i.leaderContextTokens;
  let cached = 0;
  let fresh = 0;
  for (let j = 0; j < n; j++) {
    cached += context;
    fresh += FORECAST.resultTokens;
    context += FORECAST.resultTokens + FORECAST.leaderTokensPerCall;
  }
  const briefs = i.parts.reduce((s, p) => s + p.briefTokens, 0);
  return { fresh: Math.round(fresh), cached: Math.round(cached), out: n * FORECAST.leaderTokensPerCall + briefs, calls: n };
}

/** One worker in its fresh context: Cairn's instructions (written to the cache by the first worker), its brief, its files read again. */
export function working(i: ForecastInput, p: ForecastPart, first: boolean): Tokens {
  const k = FORECAST.callsPerPart;
  const o = FORECAST.tokensPerCall;
  const step = (p.readTokens + k * o) / k;
  let context = i.workerFixedTokens + p.briefTokens;
  let cached = first ? 0 : i.workerFixedTokens;
  let fresh = (first ? i.workerFixedTokens : 0) + p.briefTokens + step;
  for (let c = 1; c < k; c++) {
    context += step;
    cached += context;
    fresh += step;
  }
  return { fresh: Math.round(fresh), cached: Math.round(cached), out: k * o, calls: k };
}

const money = (n: number | null): string => (n === null ? "an unknown amount" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

/** The three forecasts, which way is cheaper, the recommendation and the words that say so (brief §10). */
export function forecastOffer(i: ForecastInput): Offer {
  const alone = oneModel(i);
  const cheapT = oneModel(i);
  const lead = leading(i);
  const workers = i.parts.map((p, n) => working(i, p, n === 0)).reduce(add, { fresh: 0, cached: 0, out: 0, calls: 0 });
  const rate = i.cacheRate;
  const aloneCost = cost(alone, i.leader, rate);
  const cheapCost = cost(cheapT, i.worker, rate);
  const leadCost = cost(lead, i.leader, rate);
  const workerCost = cost(workers, i.worker, rate);
  const orchestraCost = leadCost === null || workerCost === null ? null : Math.round((leadCost + workerCost) * 1_000_000) / 1_000_000;
  const cheaper = aloneCost !== null && orchestraCost !== null && orchestraCost < aloneCost;
  const orchTokens = add(lead, workers);
  const orchestraNote = cheaper
    ? `Forecast ${money(orchestraCost)} against ${money(aloneCost)} for the strong model alone: the leader's calls ${money(leadCost)}, the ${i.parts.length} workers ${money(workerCost)}. The leader judges each part by its checks.`
    : orchestraCost === null || aloneCost === null
      ? "A model's price is not known, so Cairn cannot say whether the orchestra is cheaper."
      : `Not cheaper here: ${money(orchestraCost)} against ${money(aloneCost)} for the strong model alone. The leader's own calls cost ${money(leadCost)}, and each worker reads Cairn's instructions and its files again in a fresh context (${money(workerCost)} together).`;
  return {
    currency: i.leader.prices?.currency ?? "USD",
    cheaper,
    // Quality first (Ramin, D-P13-05): one cheaper model for everything is never recommended; the orchestra only when it is cheaper.
    recommended: cheaper ? "orchestra" : "alone",
    options: [
      { choice: "alone", cost: aloneCost, tokensIn: alone.fresh + alone.cached, tokensOut: alone.out, calls: alone.calls, note: `${money(aloneCost)}: the strong model does every part in this conversation, which it re-reads on each call.` },
      { choice: "cheap", cost: cheapCost, tokensIn: cheapT.fresh + cheapT.cached, tokensOut: cheapT.out, calls: cheapT.calls, note: `${money(cheapCost)}: the cheapest, but one cheaper model does all of it and only the checks guard its quality. It may need more rounds than shown.` },
      { choice: "orchestra", cost: orchestraCost, tokensIn: orchTokens.fresh + orchTokens.cached, tokensOut: orchTokens.out, calls: orchTokens.calls, note: orchestraNote },
    ],
    basis:
      `An estimate, not a quote. From ${i.parts.length} parts, the files they name (about ${i.parts.reduce((s, p) => s + p.readTokens, 0).toLocaleString("en-US")} tokens), ` +
      `the conversation so far (about ${i.leaderContextTokens.toLocaleString("en-US")} tokens) and the models' prices, assuming about ${FORECAST.callsPerPart} model calls a part. ` +
      (rate === undefined
        ? "What was sent before is assumed to be read from the provider's cache (no request of this session has said yet). "
        : `What was sent before is read from the cache as often as it was in this session so far (${Math.round(rate * 100)}% of input). `) +
      "The task's result shows the real cost beside it.",
  };
}

// ─── What a worker is told, and what its words claim ───────────────────────────────────────────────────────────

/** The first message of a worker's session: its brief, under a header saying what it is and how it is judged. */
export function workerMessage(o: { title: string; brief: string; leaderTitle: string }): string {
  return [
    `You are a worker on one part of a larger task ("${o.leaderTitle.slice(0, 200)}"), led by another model. Your part: ${o.title}.`,
    "Do only this part. When it is done, stop and say what you changed. Cairn then runs the project's checks; your work is judged by them, not by what you say.",
    "",
    "The brief:",
    o.brief,
  ].join("\n");
}

const SUCCESS = /\b(done|complete[sd]?|finished|fixed|implemented|works|working|pass(?:es|ed|ing)?|succeed(?:s|ed)?|success(?:ful(?:ly)?)?|all good|ready)\b/i;
const FAILURE = /\b(fail(?:s|ed|ing|ure)?|could ?n[o']t|cannot|can't|unable|stuck|not (?:done|finished|working)|gave up|error)\b/i;

/** Whether a worker's last words claim success. Only shown beside the verdict; never used to decide it. */
export function claimsSuccess(text: string | undefined): boolean {
  if (!text) return false;
  return SUCCESS.test(text) && !FAILURE.test(text);
}

export interface ModelCost {
  modelId: string;
  cost: number;
  tokensIn: number;
  tokensOut: number;
  requests: number;
  priced: boolean;
}

/** Real cost by model from `usage.recorded` events (a session's own requests), in the order models first appear. */
export function costByModel(events: readonly StoredEvent[], fromSeq = 0): ModelCost[] {
  const by = new Map<string, ModelCost>();
  for (const e of events) {
    if (e.seq < fromSeq || e.type !== "usage.recorded") continue;
    const m = by.get(e.payload.modelId) ?? { modelId: e.payload.modelId, cost: 0, tokensIn: 0, tokensOut: 0, requests: 0, priced: true };
    m.cost = Math.round((m.cost + e.payload.cost) * 1_000_000) / 1_000_000;
    m.tokensIn += e.payload.tokensIn;
    m.tokensOut += e.payload.tokensOut;
    m.requests += 1;
    if (e.payload.currency === "unpriced") m.priced = false;
    by.set(e.payload.modelId, m);
  }
  return [...by.values()];
}

/** Adds cost lists together by model. */
export function mergeCosts(lists: readonly (readonly ModelCost[])[]): ModelCost[] {
  const by = new Map<string, ModelCost>();
  for (const list of lists)
    for (const c of list) {
      const m = by.get(c.modelId) ?? { modelId: c.modelId, cost: 0, tokensIn: 0, tokensOut: 0, requests: 0, priced: true };
      m.cost = Math.round((m.cost + c.cost) * 1_000_000) / 1_000_000;
      m.tokensIn += c.tokensIn;
      m.tokensOut += c.tokensOut;
      m.requests += c.requests;
      m.priced &&= c.priced;
      by.set(c.modelId, m);
    }
  return [...by.values()];
}

/** The checks of a card in one line, for the leader and the timeline: "test: 4 passed, 1 failed (exit 1)". */
export function checksLine(card: EventPayload<"proof.card"> | undefined): string {
  if (!card) return "No checks ran.";
  if (card.checks.length === 0) return "No check defines done for this project.";
  return card.checks
    .map((c) => {
      if (c.result === "not_run") return `${c.kind}: not run`;
      if (c.result === "stopped") return `${c.kind}: stopped`;
      const unit = c.unit ?? "tests";
      const counts = c.countsFound === false ? (c.result.ok ? "passed" : "failed") : `${c.result.passed} ${unit === "tests" ? "passed" : unit}, ${c.result.failed} failed`;
      return `${c.kind}: ${counts}${c.exitCode !== undefined ? ` (exit ${c.exitCode})` : ""}`;
    })
    .join("; ");
}

/** Whether a check kind list is the same (for a signature of failing workers). */
export function kinds(list: readonly CheckKind[]): string {
  return [...list].sort().join(",");
}
