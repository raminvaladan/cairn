/**
 * P3 follow-up proof: the app can be relaunched many times on ONE data directory without the harness ever attaching
 * to a stale endpoint (the intermittent `connectOverCDP` timeout the orchestrator found). Each cycle launches the
 * installed app on the same data directory, checks the core is ready and the ping round-trips, then quits and waits
 * for every process to go. 30 cycles stresses the reused-directory path far past the ~1-in-7 the flake showed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { bounded, closeApp, expectNoCairnProcesses, launch } from "./app.js";

const CYCLES = Number(process.env["CAIRN_RELAUNCH_CYCLES"] ?? 30);

test(`the app relaunches ${CYCLES} times on one data directory without a stale-endpoint attach`, async () => {
  test.setTimeout(CYCLES * 60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-relaunch-"));
  try {
    for (let i = 0; i < CYCLES; i++) {
      const launched = await bounded(`launch #${i + 1}`, 60_000, () => launch([], dataDir));
      await expect(launched.page.getByTestId("core-state")).toHaveAttribute("data-state", "ready");
      await expect(launched.page.getByTestId("ping-result")).toHaveAttribute("data-ok", "true");
      await closeApp(launched.app);
      await bounded(`no Cairn after #${i + 1}`, 20_000, expectNoCairnProcesses);
    }
  } finally {
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }
});
