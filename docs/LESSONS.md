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

## P1.1 — After ERR_PNPM_IGNORED_BUILDS, approving the build and re-installing never runs Electron's skipped postinstall
- kind: tools
- rule: If `pnpm install` failed with ERR_PNPM_IGNORED_BUILDS and Electron has no `dist/` after you approve it, run `node install.js` in its folder: a re-install says "Already up to date" and rebuild does nothing.
- applies_to: pnpm@>=12.8 <13, electron@>=40
- packages: pnpm@12.8.1, electron@45.3.1, electron-builder@26.18.0 (brings electron-winstaller@5.4.0)
- assumed: listing `electron: true` under `allowBuilds` was enough; pnpm would run each approved build script during the install, and only the unapproved one would be skipped.
- happened: the first install ended with `Error: ERR_PNPM_IGNORED_BUILDS … Ignored build scripts: electron-winstaller@5.4.0` (a transitive dependency of electron-builder with no decision). Electron's own postinstall, though approved, did not run either: `node_modules/electron/dist` did not exist. After adding `electron-winstaller: false`, `pnpm install` printed `Already up to date` (1 min 27 s, only the supply-chain check), and `pnpm --filter @cairn/desktop rebuild electron` printed `Already up to date … Done in 2.1s`. Neither downloaded the binary.
- why: likely because the failed install still wrote the lockfile and the modules state, so pnpm considered the tree complete; the error is raised before or instead of the build phase.
- fix: decide every build-script dependency up front (`electron: true`, `electron-winstaller: false` for an NSIS-only build), and for the already-broken tree run Electron's postinstall by hand: `node install.js` inside `node_modules/electron` (19 min 38 s for the 158 MB zip on this link).
- check: `ls apps/desktop/node_modules/electron/dist` → "No such file or directory" after both the re-install and the rebuild; after `node install.js`, `path.txt` exists and `dist/` holds `electron.exe`; `pnpm package` then built and the e2e suite launched it (15 passed).
- evidence: install logs of 2026-11-12 10:17–10:23 IST in the P1 session; `docs/STACK.md` "Install times on this network".
- snippet:
  ```yaml
  # pnpm-workspace.yaml: decide every build script before the first install
  allowBuilds:
    electron: true
    electron-winstaller: false   # Squirrel.Windows, pulled in by electron-builder; not built
  ```

## P1.2 — electron-builder 26.18 lists pnpm dependencies through `powershell.exe` from PATH: "spawn powershell.exe ENOENT"
- kind: not-in-docs
- rule: If electron-builder fails with "Node module collector spawn … failed: spawn powershell.exe ENOENT", add %SystemRoot%\System32\WindowsPowerShell\v1.0 to PATH for its process.
- applies_to: electron-builder@>=26.18 <27 (app-builder-lib 26.18.0), other: Windows where Windows PowerShell's folder is not on PATH
- packages: electron-builder@26.18.0, app-builder-lib@26.18.0, pnpm@12.8.1
- assumed: electron-builder spawns `pnpm list` directly; the shell it is started from does not matter.
- happened: `⨯ Node module collector spawn (C:\Users\…\npm\pnpm.CMD ["list","--prod","--json","--depth","Infinity","--silent","--loglevel=error"]) failed: spawn powershell.exe ENOENT`, both from Git Bash and from PowerShell 7 (`pwsh`), whose PATH lacked `C:\Windows\System32\WindowsPowerShell\v1.0` on this laptop.
- why: `app-builder-lib/out/node-module-collector/nodeModulesCollector.js` wraps the call on Windows as `["powershell.exe", buildPowerShellEncodedArgs(command, args)]` and spawns it by name, so it needs Windows PowerShell on PATH. PowerShell 7 does not provide `powershell.exe`.
- fix: run electron-builder from a small Node wrapper (`apps/desktop/scripts/package.mjs`) that appends the standard Windows PowerShell folder to PATH when it exists and is missing.
- check: same config, same tree: without the wrapper the build fails after 22 s with the error above; with it, `pnpm package` finishes in 4 min 36 s with `Cairn-Setup-0.1.0-x64.exe` and `Cairn-Portable-0.1.0-x64.exe`.
- evidence: package logs of 2026-11-12 10:44 and 10:49 IST in the P1 session.
- snippet:
  ```js
  const psDir = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0");
  if (existsSync(join(psDir, "powershell.exe")) && !parts.some((p) => p.toLowerCase() === psDir.toLowerCase())) {
    env[key] = [...parts, psDir].join(delimiter);
  }
  spawnSync(process.execPath, [electronBuilderCli, "--config", "electron-builder.config.cjs", "--win", "nsis", "portable"], { env, stdio: "inherit" });
  ```

