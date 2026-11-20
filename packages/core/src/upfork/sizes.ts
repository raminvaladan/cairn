/**
 * ST1 (the Cairn side of U1d): the memory card's and the project map's size per model tier, from UpFork's public
 * settings `cairn.memory_card_chars` and `cairn.project_map_chars` in `/config` (UpFork's docs/cairn-api.md §2, read
 * 2026-11-21 at its 89a492e). A value from the server is data: it is used only when it is exactly the four tiers, each a
 * whole number inside UpFork's own bounds (card 100–10,000, map 200–20,000), no lower tier above a higher one; anything
 * else is treated as absent and Cairn's bundled numbers apply (D-ST1-07). Read from the cached `/config` at each use, so
 * a new value takes effect at the next read, with no restart. The 7 % of the context window still caps either.
 */
import type { OpenedDatabase } from "@cairn/db";
import { SettingsService } from "@cairn/db";
import type { ModelPassport } from "@cairn/protocol";

export type Tier = ModelPassport["tier"];
export type TierSizes = Record<Tier, number>;

export const CARD_KEY = "cairn.memory_card_chars";
export const MAP_KEY = "cairn.project_map_chars";
export const SIZE_BOUNDS: Record<typeof CARD_KEY | typeof MAP_KEY, readonly [number, number]> = { [CARD_KEY]: [100, 10_000], [MAP_KEY]: [200, 20_000] };
const TIERS: readonly Tier[] = ["frontier", "strong", "fast", "unknown"];
const CACHE_KEY = "upfork.config.cache";

/** The four sizes when the value is a valid one, else undefined (absent). Read by name, never by order. */
export function tierSizes(value: unknown, [min, max]: readonly [number, number]): TierSizes | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (Object.keys(o).length !== TIERS.length || !TIERS.every((t) => t in o)) return undefined;
  const out = {} as TierSizes;
  for (const t of TIERS) {
    const n = o[t];
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) return undefined;
    out[t] = n;
  }
  for (let i = 1; i < TIERS.length; i++) if (out[TIERS[i]!] > out[TIERS[i - 1]!]) return undefined;
  return out;
}

/** The server's sizes for `key` from the cached `/config`, or undefined (not read yet, absent, or not valid). */
export function serverSizes(opened: OpenedDatabase, key: typeof CARD_KEY | typeof MAP_KEY): TierSizes | undefined {
  const cached = new SettingsService(opened.db).get(CACHE_KEY) as { body?: { settings?: Record<string, unknown> } } | undefined;
  return tierSizes(cached?.body?.settings?.[key], SIZE_BOUNDS[key]);
}
