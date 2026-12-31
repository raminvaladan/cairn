/** `@cairn/providers`: the provider layer (brief §4). Node only, no Electron, imports only `@cairn/protocol`. */
export * from "./adapter.js";
export { anthropicAdapter, ANTHROPIC_VERSION } from "./anthropic.js";
export { openaiAdapter } from "./openai.js";
export * from "./catalog.js";
export * from "./sarvam.js";
export { BUNDLED_SNAPSHOT } from "./catalog-snapshot.js";
export * from "./cost.js";
export * from "./discovery.js";
export * from "./errors.js";
export * from "./layout.js";
export * from "./network.js";
export * from "./runner.js";
export { parseSse, type SseEvent } from "./sse.js";
export { send, networkError, type HttpRequest, type HttpResponse, type Route, type Phase, type SendOptions } from "./transport.js";

import type { ApiFormat } from "@cairn/protocol";
import type { Adapter } from "./adapter.js";
import { anthropicAdapter } from "./anthropic.js";
import { openaiAdapter } from "./openai.js";

export function adapterFor(format: ApiFormat): Adapter {
  return format === "anthropic" ? anthropicAdapter : openaiAdapter;
}
