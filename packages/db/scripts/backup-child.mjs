// Child of the backup race proof (packages/db/scripts/backup-proof.mjs). Two of these run at once and store the same
// content into the same store; the store's atomic temp+rename must end in exactly one correct file.
import { BackupStore } from "../dist/index.js";

const root = process.argv[2];
const size = Number(process.argv[3] ?? 2_000_000);
if (!root) {
  process.stderr.write("usage: backup-child.mjs <root> [size]\n");
  process.exit(2);
}

// Identical content in both children (same byte, same length) → the same hash.
const bytes = Buffer.alloc(size, 0x5a);
// A tiny jitter so the two writers overlap around the write/rename rather than running strictly in series.
setTimeout(() => {
  const result = new BackupStore(root).put(bytes);
  process.stdout.write(JSON.stringify(result) + "\n");
}, Math.random() * 5);
