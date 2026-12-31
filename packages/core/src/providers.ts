/**
 * The core's provider service (brief §4): provider accounts and their keys, network settings, the connection test,
 * adding a key with model discovery and the capability probe, and model calls with cost accounting.
 *
 * Where a key is: encrypted in the `secrets` table (D-P3-10), decrypted in memory only to build a request's header,
 * and sent only to that account's own base address (brief §4.3). It is never logged (the logger also redacts by
 * shape), never written to a domain table (the write guard refuses it), never put in a reply to main, and never in
 * an event. The renderer can ask whether a key exists and which models it unlocked — not what it is.
 */
import { randomUUID } from "node:crypto";
import type { Logger } from "@cairn/logging";
import {
  ReasoningChoice,
  ModelPassport as ModelPassportSchema,
  NetworkSettings,
  type AccountView,
  type AddAccountInput,
  type AddAccountOutcome,
  type ChatRequest,
  type ConnectionReport,
  type ModelPassport,
  type ModelView,
} from "@cairn/protocol";
import { SettingsService, type Model, type OpenedDatabase, type ProviderAccount, type SecretStore } from "@cairn/db";
import {
  DEFAULT_NETWORK,
  adapterFor,
  applyProvisionalTier,
  costOf,
  discoverModels,
  currentModelList,
  listedContext,
  sarvamPolicy,
  sarvamPassport,
  type ListedModel,
  probeCapabilities,
  resolveRoute,
  runChat,
  testConnection,
  type AttemptRecord,
  type Catalog,
  type Endpoint,
  type Route,
  type StreamEvent,
  type SystemProxyResolver,
} from "@cairn/providers";

export const NETWORK_KEY = "network.settings";
/** Marks a usage row whose model has no known price: its cost is unknown, not zero (brief §4.4). */
export const UNPRICED = "unpriced";

export interface ProviderServiceOptions {
  opened: OpenedDatabase;
  /** The secret store, or a throw when secure storage is locked (no master key yet). */
  secrets: () => SecretStore;
  catalog: Catalog;
  systemProxy: SystemProxyResolver;
  log: Logger;
  /** P14b: told when an account's key is entered again, so sessions waiting for a sign-in go on. */
  onCredentialsChanged?: (accountId: string) => void;
}

/** The name a key is stored under: random, so it says nothing, and recorded on the account as `secret_ref`. */
const newSecretName = (): string => `provider.${randomUUID()}.apiKey`;
const secretName = (account: ProviderAccount): string => account.secretRef ?? "";

export class ProviderService {
  #contextRefreshes = new Map<string, { started: number; pending: boolean; work: Promise<void> }>();

  constructor(private readonly o: ProviderServiceOptions) {}

  private get repos() {
    return this.o.opened.repos;
  }

  network(): NetworkSettings {
    const stored = NetworkSettings.safeParse(new SettingsService(this.o.opened.db).get(NETWORK_KEY));
    if (!stored.success) return DEFAULT_NETWORK;
    // Four was the legacy default, not a desktop choice; migrate it without changing other saved settings.
    return stored.data.maxAttempts === 4 ? { ...stored.data, maxAttempts: DEFAULT_NETWORK.maxAttempts } : stored.data;
  }

  setNetwork(settings: NetworkSettings): NetworkSettings {
    new SettingsService(this.o.opened.db).set(NETWORK_KEY, settings);
    this.o.log.info("network settings stored", { proxy: settings.proxy.mode, timeouts: settings.timeouts, maxAttempts: settings.maxAttempts });
    return this.network();
  }

  list(): AccountView[] {
    let secrets: SecretStore | undefined;
    try {
      secrets = this.o.secrets();
    } catch {
      secrets = undefined;
    }
    return this.repos.providers.accounts().map((a) => this.view(a, a.secretRef !== null && (secrets?.has(secretName(a)) ?? false)));
  }

  async listWithCurrentContext(): Promise<AccountView[]> {
    await Promise.all(this.list().filter((account) => account.hasKey && account.models.length > 0)
      .map((account) => this.refreshModelContexts(account.id)));
    return this.list();
  }

