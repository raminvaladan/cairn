/**
 * Secure storage and provider keys in the installed, packaged app (P3 proof, carried to P4's typed messages).
 *
 *  1. A key added in the window (`window.cairn.providers.add`, against the local fake provider on 7313) is stored
 *     encrypted, survives a restart, and still works: the fake accepts only that key, so a passing connection test
 *     after the restart proves the stored ciphertext decrypts to it. No reply the page receives contains it, the
 *     bridge has no way to read it back, and its plaintext is in no file under the data folder.
 *  2. The system proxy: started with Chromium's `--proxy-server`, the core's provider requests go through that proxy
 *     (main resolves it with `session.resolveProxy` for the core, D-P4-04).
 *  3. No command-line option reads or writes a stored value any more (D-P4-08): the P3 test options do nothing, and
 *     the built main process does not contain them.
 *
 * Needs OS encryption (an interactive Windows session has it).
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeProvider, HttpConnectProxy } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, logText } from "./app.js";
import { ROOT } from "./paths.js";

// Obviously not a real key; distinctive so the file scan cannot match it by accident.
const PLACEHOLDER = "PLACEHOLDER-not-a-real-key-7Yx9QzAbCdEf";

/** Every file path under `dir` whose bytes contain `marker`. */
function filesContaining(dir: string, marker: string): string[] {
  const hits: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) hits.push(...filesContaining(full, marker));
    else if (readFileSync(full).includes(marker)) hits.push(full);
  }
  return hits;
}

/**
 * Remove the data folder, retrying while Windows still holds a handle to the SQLite file the just-exited core opened
 * (cf. LESSONS P2.4). A stubborn temp folder after the assertions ran is a cleanup nuisance, not a failure.
 */
async function rmWithRetry(dir: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  console.log(`[cleanup] could not remove ${dir} yet; leaving it for the OS`);
}


const fake = new FakeProvider({ script: {} });
test.beforeAll(() => fake.start(7313));
test.afterAll(() => fake.stop());

test("a key added in the window round-trips across a restart, never comes back to the page, and is in no file", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-secret-"));
  fake.load({ acceptKeys: [PLACEHOLDER], models: [{ id: "claude-haiku-5-5" }, { id: "local-small" }] });
  try {
    // 1. Add the key in the window. The page holds it only for this call.
    const first = await launch([], dataDir);
    const added = await bounded("add a key through the bridge", 30_000, () =>
      first.page.evaluate((key) => window.cairn.providers.add({ provider: "anthropic", format: "anthropic", label: "Mine", baseUrl: "http://127.0.0.1:7313/v1", apiKey: key }), PLACEHOLDER),
    );
    expect(added).toMatchObject({ ok: true, outcome: { ok: true, account: { hasKey: true } } });
    expect(JSON.stringify(added)).not.toContain(PLACEHOLDER);
    const outcome = added.ok && added.outcome.ok ? added.outcome : undefined;
    const accountId = outcome?.account.id ?? "";
    expect(outcome?.account.models.map((m) => [m.modelKey, m.inCatalog])).toEqual([
      ["claude-haiku-5-5", true],
      ["local-small", false],
    ]);
    await first.page.evaluate((id) => window.cairn.providers.setModels(id, ["claude-haiku-5-5"]), accountId);
    // The bridge has no way to read a key back.
    expect(await first.page.evaluate(async () => Object.keys(window.cairn.providers).sort())).toEqual(["add", "list", "remove", "setKey", "setModels", "test"]); // P14b: setKey, a key entered again
    await closeApp(first.app);
    await bounded("no Cairn after the first run", 20_000, expectNoCairnProcesses);

    // 2. Restart on the same folder; the stored key still works (the fake accepts only that key).
    const second = await launch([], dataDir);
    const listed = await second.page.evaluate(() => window.cairn.providers.list());
    expect(listed).toMatchObject({ ok: true, accounts: [{ id: accountId, hasKey: true }] });
    expect(JSON.stringify(listed)).not.toContain(PLACEHOLDER);
    const enabled = listed.ok ? listed.accounts[0]?.models.filter((m) => m.enabled).map((m) => m.modelKey) : [];
    expect(enabled).toEqual(["claude-haiku-5-5"]);
    const tested = await bounded("connection test after the restart", 30_000, () => second.page.evaluate((id) => window.cairn.providers.test(id), accountId));
    expect(tested).toMatchObject({ ok: true, report: { ok: true } });
    expect(JSON.stringify(tested)).not.toContain(PLACEHOLDER);
    await closeApp(second.app);
    await bounded("no Cairn after the second run", 20_000, expectNoCairnProcesses);

    // 3. It reached the provider (in a header) and nowhere else on disk.
    expect(fake.history.filter((r) => r.keyAccepted).length).toBeGreaterThanOrEqual(3);
    const leaks = filesContaining(dataDir, PLACEHOLDER);
    expect(leaks, `plaintext key leaked into: ${leaks.join(", ")}`).toEqual([]);
    expect(logText(dataDir)).toMatch(/provider account added/);
  } finally {
    if (process.env["CAIRN_E2E_DEBUG"] === "1") for (const l of logText(dataDir).split(/\r?\n/).slice(-40)) console.log(`[log] ${l.slice(0, 300)}`);
    await rmWithRetry(dataDir);
  }
});

