/**
 * Canonical JSON and the event checksum (brief §3.4). An event's `checksum` is the SHA-256 of a canonical encoding
 * of its envelope (every field except `checksum`) and payload, so the integrity check can recompute it and catch a
 * corrupted or tampered row. Canonical means: object keys sorted, no insignificant whitespace, so the same logical
 * event always hashes the same way regardless of how it was assembled.
 */
import { createHash } from "node:crypto";

/** Deterministic JSON: object keys sorted ascending, arrays in order. Rejects values JSON cannot represent losslessly. */
export function canonicalJson(value: unknown): string {
  return encode(value);
}

function encode(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: non-finite number ${value}`);
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(encode).join(",")}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${encode(obj[k])}`).join(",")}}`;
    }
    default:
      // bigint, undefined, function, symbol
      throw new TypeError(`canonicalJson: unsupported value of type ${typeof value}`);
  }
}

/** Lower-case hex SHA-256 of a string or buffer. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Fields the checksum covers: the whole envelope except `checksum` itself, with the payload. */
export interface ChecksumInput {
  id: string;
  sessionId: string;
  seq: number;
  type: string;
  v: number;
  ts: string;
  turnId: string | null;
  stepId: string | null;
  parentId: string | null;
  payload: unknown;
}

/** The SHA-256 over the canonical encoding of an event's envelope-without-checksum and payload. */
export function eventChecksum(input: ChecksumInput): string {
  return sha256Hex(canonicalJson(input));
}
