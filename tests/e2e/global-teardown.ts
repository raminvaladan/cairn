import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_DIR } from "./paths.js";

/** Uninstalls what the setup installed (shortcuts and the per-user uninstall entry included). */
export default function globalTeardown(): void {
  const uninstaller = join(INSTALL_DIR, "Uninstall Cairn.exe");
  if (existsSync(uninstaller)) {
    try {
      execFileSync(uninstaller, ["/S"], { stdio: "inherit", timeout: 120_000 });
    } catch (error) {
      console.warn("uninstall failed:", error);
    }
  }
  rmSync(`${INSTALL_DIR}.marker`, { force: true });
  // Each test's data folder, unless asked to keep them for a look.
  if (process.env["CAIRN_E2E_KEEP"] !== "1") {
    for (const name of readdirSync(tmpdir())) {
      if (/^cairn-(e2e-data|e2e-offline|cli|core)-/.test(name)) rmSync(join(tmpdir(), name), { recursive: true, force: true });
    }
  }
}
