/**
 * The no-secret-in-a-table guard (brief §3.5, §5.8). Defence in depth behind the real guarantee, which is structural:
 * the `provider_accounts` and `models` tables have no column for a secret, and keys live only in the secure-storage
 * service as ciphertext (see `secrets.ts`). This guard additionally refuses to write a value that looks like a key
 * into a domain row, so an accidental misuse fails loudly rather than silently persisting a secret.
 *
 * It is applied to domain repositories, never to event payloads (which are redacted upstream, brief §3.4) nor to the
 * ciphertext the secret store writes.
 */

/** Shapes of well-known credentials. Matching is on structure, not on any real value. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{16,}/, // Anthropic
  /\bsk-[A-Za-z0-9]{20,}/, // OpenAI and compatible
  /\bghp_[A-Za-z0-9]{20,}/, // GitHub personal access token
  /\bgithub_pat_[A-Za-z0-9_]{20,}/, // GitHub fine-grained token
  /\bgho_[A-Za-z0-9]{20,}/, // GitHub OAuth token
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{20,}/, // Google API key
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/, // Slack token
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/, // PEM private key
];

/** Does this string contain anything shaped like a credential? */
export function looksLikeSecret(value: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(value));
}

/** Thrown when a secret-shaped value is about to be written to a domain table. */
export class SecretInColumnError extends Error {
  constructor(readonly where: string) {
    super(
      `Refusing to write a secret-shaped value to ${where}. Secrets go to the secure-storage service (secrets.ts), ` +
        `never to a table (brief §3.5).`,
    );
    this.name = "SecretInColumnError";
  }
}

/**
 * Throw {@link SecretInColumnError} if any string reachable from `value` looks like a secret. `where` names the
 * table and column for the error.
 */
export function assertNoSecret(where: string, value: unknown): void {
  scan(where, value, 0);
}

function scan(where: string, value: unknown, depth: number): void {
  if (depth > 64) return;
  if (typeof value === "string") {
    if (looksLikeSecret(value)) throw new SecretInColumnError(where);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) scan(where, item, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) scan(where, item, depth + 1);
  }
}