test("the system proxy (Chromium's --proxy-server) carries the core's provider requests", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-proxy-"));
  const proxy = new HttpConnectProxy();
  await proxy.start(7312);
  fake.load({ acceptKeys: [PLACEHOLDER], models: [{ id: "m1" }] });
  try {
    // `<-loopback>` removes Chromium's implicit bypass of 127.0.0.1, so the local fake provider is proxied too.
    const l = await launch(["--proxy-server=http://127.0.0.1:7312", "--proxy-bypass-list=<-loopback>"], dataDir);
    const network = await l.page.evaluate(() => window.cairn.network.get());
    expect(network).toMatchObject({ ok: true, settings: { proxy: { mode: "system" } } });
    const added = await l.page.evaluate((key) => window.cairn.providers.add({ provider: "custom", format: "openai", label: "Via proxy", baseUrl: "http://127.0.0.1:7313/v1", apiKey: key }), PLACEHOLDER);
    expect(added).toMatchObject({ ok: true, outcome: { ok: true } });
    expect(proxy.log.targets.length).toBeGreaterThanOrEqual(1);
    expect(new Set(proxy.log.targets)).toEqual(new Set(["127.0.0.1:7313"]));
    await closeApp(l.app);
    await bounded("no Cairn after the proxy run", 20_000, expectNoCairnProcesses);
  } finally {
    await proxy.stop();
    await rmWithRetry(dataDir);
  }
});

test("no command-line option reads or writes a stored value (the P3 test options are gone)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-noflag-"));
  const marker = "PLACEHOLDER-flag-value-not-a-key-55QQ";
  try {
    const l = await launch([`--cairn-secret-set=acct:${marker}`, `--cairn-secret-get=acct:${marker}`], dataDir);
    expect(await l.page.evaluate(() => window.cairn.providers.list())).toEqual({ v: 1, ok: true, accounts: [] });
    await closeApp(l.app);
    await bounded("no Cairn after the flag run", 20_000, expectNoCairnProcesses);
    expect(logText(dataDir)).not.toMatch(/secret (set|get) done/);
    expect(filesContaining(dataDir, marker)).toEqual([]);
    // The packaged main process is this build: it holds no such option.
    const mainDir = join(ROOT, "apps/desktop/out/main");
    const main = readdirSync(mainDir).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(mainDir, f), "utf8")).join("\n");
    expect(main).not.toMatch(/cairn-secret-(set|get)/);
  } finally {
    await rmWithRetry(dataDir);
  }
});