  private refreshModelContexts(accountId: string, force = false): Promise<void> {
    const now = Date.now();
    const previous = this.#contextRefreshes.get(accountId);
    if (previous && (previous.pending || (!force && now - previous.started < 5 * 60_000))) return previous.work;
    const refresh = {
      started: now,
      pending: true,
      work: this.loadModelContexts(accountId).finally(() => { refresh.pending = false; }),
    };
    this.#contextRefreshes.set(accountId, refresh);
    return refresh.work;
  }

  private async loadModelContexts(accountId: string): Promise<void> {
    const listed = await this.currentModelList(accountId, AbortSignal.timeout(8_000));
    if (!listed) return;
    const account = this.repos.providers.getAccount(accountId);
    this.o.opened.db.transaction(() => {
      for (const row of this.repos.providers.models(accountId)) {
        const model = listed.get(row.modelKey);
        const parsed = ModelPassportSchema.safeParse(row.passport);
        if (!model || !parsed.success) continue;
        const context = listedContext(model);
        const saved = parsed.data;
        const keepContext = context.contextWindowSource === "default" && saved.contextWindowSource === "provider";
        const output = model.maxOutputTokens;
        const updateOutput = policyFor(account, row.modelKey)?.chat
          && row.modelKey === "glm5.3" && output !== undefined && output > 0 && Number.isSafeInteger(output)
          && (saved.maxOutputTokens !== output || saved.maxOutputTokensSource !== "provider");
        if (!updateOutput && (keepContext || (context.contextWindow === saved.contextWindow && context.contextWindowSource === saved.contextWindowSource))) continue;
        this.repos.providers.updatePassport(accountId, row.modelKey, {
          ...saved, ...(keepContext ? {} : context),
          ...(updateOutput ? { maxOutputTokens: output, maxOutputTokensSource: "provider" } : {}),
        });
      }
    });
  }

  private view(account: ProviderAccount, hasKey: boolean): AccountView {
    return {
      id: account.id,
      provider: account.provider,
      format: account.format === "anthropic" ? "anthropic" : "openai",
      label: account.label,
      baseUrl: account.baseUrl ?? "",
      hasKey,
      models: this.repos.providers.models(account.id)
        .filter(m => policyFor(account, m.modelKey)?.chat !== false)
        .map(m => modelView(m, account, new SettingsService(this.o.opened.db))),
    };
  }

