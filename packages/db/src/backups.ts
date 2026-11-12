/**
 * The content-addressed backup store (brief §3.5, §5.6). A file's bytes are kept under their own SHA-256, so the
 * same content is stored once and a write's "before" state can always be restored byte for byte (the rewind of
 * §5.6, built in P6). The project's working files themselves are never stored in the database — only these hashes.
 *
 * Layout: `<root>/<first two hex>/<full sha256>`. Writes are atomic (temp file then rename), so a crash never
 * leaves a half-written, wrongly-named blob.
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

export class BackupStore {
  constructor(readonly root: string) {}

  /** The absolute path a given hash lives at. */
  pathFor(hash: string): string {
    return join(this.root, hash.slice(0, 2), hash);
  }

  has(hash: string): boolean {
    return existsSync(this.pathFor(hash));
  }

  /** Store `bytes`, returning its hash. A repeat of the same content is a no-op (`existed: true`). */
  put(bytes: Uint8Array): PutResult {
    const hash = sha256Hex(bytes);
    const dest = this.pathFor(hash);
    if (existsSync(dest)) return { hash, bytes: bytes.length, existed: true };
    mkdirSync(join(this.root, hash.slice(0, 2)), { recursive: true });
    const temp = `${dest}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temp, bytes);
    try {
      renameSync(temp, dest);
    } catch (error) {
      // A racing writer may have created `dest` first; its content is identical, so drop our temp and accept theirs.
      rmSync(temp, { force: true });
      if (!existsSync(dest)) throw error;
      return { hash, bytes: bytes.length, existed: true };
    }
    return { hash, bytes: bytes.length, existed: false };
  }

  /** Retrieve content by hash, or throw if it is not stored. */
  get(hash: string): Uint8Array {
    return readFileSync(this.pathFor(hash));
  }

  /** The stored size of a hash, or `undefined` if absent. */
  size(hash: string): number | undefined {
    try {
      return statSync(this.pathFor(hash)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}
