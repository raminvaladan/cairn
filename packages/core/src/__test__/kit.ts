/**
 * Test kit for the agent loop: a data directory, a provider account on the fake provider (port 7313), the agent, and
 * test-only tools (instant, slow, failing, large output, an in-memory editor). Never part of the build (tsconfig
 * excludes `__test__`): these tools exist only in tests and in the resume proof's host.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { EnvironmentService } from "../environments/service.js";
import { GitService } from "../git/service.js";
import { GitHubService, type GitHubConfig } from "../git/github.js";
import { bundledSkillsDir, SkillService } from "../skills/service.js";
import { UpForkService } from "../upfork/service.js";
import { ArchitectureService } from "../architecture/service.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createLogger } from "@cairn/logging";
import { SecretStore, createAesGcmEncryptor, openAndMigrate, ulid, type OpenedDatabase } from "@cairn/db";
import { MemoryService } from "../memory/service.js";
import { KnowingService } from "../knowing/service.js";
import { TimingService } from "../timing/service.js";
import { HeavyQueue } from "../session/heavy.js";
import { Catalog } from "@cairn/providers";
import { testPassport, type FakeProvider, type FakeScriptInput } from "@cairn/providers/fake";

/** One scripted reply of the fake. */
export type Turn = NonNullable<FakeScriptInput["turns"]>[number];
import { EventPayloads, type ChatMessage, type ModelPassport, type StoredEvent } from "@cairn/protocol";
import { BackgroundProcesses, createDefaultTools, defineTool, type PermissionGate, type Tool } from "@cairn/tools";
import { BackupStore } from "@cairn/db";
import { ProviderService } from "../providers.js";
import { Agent, type AgentLimits, type AgentOptions } from "../session/agent.js";
import type { Connectivity } from "../connectivity.js";

export const KEY = "PLACEHOLDER.p5.loop.key.not.real";
export const allowAll: PermissionGate = { check: () => ({ decision: "allow", by: "mode" }) };

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Test-only tools. `files` is the in-memory project the editor changes. */
export function testTools(files = new Map<string, string>()): Tool<unknown>[] {
  return [
    defineTool({
      name: "echo",
      description: "Returns its text at once.",
      input: z.strictObject({ text: z.string() }),
      kind: "read",
      origin: "file",
      run: (input) => Promise.resolve({ kind: "result", ok: true, output: `echo: ${input.text}` }),
    }),
    defineTool({
      name: "slow",
      description: "Waits, then returns.",
      input: z.strictObject({ ms: z.number().int().nonnegative() }),
      kind: "read",
      origin: "command",
      run: (input, ctx) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve({ kind: "result", ok: true, output: `waited ${input.ms} ms` }), input.ms);
          ctx.signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        }),
    }),
    defineTool({
      name: "fail",
      description: "Always throws.",
      input: z.strictObject({}),
      kind: "read",
      origin: "command",
      run: () => Promise.reject(new Error("the test tool failed on purpose")),
    }),
    defineTool({
      name: "big",
      description: "Returns a long output.",
      input: z.strictObject({ chars: z.number().int().positive(), tag: z.string().optional() }),
      kind: "read",
      origin: "command",
      run: (input) => {
        const line = `${input.tag ?? "line"} lorem ipsum dolor sit amet, consectetur adipiscing elit\n`;
        let out = "";
        let n = 0;
        while (out.length < input.chars) out += `${String(n++).padStart(5, "0")} ${line}`;
        return Promise.resolve({ kind: "result", ok: true, output: out.slice(0, input.chars) });
      },
    }),
    defineTool({
      name: "edit",
      description: "Replaces old with new in a file.",
      input: z.strictObject({ path: z.string(), old: z.string(), new: z.string() }),
      kind: "write",
      origin: "file",
      run: (input) => {
        const before = files.get(input.path) ?? "";
        if (!before.includes(input.old)) return Promise.resolve({ kind: "result", ok: false, output: "old text not found" });
        const after = before.replace(input.old, input.new);
        files.set(input.path, after);
        return Promise.resolve({ kind: "result", ok: true, output: "edited", fileEffects: [{ path: input.path, beforeHash: sha(before), afterHash: sha(after), added: 1, removed: 1 }] });
      },
    }),
    defineTool({
      name: "hang",
      description: "Never returns and ignores cancellation (a stuck tool).",
      input: z.strictObject({}),
      kind: "read",
      origin: "command",
      run: () => new Promise(() => undefined),
    }),
  ];
}

