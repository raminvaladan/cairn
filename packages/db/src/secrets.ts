/**
 * The secure-storage service for secrets (brief §3.5, §4.3, §5.8). A provider key never travels to a table: the
 * `provider_accounts` row keeps a `secret_ref` (a name), and the key's bytes live here, encrypted.
 *
 * Encryption is a port ({@link Encryptor}); the key material is supplied by whoever has a safe place to keep it.
 * In the packaged app that is Electron's main process: it protects a 32-byte master key with `safeStorage` (OS
 * keychain / Windows DPAPI) and hands the key to the core, which builds {@link createAesGcmEncryptor} over it (the
 * wiring is `apps/desktop/src/main/secure-storage.ts` and the core's `diag.secret.*` handler). `packages/db` never
 * imports Electron, so the seam is the raw key, not `safeStorage` itself.
 *
 * {@link createKeyfileEncryptor} is the **explicit** fallback for headless use (the CLI, tests). It is never chosen
 * by the desktop app, and a caller must ask for it by name. Its key is a file the OS protects by permissions — on
 * Windows the `0o600` mode is ignored, so its only protection there is the user profile's ACL (D-P3-11).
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

const AES_GCM_ALGO = "aes-256-gcm-v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * An AES-256-GCM encryptor over a 32-byte key. The ciphertext layout is `iv(12) || authTag(16) || ciphertext`; a
 * wrong key, or any tampering, fails the GCM tag check on decrypt. The key's safety is the caller's: in the app it
 * is a master key `safeStorage` protects; in {@link createKeyfileEncryptor} it is a key file.
 */
export function createAesGcmEncryptor(key: Uint8Array): Encryptor {
  if (key.length !== 32) throw new Error(`secrets: key must be 32 bytes, got ${key.length}`);
  const keyBuf = Buffer.from(key);
  return {
    algo: AES_GCM_ALGO,
    encrypt(plaintext) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", keyBuf, iv);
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
      const decipher = createDecipheriv("aes-256-gcm", keyBuf, iv);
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

/**
 * The **explicit** headless fallback (D-P3-11): an AES-256-GCM encryptor whose key is read from (or created at)
 * `keyPath`. A caller asks for it by name; the desktop app never does. On Windows the key file's `0o600` is ignored,
 * so its protection there is only the user profile's ACL, not a keychain — stated plainly so it is not mistaken for
 * `safeStorage`-grade protection.
 */
export function createKeyfileEncryptor(keyPath: string, io: KeyIo = defaultKeyIo): Encryptor {
  return createAesGcmEncryptor(loadOrCreateKey(keyPath, io));
}

/**
 * The 32-byte key in a key file, made on first use (D-P3-11). Exported for the headless CLI, which hands it to its core
 * the way main hands the app's `safeStorage`-protected key (P5).
 */
export function loadOrCreateKey(keyPath: string, io: KeyIo = defaultKeyIo): Buffer {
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
