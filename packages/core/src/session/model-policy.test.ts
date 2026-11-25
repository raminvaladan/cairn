import { describe, expect, it } from "vitest";
import { testPassport } from "@cairn/providers/fake";
import { Catalog } from "@cairn/providers";
import { waitFor, checkerWhy } from "./contract.js";
import { checkerModelFor, replacementFor, type ConfiguredModel } from "./model-policy.js";

const model = (key: string, passport = testPassport("openai", { tier: "strong" }), account = "mine"): ConfiguredModel => ({
  id: `${account}/${key}`, providerAccountId: account, modelKey: key, displayName: key, enabled: true, createdAt: "", updatedAt: "", passport,
});
const free = { currency: "USD", inputPerMTok: 0, outputPerMTok: 0, cachedInputPerMTok: 0 } as const;

describe("Automatic replacements", () => {
  const original = model("builder");
  const router = "https://router.invalid/v1";

  it("keeps the account, lower-bounds the tier and caps every price dimension", () => {
    const other = model("better", testPassport("openai", { tier: "frontier", prices: free }), "other");
    const weaker = model("weaker", testPassport("openai", { tier: "fast", prices: free }));
    const unclear = model("unknown", testPassport("openai", { tier: "strong", prices: null }));
    const pricier = model("pricier", testPassport("openai", { tier: "frontier", prices: { ...free, cachedInputPerMTok: 0.2 } }));
    expect(replacementFor(original, [original, other, weaker, unclear, pricier], router)).toBeUndefined();
    const match = model("equal");
    expect(replacementFor(original, [other, weaker, pricier, match], router)).toBe(match);
  });

  it("does not send a free request to a more expensive or newly warned route", () => {
    const freeDirect = model("direct", testPassport("openai", { tier: "strong", prices: free }));
    const freeRouted = model("vendor/routed:free", testPassport("openai", { tier: "strong", prices: free }));
    expect(replacementFor(freeDirect, [freeRouted, original], router)).toBeUndefined();
    expect(replacementFor(freeDirect, [freeRouted], "http://localhost:7313")).toBe(freeRouted);
  });
});

describe("Checker selection and L1 tiers", () => {
  it("uses a separate configured same-or-better model, else retains the builder", () => {
    const builder = model("builder");
    const otherKey = model("builder", builder.passport, "other");
    const weaker = model("weaker", testPassport("openai", { tier: "fast" }));
    const equal = model("equal");
    const enabled = [otherKey, weaker, equal];
    expect(checkerModelFor(builder, weaker.id, enabled)).toBe(builder);
    expect(checkerModelFor(builder, otherKey.id, enabled)).toBe(builder);
    expect(checkerModelFor(builder, equal.id, enabled)).toBe(equal);
    expect(checkerModelFor(builder, equal.id, [])).toBe(builder);
  });

  it("size estimates only add confirmation and review", () => {
    expect(waitFor({ setting: "auto", mode: "auto", message: "a short task", criteria: 4, fromQueue: false, estimatedLarge: false })).toContain("4 criteria");
    expect(checkerWhy({ setting: "large", message: "a short task", criteria: 1, filesChanged: 5, estimatedLarge: false })).toContain("5 changed files");
    expect(checkerWhy({ setting: "large", message: "a short task", criteria: 1, filesChanged: 1, estimatedLarge: true })).toContain("model estimated");
  });

  it("rates the three observed L1 offers and leaves an unfamiliar model unknown", () => {
    const catalog = Catalog.bundled();
    const lookup = (id: string) => catalog.passportFor("custom", "openai", { id });
    expect(lookup("deepseek/deepseek-v4.1-flash:free").tier).toBe("strong");
    expect(lookup("z-ai/glm-5.3:free").tier).toBe("strong");
    expect(lookup("moonshotai/kimi-k3.1-pro:free")).toMatchObject({ tier: "strong", slow: true });
    expect(lookup("moonshotai/other:free").tier).toBe("unknown");
  });
});
