import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_DIR } from "./paths.js";
import { waitUntilGone } from "./wait.js";

/**
 * Uninstalls what the setup installed (shortcuts and the per-user uninstall entry included), and returns only once
 * the install folder is really gone, so the next run's setup can start at once.
 */
export default async function globalTeardown(): Promise<void> {
  const uninstaller = join(INSTALL_DIR, "Uninstall Cairn.exe");
  if (existsSync(uninstaller)) {
    try {
      execFileSync(uninstaller, ["/S"], { stdio: "inherit", timeout: 120_000 });
    } catch (error) {
      console.warn("uninstall failed:", error);
    }
  }
  // The uninstaller returns before its copy in %TEMP% has finished (see wait.ts): wait for the folder to go.
  const gone = await waitUntilGone("teardown: the uninstaller removing the install folder", INSTALL_DIR, 90_000, 30_000);
  console.log(`[teardown] install folder gone after ${gone.waitedMs} ms (${gone.byItself ? "removed by the uninstaller" : "rest removed by the teardown"})`);
  rmSync(`${INSTALL_DIR}.marker`, { force: true });
  // Each test's data folder, unless asked to keep them for a look.
  if (process.env["CAIRN_E2E_KEEP"] !== "1") {
    for (const name of readdirSync(tmpdir())) {
      if (/^cairn-(e2e-data|e2e-offline|cli|core)-/.test(name)) rmSync(join(tmpdir(), name), { recursive: true, force: true });
    }
  }
}
