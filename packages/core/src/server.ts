/**
 * The core's message handler, independent of how messages arrive (Electron utility-process port or Node IPC).
 * Every message from main is parsed here, where it enters the core; an invalid one is rejected and logged.
 */
import { join } from "node:path";
import { CoreToMain, MainToCore, PROTOCOL_VERSION, ThemeChoice, issueSummary, type CoreInfo } from "@cairn/protocol";
import type { Logger } from "@cairn/logging";
import { SecretStore, SettingsService, createAesGcmEncryptor, openAndMigrate, type OpenedDatabase } from "@cairn/db";
import { probeSqlite } from "./sqlite-probe.js";
import { CORE_VERSION } from "./version.js";

export interface CoreServerOptions {
  runtime: CoreInfo["runtime"];
  send: (message: CoreToMain) => void;
  log: Logger;
}

export interface CoreServer {
  readonly info: CoreInfo;
  /** Feed one raw message from main. Never throws. */
  handle(raw: unknown): Promise<void>;
  /** Sends the hello that tells main the core is listening. */
  hello(): void;
  /** Closes every database the core opened. */
  close(): void;
}

export function createCoreServer(opts: CoreServerOptions): CoreServer {
  const info: CoreInfo = {
    version: CORE_VERSION,
    pid: process.pid,
    runtime: opts.runtime,
    nodeVersion: process.versions.node,
  };

  // One database per data directory, opened (and migrated) on first use and kept open: the settings service and the
  // secure storage share it. `@cairn/db` lives in the core because Electron's main must not import it (brief §3.1).
  const databases = new Map<string, OpenedDatabase>();
  function database(dir: string): OpenedDatabase {
    let opened = databases.get(dir);
    if (!opened) {
      const dbPath = join(dir, "cairn.db");
      opened = openAndMigrate(dbPath);
      databases.set(dir, opened);
      opts.log.info("database opened", { dbPath });
    }
    return opened;
  }

  // Secure storage: main protects a 32-byte master key with `safeStorage` and sends it as `keyHex`; the core builds
  // an AES-256-GCM encryptor over it and keeps only ciphertext in the `secrets` table.
  const secretStores = new Map<string, SecretStore>();
  function secretStore(dir: string, keyHex: string): SecretStore {
    let store = secretStores.get(dir);
    if (!store) {
      const { db } = database(dir);
      store = new SecretStore(db, createAesGcmEncryptor(Buffer.from(keyHex, "hex")));
      secretStores.set(dir, store);
      const count = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets")?.["n"] ?? -1;
      opts.log.info("secret store opened", { secretRows: count });
    }
    return store;
  }

  /** The stored theme choice; a missing or unreadable value is "system" (the default, brief §6.7 / D-P2b-04). */
  function readTheme(dir: string): ThemeChoice {
    const stored = ThemeChoice.safeParse(new SettingsService(database(dir).db).get(THEME_KEY));
    return stored.success ? stored.data : "system";
  }

  function send(message: CoreToMain): void {
    // Outgoing messages are checked too: a bug here must show up in our tests, not as a coerced message in main.
    const checked = CoreToMain.safeParse(message);
    if (!checked.success) {
      opts.log.error("core produced an invalid message; not sent", { kind: message.kind, issues: issueSummary(checked.error) });
      return;
    }
    opts.send(checked.data);
  }

  async function handle(raw: unknown): Promise<void> {
    const parsed = MainToCore.safeParse(raw);
    if (!parsed.success) {
      const replyTo = readId(raw);
      opts.log.warn("rejected invalid message", {
        boundary: "main→core",
        kind: readKind(raw),
        issues: issueSummary(parsed.error),
      });
      send({
        v: PROTOCOL_VERSION,
        kind: "error",
        ...(replyTo ? { replyTo } : {}),
        code: "invalid_message",
        message: "Message rejected: it does not match the protocol.",
      });
      return;
    }
    const msg = parsed.data;
    try {
      switch (msg.kind) {
        case "ping":
          send({ v: PROTOCOL_VERSION, kind: "pong", replyTo: msg.id, sentAt: msg.sentAt, core: info });
          return;
        case "diag.sqlite": {
          const result = await probeSqlite(msg.dir);
          opts.log.info("sqlite probe", result);
          send({ v: PROTOCOL_VERSION, kind: "diag.sqlite.result", replyTo: msg.id, result });
          return;
        }
        case "diag.secret.set": {
          // Never log the key or the value.
          secretStore(msg.dir, msg.keyHex).set(msg.name, msg.value);
          opts.log.info("secret stored");
          send({ v: PROTOCOL_VERSION, kind: "diag.secret.result", replyTo: msg.id, found: true });
          return;
        }
        case "settings.theme.get": {
          send({ v: PROTOCOL_VERSION, kind: "settings.theme.result", replyTo: msg.id, theme: readTheme(msg.dir) });
          return;
        }
        case "settings.theme.set": {
          new SettingsService(database(msg.dir).db).set(THEME_KEY, msg.theme);
          opts.log.info("theme choice stored", { theme: msg.theme });
          send({ v: PROTOCOL_VERSION, kind: "settings.theme.result", replyTo: msg.id, theme: readTheme(msg.dir) });
          return;
        }
        case "diag.secret.get": {
          const value = secretStore(msg.dir, msg.keyHex).get(msg.name);
          opts.log.info("secret read", { found: value !== undefined });
          send({
            v: PROTOCOL_VERSION,
            kind: "diag.secret.result",
            replyTo: msg.id,
            found: value !== undefined,
            ...(value !== undefined ? { value } : {}),
          });
          return;
        }
      }
    } catch (error) {
      opts.log.error("request failed", { kind: msg.kind, error });
      send({ v: PROTOCOL_VERSION, kind: "error", replyTo: msg.id, code: "internal", message: "The core could not handle the request." });
    }
  }

  return {
    info,
    handle,
    hello: () => send({ v: PROTOCOL_VERSION, kind: "hello", core: info }),
    close: () => {
      for (const { db } of databases.values()) db.close();
      databases.clear();
      secretStores.clear();
    },
  };
}

/** The settings key of the interface theme. */
export const THEME_KEY = "appearance.theme";

/** The id of a rejected message, only if it is itself a valid id, so an error reply can name it. */
function readId(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = (raw as Record<string, unknown>)["id"];
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

/** The kind of a rejected message for the log, only if it is a short plain word (never a payload). */
function readKind(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return typeof raw;
  const value = (raw as Record<string, unknown>)["kind"];
  return typeof value === "string" && /^[a-z.]{1,32}$/.test(value) ? value : undefined;
}
