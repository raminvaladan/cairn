import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { matchesInstallerChecksum, verifyInstaller } from "./updates.js";

vi.mock("electron", () => ({ app: {}, dialog: {} }));

test("a changed update payload fails the digest and an unsigned file fails closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cairn-p17-signature-"));
  try {
    const path = join(dir, "candidate.exe");
    const clean = "synthetic update bytes";
    const sha512 = createHash("sha512").update(clean).digest("base64");
    writeFileSync(path, clean);
    expect(await matchesInstallerChecksum(path, sha512)).toBe(true);
    writeFileSync(path, `${clean} changed`);
    expect(await matchesInstallerChecksum(path, sha512)).toBe(false);
    if (process.platform === "win32") expect(await verifyInstaller(["Test publisher only"], path)).toMatch(/could not verify/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
