/**
 * Which addresses the window may open in the system browser (P12): pages of the GitHub site only — the device-flow page
 * where the person types their code, and a pull request. `https://github.com` in a release; the recorded stand-in's
 * origin when the app was started with `CAIRN_GITHUB_WEB_URL` (tests), under the same rule the core uses: https, or
 * http to this machine only.
 */
export function gitHubOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env["CAIRN_GITHUB_WEB_URL"];
  if (raw) {
    try {
      const u = new URL(raw);
      const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
      if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return u.origin;
    } catch {
      // fall through
    }
  }
  return "https://github.com";
}

export function isGitHubPage(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const u = new URL(url);
    return u.origin === gitHubOrigin(env) && !u.username && !u.password;
  } catch {
    return false;
  }
}
