/**
 * Cairn's token estimator (brief §5.3: budgets are measured in tokens). No tokenizer ships for every provider, so the
 * estimate is from characters: ASCII at 4 characters a token (the common rule for English and code), anything else
 * (Persian, other scripts, symbols) at 2 characters a token, deliberately on the high side so a budget is not
 * overrun. The request is measured as the JSON the internal format serialises to, which is close to what an adapter
 * sends. Base64 image bytes are transport encoding, so images get a visual allowance instead.
 * Its error against a provider's reported usage is measured and written in PROGRESS (P5).
 */
import type { ChatRequest } from "@cairn/protocol";

export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other / 2);
}

/** The estimate of a whole request (system, tools and conversation). */
export function estimateRequest(request: Omit<ChatRequest, "model">): number {
  let images = 0;
  // Providers tokenize resized visual patches or tiles. Cairn uses a local budgeting estimate
  // per image until it has a provider-specific measure, and records the provider's actual usage.
  const messages = request.messages.map((message) => ({
    ...message,
    content: message.content.map((part) => {
      if (part.type !== "image") return part;
      images++;
      return { ...part, data: "" };
    }),
  }));
  return estimateTokens(JSON.stringify({ system: request.system, tools: request.tools, messages })) + images * 4096;
}
