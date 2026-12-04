import { describe, expect, it, vi } from "vitest";
import type { ProviderService } from "../providers.js";
import { suggestSessionTitle } from "./title-suggestion.js";
import { proposePromptRefinement } from "./prompt-refinement.js";

function fake(text: string, fail = false, delayMs = 0) {
  const calls: { accountId?: string; modelKey?: string; request?: { tools?: unknown[]; maxOutputTokens?: number }; signal?: AbortSignal }[] = [];
  const providers = {
    modelById(id: string) {
      expect(id).toBe("selected-model");
      return { providerAccountId: "selected-account", modelKey: "selected-key", passport: { maxOutputTokens: 512 } };
    },
    async *chat(options: (typeof calls)[number]) {
      calls.push(options);
      if (delayMs) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs);
          options.signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        if (options.signal?.aborted) return;
      }
      yield fail ? { type: "failed", failure: { message: "fixture failure" }, attempts: [] } : { type: "done", result: { message: { content: [{ type: "text", text }] } } };
    },
  } as unknown as ProviderService;
  return { providers, calls };
}

describe("bounded session title helpers", () => {
  it.each(["Fix the login flow", "بهبود جریان ورود"]) ("accepts concise title %s", async (answer) => {
    const f = fake(answer);
    expect(await suggestSessionTitle(f.providers, "selected-model", "Please improve login")).toBe(answer);
    expect(f.calls[0]).toMatchObject({ accountId: "selected-account", modelKey: "selected-key", request: { tools: [], maxOutputTokens: 48 } });
  });

  it.each(["x".repeat(81), "two\nlines"]) ("rejects malformed title", async (answer) => {
    expect(await suggestSessionTitle(fake(answer).providers, "selected-model", "Task")).toBeUndefined();
  });

  it("returns undefined on provider failure", async () => {
    expect(await suggestSessionTitle(fake("", true).providers, "selected-model", "Task")).toBeUndefined();
  });

  it("returns a refinement proposal for review without tools", async () => {
    const f = fake("Make the sign in form clearer");
    expect(await proposePromptRefinement(f.providers, "selected-model", "Make form better")).toBe("Make the sign in form clearer");
    expect(f.calls[0]).toMatchObject({ accountId: "selected-account", modelKey: "selected-key", request: { tools: [], maxOutputTokens: 512 } });
  });

  it("allows a slow refinement without extending the title deadline", async () => {
    vi.useFakeTimers();
    try {
      const refinement = fake("Clarify the sign in form", false, 12_000);
      const title = fake("Sign in form", false, 12_000);
      const pendingRefinement = proposePromptRefinement(refinement.providers, "selected-model", "Improve sign in");
      const pendingTitle = suggestSessionTitle(title.providers, "selected-model", "Improve sign in");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await pendingTitle).toBeUndefined();
      expect(refinement.calls[0]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await pendingRefinement).toBe("Clarify the sign in form");
    } finally { vi.useRealTimers(); }
  });

  it("ends a stalled refinement and accepts an empty proposal as unavailable", async () => {
    vi.useFakeTimers();
    try {
      const stalled = fake("Late result", false, 60_000);
      const pending = proposePromptRefinement(stalled.providers, "selected-model", "Improve sign in");
      await vi.advanceTimersByTimeAsync(45_000);
      expect(await pending).toBeUndefined();
      expect(stalled.calls[0]?.signal?.aborted).toBe(true);
      expect(await proposePromptRefinement(fake(" ").providers, "selected-model", "Improve sign in")).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});