export interface Kit {
  dir: string;
  opened: OpenedDatabase;
  providers: ProviderService;
  agent: Agent;
  accountId: string;
  files: Map<string, string>;
  /** P11: the environment service over the kit's database and secret store (with `environments: true`). */
  environments: EnvironmentService;
  /** Every log line the kit's logger wrote (P11 searches them for a variable's value). */
  logLines: string[];
  /** P12: git and GitHub over the kit's database and secret store (with `github`). */
  git: GitService;
  secrets: SecretStore;
  /** P13: the skills of the kit's data folder (given to the agent with `skills`), and the architecture gate (with `architecture`). */
  skills: SkillService;
  architecture: ArchitectureService;
  /** P9: UpFork inside Cairn over the kit's database and secret store (given to the agent with `upfork`). */
  upfork: UpForkService | undefined;
  /** M1: the memory service over the kit's database and secret store (given to the agent with `memory`). */
  memory: MemoryService;
  /** M2: knowing the project over the kit's database and the memory service's keys (given to the agent with `knowing`). */
  knowing: KnowingService;
  /** SP1: the command times over the kit's database and the memory service's keys (given to the agent with `timing`). */
  timing: TimingService;
  /** SP1: the heavy-job queue (given to the agent with `heavy`). */
  heavy: HeavyQueue;
  /** Another agent over the same database: what a restarted core is. */
  restart(): Agent;
  close(): void;
}

/**
 * L1: a real OpenAI-compatible account instead of the fake (the live suite, `pnpm test:live`): its own base address and
 * key (from the environment, never a file), the models to enable, and the network settings. The passports are the
 * ones Cairn builds from the provider's own model list, as for a person who adds the key.
 */
export interface LiveAccount {
  baseUrl: string;
  apiKey: string;
  label: string;
  modelKeys: string[];
  timeouts: { connectMs: number; firstByteMs: number; idleMs: number; totalMs: number };
  maxAttempts: number;
}

