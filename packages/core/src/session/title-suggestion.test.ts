import { describe, expect, it } from "vitest";
import type { ProviderService } from "../providers.js";
import { suggestSessionTitle } from "./title-suggestion.js";
import { proposePromptRefinement } from "./prompt-refinement.js";

function fake(text: string, fail = false) {
  const calls: { accountId?: string; modelKey?: string; request?: { tools?: unknown[]; maxOutputTokens?: number }; signal?: AbortSignal }[] = [];
  const providers = {
    modelById(id: string) {
      expect(id).toBe("selected-model");
      return { providerAccountId: "selected-account", modelKey: "selected-key", passport: { maxOutputTokens: 512 } };
    },
    async *chat(options: (typeof calls)[number]) {
      calls.push(options);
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
});
