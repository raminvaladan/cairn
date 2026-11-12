/**
 * ULID (brief §3.4): a 26-character, Crockford base32, lexically time-sortable id. No dependency — the whole
 * generator is a page of code, and owning it keeps the event id's ordering (monotonic within a millisecond, so
 * ids sort the same way `seq` does) under test and in our hands.
 *
 *   10 chars of 48-bit millisecond time  +  16 chars of 80-bit randomness.
 */
import { randomFillSync } from "node:crypto";

/** Crockford base32: digits then A–Z without I, L, O, U. */
const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_LEN = 10;
const RANDOM_LEN = 16;

/** Returns `len` random base32 digits (0–31). */
export type Random = (len: number) => number[];

const defaultRandom: Random = (len) => {
  const bytes = randomFillSync(new Uint8Array(len));
  const out = new Array<number>(len);
  // 256 is a whole multiple of 32, so the low five bits of a byte are uniform over 0–31.
  for (let i = 0; i < len; i++) out[i] = (bytes[i] ?? 0) & 31;
  return out;
};

function encodeTime(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0 || ms > 0xffffffffffff) {
    throw new RangeError(`ulid: time out of range: ${ms}`);
  }
  let out = "";
  let n = ms;
  for (let i = 0; i < TIME_LEN; i++) {
    const mod = n % 32;
    out = ENCODING[mod] + out;
    n = (n - mod) / 32;
  }
  return out;
}

/** Adds one to a little-work base32 digit array (last digit is least significant), carrying left. */
function increment(digits: number[]): void {
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = digits[i] ?? 0;
    if (d < 31) {
      digits[i] = d + 1;
      return;
    }
    digits[i] = 0;
  }
  // All digits overflowed within one millisecond (astronomically unlikely); reseed to keep ids unique.
  for (let i = 0; i < digits.length; i++) digits[i] = 0;
}

/**
 * A ULID generator. Clock and randomness are injectable so tests are deterministic. The returned function is
 * monotonic: two ids made in the same millisecond, or across a clock that steps backwards, still sort strictly
 * increasing.
 */
export function createUlid(random: Random = defaultRandom, clock: () => number = Date.now): () => string {
  let lastTime = -1;
  let lastDigits: number[] = [];
  return function ulid(): string {
    const now = clock();
    if (now <= lastTime) {
      increment(lastDigits);
    } else {
      lastTime = now;
      lastDigits = random(RANDOM_LEN);
    }
    let randomPart = "";
    for (const d of lastDigits) randomPart += ENCODING[d];
    return encodeTime(lastTime) + randomPart;
  };
}

/** The process-wide ULID generator. */
export const ulid = createUlid();

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export function isUlid(value: string): boolean {
  return ULID_RE.test(value);
}
