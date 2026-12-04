import type { ProviderService } from "../providers.js";

const INPUT_LIMIT = 4_000;
const OUTPUT_TOKENS = 48;
const DEADLINE_MS = 8_000;

/** Run one bounded, tool-free request through the selected model. */
export async function boundedText(providers: ProviderService, modelId: string, system: string, input: string, inputLimit: number, outputTokens: number, deadlineMs = DEADLINE_MS): Promise<string | undefined> {
  const clipped = input.trim().slice(0, inputLimit);
  if (!clipped) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  try {
    const model = providers.modelById(modelId);
    for await (const event of providers.chat({
      accountId: model.providerAccountId, modelKey: model.modelKey, signal: controller.signal,
      request: { system: [{ layer: "stable", text: system }], tools: [], messages: [{ role: "user", content: [{ type: "text", text: clipped }] }], maxOutputTokens: Math.min(outputTokens, model.passport.maxOutputTokens) },
    })) {
      if (event.type === "done") return event.result.message.content.map((part) => part.type === "text" ? part.text : "").join("");
      if (event.type === "failed") return undefined;
    }
    return undefined;
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

/** Ask the selected model for a concise title. This helper performs no work until explicitly called. */
export async function suggestSessionTitle(providers: ProviderService, modelId: string, prompt: string): Promise<string | undefined> {
  const result = await boundedText(providers, modelId, "Give this task a concise useful session title in the language of the request. Output only the title, in English or Persian as appropriate, with no quotes or explanation.", prompt, INPUT_LIMIT, OUTPUT_TOKENS);
  const title = result?.trim().replace(/^['"“”]+|['"“”]+$/g, "").replace(/\s+/g, " ");
  if (!title || title.length > 80 || /[\r\n]/.test(result ?? "") || title.split(/\s+/).length > 10) return undefined;
  return title;
}
