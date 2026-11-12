/**
 * Secret redaction for log records (brief §1 "never in logs", §5.8).
 *
 * Two layers, both applied to every record before it is serialised:
 *  1. by key: a field whose name says it holds a secret is replaced whatever its value looks like;
 *  2. by shape: any string, anywhere, is scanned for values shaped like keys and tokens.
 * A false positive costs a less useful log line; a false negative leaks a key. The patterns lean to the first.
 */

export const REDACTED = "[redacted]";

/** Field names whose values are never logged. Matched against the whole key, case-insensitively. */
const SECRET_KEY =
  /(^|[_-])(api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|secret|client[_-]?secret|password|passwd|pwd|passphrase|authorization|auth|cookie|set[_-]?cookie|session[_-]?id|private[_-]?key|credential|credentials)$/i;
const SECRET_KEY_CAMEL = /(apiKey|accessToken|refreshToken|idToken|clientSecret|privateKey|sessionId|authToken|password|secret|token)$/;

/** Shapes of known credentials, then a generic long-random-string catch-all. */
const SECRET_SHAPES: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g, // Anthropic
  /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/g, // OpenAI and OpenAI-compatible
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\bgsk_[A-Za-z0-9]{20,}/g, // Groq
  /\bhf_[A-Za-z0-9]{20,}/g, // Hugging Face
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, // Authorization header values
  /([?&](?:api[_-]?key|key|token|access_token|auth|signature|sig)=)[^&\s#]+/gi, // secrets in query strings
];

/**
 * A run of 32+ characters from a token alphabet that mixes letters and digits. Pure hex is left alone: hashes are
 * useful in logs and are not secrets (content addresses, commit ids).
 */
const GENERIC_TOKEN = /[A-Za-z0-9_+/=-]{32,}/g;

function looksRandom(s: string): boolean {
  if (/^[0-9a-f]+$/i.test(s)) return false;
  return /[0-9]/.test(s) && /[A-Za-z]/.test(s);
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key) || SECRET_KEY_CAMEL.test(key);
}

export function redactString(input: string): string {
  let out = input;
  for (const re of SECRET_SHAPES) {
    out = out.replace(re, (match, prefix: unknown) => {
      // Patterns with a kept prefix (scheme word or query name) keep it so the line still reads.
      if (typeof prefix === "string" && prefix.length > 0 && match.startsWith(prefix)) return `${prefix}${prefix.endsWith("=") ? "" : " "}${REDACTED}`;
      return REDACTED;
    });
  }
  return out.replace(GENERIC_TOKEN, (m) => (looksRandom(m) ? REDACTED : m));
}

/** Deep copy of `value` with every secret replaced. Cycles and depth are bounded so a log call can never hang. */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "function" || typeof value === "symbol") return `[${typeof value}]`;
    return value;
  }
  if (depth > 8) return "[depth]";
  if (seen.has(value)) return "[cycle]";
  seen.add(value);
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message), stack: value.stack ? redactString(value.stack) : undefined };
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redact(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSecretKey(k) ? REDACTED : redact(v, depth + 1, seen);
  }
  return out;
}