export async function makeKit(fake: FakeProvider | null, o: { live?: LiveAccount; limits?: Partial<AgentLimits>; passport?: Partial<ModelPassport>; models?: string[]; policyText?: string; dir?: string; onRequest?: AgentOptions["onRequest"]; realTools?: boolean; extraTools?: AgentOptions["tools"]; toolOverrides?: AgentOptions["tools"]; shell?: AgentOptions["shell"]; browser?: AgentOptions["browser"]; environments?: boolean; github?: GitHubConfig; skills?: boolean; skillsDir?: string; memory?: boolean; timing?: boolean; machine?: AgentOptions["machine"]; heavy?: boolean; knowing?: boolean | { workerPath?: string }; architecture?: boolean; connectivity?: Connectivity; upfork?: { baseUrl: string; redirect?: "loopback" | "scheme"; onUpForkRequest?: (method: string, tool?: string) => void; timeouts?: { preflightMs: number; errorMs: number; productsMs: number }; route?: (url: string) => Promise<import("@cairn/providers").Route> } } = {}): Promise<Kit> {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "cairn-loop-"));
  const opened = openAndMigrate(join(dir, "cairn.db"));
  const encryptor = createAesGcmEncryptor(randomBytes(32));
  const secrets = new SecretStore(opened.db, encryptor);
  const logLines: string[] = [];
  const log = createLogger({ name: "core", src: "core", echo: (line) => logLines.push(line) });
  const providers = new ProviderService({ opened, secrets: () => secrets, catalog: Catalog.bundled(), systemProxy: async () => ({ kind: "direct" }), log, ...(o.connectivity ? { onCredentialsChanged: (id: string) => o.connectivity!.credentialsChanged(id) } : {}) });
  const live = o.live;
  if (!live && !fake) throw new Error("makeKit needs the fake or a live account");
  const models = live ? live.modelKeys : (o.models ?? ["fake-model"]);
  if (live) providers.setNetwork({ proxy: { mode: "system" }, timeouts: live.timeouts, maxAttempts: live.maxAttempts });
  if (fake && !live) fake.load({ acceptKeys: [KEY], models: models.map((id) => ({ id })) });
  const added = live
    ? await providers.add({ provider: "custom", format: "openai", label: live.label, baseUrl: live.baseUrl, apiKey: live.apiKey })
    : await providers.add({ provider: "custom", format: "openai", label: "Fake", baseUrl: fake!.baseUrl, apiKey: KEY });
  if (!added.ok) throw new Error(`could not add the account: ${added.report.summary}`);
  const accountId = added.account.id;
  if (!live) for (const m of models) opened.repos.providers.updatePassport(accountId, m, testPassport("openai", { modelKey: m, displayName: m, contextWindow: 200_000, maxOutputTokens: 4_096, tier: "strong", ...o.passport }));
  else if (o.passport) for (const m of models) opened.repos.providers.updatePassport(accountId, m, { ...providers.modelFor(accountId, m).passport, ...o.passport });
  providers.setModels(accountId, models);
  // Fast, bounded network settings for tests: short waits, few attempts.
  if (!live) providers.setNetwork({ proxy: { mode: "none" }, timeouts: { connectMs: 2_000, firstByteMs: 10_000, idleMs: 5_000, totalMs: 30_000 }, maxAttempts: 2 });
  const files = new Map<string, string>();
  // The real tools (file + command tools) with the real permission engine (no injected gate) and the P3 backup store,
  // for integration proofs; or the in-memory test tools with an allow-all gate, for the loop proofs.
  const realToolExtras = o.realTools
    ? { tools: [...createDefaultTools({ background: new BackgroundProcesses() }).filter((tool) => !o.toolOverrides?.some((replacement) => replacement.name === tool.name)), ...(o.toolOverrides ?? []), ...(o.extraTools ?? [])], backups: new BackupStore(join(dir, "backups")) }
    : { tools: [...testTools(files), ...(o.extraTools ?? [])], gate: allowAll };
  let agentRef: Agent | undefined;
  const environments = new EnvironmentService({ opened, secrets: () => secrets, dataDir: dir, isRunning: (id) => agentRef?.isRunning(id) ?? false, log });
  const envExtras = o.environments ? { dataDir: dir, variables: (id: string) => environments.variablesFor(id) } : {};
  const git = new GitService({ opened, agent: () => agentRef!, github: new GitHubService({ opened, secrets: () => secrets, log, ...(o.github ? { config: o.github } : {}) }), providers: () => providers, variables: (id) => environments.variablesFor(id), log });
  const gitExtras = o.github ? { git: (sid: string) => git.hostFor(sid), githubAccount: () => git.account() } : {};
  const skillsDir = o.skillsDir ?? bundledSkillsDir();
  const skills = new SkillService({ opened, dataDir: dir, bundledDir: skillsDir, log });
  const architecture = new ArchitectureService({ opened, providers: () => providers, agent: () => agentRef!, bundledDir: () => skillsDir, log });
  const p13Extras = { ...(o.skills ? { skills } : {}), ...(o.architecture ? { architecture: { blocked: (e: string, f: string | undefined) => architecture.blocked(e, f) } } : {}) };
  const upfork = o.upfork
    ? new UpForkService({ opened, secrets: () => secrets, network: () => providers.network(), systemProxy: async () => ({ kind: "direct" }), log, appVersion: "0.1.0", baseUrl: o.upfork.baseUrl, background: false, ...(o.upfork.redirect ? { redirect: o.upfork.redirect } : {}), ...(o.upfork.onUpForkRequest ? { onUpForkRequest: o.upfork.onUpForkRequest } : {}), ...(o.upfork.timeouts ? { timeouts: o.upfork.timeouts } : {}), ...(o.upfork.route ? { route: o.upfork.route } : {}), ...(o.connectivity ? { onCredentialsChanged: (id: string) => o.connectivity!.credentialsChanged(id) } : {}) })
    : undefined;
  const knowledgeExtras = upfork ? { knowledge: { preflight: upfork.knowledge.preflight.bind(upfork.knowledge), searchError: upfork.knowledge.searchError.bind(upfork.knowledge), products: upfork.knowledge.products.bind(upfork.knowledge), modelTools: (env: string | undefined) => upfork.modelTools(env), upforkOpen: (env: string | undefined) => upfork.knowledge.toolsOpen(env), ready: (env: string | undefined) => upfork.ready(env), mcpStatus: upfork.mcpStatus.bind(upfork), lessonsEnabled: (env: string | undefined) => upfork.knowledge.lessonsEnabled(env) } } : {};
  const memory = new MemoryService({ opened, secrets: () => secrets, encryptor: () => encryptor, log, ulid, isBusy: () => agentRef?.busy ?? false });
  const memoryExtras = o.memory ? { memory } : {};
  const knowing = new KnowingService({ opened, memory: () => memory, encryptor: () => encryptor, log, ...(typeof o.knowing === "object" && o.knowing.workerPath ? { workerPath: o.knowing.workerPath } : {}) });
  const knowingExtras = o.knowing ? { knowing } : {};
  const timing = new TimingService({ opened, encryptor: () => encryptor, mac: () => { const st = memory.store(); return (v: string) => st.mac(v); }, log });
  const timingExtras = o.timing ? { timing } : {};
  const heavy = new HeavyQueue();
  const make = (): Agent => (agentRef = new Agent({ opened, providers, log, os: "Windows", ...knowledgeExtras, ...memoryExtras, ...knowingExtras, ...timingExtras, ...(o.machine ? { machine: o.machine } : {}), ...(o.heavy ? { heavy } : {}), ...realToolExtras, ...envExtras, ...gitExtras, ...p13Extras, ...(o.shell ? { shell: o.shell } : {}), ...(o.browser ? { browser: o.browser } : {}), ...(o.limits ? { limits: o.limits } : {}), ...(o.policyText !== undefined ? { policyText: o.policyText } : {}), ...(o.onRequest ? { onRequest: o.onRequest } : {}), ...(o.connectivity ? { connectivity: o.connectivity } : {}) }));
  return {
    dir,
    opened,
    providers,
    agent: make(),
    accountId,
    files,
    environments,
    git,
    secrets,
    skills,
    architecture,
    upfork,
    memory,
    knowing,
    timing,
    heavy,
    logLines,
    restart: make,
    close: () => {
      upfork?.close();
      knowing.close();
      opened.db.close();
      if (!o.dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

let callNo = 0;
/** A scripted model reply that calls tools. */
export const calls = (...list: { name: string; args: unknown; id?: string }[]): Turn => ({
  reply: { kind: "tool_calls" as const, calls: list.map((c) => ({ name: c.name, arguments: typeof c.args === "string" ? c.args : JSON.stringify(c.args), id: c.id ?? `call_${++callNo}` })) },
});
export const say = (text: string): Turn => ({ reply: { kind: "text" as const, text } });
/**
 * SP2: a scripted model sets the task's acceptance criteria before its first change where checks define done (the
 * gate refuses the change otherwise). One criterion tied to a confirmed check, the plain case of a task whose own
 * test already exists.
 */
export const contract = (text = "The project's tests pass after the change", check: "test" | "typecheck" | "lint" | "build" = "test"): Turn => calls({ name: "criteria", args: { criteria: [{ text, check }] } });
export const resetCallIds = (): void => {
  callNo = 0;
};

/**
 * Q1: `ask_user`'s arguments in the card shape the app enforces (item 32.2): one sentence, 2 to 4 options each with its
 * consequence, the recommended one (the first by default) with a reason. `reversible: false` by default, so the card
 * stops the work as a question did before Q1 (a choice that can be undone would become an assumption).
 */
export function askArgs(question: string, labels: readonly string[] = ["Yes", "No"], o: { title?: string; recommended?: string; reason?: string; reversible?: boolean; blocks?: string[]; more?: { question: string; labels: readonly string[]; reversible?: boolean }[] } = {}): Record<string, unknown> {
  const q = (text: string, ls: readonly string[], reversible: boolean, rec?: string) => ({
    question: text,
    options: ls.map((label) => ({ label, consequence: `Cairn goes on with ${label.toLowerCase()}.` })),
    recommended: rec ?? ls[0]!,
    reason: o.reason ?? "It is the smaller change.",
    reversible,
  });
  return {
    title: o.title ?? "A decision",
    questions: [q(question, labels, o.reversible ?? false, o.recommended), ...(o.more ?? []).map((m) => q(m.question, m.labels, m.reversible ?? false))],
    ...(o.blocks ? { blocks: o.blocks } : {}),
  };
}
export const ask = (question: string, labels?: readonly string[], o?: Parameters<typeof askArgs>[2], id?: string): Turn => calls({ name: "ask_user", args: askArgs(question, labels, o), ...(id ? { id } : {}) });

/** The chat request bodies the fake received since its last load, parsed (OpenAI format). */
export function bodies(fake: FakeProvider): { model: string; messages: { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string }[] }[] {
  return fake.requests.filter((r) => r.path.endsWith("/chat/completions")).map((r) => JSON.parse(r.body) as never);
}

/**
 * A conversation a provider would accept: starts with the person, every tool call is answered by a result before the
 * next model message, and no result answers a call that was not made.
 */
export function assertValidConversation(messages: readonly ChatMessage[]): void {
  if (messages[0]?.role !== "user") throw new Error("the conversation does not start with the person");
  let open = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant") {
      if (open.size > 0) throw new Error(`model message before results of ${[...open].join(", ")}`);
      open = new Set(m.content.filter((p) => p.type === "tool_call").map((p) => (p as { id: string }).id));
    } else {
      for (const p of m.content) {
        if (p.type !== "tool_result") continue;
        if (!open.delete(p.toolCallId)) throw new Error(`a result for ${p.toolCallId}, which was not called or was answered twice`);
      }
    }
  }
}

export function types(events: readonly StoredEvent[]): string[] {
  return events.map((e) => e.type);
}

/** Every stored event parses against the catalogue (envelope and payload). */
export function allValid(events: readonly StoredEvent[]): boolean {
  return events.every((e) => EventPayloads[e.type].safeParse(e.payload).success);
}
