import { describe, expect, it, vi } from "vitest";
import type { ProviderService } from "../providers.js";
import { fallbackSessionTitle, suggestSessionTitle } from "./title-suggestion.js";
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
    expect(f.calls[0]).toMatchObject({ accountId: "selected-account", modelKey: "selected-key", request: { tools: [], maxOutputTokens: 512 } });
  });

  it.each(["x".repeat(57), "two\nlines", "Report on https://upfork.dev", "New session"]) ("rejects malformed title", async (answer) => {
    expect(await suggestSessionTitle(fake(answer).providers, "selected-model", "Task")).toBeUndefined();
  });

  it("uses the reviewed site's name if the title provider is unavailable", () => {
    expect(fallbackSessionTitle("سلام عزیزم لطفا لینک زیر رو بررسی کن و یه گزارش مختصر بده\nhttps://upfork.dev"))
      .toBe("گزارش از سایت upfork.dev");
    expect(fallbackSessionTitle("Hello, please fix the login form and send me a detailed report."))
      .toBe("fix the login form and");
  });

  it("returns undefined on provider failure", async () => {
    expect(await suggestSessionTitle(fake("", true).providers, "selected-model", "Task")).toBeUndefined();
  });

  it("returns a refinement proposal for review without tools", async () => {
    const f = fake("Make the sign in form clearer");
    expect(await proposePromptRefinement(f.providers, "selected-model", "Make form better")).toBe("Make the sign in form clearer");
    expect(f.calls[0]).toMatchObject({ accountId: "selected-account", modelKey: "selected-key", request: { tools: [], maxOutputTokens: 512 } });
  });

  it("gives a slower title model time to finish and caps the wait", async () => {
    vi.useFakeTimers();
    try {
      const refinement = fake("Clarify the sign in form", false, 12_000);
      const title = fake("گزارش از سایت UpFork", false, 12_000);
      const stalled = fake("Late title", false, 60_000);
      const pendingRefinement = proposePromptRefinement(refinement.providers, "selected-model", "Improve sign in");
      const pendingTitle = suggestSessionTitle(title.providers, "selected-model", "سلام لطفاً این سایت را بررسی کن و گزارش بده\nhttps://upfork.dev");
      const pendingStalled = suggestSessionTitle(stalled.providers, "selected-model", "Improve sign in");
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await pendingTitle).toBe("گزارش از سایت UpFork");
      expect(await pendingRefinement).toBe("Clarify the sign in form");
      await vi.advanceTimersByTimeAsync(13_000);
      expect(await pendingStalled).toBeUndefined();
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
