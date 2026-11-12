/**
 * Waits for the global setup and teardown, which run outside a Playwright test and so have no `test.step` timeout.
 * Every wait has a name and a limit; when the limit passes it throws naming both, so a stuck run says what it was
 * waiting for instead of hanging or failing later on a symptom.
 */
import { existsSync, rmSync } from "node:fs";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` every `everyMs` until it returns true; throws `<name>: not done after <ms> ms` when time runs out. */
export async function pollUntil(name: string, ms: number, check: () => boolean, everyMs = 250): Promise<number> {
  const started = Date.now();
  for (;;) {
    if (check()) return Date.now() - started;
    if (Date.now() - started >= ms) throw new Error(`${name}: not done after ${ms} ms`);
    await sleep(everyMs);
  }
}

/**
 * Waits until `dir` is gone. The NSIS uninstaller copies itself to a temporary folder, starts that copy and returns
 * at once, so the install folder is still being emptied when `Uninstall Cairn.exe /S` exits; removing it then fails
 * with `EBUSY: resource busy or locked, rmdir`. First give the uninstaller `graceMs` to remove it by itself, then
 * remove what is left, retrying while Windows still reports it busy, until `ms` in all.
 */
export async function waitUntilGone(name: string, dir: string, ms: number, graceMs: number): Promise<{ waitedMs: number; byItself: boolean }> {
  const started = Date.now();
  let byItself = true;
  await pollUntil(name, ms, () => {
    if (!existsSync(dir)) return true;
    if (Date.now() - started < graceMs) return false;
    byItself = false;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
    }
    return !existsSync(dir);
  });
  return { waitedMs: Date.now() - started, byItself };
}
