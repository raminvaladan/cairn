import { describe, expect, it } from "vitest";
import { canonicalJson, eventChecksum, sha256Hex } from "./checksum.js";
import { assertNoSecret, looksLikeSecret, SecretInColumnError } from "./guard.js";
import { createUlid, isUlid, ulid } from "./ulid.js";

describe("ulid", () => {
  it("is 26 Crockford base32 characters", () => {
    for (let i = 0; i < 100; i++) expect(isUlid(ulid())).toBe(true);
  });

  it("sorts in creation order and is strictly increasing even within one millisecond", () => {
    // A clock frozen at one instant forces the monotonic increment path.
    const make = createUlid(undefined, () => 1_700_000_000_000);
    const ids = Array.from({ length: 500 }, () => make());
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i]! > ids[i - 1]!).toBe(true);
    }
  });

  it("encodes time in the leading 10 characters, so a later time sorts after an earlier one", () => {
    let t = 1_700_000_000_000;
    const make = createUlid(
      () => Array.from({ length: 16 }, () => 0),
      () => t,
    );
    const a = make();
    t = 1_700_000_001_000;
    const b = make();
    expect(b.slice(0, 10) > a.slice(0, 10)).toBe(true);
  });

  it("is deterministic given a fixed clock and randomness", () => {
    const rng = (): number[] => Array.from({ length: 16 }, (_, i) => i % 32);
    expect(createUlid(rng, () => 42)()).toBe(createUlid(rng, () => 42)());
  });
});

describe("canonicalJson", () => {
  it("sorts object keys so the same logical value always encodes the same way", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJson({ a: 2, b: 1 })).toBe('{"a":2,"b":1}');
  });

  it("preserves array order and nests", () => {
    expect(canonicalJson({ z: [3, 2, 1], a: { y: 1, x: 2 } })).toBe('{"a":{"x":2,"y":1},"z":[3,2,1]}');
  });

  it("drops undefined properties and rejects non-finite numbers", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
  });
});

describe("eventChecksum", () => {
  const base = {
    id: "01JBXR8Z0000000000000000AA",
    sessionId: "01JBXR8Z0000000000000000BB",
    seq: 0,
    type: "message.user",
    v: 1,
    ts: "2026-11-12T00:00:00.000Z",
    turnId: null,
    stepId: null,
    parentId: null,
    payload: { text: "hi", attachments: [], lang: "en" },
  };

  it("is a 64-char hex sha256 and is stable", () => {
    const c = eventChecksum(base);
    expect(c).toMatch(/^[0-9a-f]{64}$/);
    expect(eventChecksum({ ...base })).toBe(c);
  });

  it("changes when any covered field changes", () => {
    const c = eventChecksum(base);
    expect(eventChecksum({ ...base, seq: 1 })).not.toBe(c);
    expect(eventChecksum({ ...base, payload: { text: "bye", attachments: [], lang: "en" } })).not.toBe(c);
  });

  it("agrees with a hand-computed sha256 over the canonical encoding", () => {
    expect(eventChecksum(base)).toBe(sha256Hex(canonicalJson(base)));
  });
});

describe("secret guard", () => {
  it("recognises common credential shapes (fake values)", () => {
    expect(looksLikeSecret("sk-ant-api03-" + "A".repeat(40))).toBe(true);
    expect(looksLikeSecret("ghp_" + "b".repeat(36))).toBe(true);
    expect(looksLikeSecret("AKIA" + "ABCDEFGHIJKLMNOP")).toBe(true);
    expect(looksLikeSecret("-----BEGIN RSA PRIVATE KEY-----")).toBe(true);
    expect(looksLikeSecret("just a normal label")).toBe(false);
  });

  it("throws when a secret-shaped string is nested anywhere in a value", () => {
    expect(() => assertNoSecret("models", { a: { b: ["ok", "sk-" + "c".repeat(30)] } })).toThrow(SecretInColumnError);
    expect(() => assertNoSecret("models", { a: "fine", n: 3 })).not.toThrow();
  });
});