## P1.3 — Under a pnpm bin shim, NODE_PATH reaches every hoisted package: "electron is not resolvable from the CLI" failed falsely
- kind: tools
- rule: If a test proves a package is NOT resolvable from some folder, run the check in a child with NODE_PATH and NODE_OPTIONS removed: pnpm's .bin shims export NODE_PATH with node_modules/.pnpm/node_modules.
- applies_to: pnpm@>=12 <13, @playwright/test@>=1.65 (any runner started through a pnpm bin shim)
- packages: pnpm@12.8.1, @playwright/test@1.65.0, electron@45.3.1
- assumed: `createRequire(<apps/cli>/package.json).resolve("electron")` in a child `node -e` fails, as it does from a plain shell, because nothing under `apps/cli` depends on electron.
- happened: from a plain shell it threw `MODULE_NOT_FOUND`; from a Playwright test (started as `pnpm test:e2e` → `node_modules/.bin/playwright`) the same child resolved `C:\Ramin\Cairn\Cairn\node_modules\.pnpm\electron@45.3.1_supports-color@7.2.0\node_modules\electron\index.js`. Removing only NODE_OPTIONS did not change it.
- why: the shim (`node_modules/.bin/playwright`, lines 78–88) exports `NODE_PATH` = the package's own folders plus pnpm's hidden hoisting folder, and child processes inherit it. Within the test process Playwright's own module hooks also resolve it.
- fix: `cleanEnv()` in `tests/e2e/cli.spec.ts` deletes `NODE_PATH` and `NODE_OPTIONS` for every child that stands in for a user's `cairn`.
- check: the same test with NODE_PATH kept → `Received: "found C:\…\electron\index.js"`; with it removed → passes, and the CLI ping test (a resolve hook that refuses `electron`) passes too.
- evidence: `pnpm test:e2e` runs of 2026-11-12 11:0x IST; final run 15 passed.
- snippet:
  ```ts
  function cleanEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (["NODE_OPTIONS", "NODE_PATH"].includes(k.toUpperCase())) delete env[k];
    return env;
  }
  execFileSync(process.execPath, ["-e", probe], { encoding: "utf8", env: cleanEnv() });
  ```

