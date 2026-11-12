/**
 * Secure storage in the main process (brief §3.2, §3.5). `packages/db` must not import Electron, so the encryption
 * key is kept here: main protects a 32-byte master key with Electron's `safeStorage` (OS keychain / Windows DPAPI)
 * and hands it to the core, which encrypts each secret's bytes with it (`createAesGcmEncryptor`) and stores only
 * ciphertext. This is envelope encryption: `safeStorage` protects the key, the key protects the secrets.
 *
 * On disk under the data directory there is only the `safeStorage`-encrypted master-key blob; the raw key exists in
 * memory alone, and the secrets database holds ciphertext. When the OS cannot encrypt, this refuses and says so — it
 * never silently falls back to a weaker scheme (the keyfile fallback is explicit and for the CLI only, D-P3-11).
 *
 * `safeStorage` is injected (not imported here) so the vault is unit-tested without Electron.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The slice of Electron's `safeStorage` the vault uses. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Uint8Array;
  decryptString(encrypted: Buffer): string;
}

/** The filesystem calls the vault makes, injectable for tests. */
export interface VaultIo {
  read(path: string): Uint8Array | undefined;
  write(path: string, bytes: Uint8Array): void;
}

const defaultIo: VaultIo = {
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
  },
};

/** Thrown when the OS cannot encrypt, so no key is stored and the caller must tell the user plainly. */
export class SecureStorageUnavailableError extends Error {
  constructor() {
    super(
      "This system's secure storage (OS keychain / Windows DPAPI) is not available, so Cairn will not store a " +
        "provider key. Sign in to the OS user account, or use the CLI with its explicit key-file option.",
    );
    this.name = "SecureStorageUnavailableError";
  }
}

/** Is the OS able to encrypt right now? */
export function isSecureStorageAvailable(safeStorage: SafeStorageLike): boolean {
  return safeStorage.isEncryptionAvailable();
}

/**
 * Load the master key, or create and persist it on first use. The key's bytes are never written to disk in the
 * clear: only the `safeStorage`-encrypted blob is. Throws {@link SecureStorageUnavailableError} if the OS cannot
 * encrypt. Returns the 32 raw key bytes (the caller passes them to the core as hex).
 */
export function loadOrCreateMasterKey(
  options: { safeStorage: SafeStorageLike; keyPath: string; io?: VaultIo },
): Buffer {
  const { safeStorage, keyPath, io = defaultIo } = options;
  if (!safeStorage.isEncryptionAvailable()) throw new SecureStorageUnavailableError();

  const blob = io.read(keyPath);
  if (blob) {
    const key = Buffer.from(safeStorage.decryptString(Buffer.from(blob)), "base64");
    if (key.length !== 32) throw new Error("secure storage: stored master key is not 32 bytes");
    return key;
  }

  const key = randomBytes(32);
  io.write(keyPath, safeStorage.encryptString(key.toString("base64")));
  return key;
}
