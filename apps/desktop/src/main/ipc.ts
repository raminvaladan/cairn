/**
 * Where messages from the renderer enter main. Pure functions over their inputs, so they are unit-tested without
 * Electron. The preload already parses what the renderer passes; main parses again because the preload runs in the
 * renderer's process, which is the one we trust least.
 */
import { PROTOCOL_VERSION, PreloadRejection, RendererPing, issueSummary, type PingResult } from "@cairn/protocol";
import type { Logger } from "@cairn/logging";

/** Only our own page may call main. `app://cairn/` in a packaged build, the dev server in development. */
export function isTrustedSender(frameUrl: string | undefined, devServerUrl: string | undefined): boolean {
  if (!frameUrl) return false;
  try {
    const url = new URL(frameUrl);
    if (url.protocol === "app:" && url.host === "cairn") return true;
    if (devServerUrl) return url.origin === new URL(devServerUrl).origin;
  } catch {
    return false;
  }
  return false;
}

export async function handleRendererPing(
  raw: unknown,
  ping: () => Promise<PingResult>,
  log: Logger,
): Promise<PingResult> {
  const parsed = RendererPing.safeParse(raw);
  if (!parsed.success) {
    log.warn("rejected invalid message", { boundary: "renderer→main", issues: issueSummary(parsed.error) });
    return { v: PROTOCOL_VERSION, ok: false, error: "Request rejected: it does not match the protocol." };
  }
  return ping();
}

export function handlePreloadRejection(raw: unknown, log: Logger): void {
  const parsed = PreloadRejection.safeParse(raw);
  if (!parsed.success) {
    log.warn("rejected invalid message", { boundary: "preload→main", issues: issueSummary(parsed.error) });
    return;
  }
  log.warn("rejected invalid message", parsed.data);
}
