// @ts-check
// Cairn lint configuration. The import boundaries of brief §3.1 are enforced here, not by trust.
// The rule table below is the single source: docs/ARCHITECTURE.md quotes it, and
// tests/lint-boundaries.test.ts proves each boundary fails on a wrong import and passes on a right one.
import { builtinModules } from "node:module";
import js from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

/** Every workspace package, by import name. */
const PACKAGES = /** @type {const} */ ([
  "protocol",
  "logging",
  "db",
  "providers",
  "tools",
  "core",
  "cli",
  "desktop",
]);

/**
 * Brief §3.1, "May import". A package may import only the workspace packages listed for it.
 * @type {Record<string, { dir: string, allows: readonly string[] }>}
 */
const BOUNDARIES = {
  protocol: { dir: "packages/protocol", allows: [] },
  // Added in P1 (D-P1-01): logging with secret redaction, shared by main, core and the CLI. Node only.
  logging: { dir: "packages/logging", allows: [] },
  db: { dir: "packages/db", allows: ["protocol"] },
  providers: { dir: "packages/providers", allows: ["protocol"] },
  tools: { dir: "packages/tools", allows: ["protocol"] },
  core: { dir: "packages/core", allows: ["protocol", "logging", "db", "providers", "tools"] },
  cli: { dir: "apps/cli", allows: ["core"] },
  // Desktop reaches core only as a spawned utility process, never by import (brief §3.1, §3.2).
  desktop: { dir: "apps/desktop", allows: ["protocol", "logging"] },
  // Not a package: the renderer area inside desktop. It may import only protocol (Node-side packages cannot run there).
  renderer: { dir: "apps/desktop/src/renderer", allows: ["protocol"] },
};

const SOURCE = "**/*.{ts,tsx,mts,cts,js,mjs,cjs}";

const NO_ELECTRON = {
  group: ["electron", "electron/*", "@electron/*"],
  message: "Cairn §3.1: nothing under packages/ may import Electron. Core must run with no window (CLI, tests, server).",
};

const NO_NODE_IN_RENDERER = {
  group: [...builtinModules, ...builtinModules.map((m) => `${m}/*`), "node:*"],
  message:
    "Cairn §3.1/§3.2: the renderer is sandboxed and may not import Node built-ins. Ask main through the preload bridge.",
};

const NO_NODE_IN_PROTOCOL = {
  group: NO_NODE_IN_RENDERER.group,
  message: "Cairn §3.1: packages/protocol holds schemas only and is loaded by the renderer, so it may not import Node built-ins.",
};

const NO_CORE_IN_RENDERER = {
  group: ["@cairn/core", "@cairn/core/*", "**/packages/core", "**/packages/core/**"],
  message: "Cairn §3.1: the renderer may not import packages/core. Core runs in its own process; talk to it over IPC.",
};

/**
 * The workspace packages `name` may not import, as one pattern group, plus relative paths into them.
 * @param {string} name
 */
function forbiddenWorkspace(name) {
  const boundary = BOUNDARIES[name];
  if (!boundary) throw new Error(`No boundary for ${name}`);
  const denied = PACKAGES.filter((p) => p !== name && !boundary.allows.includes(p));
  if (denied.length === 0) return [];
  return [
    {
      group: denied.flatMap((p) => {
        const dir = BOUNDARIES[p]?.dir ?? p;
        return [`@cairn/${p}`, `@cairn/${p}/*`, `**/${dir}`, `**/${dir}/**`];
      }),
      message: `Cairn §3.1: ${boundary.dir} may import only ${
        boundary.allows.length ? boundary.allows.map((a) => `@cairn/${a}`).join(", ") : "no workspace package"
      }.`,
    },
  ];
}

/**
 * The glob forms used above (`x`, `x/*`, `**\/dir`, `**\/dir/**`, `node:*`) as a regular expression.
 * @param {string} glob
 */
function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("/**", i)) {
      out += "(?:/.*)?";
      i += 2;
    } else if (glob[i] === "*") {
      out += "[^/]*";
    } else {
      out += (glob[i] ?? "").replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * `no-restricted-imports` sees only static `import`/`export ... from`. This rule applies the same groups to
 * `import("x")` and `require("x")` with a literal source, so a boundary cannot be stepped around that way.
 * @type {import("eslint").Rule.RuleModule}
 */
const noRestrictedDynamicImport = {
  meta: {
    type: "problem",
    docs: { description: "Apply the §3.1 import boundaries to import() and require()." },
    schema: [{ type: "object", properties: { patterns: { type: "array" } }, additionalProperties: false }],
  },
  create(context) {
    /** @type {{ group: string[], message: string }[]} */
    const groups = context.options[0]?.patterns ?? [];
    const compiled = groups.map((g) => ({ res: g.group.map(globToRegExp), message: g.message }));
    /** @param {import("eslint").Rule.Node} node @param {unknown} source */
    function check(node, source) {
      if (typeof source !== "string") return;
      const hit = compiled.find((g) => g.res.some((re) => re.test(source)));
      if (hit) context.report({ node, message: `'${source}' import is restricted. ${hit.message}` });
    }
    return {
      ImportExpression(node) {
        if (node.source.type === "Literal") check(node, node.source.value);
      },
      CallExpression(node) {
        const [arg] = node.arguments;
        if (node.callee.type === "Identifier" && node.callee.name === "require" && arg?.type === "Literal") {
          check(node, arg.value);
        }
      },
    };
  },
};

/**
 * One boundary entry per area. Flat config replaces a rule's options rather than merging them,
 * so each area lists every pattern that applies to it.
 * @param {string[]} files
 * @param {{ group: string[], message: string }[]} patterns
 * @param {string[]} [ignores]
 * @returns {import("eslint").Linter.Config}
 */
function restrict(files, patterns, ignores) {
  return {
    files,
    ...(ignores ? { ignores } : {}),
    rules: {
      "no-restricted-imports": ["error", { patterns }],
      "cairn/no-restricted-dynamic-import": ["error", { patterns }],
    },
  };
}

const packageAreas = PACKAGES.filter((p) => BOUNDARIES[p]?.dir.startsWith("packages/")).map((p) =>
  restrict(
    [`${BOUNDARIES[p]?.dir}/${SOURCE}`],
    [NO_ELECTRON, ...(p === "protocol" ? [NO_NODE_IN_PROTOCOL] : []), ...forbiddenWorkspace(p)],
  ),
);

const RENDERER = "apps/desktop/src/renderer";

export default defineConfig(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/out/**",
      "**/release/**",
      "**/coverage/**",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.node },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    plugins: {
      cairn: { rules: { "no-restricted-dynamic-import": noRestrictedDynamicImport } },
    },
  },
  ...packageAreas,
  restrict([`apps/cli/${SOURCE}`], forbiddenWorkspace("cli")),
  // Desktop main and preload: Node and Electron are fine, other workspace packages are not.
  restrict([`apps/desktop/${SOURCE}`], forbiddenWorkspace("desktop"), [`${RENDERER}/**`]),
  // Renderer: no Node, no core, and no Node-side workspace package.
  {
    ...restrict(
      [`${RENDERER}/${SOURCE}`],
      [NO_NODE_IN_RENDERER, NO_CORE_IN_RENDERER, ...forbiddenWorkspace("renderer")],
    ),
    languageOptions: { globals: { ...globals.browser } },
  },
  // CommonJS files (electron-builder's config) load modules with require(); that is how CommonJS imports. The
  // boundary rules above still check every require() with a literal source.
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
