/**
 * UpFork in main (P9): which UpFork addresses the window may open in the system browser (UpFork's own site: the consent
 * page of the sign-in, a lesson's page, a product's page), and the `cairn://auth/callback` link the operating system
 * hands Cairn when the sign-in returns by the scheme instead of the loopback address.
 *
 * Where UpFork is: `https://upfork.dev`, or `CAIRN_UPFORK_URL` under the same rule the core uses: https, or http to this
 * machine only.
 */
export function upforkOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env["CAIRN_UPFORK_URL"];
  if (raw) {
    try {
      const u = new URL(raw);
      const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
      if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return u.origin;
    } catch {
      // fall through
    }
  }
  return "https://upfork.dev";
}

/** A page of UpFork's own site, with no user name or password in it. */
export function isUpForkPage(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const u = new URL(url);
    return u.origin === upforkOrigin(env) && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const SCHEME = "cairn";

/** The sign-in's return link among a second instance's arguments (Windows passes it as an argument), if any. */
export function callbackFromArgv(argv: readonly string[]): string | undefined {
  const link = argv.find((a) => a.startsWith(`${SCHEME}://`));
  if (!link || link.length > 4000) return undefined;
  try {
    const u = new URL(link);
    return u.protocol === `${SCHEME}:` && u.host === "auth" && u.pathname === "/callback" ? link : undefined;
  } catch {
    return undefined;
  }
}
