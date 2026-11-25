// Shared with the picker so a replacement cannot change the privacy warning silently.
export const ROUTED_FREE_NOTE = "Free through a router: a third party you cannot see serves it and may keep your prompts.";

const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[\w-]+\.local)$/i;

export function isRoutedFree(m: { modelKey: string; prices: { inputPerMTok: number; outputPerMTok: number } | null; accountBaseUrl?: string | undefined }): boolean {
  const free = /:free$/i.test(m.modelKey) || (m.prices !== null && m.prices.inputPerMTok === 0 && m.prices.outputPerMTok === 0);
  if (!free || !m.modelKey.includes("/")) return false;
  try {
    const host = new URL(m.accountBaseUrl ?? "").hostname;
    return host !== "" && !LOCAL_HOST.test(host);
  } catch {
    return false;
  }
}
