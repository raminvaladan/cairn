// P18: terminate a real child after writing a prefix of a synthetic project file to Cairn's staging path.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const before = Buffer.from("Previous complete file\n");
const after = Buffer.from("Replacement complete file\n");
const prefixLength = 7;

if (process.argv[2] === "--child") {
  const target = process.argv[3];
  const writeFile = fs.writeFileSync;
  fs.writeFileSync = (path, bytes, options) => {
    if (typeof path !== "string" || !path.endsWith(".cairn-tmp")) return writeFile(path, bytes, options);
    writeFile(path, bytes.subarray(0, prefixLength), options);
    // Signal over the pipe before blocking the child at the partial write.
    fs.writeSync(1, `${basename(path)}\n`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
    throw new Error("The parent did not terminate the fixture at its partial write.");
  };
  syncBuiltinESMExports();
  const { writeConfined } = await import("../dist/fs-tools.js");
  writeConfined(target, after, before, { services: { backup: (bytes) => writeFile(`${target}.backup`, bytes) } }, basename(target));
} else {
  const dir = fs.mkdtempSync(join(tmpdir(), "cairn-p18-file-write-"));
  const target = join(dir, "fixture.txt");
  fs.writeFileSync(target, before);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", target], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  try {
    const [staged] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(15_000) }),
      exited.then(() => { throw new Error("The fixture exited before it reached the staging write."); }),
    ]);
    assert.match(staged, /^\.[a-f0-9]{16}\.cairn-tmp$/);
    assert.equal(child.kill("SIGKILL"), true);
    await exited;
    assert.deepEqual(fs.readFileSync(target), before);
    assert.deepEqual(fs.readFileSync(`${target}.backup`), before);
    assert.deepEqual(fs.readFileSync(join(dir, staged)), after.subarray(0, prefixLength));
    assert.deepEqual(fs.readdirSync(dir).sort(), [staged, "fixture.txt", "fixture.txt.backup"].sort());
    console.log("Project write interrupted: original and backup are intact, incomplete bytes are in a marked .cairn-tmp file.");
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited.catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
