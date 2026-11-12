/**
 * The content-addressed backup store (brief §3.5, §5.6). A file's bytes are kept under their own SHA-256, so the
 * same content is stored once and a write's "before" state can always be restored byte for byte (the rewind of
 * §5.6, built in P6). The project's working files themselves are never stored in the database — only these hashes.
 *
 * Layout: `<root>/<first two hex>/<full sha256>`. Writes are atomic (temp file then rename), so a writer that stops
 * mid-write leaves at most a `.tmp` file and never a final-named, half-written blob. Reads verify the hash, so a
 * damaged blob is caught, not silently returned. The filesystem is a seam so the atomicity can be tested by
 * construction.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "./checksum.js";

export interface PutResult {
  /** The content address: a lower-case hex SHA-256. */
  hash: string;
  /** Size in bytes. */
  bytes: number;
  /** Whether this content was already stored (a duplicate write did nothing). */
  existed: boolean;
}

/** The filesystem operations the store makes, injectable so atomicity can be proven deterministically. */
export interface BackupFs {
  exists(path: string): boolean;
  mkdirRecursive(dir: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  rename(from: string, to: string): void;
  readFile(path: string): Uint8Array;
  size(path: string): number | undefined;
  remove(path: string): void;
}

const nodeFs: BackupFs = {
  exists: (p) => existsSync(p),
  mkdirRecursive: (d) => void mkdirSync(d, { recursive: true }),
  writeFile: (p, b) => writeFileSync(p, b),
  rename: (f, t) => renameSync(f, t),
  readFile: (p) => readFileSync(p),
  size: (p) => {
    try {
      return statSync(p).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  remove: (p) => rmSync(p, { force: true }),
};

/** Thrown when a stored blob's bytes do not hash to the name it is stored under (a damaged file). */
export class CorruptBackupError extends Error {
  constructor(readonly hash: string) {
    super(`Backup ${hash} is damaged: its bytes do not match its content address.`);
    this.name = "CorruptBackupError";
  }
}

export class BackupStore {
  readonly #fs: BackupFs;

  constructor(
    readonly root: string,
    fs: BackupFs = nodeFs,
  ) {
    this.#fs = fs;
  }

  /** The absolute path a given hash lives at. */
  pathFor(hash: string): string {
    return join(this.root, hash.slice(0, 2), hash);
  }

  has(hash: string): boolean {
    return this.#fs.exists(this.pathFor(hash));
  }

  /** Store `bytes`, returning its hash. A repeat of the same content is a no-op (`existed: true`). */
  put(bytes: Uint8Array): PutResult {
    const hash = sha256Hex(bytes);
    const dest = this.pathFor(hash);
    if (this.#fs.exists(dest)) return { hash, bytes: bytes.length, existed: true };
    this.#fs.mkdirRecursive(join(this.root, hash.slice(0, 2)));
    const temp = `${dest}.${randomBytes(6).toString("hex")}.tmp`;
    this.#fs.writeFile(temp, bytes);
    try {
      this.#fs.rename(temp, dest);
    } catch (error) {
      // A racing writer may have created `dest` first; its content is identical (same hash), so drop our temp and
      // accept theirs. If `dest` still is not there, the rename genuinely failed: clean up and rethrow.
      this.#fs.remove(temp);
      if (!this.#fs.exists(dest)) throw error;
      return { hash, bytes: bytes.length, existed: true };
    }
    return { hash, bytes: bytes.length, existed: false };
  }

  /** Retrieve content by hash, verifying it still hashes to that address. Throws {@link CorruptBackupError} if not. */
  get(hash: string): Uint8Array {
    const bytes = this.#fs.readFile(this.pathFor(hash));
    if (sha256Hex(bytes) !== hash) throw new CorruptBackupError(hash);
    return bytes;
  }

  /** The stored size of a hash, or `undefined` if absent. */
  size(hash: string): number | undefined {
    return this.#fs.size(this.pathFor(hash));
  }
}
