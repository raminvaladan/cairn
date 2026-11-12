/**
 * The catalog of models and their passports (brief §4.2). Passports come from a snapshot bundled with the app; the
 * runtime copy from UpFork's configuration endpoint (a later phase) replaces it through {@link CatalogSource} — the
 * seam is here, the endpoint is not called in P4. A model missing from the catalog gets a conservative passport and a
 * short capability probe (`probe.ts`).
 */
import { CatalogSnapshot, type ApiFormat, type CatalogProvider, type ModelPassport } from "@cairn/protocol";
import type { ListedModel } from "./adapter.js";
import { BUNDLED_SNAPSHOT } from "./catalog-snapshot.js";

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
    return this.find(provider, listed.id) ?? conservativePassport(provider, format, listed);
  }
}

/**
 * Safe defaults for an unknown model: small context and output (unless the listing said more), tools unknown until
 * probed, no parallel tools, no vision or thinking, no price (cost shown as unknown), restart on a drop.
 */
export function conservativePassport(provider: string, format: ApiFormat, listed: ListedModel): ModelPassport {
  return {
    modelKey: listed.id,
    displayName: listed.displayName ?? listed.id,
    format,
    provider,
    contextWindow: listed.contextWindow ?? 16_000,
    maxOutputTokens: listed.maxOutputTokens ?? 4_096,
    tools: { supported: "unknown", parallel: false, forced: false },
    vision: false,
    thinking: "none",
    builtInSearch: false,
    promptCache: format === "anthropic" ? "explicit" : "automatic",
    prices: null,
    tier: "unknown",
    roles: ["worker"],
    quirks: ["Not in Cairn's catalog: limits are conservative until probed."],
    resume: "restart",
    // OpenAI-compatible servers that are not OpenAI mostly read `max_tokens` (the older name); OpenAI reads both.
    ...(format === "openai" ? { wire: { maxTokensField: "max_tokens" as const, streamUsage: true } } : {}),
    source: "conservative",
  };
}
