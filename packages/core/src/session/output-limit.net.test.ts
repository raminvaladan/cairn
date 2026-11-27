/**
 * A reply cut at the output-token limit (P19 follow-up): two orchestra workers ended their turn on a thinking-only
 * reply with `max_tokens` and left nothing written. The loop must ask again, told to be brief, and give up plainly
 * after three cuts in a row rather than end the turn as if the model had finished.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FakeProvider } from "@cairn/providers/fake";
import { bodies, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";

const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
let k: Kit | undefined;
afterEach(() => {
  k?.close();
  k = undefined;
  resetCallIds();
});

const cut = { reply: { kind: "text" as const, text: "", thinking: "Planning a very long file…", cutAtLimit: true } };
const start = (kit: Kit) => kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: ["C:/work/demo"], mode: "manual", text: "Write the module." }, { onQuestion: "stop" });

describe("a reply cut at the output limit", () => {
  it("is asked again with a note to be brief, and the turn goes on to the real answer", async () => {
    k = await makeKit(fake, {});
    fake.load({ turns: [cut, say("Done in short steps.")] });
    const { outcome: out } = await start(k);
    expect(out.detail ?? "").toBe("");
    expect(out.status).toBe("done");
    expect(out.lastText).toBe("Done in short steps.");
    const sent = bodies(fake);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toContain("hit the output limit");
    expect(JSON.stringify(sent[0])).not.toContain("hit the output limit");
  });

  it("stops with plain words after three cuts in a row instead of ending as if finished", async () => {
    k = await makeKit(fake, {});
    fake.load({ turns: [cut, cut, cut, cut] });
    const { outcome: out } = await start(k);
    expect(out.status).not.toBe("done");
    expect(out.detail ?? "").toContain("output limit");
    expect(bodies(fake)).toHaveLength(4);
  });
});
