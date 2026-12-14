/** App-owned, allowlisted UpFork search signals. Arbitrary task and error text never crosses automatic/model search paths. */
const SAFE_TERMS = new Set(["typescript", "javascript", "node", "react", "electron", "vite", "vitest", "pnpm", "npm", "sqlite", "windows", "playwright", "eslint", "zod", "build", "test", "lint", "typecheck", "dependency", "migration", "timeout", "network", "permission"]);
const SAFE_PACKAGES = new Set(["typescript", "react", "electron", "vite", "vitest", "pnpm", "eslint", "playwright", "zod"]);

export function safeTaskSignals(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z][a-z0-9-]{1,30}/g) ?? []).filter((word) => SAFE_TERMS.has(word)))].slice(0, 8);
}

/** Only vetted public packages and numeric major.minor.patch values; all version suffixes are discarded. */
export function safePackageVersions(deps: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }): { name: string; version: string }[] {
  const all = { ...deps.dependencies, ...deps.devDependencies };
  return Object.entries(all).filter(([name, version]) => SAFE_PACKAGES.has(name) && /^\^?\d+\.\d+\.\d+$/.test(version)).slice(0, 8).map(([name, version]) => ({ name, version: version.replace(/^\^/, "") }));
}

/** Revalidate the compact version summary at each outbound boundary. */
export function safeVersionSummary(value: string): string {
  return value.split(",").map((entry) => {
    const match = /^\s*([a-z0-9][a-z0-9._-]*)@(\d+\.\d+\.\d+)\s*$/i.exec(entry);
    if (!match || !SAFE_PACKAGES.has(match[1]!.toLowerCase())) return undefined;
    return `${match[1]!.toLowerCase()}@${match[2]}`;
  }).filter((entry): entry is string => Boolean(entry)).slice(0, 8).join(", ") || "unknown";
}

/** Convert known failures to fixed identifiers; unmatched user/model/tool text is not searched automatically. */
export function knownErrorSignature(text: string): string | undefined {
  const signatures: [RegExp, string][] = [
    [/widget registry.{0,80}(?:refused|failed|error)/i, "widget registry diagnostic"],
    [/\bTS2307\b|cannot find module|module not found/i, "typescript module resolution error"],
    [/\bEADDRINUSE\b|address already in use/i, "node address in use error"],
    [/\bETIMEDOUT\b|timed? ?out/i, "network timeout error"],
    [/\bEACCES\b|permission denied/i, "node permission error"],
    [/\bERR_MODULE_NOT_FOUND\b/i, "node module resolution error"],
    [/\bSQLITE_BUSY\b|database is locked/i, "sqlite database busy error"],
  ];
  return signatures.find(([pattern]) => pattern.test(text))?.[1];
}

export function vettedLessonNumber(value: unknown): string | undefined {
  return typeof value === "string" && /^[LT]-[A-Z0-9]{4}$/.test(value) ? value : undefined;
}