  /** Validates the key, discovers its models and, only when it works, stores the account and the key. */
  async add(input: AddAccountInput, signal?: AbortSignal): Promise<AddAccountOutcome> {
    const baseUrl = (input.baseUrl.trim() || this.o.catalog.provider(input.provider)?.defaultBaseUrl || "").replace(/\/+$/, "");
    if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) {
      return { ok: false, report: { ok: false, summary: "Enter the provider's base address, starting with https://.", steps: [] } };
    }
    const settings = this.network();
    const adapter = adapterFor(input.format);
    const endpoint: Endpoint = { baseUrl, apiKey: input.apiKey };
    const route = await resolveRoute(baseUrl, settings.proxy, this.o.systemProxy);
    const host = new URL(baseUrl).host;
    const discovery = await discoverModels({ adapter, endpoint, route, timeouts: settings.timeouts, catalog: this.o.catalog, provider: input.provider, ...(signal ? { signal } : {}) });
    if (!discovery.report.ok) {
      this.o.log.warn("provider key not added: the test failed", { provider: input.provider, host, kind: discovery.report.failure?.kind, code: discovery.report.failure?.code });
      return { ok: false, report: discovery.report };
    }
    const ref = newSecretName();
    this.o.secrets().set(ref, input.apiKey);
    const account = this.repos.providers.createAccount({ provider: input.provider, format: input.format, label: input.label, baseUrl, secretRef: ref });
    for (const m of discovery.models) {
      this.repos.providers.addModel({ providerAccountId: account.id, modelKey: m.passport.modelKey, displayName: m.passport.displayName, passport: m.passport, enabled: false });
    }
    this.o.log.info("provider account added", { accountId: account.id, provider: input.provider, format: input.format, host, models: discovery.models.length });
    return { ok: true, account: this.view(account, true), recommendation: discovery.recommendation, report: discovery.report };
  }

  /** The stored key and base address of an account, for one request. */
  private endpoint(accountId: string): { account: ProviderAccount; endpoint: Endpoint } {
    if (accountId === "upfork") throw new Error("UpFork subscription model execution is not available yet.");
    const account = this.repos.providers.getAccount(accountId);
    if (!account) throw new Error("No such provider account: it is not in Cairn's records (it may have been removed). Cairn did nothing. Add the key again, or pick another model.");
    const apiKey = account.secretRef ? this.o.secrets().get(secretName(account)) : undefined;
    if (apiKey === undefined) throw new Error("This account has no stored key.");
    return { account, endpoint: { baseUrl: account.baseUrl ?? "", apiKey } };
  }

  async test(accountId: string, signal?: AbortSignal): Promise<ConnectionReport> {
    const { account, endpoint } = this.endpoint(accountId);
    const settings = this.network();
    const route = await resolveRoute(endpoint.baseUrl, settings.proxy, this.o.systemProxy);
    const report = await testConnection({ adapter: adapterFor(account.format === "anthropic" ? "anthropic" : "openai"), endpoint, route, timeouts: settings.timeouts, ...(signal ? { signal } : {}) });
    if (report.ok) await this.refreshModelContexts(accountId, true);
    this.o.log.info("connection test", { accountId, ok: report.ok, route: route.kind, kind: report.failure?.kind, code: report.failure?.code, steps: report.steps.map((s) => `${s.step}:${s.ok ? "ok" : "fail"}:${s.ms}`) });
    return report;
  }

  /**
   * P14b: an account's key entered again (a sign-in that ended). It is tested against the provider first and stored only
   * when it works, under the same account, so the sessions on it keep their model and go on by themselves.
   */
  async setKey(accountId: string, apiKey: string, signal?: AbortSignal): Promise<ConnectionReport> {
    const account = this.repos.providers.getAccount(accountId);
    if (!account) throw new Error("No such provider account: it is not in Cairn's records (it may have been removed). Cairn did nothing. Add the key again, or pick another model.");
    const settings = this.network();
    const baseUrl = account.baseUrl ?? "";
    const route = await resolveRoute(baseUrl, settings.proxy, this.o.systemProxy);
    const report = await testConnection({ adapter: adapterFor(account.format === "anthropic" ? "anthropic" : "openai"), endpoint: { baseUrl, apiKey }, route, timeouts: settings.timeouts, ...(signal ? { signal } : {}) });
    if (!report.ok) {
      this.o.log.warn("key not replaced: the test failed", { accountId, kind: report.failure?.kind, code: report.failure?.code });
      return report;
    }
    if (!account.secretRef) throw new Error("This account has no stored key to replace. Remove it and add it again.");
    this.o.secrets().set(account.secretRef, apiKey);
    this.resetAccess(account);
    this.o.log.info("provider key entered again", { accountId });
    await this.refreshModelContexts(accountId, true);
    this.o.onCredentialsChanged?.(accountId);
    return report;
  }

  /**
   * Read the provider's current offers using the same account and key as the failed request.
   * An unreadable, empty, or partial list provides no evidence of a withdrawal.
   */
  async currentModelList(accountId: string, signal?: AbortSignal): Promise<Map<string, ListedModel> | undefined> {
    try {
      const { account, endpoint } = this.endpoint(accountId);
      const settings = this.network();
      const route = await resolveRoute(endpoint.baseUrl, settings.proxy, this.o.systemProxy);
      const models = await currentModelList({ adapter: adapterFor(account.format === "anthropic" ? "anthropic" : "openai"), endpoint, route, timeouts: settings.timeouts, ...(signal ? { signal } : {}) });
      this.o.log.info("model list checked", { accountId, count: models?.size ?? "unknown" });
      return models;
    } catch {
      return undefined;
    }
  }

  /** P14b: the name an account is shown and spoken of by (its label). */
  accountBaseUrl(accountId: string): string | undefined {
    return this.repos.providers.getAccount(accountId)?.baseUrl ?? undefined;
  }

  accountLabel(accountId: string): string {
    return this.repos.providers.getAccount(accountId)?.label ?? "the provider";
  }

  /** P14b: what the connection check reaches for an account: its base address, by the route its calls take. No key. */
  async probeTarget(accountId: string): Promise<{ accountId: string; label: string; baseUrl: string; route: Route }> {
    const account = this.repos.providers.getAccount(accountId);
    const baseUrl = account?.baseUrl ?? "";
    const route = await resolveRoute(baseUrl, this.network().proxy, this.o.systemProxy);
    return { accountId, label: account?.label ?? "the provider", baseUrl, route };
  }

  /** P14b: every account with a ticked model (what the indicator checks). */
  accountsInUse(): string[] {
    return this.repos.providers.accounts().filter((a) => this.repos.providers.models(a.id).some((m) => m.enabled && policyFor(a, m.modelKey)?.chat !== false)).map((a) => a.id);
  }

  setModels(accountId: string, modelKeys: readonly string[]): void {
    const account = this.repos.providers.getAccount(accountId);
    if (account && modelKeys.some(key => policyFor(account, key)?.chat === false)) {
      throw new Error("Choose a Sarvam chat model. SystemOne and embedding models cannot run chat or workers.");
    }
    this.repos.providers.setEnabledModels(accountId, modelKeys);
    this.o.log.info("models ticked", { accountId, count: modelKeys.length });
  }

  private resetAccess(account: ProviderAccount): void {
    const settings = new SettingsService(this.o.opened.db);
    for (const row of this.repos.providers.models(account.id)) {
      if (policyFor(account, row.modelKey)?.provisioned) settings.delete(accessKey(row.id));
    }
  }

  remove(accountId: string): void {
    const account = this.repos.providers.getAccount(accountId);
    try {
      if (account?.secretRef) this.o.secrets().delete(account.secretRef);
    } catch {
      // Locked storage: the row goes anyway; the orphaned ciphertext is useless without the account.
    }
    if (account) this.resetAccess(account);
    this.repos.providers.deleteAccount(accountId);
    this.o.log.info("provider account removed", { accountId });
  }

  private model(accountId: string, modelKey: string): Model & { passport: ModelPassport } {
    if (accountId === "upfork") throw new Error("UpFork subscription model execution is not available yet.");
    const row = this.repos.providers.models(accountId).find((m) => m.modelKey === modelKey);
    if (!row) throw new Error("No such model on this account: the provider no longer lists it, or it was never added. Cairn did nothing. Pick another model.");
    return configuredModel(row, this.repos.providers.getAccount(accountId));
  }

  /** A model of an account with its passport (P5: what a session is started on). */
  modelFor(accountId: string, modelKey: string): Model & { passport: ModelPassport } {
    return this.model(accountId, modelKey);
  }

  /** Every ticked model of every account, with its passport (P14: the worker model and the second model are chosen among them). */
  enabledModels(explicit = false): (Model & { passport: ModelPassport })[] {
    const out: (Model & { passport: ModelPassport })[] = [];
    const settings = new SettingsService(this.o.opened.db);
    for (const a of this.repos.providers.accounts())
      for (const m of this.repos.providers.models(a.id)) {
        const policy = policyFor(a, m.modelKey);
        if (!m.enabled || policy?.chat === false) continue;
        // A listing is not an entitlement. Only an explicit successful call unlocks automatic selection.
        if (!explicit && policy?.provisioned && settings.get(accessKey(m.id)) !== "confirmed") continue;
        const p = ModelPassportSchema.safeParse(m.passport);
        if (p.success) out.push({ ...m, passport: effectivePassport(a, p.data) });
      }
    return out;
  }

  /** A model by its row id, the id a session records (P5). */
  modelById(id: string): Model & { passport: ModelPassport } {
    const row = this.repos.providers.getModel(id);
    if (!row) throw new Error("This session's model is no longer configured. Add its key again, or continue on another model.");
    return configuredModel(row, this.repos.providers.getAccount(row.providerAccountId));
  }

  /** Runs the capability probe on a model the catalog does not know, and stores what it found. */
  async probe(accountId: string, modelKey: string, signal?: AbortSignal): Promise<{ passport: ModelPassport; finding: string }> {
    const { account, endpoint } = this.endpoint(accountId);
    const { id, passport } = this.model(accountId, modelKey);
    const settings = this.network();
    const route = await resolveRoute(endpoint.baseUrl, settings.proxy, this.o.systemProxy);
    const outcome = await probeCapabilities({
      adapter: adapterFor(account.format === "anthropic" ? "anthropic" : "openai"),
      endpoint,
      passport,
      route,
      timeouts: settings.timeouts,
      retry: { maxAttempts: 2, baseDelayMs: 500, maxDelayMs: 2_000, maxRetryAfterMs: 10_000 },
      ...(signal ? { signal } : {}),
    });
    // Discovery may have refreshed the model's limit while the capability probe was running.
    const latest = ModelPassportSchema.safeParse(this.repos.providers.getModel(id)?.passport);
    const updated = latest.success
      ? { ...outcome.passport, contextWindow: latest.data.contextWindow, contextWindowSource: latest.data.contextWindowSource,
          maxOutputTokens: latest.data.maxOutputTokens, maxOutputTokensSource: latest.data.maxOutputTokensSource }
      : outcome.passport;
    if (latest.success) this.repos.providers.updatePassport(accountId, modelKey, updated);
    this.o.log.info("capability probe", { accountId, modelKey, tools: updated.tools.supported, finding: outcome.finding });
    return { ...outcome, passport: updated };
  }

  /**
   * One model call (P5 drives it): streams events, and records each attempt's usage and cost — in the usage table and,
   * for a session, as a `usage.recorded` event (brief §4.4). The model id recorded is the `models` row id.
   */
  async *chat(opts: { accountId: string; modelKey: string; request: Omit<ChatRequest, "model">; preservePartial?: boolean; attemptsUsed?: number; sessionId?: string; signal?: AbortSignal; stream?: boolean; interrupt?: () => AbortSignal | undefined; stopOn503?: () => Promise<boolean> }): AsyncGenerator<StreamEvent> {
    const { account, endpoint } = this.endpoint(opts.accountId);
    const model = this.model(opts.accountId, opts.modelKey);
    const settings = this.network();
    const route = await resolveRoute(endpoint.baseUrl, settings.proxy, this.o.systemProxy);
    const policy = policyFor(account, opts.modelKey);
    const passport = model.passport;
    const preferences = new SettingsService(this.o.opened.db);
    const choice = reasoningChoice(preferences, model.id, policy);
    const reasoning = choice === "default" || !opts.sessionId || passport.thinking === "none"
      ? undefined
      : passport.thinking === "budget"
        ? { budgetTokens: Math.min(opts.request.maxOutputTokens - 1, { low: 1024, medium: 4096, high: 8192 }[choice]) }
        : { effort: choice };
    const events = runChat({
      adapter: adapterFor(account.format === "anthropic" ? "anthropic" : "openai"),
      endpoint,
      passport,
      request: { ...(reasoning && (!("budgetTokens" in reasoning) || reasoning.budgetTokens >= 1024) ? { reasoning } : {}), ...opts.request, model: opts.modelKey },
      route,
      timeouts: settings.timeouts,
      retry: { maxAttempts: settings.maxAttempts, baseDelayMs: 500, maxDelayMs: 8_000, maxRetryAfterMs: 60_000 },
      ...(opts.stream !== undefined ? { stream: opts.stream } : {}),
      ...(opts.preservePartial ? { preservePartial: true, attemptsUsed: opts.attemptsUsed ?? 0 } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.interrupt ? { interrupt: opts.interrupt } : {}),
      ...(opts.stopOn503 ? { stopOn503: opts.stopOn503 } : {}),
    });
    for await (const event of events) {
      if (event.type === "done" || event.type === "failed") {
        if (policy?.provisioned && this.repos.providers.getModel(model.id)) {
          const access = event.type === "done" ? "confirmed"
            : event.failure.code === "provisioned_throughput_disabled" ? "denied" : undefined;
          if (access && preferences.get(accessKey(model.id)) !== access) preferences.set(accessKey(model.id), access);
        }
        const attempts = event.type === "done" ? event.result.attempts : event.attempts;
        for (const a of attempts) if (a.usage) this.recordUsage(opts.sessionId, a.requestId, model, a.usage);
      }
      yield event;
    }
  }

  recordUsage(sessionId: string | undefined, requestId: string | undefined, model: { id: string; passport: ModelPassport }, usage: NonNullable<AttemptRecord["usage"]>): void {
    const cost = costOf(usage, model.passport.prices);
    const row = {
      sessionId: sessionId ?? null,
      requestId: (requestId ?? `local-${Date.now().toString(36)}`).slice(0, 128),
      modelId: model.id,
      tokensIn: usage.inputTokens,
      tokensOut: usage.outputTokens,
      tokensCached: usage.cachedInputTokens,
      cost: cost?.amount ?? 0,
      currency: cost ? cost.currency : UNPRICED,
      estimated: usage.estimated,
    };
    this.repos.usage.record(row);
    if (sessionId) {
      this.o.opened.events.append(sessionId, {
        type: "usage.recorded",
        payload: { requestId: row.requestId, modelId: row.modelId, tokensIn: row.tokensIn, tokensOut: row.tokensOut, tokensCached: row.tokensCached, cost: row.cost, currency: row.currency, estimated: row.estimated, cacheWriteTokens: usage.cacheWriteTokens, ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}), ...(usage.reportedCost !== undefined ? { reportedCost: usage.reportedCost } : {}) },
      });
    }
  }
}

