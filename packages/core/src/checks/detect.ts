/**
 * Detecting a project's checks (brief §5.7, P8): type check, lint, tests and build, from the project's OWN scripts
 * and config — never a guess at a tool the project does not have. Order of preference for each kind:
 *
 *   1. a `package.json` script with a well-known name (`typecheck`, `lint`, `test`, `build`, and a few aliases);
 *   2. for a type check or lint only: the tool's own config file AND the tool installed in the project
 *      (`tsconfig.json` + `node_modules/.bin/tsc`, an ESLint config + `node_modules/.bin/eslint`), run with
 *      `npx --no-install` so a check can never download anything.
 *
 * The command runs through the package manager the project uses, named from its `packageManager` field or its lock
 * file. npm's placeholder test script ("Error: no test specified") is not a test. Detection is a proposal: the person
 * confirms it once per environment (D-P8-02), and only confirmed checks ever run.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckKind, CheckSpec } from "@cairn/protocol";

export const CHECK_ORDER: readonly CheckKind[] = ["typecheck", "lint", "test", "build"];

const SCRIPT_NAMES: Record<CheckKind, readonly string[]> = {
  typecheck: ["typecheck", "type-check", "check-types", "types", "tsc"],
  lint: ["lint", "eslint"],
  test: ["test", "tests", "test:unit"],
  build: ["build", "compile"],
};

/** A byte-order mark at the start of a JSON file (written as an escape: the character itself is invisible). */
const BOM = new RegExp("^\uFEFF");

const ESLINT_CONFIGS = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml"];

export interface Detection {
  detected: CheckSpec[];
  /** The package manager and why, in words. */
  manager: string;
}

interface Manager {
  name: "npm" | "pnpm" | "yarn" | "bun";
  why: string;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8").replace(BOM, ""));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function managerOf(folder: string, pkg: Record<string, unknown> | undefined): Manager {
  const field = typeof pkg?.["packageManager"] === "string" ? (pkg["packageManager"] as string) : "";
  const named = /^(npm|pnpm|yarn|bun)@/.exec(field)?.[1] as Manager["name"] | undefined;
  if (named) return { name: named, why: `"packageManager" in package.json` };
  if (existsSync(join(folder, "pnpm-lock.yaml"))) return { name: "pnpm", why: "pnpm-lock.yaml" };
  if (existsSync(join(folder, "yarn.lock"))) return { name: "yarn", why: "yarn.lock" };
  if (existsSync(join(folder, "bun.lockb")) || existsSync(join(folder, "bun.lock"))) return { name: "bun", why: "bun.lock" };
  if (existsSync(join(folder, "package-lock.json"))) return { name: "npm", why: "package-lock.json" };
  return { name: "npm", why: "no lock file, so npm" };
}

function runScript(m: Manager, script: string): string {
  if (m.name === "yarn") return `yarn run ${script}`;
  if (m.name === "bun") return `bun run ${script}`;
  return `${m.name} run ${script}`;
}

function isPlaceholderTest(command: string): boolean {
  return /no test specified/i.test(command);
}

/** The checks a folder's own scripts and config define, in the order they run. */
export function detectChecks(folder: string): Detection {
  const pkg = readJson(join(folder, "package.json"));
  const m = managerOf(folder, pkg);
  const scripts = (pkg?.["scripts"] && typeof pkg["scripts"] === "object" ? pkg["scripts"] : {}) as Record<string, unknown>;
  const bin = (name: string) => existsSync(join(folder, "node_modules", ".bin", name)) || existsSync(join(folder, "node_modules", ".bin", `${name}.cmd`));
  const out: CheckSpec[] = [];
  for (const kind of CHECK_ORDER) {
    const script = SCRIPT_NAMES[kind].find((name) => typeof scripts[name] === "string" && (scripts[name] as string).trim() !== "" && !(kind === "test" && isPlaceholderTest(scripts[name] as string)));
    if (script) {
      out.push({ kind, command: runScript(m, script), source: `package.json script "${script}"` });
      continue;
    }
    if (kind === "typecheck" && existsSync(join(folder, "tsconfig.json")) && bin("tsc")) {
      out.push({ kind, command: "npx --no-install tsc --noEmit", source: "tsconfig.json, with TypeScript installed in the project" });
      continue;
    }
    if (kind === "lint") {
      const config = ESLINT_CONFIGS.find((name) => existsSync(join(folder, name)));
      if (config && bin("eslint")) out.push({ kind, command: "npx --no-install eslint .", source: `${config}, with ESLint installed in the project` });
    }
  }
  return { detected: out, manager: pkg ? `${m.name} (${m.why})` : "no package.json" };
}
