import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { app, dialog, type BrowserWindow } from "electron";
import type { Logger } from "@cairn/logging";

const run = promisify(execFile);
const SIGNATURE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$signature = Get-AuthenticodeSignature -LiteralPath $env:CAIRN_UPDATE_PATH",
  "if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) { exit 1 }",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "$cert = $signature.SignerCertificate",
  "@($cert.Subject, $cert.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)) | ConvertTo-Json -Compress",
].join("\n");

export async function matchesInstallerChecksum(path: string, sha512: string): Promise<boolean> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("base64") === sha512;
}

export async function verifyInstaller(publishers: readonly string[], path: string): Promise<string | null> {
  if (!publishers.length) return "The release has no configured signing publisher.";
  try {
    const windows = process.env["SystemRoot"] ?? "C:\\Windows";
    const shell = join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = await run(shell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(SIGNATURE_SCRIPT, "utf16le").toString("base64")], {
      timeout: 20_000,
      windowsHide: true,
      env: { ...process.env, CAIRN_UPDATE_PATH: path },
    });
    const names: unknown = JSON.parse(result.stdout);
    if (Array.isArray(names) && publishers.some((publisher) => names.includes(publisher))) return null;
    return "The update installer was signed by a different publisher.";
  } catch {
    return "Windows could not verify the update installer's signature.";
  }
}

export function signedUpdatePublisher(): string | undefined {
  if (!app.isPackaged || process.platform !== "win32" || process.env["PORTABLE_EXECUTABLE_DIR"]) return undefined;
  try {
    const config = JSON.parse(readFileSync(join(process.resourcesPath, "distribution", "update-policy.json"), "utf8")) as { publisher?: unknown };
    return typeof config.publisher === "string" && config.publisher ? config.publisher : undefined;
  } catch {
    return undefined;
  }
}

/** Electron Builder v26's generic NSIS updater for builds provisioned with a trusted publisher. */
export async function startUpdates(publisher: string, o: { window: () => BrowserWindow | undefined; busy: () => boolean; log: Logger }): Promise<void> {
  const { NsisUpdater } = await import("electron-updater");
  const updater = new NsisUpdater();
  updater.logger = null;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.autoInstallOnAppQuit = false;
  // electron-updater checks the release's SHA-512. Require a verified Authenticode signature as well.
  updater.verifyUpdateCodeSignature = (_, path) => verifyInstaller([publisher], path);
  updater.on("error", (error) => o.log.warn("Cairn update refused or unavailable", { error }));
  let downloaded: { path: string; sha512: string } | undefined;
  updater.on("update-downloaded", (event) => {
    const expected = event.files.find((file) => /\.exe(?:$|\?)/i.test(file.url));
    if (expected) downloaded = { path: event.downloadedFile, sha512: expected.sha512 };
  });

  const check = async () => {
    try {
      if (!downloaded) {
        const update = await updater.checkForUpdates();
        if (update?.downloadPromise) await update.downloadPromise;
      }
      const win = o.window();
      if (downloaded && win?.isFocused() && !o.busy()) {
        const result = await dialog.showMessageBox(win, {
          type: "info",
          title: "Cairn Code update",
          message: "A verified Cairn Code update is ready.",
          detail: "Restart Cairn Code to install it.",
          buttons: ["Restart and update", "Later"],
          defaultId: 0,
          cancelId: 1,
        });
        if (result.response === 0 && !o.busy()) {
          const valid = await matchesInstallerChecksum(downloaded.path, downloaded.sha512);
          const signature = valid ? await verifyInstaller([publisher], downloaded.path) : "The update installer checksum changed.";
          if (signature) {
            o.log.warn("staged update refused", { reason: signature });
            await dialog.showMessageBox(win, { type: "warning", message: "Cairn Code kept the current version.", detail: signature });
          } else if (!o.busy()) updater.quitAndInstall(false, true);
        }
      }
    } catch (error) {
      o.log.warn("Cairn update check did not finish", { error });
    }
  };
  setTimeout(() => void check(), 30_000).unref();
  setInterval(() => void check(), 6 * 60 * 60_000).unref();
}
