/**
 * P3 proof (brief §3.5, §5.8): a secret stored through the real app round-trips across a restart, and its plaintext
 * is nowhere under the data directory. Main protects a master key with Electron's `safeStorage` (Windows DPAPI) and
 * hands it to the core, which encrypts the value with it and stores only ciphertext. The test:
 *   1. launches the installed app and stores a made-up placeholder,
 *   2. quits and launches again with the same data directory, reads it back, and checks it matches,
 *   3. walks every file under the data directory and finds the plaintext in none.
 *
 * It needs OS encryption (an interactive Windows session has it); without it main logs a refusal instead and the
 * "secret set done" line never appears, so the test fails fast on the first wait.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { bounded, closeApp, expectNoCairnProcesses, launch, waitForLog } from "./app.js";

// Obviously not a real key; distinctive so the file scan cannot match it by accident.
const PLACEHOLDER = "PLACEHOLDER-not-a-real-key-7Yx9QzAbCdEf";
const SECRET_NAME = "cairnTestAccount";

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
 * (the handle is released a moment after the process goes; cf. LESSONS P2.4 for the NSIS uninstaller).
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
  // The OS can hold the just-closed SQLite file's handle for a while (indexer / Defender) after the process is gone;
  // the proof's assertions have already run, so a stubborn temp folder is a cleanup nuisance, not a test failure.
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.log(`[cleanup] could not remove ${dir} yet (${(error as NodeJS.ErrnoException).code}); leaving it for the OS`);
  }
}

test("a stored secret round-trips across a restart and its plaintext is in no file", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-secret-"));
  try {
    // 1. Store the placeholder.
    const first = await launch([`--cairn-secret-set=${SECRET_NAME}:${PLACEHOLDER}`], dataDir);
    await bounded("secret set logged", 20_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "secret set done"));
    await closeApp(first.app);
    await bounded("no Cairn after set", 20_000, expectNoCairnProcesses);

    // 2. Restart with the same data directory and read it back.
    const second = await launch([`--cairn-secret-get=${SECRET_NAME}:${PLACEHOLDER}`], dataDir);
    const line = await bounded("secret get logged", 20_000, () =>
      waitForLog(dataDir, "main", (l) => l["msg"] === "secret get done"),
    );
    // The logger nests structured fields under `data`.
    const data = line["data"] as Record<string, unknown>;
    expect(data["found"]).toBe(true);
    expect(data["matches"]).toBe(true); // decrypted to the same placeholder after a restart
    await closeApp(second.app);
    await bounded("no Cairn after get", 20_000, expectNoCairnProcesses);

    // 3. The plaintext placeholder is in no file under the data directory (the db holds ciphertext; the master key
    //    blob is safeStorage-encrypted; the logs record only that it was found and matched).
    const leaks = filesContaining(dataDir, PLACEHOLDER);
    expect(leaks, `plaintext secret leaked into: ${leaks.join(", ")}`).toEqual([]);
  } finally {
    await rmWithRetry(dataDir);
  }
});
