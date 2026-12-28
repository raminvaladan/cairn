import { expect, it } from "vitest";
import { SessionOp, SessionOpResult } from "@cairn/protocol";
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
