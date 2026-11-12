# Cairn — lessons

Real, reproducible surprises, in UpFork's lesson shape (BUILD-RULES "Lessons"). The orchestrator reviews them before
anything is published.

## P0.1 — Latest TypeScript (7.0.2) is outside typescript-eslint's peer range: newest usable is 6.0.3
- kind: newer
- rule: If `npm view typescript version` is 7.x and you use typescript-eslint 8.72, pin the newest 6.0.x instead: its peer is `typescript >=4.8.4 <6.1.0`.
- applies_to: typescript@>=6.1, typescript-eslint@>=8.72 <9
- packages: typescript@6.0.3, typescript-eslint@8.72.2, eslint@10.14.0
- assumed: The `latest` TypeScript is what a new project should pin.
- happened: On 2026-11-12 `npm view typescript dist-tags` gave `latest: 7.0.2`, while `npm view typescript-eslint peerDependencies` gave `typescript: ">=4.8.4 <6.1.0"` for 8.72.2, also `latest` (canary 8.72.3-alpha.8, rc-v8 8.0.0-alpha.62: neither widens it).
- why: typescript-eslint follows TypeScript releases with a lag and declares its supported range as a peer.
- fix: Pinned `typescript` 6.0.3, the newest 6.0.x on npm (`npm view typescript versions`).
- check: `pnpm install` with typescript@6.0.3 and typescript-eslint@8.72.2 printed no peer warning; `pnpm typecheck && pnpm lint` exit 0.
- evidence: P0 install log (130 packages, no peer warnings); `docs/STACK.md`.
- snippet:
  ```json
  // before
  "typescript": "7.0.2"
  // after
  "typescript": "6.0.3"
  ```

## P0.2 — ESLint's no-restricted-imports misses import("electron") and require(): a boundary rule needs both covered
- kind: tools
- rule: If an import boundary relies on `no-restricted-imports`, add a rule for `import("x")` and `require("x")`: the built-in rule lets `return import("electron")` pass with exit 0.
- applies_to: eslint@>=9 <11
- packages: eslint@10.14.0, typescript-eslint@8.72.2
- assumed: A pattern group of `no-restricted-imports` forbids the module in every form of import.
- happened: With `electron` restricted for `packages/core/**`, a file holding only `export async function f() { return import("electron"); }` linted clean: `npx eslint packages/core/src/probe.ts` → exit 0, no message.
- why: Not measured further; the rule is documented for import and export declarations, and dynamic `import()` and `require()` are call-like expressions it does not inspect.
- fix: A local rule `cairn/no-restricted-dynamic-import` in `eslint.config.js` that reads the same pattern groups and reports `ImportExpression` and `require()` with a literal source.
- check: `pnpm test` → `tests/lint-boundaries.test.ts` "import() and require() cannot step around the boundaries": 5 cases pass (dynamic import of electron in core, require of electron in tools, `import("node:fs")` and `import("@cairn/core")` in the renderer refused; `import("node:fs")` in core allowed).
- evidence: probe output above (exit 0 before); 48/48 boundary tests pass after.
- snippet:
  ```js
  // before: passes lint although electron is restricted here
  export async function f() { return import("electron"); }
  // after: eslint.config.js adds, per area, beside no-restricted-imports
  "cairn/no-restricted-dynamic-import": ["error", { patterns }],
  ```
