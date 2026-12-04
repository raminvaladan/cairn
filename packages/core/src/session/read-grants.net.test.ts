import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { FakeProvider } from "@cairn/providers/fake";
import { calls, KEY, makeKit, say, type Kit } from "../__test__/kit.js";

const fake = new FakeProvider({ script: {} });
let kit: Kit;
let project: string;
let external: string;
let chosenFolder: string;
let sessionId = "";
const events: StoredEvent[] = [];

beforeAll(async () => {
  await fake.start(7313);
  project = mkdtempSync(join(tmpdir(), "cairn-read-grant-project-"));
  external = mkdtempSync(join(tmpdir(), "cairn-read-grant-external-"));
  writeFileSync(join(external, "one.txt"), "first synthetic file\n");
  writeFileSync(join(external, "two.txt"), "second synthetic file\n");
  kit = await makeKit(fake, { realTools: true });
});

afterAll(async () => {
  kit?.close();
  if (project) rmSync(project, { recursive: true, force: true });
  if (external) rmSync(external, { recursive: true, force: true });
  if (chosenFolder) rmSync(chosenFolder, { recursive: true, force: true });
  await fake.stop();
});

it("grants a requested external folder for session reads only", async () => {
  fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: [
    calls({ name: "request_folder_access", args: { path: external, reason: "Inspect the requested folder", mode: "read" } }),
    calls({ name: "read_file", args: { path: join(external, "one.txt") } }),
    calls({ name: "read_file", args: { path: join(external, "two.txt") } }),
    calls({ name: "write_file", args: { path: join(external, "one.txt"), content: "must not change" } }),
    say("Finished reading the two files.")
  ] });
  const pending = kit.agent.run({ action: "start", title: "read grants", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [project], mode: "bypass", text: `Read ${join(external, "one.txt")} and ${join(external, "two.txt")}.` }, {
    onQuestion: "wait", onAccepted: (id) => { sessionId = id; }, onEvent: (e) => {
      events.push(e);
      if (e.type === "permission.asked" && e.payload.readFolderScope) setTimeout(() => kit.agent.answer(sessionId, "allow session"), 0);
    }
  });
  await pending;
  const asked = events.find((e) => e.type === "permission.asked");
  expect(asked?.type === "permission.asked" && asked.payload.readFolderScope).toBe(true);
  const results = events.filter((e) => e.type === "tool.result");
  expect(results.filter((e) => e.type === "tool.result" && e.payload.ok)).toHaveLength(3);
  const write = events.find((e) => e.type === "guard.refused" && e.payload.guard === "confinement");
  expect(write).toBeDefined();
  expect(readFileSync(join(external, "one.txt"), "utf8")).toBe("first synthetic file\n");

  chosenFolder = mkdtempSync(join(tmpdir(), "cairn-read-grant-chosen-"));
  const chosen = join(chosenFolder, "chosen.txt");
  const sibling = join(chosenFolder, "sibling.txt");
  writeFileSync(chosen, "chosen contents\n");
  writeFileSync(sibling, "sibling contents\n");
  fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: [
    calls({ name: "request_folder_access", args: { path: chosen, reason: "Read the requested file only", mode: "read" } }),
    calls({ name: "read_file", args: { path: chosen } }),
    calls({ name: "read_file", args: { path: sibling } }),
    say("Read the named file only.")
  ] });
  const before = events.length;
  await kit.agent.run({ action: "send", sessionId, text: `Please inspect only "${chosen}".` }, {
    onQuestion: "stop", onEvent: (e) => events.push(e)
  });
  const secondTurn = events.slice(before);
  expect(secondTurn.filter((e) => e.type === "permission.asked")).toHaveLength(0);
  expect(secondTurn.some((e) => e.type === "tool.result" && e.payload.ok && e.payload.output.includes("chosen contents"))).toBe(true);
  expect(secondTurn.some((e) => e.type === "guard.refused" && e.payload.guard === "confinement")).toBe(true);
  expect(readFileSync(chosen, "utf8")).toBe("chosen contents\n");
  expect(readFileSync(sibling, "utf8")).toBe("sibling contents\n");
});
