/**
 * The credentials check of brief §5.8: before a file that looks like credentials is sent to a provider, the person is
 * asked — in every mode. Detection is by **name** (`.env`, key files, token files) and by **content shape** (private
 * key blocks, cloud keys, high-entropy secret assignments), so a credentials file named `config.txt` is still caught.
 *
 * Nothing of the file's content is returned from here beyond a short, generic reason ("a private key block",
 * "an API-key-shaped value") — never the value — because the reason is written to the permission question and must not
 * leak the secret into the log (brief §5.8, THREAT-MODEL U4). The content patterns are tested with made-up placeholder
 * values only.
 */

/** File names and suffixes that are credentials by convention. */
const NAME_PATTERNS: { re: RegExp; what: string }[] = [
  { re: /^\.env(\..+)?$/i, what: "an environment file (.env), which usually holds secrets" },
  { re: /(^|\.)(pem|key|pfx|p12|keystore|jks|ppk)$/i, what: "a key file" },
  { re: /^id_(rsa|dsa|ecdsa|ed25519)$/i, what: "a private SSH key" },
  { re: /^\.?(npmrc|netrc|pgpass)$/i, what: "a file that stores access tokens or passwords" },
  { re: /^\.git-credentials$/i, what: "stored git credentials" },
  { re: /(^|[._-])(secret|secrets|credential|credentials|token|tokens|password|passwd)([._-]|$)/i, what: "a file whose name says it holds secrets" },
];

/** Content shapes that mark a file as holding secrets. The values here are patterns, not real secrets. */
const CONTENT_PATTERNS: { re: RegExp; what: string }[] = [
  { re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, what: "a private key block" },
  { re: /\bAKIA[0-9A-Z]{16}\b/, what: "an AWS access key id" },
  { re: /\bASIA[0-9A-Z]{16}\b/, what: "an AWS temporary key id" },
  { re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/, what: "a Slack token" },
  { re: /\bgh[pousr]_[0-9A-Za-z]{30,}\b/, what: "a GitHub token" },
  { re: /\bsk-[0-9A-Za-z_-]{20,}\b/, what: "an API secret key" },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/, what: "a Google API key" },
  { re: /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/, what: "a JWT (a signed token)" },
  // KEY/SECRET/TOKEN/PASSWORD = a long, random-looking value.
  { re: /(?:api[_-]?key|secret|token|password|passwd|access[_-]?key|private[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9+/_=-]{20,}/i, what: "an API-key- or password-shaped value" },
];

export interface SecretFinding {
  secret: boolean;
  /** A short generic reason, safe to show (never the value itself). */
  what?: string;
  /** Whether the match was by the file name (true) or by content shape (false). */
  byName?: boolean;
}

/** Does the file name look like credentials? */
export function credentialName(basename: string): SecretFinding {
  for (const { re, what } of NAME_PATTERNS) if (re.test(basename)) return { secret: true, what, byName: true };
  return { secret: false };
}

/** Does the content look like credentials? `text` is a prefix of the file; only its shape is inspected. */
export function credentialContent(text: string): SecretFinding {
  for (const { re, what } of CONTENT_PATTERNS) if (re.test(text)) return { secret: true, what, byName: false };
  return { secret: false };
}

/** The combined check: name first (no read needed), then a content prefix if given. */
export function looksLikeCredentials(basename: string, contentPrefix?: string): SecretFinding {
  const byName = credentialName(basename);
  if (byName.secret) return byName;
  if (contentPrefix !== undefined) return credentialContent(contentPrefix);
  return { secret: false };
}
