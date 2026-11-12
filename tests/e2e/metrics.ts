import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { METRICS } from "./paths.js";

export function recordMetric(key: string, value: unknown): void {
  mkdirSync(dirname(METRICS), { recursive: true });
  const all = existsSync(METRICS) ? (JSON.parse(readFileSync(METRICS, "utf8")) as Record<string, unknown>) : {};
  all[key] = value;
  writeFileSync(METRICS, `${JSON.stringify(all, null, 2)}\n`);
}

export function dirBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(p) : statSync(p).size;
  }
  return total;
}
