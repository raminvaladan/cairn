// P3 proof (brief §5.6): two processes store the same backup content at the same moment and the store ends with
// exactly one correct file. Each cycle spawns two child writers of identical content against one store, waits for
// both, then checks there is a single blob under the content address and that its bytes hash to its name. A single
// failure exits non-zero. Run with: pnpm test:backup   (builds the dist first).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CHILD = join(here, "backup-child.mjs");
const CYCLES = Number(process.argv[2] ?? 12);
const SIZE = 2_000_000;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const run = (root) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", CHILD, root, String(SIZE)], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.once("exit", (code) => (code === 0 ? resolve(JSON.parse(out.trim())) : reject(new Error(`child exited ${code}`))));
    child.once("error", reject);
  });

/** Every file (not directory) under `dir`. */
function files(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full));
    else out.push(full);
  }
  return out;
}

let bothWrote = 0;
for (let i = 0; i < CYCLES; i++) {
  const dir = mkdtempSync(join(tmpdir(), "cairn-backup-"));
  const root = join(dir, "backups");
  try {
    const [a, b] = await Promise.all([run(root), run(root)]);
    if (a.hash !== b.hash) {
      console.error(`FAIL cycle ${i}: children disagree on the hash`, { a, b });
      process.exit(1);
    }
    const all = files(root);
    const finals = all.filter((f) => !f.endsWith(".tmp"));
    const temps = all.filter((f) => f.endsWith(".tmp"));
    if (finals.length !== 1 || temps.length !== 0) {
      console.error(`FAIL cycle ${i}: expected one final file and no temp`, { finals, temps });
      process.exit(1);
    }
    const bytes = readFileSync(finals[0]);
    if (sha256(bytes) !== a.hash || statSync(finals[0]).size !== SIZE) {
      console.error(`FAIL cycle ${i}: the stored file is not the expected content`);
      process.exit(1);
    }
    if (a.existed === false && b.existed === false) bothWrote++;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(
  `PASS: ${CYCLES} cycles, two concurrent writers each — always exactly one correct file, no leftover temp ` +
    `(${bothWrote} cycle(s) had both writers rename, replacing identical content).`,
);
