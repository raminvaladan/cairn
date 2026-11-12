/**
 * The secure-storage service for secrets (brief §3.5, §4.3, §5.8). A provider key never travels to a table: the
 * `provider_accounts` row keeps a `secret_ref` (a name), and the key's bytes live here, encrypted.
 *
 * Encryption is a port. In the packaged app the main process injects an {@link Encryptor} backed by Electron's
 * `safeStorage` (OS keychain / Windows DPAPI); that wiring is a later phase, kept out of `packages/db` because core
 * and db never import Electron. For the CLI and for tests, {@link createKeyfileEncryptor} gives a real AES-256-GCM
 * encryptor whose key is a file the OS protects by permissions — weaker than a keychain, and said so plainly.
 *
 * The `secrets` table holds only ciphertext. The P3 proof plants a marker key, stores it here, and finds its
 * plaintext in no table.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { CairnDatabase, Row } from "./sqlite.js";

/** Encrypts and decrypts opaque bytes. Implementations must bind the ciphertext to a key only this machine holds. */
export interface Encryptor {
  /** An identifier for the scheme, stored beside the ciphertext so a future scheme can be told apart. */
  readonly algo: string;
  encrypt(plaintext: Uint8Array): Uint8Array;
  decrypt(ciphertext: Uint8Array): Uint8Array;
}

const KEYFILE_ALGO = "aes-256-gcm-keyfile-v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * An AES-256-GCM encryptor whose 32-byte key is read from (or created at) `keyPath`, written with owner-only
 * permissions. The ciphertext layout is `iv(12) || authTag(16) || ciphertext`.
 *
 * This is the headless fallback. It protects a secret at rest against another user on the machine only as far as the
 * file's permissions do; it is not a hardware or keychain-backed secret. The app uses `safeStorage` instead.
 */
export function createKeyfileEncryptor(keyPath: string, io = defaultKeyIo): Encryptor {
  const key = loadOrCreateKey(keyPath, io);
  return {
    algo: KEYFILE_ALGO,
    encrypt(plaintext) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, body]);
    },
    decrypt(ciphertext) {
      const buf = Buffer.from(ciphertext);
      if (buf.length < IV_BYTES + TAG_BYTES) throw new Error("secrets: ciphertext too short");
      const iv = buf.subarray(0, IV_BYTES);
      const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
      const body = buf.subarray(IV_BYTES + TAG_BYTES);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]);
    },
  };
}

/** The filesystem calls the keyfile encryptor makes, injectable for tests. */
export interface KeyIo {
  read(path: string): Uint8Array | undefined;
  write(path: string, bytes: Uint8Array): void;
}

const defaultKeyIo: KeyIo = {
  read(path) {
    try {
      return readFileSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  write(path, bytes) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // chmod is a best effort on Windows; the file is still created owner-only by the OS default ACL.
    }
  },
};

function loadOrCreateKey(keyPath: string, io: KeyIo): Buffer {
  const existing = io.read(keyPath);
  if (existing) {
    if (existing.length !== 32) throw new Error(`secrets: key file ${keyPath} is not 32 bytes`);
    return Buffer.from(existing);
  }
  const key = randomBytes(32);
  io.write(keyPath, key);
  return key;
}

/** Stores and retrieves named secrets as ciphertext in the `secrets` table. */
export class SecretStore {
  readonly #db: CairnDatabase;
  readonly #enc: Encryptor;
  readonly #now: () => string;

  constructor(db: CairnDatabase, encryptor: Encryptor, options: { now?: () => string } = {}) {
    this.#db = db;
    this.#enc = encryptor;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** Encrypt and store a secret under `name`, replacing any existing one. */
  set(name: string, plaintext: string | Uint8Array): void {
    const bytes = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
    const ciphertext = this.#enc.encrypt(bytes);
    const now = this.#now();
    this.#db.run(
      `INSERT INTO secrets (name, ciphertext, algo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext, algo = excluded.algo, updated_at = excluded.updated_at`,
      name,
      ciphertext,
      this.#enc.algo,
      now,
      now,
    );
  }

  /** The secret under `name` as bytes, or `undefined`. */
  getBytes(name: string): Uint8Array | undefined {
    const row = this.#db.get<Row>("SELECT ciphertext FROM secrets WHERE name = ?", name);
    if (!row) return undefined;
    return this.#enc.decrypt(row["ciphertext"] as Uint8Array);
  }

  /** The secret under `name` as a UTF-8 string, or `undefined`. */
  get(name: string): string | undefined {
    const bytes = this.getBytes(name);
    return bytes === undefined ? undefined : Buffer.from(bytes).toString("utf8");
  }

  has(name: string): boolean {
    return this.#db.get("SELECT 1 AS one FROM secrets WHERE name = ?", name) !== undefined;
  }

  delete(name: string): void {
    this.#db.run("DELETE FROM secrets WHERE name = ?", name);
  }

  /** The names of every stored secret (never the values). */
  list(): string[] {
    return this.#db.all<Row>("SELECT name FROM secrets ORDER BY name ASC").map((r) => r["name"] as string);
  }
}