function policyFor(account: ProviderAccount | undefined, key: string) {
  return account?.format === "openai" ? sarvamPolicy(account.baseUrl ?? "", key) : undefined;
}

function effectivePassport(account: ProviderAccount | undefined, passport: ModelPassport): ModelPassport {
  const rated = applyProvisionalTier(passport);
  return account?.format === "openai" ? sarvamPassport(account.baseUrl ?? "", rated) : rated;
}

function configuredModel(row: Model, account: ProviderAccount | undefined) {
  if (policyFor(account, row.modelKey)?.chat === false) {
    throw new Error("This Sarvam model cannot run chat or workers. Choose a chat model.");
  }
  return { ...row, passport: effectivePassport(account, ModelPassportSchema.parse(row.passport)) };
}

function accessKey(id: string): string {
  return `sarvam.access.${id}`;
}

function reasoningChoice(settings: SettingsService, id: string, policy: ReturnType<typeof sarvamPolicy>) {
  const choice = ReasoningChoice.catch("default").parse(settings.get(`reasoning.${id}`));
  return policy?.thinking === "none" || (policy?.noMedium && choice === "medium") ? "default" : choice;
}

function modelView(m: Model, account: ProviderAccount, settings: SettingsService): ModelView {
  const policy = policyFor(account, m.modelKey);
  const p = ModelPassportSchema.safeParse(m.passport);
  const passport = p.success ? effectivePassport(account, p.data) : undefined;
  const access = policy?.provisioned ? settings.get(accessKey(m.id)) : undefined;
  return {
    id: m.id,
    modelKey: m.modelKey,
    displayName: m.displayName,
    maxOutputTokens: passport?.maxOutputTokens ?? 1,
    tools: passport?.tools.supported === "yes",
    vision: p.success ? p.data.vision : false,
    search: p.success ? p.data.builtInSearch : false,
    tier: passport?.tier ?? "unknown",
    ...(passport?.slow ? { slow: true } : {}),
    ...(p.success && p.data.working ? { working: p.data.working } : {}),
    contextWindow: p.success ? p.data.contextWindow : 1,
    ...(passport?.contextWindowSource ? { contextWindowSource: passport.contextWindowSource } : {}),
    thinking: passport?.thinking ?? "none",
    ...(policy?.noMedium ? { noMediumEffort: true } : {}),
    ...(policy?.thinking === "none" ? { noEffort: true } : {}),
    ...(policy?.provisioned ? { provisionedAccess: access === "confirmed" || access === "denied" ? access : "unknown" } : {}),
    reasoningChoice: reasoningChoice(settings, m.id, policy),
    prices: p.success ? p.data.prices : null,
    inCatalog: p.success ? p.data.source === "catalog" : false,
    example: p.success ? p.data.example === true : false,
    enabled: m.enabled,
  };
}
