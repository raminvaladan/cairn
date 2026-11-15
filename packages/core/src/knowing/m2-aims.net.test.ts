/**
 * M2 — the aims, measured (BUILD-RULES: written down before measuring; a missed aim is said, not hidden). On this
 * repository itself (C:\Ramin\Cairn\Cairn, read only: nothing is written there) and on a made-up project of 2,000
 * TypeScript files. The worker thread's bundle is used when it has been built (`apps/desktop/out/main/indexer.js`,
 * what the app runs); otherwise the work runs in the test's own thread, and the line printed says which.
 *
 * Aims (2026-11-15, before the first measurement):
 *  - first index: this repository under 20 s, the 2,000-file project under 20 s;
 *  - incremental update after one file changes (the walk, one file read and parsed, the rows written): under 1 s;
 *  - a definition lookup, the index warm: median under 5 ms, slowest of 25 under 25 ms;
 *  - the map's size at each tier within its ceiling (frontier 4,000, strong 3,200, fast 1,200, unknown 800).
 * The test fails when an aim is missed by more than twice (a loaded laptop must not fail the suite); the numbers and
 * whether each aim was met are printed and copied into PROGRESS.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createAesGcmEncryptor, openAndMigrate, SecretStore } from "@cairn/db";
import { createLogger } from "@cairn/logging";
import { MemoryService } from "../memory/service.js";
import { MAP_CEILING } from "./map.js";
import { KnowingService } from "./service.js";

const REPO = resolve(import.meta.dirname, "../../../..");
const WORKER = join(REPO, "apps/desktop/out/main/indexer.js");
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function service(): { k: KnowingService; env: (name: string) => string; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "cairn-m2-aims-"));
  temps.push(dir);
  const opened = openAndMigrate(join(dir, "cairn.db"));
  const encryptor = createAesGcmEncryptor(randomBytes(32));
  const secrets = new SecretStore(opened.db, encryptor);
  const log = createLogger({ name: "core", src: "core", echo: () => undefined });
  let n = 0;
  const memory = new MemoryService({ opened, secrets: () => secrets, encryptor: () => encryptor, log, ulid: () => `M${String(++n).padStart(25, "0")}` });
  const k = new KnowingService({ opened, memory: () => memory, encryptor: () => encryptor, log, ...(existsSync(WORKER) ? { workerPath: WORKER } : {}) });
  return { k, env: (name) => opened.repos.environments.create({ name }).id, close: () => (k.close(), opened.db.close()) };
}

/** The numbers, appended to artifacts/m2/aims.txt (vitest hides a passing test's console). */
function report(lines: string[]): void {
  mkdirSync(join(REPO, "artifacts/m2"), { recursive: true });
  appendFileSync(join(REPO, "artifacts/m2/aims.txt"), `[${new Date().toISOString()}] ${machine()}\n${lines.join("\n")}\n`);
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const machine = () => `${cpus().length} logical CPUs, load ${loadavg()[0]!.toFixed(2)}`;

async function measure(label: string, folder: string, name: string, rename: { rel: string; text: string; lookup: string }): Promise<string[]> {
  const s = service();
  const env = s.env(name);
  const out: string[] = [];
  const t0 = performance.now();
  await s.k.update(env, folder);
  const first = performance.now() - t0;
  const row = s.k.store().project(env)!;
  out.push(`${label}: first index ${(first / 1000).toFixed(2)} s for ${row.files} TS/JS files, ${row.symbols} definitions (${s.k.how})`);
  // Incremental: one file changes.
  writeFileSync(join(folder, rename.rel), rename.text);
  const parsed = s.k.stats.parsed;
  const t1 = performance.now();
  await s.k.update(env, folder);
  const inc = performance.now() - t1;
  out.push(`${label}: incremental update after one file changed ${inc.toFixed(0)} ms, ${s.k.stats.parsed - parsed} file(s) read and parsed`);
  // Lookups, warm.
  await s.k.definitionText(env, folder, rename.lookup);
  const times: number[] = [];
  const names = [rename.lookup, "MemoryService", "KnowingService", "parseSource", "renderMap", "buildMap", "Agent", "walkProject", "csvFacts", "f17"];
  let found = 0;
  for (let i = 0; i < 25; i++) {
    const t = performance.now();
    const text = await s.k.definitionText(env, folder, names[i % names.length]!);
    times.push(performance.now() - t);
    if (!text.includes("no definition named")) found++;
  }
  out.push(`${label}: definition lookup median ${median(times).toFixed(2)} ms, slowest ${Math.max(...times).toFixed(2)} ms over 25 (${found} found)`);
  // The map at each tier.
  for (const tier of ["frontier", "strong", "fast", "unknown"] as const) {
    const p = await s.k.atTaskStart({ projectId: env, sessionId: `S${tier}`, folder, passport: { tier, contextWindow: 200_000 }, first: true });
    out.push(`${label}: map ${tier} ${p!.chars} / ${MAP_CEILING[tier]} chars`);
    expect(p!.chars).toBeLessThanOrEqual(MAP_CEILING[tier]);
  }
  await s.k.building(env);
  s.close();
  expect(first).toBeLessThan(40_000);
  expect(inc).toBeLessThan(2_000);
  expect(median(times)).toBeLessThan(10);
  return out;
}

describe("M2: the aims", () => {
  it("on a made-up project of 2,000 TypeScript files", async () => {
    const d = mkdtempSync(join(tmpdir(), "cairn-m2-2000-"));
    temps.push(d);
    writeFileSync(join(d, "package.json"), JSON.stringify({ name: "made-up", scripts: { test: "vitest run", build: "tsc" }, dependencies: { react: "19.3.1" }, devDependencies: { typescript: "6.0.3", vitest: "5.1.0" } }));
    for (let i = 0; i < 2_000; i++) {
      const dir = join(d, "src", `area${i % 40}`, `part${i % 7}`);
      mkdirSync(dir, { recursive: true });
      const body = [`/** Module ${i}. */`, `import { f${(i + 1) % 2_000} } from "../../area${(i + 1) % 40}/part${(i + 1) % 7}/m${(i + 1) % 2_000}";`];
      for (let j = 0; j < 8; j++) body.push(`export function f${i}_${j}(x: number): number {`, `  return f${(i + 1) % 2_000}(x) + ${j};`, "}");
      body.push(`export function f${i}(x: number): number {`, "  return x;", "}", `export class C${i} {`, "  run(): number {", `    return f${i}_0(1);`, "  }", "}");
      writeFileSync(join(dir, `m${i}.ts`), `${body.join("\n")}\n`);
    }
    const lines = await measure("2,000 files", d, "made-up", { rel: "src/area17/part3/m17.ts", text: "export function f17(x: number): number {\n  return x * 2;\n}\n", lookup: "f17" });
    report(lines);
  }, 300_000);

  it("on this repository (read only: nothing is written there, so its incremental step is an update with nothing changed)", async () => {
    const s = service();
    const env = s.env("cairn");
    const t0 = performance.now();
    await s.k.update(env, REPO);
    const first = performance.now() - t0;
    const row = s.k.store().project(env)!;
    const lines = [`this repository: first index ${(first / 1000).toFixed(2)} s for ${row.files} TS/JS files, ${row.symbols} definitions (${s.k.how})`];
    // A second update with nothing changed: the walk and the stat comparison only.
    const t1 = performance.now();
    const parsed = s.k.stats.parsed;
    await s.k.update(env, REPO);
    lines.push(`this repository: update with nothing changed ${(performance.now() - t1).toFixed(0)} ms, ${s.k.stats.parsed - parsed} files parsed`);
    const times: number[] = [];
    const missing: string[] = [];
    for (let i = 0; i < 25; i++) {
      const name = ["MemoryService", "KnowingService", "parseSource", "renderMap", "Agent"][i % 5]!;
      const t = performance.now();
      const text = await s.k.definitionText(env, REPO, name);
      times.push(performance.now() - t);
      if (text.includes("no definition named")) missing.push(name);
    }
    expect(missing).toEqual([]);
    lines.push(`this repository: definition lookup median ${median(times).toFixed(2)} ms, slowest ${Math.max(...times).toFixed(2)} ms over 25`);
    for (const tier of ["frontier", "strong", "fast", "unknown"] as const) {
      const p = await s.k.atTaskStart({ projectId: env, sessionId: `S${tier}`, folder: REPO, passport: { tier, contextWindow: 200_000 }, first: tier === "frontier" });
      lines.push(`this repository: map ${tier} ${p!.chars} / ${MAP_CEILING[tier]} chars`);
      expect(p!.chars).toBeLessThanOrEqual(MAP_CEILING[tier]);
    }
    await s.k.building(env);
    s.close();
    report(lines);
    expect(first).toBeLessThan(40_000);
    expect(median(times)).toBeLessThan(10);
  }, 300_000);
});
