/**
 * A context laid out so providers' prompt caches hit (brief §4.4): a stable prefix (rules, tool guidance, the tool
 * definitions), then slowly changing parts (project map, lessons), then the conversation. Tools are ordered by name so
 * a set built in a different order still serialises identically. With the adapters' fixed key order and `messages`
 * last, two requests of one session share their bytes up to the point the conversation changed; the adapters put
 * cache breakpoints at the end of each layer (Anthropic) or rely on automatic prefix caching (OpenAI).
 */
import type { ChatMessage, ChatRequest, ToolDefinition } from "@cairn/protocol";

export interface ContextParts {
  /** Rules and the system prompt's fixed text: changes almost never. */
  stable: string[];
  /** Project map, lessons: change now and then. */
  slow: string[];
  tools: ToolDefinition[];
  conversation: ChatMessage[];
}

export function layoutContext(model: string, parts: ContextParts, options: Omit<ChatRequest, "model" | "system" | "tools" | "messages">): ChatRequest {
  return {
    model,
    system: [...parts.stable.filter(Boolean).map((text) => ({ text, layer: "stable" as const })), ...parts.slow.filter(Boolean).map((text) => ({ text, layer: "slow" as const }))],
    tools: [...parts.tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    messages: parts.conversation,
    ...options,
  };
}

/** The length of the byte prefix two request bodies share (what a prompt cache can reuse). */
export function sharedPrefixBytes(a: string, b: string): number {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  const n = Math.min(x.length, y.length);
  let i = 0;
  while (i < n && x[i] === y[i]) i++;
  return i;
}
