import { expect, it } from "vitest";
import { SessionOp, SessionOpResult } from "@cairn/protocol";
import { Announcements, acceptsTranscript, notice, voiceControl } from "./voiceSession";
import { Timeline } from "../lib/timeline";
import { wav } from "./Voice";

it("encodes partial audio as mono PCM and preserves mixed Persian text across IPC", () => {
  const samples = Int16Array.of(-32767, 0, 32767);
  const bytes = Uint8Array.from(atob(wav(samples)), char => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("RIFF");
  expect(view.getUint32(4, true)).toBe(bytes.length - 8);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint32(24, true)).toBe(16000);
  expect(view.getUint32(40, true)).toBe(6);
  expect(view.getInt16(44, true)).toBe(-32767);
  const text = "تابع parseHTTP() را اصلاح کن";
  const result = { op: "upfork.voice", output: { text } };
  expect(SessionOpResult.parse(result)).toEqual(result);
  expect(SessionOpResult.safeParse({ ...result, token: "fixture" }).success).toBe(false);
  expect(SessionOp.safeParse({ op: "upfork.voice.options", token: "fixture" }).success).toBe(false);
});


it("announces only fresh events for the subscribed session, even on restore", () => {
  const timeline = new Timeline();
  timeline.openTurn = { turnId: "turn", startedAt: 0, steps: 0, cost: 0, tokensOut: 0 };
  const working = notice(timeline, true);
  const a = new Announcements("a", working);
  const b = new Announcements("b", undefined);
  expect(a.next("a", working, true)).toBeUndefined();
  expect(b.next("a", working, true)).toBeUndefined();
  expect(b.next("b", working, true)).toBe("The agent is working.");
  timeline.waiting = { kind: "question", callId: "private" };
  const question = notice(timeline, true);
  expect(a.next("b", question, true)).toBeUndefined();
  expect(a.next("a", question, true)).toBe("The agent has a question.");
  expect(a.next("a", question, true)).toBeUndefined();
  expect(b.next("b", question, false)).toBeUndefined();
  expect(b.next("b", question, true)).toBeUndefined();
  timeline.waiting = { kind: "permission", callId: "command" };
  expect(a.next("a", notice(timeline, true), true)).toBe("Review the permission request on screen.");
  timeline.waiting = undefined;
  timeline.openTurn = undefined;
  timeline.lastTurnEnd = { reason: "error", detail: "private information" };
  timeline.lastTurnEndId = "end1";
  const failure = notice(timeline, false);
  expect(a.next("a", failure, true)).toBe("The turn ended with an error.");
  expect(new Announcements("a", failure).next("a", failure, true)).toBeUndefined();
  timeline.lastTurnEnd = { reason: "stop" };
  timeline.lastTurnEndId = "end2";
  expect(a.next("a", notice(timeline, false), true)).toBe("The turn is complete.");
  expect(a.next("a", failure, true)).toBeUndefined();
});

it("keeps speech as draft material in its original agent and only recognizes local controls", () => {
  expect(acceptsTranscript("a", "b", true)).toBe(false);
  expect(acceptsTranscript("a", "a", false)).toBe(false);
  expect(acceptsTranscript("a", "a", true)).toBe(true);
  for (const text of ["approve", "yes", "send", "تأیید", "stop voice and approve", "switch to agent b"])
    expect(voiceControl(text)).toBeUndefined();
  expect(voiceControl("حالت سکوت")).toBe("quiet");
  expect(voiceControl("Stop voice.")).toBe("stop");
});