## P1.4 — Electron 45's `node:sqlite` loads with no ExperimentalWarning in a utility process; Node 22.23 still warns
- kind: newer
- rule: If you choose a SQLite driver for an Electron 45 app with a Node CLI, test node:sqlite in the packaged utility process: Electron 45 (Node 24.22.2) emits no warning; Node 22.23.1 does.
- applies_to: electron@>=45 <46, other: Node 22.x vs Node 24.x
- packages: electron@45.3.1 (Node 24.22.2, SQLite 3.53.4), Node 22.23.1
- assumed: `node:sqlite` would print `ExperimentalWarning: SQLite is an experimental feature` in Electron too, as it does on Node 22.23.1 (P0).
- happened: in the installed app's utility process, `process.getBuiltinModule("node:sqlite")`, WAL (`journal_mode` answered `wal`), `synchronous = FULL`, a 100-row transaction and a count all worked, with a `process.on("warning")` listener attached before the load: `{"ok":true,"sqliteVersion":"3.53.4","journalMode":"wal","rows":100,"warnings":[],"nodeVersion":"24.22.2"}`. No flag needed.
- why: not checked against Node's changelog; the measurement is what P3 decides on.
- fix: none needed; STACK §SQLite records the result and the recommendation (node:sqlite, with the CLI's Node floor at 24).
- check: e2e test "node:sqlite works inside the packaged app's utility process" passes; the result is in `test-results/p1-metrics.json` → `sqliteProbe`.
- evidence: `pnpm test:e2e` of 2026-11-12, 15 passed.
- snippet:
  ```ts
  process.on("warning", (w) => warnings.push(`${w.name}: ${w.message}`));
  const sqlite = process.getBuiltinModule("node:sqlite");
  const db = new sqlite.DatabaseSync(file);
  db.prepare("PRAGMA journal_mode = WAL").get(); // { journal_mode: "wal" }
  ```

## P1.5 — Playwright `_electron.launch` with `executablePath` hangs at random: the first navigation races its attach
- kind: not-in-docs
- rule: If `_electron.launch({ executablePath })` sometimes never returns though the app is up, spawn the app with --inspect=0 --remote-debugging-port=0, wait until its page is loaded, then connectOverCDP.
- applies_to: @playwright/test@>=1.65 <2, electron@>=45 (a packaged app whose first window loads a local page at once)
- packages: @playwright/test@1.65.0, playwright-core@1.65.0, electron@45.3.1
- assumed: `_electron.launch` returns once the app's window has loaded, whatever the timing; a 120 s test timeout on three tests meant something in our app or tests blocked.
- happened: 7 of 24 runs (`--repeat-each 8` of three tests) failed on a 30 s step around `electron.launch` while the app was fully up (main.log: "first ping answered" 467 ms after start). With `DEBUG=pw:protocol`: the page target was auto-attached, every command (`Page.enable`, `Page.getFrameTree`, …, `Runtime.runIfWaitingForDebugger`) was answered, `getFrameTree` returned the initial document with `"url":""`, then the navigation's own requests and `load` for a new loaderId arrived, but no `Page.frameNavigated`. Chromium logged `Message 6 rejected by interface blink.mojom.WidgetHost`. Passing runs show two `"commit" event fired` and `navigated to "app://cairn/index.html"` before launch returns.
- why: in playwright-core 1.65 (`coreBundle.js` ~39445) a page's initialisation awaits `_firstNonInitialNavigationCommittedPromise`, fulfilled only by a non-initial `Page.frameNavigated` or a non-empty URL from `getFrameTree`. A navigation that commits between the attach and `Page.enable` gives neither. Without `executablePath`, Playwright injects `server/electron/loader.js`, which holds Electron's `ready` until `__playwright_run()` after attach, so the window cannot race; with a packaged executable there is no loader.
- fix: the harness (`tests/e2e/app.ts`) spawns the installed exe with `--inspect=0 --remote-debugging-port=0`, reads both endpoints from stderr, waits for the app's own log line "first ping answered", then `chromium.connectOverCDP`; main-process code runs over the Node inspector (`Runtime.evaluate`, `includeCommandLineAPI`). Close the inspector before waiting for exit: with a client attached, Node waits at exit ("Waiting for the debugger to disconnect...") and every quit hit its 15 s limit until it was closed.
- check: before: `--repeat-each 8` of the three tests → 7 failed, 17 passed. After: `--repeat-each 15` → 45 passed, slowest 4.0 s; full `pnpm test:e2e` 15 passed.
- evidence: P1 follow-up, 2026-11-12 12:00–12:26 IST; logs repro1/repro2/repro3 and repeat15 in the session.
- snippet:
  ```ts
  const child = spawn(exe, ["--inspect=0", "--remote-debugging-port=0", `--cairn-data-dir=${dir}`], { stdio: ["ignore", "pipe", "pipe"] });
  const [node, devtools] = await Promise.all([line(child, /^Debugger listening on (ws:\/\/\S+)/), line(child, /^DevTools listening on (ws:\/\/\S+)/)]);
  await waitForLog(dir, "main", (l) => l["msg"] === "first ping answered"); // the first navigation is over
  const browser = await chromium.connectOverCDP(devtools);                   // getFrameTree now shows app://cairn/
  ```
