import type { ModelPassport } from "@cairn/protocol";

// Chat v2 reference (read 2026-12-30) and the owner's direct checks of the nine standard chat IDs.
// https://docs.sarvam.ai/api-reference/chat/chat-completions-v2
const chatModels = new Map<string, "standard" | "lowHigh" | "off" | "provisioned">([
  ["glm5.3", "lowHigh"],
  ["glm5.3-flash", "lowHigh"],
  ["gemma4", "lowHigh"],
  ["sarvam-105b", "standard"],
  ["sarvam-105b-conversations", "off"],
  ["deepseekv4.1-flash-1017", "standard"],
  ["deepseekv4.1-flash-1017-interactive", "standard"],
  ["deepseekv4.1-flash-1214", "standard"],
  ["qwen38-27b", "standard"],
  ["deepseekv4-pro", "provisioned"],
  ["kimi-k3.1-pro", "provisioned"],
]);

export function isSarvamHost(baseUrl: string): boolean {
  return URL.canParse(baseUrl) && new URL(baseUrl).hostname === "api.sarvam.ai";
}

export function sarvamPolicy(baseUrl: string, model: string) {
  if (!isSarvamHost(baseUrl)) return;
  if (model === "clef" || model === "sarvam-prism" || model === "embeddinggemma-2") {
    return { chat: false, provisioned: false, noMedium: false, thinking: "none" } as const;
  }
  if (new URL(baseUrl).pathname.replace(/\/+$/, "") !== "/v2") return;
  const mode = chatModels.get(model);
  if (!mode) return;
  return {
    chat: true,
    provisioned: mode === "provisioned",
    noMedium: mode === "lowHigh",
    thinking: mode === "off" ? "none" : "effort",
  } as const;
}

export function sarvamPassport(baseUrl: string, passport: ModelPassport): ModelPassport {
  if (passport.format !== "openai") return passport;
  const policy = sarvamPolicy(baseUrl, passport.modelKey);
  if (!policy?.chat) return passport;
  return {
    ...passport,
    thinking: policy.thinking,
    tools: { supported: policy.provisioned ? passport.tools.supported : "yes", parallel: false, forced: false },
    resume: "restart",
    wire: { maxTokensField: "max_completion_tokens", streamUsage: true, replayToolReasoning: policy.thinking === "effort" },
  };
}
