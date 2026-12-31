/**
 * The catalog of models and their passports (brief §4.2). Passports come from a snapshot bundled with the app; the
 * runtime copy from UpFork's configuration endpoint (a later phase) replaces it through {@link CatalogSource} — the
 * seam is here, the endpoint is not called in P4. A model missing from the catalog gets a conservative passport and a
 * short capability probe (`probe.ts`).
 */
import { CatalogSnapshot, type ApiFormat, type CatalogProvider, type ModelPassport } from "@cairn/protocol";
import type { ListedModel } from "./adapter.js";
import { BUNDLED_SNAPSHOT } from "./catalog-snapshot.js";
import { isSarvamHost } from "./sarvam.js";

/** Where the catalog comes from. P4 ships the bundled one only; the runtime source is a later phase's. */
export interface CatalogSource {
  readonly name: "bundled" | "runtime";
  load(): Promise<CatalogSnapshot>;
}

export const bundledSource: CatalogSource = {
  name: "bundled",
  load: async () => CatalogSnapshot.parse(BUNDLED_SNAPSHOT),
};

export class Catalog {
  constructor(readonly snapshot: CatalogSnapshot) {}

  static bundled(): Catalog {
    return new Catalog(CatalogSnapshot.parse(BUNDLED_SNAPSHOT));
  }

  /** Loads from `primary`, falling back to the bundled snapshot when it fails or is older (startup never waits on it). */
  static async load(primary: CatalogSource = bundledSource): Promise<Catalog> {
    const bundled = Catalog.bundled();
    if (primary.name === "bundled") return bundled;
    try {
      const runtime = await primary.load();
      return runtime.version.localeCompare(bundled.snapshot.version, undefined, { numeric: true }) >= 0 ? new Catalog(runtime) : bundled;
    } catch {
      return bundled;
    }
  }

  provider(id: string): CatalogProvider | undefined {
    return this.snapshot.providers.find((p) => p.id === id);
  }

  /** The catalog's passport for a model id under a provider, if listed. */
  find(provider: string, modelKey: string): ModelPassport | undefined {
    const entry = this.snapshot.models.find((m) => m.provider === provider && m.modelKey === modelKey);
    return entry ? { ...entry, source: "catalog" } : undefined;
  }

  /**
   * The passport Cairn uses for a model the provider listed: the catalog's when it knows the model, otherwise a
   * conservative one built from what the listing said, to be refined by the capability probe.
   */
  passportFor(provider: string, format: ApiFormat, listed: ListedModel): ModelPassport {
    const known = this.find(provider, listed.id);
    return applyProvisionalTier(known ? { ...known, ...listedContext(listed) } : conservativePassport(provider, format, listed));
  }
}

// L1 measured these three exact offers. P21 Bench will replace the provisional ratings.
const L1_STRONG = new Set(["deepseek/deepseek-v4.1-flash:free", "moonshotai/kimi-k3.1-pro:free", "z-ai/glm-5.3:free"]);

export function applyProvisionalTier(passport: ModelPassport): ModelPassport {
  if (!L1_STRONG.has(passport.modelKey) || passport.format !== "openai" || passport.source === "catalog") return passport;
  const slow = passport.modelKey === "moonshotai/kimi-k3.1-pro:free";
  return { ...passport, tier: "strong", ...(slow ? { slow: true } : {}) };
}

export function listedContext(listed: ListedModel): { contextWindow: number; contextWindowSource: "provider" | "default" } {
  const size = listed.contextWindow;
  return size !== undefined && Number.isSafeInteger(size) && size > 0
    ? { contextWindow: size, contextWindowSource: "provider" }
    : { contextWindow: 1_000_000, contextWindowSource: "default" };
}

/**
 * Defaults for an unknown model: assume one million context tokens when unlisted, tools unknown until
 * probed, no parallel tools, no vision or thinking, no price (cost shown as unknown), restart on a drop.
 */
export function conservativePassport(provider: string, format: ApiFormat, listed: ListedModel): ModelPassport {
  // L1: an OpenRouter-style listing says limits, prices and capabilities. Those are used as the provider stated them;
  // the tier stays `unknown` (a listing says nothing about how well a model works) and tools stay "unknown" until the
  // probe sees a well-formed call, even when the listing says tools are supported.
  const fromListing = listed.prices !== undefined || listed.tools !== undefined || listed.reasoning !== undefined;
  return {
    modelKey: listed.id,
    displayName: listed.displayName ?? listed.id,
    format,
    provider,
    ...listedContext(listed),
    maxOutputTokens: listed.maxOutputTokens ?? 4_096,
    maxOutputTokensSource: listed.maxOutputTokens === undefined ? "default" : "provider",
    tools: listed.tools?.supported === false ? { supported: "no", parallel: false, forced: false } : { supported: "unknown", parallel: listed.tools?.parallel ?? false, forced: listed.tools?.forced ?? false },
    vision: listed.vision ?? false,
    ...(listed.chatImageOutput ? { chatImageOutput: true } : {}),
    thinking: listed.reasoning ? "effort" : "none",
    builtInSearch: false,
    promptCache: format === "anthropic" ? "explicit" : "automatic",
    prices: listed.prices ? { currency: "USD", ...listed.prices } : null,
    tier: "unknown",
    roles: ["worker"],
    quirks: [
      fromListing ? "Not in Cairn's catalog: limits, prices and capabilities as the provider's model list states them; tools unproved until probed." : "Not in Cairn's catalog: use listing limits when available and keep tool support unproved until probed.",
      ...(listed.reasoning?.mandatory ? ["Always reasons before answering: its output limit covers the reasoning too."] : []),
    ],
    resume: "restart",
    // OpenAI-compatible servers that are not OpenAI mostly read `max_tokens` (the older name); OpenAI reads both.
    ...(format === "openai" ? { wire: { maxTokensField: "max_tokens" as const, streamUsage: true } } : {}),
    source: "conservative",
  };
}

export function isSarvamGlm(baseUrl: string, model: string): boolean {
  return /^glm5\.3(?:-flash)?$/.test(model)
    && isSarvamHost(baseUrl);
}
