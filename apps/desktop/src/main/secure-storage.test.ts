import { describe, expect, it } from "vitest";
import {
  isSecureStorageAvailable,
  loadOrCreateMasterKey,
  SecureStorageUnavailableError,
  type SafeStorageLike,
  type VaultIo,
} from "./secure-storage.js";

/** A reversible stand-in for Electron's safeStorage. `encryptString` prefixes "enc:" so a test can see it is not plain. */
function fakeSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.concat([Buffer.from("enc:"), Buffer.from(plain, "utf8")]),
    decryptString: (buf) => Buffer.from(buf).subarray(4).toString("utf8"),
  };
}

/** An in-memory VaultIo. */
function memoryIo(): VaultIo & { store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    read: (path) => store.get(path),
    write: (path, bytes) => void store.set(path, Buffer.from(bytes)),
  };
}

describe("secure storage master key", () => {
  it("creates a 32-byte key, persists only the encrypted blob, and reloads the same key", () => {
    const safeStorage = fakeSafeStorage(true);
    const io = memoryIo();
    const keyPath = "C:/data/secure/master.key.enc";

    const key1 = loadOrCreateMasterKey({ safeStorage, keyPath, io });
    expect(key1).toHaveLength(32);

    // Persisted blob exists, is the encrypted form, and does not contain the raw key bytes.
    const blob = io.store.get(keyPath);
    expect(blob).toBeDefined();
    expect(Buffer.from(blob!).subarray(0, 4).toString()).toBe("enc:");
    expect(Buffer.from(blob!).includes(key1)).toBe(false);

    // A second load returns the identical key (so a restart can decrypt what it stored).
    const key2 = loadOrCreateMasterKey({ safeStorage, keyPath, io });
    expect(Buffer.from(key2).equals(key1)).toBe(true);
  });

  it("refuses and writes nothing when OS encryption is unavailable", () => {
    const safeStorage = fakeSafeStorage(false);
    const io = memoryIo();
    expect(isSecureStorageAvailable(safeStorage)).toBe(false);
    expect(() => loadOrCreateMasterKey({ safeStorage, keyPath: "C:/data/master.key.enc", io })).toThrow(
      SecureStorageUnavailableError,
    );
    expect(io.store.size).toBe(0);
  });

  it("reports availability from safeStorage", () => {
    expect(isSecureStorageAvailable(fakeSafeStorage(true))).toBe(true);
  });
});
