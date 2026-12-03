import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { BackupStore, openAndMigrate, sha256Hex } from "@cairn/db";
import { createLogger } from "@cairn/logging";
import { Catalog, openaiAdapter } from "@cairn/providers";
import { ProviderService } from "../providers.js";
import { Agent } from "./agent.js";

it("records an image-only provider completion and retrieves the same image after a core restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cairn-media-"));
  const dbPath = join(dir, "cairn.db");
  const png = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAIklEQVR4nGNkYPjPQApgIkk1w6gG4gATkergYFQDMYBkDQA+MAEfkNKbXAAAAABJRU5ErkJggg==";
  const hash = sha256Hex(Buffer.from(png, "base64"));
  const log = createLogger({ name: "test", src: "core" });
  const catalog = Catalog.bundled();
  let opened = openAndMigrate(dbPath);
  const createProvider = () => new ProviderService({
    opened, catalog, log,
    secrets: () => { throw new Error("This test never reads provider credentials."); },
    systemProxy: async () => ({ kind: "direct" }),
  });
  const createAgent = (providers: ProviderService) => new Agent({
    opened, providers, log, backups: new BackupStore(join(dir, "backups")), os: "Windows",
  });

  try {
    const providers = createProvider();
    const account = opened.repos.providers.createAccount({ provider: "custom", label: "Fixture", format: "openai" });
    const passport = catalog.passportFor("custom", "openai", { id: "image-fixture", chatImageOutput: true });
    opened.repos.providers.addModel({
      providerAccountId: account.id, modelKey: passport.modelKey, displayName: "Image fixture", passport, enabled: true,
    });
    const message = { images: [{ type: "image_url", image_url: { url: "data:image/png;base64," + png } }] };
    const raw = openaiAdapter.parseResponse({ choices: [{ message, finish_reason: "stop" }] });
    const media = raw.filter((event) => event.type === "media");
    vi.spyOn(providers, "chat").mockImplementation(async function* () {
      await Promise.resolve();
      yield {
        type: "done",
        result: {
          message: { role: "assistant", content: [] }, media, stopReason: "end", attempts: [],
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, estimated: false },
          timing: { totalMs: 1 },
        },
      };
    });
    const { sessionId } = await createAgent(providers).run(
      { action: "start", title: "Image fixture", mode: "manual", folders: [dir], text: "Generate an image.", model: { accountId: account.id, modelKey: passport.modelKey } },
      { onQuestion: "stop" },
    );
    opened.db.close();
    opened = openAndMigrate(dbPath);
    const replay = opened.events.read(sessionId);
    expect(replay.find((event) => event.type === "message.model.completed")).toMatchObject({
      payload: { content: [], media: [{ hash, mediaType: "image/png" }] },
    });
    expect(JSON.stringify(replay)).not.toContain(png);
    const agent = createAgent(createProvider());
    expect(agent.media(sessionId, hash)).toBe(png);
    expect(agent.media(sessionId, "0".repeat(64))).toBeNull();
  } finally {
    opened.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
