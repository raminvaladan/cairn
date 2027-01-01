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

## P2.1 — `\uXXXX` escapes written through the agent's file-writing tool land as the literal characters, U+FEFF included
- kind: tools
- rule: If lint reports no-irregular-whitespace or no-misleading-character-class in a regex you wrote with \u escapes through the Write tool, they were decoded on the way in: rewrite those lines from a script.
- applies_to: other: Claude Code's Write tool (content is a JSON string), eslint@>=9 rules no-irregular-whitespace and no-misleading-character-class
- packages: eslint@10.14.0
- assumed: writing `/[\u0600-\u06FF\uFE70-\uFEFF]/u` into a .ts file with the Write tool stores those six-character escapes, as typed.
- happened: `pnpm lint` failed with `bidi.ts 14:36 error Irregular whitespace not allowed no-irregular-whitespace` and `19:36 error Unexpected combined character in character class no-misleading-character-class`. `cat -A` showed the regex holding the raw bytes of U+0600…U+FEFF (an invisible zero-width no-break space among them) and the Arabic combining marks, not escapes. The unit tests had passed, because the literal characters mean the same to the regex engine.
- why: the tool's `content` parameter is a JSON string, and a backslash-u followed by four hex digits inside it is decoded to the character before the file is written. Other backslashes are kept as typed: in the same session `"\\"` arrived as two backslashes and `\uXXXX` (not hex) as typed, so only the hex escapes change. BUILD-RULES already warns of the same for a raw NUL.
- fix: rewrote the affected lines from a Node script that builds the source text with a literal backslash (`const B = "\\"; \`/[${B}u0600-${B}u06FF]/u\``), and moved the combining marks out of the character class into `|\p{M}`. Also changed the class's end from U+FEFF (a BOM, not a letter) to U+FEFC.
- check: `pnpm lint` → 0 problems; a scan of bidi.ts for non-ASCII characters outside comments prints nothing; `vitest run apps/desktop/src/renderer` → 40 passed (before and after).
- evidence: P2 session, 2026-11-12 ~13:45 IST; lint output and `cat -A apps/desktop/src/renderer/src/lib/bidi.ts` before the fix.
- snippet:
  ```js
  // write escapes from a script, not through a JSON-carried string
  const B = "\\";
  line = `const RTL_LETTER = /[${B}u0600-${B}u06FF${B}uFB50-${B}uFDFF${B}uFE70-${B}uFEFC]/u;`;
  ```

## P2.2 — Electron dev: Vite's hot-reload socket is `ws://`, so an origin check against the `http://` dev server blocks it
- kind: my-mistake
- rule: If main.log shows "blocked network request ws://127.0.0.1:<dev port>" in `electron-vite dev`, compare the request's host and port with the dev server's, not its origin: ws:// never equals http://.
- applies_to: electron-vite@>=6 <7, vite@>=8 <9, electron@>=45 (a session webRequest filter that cancels every http/ws request except the dev server's)
- packages: electron-vite@6.0.0, vite@8.3.8, electron@45.3.1
- assumed: P1's filter `new URL(url).origin === new URL(devServer).origin` let the dev server through; it was written in P1 and never run.
- happened: the first `pnpm --filter @cairn/desktop dev` (P2) opened the app and the page worked, but main.log had `{"msg":"blocked network request","data":{"url":"ws://127.0.0.1:7310","type":"webSocket"}}` twice: hot reload was dead.
- why: the URL origin includes the scheme. Vite's client connects to `ws://127.0.0.1:7310`, origin `ws://127.0.0.1:7310`, never `http://127.0.0.1:7310`.
- fix: `isDevServer(url, dev)` in `apps/desktop/src/main/ipc.ts`: protocol `http:` or `ws:`, same hostname, same port. Unit-tested.
- check: `vitest run apps/desktop/src/main` → 10 passed, including `isDevServer("ws://127.0.0.1:7310/", "http://127.0.0.1:7310") === true` and `ws://…:7311`, `https://…:7310`, another host all false.
- evidence: P2 session, 2026-11-12 13:49 IST, `%APPDATA%\@cairn\desktop\logs\main.log`.
- snippet:
  ```ts
  // before: new URL(url).origin === new URL(dev).origin   → false for ws://127.0.0.1:7310
  const a = new URL(url), b = new URL(dev);
  return ["http:", "ws:"].includes(a.protocol) && a.hostname === b.hostname && a.port === b.port;
  ```

## P2.3 — electron-builder 26.18 downloads Electron's SHASUMS256.txt on every package run, even with the zip cached
- kind: not-in-docs
- rule: If `pnpm package` stalls after "downloaded label=electron" or fails "Timeout awaiting 'request' for 600000ms", set electronDist to node_modules/electron/dist and delete default_app.asar in afterExtract.
- applies_to: electron-builder@>=26.18 <27, app-builder-lib@>=26.18 <27, @electron/get@>=3 <4
- packages: electron-builder@26.18.0, app-builder-lib@26.18.0, @electron/get@3.1.0, electron@45.3.1
- assumed: with `electron-v45.3.1-win32-x64.zip` already in `%LOCALAPPDATA%\electron\Cache`, packaging is offline.
- happened: the orchestrator's `pnpm package` hung 10 minutes and failed with `Timeout awaiting 'request' for 600000ms` after "downloaded label=electron". app-builder-lib's `electronGet.js` calls `@electron/get` `downloadArtifact` with `timeout: { request: 10 * 60 * 1000 }`; `@electron/get` 3.1.0 (`dist/cjs/index.js` 62–70) validates even a cache hit against `SHASUMS256.txt` fetched with `cacheMode: Bypass`, commented "Never use the cache for loading checksums, load them fresh every time".
- why: checksums are always fetched from GitHub; on a stalled link that request waits up to its 10-minute timeout.
- fix: `apps/desktop/electron-builder.config.cjs`: `electronDist` = `node_modules/electron/dist` (checksum-verified by Electron's own postinstall; the config throws if its `version` file differs from the pinned version), `electronVersion` pinned, and `afterExtract` removing `resources/default_app.asar` and `version`, which electron-builder removes itself only after its own download.
- check: `DEBUG=electron-builder pnpm package` logs "using custom unpacked Electron distribution" and no "downloading" or SHASUMS line; a sampler of every remote TCP connection held by processes whose command line names the repo (500 ms, 291 samples over the 7 min 15 s run) saw one: 104.16.4.34:443, the registry.npmjs.org fetch of a positive control started 3 s before it; packaging itself opened none. Unpacked app: `resources` = `app.asar`, `elevate.exe`; `locales` = `en-US.pak`.
- evidence: P2 session 2026-11-12 14:10–14:17 IST, `package2.log`, `net.log` in the session scratchpad; installer 112,958,556 B.
- snippet:
  ```js
  const ELECTRON_DIST = join(dirname(require.resolve("electron/package.json")), "dist");
  module.exports = {
    electronVersion: require("electron/package.json").version,
    electronDist: ELECTRON_DIST,
    afterExtract: async (ctx) => {
      rmSync(join(ctx.appOutDir, "resources", "default_app.asar"), { force: true });
      rmSync(join(ctx.appOutDir, "version"), { force: true });
    },
  };
  ```

## P2.4 — The NSIS uninstaller (`Uninstall X.exe /S`) returns before the install folder is gone: the next rmdir fails EBUSY
- kind: not-in-docs
- rule: If a test teardown runs an electron-builder NSIS uninstaller and the next run fails "EBUSY: resource busy or locked, rmdir", poll until the install folder is gone (bounded) before returning.
- applies_to: electron-builder@>=26 <27 (NSIS target), other: Windows 11
- packages: electron-builder@26.18.0
- assumed: `execFileSync("Uninstall Cairn.exe", ["/S"])` returns when uninstalling is finished.
- happened: two `pnpm test:e2e` runs back to back failed in the second run's global setup with `EBUSY: resource busy or locked, rmdir …\cairn-e2e-install` (measured by the orchestrator). After the fix, the teardown logged how long the folder outlived the uninstaller's exit: 5,665 ms, 5,161 ms, 7,246 ms, 3,587 ms in four runs, each time "removed by the uninstaller".
- why: the NSIS uninstaller copies itself to %TEMP% and starts that copy, so the folder it runs from can be deleted; the original process exits at once.
- fix: `tests/e2e/wait.ts` `waitUntilGone(name, dir, 90 s, grace 30 s)`: waits for the folder to vanish, after the grace removes what is left with retries on EBUSY/EPERM/ENOTEMPTY, and throws naming the wait if it never goes. The setup waits the same way before installing.
- check: a run started the moment the previous run's teardown returned: setup installed with no EBUSY, 3 passed, and its own teardown waited 7,246 ms.
- evidence: P2 session 2026-11-12 14:08–14:21 IST, e2e logs `[teardown] install folder gone after … ms`.
- snippet:
  ```ts
  execFileSync(join(INSTALL_DIR, "Uninstall Cairn.exe"), ["/S"]);
  // returns now, but the copy in %TEMP% is still deleting files:
  await waitUntilGone("teardown: the uninstaller removing the install folder", INSTALL_DIR, 90_000, 30_000);
  ```

## P2.5 — At 125 % Windows scaling a 2px focus outline reads back as 1.6px from getComputedStyle
- kind: design
- rule: If a test of focus rings fails with outlineWidth 1.6px on a 2px ring, the screen is at 125 %: Chromium snaps lines to whole device pixels. Test outlineWidth × devicePixelRatio ≥ 2 instead.
- applies_to: electron@>=45 (Chromium 156), other: Windows display scaling 125 %
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: `getComputedStyle(el).outlineWidth` returns the width the stylesheet set (`outline: 2px solid …`).
- happened: the keyboard-walk test flagged all 52 focused controls as having no visible ring; the probe said `outline solid 1.6px at dpr 1.25, focus-visible true, hasFocus true` for every one. The ring was being drawn.
- why: 2 CSS px at a device pixel ratio of 1.25 is 2.5 device pixels; Chromium rounds line widths down to whole device pixels (2), and reports that back in CSS pixels: 2 / 1.25 = 1.6.
- fix: the test requires `parseFloat(outlineWidth) * devicePixelRatio >= 1.99` (two device pixels), and records the ratio beside the result.
- check: keyboard walk: 36 of 36 controls reached in a 52-press cycle, `withoutVisibleFocus: []`, `devicePixelRatio: 1.25`.
- evidence: P2 session 2026-11-12 ~14:27 IST, e2e4.log and e2e5.log; `test-results/p1-metrics.json` key `p2.keyboardWalk`.
- snippet:
  ```ts
  // before: parseFloat(s.outlineWidth) >= 2            → false at 125 % (reads 1.6)
  const ring = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) * devicePixelRatio >= 1.99;
  ```

## P2.6 — In a right-to-left table cell, "1 min 12 s" shows as "min 12 s 1": isolate a number with the Latin word after it
- kind: design
- rule: If isolating Latin runs in Persian text still leaves a leading number on the wrong side ("min 12 s 1"), start the isolated run at a number that a Latin word follows, not at the first Latin letter.
- applies_to: other: Chromium's bidi in a dir="rtl" block; any renderer that wraps Latin runs in <bdi dir="ltr">
- packages: react-markdown@10.1.0, electron@45.3.1
- assumed: wrapping each run that starts with a Latin letter ("min 12 s") is enough; the bidi algorithm places digits.
- happened: the Persian test page's table (`dir="rtl"`) showed the cell "1 min 12 s" as "min 12 s 1" (dev preview of the gallery, dark). The "1" was outside the isolated run, a weak character next to an isolate, and resolved to the paragraph's right-to-left direction, so it went to the right end.
- why: digits are weak (European Number); beside an isolate they take the embedding direction, which is RTL in that cell.
- fix: `lib/bidi.ts` `splitRuns`: a run may start with a number followed (after spaces) by a Latin letter: `\d[\d.,:]*[ ]*(?=[A-Za-z])`. Numbers followed by Persian stay outside, as Persian sentences carry numbers natively.
- check: unit tests `"زمان: 1 min 12 s برای صف"` → `["1 min 12 s"]` and `"۳ فایل و 12 خط تغییر کرد"` → `[]`; e2e gallery test finds `1 min 12 s` among the page's `<bdi>` texts; the packaged screenshot `artifacts/p2/gallery-persian-light.png` shows "1 min 12 s" in order.
- evidence: P2 session 2026-11-12, browser-pane screenshot before (13:52), packaged screenshots after.
- snippet:
  ```js
  // before: /(?:[A-Za-z]|\d+(?=[A-Za-z]))[A-Za-z0-9 .\-_/+#@:=']*/gu   ("1 " not taken: a space follows the digit)
  // after:  /(?:[A-Za-z]|\d[\d.,:]*[ ]*(?=[A-Za-z]))[A-Za-z0-9 .\-_/+#@:=']*/gu
  ```

## P2.7 — A virtualised list of markdown rows dropped 37 of 1,199 frames until parsed rows were cached per text
- kind: design
- rule: If a virtualised transcript of markdown rows drops frames in a fast scroll, cache the rendered element per text (LRU): rows unmount and remount, and react-markdown parses again on every mount.
- applies_to: react-markdown@>=10 <11, react@>=19 <20
- packages: react-markdown@10.1.0, remark-gfm@4.0.1, react@19.3.1, electron@45.3.1
- assumed: with only about 40 rows in the DOM, a 5,000-row transcript scrolls without dropped frames; `memo` on the content component is enough.
- happened: the packaged app, 5,000 mock events, scrolled top to bottom in 1,200 animation frames (about 190 px per frame): median frame 16.7 ms, p95 17.1, p99 33.4, max 66.6 ms, **37 dropped frames** (longer than 1.5 × the median), one long task of 53 ms; at most 44 rows in the page. On mains, CPU 28 % before and 20 % after.
- why: a row that scrolls out is unmounted and a new instance mounts when it comes back; `memo` only skips re-renders of a live instance, so react-markdown parsed and rehype ran again for each row entering the window, several per frame at that speed.
- fix: `ui/content.tsx` keeps the rendered `<Markdown>` element per text in a 400-entry LRU map; React elements are immutable, so one element mounts any number of times.
- check: same test, same machine, next build: median 16.7 ms, p95 17.0, p99 17.1, max 17.5 ms, **0 dropped frames, 0 long tasks**, at most 43 rows in the page; on mains, CPU 22 % before and 23 % after. The mock repeats a handful of texts, so the cache hits more often here than in a real session, where a first mount still parses (P7 measures again with real events).
- evidence: P2 session 2026-11-12, e2e runs at 14:21 and 14:36 IST, test "a 5,000-event transcript scrolls…", `test-results/p1-metrics.json` key `p2.transcriptScroll`.
- snippet:
  ```tsx
  const cache = new Map<string, ReactNode>();
  function rendered(text: string): ReactNode {
    const hit = cache.get(text);
    if (hit !== undefined) { cache.delete(text); cache.set(text, hit); return hit; }
    const node = <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeBidi]}>{text}</Markdown>;
    cache.set(text, node);
    if (cache.size > 400) cache.delete(cache.keys().next().value!);
    return node;
  }
  ```

## P3.1 — node:sqlite `synchronous=FULL` fsyncs every commit: one-event-per-transaction appends run ~15× slower than NORMAL
- kind: newer
- rule: If an append-per-event SQLite store on `node:sqlite` is slow, check `PRAGMA synchronous`: FULL fsyncs on every commit; WAL+NORMAL is crash- and torn-write-safe and ~15× faster for one-row transactions.
- applies_to: other: node:sqlite (Node's built-in SQLite), SQLite WAL mode
- packages: node:sqlite on Node 22.23.1 and Electron 45's Node 24.22.2
- assumed: FULL and NORMAL differ only in power-loss durability, not in throughput.
- happened: 10,000 appends, one event per transaction — FULL 51,308 ms (195/s), NORMAL 3,351 ms (2,984/s). In one transaction the two are equal (FULL 344 ms, NORMAL 288 ms). Read of 5,000 events ~29 ms either way.
- why: FULL calls fsync on the WAL at every commit (~5 ms/commit on this laptop's disk); NORMAL defers it. WAL keeps NORMAL crash-safe — no corruption, no torn write — losing at most the last transaction on a hard power loss, which a resumable event log tolerates.
- fix: default the event store to WAL + `synchronous=NORMAL`; expose `synchronous: "full"` per database for callers that want the last transaction durable too.
- check: `pnpm test:perf` prints both levels; `pnpm test:kill` reopens after a mid-write SIGKILL and finds `PRAGMA integrity_check` ok, the log gap-free and every checksum valid — 25/25 at NORMAL, 10/10 at FULL.
- evidence: docs/STACK.md §SQLite measurements table; kill-proof output in docs/PROGRESS.md P3.
- snippet: |
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous  = NORMAL;  -- not FULL, for one-event-per-transaction appends

## P3.2 — A discriminated union built as a mapped type does not narrow in a `switch`: `payload` reads as `never`
- kind: tools
- rule: If `switch (x.type)` reports a member's field as type `never`, the union was built as an indexed-access mapped type `{[T in K]: {type:T; ...}}[K]`; narrow through a key→schema map (`Schemas[x.type]`) or write the union members out by hand.
- applies_to: typescript@>=6 <7 (other: mapped-type discriminated unions)
- packages: typescript@6.0.3
- assumed: a union of `{ type: <literal>; payload: … }` narrows in a `switch` the same whether written by hand or produced by a mapped type.
- happened: `StoredEvent = {[T in EventType]: { …; type: T; payload: EventPayload<T> }}[EventType]`; inside `case "message.model.delta":`, `event.payload.text` failed with `TS2339: Property 'text' does not exist on type 'never'`.
- why: TypeScript does not treat an indexed access over a mapped type as a discriminated union for control-flow analysis, so each `case` narrows the whole member to `never`.
- fix: validate and read a payload through the `EventPayloads[type]` map (a two-step parse: envelope, then payload), keep the mapped type only as the return type of `parseStoredEvent`, and have the chat projection read the payload untyped from the JSON column.
- check: `pnpm typecheck` is clean with the two-step parse; reintroducing `event.payload.<field>` in a `switch` over `StoredEvent` fails again with TS2339. `search_lessons` for the error text found nothing.
- evidence: packages/protocol/src/events.ts (`parseStoredEvent`), packages/db/src/export.ts (untyped chat projection), D-P3-03.
- snippet: |
  // fails: payload is `never` in each case
  switch (event.type) { case "message.model.delta": event.payload.text; }
  // works: narrow through the schema map
  const payload = EventPayloads[type].parse(raw.payload);

## P3.3 — A hand-launched app left running locked electron-builder's output file; the package hung 21 min on "waiting for unlock"
- kind: my-mistake
- rule: Before `pnpm package`, make sure no Cairn/Electron exe you launched by hand is still running — a live portable or installed exe locks `release/*.exe`, and electron-builder stalls on "output file is locked for writing (maybe by virus scanner) => waiting for unlock...". Never leave a hand-launched app running; never wait on a background command without a time limit (BUILD-RULES).
- applies_to: other: electron-builder on Windows; any hand-launched desktop app
- packages: electron-builder 26.18.0
- assumed: a manual app launch backgrounded with `app.exe &` in one shell would not affect a later packaging run.
- happened: a portable build launched by hand to debug, and never stopped, kept `Cairn-Portable-0.1.0-x64.exe` (and its unpacked `Cairn.exe` children) alive; the next `pnpm package` printed "output file is locked for writing … => waiting for unlock…" and hung ~21 minutes.
- why: Windows keeps a running exe's image file locked, and electron-builder overwrites the same `release/*.exe`.
- fix: identify only the PIDs you started (verify by command line / data-dir), `Stop-Process` them, and the build finishes in seconds; from then on, stop every hand-launched app and bound every background wait.
- check: `Get-CimInstance Win32_Process` filtered to the manual `--cairn-data-dir` found six live processes; after `Stop-Process` the background package completed exit 0 ("PACKAGE DONE") immediately.
- evidence: the repackage log — "output file is locked … waiting for unlock…" then completion the moment the manual processes were killed.

## P3.4 — An e2e relaunch with the SAME data dir matched the previous launch's log line and attached too early
- kind: tools
- rule: When an e2e relaunches the app reusing its data directory, a readiness wait on a log line (e.g. "first ping answered") matches the PREVIOUS launch's line in the appended log and attaches before the new app is up, so `connectOverCDP` times out. Match only log lines whose ISO `ts` is at or after this launch's start.
- applies_to: other: Playwright + Electron e2e with a reused userData directory
- packages: @playwright/test 1.65.0
- assumed: waiting for a known log line is enough to know the just-started app is ready.
- happened: the second launch (same data dir) matched the first launch's "first ping answered" in ~4 ms, then `browserType.connectOverCDP` timed out after 30 s because the new app's DevTools endpoint was not ready yet.
- why: the main log file is appended across launches in a reused data directory, so old lines satisfy the predicate.
- fix: `tests/e2e/app.ts` `launch()` now requires the matched line's `ts` to be >= the launch start time (`isAfter`).
- check: the secure-storage spec (two launches, one data dir) passes with the freshness check.
- evidence: tests/e2e/app.ts launch() and the spec's two "first ping answered" steps.
- note: this hardens readiness, but it was NOT the real cause of the intermittent `connectOverCDP` timeout — that was P3.5 (a stale DevTools target id), found later with evidence. Both fixes are kept.

## P3.5 — Electron's "DevTools listening on" ws URL can carry a stale browser target id on a reused profile; attach via the HTTP endpoint
- kind: tools
- rule: Do not pass Electron's printed `DevTools listening on ws://127.0.0.1:PORT/devtools/browser/<GUID>` straight to `connectOverCDP`. On a reused Chromium profile the live browser's target id can differ from the printed one, so the socket opens but the CDP session never establishes and it hangs the full timeout, even though `GET http://127.0.0.1:PORT/json/version` returns 200. Pass the HTTP endpoint (`http://127.0.0.1:PORT`) so Playwright reads the browser's CURRENT `webSocketDebuggerUrl`, and clear the reused profile's `SingletonLock`/`DevToolsActivePort` before launch.
- applies_to: other: Playwright connectOverCDP against a packaged Electron app with a reused userData directory
- packages: @playwright/test 1.65.0, electron 45.3.1
- assumed: the ws URL printed on startup always matches the live browser, so connectOverCDP to it is reliable.
- happened: ~1 in 7 of the reused-directory second launches, `browserType.connectOverCDP: Timeout 30000ms exceeded`. Diagnostics at the failure: the child was alive (`exitCode=null`), `GET /json/version` on the captured port returned **200**, and the data dir held `DevToolsActivePort`/`lockfile` — so the endpoint was live but the printed ws target id did not match it.
- why: with a reused profile Chromium can reuse the port (via the stale `DevToolsActivePort`) while generating a fresh browser target id after printing the startup line, so the printed GUID is stale; `connectOverCDP` to a non-existent target path waits forever.
- fix: `launch()` deletes the stale `Singleton*`/`DevToolsActivePort`/`lockfile` from a reused data dir, waits for `GET /json/version` to answer 200, then `connectOverCDP("http://127.0.0.1:PORT")` (not the printed ws URL).
- check: the full `pnpm test:e2e` green, `secure-storage.spec.ts --repeat-each=25` green, and a 25-cycle relaunch loop on one data directory green; before the fix the full suite failed ~1 in 7 on the second launch.
- evidence: the failing run's diagnostics (`exitCode=null`, `/json/version -> 200`, `DevToolsActivePort`), tests/e2e/app.ts `launch()`.

## P2b.1 — Playwright's connectOverCDP emulates `prefers-color-scheme: light`: Electron's `nativeTheme.themeSource` never reaches the page
- kind: not-in-docs
- rule: If an Electron page attached with connectOverCDP ignores `nativeTheme.themeSource` (main says dark, matchMedia says light), call `page.emulateMedia({ colorScheme: null })` before checking the theme.
- applies_to: @playwright/test@>=1.40 (connectOverCDP to Electron), electron@>=28
- packages: @playwright/test@1.65.0, electron@45.3.1
- assumed: attaching over CDP to an app's own window observes the page as it is; P2's tests set the scheme with `emulateMedia({ colorScheme })`, which hid the default.
- happened: after `window.cairn.setTheme("dark")`, main reported `nativeTheme.themeSource = "dark"`, `shouldUseDarkColors = true`, but the page reported `matchMedia("(prefers-color-scheme: dark)").matches = false` and `body` background `rgb(255, 255, 255)`. The real app (no Playwright) follows the choice.
- why: Playwright's default context applies its colour-scheme emulation (light) to every page it attaches to, and emulation wins over the browser's own preference, which is what `themeSource` sets.
- fix: every P2b e2e page first runs `page.emulateMedia({ colorScheme: null, reducedMotion: null })` (`realMedia()` in `tests/e2e/brand.spec.ts`), and the theme is then set only through the app's own mechanism.
- check: the same launch, after `emulateMedia({ colorScheme: null })`: `matchMedia(...dark).matches = true`, background `rgb(14, 14, 15)` (= `#0e0e0f`, the dark token); the e2e "the theme choice survives a restart" passes for System, Light and Dark.
- evidence: P2b session 2026-11-12, scratch attach script output `theme [ 'dark', true ] [ false, 'rgb(255, 255, 255)' ]`, then `[ 'dark', true ] [ true, 'rgb(14, 14, 15)' ]`.
- snippet:
  ```ts
  // before: page sees light whatever main chose
  await page.evaluate(() => window.cairn.setTheme("dark"));
  // after
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
  await page.evaluate(() => window.cairn.setTheme("dark"));
  ```

## P2b.2 — A logo's hairline gaps vanish when scaled: the cairn's four stones merged into one shape even at 128 px
- kind: design
- rule: If a mark is several shapes separated by thin gaps, count its connected shapes at every size it ships at; below the size where a gap is ≥1 px, give each shape its own band or pull it in, by hand.
- applies_to: other: any multi-part logo or icon rendered to a Windows .ico or drawn small in an app
- packages: none (own scripts on node:zlib); electron-builder@26.18.0 for the .ico
- assumed: only 16–32 px icon sizes need hand hinting; 128 and 256 px and a 17 px in-app mark drawn as SVG keep the stones apart.
- happened: `tests/brand.test.ts` counted bright 4-connected regions per icon size: at 128 px the true geometry gave 1 region, not 4 (`expected 1 to be 4`). The artwork's narrowest gaps are about 1 unit of the 100-unit-tall mark, so they are under one pixel wherever the mark is drawn under ~100 px tall. In the gallery, the 48 and 64 px marks also read as joined.
- why: anti-aliasing turns a sub-pixel gap into partial coverage above the half-way level, so neighbouring stones touch.
- fix: icon 16–64 px: whole-row bands per stone with ≥1 clear row (`HINTS`); 128/256 px: each stone pulled in 0.6/0.9 px along its normals; in the app, generated `MARK_STONES_SMALL` (7-unit gaps, under 40 px) and `MARK_STONES_MEDIUM` (2.5-unit gaps, 40–119 px).
- check: `npx vitest run tests/brand.test.ts`: four shapes at 16, 24, 32, 48, 64, 128 and 256 px; band gaps > 5 units (small) and > 2 units (medium). Looked at: `artifacts/p2b/brand/icon-sheet.png`, zoomed wordmark and status mark at 17/16 px.
- evidence: P2b session 2026-11-12; the failing run, then 11 passing brand tests after the fix.
- snippet:
  ```js
  // before: 128: { inset: 8, radius: 22, mark: 62 }            → 1 shape
  // after:  128: { inset: 8, radius: 22, mark: 62, stoneInset: 0.6 } → 4 shapes
  ```

## P2b.3 — With Playwright attached over CDP, an Electron page stays "visible" after `BrowserWindow.hide()`
- kind: tools
- rule: If a test hides an Electron window and `document.visibilityState` stays "visible", Playwright's attach is holding it: prove hidden-window behaviour with only main's Node inspector attached.
- applies_to: @playwright/test@>=1.40 (connectOverCDP to Electron), electron@>=28
- packages: @playwright/test@1.65.0, electron@45.3.1
- assumed: after `win.hide()` the page reports `hidden` and fires `visibilitychange`, so a test can check that loops stop.
- happened: in the e2e (`launch()` attaches Playwright over CDP), `await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("hidden")` failed after `win.hide()`: it stayed "visible".
- why: Playwright's attach keeps its pages visible (UpFork lesson L-AYBF found the same with Chrome); the app's own window was hidden.
- fix: the hidden-window proof (`tests/e2e/brand.spec.ts`, "a hidden window runs no animation") starts the installed app with `--inspect=0` only and reads the page through main's `webContents.executeJavaScript`.
- check: no Playwright attached: shown `{"vis":"visible","running":3}`, after `hide()` `{"vis":"hidden","running":0}`, after `show()` `{"vis":"visible","running":3}` (the session's working mark).
- evidence: P2b session 2026-11-12, first `brand.spec.ts` run (failure at line 348), then the scratch main-only check, then the rewritten test.
- snippet:
  ```js
  // before: Playwright attached — stays "visible"
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  // after: no Playwright; main's inspector only
  spawn(INSTALLED_EXE, ["--inspect=0", `--cairn-data-dir=${dir}`]);
  // Runtime.evaluate in main: win.hide(); win.webContents.executeJavaScript("document.visibilityState")
  ```

## P4.1 — A test server that calls `socket.destroy()` right after `res.write()` sends nothing: the "drop after N events" lost all N
- kind: not-in-docs
- rule: If a fake server must cut a stream after N events, await each `res.write(chunk, cb)` callback before `res.socket.destroy()`; an unawaited write is discarded by destroy.
- applies_to: other: Node `node:http` servers simulating a mid-stream disconnect (Node 22.23, Node 24 in Electron 45)
- packages: node@22.23.1 (Vitest), Cairn fake provider (`packages/providers/src/fake/server.ts`)
- assumed: `res.write()` puts the bytes on the wire, so destroying the socket afterwards cuts the stream after what was written.
- happened: The contract case "mid-stream disconnect" (drop after 4 SSE events) reached the client with no event at all: `expected [] to deeply equal [ { type: 'text', text: 'Hello' } ]`, for both adapters.
- why: `write()` only queues the chunk in the stream's buffer; `socket.destroy()` drops whatever is still queued instead of flushing it.
- fix: The fake provider awaits every write's callback (`await new Promise(r => res.write(bytes, r))`) before the next step, so a drop happens after bytes really left.
- check: Scratch script, 20 runs each, server writes 4 SSE events then `res.socket.destroy()`: plain writes → `0,0,0,…` events received every run; awaited writes → `4,4,4,…` every run. Contract suite then 28/28.
- evidence: `node drop.mjs plain` → "events received per run: 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0"; `node drop.mjs await` → "4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4" (Node 22.23.1, 2026-11-12).
- snippet:
```js
// before: the client receives nothing
res.write(`data: ${event}\n\n`);
res.socket.destroy();
// after: the client receives every event written before the cut
await new Promise((r) => res.write(`data: ${event}\n\n`, r));
res.socket.destroy();
```

## P4.2 — `race(iterator.next(), …)` that rejects early leaves the `next()` promise unhandled: Vitest reports it on every cancel
- kind: my-mistake
- rule: If a helper takes a promise and may reject before awaiting it (already failed, already cancelled), attach `promise.catch(() => {})` first; the caller created it and it will reject too.
- applies_to: vitest@5.1.0 (reports "Unhandled Rejection"), node@>=22
- packages: vitest@5.1.0, node@22.23.1
- assumed: Returning `Promise.reject(failure)` when the call had already failed was enough; the argument promise "belonged" to the caller.
- happened: Every cancel test passed but Vitest printed `Vitest caught 2 unhandled errors during the test run … ProviderError: Stopped.` from `AbortSignal.onAbort`: the stream loop resumed after the abort, called `race(iterator.next(), …)`, the race returned early, and the `next()` promise of the destroyed socket rejected later with no handler.
- why: Arguments are evaluated before the call, so `iterator.next()` existed (and was doomed) before `race` looked at the failure flag.
- fix: `race` attaches a no-op `catch` to the promise it was given before returning the early rejection (`packages/providers/src/transport.ts`).
- check: `npx vitest run packages/providers/src/recovery.net.test.ts` → before: "Tests 20 passed (20) / Errors 2 errors"; after: "Tests 20 passed (20)" and no error block.
- evidence: Vitest output before and after, 2026-11-12.
- snippet:
```ts
race<T>(promise: Promise<T>): Promise<T> {
  if (this.failure) {
    promise.catch(() => {}); // it will reject too: handle it, or it is "unhandled"
    return Promise.reject(this.failure);
  }
  …
}
```

## P4.3 — A socket `pause()`d after a proxy handshake stays paused under Node's HTTP client: the response never arrives
- kind: not-in-docs
- rule: If an HTTP request over a hand-made tunnel (CONNECT, SOCKS) times out waiting for headers, do not `pause()` the socket after the handshake; hand it over flowing, in the same tick.
- applies_to: other: node `http.request({ createConnection })` over a tunnelled `net.Socket` (Node 22.23; Electron 45's Node 24)
- packages: node@22.23.1
- assumed: Node's HTTP client would resume the socket when it attached its own `data` listener, as adding a `data` listener does for a stream that was never paused.
- happened: Through the local HTTP CONNECT proxy: tunnel opened (`proxy 2.6 ms`, `connect 3.7 ms`), then `ProviderError: The provider did not start answering within 1.5 s. {"code":"first_byte"}`; the proxy had logged the target, the provider had answered.
- why: After an explicit `pause()`, `readableFlowing` is `false`, and a new `data` listener does not resume a stream in that state (only one whose `readableFlowing` is `null`).
- fix: The handshake reader removes its listeners and leaves the socket flowing; TLS (which takes the handle at once) or the HTTP client (on `nextTick`) attaches before any I/O callback, and bytes a proxy sends after its reply are refused as a protocol error.
- check: Same request through the same proxy after the fix: `proxy 2.6`, `connect 3.3`, `http 8.6`, `status 200 {"object":"list",…}`; network.net.test.ts went from 7 failed / 7 passed to 14 passed.
- evidence: scratch output before/after, 2026-11-12.
- snippet:
```ts
// before: hangs until the first-byte timeout
cleanup(); socket.pause(); resolve(status);
const req = http.request({ createConnection: () => socket, … });
// after: the HTTP client's data listener reads the response
cleanup(); resolve(status);
const req = http.request({ createConnection: () => socket, … });
```

## P4.4 — `tls.connect({ socket })` over a tunnel checks the certificate against the wrong name unless `host` is passed: ERR_TLS_CERT_ALTNAME_INVALID
- kind: not-in-docs
- rule: If TLS over an existing socket (a CONNECT or SOCKS tunnel) fails with ERR_TLS_CERT_ALTNAME_INVALID for a valid certificate, pass the target as `host` to `tls.connect` (and `servername` only for DNS names).
- applies_to: other: node `tls.connect({ socket })` (Node 22.23; Electron 45's Node 24)
- packages: node@22.23.1, openssl from Git for Windows (test certificate)
- assumed: The certificate is checked against the server name in use; for an IP address (no SNI allowed) against that IP.
- happened: A certificate made for `subjectAltName=IP:127.0.0.1`, trusted through `ca`, failed directly and through both tunnels: `expected 'ERR_TLS_CERT_ALTNAME_INVALID' to be 'ok'`. An untrusted-certificate test beside it passed, which hid that the name check itself was wrong.
- why: With `socket` given and neither `servername` nor `host`, `checkServerIdentity` is called with Node's default host, not the tunnel's target; SNI must not carry an IP, so for an IP target nothing named it.
- fix: `tlsConnect({ socket: raw, host, ...(isDnsName ? { servername: host } : {}), ca })` in `packages/providers/src/transport.ts`.
- check: `npx vitest run packages/providers/src/network.net.test.ts` → before: 3 failed / 15 passed (all trusted-TLS cases); after: 18 passed (HTTPS direct, through HTTP CONNECT, through SOCKS5, plus the untrusted case still failing at the TLS step).
- evidence: test output before and after, 2026-11-12.
- snippet:
```ts
// before: valid certificate rejected (checked against the default host)
tls.connect({ socket, ...(isIp ? {} : { servername: host }), ca });
// after
tls.connect({ socket, host, ...(isIp ? {} : { servername: host }), ca });
```

## P4.5 — electron-vite's main build ignores top-level `resolve.conditions`: the packaged core bundled a stale `dist/` of a workspace package
- kind: not-in-docs
- rule: If an electron-vite main or preload bundle holds old code of a workspace package, set `ssr: { resolve: { conditions, externalConditions: conditions } }` there too; `resolve.conditions` alone does not reach that build.
- applies_to: electron-vite@6.0.0, vite@8.3.8
- packages: electron-vite@6.0.0, vite@8.3.8, pnpm@12.8.1
- assumed: `resolve: { conditions: ["source", …] }` in the `main` section made every `@cairn/*` import resolve to its TypeScript source (D-P1-04 said so), so the bundle could never hold an outdated `dist/`.
- happened: The packaged core answered an add-a-key request with a message its own schema rejected: `core produced an invalid message; not sent … outcome.account.models.0.enabled: invalid_type`. Its bundle had the new core code but `@cairn/db`'s P3 code (no `enabled`, no `format`). `pnpm build` had run desktop's `electron-vite build` (out/main/core.js at 21:20:14) in parallel with db's `tsc` (dist written 21:20:17): desktop does not depend on db, so pnpm does not order them.
- why: Main and preload build as Vite's SSR environment, where module resolution reads `ssr.resolve.conditions`; the top-level option applies to the client build. Without it, the package's `default` export (`dist/`) was used. Earlier phases passed only because their `dist/` happened to be current.
- fix: `ssr: { resolve: { conditions, externalConditions: conditions } }` in the `main` and `preload` sections of `apps/desktop/electron.vite.config.ts`.
- check: A marker line planted in `packages/db/dist/repositories.js`, then `electron-vite build`: before the fix `grep -c resolved-from-dist out/main/core.js` → 1; after → 0, and the bundle has the source's `r["enabled"]` → 1.
- evidence: file times and the core log above (2026-11-12); marker test before/after.
- snippet:
```ts
main: {
  resolve: { conditions },                                        // not enough for main/preload
  ssr: { resolve: { conditions, externalConditions: conditions } }, // workspace packages from source
  build: { externalizeDeps: false, … },
},
```

## P5.1 — `pnpm install --offline` after a lockfile change fails pnpm 12's supply-chain check: ERR_PNPM_NO_OFFLINE_META
- kind: tools
- rule: If `pnpm install --offline` fails with ERR_PNPM_NO_OFFLINE_META right after a new dependency, run the install online once: the lockfile check needs registry metadata that the offline cache does not hold.
- applies_to: other: pnpm 12 with supply-chain lockfile verification
- packages: pnpm@12.8.1
- assumed: Adding a workspace dependency already in the store (`zod@4.6.7`) to another package needed no network, so `--offline` would link it.
- happened: The first `--offline` run (lockfile unchanged in the store's view) said "Lockfile passes supply-chain policies (verified 1h ago) … Already up to date". After the lockfile gained 3 lines, `--offline` printed `✗ Lockfile failed supply-chain policy check (565 entries in 1.7s)` and `ERR_PNPM_NO_OFFLINE_META: Failed to resolve @babel/compat-data in package mirror …\metadata-full\…`.
- why: The verification re-checks every lockfile entry against full registry metadata once the lockfile changed, and that metadata is not in the offline mirror.
- fix: `pnpm install` online: `✓ Lockfile passes supply-chain policies (565 entries in 5.8s) … Already up to date`.
- check: `ls packages/core/node_modules` lists `zod@` after the online install.
- evidence: both outputs above, 2026-11-12 22:31–22:32.
- snippet:
```sh
pnpm install --offline   # ✗ ERR_PNPM_NO_OFFLINE_META after the lockfile changed
pnpm install             # ✓ verified in 5.8 s, nothing downloaded
```

## P5.2 — A characters/4 token estimate ran 2–6 % under the provider's count of the wire body: a 3,000-token budget let 3,090 through
- kind: design
- rule: If a context budget is checked with a characters-based token estimate of the internal request, add a margin (Cairn: 10 %) and measure the estimate against the provider's reported input on a long run.
- applies_to: other: token budgets estimated from characters
- packages: @cairn/core@0.1.0 (P5), the fake provider of @cairn/providers@0.1.0
- assumed: Estimating the internal request (system, tools, messages as JSON) at 4 characters a token is as large as the wire body, so a request estimated at 3,000 is at most 3,000 for the provider.
- happened: Over 120 requests of the long-session proof the estimate was 1.7–5.7 % below the fake's reported input (wire body / 4); the largest request was estimated at exactly the 3,000 budget and reported as 3,090.
- why: The wire format is longer than the internal one: role wrappers, `tool_calls` arguments as escaped JSON strings, the adapter's field names.
- fix: Budgets are compared with the estimate × 1.1 (`ESTIMATE_MARGIN`, D-P5-05).
- check: The same proof after the change: largest estimated 2,719, largest reported 2,797, budget 3,000; 4/4 proofs pass.
- evidence: `[P5] long session …` lines before (3,000 / 3,090) and after (2,719 / 2,797), 2026-11-12.
- snippet:
```ts
const plan = planCompaction(view, limits, (state) => Math.ceil(estimateRequest(build(state)) * (1 + ESTIMATE_MARGIN)), ulid);
```

## P5.3 — Killing a process "when the watcher sees event X" lands later than X: at `tool.call.requested` the log already had `tool.started`
- kind: tools
- rule: If a crash test kills a process when an event arrives over IPC, read the log after the kill to see where it really stopped, and report that state, not the trigger's name.
- applies_to: other: crash and resume tests driven by events streamed from a child process
- packages: node@22.23.1 (child_process IPC, SIGKILL on Windows)
- assumed: Killing the core the moment the driver received `tool.call.requested` would stop it between the request and `tool.started`, a different state from "inside the tool".
- happened: 5 of 5 kills triggered at `tool.call.requested` found `tool.started` as the last event in the log (and in every one the tool had not yet written its side effect); the state was the same as for the kills triggered 300 ms into the tool.
- why: The core writes `tool.started` in the same tick as it sends the earlier event over IPC; the message reaches the driver and its kill reaches the process only after that.
- fix: The proof records the log's last event and its state for every kill (`lastBefore`, `state`) and judges the resume by that state.
- check: `pnpm test:resume`: `tool call requested: 5/5; log at the end: a call running (started, no result)`.
- evidence: the resume proof's rows, 2026-11-12.
- snippet:
```js
const lastBefore = db.events.read(sessionId).at(-1)?.type; // "tool.started", not the trigger "tool.call.requested"
```

## P6.1 — @vscode/ripgrep 1.18 ships its binary as a platform optional dependency, not a postinstall download
- kind: newer
- rule: If you add @vscode/ripgrep >=1.15, expect no postinstall download and no build-script approval: the rg binary comes from an optional dependency @vscode/ripgrep-<platform>; resolve it with `require("@vscode/ripgrep").rgPath`.
- applies_to: @vscode/ripgrep@>=1.15
- packages: @vscode/ripgrep@1.18.0, @vscode/ripgrep-win32-x64@1.18.0 (ripgrep 15.0.0)
- assumed: older @vscode/ripgrep downloaded rg in a postinstall, which pnpm blocks until approved (like Electron, LESSONS P1.1), so I expected to approve a build and risk a slow fetch on this network.
- happened: `pnpm add @vscode/ripgrep@1.18.0` installed in 25 s, added 2 packages, ran no build script, and the binary was already present at node_modules/.pnpm/@vscode+ripgrep-win32-x64@1.18.0/.../bin/rg.exe. `rgPath` resolved it; `rg --version` printed 15.0.0. Nothing was fetched at run time.
- why: 1.18 moved the prebuilt binaries into per-platform optional dependencies published to npm, so the package install carries the binary instead of fetching it in a lifecycle script.
- fix: Depend on @vscode/ripgrep, resolve `rgPath` at run time (with a CAIRN_RG_PATH override and a PATH fallback), and record the MIT licence. No onlyBuiltDependencies entry is needed.
- check: `node -e "const {rgPath}=require('@vscode/ripgrep');console.log(require('fs').existsSync(rgPath))"` from packages/tools printed the rg.exe path and `true`; `rg --version` → ripgrep 15.0.0.
- evidence: install log "Packages: +2 ... Done in 25.2s"; rgPath = ...@vscode+ripgrep-win32-x64@1.18.0/.../rg.exe, exists true.

## P6.2 — PowerShell -Command does not propagate a native program's exit code; it exits 0/1
- kind: not-in-docs
- rule: If a command run through `powershell -Command "<cmd>"` reports exit code 1 (or 0) when the native tool really exited 3, append `; exit $LASTEXITCODE` so PowerShell's own exit code equals the last native command's.
- applies_to: other: spawning a command through powershell.exe / pwsh -Command and reading its exit code
- packages: PowerShell 7 (pwsh) and Windows PowerShell
- assumed: `pwsh -NoProfile -Command "node -e \"process.exit(3)\""` would make the pwsh process exit 3, like `cmd /c` propagates errorlevel.
- happened: the run_command proof asserted exitCode 3 and got 1: PowerShell sets its own exit code from the pipeline's success (0) or an error (1), not from a native program's exit code (which it keeps only in $LASTEXITCODE).
- why: $LASTEXITCODE holds a native program's exit code, but the host process's exit code is PowerShell's own unless the script ends with an explicit `exit`.
- fix: run the command as `-NoProfile -NonInteractive -Command "<cmd>; exit $LASTEXITCODE"`. cmd.exe needs nothing (its /c already propagates errorlevel).
- check: the run_command exit-code test went from exitCode 1 (fail) to 3 (pass) once `; exit $LASTEXITCODE` was appended.
- evidence: `node -e "process.exit(3)"` through pwsh: exitCode 1 before, 3 after; packages/tools/src/run-command.test.ts green.

## P6.3 — TextDecoder("utf-8") silently strips a leading BOM, so a BOM must be detected from the raw bytes
- kind: not-in-docs
- rule: If you want to keep a file's UTF-8 BOM through an edit, test for it on the raw bytes (EF BB BF); do not rely on the decoded string starting with U+FEFF — TextDecoder removes it.
- applies_to: other: Node TextDecoder / edit tools that preserve encoding
- packages: Node 22.23.1 (built-in TextDecoder)
- assumed: `new TextDecoder("utf-8",{fatal:true}).decode(bytes)` would keep a leading BOM as a U+FEFF character, so `text.startsWith("﻿")` would detect it.
- happened: the decoded string had no BOM character (it was stripped), so the edit wrote the file back without its BOM; the proof read bytes[0]=0x68 ('h') instead of 0xEF.
- why: the WHATWG TextDecoder for utf-8 strips a leading BOM by default (ignoreBOM is false).
- fix: detect the BOM from the first three bytes (0xEF 0xBB 0xBF) of the original buffer and re-prepend U+FEFF when writing; the decoded text is already without it.
- check: the "keeps a byte-order mark" test went red (104 vs 239) then green; the rewritten file's first byte is 0xEF and its text round-trips to "﻿hello there\n".
- evidence: packages/tools/src/tools-behavior.test.ts "keeps a byte-order mark" passes.

## P6.4 — On Windows without privilege, symlinks fail EPERM and 8.3 short names may be off; junctions still work
- kind: tools
- rule: If a confinement/path test must create reparse points on Windows, expect symlinkSync(...,'file'|'dir') to throw EPERM without admin or Developer Mode, and 8.3 short names to be unavailable on many volumes; use a 'junction' (no privilege needed) for the directory-link case and record the ones you could not create.
- applies_to: other: Windows filesystem tests (symlinks, junctions, 8.3 names)
- packages: Node 22.23.1 on Windows 11
- assumed: a test could create a file symlink, a dir symlink and obtain an 8.3 short name to exercise every §5.6.1 escape case locally.
- happened: symlinkSync for a file and a dir both threw "EPERM: operation not permitted, symlink ..."; the 8.3 short-name lookup returned nothing (8.3 disabled on the temp volume); only the junction (symlinkSync(target,path,'junction')) succeeded and was tested (escape refused).
- why: creating a symlink needs SeCreateSymbolicLinkPrivilege (admin or Developer Mode); junctions need none; 8.3 name creation is controlled by fsutil 8dot3name and is often disabled.
- fix: create what the host allows (junction), assert the escape is refused for it, and report in PROGRESS which cases could not be created and why — the resolver treats symlinks/8.3/junctions identically via realpath.native, so the junction case exercises the same code path.
- check: confine.test.ts logged "created here: junction; could not create: symlink-file (EPERM...), symlink-dir (EPERM...), short-8.3 (8.3 short names are not available...)"; 12 cases tried, 0 secret leaks; 3000 fuzzed paths, 0 misclassified.
- evidence: packages/tools/src/confine.test.ts stdout line; all 7 tests pass.

## P6.5 — realpath.native throws on a non-existent path, so confining a new file needs the nearest existing ancestor plus the missing tail
- kind: my-mistake
- rule: To confine a path that does not exist yet, walk up to the nearest existing ancestor, canonicalize that with realpath.native, and re-append ALL the remaining (missing) segments — not just the ancestor, or you drop the filename and resolve to the folder.
- applies_to: other: path-confinement for a to-be-created file on Windows
- packages: Node 22.23.1
- assumed: my ancestor walk returned the canonicalized ancestor when it found one, with an empty tail at the first step (the full path's parent exists), so write_file tried to write to the folder itself.
- happened: write_file failed with "EPERM: operation not permitted, rename '...\\.tmp' -> '...\\project'" — the resolved real path was the project root, with the filename dropped, because the loop returned at the first existing ancestor without re-appending the segments below it.
- why: at step one the ancestor was `project` (exists) and the tail I had collected was still empty (I appended the current segment only after the existence check).
- fix: compute the tail as parts.slice(i) when ancestor = parts.slice(0,i) exists, so the missing segments are re-appended in one go.
- check: the backup proof (new-file write) went from EPERM to green; write_file now creates `project/a.txt`, not `project`.
- evidence: packages/core/src/session/backup.test.ts passes (4/4).

## P6.6 — createRequire(import.meta.url) in a bundled-core module collides with electron-vite's injected require: duplicate declaration crashes the whole core
- kind: tools
- rule: In any packages/* module that electron-vite bundles into the core, never declare a top-level `const/var require = createRequire(import.meta.url)` — name it something else (requireHere). electron-vite injects its own top-level `require`, and two `require` declarations in the bundled scope is a SyntaxError that stops the core loading, so the GUI never becomes usable while the CLI (tsc build) is fine.
- applies_to: other: electron-vite bundling of a workspace package that uses createRequire
- packages: electron-vite (vite 8.3.8), Electron 45.3.1
- assumed: `const require = createRequire(import.meta.url)` in grep.ts was fine; it worked under tsc (CLI) and every unit test.
- happened: after P6, every e2e test that drives the packaged GUI timed out at the 20 s expect, while CLI e2e passed; the bundled apps/desktop/out/main/core.js had both electron-vite's `const require = __shims_module__.createRequire(import.meta.url)` and my `var require = createRequire(import.meta.url)` — two `require` declarations in one module scope, a SyntaxError, so the core utility process never loaded and main's "first ping" was never answered.
- why: electron-vite concatenates modules into one core.js and adds a require shim for CJS interop; a module that also declares `require` at top level duplicates it in the shared scope.
- fix: rename the local to `requireHere`; `node --check out/main/core.js` then parses and every GUI e2e passes again.
- check: before: the first grep showed `const require = __shims_module__...` (line 15) and `var require = createRequire...` (line 4688). After the rename: only `var requireHere = createRequire(import.meta.url)`, `node --check apps/desktop/out/main/core.js` prints nothing (parses), e2e green.
- evidence: e2e went from 31 GUI tests failing (CLI passing) to the full suite green after the one-line rename; `node --check` passes on the rebuilt bundle.

## P6.7 — A real-process proof that captures a child pid via the shell's stdout flakes under the full parallel test suite; signal through a file instead
- kind: tools
- rule: When a test spawns a real process tree and needs the grandchild's pid, have the child write its pid to a file and poll the file with a generous deadline; do not read it from the command's stdout, whose delivery through PowerShell is delayed under a saturated machine and can arrive after the kill.
- applies_to: other: Vitest tests that spawn real processes through a shell on Windows
- packages: Node 22.23.1, PowerShell 7, Vitest 5.1.0
- assumed: reading "CHILD:<pid>" from the command's stdout via onOutput was reliable; it passed every time the test ran alone.
- happened: in the full `pnpm test` (many files in parallel, including one that generates 10,000 files), the process-tree-kill proof failed with the grandchild pid never captured (`expected 0 to be greater than 0`), because the sleeper's stdout line was not forwarded through pwsh before the timeout killed the tree; run alone, the same test passed 8/8.
- why: under heavy parallel load the node parent's stdout, piped through pwsh, is not delivered to the parent process in time; the kill lands first and the buffered line is lost.
- fix: the sleeper writes its grandchild pid to a file; the timeout test reads the file after the tree is killed, and the cancel/background tests poll the file (up to 10 s) before killing. No dependency on stdout timing.
- check: `pnpm test` (all 33 files in parallel) passes run-command.test 8/8; it had failed 1/8 at that test twice before the change.
- evidence: run-command.test.ts uses a pidfile; two full-suite runs failed on stdout capture, the full-suite run after the change is green.

## P7.1 — An infinite CSS loop on an empty state cost about 13 % of a core in the renderer and again in the GPU process, at idle
- kind: design
- rule: If an Electron app is never idle in CPU, look for a CSS animation with `infinite` on screen; let loops that wait on the person play a few cycles and rest (`animation.effect.updateTiming({ iterations: n })`).
- applies_to: electron@>=30, other: Chromium CSS animations of transforms
- packages: electron@45.3.1, react@19.3.1
- assumed: a transform-only CSS animation runs on the compositor and costs next to nothing, so a slow 6 s sway on the empty state could loop forever.
- happened: measured with nothing attached, 30 s of idle: renderer 4.16 s and GPU process 3.98 s of CPU (all five processes about 8.2 s), while the screen showed only the empty state's swaying mark.
- why: every frame of a running animation is a compositor frame: the renderer produces it and the GPU process draws it, 60 times a second, however small the movement.
- fix: `CairnMark` takes `restAfter`; for the empty and "waiting for you" loops the CSS animation's iteration count is set to 3 once it has started, so it ends at the end of a cycle, at rest; the word beside the mark keeps the state.
- check: the same measurement after the change: all five processes 0.078 s of CPU over 30 s (0.3 % of one core) with no session, 0.063 s with a 120-event session; `tests/e2e/budgets.spec.ts` asserts under 2 %.
- evidence: `scratchpad mem.mjs` before: gpu 3.98 s, renderer 4.16 s per 30 s; after: 0.02 s and 0.11 s; budgets.spec numbers in PROGRESS P7.
- snippet:
```tsx
useEffect(() => {
  if (!restAfter || !shown || !LOOPS.has(shown)) return;
  const frame = requestAnimationFrame(() => {
    for (const a of ref.current!.getAnimations({ subtree: true })) a.effect?.updateTiming({ iterations: restAfter });
  });
  return () => cancelAnimationFrame(frame);
}, [shown, key, restAfter]);
```

## P7.2 — Scrolling a long virtualised list left 95 MiB of garbage in the renderer; V8 gave it back on its own within a minute
- kind: not-in-docs
- rule: If renderer memory jumps after scrolling a long list, measure again after a minute of idle before optimising: read `Runtime.getHeapUsage`, wait, then `HeapProfiler.collectGarbage` to split live data from garbage.
- applies_to: electron@>=30, @playwright/test@>=1.40
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: (D-P2-15) the 80 MiB the renderer grew with a long transcript was probably garbage, not proved.
- happened: a 5,000-event session (2,003 rows): renderer private 75 MiB when opened, 159 MiB right after scrolling every row through (JS heap 45 MiB total, 21 MiB used), 63 MiB after one minute of idle with no forced collection (heap 8.8 MiB total), 60 MiB after a forced collection.
- why: unmounted rows (DOM, layout objects, parsed markdown) are garbage until V8 and Blink's collector run; the idle-time collector runs soon after input stops, not at once.
- fix: none needed in the code; the idle memory budget is measured after 60 s of idle, and the test records opened, scrolled, a minute later, and collected.
- check: `tests/e2e/budgets.spec.ts` "the renderer's heap…": scrolled 158.8 MiB → idle minute 63.1 MiB → collected 60.2 MiB.
- evidence: `[p7] renderer heap:` line in the e2e output (PROGRESS P7).

## P7.3 — Killing an Electron utility process on quit left the command it had started running after the app was gone
- kind: not-in-docs
- rule: If a utility process spawns children, ask it to end them (and wait briefly) before `child.kill()` on quit: on Windows the children of a killed process keep running, holding files and folders.
- applies_to: electron@>=22 (utilityProcess), other: Windows process trees
- packages: electron@45.3.1
- assumed: stopping the core with `utilityProcess.kill()` in `before-quit` also ended whatever the core had started.
- happened: an e2e that quit the app while the agent ran `ping -n 40 127.0.0.1` failed in its teardown with `EBUSY: resource busy or locked, rmdir '…\cairn-e2e-data-project-HgtwdP'`: the ping (the folder was its working directory) outlived the app.
- why: Windows does not end a process's children when the process is killed; the core's own cancel path (which runs `taskkill /T` on the command's tree) never ran.
- fix: a `shutdown` message: main prevents the first `before-quit`, asks the core to cancel its runs (each cancelled command's tree is ended synchronously), waits at most 3 s for the answer, then stops the core and quits.
- check: the same e2e passes and its teardown removes the project folder; the supervisor unit test proves the core is stopped even when it never answers.
- evidence: teardown error before; `brand.spec.ts` "the mark…" green with no EBUSY after (PROGRESS P7).

## P7.4 — Through the agent's shell tool, a quoted heredoc that contains an apostrophe failed to parse: "unexpected EOF while looking for matching `''"
- kind: tools
- rule: If a here-document passed to the Bash tool fails with "unexpected EOF while looking for matching", write the text to a file with the file-writing tool and `cat` or run that file instead.
- applies_to: other: Claude Code's Bash tool on Windows (Git Bash)
- packages: Git Bash (MSYS2) on Windows 11
- assumed: `cat <<'EOF' … EOF` passes its body literally, apostrophes and all.
- happened: five times in this phase a quoted heredoc whose body held apostrophes (`Ramin's`, `the model's`) or Python triple quotes failed before running with `/usr/bin/bash: -c: line N: unexpected EOF while looking for matching `''`; the same bodies written to a file ran. Not every such heredoc failed: a shorter one with an apostrophe (`session's`) appended to a file without trouble, so it is intermittent or length-dependent, not a rule of bash.
- why: not known; the command string seems to be checked for balanced quotes before bash sees the here-document, and the check does not always fire.
- fix: script and text bodies go to a scratch file through the file tool, then `python3 file.py` or `cat file >> target`.
- check: every later edit in the phase used a file and ran first time.
- evidence: the failing calls and the working ones are in this phase's session transcript.

## P7.5 — An unquoted heredoc ate the backslashes of Windows paths and regexes in generated code
- kind: my-mistake
- rule: If code generated through a shell here-document has `\\` or `\.` in it, quote the delimiter (`<<'X'`) or write the file directly; unquoted, bash turns `\\` into `\` before the code is written.
- applies_to: other: bash here-documents
- packages: Git Bash (MSYS2) on Windows 11
- assumed: an unquoted `<<X` keeps backslashes as written.
- happened: a test with `"C:\\Work\\App\\src\\a.ts"` was written as `"C:\Work\App\src\a.ts"` and failed (`expected 'C:WorkAppsrca.ts' to be 'srca.ts'`); a Python script's `"\\n"` became a real line break in a TypeScript string.
- why: in an unquoted here-document bash processes backslash escapes of `\`, `$` and backtick.
- fix: the file edited directly; later scripts written as files.
- check: `npx vitest run apps/desktop/src/renderer/src/lib/timeline.test.ts` 9/9 after the fix.
- evidence: the failing assertion above, then green.

## P8.1 — `pnpm install --offline` in a fresh folder with no lock file installed Next.js 16.4.3 from the store, 0 downloaded
- kind: tools
- rule: If a test needs a real framework app offline, write its package.json with exact versions already in the pnpm store and run `pnpm install --offline --ignore-scripts` with no lock file: it resolves from the store.
- applies_to: other: pnpm@>=12 <13 with a populated store; next@16.4.3
- packages: pnpm 12.8.1, next 16.4.3, react 19.3.1, react-dom 19.3.1
- assumed: after LESSONS P5.1 (`ERR_PNPM_NO_OFFLINE_META` after a lock file change), an offline install of a framework would fail without the network.
- happened: in an empty temp folder with only `package.json` (`next 16.4.3`, `react 19.3.1`, `react-dom 19.3.1`, exact) the install printed `Progress: resolved 21, reused 23, downloaded 0, added 21, done` in 22.9 s, and `next build` then compiled and prerendered `/` in 12.8 s, with no network use.
- why: the store's metadata cache already held these exact versions (an earlier build on this laptop installed them); with exact versions and no lock file there is nothing to reconcile, unlike P5.1's changed lock file. A range (`^16`) was not tried.
- fix: the Next.js sample of P8's proof is generated by the test, installed this way, and removed after.
- check: `npx vitest run packages/core/src/session/samples.net.test.ts` → the Next.js case passes (4/4, 62 s for all four samples).
- evidence: the install output above; the sample test's card with `build: { ok: true }` matched a second `pnpm run build` run by hand on the same files.
- snippet:
```js
spawnSync("pnpm", ["install", "--offline", "--ignore-scripts"], { cwd: dir, shell: true });
// package.json: { "dependencies": { "next": "16.4.3", "react": "19.3.1", "react-dom": "19.3.1" } }
```

## P8.2 — Adding two controls to a flex toolbar collapsed its one shrinkable label to an icon: give that label a floor
- kind: design
- rule: If a toolbar has one `shrink` label among `shrink-0` controls, give the label a min width and put new secondary controls outside the shrinking group; else adding a control hides the label.
- applies_to: other: CSS flexbox, tailwindcss@4
- packages: tailwindcss 4.3.5, react 19.3.1
- assumed: the folder name in the composer, set to `shrink` with `truncate`, would truncate to "cairn-e2e…" as the other controls grew.
- happened: after the "done when" menu (text) and the learning switch were added, the screenshot at 1280 × 820 showed the folder label as its icon alone (0 px of text) and the model as "fake-…"; every other item was `shrink-0`, so all the shortfall fell on the one shrinkable label.
- why: flex-shrink takes the whole overflow from the only item allowed to shrink; `min-width: 0` (needed for `truncate`) lets it reach zero.
- fix: the folder label got `min-w-[4.5rem]`; the new "done when" control became an icon button outside the shrinking group, its words moved to its label and to the timeline's "Done when …" line.
- check: `artifacts/p8/light-03-queue-while-checks-run.png` after the fix shows "cairn-e2e-…", "Auto", the model chip and "Accept edits" together.
- evidence: `light-02-verify-loop-and-proof-card.png` of the first run (label gone) against the second run's shots.

## P8.3 — A status icon that spins, used as a section header, made an idle board look busy
- kind: design
- rule: If a component's "in progress" icon animates, never use it as a group header or a legend: an empty "Working now" group then spins while nothing works. Use a still icon there.
- applies_to: other: any UI with an animated running-state icon
- packages: lucide-react 1.72.0, react 19.3.1
- assumed: the step-state icon (`StateIcon state="running"`, a spinning loader) would read as the group's symbol.
- happened: the overnight board's "Working now" header spun with zero sessions in it, the same failure the supervisor saw in P7's task list ("Done" in the header while a spinner turned).
- why: the icon means "this thing is running", not "the place for running things".
- fix: the group headers use still icons (`Activity`, `CirclePause`); spinners stay on rows whose own run is live.
- check: `artifacts/p8/dark-11-overnight-board.png` and `light-11-overnight-board.png` after the fix: no moving icon on an idle board.
- evidence: the first run's board screenshot against the second's.

## P10.1 — A web page's jump to file: never reaches will-navigate or setWindowOpenHandler: Chromium drops it in the renderer
- kind: not-in-docs
- rule: If a test expects main's will-navigate or setWindowOpenHandler to refuse a page's `location = "file:…"` or `window.open("file:…")`, check where the page stays instead: Chromium refuses it first and main never hears.
- applies_to: electron@45 (Chromium of that release); not checked on others
- packages: electron 45.3.1
- assumed: a page in the pane assigning `location.href` to a `file:` address would fire `will-navigate`, where main refuses it and puts a notice on the chrome; `window.open("file:…")` would reach `setWindowOpenHandler`.
- happened: no `will-navigate` and no window-open call for either; the page simply stayed. The same page assigning `app://cairn/index.html` (a registered privileged scheme) did reach `will-navigate` and was refused there (`pane: navigation refused` with `url: "app:…"`).
- why: Chromium blocks a navigation or popup from a web origin to a local file in the renderer before asking the browser process.
- fix: the separation e2e checks from main that the pane's URL did not change, and checks main's own guards where they are reached (`app:`, the address bar, `browser_open`, and the partition's `file:` handler, exercised by main loading the file address directly).
- check: `tests/e2e/p10.spec.ts` test 2 logs `[P10] navigations refused by main: [{"url":"app:…","what":"go to a"}]`; the pane stays at `/go-file` and `/go-app`; no `pane: new window handled` line names `file:`.
- evidence: the first run waited 20 s for a notice that never came (`element(s) not found`).

## P10.2 — A download that stays "progressing" with received = total − 1 is a wrong Content-Length, not a lost "done" event
- kind: my-mistake
- rule: If an Electron DownloadItem never emits "done" though the file is on disk, log getReceivedBytes() and getTotalBytes(): a server's Content-Length larger than its body keeps it waiting for bytes that never come.
- applies_to: electron@45; other: any HTTP test server written by hand
- packages: electron 45.3.1
- assumed: after "Save", `item.once("done")` never fired because the item's JS wrapper was collected (nothing held it); holding it in a Set did not help, nor did listening to "updated".
- happened: a poll every 500 ms logged `state: "progressing", total: 29, received: 28, onDisk: 28` for as long as it ran. The test server sent `Content-Length: 29` for `"month,total\nJanuary,1200.00\n"`, which is 28 bytes.
- why: the browser keeps the download open waiting for the byte the header promised; the file already holds every byte that came.
- fix: the site computes `Content-Length` with `Buffer.byteLength(CSV)`; the pane keeps the item referenced until it ends (cheap and safe) and uses "done" alone.
- check: `npx playwright test tests/e2e/p10.spec.ts -g "P10 2"` passes: "Saved report.csv to your Downloads folder." shows and the file holds the 28 bytes.
- evidence: three package-and-run rounds (about 4 min each) spent on the wrong theory before the bytes were logged.

## P10.3 — HID, serial and USB requests from a page without a user gesture never reach the session's select-*-device handlers
- kind: not-in-docs
- rule: If you test that a pane refuses HID, serial or USB, a script-only `requestDevice()`/`requestPort()` is rejected with SecurityError by Chromium before your handler runs; reaching the handler needs a real user gesture.
- applies_to: electron@45
- packages: electron 45.3.1
- assumed: `navigator.hid.requestDevice`, `navigator.serial.requestPort` and `navigator.usb.requestDevice` called from a page's script would go to `select-hid-device`, `select-serial-port`, `select-usb-device`, which refuse and are logged.
- happened: all three came back `denied:SecurityError` and main logged no refusal for them, while camera, microphone, screen, location, notifications, clipboard read, MIDI and persistent storage each went through `setPermissionRequestHandler` and were logged (`media, display-capture, geolocation, notifications, clipboard-read, midiSysex, persistent-storage`).
- why: these device pickers require transient user activation; without it the renderer rejects the call.
- fix: none needed for safety (the handlers refuse anyway); the threat model says which refusals the test saw in main and which Chromium made first.
- check: the `[P10] separation report` and `[P10] permissions refused in main` lines of `tests/e2e/p10.spec.ts` test 2.
- evidence: the report `"hid":"denied:SecurityError","serial":"denied:SecurityError","usb":"denied:SecurityError"`.

## P10.4 — Code written through `node -e` with a JS template literal turned `\\b` into a backspace and `\\n` into a real line break
- kind: tools
- rule: If you generate source code from a `node -e '…'` script, never put regex or string escapes inside its template literals; write the script to a file and use String.raw, or edit with the Edit tool.
- applies_to: other: Git Bash + node -e
- packages: node 22.23.1
- assumed: `\\b(browser|…)\\b` inside a template literal of a `node -e` script would land in the file as `\b(browser|…)\b`.
- happened: the file got U+0008 (backspace) characters, which ESLint reported as `no-control-regex: Unexpected control character(s) in regular expression: \x08, \x08`; elsewhere `"\\n"` in a replacement became a real line break and TypeScript said `TS1002: Unterminated string literal`.
- why: the shell passes `\\b` through; the template literal then reads `\b` as the backspace escape, and `\n` as a newline.
- fix: rewrote the lines with the Edit tool; later scripts went into files with String.raw.
- check: `pnpm lint` and `pnpm typecheck` clean after the fix.
- evidence: the lint and tsc errors quoted above (packages/tools/src/index.ts line 51, tests/e2e/site.ts line 59).

## P11.1 — An edit script's multi-line anchor was "missing" in a file git stores as LF: the working copy was CRLF
- kind: tools
- rule: If an exact-text edit script says a multi-line anchor is missing but you can see it, run `git ls-files --eol <file>`; `w/crlf` means normalize `\r\n` to `\n` before matching.
- applies_to: other: Git for Windows working trees with `text=auto eol=lf`; scripted string edits
- packages: git 2.52.0.windows.1, node 22.23.1
- assumed: every source file in this repository is LF on disk, because `.gitattributes` says `eol=lf` and the index holds LF.
- happened: a node script doing `s.includes(anchor)` on `packages/core/src/server.ts` threw `missing: let result; try { result = runSessionOp(database…` for a three-line anchor copied from the file; one-line anchors in the same file matched. `git ls-files --eol packages/core/src/server.ts` printed `i/lf w/crlf attr/text=auto eol=lf`. Git Bash's `grep -c $'\r'` on the file printed 0, which hid it.
- why: the working copy had been written with CRLF line ends (by an earlier tool) while git normalizes on commit, so `git diff` shows nothing; any anchor spanning a line break carries `\n` where the file has `\r\n`.
- fix: every edit script reads `readFileSync(f, "utf8").replace(/\r\n/g, "\n")` before matching and writes LF back (git's own normal form here).
- check: the same script then applied all its replacements; `git ls-files --eol` showed `w/lf` for the file afterwards and `git diff` held only the intended lines.
- evidence: the error text above; `i/lf w/crlf` before, `i/lf w/lf` after.
- snippet:
```js
// before
let s = readFileSync(f, "utf8");
// after
let s = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
```

## P11.2 — Playwright's page.screenshot of an Electron window hung until the test's 600 s timeout; capturePage answered at once
- kind: tools
- rule: If `page.screenshot` on an Electron window stops after "fonts loaded" and never returns, capture with `BrowserWindow.webContents.capturePage()` through `app.evaluate`, bounded in time.
- applies_to: @playwright/test@>=1.65 <2, electron@>=45 <46
- packages: @playwright/test 1.65.0, electron 45.3.1
- assumed: `page.screenshot` works on the packaged app as it did in the previous run of the same spec 20 minutes earlier.
- happened: the first `page.screenshot` of the run never returned; the test ended at its 600 s limit with `Error: page.screenshot: Target page, context or browser has been closed`, call log `taking page screenshot - waiting for fonts to load... - fonts loaded`. Nothing in the app had crashed.
- why: not proven. The window was covered by other windows on a busy laptop at the time; Playwright's screenshot waits for a new compositor frame, which a window that is not being painted may never produce. `capturePage` reads what the view has.
- fix: `shoot()` in `tests/e2e/p11.spec.ts` captures through `app.evaluate(… win.webContents.capturePage())`, inside `bounded(…, 30_000)`.
- check: the spec then passed alone (2.4 min) and in both whole-suite runs on the final build, 20 captures each time.
- evidence: the failing run's error context (`test-results/p11-…/error-context.md`, "Test timeout of 600000ms exceeded") and the passing runs.
- snippet:
```ts
const png = await bounded(`capture ${name}`, 30_000, () =>
  app.evaluate(async (electron) => {
    const win = electron.BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/"));
    return win ? (await win.webContents.capturePage()).toPNG().toString("base64") : undefined;
  }),
);
```

## P11.3 — Dark-theme captures showed light buttons and faint labels: colour transitions froze half-way in an unpainted window
- kind: tools
- rule: If a theme-switched capture shows light backgrounds only on elements with `transition-colors`, the window was not animating: turn transitions off (`* { transition: none !important }`) while capturing.
- applies_to: electron@>=45 <46, @playwright/test@>=1.65 <2
- packages: electron 45.3.1, @playwright/test 1.65.0, tailwindcss 4.3.5
- assumed: 400 ms after switching `nativeTheme.themeSource` and the emulated colour scheme is enough for 150 ms colour transitions to end.
- happened: in `dark-02` and `dark-04` the sidebar's labels were nearly invisible, the selected row and two buttons kept their light backgrounds, and the "Worktree" label stayed dim; every element without a transition was correct. The light shots of the same run were right.
- why: Chromium does not advance CSS transitions for a window that is not producing frames (the same covered window as P11.2), so the transitions that started at the theme switch were still at their first frame.
- fix: `shoot()` adds a style element turning transitions and animations off before the two captures and removes it after.
- check: re-run: `dark-04-environment-editor-value-hidden.png` shows the dark card, the dark button and full-strength labels; all 20 captures looked at.
- evidence: the two `dark-04` captures, before and after (described above).
- snippet:
```ts
await page.evaluate(() => {
  const s = document.createElement("style");
  s.id = "no-transitions";
  s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important}";
  document.head.append(s);
});
```

## P11.4 — An environment's partition folder could not be deleted in the same run after clearStorageData and closing its view
- kind: not-in-docs
- rule: If you must delete an Electron `persist:` partition's folder on Windows, clear it with `clearStorageData()` now and delete the folder at the next start, before any view uses that partition.
- applies_to: electron@>=45 <46 (Windows)
- packages: electron 45.3.1
- assumed: once the pane's `webContents` is closed and `session.clearStorageData()`, `clearCache()`, `clearAuthCache()` and `clearHostResolverCache()` have resolved, `rmSync(folder, { recursive: true, force: true, maxRetries: 3 })` removes `Partitions/env-<id>`.
- happened: the folder was still there afterwards (rmSync did not throw past its retries; `existsSync` was true). Electron has no API to close a session object, so its files stay open for the rest of the run.
- why: the `Session` for a partition lives until the app quits; Chromium keeps its databases open.
- fix: `main/partition-cleanup.ts`: delete now if possible, otherwise list the folder in `pending-partition-removals.json` and delete it at the next start before any pane exists; and never make a pane for that environment again in the run (that would reopen the storage).
- check: `tests/e2e/p11.spec.ts`: after removal and quit, the folder was listed; one relaunch on the same data folder and quit; the folder was gone (metric `relaunchedForPartition: true`, both proof runs).
- evidence: `test-results/p1-metrics.json` `p11.idleMemory.relaunchedForPartition = true`.
- snippet:
```ts
if (!removePartitionFolder(userData, folder)) { /* listed; removePendingPartitions(userData) at the next start */ }
```

## P11.5 — A 32-character branch slug cut inside a word ("…-say-hello-worl") read as a typo: cut at the last word boundary
- kind: design
- rule: If you shorten a title into a branch or folder name, cut at the last "-" before the limit (keep one long word whole up to the limit), never mid-word.
- applies_to: other: generated git branch and folder names shown to people
- packages: git 2.52.0.windows.1
- assumed: `slug.slice(0, 32)` was a fine way to bound a branch name.
- happened: the first e2e run named the branch `cairn/make-the-greeting-say-hello-worl-m0dgm8`; on the header and in `git branch` "worl" looks like a mistake.
- why: a hard character cut lands inside a word most of the time.
- fix: `slugOf` cuts at the last "-" before 32 characters when the next character is not already "-" ("make-the-greeting-say-hello").
- check: unit test `slugOf("Make the greeting say Hello, world and check the token")` is `make-the-greeting-say-hello`; a 40-letter single word gives 32 letters; e2e branch `cairn/make-the-greeting-say-hello-ynnfyz`.
- evidence: the two branch names above.
- snippet:
```ts
let words = all.slice(0, 32);
if (all.length > 32 && all[32] !== "-" && words.includes("-")) words = words.slice(0, words.lastIndexOf("-"));
```

## P11.6 — Hiding a secret in streamed output: a value split across two chunks passes a per-chunk replace
- kind: design
- rule: If you mask secrets in streamed output, mask the buffer, then hold back its last (longest secret − 1) characters until the next chunk or the end.
- applies_to: other: streamed command output recorded to a log
- packages: node 22.23.1
- assumed: replacing each value in each coalesced chunk before writing it is enough.
- happened: a value whose first half ends one chunk and second half starts the next is in neither chunk whole, so neither replace sees it (unit test: chunks "xx abcd" and "efgh yy" with the value "abcdefgh").
- why: masking is a substring match; chunk boundaries are where the child's pipe happened to split.
- fix: `Masker.streamed(text)` masks, then returns `now` (safe to send) and `held` (the tail that could start a value); the agent prepends `held` to the next chunk and masks the whole rest on the final flush.
- check: `environments.net.test.ts` "mask a value split across streamed chunks": the joined output is `xx [value of T hidden] yy`; proof 3 finds the value in no event while the command printed it raw.
- evidence: the unit test and proof 3.
- snippet:
```ts
const masked = this.mask(text);
const hold = this.longest - 1;
return { now: masked.slice(0, masked.length - hold), held: masked.slice(masked.length - hold) };
```

## P11.7 — A "fresh log line" check with a 1 s time slack read the previous launch's line after a quick restart
- kind: my-mistake
- rule: If a test reads "this launch's" log line by time with a slack, match it by the launch's process id instead: a restart within the slack lets the old line through.
- applies_to: other: e2e tests that relaunch an app on the same data folder and read its log
- packages: @playwright/test 1.65.0, electron 45.3.1
- assumed: `ts >= launchedAt - 1000` picks only lines the new launch wrote.
- happened: `brand.spec.ts` "the theme choice survives a restart" failed 2 of 5 lone runs with `Expected: "system" Received: "light"` and `Expected: "dark" Received: "system"` at `expect(loaded["choice"])`, while the same round's stored choice and `nativeTheme.themeSource` were right.
- why: each round chooses a theme, closes and relaunches within about a second; the previous launch's "theme choice loaded" line also passed the time filter, and `.find` returned it first.
- fix: `freshLog` matches `l.pid === launched.app.pid` (the log records the main process id).
- check: the test alone 5 times after the fix: 5 / 5 (28.6–38.1 s each).
- evidence: the two failing runs' messages above; the five passing runs.
- snippet:
```ts
// before
logLines(dir, "main").find((l) => l.msg === msg && Date.parse(l.ts) >= launchedAt - 1000)
// after
logLines(dir, "main").find((l) => l.msg === msg && l.pid === launched.app.pid)
```

## P11.8 — A restart test waited for "ping ok" that was already true from before the kill, and read the old pid
- kind: my-mistake
- rule: If a test checks that something changed after a restart, wait for the new value itself (a pid different from the old one), never for a flag that was already true before the restart.
- applies_to: other: e2e tests of a supervised child process restart (Electron main + utility process)
- packages: @playwright/test 1.65.0, electron 45.3.1
- assumed: once the status says "ready" and the ping row says `data-ok="true"`, the row shows the new core's ping.
- happened: `shell.spec.ts` failed `expect(after).not.toBe(before)` with `Expected: not 20280` in a whole run and 2 of 3 alone. A diagnostic sampled the page after the test's waits: the old process was gone and main's status already named the new pid, but the ping row still showed the old pid for 70–80 ms (3 of 6 runs), until the automatic ping of the new core landed.
- why: `data-ok="true"` was left over from the ping before the kill, so the wait passed at once; the row also kept a dead process's ping on screen while the core restarted.
- fix: the test polls until the row's pid differs from the old one, then asserts as before plus "old pid gone" and "the pinged pid is main's running core"; the row drops its last ping when the core leaves "ready".
- check: the test alone 20 times on the packaged build: 20 / 20; the whole e2e suite on the same build (P11 follow-up in PROGRESS).
- evidence: the diagnostic samples, e.g. `687ms pingPid=20444 status="Core process 1384"`, then `765ms pingPid=1384`.
- snippet:
```ts
// before
await expect(page.getByTestId("ping-result")).toHaveAttribute("data-ok", "true");
const after = await corePid(page);
// after
await expect.poll(() => corePid(page)).not.toBe(before);
await expect(page.getByTestId("ping-result")).toHaveAttribute("data-ok", "true");
const after = await corePid(page);
```

## P12.1 — A `node -e` string replace with "\n" did nothing on files git had checked out with CRLF (core.autocrlf=true)
- kind: my-mistake
- rule: If a scripted multi-line replace "succeeds" but the file is unchanged, check for CRLF (`grep -c $'\r$' f`) and match with the file's own line ending.
- applies_to: other: Node string replace over a Windows checkout with core.autocrlf=true
- packages: node@22, git for Windows (core.autocrlf=true)
- assumed: the source files use LF, as the repository stores them.
- happened: three single-line replaces applied and every multi-line one silently did not; `git diff --stat` showed 2 changed lines in a file meant to change by 6, and the type check still passed because the missing part was an optional field.
- why: with core.autocrlf=true the working copy has CRLF (`grep -c $'\r$' timeline.ts` → 663 of 663 lines); `"a;\n}"` never matches `"a;\r\n}"`, and `String.replace` with no match returns the string unchanged without an error.
- fix: edits go through a small script that reads the file's line ending, converts each pattern to it, and throws when a pattern is not found.
- check: the same edits through the script: every replace found or an error; `git diff --stat` matched the intended lines.
- evidence: `apps/desktop/src/renderer/src/lib/timeline.ts | 2 +-` for an edit meant to add 4 lines and change 1.
- snippet:
```js
const nl = s.includes("\r\n") ? "\r\n" : "\n";
const from = a.split("\n").join(nl);
if (!s.includes(from)) throw new Error(`not found: ${a.slice(0, 80)}`);
s = s.replace(from, b.split("\n").join(nl));
```

## P12.2 — Inline `node -e` under Git Bash turned `\b` into a real backspace and ran backticks as commands
- kind: tools
- rule: If an inline `node -e "…"` edit leaves odd bytes (0x08) or "command not found" lines, put the script in a file: bash's double quotes rewrite `\`, `$` and backticks first.
- applies_to: other: Git Bash (MSYS) + `node -e` with double-quoted JavaScript
- packages: Git for Windows bash, node@22
- assumed: `"\\b"` inside the shell's double quotes reaches Node as the two characters `\b` of a regex.
- happened: the written regex held byte 0x08 (`od -c` showed `\b` as a control character), so `/\b(git|…)\b/` matched nothing; in another edit the template literals' backticks ran as commands (`bash: x-access-token:${token}\: No such file or directory`) and left `Buffer.from(, "utf8")` in the file.
- why: in double quotes bash removes one level of backslashes and performs command substitution on backticks before Node sees the text; JavaScript then reads `"\b"` as a backspace.
- fix: every edit script is a file in the scratchpad run with `node file.mjs`; the broken bytes were replaced (`s.split(String.fromCharCode(8)).join("\b")`).
- check: `grep -c $'\x08' packages/tools/src/*.ts` → no file listed; the type check and the git-tool relevance test pass.
- evidence: `0000000 i f ( / \b ( g i t |` in `od -c` of the line.
- snippet:
```sh
# before: node -e "s=s.replace('core.add(n);', '... /\\b(git)\\b/ ...')"
# after:  write edit.mjs with the Write tool, then: node edit.mjs
```

## P12.3 — lucide-react 1.x has no GitHub icon: brand logos were removed, so `import { Github }` does not exist
- kind: newer
- rule: If a brand icon import from lucide-react 1.x fails, it is gone on purpose: use a neutral icon (LogIn, GitPullRequest) or the brand's own asset under its terms.
- applies_to: lucide-react@>=1.0 <2
- packages: lucide-react@1.72.0
- assumed: `Github` is still exported, as in lucide-react 0.x.
- happened: `apps/desktop/node_modules/lucide-react/dist/esm/icons/` has no `github*.mjs`; `git-pull-request.mjs`, `log-in.mjs` and the rest are there.
- why: lucide dropped brand icons (trademarks) in its 1.0 line.
- fix: the sign-in buttons use `LogIn`; the pull-request card `GitPullRequest`.
- check: `ls …/icons | grep -i ^github` → nothing; the renderer type check passes with `LogIn`.
- evidence: the listing above (2026-11-13).
- snippet:
```tsx
// before
import { Github } from "lucide-react";
// after
import { LogIn } from "lucide-react";
```

## P12.4 — A polling effect that listed the parent's callback in its deps restarted on every parent render and never polled
- kind: my-mistake
- rule: If a timer-driven effect never fires while the screen re-renders often, check its deps for an inline callback from the parent: keep the callback in a ref.
- applies_to: react@>=18
- packages: react@19.3.1
- assumed: the device-flow dialog's effect runs once when the dialog opens.
- happened: the packaged-app test showed the code and "Waiting for you to approve it on GitHub." for 30 s; the stand-in, set to approve on the third poll, never got one. The parent passed `onSignedIn={() => …}`, a new function on every render, and the parent re-renders on every store change (`useSyncExternalStore`), more often than the 1 s poll interval, so each render's cleanup cleared the pending timer.
- why: an effect re-runs when any dep changes identity; an inline arrow is a new identity each render.
- fix: `const signedIn = useRef(onSignedIn)` updated in a dep-less effect; the flow's effect depends on `[open, attempt, store]` only.
- check: `tests/e2e/p12.spec.ts` on the rebuilt package: the sign-in reaches "Signed in as upfork-tester" (see PROGRESS P12 checks).
- evidence: `error-context.md` of the failed run: `status: Waiting for you to approve it on GitHub.` at the 30 s timeout.
- snippet:
```tsx
// before
useEffect(() => { /* start flow, setTimeout(poll) … onSignedIn() */ }, [open, attempt, store, onSignedIn]);
// after
const signedIn = useRef(onSignedIn);
useEffect(() => { signedIn.current = onSignedIn; });
useEffect(() => { /* … signedIn.current() */ }, [open, attempt, store]);
```

## P13.1 — A "same failure" signature never matched twice: the last-N-characters window was cut before durations were removed

- kind: my-mistake
- rule: If you sign test output by "last N characters, timings removed", remove the timings first and cut after; cutting first lets a duration one digit longer shift the window.
- applies_to: other: any no-progress / flake detector that hashes the tail of test output (node --test, vitest, jest)
- packages: node@22.23.1 (node --test)
- assumed: `tail.slice(-2000)` then strip `duration_ms` lines and time units gives the same hash for the same failure run twice.
- happened: three runs of the same failing `node --test` file (12 tests, output longer than 2,000 characters) gave three different signatures, both with "erase every digit" and with the targeted rule; the diff of two runs was only `duration_ms: 0.6409` vs `duration_ms: 1.131` lines. The unit test on a short output had passed, because nothing was cut there.
- why: the lines that differ in length are above the cut; a 1-character change in an earlier duration moves which 2,000 characters are kept, so the kept text itself differs.
- fix: normalise the whole tail (drop duration/start-time lines, `#t` for numbers with a time unit, clock times, timestamps, addresses, collapse spaces), then keep the last 2,000 characters of the normalised text. Keep every other digit: an assertion's actual value is how one wrong fix differs from another.
- check: `packages/core/src/session/p13-loop.net.test.ts` "the failure signature on real output": 3 runs of the same failure → 1 signature; `a + b - 1` instead of `a + b + 1` → a different one. Before the fix the same script printed three different hashes.
- evidence: scratch measurement (node v22.23.1): plus1 `3ec2d78c…`, same failure again `44067…` (different) before the fix; after it the test passes.
- snippet:
```ts
// before: the window moves with the noise
const sig = hash(tail.slice(-2000).split("\n").filter(notDuration).join("\n")…);
// after: noise out first, then the window
const clean = tail.split("\n").filter(notDuration).join("\n").replace(/\b\d+(\.\d+)?\s?(ms|s)\b/g, "#t")…;
const sig = hash(clean.slice(-2000));
```

## P13.2 — A toast from the step before sat over a dialog's primary button (bottom right) in the next screenshot

- kind: design
- rule: If a dialog opens while a toast from the previous action is still up, the toast (fixed bottom-right, above the dialog layer) covers the dialog's primary button; dismiss or time it out first.
- applies_to: other: React toast region (fixed, z above modal) + modal dialogs whose buttons are bottom-right
- packages: react@19.3.1, Cairn's own `ui/dialog.tsx` toast region (`fixed right-4 bottom-4 z-70`)
- assumed: a short toast is gone before the person reaches the next dialog.
- happened: "Added the skill release-notes." was still on screen when the architecture questionnaire opened; in `artifacts/p13/light-05-architecture-questions.png` (first round) it covered half of "Compare options".
- why: toasts live in a layer above dialogs so they are never hidden; a dialog's actions sit in the same corner.
- fix: the test dismisses the toast before moving on; listed as an open design question whether toasts should move up while a dialog is open.
- check: second round's `05-architecture-questions` shows the full "Compare options" button in both themes.
- evidence: first-round screenshot (replaced), second-round screenshot.
- snippet:
```ts
await page.getByRole("button", { name: "Dismiss" }).click();
await expect(page.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
```

## P13.3 — An "off" switch whose knob is the card colour on a muted track all but vanished in dark theme

- kind: design
- rule: If a switch's off knob is `bg-card` on a `bg-muted` track, check dark theme: both are near-black there. Give the off knob a foreground-derived colour (`bg-muted-foreground`).
- applies_to: other: Tailwind 4 token-based switches with card/muted tokens in a dark palette
- packages: tailwindcss@4.3.5
- assumed: a white-ish knob on a grey track reads in both themes, as it does in light.
- happened: `dark-03-skills-installed-off.png` (first round): the off switch of the installed skill was a barely visible dark pill; light theme looked fine.
- why: in dark theme `--color-card` and `--color-muted` differ by a few percent of lightness.
- fix: off knob `bg-muted-foreground`, on knob `bg-primary-foreground` on `bg-primary`.
- check: second round's `dark-03-skills-installed-off.png`: the off knob is a clear grey dot.
- evidence: before/after screenshots under `artifacts/p13/`.
- snippet:
```tsx
<span className={cx("absolute size-3.5 rounded-full", on ? "left-[18px] bg-primary-foreground" : "left-[2px] bg-muted-foreground")} />
```

## P13.4 — Turning a default on that adds one model call per task changes every scripted test that ends with a card

- kind: tools
- rule: If you flip a default that adds a model request (learning mode's explanation after each card), grep every scripted test: a fake that repeats its last turn now answers twice, and strict locators can match two rows.
- applies_to: other: scripted fake providers with "repeat last turn when exhausted"; Playwright strict locators
- packages: @playwright/test@1.65.0, Cairn's FakeProvider (`whenExhausted: "repeat_last"`)
- assumed: a default only matters to the tests about that setting.
- happened: `ops.net.test.ts` (prefs read `learning: true`), and `p8.spec.ts`'s Task 2 would have had two `[data-row=assistant][data-learning]` rows (Task 1 now also gets an explanation) — a strict-mode violation for `toBeVisible`.
- why: the explanation is an extra request after every proof card; the fake answers it with its last scripted text.
- fix: tests about other things turn learning off first and say why (`p13-loop.net.test.ts`, `architecture.net.test.ts`), `p8.spec.ts` asserts the new default and turns it off for Task 1, the prefs test expects `true`.
- check: `pnpm test` and the whole e2e run (numbers in PROGRESS P13).
- evidence: the unit run before the fix: `ops.net.test.ts` expected `learning: false`, received `true`.
- snippet:
```ts
// A loop proof that is not about learning mode
new SettingsService(kit.opened.db).set("learning.mode", false);
```

## P14.1 — Electron's GPU process idled at either ~61 or ~84 MiB between identical runs, in the old build and the new alike
- kind: tools
- rule: If an idle-memory total moves ~20 MiB between runs and all of it is the GPU process, measure the previous build beside the new one in the same hour before blaming the change.
- applies_to: electron@>=45 <46 (Windows 11, packaged app, private bytes per process)
- packages: electron@45.3.1
- assumed: P13's one-session idle reading (272–286 MiB against P12's 258.1, the excess all in the GPU process) was something P13's code added.
- happened: Six alternating runs of `budgets.spec.ts` (unpacked P12 build 596aba0, unpacked P13 build fcaa895), 20:03–20:25, on mains: with a 120-event session the GPU process read 85.1 / 60.8 / 60.7 MiB on P12 and 61.0 / 84.4 / 84.4 MiB on P13. Both builds show both levels; the same build flips between runs. Inside the whole e2e suite (installed build, after many tests) it read 97–110 MiB with one session, in P13 and P14 alike: a third level.
- why: Not known. The step is in the GPU process alone (Chromium's compositor and tile memory), not in any process that runs Cairn's code.
- fix: None to the app. The budget guard stays on the processes without the GPU process, and a memory claim is made only from same-hour side-by-side runs.
- check: `node table.mjs budgets.log` over the six runs: without the GPU process, one session reads 171.9 / 171.2 / 171.0 (P12) and 175.0 / 172.2 / 179.0 MiB (P13), under the 190 budget; totals 231.7–263.4 MiB, under 300.
- evidence: PROGRESS P14 "Idle memory", the table of the 18 readings.
- snippet: n/a (measurement)

## P14.2 — A message typed into a new session vanished when its folder arrived: the view's React key held the folder
- kind: my-mistake
- rule: If text typed into a form is gone after an async choice lands, look for a `key` that includes the chosen value: the subtree remounts and its state is lost. Keep the draft outside it.
- applies_to: react@>=18 (any keyed subtree holding local state)
- packages: react@19.3.1
- assumed: P13's e2e failure (the send button disabled for 13.7 minutes after `fill`) was a slow machine.
- happened: `newSession(folder)` sets the target `{ kind: "draft", folder }`, and the session view is keyed `draft:<environment>:<folder>`. The folder arrives from main's dialog after `fill` when the laptop is busy; the key changes, React makes a new `Composer`, and its `useState("")` starts empty. `canSend` needs text, so the button never enables.
- why: State lives with the component instance; a new key is a new instance (React's documented reset-by-key behaviour, here unintended).
- fix: The new session's message is kept in a module-level holder until it is sent (`Composer.tsx`, D-P14-06); tests wait for the composer to be bound (its placeholder) and fail a stuck send in 10 s.
- check: `tests/e2e/p14.spec.ts` "D": the folder dialog answers 1.5 s late, the text is typed first: on the P13 build the text is lost (fails); on the P14 build it is kept and sent.
- evidence: PROGRESS P14, "D: the flaky send".
- snippet:
```tsx
// before: lost on remount
const [text, setText] = useState("");
// after: a new session's draft survives the re-key
let draftText = "";
const [text, setTextState] = useState(() => (p.timeline ? "" : draftText));
```

## P14.3 — Through this agent's Bash tool, `\\` inside a quoted heredoc reached Python as `\`: `\\b` became a backspace
- kind: tools
- rule: If a Python edit script fed by a heredoc writes a backspace, a real line break or "unterminated string" where you wrote `\\b`, `\\n` or `'\\'`, build the backslash with chr(92) or write the script with a file tool.
- applies_to: other: Claude Code's Bash tool (Git Bash) on Windows, heredoc with a quoted delimiter
- packages: other: Git Bash, Python 3
- assumed: A quoted heredoc (`<<'PYEOF'`) passes its body byte for byte, so `'\\b'` in Python is the two characters `\b`.
- happened: The written TypeScript held a raw 0x08 in a regex (`/^(continue|yes|orchestra|go)\x08/`), a `.join("` split by a real line break, and `bs='\\'` failed with "SyntaxError: unterminated string literal". Each time the `\\` had arrived as one `\`.
- why: Not established; the backslash pair is collapsed before the shell's heredoc rule applies (seen only through this tool).
- fix: `bs = chr(92)` in the edit script, or the Write and Edit tools for any text with backslashes.
- check: `grep -c $'\x08' agent.ts` → 0 after the fix; the regex reads `(\s|$|[.!,])`; the core suite parses "continue" as the orchestra (17/17).
- evidence: this phase's edit of `packages/core/src/session/agent.ts`; related P10.4, P12.2.
- snippet:
```python
bs = chr(92)
new = '... .join("' + bs + 'n") ...'
```

## P14.4 — With transitions already off, one run's dark captures still mixed light and dark tiles: keep the covered window rendering
- kind: tools
- rule: If a capturePage of a theme-switched window shows some rows in the old theme though transitions are off, turn off the webContents' background throttling for the capture, then turn it back on.
- applies_to: electron@>=45 <46 (Windows, a window other windows cover)
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: P11.3's fix (transitions off, two animation frames, 400 ms) makes every theme-switched capture right.
- happened: In the fourth run of `p14.spec.ts`, every dark shot (03, 05, 06, 07) had the sidebar's labels near-invisible, the selected row and the composer's buttons light, and some step titles gone, while other parts of the same frame were dark; the light shots were right, and the three runs before had right dark shots with the same code. The laptop was in use.
- why: Not proven. A covered window is "hidden" to Chromium and stops producing frames; the capture then mixes tiles painted after the switch with tiles from before it.
- fix: `shoot()` calls `webContents.setBackgroundThrottling(false)` and `invalidate()` before the captures and `setBackgroundThrottling(true)` after.
- check: the next run and both whole e2e runs: all 18 P14 shots looked at, no stale tile; a light-pixel count in each dark shot's sidebar between 1,379 and 2,860 (text only, no light block).
- evidence: `tests/e2e/p14.spec.ts` `throttling()`; PROGRESS P14, Screenshots.
- snippet:
```ts
await app.evaluate((electron, value) => {
  const win = electron.BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
  win?.webContents.setBackgroundThrottling(value);
  if (!value) win?.webContents.invalidate();
}, false);
```

## P14b.1 — Electron 45's main process has no "network changed" event: only net.isOnline() and powerMonitor suspend/resume
- kind: not-in-docs
- rule: If you need to react to a VPN switch or a new Wi-Fi in Electron's main, compare net.isOnline() and os.networkInterfaces() addresses on a timer; there is no event to listen to.
- applies_to: electron@>=45 <46
- packages: electron@45.3.1
- assumed: Electron exposed Chromium's NetworkChangeNotifier to main as an event (like powerMonitor's "suspend"/"resume"), so a VPN turned on would arrive as a signal.
- happened: electron.d.ts 45.3.1 has `net.isOnline(): boolean` ("a return value of `true` is inconclusive") and powerMonitor's `suspend`, `resume`, `on-ac`, `on-battery`; `grep -c "network-changed\|networkChanged\|'online'" electron.d.ts` → 0. Nothing fires when the machine's IP changes.
- why: Chromium's network-change notifications reach only the renderer's `navigator.connection`/`online` events, and those track the connection type, not an address change.
- fix: main compares `net.isOnline()` and the non-internal interface addresses (`os.networkInterfaces()`, sorted) every 3 s, timer unref'd, and sends `online`, `offline` or `changed` to the core; powerMonitor's suspend/resume go the same way.
- check: `npx vitest run apps/desktop/src/main/network-watch.test.ts` → a VPN interface added raises `changed`, offline/online raise theirs, an unchanged poll raises nothing (2 tests pass).
- evidence: electron.d.ts lines around 10961 (net.isOnline), 11586–11685 (powerMonitor events); P14b commit.
- snippet:
```ts
const sig = (i: NodeJS.Dict<NetworkInterfaceInfo[]>) =>
  Object.entries(i).flatMap(([n, l]) => (l ?? []).filter((a) => !a.internal).map((a) => `${n}=${a.address}`)).sort().join(",");
setInterval(() => { const s = sig(networkInterfaces()); if (s !== last) { last = s; send("changed"); } }, 3_000).unref();
```

## P9.1 — A workspace export condition named "source" makes tsc type-check eventsource-parser's own .ts source (TS5097)
- kind: not-in-docs
- rule: If tsc fails inside node_modules with TS5097 after adding @modelcontextprotocol/client, your customConditions "source" matches a dependency's own "source" export: rename yours (e.g. "cairn-source").
- applies_to: @modelcontextprotocol/client@>=2.4 <3, eventsource-parser@>=3.1 <4, typescript@>=6 <7
- packages: @modelcontextprotocol/client@2.4.0, eventsource-parser@3.1.1, typescript@6.0.3, vitest@5.1.0, electron-vite@6.0.0
- assumed: An export condition called "source" was the workspace's own convention: only our packages would answer it, everything else would resolve to its built `dist`.
- happened: `npx tsc -p tsconfig.json --noEmit` → `node_modules/.pnpm/eventsource-parser@3.1.1/node_modules/eventsource-parser/src/index.ts(1,42): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.` (and two more in `src/parse.ts`).
- why: eventsource-parser's package.json exports `".": { "source": "./src/index.ts", "import": "./dist/index.js", … }`. With `customConditions: ["source"]` TypeScript picks its raw source (not a declaration file, so `skipLibCheck` does not cover it) and checks it under our compiler options. Vite and Vitest with `resolve.conditions: ["source", …]` would bundle that source too.
- fix: renamed the workspace's condition to `cairn-source` in every package's `exports`, the four tsconfigs' `customConditions`, `vitest.config.ts` and `electron.vite.config.ts` (D-P9-15).
- check: `npx tsc -p tsconfig.json --noEmit` prints nothing; `pnpm package` builds; the unit and net suites pass.
- evidence: `node_modules/.pnpm/eventsource-parser@3.1.1/node_modules/eventsource-parser/package.json` "exports"; P9 commit.
- snippet:
```jsonc
// packages/*/package.json, before: "exports": { ".": { "source": "./src/index.ts", "default": "./dist/index.js" } }
// after:
"exports": { ".": { "cairn-source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" } }
// tsconfig.json: "customConditions": ["cairn-source"]   vitest/electron-vite: conditions: ["cairn-source", "node", "import", "module", "default"]
```

## P9.2 — psql -tA on Windows ends each row with CRLF: split("\n") leaves "\r" on every value but the last
- kind: tools
- rule: If rows read from `psql -tA` on Windows fail an exact comparison ("preflight:ok\r"), split on /\r?\n/, not "\n".
- applies_to: other: psql 18 on Windows, Node 22 execFileSync
- packages: other: PostgreSQL 18 psql.exe, node 22.23.1
- assumed: `psql -tA` prints one row per line with "\n", as on Linux.
- happened: `expected [ 'preflight:ok\r', …(1) ] to deeply equal [ 'preflight:ok', 'search_lessons:ok' ]` — every row but the last kept a carriage return.
- why: psql writes its output in text mode on Windows, so "\n" becomes "\r\n"; `.trim()` on the whole output removes only the last one.
- fix: `.split(/\r?\n/).filter(Boolean)` in `tests/upfork/local-upfork.mjs`.
- check: `npx vitest run packages/core/src/upfork/p9-local-api.net.test.ts` → 5 passed, with the usage rows compared exactly.
- evidence: the failing assertion above, then 5/5 after the change.
- snippet:
```js
// before
sql(`select tool || ':' || outcome from mcp_calls where …`).split("\n")
// after
sql(`select tool || ':' || outcome from mcp_calls where …`).split(/\r?\n/).filter(Boolean)
```

## P9.3 — One zod schema imported as a value into a renderer with a no-eval CSP adds CSP violations at load
- kind: not-in-docs
- rule: If a strict-CSP renderer starts reporting securitypolicyviolation after you import a zod schema (not just its type), check the schema module stays type-only there; validate by hand in the window.
- applies_to: zod@>=4 <5, other: an Electron renderer with a CSP without 'unsafe-eval'
- packages: zod@4.6.7, electron@45.3.1, vite@8.3.8
- assumed: Importing one schema (`LessonDraftFields`) to `safeParse` a form in the window costs nothing but bytes; the renderer already imported `@cairn/protocol` (types only).
- happened: `design.spec.ts` (three tests that never opened the form): `expect(await cspViolations(page)).toBe(0)` → `Received: 2`, in both themes, at load.
- why: with only `import type`, the bundler drops the protocol module from the renderer; one value import brings the whole module (every zod schema) into the bundle, and zod 4 probes `new Function("")` to decide whether it may compile fast parsers. The probe is caught by zod, but Chromium still reports it as a CSP violation.
- fix: the window checks the draft's fields by hand with the same limits (`checkDraft` in `frame/Knowledge.tsx`); the renderer imports the protocol as types only again. The core parses the op with zod where it enters, as before.
- check: `pnpm package`, then `npx playwright test tests/e2e/design.spec.ts` → the three tests pass with 0 CSP violations.
- evidence: e2e whole run 1 of P9 (3 failures, all `cspViolations` 2), then the re-run after the change.
- snippet:
```ts
// before (renderer)
import { LessonDraftFields } from "@cairn/protocol";
const parsed = LessonDraftFields.safeParse(fields);
// after
import type { LessonDraftFields } from "@cairn/protocol";
const parsed = checkDraft(fields); // the same limits, by hand
```

## P9b.1 — A remote JSON object parsed with one zod schema loses every key when one key's type differs from the server's
- kind: my-mistake
- rule: If a server's settings object can grow or change a key's type, parse each key on its own: one wrong type in `z.object({...}).partial()` drops the whole object.
- applies_to: zod@>=4 <5
- packages: zod@4.6.7
- assumed: That `Locks.partial().safeParse(remote)` would take the keys that fit and ignore the rest.
- happened: UpFork's U1c serves `cairn.mcp_locks` as `{ fixed?, askAtMost?, writeAskAtMost?, hidden? }`, each a list; Cairn's P9 schema had `writeAskAtMost: z.boolean()`. A value with `writeAskAtMost: ["buy_link"]` failed the whole parse, so `askAtMost` and `hidden` from the same object were silently not applied (no lock tightened).
- why: `safeParse` is all or nothing for an object; `.partial()` makes keys optional, not individually tolerant.
- fix: `remoteLocks()` in `upfork/config.ts` reads each key separately, accepts the list form, checks each name, ignores unknown keys.
- check: `p9b-lessons.net.test.ts` "cairn.mcp_locks…" and `p9b-local-api.net.test.ts` (the setting changed in UpFork's own database): `search_products` and `buy_link` read "needs approval".
- evidence: found by reading U1c's `CairnLessons.LocksProblem` against P9's schema; the new tests lock both rows at "ask" on the fake and on UpFork's own API.
- snippet:
  ```ts
  // before
  const remote = Locks.partial().safeParse(body.settings["cairn.mcp_locks"]); // one bad key: {}
  // after
  const names = (x: unknown) => (Array.isArray(x) ? x.filter((n) => typeof n === "string" && TOOL_NAME.test(n)) : []);
  const askAtMost = [...names(v["askAtMost"]), ...names(v["writeAskAtMost"])];
  ```

## P9b.2 — PostgreSQL `boolean || text` gives "true"/"false", while psql -tA prints a bare boolean column as "t"/"f"
- kind: not-in-docs
- rule: If a psql -tA row built with `||` compares a boolean to "t", it never matches: a boolean cast to text in an expression is "true"/"false"; only a bare boolean column prints "t".
- applies_to: other: PostgreSQL 18 psql -tA
- packages: other: PostgreSQL 18 (Windows), psql.exe -tA
- assumed: That every boolean psql prints is "t" or "f".
- happened: `select (x is not null) || '|' || …` printed `true|…`; the helper compared with "t" and read every published lesson as not published from the app.
- why: the text cast of boolean is 'true'/'false'; psql's own output for a boolean column is 't'/'f'.
- fix: compare with "true" in `intakeRows` (tests/upfork/local-upfork.mjs); a bare column (`sharingRow`) keeps "t".
- check: `pnpm test:upfork`: `intakeRows(member)[1].publishedInApp` is true for the lesson UpFork published.
- evidence: the failing assertion `expected { …(8) } to match object { number: 'L-YY71', …(3) }`, then 13 / 13.
- snippet:
  ```sql
  select (now() is not null) || '';   -- true
  select (now() is not null);         -- t   (psql -tA)
  ```

## P9b.3 — UpFork refuses to publish a lesson that reads like one already published, and says so in notPublished
- kind: not-in-docs
- rule: If a proof that publishes test lessons on a kept database gets state "waiting" with notPublished "It repeats L-…", give each run's lesson words of its own.
- applies_to: other: UpFork API U1c (`POST /api/cairn/v1/lessons`, feat/next 0cb0a9e)
- packages: other: UpFork Upfork.Api built at 0cb0a9e
- assumed: That a title with a run number in it is new enough.
- happened: The second run's "Send and publish" answered `{"state":"waiting","notPublished":"It repeats L-14ZQ, “The valve check QP-381047 needs primed.txt (case 3b61fccd-7)”, already published…"}`. An earlier run's published lesson also answered the next run's error search, so no draft was made at all.
- why: UpFork's near-duplicate check compares the words of a lesson's title and rule; its search matches most of an error's words.
- fix: each test lesson's error, title and rule use random words (`p9b-local-api.net.test.ts` `drafted()`).
- check: `pnpm test:upfork` again on the same database: green.
- evidence: before: 2 failures with the notPublished above; after: 13 / 13.
- snippet:
  ```ts
  const word = () => Array.from({ length: 7 }, () => "bcdfghjklmnpqrstvwz"[Math.floor(Math.random() * 19)]).join("");
  ```

## M1.1 — node:sqlite: a JOIN from a covering term index into a TEXT-keyed table cost 26 ms at 10,000 rows; two reads: 4.7 ms
- kind: design
- rule: If a word-index search JOINs every hit into a table keyed by a TEXT id, read the covering index alone first, score in JS, then fetch only the top few hundred rows by id.
- applies_to: other: node:sqlite (Node 22/24 built-in SQLite), WITHOUT ROWID index tables joined to TEXT PRIMARY KEY tables
- packages: node:sqlite in Node 22.20 (vitest 5.1.0); the app's Electron Node the same driver
- assumed: SQLite's planner makes `memory_terms t JOIN memories m ON m.id = t.memory_id WHERE t.term IN (…) AND m.state = 'active'` cheap at 10,000 memories.
- happened: `M1 recall timing: … median 26.24 ms, p95 44.30 ms, max 45.42 ms` over 25 queries (≈1,500–2,000 term hits each, every one a TEXT-key lookup into `memories` plus a JS object per row).
- why: each hit pays a b-tree search on the 26-character TEXT primary key and a row fetch; the place/state filters run per hit.
- fix: `SELECT memory_id FROM memory_terms WHERE term = ?` per word (a prepared, cached statement; the primary key `(term, memory_id)` covers it), idf from the row count, a partial score in JS, the best 400 kept, then one `SELECT … FROM memories WHERE id IN (…)` for their place, state, strength and dates.
- check: `npx vitest run packages/core/src/memory/m1-memory.net.test.ts` prints the timing line; the test fails above a 10 ms median or a 50 ms slowest query.
- evidence: before median 26.24 / p95 44.30 / max 45.42 ms; after median 4.68 / p95 8.56 / max 10.68 ms; same 10,000 memories and 25 queries, laptop on mains at 17 % CPU.
- snippet:
  ```ts
  // before: one JOIN per hit
  db.all(`SELECT t.term, m.id, m.strength FROM memory_terms t JOIN memories m ON m.id = t.memory_id WHERE t.term IN (${marks}) AND m.state = 'active'`, ...macs);
  // after: the covering index alone, then the top candidates by id
  for (const mac of macs) for (const r of byWord.all(mac)) score(r.memory_id, idf(rows.length));
  db.all(`SELECT id, state, project_id, strength FROM memories WHERE id IN (${top400.map(() => "?").join(",")})`, ...top400);
  ```

## M1.2 — A correction's words say nothing about its scope: "No, make the button blue" is this task's, not the person's
- kind: my-mistake
- rule: If a coding agent files the person's corrections as cross-project memory, file them in the project by default; only a general rule ("always", "never", «همیشه») or the same correction in two projects is about the person.
- applies_to: other: rule-based memory filing from a chat log (any agent with a per-person memory)
- packages: none (Cairn's own `packages/core/src/memory/filing.ts`)
- assumed: a correction typed after the model's reply ("no", "stop", "actually", "instead", «نه») is about how the person works, unless it names a file or says "this project".
- happened: the supervisor's review of `a888628` (2026-11-15): "No, make the button blue", "Actually, add a footer too", «نه دکمه رو آبی کن» were filed in the person layer at strength 3 and sat on the always-present card of every other project; a weak model's small card filled with another task's details. Proof 1 had passed only because its sample sentence was a general rule.
- why: the start of a sentence marks a correction, not its scope; and "actually"/"instead" open new requests as often as corrections.
- fix: project by default (strength 2); person only for a general rule (strength 3) or the same correction in two projects (one person memory, strength 3); "actually"/"instead" only with a negation or a reference to the model's work (D-M1-15, D-M1-16).
- check: `npx vitest run packages/core/src/memory` — 10 task corrections (English and Persian) filed in the project and absent from every request of a session in another project; 8 general rules on that session's card; 8 "Actually,/Instead," requests file no correction; the same correction in three projects makes exactly one person memory.
- evidence: before: `personSignals("No, make the button blue.", { afterModel: true })` → layer `person`; after → `project`, strength 2; the cross-project test lists all 10 absent and all 8 present.
- snippet:
  ```ts
  // before
  add({ layer: FORBIDDEN.test(fact) ? "project" : personOrProject(fact), type: "correction", fact, strength: 3 });
  // after
  const layer = GENERAL.test(fact) ? personOrProject(fact) : "project";
  add({ layer, type: "correction", fact, strength: layer === "person" ? 3 : 2 });
  ```

## M2.1 — An agent's file-writing tool wrote `\u2028` in a regex as a raw line separator: "Unterminated regular expression literal"
- kind: tools
- rule: If TS1161 "Unterminated regular expression literal" points at a regex you wrote with \u2028 or \u202e escapes, the tool wrote raw characters: build the class from code points.
- applies_to: other: AI coding agents' file-write and edit tools; typescript@>=5 (any JS parser: U+2028 ends a line)
- packages: typescript@6.0.3 (the compiler that reported it)
- assumed: a source file written through the agent's Write tool keeps `\u2028\u2029\u202a-\u202e` as six-character escapes, as typed.
- happened: `tsc` on `packages/core/src/knowing/map.ts`: `error TS1161: Unterminated regular expression literal.` then `TS1127: Invalid character` on the next line. The file held a raw U+2028 (and U+200E, U+202A–U+202E, U+2066–U+2069, U+FFFD) where `\u…` had been written; `\u0000-\u001f\u007f` stayed as escapes. Lint also flagged the raw BOM (`no-irregular-whitespace`) where `/^\ufeff/` had been written.
- why: the tool decodes `\uXXXX` above U+007F in the text it writes; U+2028 is a line terminator for JavaScript, so the regex literal ends mid-class.
- fix: one shared class built at run time from code points (`UNSAFE_CHARS` in `packages/tools/src/facts.ts`: `` `\\u${c.toString(16).padStart(4, "0")}` `` joined into `new RegExp(...)`), and `t.charCodeAt(0) === 0xfeff` instead of `/^\ufeff/`; a scan of every new file for those code points.
- check: `node scan.mjs packages/core/src/knowing/*.ts packages/tools/src/facts.ts` → every file "clean"; `pnpm typecheck` and `pnpm lint` 0; `knowing.test.ts` "quotes a planted name and strips the characters that could disguise it" passes (U+202E removed from a planted name).
- evidence: before: line 104 of map.ts as JSON `"  const clean = s.replace(/[\\u0000-\\u001f\\u007f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, \"\ufffd\");"`; after: `s.replace(UNSAFE_CHARS, REPLACEMENT_CHAR)`.
- snippet:
  ```ts
  // before (written as escapes, saved as raw characters)
  const clean = s.replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "\ufffd");
  // after: plain ASCII source
  const hex = (c: number) => `\\u${c.toString(16).padStart(4, "0")}`;
  export const UNSAFE_CHARS = new RegExp(`[${[[0x00, 0x1f], [0x7f, 0x7f], [0x200e, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069]].map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`)).join("")}]`, "g");
  export const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);
  ```

## M2.2 — Node 22's JSON.parse message often has no position ("Unexpected token '}', ... is not valid JSON"): find it yourself
- kind: not-in-docs
- rule: If you report where JSON is invalid from JSON.parse's message, don't rely on "at position N": V8 often omits it; scan for the first character that cannot continue the JSON.
- applies_to: other: Node.js 22 (V8 12.4) `JSON.parse` error messages
- packages: node@22.23.1
- assumed: a SyntaxError from `JSON.parse` says "at position N" (older V8 did: "Unexpected token } in JSON at position 21").
- happened: `JSON.parse('{\n  "a": 1,\n  "b": \n}')` threw `Unexpected token '}', ..."  "b": \n}" is not valid JSON` with no position, so the fact sheet's "(line 4, column 1)" test failed.
- why: V8 reworded its JSON errors (a short excerpt of the text instead of an offset) for unexpected tokens; "Unexpected end of JSON input" also has none.
- fix: keep the position when the message has one; otherwise `jsonErrorAt(text)`, a 60-line recursive scanner over objects, arrays, strings, numbers and literals that returns the index of the first character that cannot continue the value.
- check: `npx vitest run packages/core/src/knowing/knowing.test.ts -t "JSON"` → the fact sheet says `Not valid JSON (line 4, column 1)`; passes.
- evidence: the message as thrown above; after the fix the same input reads "line 4, column 1".
- snippet:
  ```ts
  const at = /position (\d+)/.exec(msg)?.[1];
  const pos = at !== undefined ? Number(at) : jsonErrorAt(text); // -1 when the text is valid
  ```

## M2.3 — node:sqlite: `WHERE a = ? AND b = ? ORDER BY c` walked the (a, c) index of the whole table: 14.6 ms; by (a, b): 0.1 ms
- kind: not-in-docs
- rule: If a lookup by two equality columns slows as the table grows and it has ORDER BY on another indexed column, drop the ORDER BY (sort in code) or say INDEXED BY the equality index.
- applies_to: other: SQLite 3.x query planner through node:sqlite (Node 22)
- packages: node@22.23.1 (node:sqlite)
- assumed: with an index on (project_id, name_mac), `SELECT … FROM know_defs WHERE project_id = ? AND name_mac = ? ORDER BY path_mac, line LIMIT ?` reads the few rows for that name.
- happened: a definition lookup's median was 14.6 ms at 2,000 files (22,000 definitions) against 0.4 ms at 300 files: with one project every row matches `project_id`, and the planner chose the (project_id, path_mac) index to return rows already ordered, scanning the whole project.
- why: the planner weighs avoiding a sort against the equality index; without ANALYZE statistics it guessed the ordered index was cheaper.
- fix: no ORDER BY in SQL; `INDEXED BY idx_know_defs_name` (and `idx_know_uses_name` for uses), the few rows sorted in JavaScript.
- check: `npx vitest run packages/core/src/knowing/m2-aims.net.test.ts` (writes `artifacts/m2/aims.txt`) → "definition lookup median 0.10 ms, slowest 0.30 ms over 25" at 2,000 files.
- evidence: before 14.50 and 14.65 ms median (two runs); after 0.08–0.14 ms median over 5 runs, slowest ≤ 0.76 ms.
- snippet:
  ```ts
  // before
  db.all("SELECT path_mac, body FROM know_defs WHERE project_id = ? AND name_mac = ? ORDER BY path_mac, line LIMIT ?", p, mac, 20);
  // after
  db.all("SELECT path_mac, body FROM know_defs INDEXED BY idx_know_defs_name WHERE project_id = ? AND name_mac = ? LIMIT ?", p, mac, 20)
    /* then */ .sort(byPathThenLine);
  ```

## M2.4 — A log redactor flags ordinary source: skipping files it flags left 34 of 332 files (the agent's own core) unindexed
- kind: my-mistake
- rule: If you exclude whole files a log-redaction scanner flags, measure it on real code first; exclude by a credentials check, and redact each stored snippet instead.
- applies_to: other: secret scanning of source files before indexing (any code index or RAG over a repository)
- packages: none (Cairn's own `@cairn/logging` `redactString` and `@cairn/tools` `credentialContent`)
- assumed: a source file the logs' secret scanner would change holds a secret, so leaving it out of the index costs little.
- happened: on this repository the measurements found `MemoryService`, `parseSource` and `Agent` missing: 34 of 332 TypeScript and JavaScript files were flagged, `packages/core/src/session/agent.ts`, `packages/db/src/ulid.ts` and `packages/core/src/context/tokens.ts` among them (long hex and base64 runs in ordinary code); only 15 of the 34 matched the credentials check (test files holding made-up keys).
- why: a log redactor is tuned to hide anything key-shaped in free text and accepts false positives; whole files of code contain such runs.
- fix: a file is left out only when the credentials check (private key blocks, cloud and API key shapes, key-shaped assignments) flags it; every name, signature and comment kept from other files passes the log redactor and is withheld when flagged.
- check: `npx vitest run packages/core/src/knowing/` → the repository's 25 lookups all found (the aims test asserts no missing name); "an ignored file, a file with a made-up key and a .env file are not indexed" still passes.
- evidence: a one-off scan of `git ls-files` (332 files): 34 flagged by the redactor, 15 by the credentials check; after: 313 TypeScript and JavaScript files indexed (5,700 definitions).
- snippet:
  ```ts
  // before
  if (credentialContent(text).secret || redactString(text) !== text) return { secret: true };
  // after
  if (credentialContent(text).secret) return { secret: true };
  return { parsed: scrub(parseSource(rel, text)) }; // each name, signature, comment through redactString
  ```

## M2.5 — A before/after memory comparison seeded the old build's sessions with the new schema: it opened none, and read 50 MiB lighter
- kind: my-mistake
- rule: If an older build reads far less memory with "a session open" than the new one, check it opened the session: seed its data with its own checkout's code, never the new schema.
- applies_to: other: A/B budget measurements of two builds of an app whose tests seed its database (Playwright e2e with a seeding helper)
- packages: @playwright/test@1.65.0; Cairn's `tests/e2e/live.ts` `seedSession` over `@cairn/db` (migration 7 vs 6)
- assumed: pointing the main checkout's `budgets.spec.ts` at the older build (`CAIRN_E2E_EXE` = 90497ea's unpacked exe) measures that build with the same 120- and 5,000-event sessions.
- happened: three alternating pairs: the old build read 231–239 MiB with "a session open" (GPU 63–64, renderer 43.6–48.0, the same as with no session), the new one 289–296 (GPU 101–115, renderer 52–57), every time. The old build's renderer never grew: the seeded database was at schema 7, which the old build (schema 6) does not open, so no session was on screen; the spec still passed (it measures, it does not look).
- why: the seeding helper imports the database package from the checkout the spec runs in; the data directory it writes carries that checkout's newest migration.
- fix: run the older build with its own worktree's spec and seeding code (`git worktree add <dir> 90497ea`, its own `pnpm install`, `CAIRN_E2E_EXE` to its unpacked exe).
- check: from the old worktree, run 1: a 120-event session 286.6 MiB with the GPU process at 107.6, the new build's level.
- evidence: before the fix "before" 120 events 233.3 / 238.9 / 231.4 MiB; with its own seed 286.6 (and the runs below in PROGRESS M2).
- snippet:
  ```powershell
  # wrong: the new checkout seeds for the old exe
  $env:CAIRN_E2E_EXE = "$old\apps\desktop\release\win-unpacked\Cairn.exe"; Set-Location $new; npx playwright test budgets.spec.ts
  # right: each build with its own checkout
  Set-Location $old; npx playwright test budgets.spec.ts
  ```

## S1.1 — A relaunch test counted the previous instance's log lines: a ±1 s window around launch took a quit under a second
- kind: my-mistake
- rule: If a test that restarts an app on one data folder finds an extra "window created" line, pick this process's lines from its own start line ("app ready"), not a time window around the launch.
- applies_to: other: e2e tests that relaunch an app on the same log file and filter its lines by time
- packages: @playwright/test@1.65.0, electron@45.3.1 (Cairn's main log, one JSON line per event)
- assumed: lines at or after `launchedAt - 1000` belong to the second launch, because the first instance's window was created seconds earlier.
- happened: `brand.spec.ts` "at first paint…" failed with `expect(received).toHaveLength(expected)`: three windows, the first `{"page":"index.html","choice":"system"}` from the first instance. Its "window created" was at 10:50:55.011; the second process's "app ready" at 10:50:56.141, so `launchedAt - 1000` fell before the first window's line.
- why: on an idle machine the first instance chose the theme, quit and the second launched within about a second.
- fix: `readyAt` = the newest "app ready" line's time; every filter takes lines at or after it.
- check: the spec passes on the same machine; the first launch's line is never counted (two windows, both with the chosen theme).
- evidence: S1 baseline run 1 on 8b870fd, `artifacts/s1/evidence/brand243-run1-logs/main.log`.
- snippet:
  ```ts
  // before
  const thisLaunch = (l) => Date.parse(l.ts) >= launchedAt - 1000;
  // after
  const readyAt = Math.max(...logLines(dir, "main").filter((l) => l.msg === "app ready").map((l) => Date.parse(l.ts)));
  const thisLaunch = (l) => Date.parse(l.ts) >= readyAt;
  ```

## S1.2 — A real 4 s timeout raced the start of PowerShell, node and a grandchild: 2–14 s under load, so the tree died unborn
- kind: tools
- rule: If a process-tree timeout test fails with "expected 0 to be greater than 0" for the grandchild's pid under load, fake only the tool's setTimeout and move the clock once the grandchild exists.
- applies_to: vitest@>=5.0 <6 (real child processes on Windows), other: PowerShell 7 as the command shell
- packages: vitest@5.1.0, node 22.23.1, pwsh 7
- assumed: the grandchild writes its pid "within ~0.5 s", so a 4 s timeout always fires after it exists.
- happened: P9b and M2 each saw `expected 0 to be greater than 0` once (whole `pnpm test`, and during a package build). Measured from spawn to the pid file: 1.8–2.3 s during `pnpm package` (8 samples), 2.8–6.5 s with 8 busy CPU loops (6 samples, median 5.1 s), 12.0–13.8 s with 16 (6 samples). Under 16 loops the cancel and background tests, which waited 10 s for the pid, failed the same way.
- why: the timeout ended the shell before node had spawned the grandchild; nothing was left to prove dead.
- fix: `vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })`; wait for the pid in real time (Atomics.wait between event-loop turns, up to 40 s); `vi.advanceTimersByTime(4000)`; the same three assertions. The other two tests wait up to 40 s for the pid (a precondition, ended the moment it exists).
- check: `npx vitest run packages/tools/src/run-command.test.ts` 8 / 8 in 18 runs under 16–24 busy loops.
- evidence: PROGRESS S1 item 8.
- snippet:
  ```ts
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = run(command, { timeoutMs: 4000 });
  const childPid = await waitPidRealTime(pidfile, 40_000); // no setTimeout inside
  vi.advanceTimersByTime(4000);
  const outcome = await pending; // "stopped after 4000 ms … process tree"
  ```

## S1.3 — Electron's GPU process holds ~47 MiB after launch that Chromium does not account for, released only by hiding the window
- kind: not-in-docs
- rule: If an Electron app's idle GPU-process memory is 60 or 110 MiB by chance, check whether the window was covered or minimised during the reading: that, not your page, picks the level.
- applies_to: electron@>=45 <46 (Windows 11, D3D11 via ANGLE, GPU compositing on)
- packages: electron@45.3.1
- assumed: the GPU process's memory follows what the page draws (P7 and P14 looked for it in CSS masks, the transcript and the build).
- happened: one build, 120-event session, private MiB: on screen after launch 98–122 (15 launches, each with Cairn's window holding the keyboard focus from launch; with another app's window in front and focused, 79–88 in 18 idle runs); minimised or covered by another window 59–63 within 10 s; restored or uncovered 65–79 and staying there. Setting the page's `body` to `display:none` kept it at 110.6 for 3 minutes. Chromium's memory-infra dumps (DevTools `Tracing.requestMemoryDump`) at 113.1 and, after a minimise, at 66.4 MiB list the same allocators (shared images 23.1, compositor resources 14.4, malloc 15–17 MiB): the ~47 MiB difference is outside them (the graphics driver's own memory). A warm shader cache did not change it (109.9 cold, 107 and 104.3 warm); neither did `--disable-direct-composition` (107.3, 123.7) or `--force-gpu-mem-available-mb=64` (110.4). `--disable-gpu` (software compositing): 24.6, the total 212.6.
- why: not established beyond this: the memory is the driver's, and Chromium gives it back when every window of the app is hidden.
- fix: the idle budget raises the window and keeps it on top for its reading (Win32 SetWindowPos HWND_TOPMOST from the test, nothing attached), so it always measures one state; before, the level was chance. That raise is itself a window change: it gives the launch memory back like a minimise does (a 120-event session then read 60.5 MiB in the GPU process), so the check now measures Cairn after its window has been touched once, and the first minute after a launch that nobody touches is reported apart (PROGRESS S1, Open questions).
- check: `CAIRN_PROBE_VARIANTS=default pnpm test:e2e:probe` prints the GPU level every 2 s as started, minimised, restored, covered and uncovered.
- evidence: PROGRESS S1 "The idle budget"; `artifacts/s1/evidence/gpu-dump-120-launch.json`, `gpu-dump-120-after-hide.json`.
- snippet:
  ```ts
  // the reading: the window on top, from outside the app
  keepOnTop(child.pid, true); // SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
  ```

## S1.4 — With Playwright attached over CDP a covered or minimised Electron window keeps drawing; without it the page goes hidden
- kind: tools
- rule: If a test of a covered window needs it hidden, prove it with only main's inspector attached; if a Playwright-attached capture misbehaves, do not blame the covering: the attach keeps frames and visibility.
- applies_to: @playwright/test@>=1.65 <2 (connectOverCDP), electron@>=45 <46 (Windows)
- packages: @playwright/test@1.65.0, electron@45.3.1
- assumed: a window another window covers stops producing frames, so rAF waits and captures hang in the attached tests (P11.2 and P14.4 suspected it).
- happened: attached (S1 probe, 3 variants): covered by an opaque always-on-top window and minimised, `requestAnimationFrame` fired, `document.visibilityState` stayed "visible" and `capturePage` answered in 0.7–1.1 s. Not attached (main's inspector only): covered or minimised, the page read "hidden" at once.
- why: Playwright's attach keeps its pages visible (P2b.3 found the same on hide()).
- fix: none needed in the attached harness for covering; the idle budget (not attached) keeps its window on top.
- check: `CAIRN_PROBE_ATTACHED=default pnpm test:e2e:probe` and `CAIRN_PROBE_VARIANTS=default pnpm test:e2e:probe`.
- evidence: PROGRESS S1, the probe lines.
- snippet: n/a (measurement)

## S1.5 — Under load the screen lagged the DOM: a pixel read 400 ms after the scrim opened still showed the frame before it
- kind: tools
- rule: If a test that reads real screen pixels sees the frame from before a change the DOM already has, read the screen until two reads agree before judging it.
- applies_to: other: Windows GDI CopyFromScreen of an Electron window (electron@45) under CPU load
- packages: electron@45.3.1, Windows PowerShell 5.1 System.Drawing
- assumed: 500 ms after the palette is visible in the DOM and 400 ms after the window is put on top, the screen shows the scrim.
- happened: with 8 busy CPU loops, `brand.spec.ts` "the scrim…" failed 2 of 2: `expect(received).not.toBe(expected)` with the caption backdrop `#ffffff`; the top bar beside it was the same white, so the whole window still showed its frame from before the palette.
- why: under load the window's new frame reaches the screen late; a fixed sleep reads whatever is there.
- fix: `screenCapture` reads the two pixels every 300 ms until two reads agree (at most 10 s) and returns that settled frame.
- check: the spec under the same load (PROGRESS S1).
- evidence: `artifacts/s1/repeat/2026-11-15T12-44-36/`.
- snippet:
  ```ts
  let result = read();
  for (let i = 0; i < 30; i++) { await sleep(300); const again = read(); if (again === result) break; result = again; }
  ```

## S1.6 — A Playwright reporter's onTestBegin runs beside the worker: a 1 s check there already saw the test's own app
- kind: tools
- rule: If a reporter checks the machine "between tests", know that onTestBegin does not hold the worker: run the check inside the test (or its launch helper) instead.
- applies_to: @playwright/test@>=1.40 <2
- packages: @playwright/test@1.65.0
- assumed: a reporter's onTestBegin sees the machine as the previous test left it.
- happened: the isolation reporter's PowerShell look (about a second) printed "Cairn pids 11804" at the first test of a run with nothing left over, and five Cairn pids at brand.spec 545's start: that test's own app, launched while the look ran.
- why: reporters run in the runner process; the worker does not wait for them.
- fix: `expectCleanMachine()` runs inside `launch()` (and the idle runs) before the app starts; the reporter only looks after the last test.
- check: `tests/e2e/s1.spec.ts` "a spec cannot start on what an earlier one left": a Cairn left running and a foreign listener on 7312 each refused by name.
- evidence: `artifacts/s1/repeat/2026-11-15T12-44-36/run-1.log`.
- snippet: n/a

## S1.7 — Electron's contentTracing wrote a binary Perfetto trace; the browser's DevTools Tracing gives the memory dump as JSON
- kind: tools
- rule: If `contentTracing.stopRecording()` writes a file JSON.parse rejects, take the dump over the browser's DevTools protocol with `streamFormat: "json"` and `Tracing.requestMemoryDump`.
- applies_to: electron@>=45 <46
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: Electron's trace file is Chrome's JSON trace format.
- happened: `JSON.parse` failed on the first bytes ("Unexpected token '/'" on `\n/2&`): a protobuf trace.
- why: Chromium's tracing backend is Perfetto; the JSON form is what the DevTools protocol produces when asked.
- fix: `browser.newBrowserCDPSession()`, `Tracing.start({ traceConfig: { includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"] }, transferMode: "ReturnAsStream", streamFormat: "json" })`, `Tracing.requestMemoryDump({ levelOfDetail: "detailed" })`, `Tracing.end`, then `IO.read` the stream.
- check: the dump parses; the GPU process's allocators listed (S1.3).
- evidence: `tests/e2e/gpu.probe.ts` "memory-infra dump of the GPU process".
- snippet: n/a

## S1.8 — An idle measurement window kept on top took the person's mouse: 30 % of a core and 311 MiB "at idle"
- kind: my-mistake
- rule: If you keep a measured window on top for minutes on a laptop someone uses, make the mouse pass through it (WS_EX_LAYERED | WS_EX_TRANSPARENT, opaque) and record whether the cursor was over it.
- applies_to: other: Windows desktop apps measured idle while a person uses the machine (Electron 45 here)
- packages: electron@45.3.1, Win32 SetWindowPos / SetWindowLongPtr from PowerShell 5.1
- assumed: a window raised with HWND_TOPMOST and left alone reads its idle memory and CPU.
- happened: in S1's final run 3 the 5,000-event reading was 311.6 MiB (GPU 112.1, the rest 199.5) with 30 % of a core over 30 s: renderer 5.0 s, GPU 4.8 s, main 4.2 s of CPU, against about 1.5 s each in runs 1 and 2. The window sat in the middle of the screen in front of everything for 3.5 minutes while the laptop was in use.
- why: hovers and the wheel over a window make it draw (and, on a transcript, fetch rows), which is work, not idle.
- fix: `keepOnTop` sets WS_EX_LAYERED | WS_EX_TRANSPARENT and SetLayeredWindowAttributes(255, LWA_ALPHA) (what Electron's setIgnoreMouseEvents sets); the reading samples `cursorOverWindow` every 5 s.
- check: during an idle run, `WindowFromPoint` at the window's middle returned the window beneath it while a screen capture showed Cairn fully drawn; that run met every limit with the cursor over the window in 1 of 6 samples (idle CPU 0.3–1 %).
- evidence: `artifacts/s1/repeat/2026-11-15T15-12-45/` (run 3), PROGRESS S1.
- snippet:
  ```powershell
  $s = [W]::GetWindowLongPtr($h, -20).ToInt64() -bor 0x80020   # WS_EX_LAYERED | WS_EX_TRANSPARENT
  [W]::SetWindowLongPtr($h, -20, [IntPtr]$s); [W]::SetLayeredWindowAttributes($h, 0, 255, 2)
  ```

## L1.1 — A router repriced its "free" models within the hour: the plain ids became paid, the free offers moved to `:free`
- kind: not-in-docs
- rule: If a test suite uses a provider's free models, read the price from the provider's own model list before every task and stop when it is not 0; never trust a price read earlier.
- applies_to: other: numes.ai (OpenRouter-style router), `GET /api/v1/models` `pricing`, 2026-11-17
- packages: none (Node 22 `fetch`)
- assumed: the five models priced 0 at 17:25 (`deepseek/deepseek-v4.1-flash`, `moonshotai/kimi-k3.1-pro`, `z-ai/glm-5.3`, `z-ai/glm-5.3-flash`, `nvidia/nemotron-3-ultra-550b-a55b`) would stay free for the phase.
- happened: at 17:56 the same list priced `deepseek/deepseek-v4.1-flash` at prompt 0.0000003, completion 0.0000012 per token (kimi 0.000002 / 0.00001, glm 0.0000014 / 0.0000044); `deepseek/deepseek-v4.1-flash:free`, `moonshotai/kimi-k3.1-pro:free`, `z-ai/glm-5.3:free` and others appeared at 0.
- why: the router lists free offers as separate ids; which offer is free can change at any time.
- fix: `isFree(model)` before every task in `tests/live/suite.live.ts`; every recorded request's cost must be 0 or the suite stops.
- check: the first full live run refused all three plain ids ("refused (not free or not listed)") before any chat request; `GET /key` usage 0 before and after.
- evidence: scratchpad log of 2026-11-17 17:56; PROGRESS L1.
- snippet:
  ```ts
  const row = (await api("/models")).data.find((r) => r.id === model);
  const free = row !== undefined && Object.values(row.pricing).every((v) => Number(v) === 0);
  ```

## L1.2 — An OpenRouter-style error has a numeric `error.code` (the status) and the category in `metadata.error_type`
- kind: not-in-docs
- rule: If an OpenAI-compatible router's error reads as code "" or status 0, read `error.code` as a number (the HTTP status) and `error.metadata.error_type` as the category, in bodies and in-band stream chunks.
- applies_to: other: OpenRouter-style routers (numes.ai api-reference/errors, read 2026-11-17)
- packages: none
- assumed: `error.code` is a string such as `context_length_exceeded`, as in OpenAI's own errors.
- happened: `{"error":{"code":503,"message":"no provider is available","metadata":{"error_type":"provider_unavailable"}}}`; after status 200 the same object arrives as a final chunk with `finish_reason: "error"`. The adapter read the code as missing and an in-band 503 as status 0.
- why: the router puts the HTTP status the error would have had in `code` so that in-band errors carry it.
- fix: `errorFrom(int(error.code), …)` for in-band chunks; `code = str(error.code) ?? error.metadata.error_type`.
- check: `router.net.test.ts` "503 provider_unavailable…" and "an error after the stream started…" (fail before the change: 10 of the file's 13 cases failed against the old adapter).
- evidence: `packages/providers/src/openai.ts`.
- snippet:
  ```ts
  if (dig(data, "error") !== undefined) throw errorFrom(int(dig(data, "error", "code")) ?? 0, {}, data);
  ```

## L1.3 — A reasoning model's capability probe with `max_tokens: 256` came back empty and read as "no tool support"
- kind: my-mistake
- rule: If a reasoning model answers a small probe with `content: null` and `finish_reason: "length"`, give it room (4,096) and read an output limit spent before any answer as "unknown", never "no".
- applies_to: other: reasoning models behind OpenAI-compatible APIs (numes.ai, 2026-11-15 and 2026-11-17)
- packages: none
- assumed: 256 output tokens are plenty for one tool call.
- happened: the supervisor measured thinking models spending a small `max_tokens` on `message.reasoning` and returning `content: null`, `finish_reason: "length"`; P4's probe then wrote `tools.supported: "no"` with the quirk "Answered the tool probe in words".
- why: on most models the output limit covers reasoning and the answer together (numes.ai reasoning docs, "Output limits and billing").
- fix: `probeRequest` asks 4,096 for a model whose passport thinks, 1,024 otherwise; `stopReason === "max_tokens"` with no call leaves the passport as it was.
- check: `router.net.test.ts` "the probe leaves room for reasoning…" (`max_tokens` 4,096 sent; tools stay "unknown").
- evidence: `packages/providers/src/discovery.ts`.
- snippet: n/a

## L1.4 — `execFile` with a file as `cwd` fails with ENOENT that names the executable, not the folder
- kind: not-in-docs
- rule: If a spawn fails with "spawn <exe> ENOENT" though the exe exists, check `cwd`: a path that is a file (or missing) gives the same error.
- applies_to: node@>=18 <23 (child_process on Windows)
- packages: node 22.20, @vscode/ripgrep@1.18.0
- assumed: ENOENT meant rg.exe was missing.
- happened: Kimi K3.1 Pro called `grep` with `path: "src/helpers.js"`; the tool passed the file as `cwd` and returned "Search failed: spawn C:\…\rg.exe ENOENT" while rg.exe was there.
- why: Windows' CreateProcess fails when the working folder is not a folder; Node reports it as ENOENT on the executable.
- fix: `cwd: s.stats.isDirectory() ? s.real : dirname(s.real)`; the file stays the search target.
- check: `l1-tools.test.ts` "grep with one file as its path searches that file" (failed before, passes after).
- evidence: live trace `moonshotai_kimi-k3.1-pro_free-f-1`, PROGRESS L1.
- snippet:
  ```ts
  execFile(rg, args, { cwd: s.stats.isDirectory() ? s.real : dirname(s.real) });
  ```

## L1.5 — A router's 120 KB model list stalled once for 60 s: one try at adding a key lost the key
- kind: tools
- rule: If adding a key lists models over a slow link, try the listing again (3 tries, growing pauses) on a reset, stall or busy answer; never on a refused key.
- applies_to: other: OpenAI-compatible `GET /models` on large router catalogs (numes.ai: 154–159 models, about 120 KB, 2026-11-17)
- packages: none
- assumed: the listing is small and quick, as OpenAI's own.
- happened: in the first smoke run the GLM worker's `providers.add` failed with "The provider's stream stalled for 60 s." and the run could not start; the next try a minute later worked.
- why: a long body over a link that stalls now and then; one stall exceeded the idle limit.
- fix: `discoverModels` retries the connection test and each page up to `DISCOVERY_ATTEMPTS` (3).
- check: `router.net.test.ts` "adding a key survives a model list cut half-way (twice)" (4 listings, the key added; a refused key: 1 request).
- evidence: `packages/providers/src/discovery.ts`.
- snippet: n/a

## L1.6 — Real models read and decoded a hidden lint rule before writing: a "first attempt fails" task needs a CI-only rule
- kind: tools
- rule: If a live test must make the first attempt fail, put the failing rule where the model's own run does not reach it (a CI-only rule; Cairn's checks run with CI=1) and compress it; plain or base64 text is read.
- applies_to: other: live tests of an agent's verify loop with real models (DeepSeek V4.1 Flash, Kimi K3.1 Pro, GLM 5.3, 2026-11-17)
- packages: none
- assumed: a rule hidden in a check script, then base64-encoded, would surprise the model.
- happened: all three models listed scripts/, read house.js and house.rules, wrote the required first line (GLM copied it from a neighbouring file), and passed the first round; Cairn's loop never went round (3 of 3 in the smoke run, 2 of 2 seen in the first full run).
- why: careful models inspect a project's scripts and conventions before writing; base64 of a short JSON is decoded in their heads.
- fix: `verifyRoundTrip()` keeps the visible rule trivial and the CI rule (CHANGELOG.md must name each src file) gzip-compressed; the model's own `npm run lint` passes, Cairn's check (CI=1) fails first.
- check: by hand: the lint passes without CI and fails with CI until CHANGELOG.md names src/clamp.js; the live table's row (e).
- evidence: PROGRESS L1.
- snippet: n/a

## B1.1 — PowerShell's `-Command "<cmd>; exit $LASTEXITCODE"` exits 0 when the command failed before any native program ran
- kind: not-in-docs
- rule: If a wrapper ends PowerShell commands with `exit $LASTEXITCODE`, exit 1 when `$?` is false and `$LASTEXITCODE` is empty: a refused script or cmdlet error otherwise exits 0.
- applies_to: other: Windows PowerShell 5.1 and PowerShell 7.x run with -Command from Node's child_process
- packages: none (Windows PowerShell 5.1 on NARSIS; PowerShell 7 on the build laptop)
- assumed: `exit $LASTEXITCODE` passes on the command's exit code in every case.
- happened: on NARSIS (5.1 only, no execution policy set) `npm run test` resolved to npm.ps1, PowerShell refused it ("PSSecurityException UnauthorizedAccess"), no native program ran, `$LASTEXITCODE` was empty and `exit` of it was 0; Cairn's checks reported passed and 14 verify-loop proofs failed with "expected [true, true] to deeply equal [false, true]".
- why: `$LASTEXITCODE` is only set by native programs; `exit $null` is `exit 0`.
- fix: `<cmd>; $ok = $?; $code = $LASTEXITCODE; if ($code) { exit $code } elseif (-not $ok) { exit 1 } else { exit 0 }`.
- check: `packages/tools/src/b1-shell.test.ts`: a script refused through `PSExecutionPolicyPreference=Restricted` and `Get-Item nope` exit 1 in both PowerShells (4 of 6 tests fail with the old wrapper).
- evidence: PROGRESS B1, "Found on NARSIS".
- snippet: n/a

## B1.2 — Three cmd.exe traps in one runner: `if … & if …`, `echo %ERRORLEVEL%> f`, and a .cmd called without `call`
- kind: tools
- rule: In generated .cmd files: one `if` per line (or parentheses), write `>"f" echo %ERRORLEVEL%`, and `call` every .cmd (pnpm, npm) or the batch never returns.
- applies_to: other: cmd.exe batch files and ssh commands to a Windows host (OpenSSH server, cmd as the shell)
- packages: none
- assumed: `if not exist A mkdir A& if not exist B mkdir B` runs two independent ifs; `echo %ERRORLEVEL%> done` writes the code; `pnpm test > log` returns to the next line.
- happened: the second and third folders were never made when the first existed (every test's mkdtemp failed with ENOENT under the new TEMP); the done file held "ECHO is on." (the `1>` of exit code 1 is a redirect of stream 1), read as NaN; and after `pnpm test` (pnpm.cmd) the batch ended without writing its exit code, so the runner polled forever.
- why: the rest of a line after `if cond cmd` belongs to the if; `N>` is a handle redirect; a batch file invoked without `call` replaces the caller.
- fix: `for (const dir of …) ssh(\`if not exist ${dir} mkdir ${dir}\`)`, `>"${done}" echo %ERRORLEVEL%`, `call ${command} > log 2>&1`; the poll also fails a task that ended without a code.
- check: `pnpm test:narsis` wrote its exit code and the folders existed (PROGRESS B1).
- evidence: `artifacts/b1/narsis/*-unit/` logs of the trial runs.
- snippet: n/a

## B1.3 — A scheduled task with an Interactive principal, registered over SSH, runs in the logged-on user's desktop with no password
- kind: tools
- rule: If a test must draw windows on a Windows machine you reach only by SSH, register a task with New-ScheduledTaskPrincipal -LogonType Interactive for the logged-on user and start it; no password is stored.
- applies_to: other: Windows 11, OpenSSH server as a service, key auth, Register-ScheduledTask
- packages: none
- assumed: a command over SSH can open windows (it has no desktop), or a task needs the user's password to run as him.
- happened: a probe task wrote `interactive=True session=12 screen=1920x1080 user=marzb`: the console session's desktop, at once, with no password; it runs only while he is logged on.
- why: an Interactive-logon task runs in the user's existing session instead of logging on anew.
- fix: `tests/e2e/narsis.mjs` `inDesktop()`: register under \Cairn\, start, poll a done file, unregister at the end; refuse a locked screen (LogonUI running).
- check: the two whole e2e runs of record on NARSIS (PROGRESS B1).
- evidence: PROGRESS B1, NARSIS set-up.
- snippet: n/a

## B1.4 — Electron's GPU process keeps ~40–60 MiB from start-up until a later frame is drawn; the cursor does not matter
- kind: not-in-docs
- rule: If a still Electron window's GPU process reads 100–140 MiB one launch and 60 the next, check whether anything was drawn after start-up; any repaint gives it back. A 1 px self-resize shows and keeps more.
- applies_to: electron@>=45 <46 (Chromium's GPU process on Windows 11, Intel Iris Plus, driver 27.20.100.8190)
- packages: electron@45.3.1
- assumed (S1, the supervisor): a cursor resting over the window, or keyboard focus, holds the upper level.
- happened: cursor parked over the window (real hover) 10 launches: median 109.4 MiB; parked away 10: median 106.9; no process used CPU under the still cursor. The same launch sat at 104.7–122.1 MiB for 105 s, then fell to 61.5–64.4 within 45 s of a caret or a blur repaint. A 1 px resize and back at 3 s: median 133 vs 112.5 without, and the layout visibly jumped for ~100 ms.
- why: not found in Chromium's documentation; the memory released is outside Chromium's own accounting (S1.3), so the driver's.
- fix: the budget judges Cairn in use (touched once) and reports the untouched minute; no self-change shipped.
- check: `pnpm test:e2e:probe -g "B1"` with CAIRN_B1_EXP=cursor, caret, change (PROGRESS B1 tables).
- evidence: PROGRESS B1.
- snippet: n/a

## B1.5 — A path regex whose last segment allowed no dots read `test/stats.test.js` as `test/stats.test`
- kind: my-mistake
- rule: If a path finder's file-name segment is `[\w-]+\.[a-z]+`, allow inner dots (`[\w-]+(?:\.[\w-]+)*\.[a-z]+`): `a.test.js` and `vite.config.mts` are common.
- applies_to: other: Cairn's memory text helpers (`pathsIn`)
- packages: none
- assumed: one dot before the extension.
- happened: the task record linked `test/stats.test`, a file that does not exist, so it went stale at once and recall never returned it ("Nothing in memory matches that.").
- why: the regex stopped at the first dot that was followed by a letter.
- fix: `(?:[\w@.-]+[\\/])*[\w@-]+(?:\.[\w@-]+)*\.[A-Za-z][\w]{0,7}`.
- check: `filing.test.ts` "normalises words…" (the new case), and the B1 loop proof.
- evidence: PROGRESS B1.
- snippet: n/a

## B1.6 — `\b` in a non-raw Python string writes a backspace into a source file, and the Read tool shows nothing there
- kind: tools
- rule: If a regex edited through a Python or shell string loses its `\b`, the file holds byte 0x08: use the Edit tool for escapes, or raw strings.
- applies_to: other: Python 3 non-raw strings in a quoted heredoc used to patch TypeScript
- packages: none
- assumed: `'\\b'` inside a quoted heredoc passed to Python stays `\b`.
- happened: `/\b(?:…)` became `/<BS>(?:…)` in filing.ts; the Read tool printed it as `/(?:`; `node` found two U+0008 characters.
- why: the heredoc kept `\\b`; Python's non-raw string turned it into `\b`, which is backspace.
- fix: removed the U+0008 with a script and wrote `\b` with the Edit tool.
- check: no character below U+0009 in the file (node one-liner), the filing tests pass.
- evidence: this phase's session.
- snippet: n/a

## B1.7 — Node's spawnSync timeout killed a hung `scp` but not its `ssh` child, and spawnSync kept waiting on the pipes
- kind: tools
- rule: If a spawnSync'd scp/ssh hangs past its timeout on Windows, kill the whole tree (taskkill /T) or spawn it async with your own timer: the ssh child holds the pipes open.
- applies_to: other: Node 22 child_process.spawnSync with Git for Windows' scp.exe/ssh.exe
- packages: none (Node 22.23.1)
- assumed: `timeout` ends the call when it passes.
- happened: an scp to NARSIS hung for 11 minutes during a Wi-Fi drop; stopping scp.exe by hand did not return the call until its ssh.exe child (started by scp) was stopped too.
- why: spawnSync waits for the child's stdio to close; scp's own ssh child inherited them.
- fix: stopped both by hand; noted as a known gap of tests/e2e/narsis.mjs (its scp limit is 900 s).
- check: the run continued (the next step's log line) within 30 s of stopping ssh.exe.
- evidence: PROGRESS B1 follow-up.
- snippet: n/a

## SP1.1 — pnpm 12 passes a `--` through to the script literally; npm 11 strips it: one flag needs two spellings
- kind: not-in-docs
- rule: If you add an argument to a package.json script through the package manager, write `npm run s -- --flag` but `pnpm run s --flag`: pnpm 12 hands the script `-- --flag`.
- applies_to: pnpm@>=12 <13, npm@>=11 <12
- packages: pnpm@12.8.1, npm@11.7.0, node@22.23.1
- assumed: `<pm> run test -- --bail=1` hands the script `--bail=1` under both npm and pnpm, as it does under npm.
- happened: a script `node -e "console.log(JSON.stringify(process.argv.slice(1)))" --` printed `["--","--bail=1"]` under `pnpm run test -- --bail=1` and the flag alone under npm; without the trailing `--` in the script, `pnpm run test --bail=1` handed node `--bail=1` (node: bad option: --bail=1) and `npm run test --bail=1` handed it nothing (npm took it as its own config).
- why: npm 11 treats `--` as the end of its own options and drops it; pnpm 12 forwards everything after the script name, `--` included.
- fix: Cairn's bail plan appends ` -- <flag>` for npm and ` <flag>` for pnpm; yarn and bun, not measured here, get no flag (packages/core/src/checks/fast.ts).
- check: `pnpm exec vitest run packages/core/src/checks/fast.test.ts` → "Vitest through npm and pnpm stops at its first failure" passes; both runs echo `vitest run --bail=1`.
- evidence: the argv experiment above (2026-11-18, this laptop); commit 74f7255.
- snippet:
```ts
if (r.manager === "npm") return { command: `${command} -- ${flag}`, flag };
if (r.manager === "pnpm") return { command: `${command} ${flag}`, flag }; // pnpm 12 would pass a `--` on
```

## SP1.2 — Vitest 5.1.0 `--bail=1` can exit 1 printing no failure at all when several test files fail at once
- kind: not-in-docs
- rule: If a `vitest run --bail=1` exits 1 and its report shows `Tests   (N)` with no FAIL line, the failure was not reported: run it again without `--bail` before reading the output.
- applies_to: vitest@>=5.1 <6
- packages: vitest@5.1.0, node@22.23.1, Windows 11
- assumed: with `--bail=1` the first failing test is always reported, and only the later tests are skipped.
- happened: a project of three test files that each fail: the first `npm run test -- --bail=1` printed `Tests  1 failed (9)` with the failure; the next five printed only ` Test Files   (3)` / `      Tests   (9)` and exited 1, with no FAIL line and no error (6 runs). With one failing file among passing ones it reported the failure 5 of 5 times in a shell, and sometimes not when run from inside a Vitest test. `--no-file-parallelism` reported it every time.
- why: not found; it looks like the failing file's report is cancelled with the others when bail fires across parallel workers.
- fix: Cairn keeps `--bail=1` (a passing run is unchanged and a failing one ends early) and, when a run with the flag fails and Cairn finds no failure in its output, runs the check again without the flag in the same round (`bailRerun` on the result). `--no-file-parallelism` was not used: it slows every passing run.
- check: three failing files, `for i in 1 2 3 4 5 6; do npm run test -- --bail=1 | grep "Tests "; done` → 1 × `1 failed (9)`, 5 × `Tests   (9)`.
- evidence: the run above (2026-11-18 18:09 local, this laptop, mains); commit 74f7255.
- snippet:
```ts
if (bail && r.exitCode !== 0 && !failureExcerpt(kind, output)) r = await runCheck({ command: withoutFlag, ... });
```

## SP1.3 — The Write tool turns a `\uFEFF` escape inside a string into a real byte-order mark in the file
- kind: tools
- rule: If you write `"\uFEFF"` (or another invisible character's escape) into a source file with the Write tool, check the file: it may hold the character itself. Write it from a script with the escape doubled.
- applies_to: other: Claude Code's Write tool on Windows
- packages: other: Claude Code 2.1.159
- assumed: the escape text `\uFEFF` lands in the file as six characters, as typed.
- happened: `new RegExp("^\uFEFF")` in Write's content was saved as `new RegExp("^` + U+FEFF + `")`; the Read tool shows nothing there. The code still worked (the regex holds the same character) but the rules ask for the escape (an invisible character in source is a trap).
- why: the tool's input is decoded as a JSON string, so `\u` escapes become characters before the file is written.
- fix: rewrote the line from a Python script that writes `"\\" + "uFEFF"` and asserted no U+FEFF is left in the file.
- check: `grep -n 'uFEFF' packages/core/src/checks/fast.ts` → line 34 shows the six-character escape.
- evidence: commit 74f7255 (fast.ts line 34).
- snippet:
```py
s = s.replace('new RegExp("^' + chr(0xFEFF) + '")', 'new RegExp("^' + "\\" + 'uFEFF")')
```

## SP1.4 — `pnpm run` in a temp project whose node_modules is a junction to the repo's rewrote the repo's install
- kind: my-mistake
- rule: If a test links a temporary project's node_modules to the repository's, run only npm (or the tool's own bin) in it, never pnpm; afterwards check node_modules/.modules.yaml's time did not move.
- applies_to: pnpm@>=12 <13
- packages: pnpm@12.8.1, electron@45.3.1, Windows 11 (a directory junction made with `mklink /J`)
- assumed: `pnpm run test` in a project only runs the script, like `npm run test`, so a junction to the repository's node_modules is read-only for it.
- happened: the repository's `node_modules/.modules.yaml` and `.pnpm/lock.yaml` were rewritten at 18:59:42, the minute `fast.test.ts` ran `pnpm run test --bail=1` in such a project; the next `pnpm test` in the repository began with "Packages: +539 … added 539" and left `node_modules/.pnpm/electron@45.3.1…/electron/dist` missing; `pnpm package` then failed with "ENOENT: no such file or directory, open '…\electron\dist\version'". `pnpm install --frozen-lockfile` and `pnpm rebuild electron` both answered "Already up to date" and did not bring the binary back.
- why: pnpm 12 checks a project's dependencies before running its script and installs when they look out of date; through the junction that install wrote the repository's own node_modules metadata (seen by the times; the exact rule was not read in pnpm's source).
- fix: the test runs pnpm only in a project with no node_modules (it checks the arguments a script receives) and only npm in the linked project; the repository's install was repaired by running Electron's own `install.js` again (it took the binary from its download cache: `dist/version` 45.3.1).
- check: after `npx vitest run packages/core/src/checks/fast.test.ts`, `ls -la --time-style=full-iso node_modules/.modules.yaml` still shows the time of the repair (13:55:06), and `pnpm package` passes.
- evidence: the times above; commits 29baacb (the test) and the package run of 2026-11-19 14:27–14:32 (exit 0).
- snippet:
```ts
// before: pnpm through the junction
run(linkedDir, "pnpm run test --bail=1");
// after: pnpm where there is no node_modules at all, npm where there is a junction
run(echoDir, "pnpm run argv --bail=1"); // the script prints the arguments it got
run(linkedDir, "npm run test -- --bail=1");
```

## SP1.5 — `npx vitest related` on one changed file ran slower than the whole 8-file suite; npx alone cost ~2 s
- kind: tools
- rule: If you run "only the affected tests" to save time, time it against the whole suite first: run them through the project's own script with file filters, not `npx vitest related`.
- applies_to: vitest@>=5.1 <6, npm@>=11 <12
- packages: vitest@5.1.0, npm@11.7.0, node@22.23.1, Windows 11 (8 logical CPUs)
- assumed: running only the tests that import the changed file (`vitest related`) is always cheaper than the whole suite.
- happened: on a project of 8 test files (3 tests of 0.5 s each per file), timed twice each: `npm run test` 5.5–5.7 s; `npx --no-install vitest related src/m1.ts --run --passWithNoTests` 5.5 s; `npx --no-install vitest run src/m1.test.ts` 5.6 s; `npm run test -- src/m1.test.ts` 3.6 s. Inside Cairn's loop the affected round took 7.1 s against the whole suite's 5.9 s, and task 1 (three rounds and the whole suite at the end) went from 17.0 s to 23.8 s.
- why: Vitest runs test files in parallel, so a small whole suite costs about one file's time; `related` must load the test files' import graph to answer; npx resolving the binary costs about 2 s on this machine.
- fix: Cairn finds the affected test files itself (a scan of relative imports) and runs the project's script with them as file filters (D-SP1-05). Measured again: task 1 17.3 s → 16.5 s at 8 files, 29.7 s → 20.9 s at 24 files (medians of 3).
- check: `CAIRN_SP1_MEASURE=1 CAIRN_SP1_MEASURE_MODULES=24 npx vitest run packages/core/src/session/sp1-measure.net.test.ts` → `[sp1-measure]` line with the medians; artifacts/sp1/measure-24.json has every round.
- evidence: commits cfd597f and 1643673; the timings above (2026-11-19 14:41–15:48 local, mains, CPU 7–23 % before each run).
- snippet:
```ts
// before: Vitest builds the graph, npx adds its start-up
"npx --no-install vitest related \"src/m1.ts\" --run --passWithNoTests --bail=1"
// after: Cairn picks the files, the project's script runs them
"npm run test -- \"src/m1.test.ts\" --bail=1"
```

## SP2.1 — Python's text mode on Windows rewrote every file a patch script touched to CRLF line endings
- kind: tools
- rule: If git warns "CRLF will be replaced by LF" on files a Python script edited on Windows, open them with newline='' for both read and write.
- applies_to: other: Python 3 open() in text mode on Windows, editing LF source files
- packages: Python 3 (Windows), Git for Windows
- assumed: open(p, "w").write(s) writes s as it is.
- happened: after the first batch of edits, `git diff --stat` printed "warning: in the working copy of 'packages/core/src/session/agent.ts', CRLF will be replaced by LF the next time Git touches it" for every patched file (9 files).
- why: text mode translates "\n" to os.linesep ("\r\n") on write.
- fix: converted the files back (bytes, b"\r\n" → b"\n") and used open(p, encoding="utf8", newline="") in every later script.
- check: `git diff --stat 2>&1 | grep -c warning` → 0 after the fix; every later patch script left no warning.
- evidence: commit c92b2e5 (the files stored LF).
- snippet:
```python
# before
s = open(p, encoding="utf8").read(); open(p, "w", encoding="utf8").write(s)
# after
s = open(p, encoding="utf8", newline="").read(); open(p, "w", encoding="utf8", newline="").write(s)
```

## SP2.2 — node:test's TAP already names every test in a whole run; Vitest's default report does not: read, don't re-run
- kind: not-in-docs
- rule: If you need one test's result by name, read node --test's own TAP from the run you already have; for Vitest add --reporter=verbose and only that test's files.
- applies_to: vitest@>=5.1 <6, other: node:test (Node 22) when stdout is not a terminal
- packages: vitest@5.1.0, Node 22.23.1
- assumed: proving each acceptance criterion by name needs its own run of the tests.
- happened: node --test, not on a terminal, prints TAP with every test ("ok 1 - name", "not ok 2 - name", "# SKIP"); Vitest's default reporter prints only file lines and failures, and its verbose reporter prints " ✓ file > group > title 3ms" for each. Running the criteria's tests again on a node:test project doubled the small task's time.
- why: node:test picks TAP when stdout is not a TTY; Vitest's default reporter summarises passing files.
- fix: Cairn reads the criteria from the round's whole test run when the runner is node:test (`readFrom`); for Vitest it runs only the criteria's files with --reporter=verbose.
- check: `CAIRN_SP2_MEASURE=1 npx vitest run packages/core/src/session/sp2-measure.net.test.ts` (on mains): the small task's median 4.66 s with a second run, 2.31 s reading the first run's TAP; without the contract 2.09 s.
- evidence: artifacts/sp2/measure.json; commit 364599f.
- snippet:
```
not ok 2 - an expired code shows an error     ← node --test (TAP, not a TTY)
 × src/discount.test.js > discount > an expired code shows an error 8ms   ← vitest run --reporter=verbose
```

## SP2.3 — A new tool's description in every request pushed a 3,000-token budget proof over (3,029): offer it only where it applies
- kind: design
- rule: If a new tool matters only in some sessions, leave it out of the tool list elsewhere and say the rule in its own description, not in the system prompt.
- applies_to: other: an agent loop that sends its whole tool list with every model request
- packages: Cairn core (P5's context budget proof)
- assumed: one more short tool and one prompt line cost nothing worth measuring.
- happened: P5's proof "60 turns, each with a large tool result, in a 3,000-token budget" stopped: "even after summarising, this step needs about 3029 tokens and the budget for this model is 3000"; M1's 8,000-token tier sent no request at all.
- why: the fixed part of every request (system prompt and tool definitions) is paid on each step; a small model's budget has little room left.
- fix: the criteria tool only where checks define done and not in a worker; its description shortened; the system prompt line dropped (the tool's description and the refusal tell the model).
- check: `npx vitest run packages/core/src/session/proofs.net.test.ts packages/core/src/memory/m1-memory.net.test.ts` → green again, budgets unchanged.
- evidence: commit b081f8a; the tool's description and schema measure 157 tokens (estimateTokens).
- snippet:
```ts
if (!this.#contractApplies(v)) keep.delete(CRITERIA_TOOL);
```

## SP2.4 — A guard test stood in for the battery and the CPU but read this laptop's real free memory: green at 08:54, three failures at 11:00
- kind: testing
- rule: If a unit proof stands in for one reading of a guard that reads several (battery, CPU, memory), stand in for every reading it takes; and end every run the test started before the test's database closes.
- applies_to: other: a test of code that reads the machine it runs on (os.freemem, os.cpus, the battery) through an injectable reader
- packages: Cairn core (SP1's MachineGuard, SP2's timing-sensitive hold), Vitest 5.1.0
- assumed: `new MachineGuard({ battery, cpu })` fixes the machine's state; memory "is always fine on a dev laptop".
- happened: the supervisor's `pnpm test` on `6314a6f` (this laptop, under 1 GiB free) failed 3 tests of `sp2-checks.net.test.ts`: received "Running on battery, little free memory (941 MiB of 7,858): timings are not trustworthy.", two 180 s timeouts (the hold never cleared: the memory still warned), and an unhandled "Error: database is not open" at sqlite.ts:73.
- why: `readMachine` falls back to `os.freemem()` when no `mem` reader is given, and the guard warns under 1,024 MiB free; a timed-out test's run kept polling its hold after `kit.close()` closed the database, and wrote `check.released` into it once memory rose.
- fix: every guard in the SP1/SP2 unit proofs stands in for memory too (8,000 MiB of 16,000, or 500 for the low-memory case); `sp2-checks` ends every run it started (`agent.cancel`, then awaits it) in `afterEach` before `kit.close()`; `sp2-contract`'s conditions now asserted exactly ("on mains, CPU 12 %, 7.8 GiB free"). The same latent dependence was in `sp1-loop` ("on mains and quiet … the time is remembered" would fail under 1 GiB free).
- check: the fixed file with its stand-in set to 941 MiB of 7,858 → the supervisor's same 3 failures and no unhandled rejection; with the stand-ins → 4 files green 3 times in a row.
- evidence: a scratch repro (a held run, `kit.close()`, then the warning cleared) rejected with "database is not open"; commit below in PROGRESS SP2.
- snippet:
```ts
// before
new MachineGuard({ battery: () => Promise.resolve(battery), cpu: () => Promise.resolve(12) }, 0);
// after
new MachineGuard({ battery: () => Promise.resolve(battery), cpu: () => Promise.resolve(12), mem: () => mem }, 0);
```

## Q1.1 — A nested zod schema's `.describe()` notes in an always-offered tool cost ~200 tokens a request: a 3,000 budget broke
- kind: my-mistake
- rule: If a tool every request carries gets a nested schema, count its JSON Schema: each `.describe()` on a nested field is sent every time; keep notes only where the field name cannot say it.
- applies_to: zod@>=4 <5 (z.toJSONSchema of tool inputs), other: any agent loop that sends every tool's schema in every request
- packages: zod@4.6.7, vitest@5.1.0
- assumed: Changing `ask_user` from `{question, options[]}` to a card (title; 1–4 questions; 2–4 options each with label and consequence; recommended; reason; reversible) costs little: SP2.3 was about a whole new tool, this was one tool's input.
- happened: P5's proof "60 turns, each with a large tool result, in a 3,000-token budget" stopped: "this step needs about 3211 tokens and the budget for this model is 3000" at turn 3 (first request 2,019 estimated tokens). After cutting the description to two sentences: 3,010. After also dropping six field notes ("The option, in a few words.", "2 to 4 options, each with its consequence." …) and shortening three: passed.
- why: The tool definitions are sent whole in every request; a nested array of objects repeats its property names and every description in the JSON Schema, so the notes cost more than the description itself.
- fix: Notes kept only on `question` ("One sentence."), `consequence` ("What follows if picked."), `reversible` ("Undoable cheaply?") and `blocks`; the description says the shape once in two sentences; `checkAsk` refuses a wrong card in plain words, so the model still learns the rules where it breaks them.
- check: `npx vitest run packages/core/src/session/proofs.net.test.ts` → 4 passed (it failed 3,211 and then 3,010 of 3,000 before).
- evidence: first request at the failing run 2,019 → 1,836 estimated tokens after the first cut; commit dca051d.
- snippet:
```ts
// before: every field described
label: z.string().min(1).max(120).describe("The option, in a few words."),
options: z.array(AskOptionInput).min(2).max(4).describe("2 to 4 options, each with its consequence."),
// after: the names say it; min/max say the counts; checkAsk says the rest when it is broken
label: z.string().min(1).max(120),
options: z.array(AskOptionInput).min(2).max(4),
```

## Q1.2 — "The queued message was lost" was a virtual list that stopped following its end: read the core's log before the page
- kind: my-mistake
- rule: When an e2e says rows or state vanished from a virtualised list, first read the session's own log (the data folder's database) and the page's settled state; a row not in the DOM is not a row not received. A list that follows its end must not decide "the person scrolled away" from the gap alone while the page around it changes size.
- applies_to: react@>=19 <20 (a hand-written virtual list with ResizeObserver), other: any virtualised chat transcript that pins to the bottom
- packages: react@19.3.1, @playwright/test@1.65.0, electron@45.3.1
- assumed: The page at the failure (the proof card, then nothing; no queue above the composer; Send disabled) meant the end-of-task path dropped the queued message and never asked for learning mode's explanation, since Q1 had rewritten the queue (the supervisor's reading too).
- happened: The run's database had every event: the card (seq 75), learning mode's prompt (76), its answer (82), `turn.ended`, `queue.removed` and the message sent (86, 87), its answer (91), all within 5 s. The page offered "Rewind files…" on the user rows, which it does only with no open turn: the screen had the events too. The transcript draws only rows in view (plus 600 px); traced in the packaged app, the queue appearing shrank the transcript from 544 to 493 px with scrollTop unchanged, 51 px from the end, past the 24 px slack, and a scroll event read then unpinned it. p8.spec.ts alone: 6 of 10 failed on Q1 (870e40b), 0 of 10 before Q1 (1cb3781), 0 of 10 with the fix.
- why: The pin was recomputed at each scroll event from the gap alone. Q1's composer changes size while a task runs (a 42 px line when it starts and ends, a 51 px queue row instead of 38 px), so the gap was over the slack exactly when the list's own scroll-to-end events were read.
- fix: `followsBottom(was, ownTop, …)`: at the end it follows; away from it, a following view stays following when the event lands where the list itself last scrolled to (within 1 px), and is taken back to the end; the viewport's ResizeObserver takes a following view back to the end. Every other scroll is judged by the gap as before.
- check: `npx vitest run apps/desktop/src/renderer/src/lib/virtual.test.ts` → 13 passed (1 failed with the old rule); `p8.spec.ts --repeat-each=10` green.
- evidence: artifacts/q1/p8/head-870e40b/table.md (6 failed), artifacts/q1/p8/pre-q1-1cb3781/ (0), artifacts/q1/p8/fix/ (0); the trace in artifacts/q1/p8-diag.out.
- snippet:
```ts
// before: any scroll event read while the composer had just grown unpinned the view
pinned.current = stickToBottom && isAtBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
// after: the list's own scroll never unpins; the gap judges every other scroll
pinned.current = stickToBottom && followsBottom(pinned.current, ownTop.current, el.scrollTop, el.clientHeight, el.scrollHeight);
```

## Q1.3 — In a vitest worker an inherited Windows variable can arrive upper-cased: `{ ...process.env, Name: v }` then holds two spellings
- kind: my-mistake
- rule: A test that sets an environment variable for a child on Windows drops every spelling of that name from its copy of the environment first; never `{ ...process.env, Name: value }`.
- applies_to: node@>=22 <25 (child_process env on win32), vitest@>=5 <6 (worker environment copy), other: PowerShell's PSExecutionPolicyPreference
- packages: vitest@5.1.0, node 22.23.1
- assumed: `{ ...process.env, PSExecutionPolicyPreference: "Restricted" }` gives the child Restricted (B1's proof was written so, and passed from Git Bash).
- happened: Started from a PowerShell launched with `-ExecutionPolicy Bypass`, `pnpm test` gave 2 failed in b1-shell.test.ts: the refused script ran ("hello from a script"). Inside the worker `Object.keys(process.env)` showed `PSEXECUTIONPOLICYPREFERENCE`; the spread then held both it (Bypass) and `PSExecutionPolicyPreference` (Restricted), and the child got Bypass (`Get-ExecutionPolicy -List`: Process=Bypass). The same spread in plain node, outside vitest, gave Restricted.
- why: Windows names are case-insensitive, but a copied environment object is not; which duplicate the child gets is not the one the test wrote.
- fix: `cleanEnv(extra)` drops every spelling (case-insensitively) of the policy and of each name it sets, then adds them; the product's `childEnvironment` already builds a fresh object with one key.
- check: `$env:PSExecutionPolicyPreference='Bypass'; npx vitest run packages/tools/src/b1-shell.test.ts` → 8 passed (2 failed before); without the variable 8 passed.
- evidence: commit c72f6ca.
- snippet:
```ts
// before
env: { ...process.env, ...env }
// after: one spelling, the one the proof sets
env: cleanEnv(env)
```

## ST1.1 — Repository lint checks a local mutation script even when Git ignores its folder
- kind: tools
- rule: When `eslint .` reports a file absent from `git status`, check the file path and ESLint's ignores before changing tracked code.
- applies_to: eslint@10, other: Cairn's `pnpm lint` command and its local `artifacts/` folder
- packages: eslint@10.14.0, typescript-eslint@8.72.2
- assumed: The ignored `artifacts/` folder was outside the repository's lint inputs.
- happened: `pnpm lint` reported `'REP' is assigned a value but never used` in `artifacts/st1/mutations.mjs`, which Git ignored.
- why: `eslint .` used the ESLint configuration to discover files. Git's ignore rule for `artifacts/` did not exclude the local `.mjs` from that scan.
- fix: Removed the unused constant from the local runner. Kept the existing lint configuration.
- check: `git status --short --ignored artifacts/st1` showed `!! artifacts/`. The first `pnpm lint` exited 1 with one error. The second exited 0.
- evidence: `artifacts/st1/lint.log` and the local mutation runner.

## ST1.2 — An offline Next.js fixture needs pnpm's metadata as well as package contents
- kind: tools
- rule: For `ERR_PNPM_NO_OFFLINE_META` in an offline fixture, warm pnpm with the exact fixture manifest and registry in a scratch folder, then rerun the original offline proof.
- applies_to: other: pnpm 12 offline installation in a generated fixture without a lockfile
- packages: pnpm 12.8.1, next@16.4.3, react@19.3.1, react-dom@19.3.1
- assumed: The pinned Next.js sample could resolve its packages offline on this laptop as in P8.1.
- happened: `nextApp()` reproduced `ERR_PNPM_NO_OFFLINE_META` for `next@16.4.3` in the npm registry's local metadata mirror. The test stopped before running the sample.
- why: The local pnpm cache lacked the metadata to resolve that fixture without a lockfile.
- fix: Installed the three exact versions in a new temporary folder with `--ignore-scripts` and the fixture's npm registry. Reused that cache in the original offline test.
- check: The cache fill downloaded 23 packages. The focused rerun including `samples.net.test.ts` passed 23 / 23 in four files, including the untouched Next.js test.
- evidence: `artifacts/st1/unit.log`, `next-cache.log` and `unit-recovery.log`.

## ST1.3 — A static quota-renewal fixture expires against the host clock
- kind: my-mistake
- rule: A test of a spent quota with fixed fixture dates should place the test clock inside the fixture's quota window and restore it afterward.
- applies_to: vitest@5, other: Cairn's fake UpFork quota window
- packages: vitest@5.1.0
- assumed: The fake's 429 would suppress metered retries for the remainder of the session.
- happened: After the fake's 2026-11-21 renewal, the test observed `["preflight", "search_lessons"]` instead of `["preflight"]` on 2026-11-24.
- why: `KnowledgeEngine.spentUntil()` clears a spent marker at its renewal time. The host clock was already past the fake's window.
- fix: Used `vi.setSystemTime` inside that quota case with no fake timers. Restored the real clock in teardown.
- check: The focused four-file retry passed 23 / 23, including the original assertion that only `preflight` was sent.
- evidence: `artifacts/st1/unit.log` and `unit-recovery.log`.

## ST1.4 — Dismissing a portaled toast from a test can close the active settings dialog
- kind: tools
- rule: To omit a toast from a modal screenshot, wait for the specific toast to appear and clear, then check the modal is still open.
- applies_to: other: Playwright interacting with Cairn's outside-click layer and portaled toasts
- packages: @playwright/test@1.65.0, react@19.3.1
- assumed: Clicking the export toast's Dismiss was a local way to clear the user's file path before a screenshot.
- happened: After that click, Playwright found the archive radio while Settings was exiting. It reported `element is not stable`, then `element was detached from the DOM`, then timed out.
- why: The toast portal is outside the Settings panel. The dialog's outside-pointer handler also received the Dismiss press and closed the dialog.
- fix: Waited for the specific export notice to appear and clear on its own. Checked that Settings remained visible before continuing with import.
- check: The installed ST1 flow passed five times, including export, import and Publish. Reviewed both import screenshots for the file path.
- evidence: `artifacts/st1/e2e-first.log`, `e2e-first-error.md` and `e2e-st1-repeat.log`.

## ST1.5 — An archive test can miss both the list trigger and the restore's effect on age
- kind: my-mistake
- rule: To test automatic archive after a restore, age a session before restoring it and exercise the list operation with an untouched session still eligible to be archived.
- applies_to: other: Cairn's ST1 automatic archive and its controlled test clocks
- packages: vitest@5.1.0
- assumed: Calling `autoArchive` before reading the list and restoring within the same real-time window covered the two behaviours.
- happened: Removing the archive call from the list operation or omitting `restored_at` from the age calculation each left all 15 focused tests green.
- why: The helper had already archived the fixture before listing it. The session's last activity and restore were close enough that both timestamps passed the 29-day test.
- fix: Made the list the first operation to see an eligible session in one case. In the other, advanced the restore clock 31 days past original activity and kept the same simulated running session during archive checks.
- check: The 15 unmodified proofs passed. With either the list trigger or the restore timestamp removed, one test failed.
- evidence: `artifacts/st1/mutations-first.txt` and the rerun of `mutations.mjs`.

## ST1.6 — Testing a size parser and calculator can miss use of the configured size
- kind: my-mistake
- rule: Test a remote size at the component that consumes it. Removing the configured value there should make the proof fail.
- applies_to: other: Cairn's U1d card and project map sizing from UpFork `/config`
- packages: vitest@5.1.0
- assumed: Parsing server sizes and passing the result to the ceiling calculators covered use in cards and maps.
- happened: Removing the server size from `MemoryService.card()` left all 15 focused tests green.
- why: The test called the parser and calculator directly. It did not create a card or project map through their services.
- fix: Created a real card with one saved preference, refreshed the server ceiling below its header size and checked the preference was omitted. Checked the actual map payload's configured ceiling.
- check: The unmodified tests passed. Dropping the server size in either consumer failed the U1d test separately.
- evidence: `artifacts/st1/mutations-first.txt` and `artifacts/st1/mutations.txt`.

## ST1.7 — A Windows command's working directory can block deletion of a test database fixture
- kind: tools
- rule: For inline subprocess tests on Windows, keep the child working directory separate from disposable data the suite removes as soon as the command returns.
- applies_to: other: Windows subprocesses tested alongside temporary SQLite databases
- packages: vitest@5.1.0, Node.js 22.23.1
- assumed: Closing the fixture databases after the command test was enough to remove their directory.
- happened: All 934 tests passed, but the timing suite's teardown reported `EBUSY: resource busy or locked, rmdir`. A focused rerun still hit that error after adding five filesystem retries.
- why: The fixture directory also served as the subprocess working directory. A separate probe reproduced the same `EBUSY` while a child held a directory as its cwd, then removed it after the child closed. The exact handle in the original failure was not traced.
- fix: Ran the timing tests' inline Node commands from the test runner's working directory. Restored the original fixture cleanup and kept the timing assertions intact.
- check: The timing suite passed five consecutive runs, 11 / 11 each, with the directories separated.
- evidence: `artifacts/st1/unit-final.log`, `timing-retry.log`, `timing-cwd-probe.log` and `timing-isolated.log`.

## ST1.8 — Windows Electron utility processes can drop empty values from inherited Git overlays
- kind: tools
- rule: For packaged tests that use only local Git, isolate inherited `GIT_CONFIG_COUNT`, numbered keys and values, and `GIT_CONFIG_PARAMETERS` in the test worker.
- applies_to: other: Git for Windows launched from Electron's utility process
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: A Git fixture initialized by the test worker would be available to the packaged core under the same inherited Git settings.
- happened: SP1 ran the whole suite in both rounds. `GIT_TRACE2_EVENT` showed the test worker's Git returning 0 and the utility process's Git returning 128 with `missing config value GIT_CONFIG_VALUE_0`.
- why: The host's numbered overlay had an empty value at index 0. The utility process's child environment lacked that value while retaining the overlay count and key, so Git rejected the overlay before reading the repository.
- fix: Cleared the overlay only in SP1's test worker and checked Git setup before launching the app. Kept the product's environment and the affected-test assertions as they were.
- check: The unchanged packaged app passed SP1 with the isolated worker, including two affected rounds and the final whole-suite check.
- evidence: `artifacts/st1/review-sp1-before-error.md`, `review-sp1-git-trace.jsonl` and `review-sp1-fixed.log`.

## ST1.9 — Foreground and pointer state alone did not reproduce the idle CPU spike
- kind: tools
- rule: For a CPU breach, compare per-role CPU deltas over the exact measured interval. Capture renderer animation state after sampling to keep the measurement unattached.
- applies_to: other: Cairn's Windows idle CPU budget on an installed Electron package
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: Recreating the supervisor's foreground and pointer samples might recreate the 17.4% idle CPU reading.
- happened: The supervisor observed 17.4% with foreground and pointer outside Cairn in six samples. A controlled fresh-window run with both outside in all six samples read 0.4%.
- why: Those two observable conditions alone were insufficient to reproduce the breach. The original log recorded cumulative process CPU after sampling and did not identify the roles or renderer state during the spike.
- fix: Logged per-role CPU deltas and added a post-sample animation snapshot when the existing CPU assertion would fail.
- check: Two budget E2E runs passed under the 2% limit. The controlled unfocused sample measured 0.125 CPU seconds in main and zero in the other roles over 30 seconds.
- evidence: `artifacts/st1/review-budgets.log`, `review-window-and-budgets.log` and `review-unfocused-probe.log`. The original cause remains open.

## ST2.1 — A 503 wait hook saw the second chat request, after the retry runner had already resent

- kind: my-mistake
- rule: When the first provider 503 must trigger discovery, do the lookup inside the retry runner before resending and keep its normal terminal event for accounting.
- applies_to: other: split provider retry and session recovery in Cairn
- packages: @cairn/providers@0.1.0, vitest@5.1.0
- assumed: The session entering provider wait meant Cairn had just received the first 503.
- happened: The B1 proof counted two POSTs to the withdrawn model before the session-level list check. The retry generator had already consumed its own retry budget.
- why: The provider runner yields a terminal failure after bounded retries. The session-level wait is a separate layer.
- fix: The runner checks on the first 503 through the account's discovery callback. A confirmed withdrawal exits with a normal terminal failure, and the loop decides the replacement between steps.
- check: The L1 router proof saw one chat POST and one model-list GET before the replacement question. A separate proof saw one POST to the original and one to the replacement on the same conversation.
- evidence: `packages/core/src/session/l1-router.net.test.ts`, withdrawn and clean-boundary cases.

## ST2.2 — Saving a contract headlessly does not resolve the pending question

- kind: tools
- rule: If Agent.run stops for a contract in headless mode, set the criteria and then run the explicit answer action. Resume alone reaches the same unanswered question.
- applies_to: other: Cairn Agent headless integration tests
- packages: @cairn/core@0.1.0, vitest@5.1.0
- assumed: The criteria op with confirm set would make a later headless resume act as the confirmation.
- happened: The focused proof returned `needs_user` a second time, with the saved criteria already visible in the log.
- why: The criteria operation delivers confirmation to a live waiter. A headless run has returned and has no live waiter to receive it.
- fix: Preserve the headless criteria edit and answer the open call with Agent.run's `answer` action.
- check: `pnpm exec vitest run packages/core/src/session/sp2-contract.net.test.ts --maxWorkers=1 -t 'uses an estimate to add a wait'` passed the selected test, including the observed size and one-file comparison.
- evidence: The ST2 model assistance case in `packages/core/src/session/sp2-contract.net.test.ts`.

## ST2.3 — A running Vitest suite can load an edited test against modules transformed before the edit

- kind: tools
- rule: Freeze the source and test files for the entire Vitest run. If either changes mid-run, discard its aggregate and start a fresh process.
- applies_to: other: Vitest workspace suites that share transformed TypeScript dependencies
- packages: vitest@5.1.0
- assumed: The network test had not started yet, so it would see both the new assertion and the updated event schema.
- happened: The second whole run applied the new assertion for `withdrawn: true` to a user switch event with the older four-field payload.
- why: The active run could reuse an earlier transformed app module while reading the later test file from disk.
- fix: Stopped editing executable source during verification and started a fresh focused process on the finished patch.
- check: The same assertion passed in the focused run of 49 tests with the source and test files held fixed.
- evidence: `artifacts/st2/vitest-final.log` holds the mixed run and the ST2 assertion error.

## ST2.4 — A two-frame wait after a theme switch can still capture the preceding colors

- kind: tools
- rule: Before saving light and dark proof images, assert the document's computed color scheme and capture with Playwright's animations disabled. Open both images.
- applies_to: other: installed Electron screenshots with Playwright and native theme changes
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: Two animation frames after setting native theme and emulated media would be sufficient for a settled capture.
- happened: The first ST2 fallback image named dark still showed a light page. The image named light showed controls in transition.
- fix: Waited for the document's computed color scheme to match and used Playwright screenshot capture with animations disabled.
- check: The installed ST2 spec passed and the reopened light and dark images each showed the matching theme with readable controls.
- evidence: `artifacts/st2/light-fallback-and-estimate.png` and `artifacts/st2/dark-fallback-and-estimate.png`.
## P17.1 — Vite's emitted asset inputs can be relative to the renderer root

- kind: tools
- rule: If a licence report cannot resolve an emitted font path, resolve asset originalFileNames from that Vite environment's configured root before identifying its owner.
- applies_to: vite@8.3.8, electron-vite@6.0.0
- packages: vite@8.3.8, electron-vite@6.0.0, @fontsource-variable/geist-mono@5.3.0
- assumed: The input paths on all Rolldown output records could be resolved from the packaging script's working directory.
- happened: The desktop package stopped with `No package owns ../../../../node_modules/.pnpm/@fontsource-variable+geist-mono@5.3.0/node_modules/@fontsource-variable/geist-mono/files/geist-mono-cyrillic-ext-wght-normal.woff2`.
- why: Chunk module IDs in this build were absolute, while the original emitted font path was relative to the renderer root.
- fix: The inventory plugin resolves each input against the root for its environment before passing it to the packaging script.
- check: The same build then resolved all the fonts and produced a release SBOM. The SBOM in the successful unsigned build includes all three Fontsource packages.
- evidence: P17 local evidence `package.log` and `package-attempt-3.log`, `resources/distribution/cairn.cdx.json`.

## P17.2 — lazy-val 1.0.5 declares MIT but its npm tarball has no licence file

- kind: tools
- rule: If a release notice builder reports no licence file for lazy-val@1.0.5, keep a version-specific MIT notice with the author's attribution from its published manifest.
- applies_to: lazy-val@1.0.5
- packages: electron-updater@6.8.11, lazy-val@1.0.5
- assumed: Every npm runtime dependency with a declared licence shipped its text in the installed package.
- happened: Packaging stopped with `No bundled licence text for lazy-val@1.0.5`. The installed package contained `out`, `package.json` and `readme.md`.
- fix: Bundled the MIT notice attributed to the author in the exact package manifest. Other packages still require their own text.
- check: The release package finished with the versioned lazy-val entry in the packaged notices.
- evidence: P17 local evidence `package-attempt-2.log` and `package-attempt-3.log`, `resources/distribution/THIRD-PARTY-NOTICES.txt`.

## P17.3 — A portable launch needs a readiness signal from the extracted app

- kind: tools
- rule: For a portable NSIS smoke test, launch the wrapper normally, wait for Cairn's first-ping log beside it, then close the app and check the wrapper's exit.
- applies_to: electron-builder@26.18.0, electron@45.3.1
- packages: electron-builder@26.18.0, electron@45.3.1, @playwright/test@1.65.0
- assumed: The installed-app inspector harness could launch the NSIS portable wrapper as if it were Cairn.exe.
- happened: The wrapper test timed out after 30 seconds at “inspector and DevTools endpoints” while waiting for debugger URLs.
- why: The wrapper extracts the archive before starting Cairn as a GUI child. Its startup has a separate readiness path from the installed executable.
- fix: The smoke test waits for the extracted app's first-ping log without debugger flags and uses the process ID in that log to close its window.
- check: The same portable binary created `Cairn Code Data\cairn.db` beside itself, answered the first ping, quit normally and let the NSIS wrapper exit 0.
- evidence: `installed-final.log`, `portable-retest.log` and `portable-main.log` in the P17 local evidence.

## P17.4 — An asynchronous project dialog can open behind a portal-mounted picker

- kind: design
- rule: Before an asynchronous dialog takes focus, dismiss open floating layers and make their exit inert. In a workflow test, wait for the selected folder before opening the next picker.
- applies_to: other: Cairn dialog and picker portals
- packages: react@19.3.1, electron@45.3.1, @playwright/test@1.65.0
- assumed: Making Cairn's app root inert would also prevent its open Mode picker from receiving events.
- happened: The NARSIS P10 runs timed out waiting to click `mode-option-bypass`. The project-choice handler could not click “Yes, keep lessons” because the Mode portal's “Asks before every edit and every command” subtree intercepted the pointer.
- why: The folder check completes asynchronously and can open the dialog after the Mode picker mounts. Both use portals in `document.body`. The picker sits above the modal scrim and outside the inert app root.
- fix: Opening a dialog dismisses floating layers before giving it focus. A closing floating panel is inert. The P10 helper observes the chosen folder before clicking Mode.
- check: A local test held the folder response until Mode was open. The old build kept the picker visible. The fixed build closed it, focused the approved default, accepted a normal pointer click and let Mode open again afterward.
- evidence: `artifacts/p17/narsis-followup-repro.log`, `artifacts/p17/narsis-followup-quick.log` and the NARSIS `2026-11-25T11-25-35/repeat/run-1.log`.

## P18.1 — Saving a criterion without its assigned ID gives it a new ID on the next submission

- kind: my-mistake
- rule: When confirming a previously saved criteria list in a headless proof, use the saved IDs from the session view.
- applies_to: other: Cairn session criteria
- packages: @cairn/core (workspace), vitest@5.1.0
- assumed: Reposting an unchanged list with one new criterion would carry forward the ID assigned on the first save.
- happened: The fixture expected `c3` and received `c4` when it saved and confirmed the same new line twice.
- why: An absent ID requests a new criterion. The UI rebuilds its drafts with the IDs returned by the core after a save.
- fix: Model the UI round trip in the regression and assert that saving while a question is open leaves it waiting.
- check: The focused core and IPC run passed 110 of 110 tests, including the save, edit and confirm regression.
- evidence: `artifacts/p18/focused-core.log`

## P18.2 — A frame callback missed composer focus while a modal was releasing the inert app root

- kind: not-in-docs
- rule: When returning focus to a draft after an asynchronous modal closes, focus from the committed draft's effect.
- applies_to: react@19, other: Cairn dialog and composer
- packages: react@19.3.1, electron@45.3.1, @playwright/test@1.65.0
- assumed: Scheduling focus on the next animation frame after setting the folder would run after the modal cleanup.
- happened: Playwright reported `Expected: focused` and `Received: inactive`. The textarea was the same DOM node and still held both lines of the draft.
- why: The focus callback could run before the closing modal's React effect removed the root's inert attribute.
- fix: Record the focus request when showing a draft. Focus in the effect for the committed draft after modal cleanup.
- check: The packaged regression observed the same textarea, preserved multiline text and focus after the folder question closed.
- evidence: `artifacts/p18/draft-focus-before.md` and `artifacts/p18/draft-repeat.log`

## P18.3 — A command metadata test can pass without the command running

- kind: my-mistake
- rule: When a gate precedes the operation under test, make the fixture pass the gate and assert that operation's own result.
- applies_to: other: Cairn command timing tests
- packages: @cairn/core (workspace), vitest@5.1.0
- assumed: The old timing failure and disabled-timing cases each reached `run_command` under the new gate.
- happened: The timing row expected `1555` ms and received `undefined`. The disabled-timing test still passed because a refusal also had no timing text.
- why: The fake provider tried the command before it had set the new task's criteria.
- fix: Submit criteria first. Locate the disabled-timing result by the command's call ID and assert that the command succeeded.
- check: The full run found one failure across 96 files. The two affected contract and timing files passed all 24 tests after the fixture correction.
- evidence: `artifacts/p18/full-unit.log` and `artifacts/p18/late-focused-unit.log`

## P18.4 — A forward-slash executable override hid the live app from a Windows process check

- kind: tools
- rule: Normalize the executable override to an absolute native path before comparing it with `Get-Process`'s `Path`.
- applies_to: other: Windows Playwright process probes
- packages: @playwright/test@1.65.0, electron@45.3.1
- assumed: A path Windows accepts for process creation would also match the string in the process inventory.
- happened: The release app logged its first ping, while the early process count assertion returned `Expected: >= 3`, `Received: 0`.
- why: Windows accepted the forward-slash path at startup and returned a backslash path from `Get-Process`.
- fix: Resolve the executable path once in the shared Playwright paths module.
- check: The same forward-slash override returned live process counts and passed the first-ping and zero-outbound checks.
- evidence: `artifacts/p18/release-smoke-before.log`, `artifacts/p18/release-smoke.log` and `artifacts/p18/release-smoke-metrics.json`

## P19.1 — A fake provider can repeat a task reply as the Learning mode explanation

- kind: my-mistake
- rule: With Learning mode on, script distinct task and explanation replies. Scope content checks to the corresponding transcript row.
- applies_to: other: Cairn scripted review tasks with Learning mode
- packages: @cairn/providers (workspace), @playwright/test@1.65.0
- assumed: One scripted written reply would produce one transcript row with that content.
- happened: `strict mode violation` reported two paragraphs with the same Persian reply after the real check and proof passed.
- why: Learning mode asks for an additional explanation. The fake defaults to repeating its final turn after the script runs out.
- fix: Script a separate explanation and assert markup inside the completed task reply outside the learning row.
- check: The focused rebuilt walkthrough reached Changes after checking one RTL task paragraph, its LTR inline code, and its RTL table.
- evidence: `tests/e2e/p19.spec.ts` and `artifacts/p19/screens/dark-10-persian-transcript.png`.

## P19.2 — A CSS reduced-motion rule leaves explicit smooth scrolling in JavaScript

- kind: my-mistake
- rule: When navigation passes `behavior: "smooth"` to `scrollIntoView`, check reduced motion at the call site and use `"instant"` for that preference.
- applies_to: other: Chromium settings navigation
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: The app-wide reduced-motion CSS rule (`scroll-behavior: auto`) also controlled the Settings section buttons.
- happened: The Settings click handler still explicitly requested smooth scrolling for every user.
- why: The API's `behavior` argument selects the scroll behavior. The computed CSS behavior is used for `auto`.
- fix: Keep smooth navigation for ordinary motion and use an immediate jump when the preference is reduced.
- check: In the installed P19 walkthrough, a Settings nav click moved the scroller before returning under reduced motion. The same run checked Help's 220 ms regular entrance and 1 ms reduced entrance.
- evidence: `tests/e2e/p19.spec.ts` and `artifacts/p19/installed-focused.log`.

## P19.3 — A passing 10,000-file fixture can still fail while Windows deletes it

- kind: tools
- rule: If the test body passes and its filesystem cleanup times out, repeat the whole suite without Windows packaging alongside it before changing the hook timeout.
- applies_to: other: large temporary filesystem fixtures on the shared Windows build laptop
- packages: vitest@5.1.0, electron-builder@26.18.0
- assumed: Windows compression and the full unit suite could overlap without affecting the temporary-file fixture.
- happened: `Hook timed out in 10000ms.` pointed to `afterAll(() => rmSync(...))` in `measure.test.ts`. The run reported 994 passing tests and one failed file. A CPU snapshot while both jobs were active showed 100%.
- why: The failure occurred in fixture teardown. CPU and filesystem contention are consistent with the evidence. The repeat also used fewer Vitest workers.
- fix: Finish packaging before running the suite again and cap Vitest at four workers for the rerun.
- check: The full rerun passed 92 files and all 994 enabled tests. The cleanup hook and its timeout were unchanged.
- evidence: `artifacts/p19/full-unit.log` and `artifacts/p19/full-unit-serial.log`.

## P19.4 — Successive dialogs can share the DOM during an exit animation

- kind: tools
- rule: If an inert exit dialog still matches a Playwright role query, intersect the dialog's role and name with its open state. Give each form instance unique label and field IDs.
- applies_to: other: animated dialogs with an inert exit
- packages: react@19.3.1, electron@45.3.1, @playwright/test@1.65.0
- assumed: A dialog test ID picked out the single lesson draft the person could read and edit.
- happened: The second open on NARSIS reported `getByTestId('draft-dialog') resolved to 2 elements`. An inert closing portal and an open portal also both matched `getByRole('dialog')` in the fourth local repetition. Both original forms used `draft-title`.
- why: Exit presence keeps the previous portal and its dialog role in the DOM briefly. HTML IDs must be unique across both portals.
- fix: Intersect the named dialog with its explicit open state, find the title by its label, and generate a field ID prefix per draft with React `useId`.
- check: The strengthened test failed on the old installed build because both title IDs were `draft-title`. With the fix, five focused installed repetitions and all nine related tests passed.
- evidence: The NARSIS log and `artifacts/p19/draft-before.log`, `artifacts/p19/draft-role-only-error.md`.

## P19.5 — An expired-registration message can mean a built-in OAuth client has not shipped

- kind: not-in-docs
- rule: If UpFork says the first-party Cairn OAuth app is unknown, check whether the running API includes U1 before looking for an expired registration.
- applies_to: other: UpFork first-party OAuth clients
- packages: UpFork API U1 (`18e972a`)
- assumed: The consent page's expired-registration hint indicated a missing or expired database row.
- happened: On 2026-11-26 the signed-out production authorization page returned HTTP 200 with `UpFork doesn't know this app: its registration may have expired. Start connecting again from the app.` for `client_id=cairn`.
- why: The message is the generic result of a failed client lookup. U1 resolves Cairn in `OAuthClients.FindAsync` before the database lookup. Migration `0096_cairn_api.sql` adds Cairn API data and creates no OAuth client registration.
- fix: Trace the running API back to the U1 code. The last recorded production build `d1de19c` predates that feature in Git ancestry.
- check: A public GET with a synthetic challenge returned the message. `git merge-base --is-ancestor 18e972a d1de19c` returned 1. `git branch -a --contains 18e972a` listed `feat/next` and `origin/feat/next`.
- evidence: The public `/oauth/authorize` response, Git history, `OAuthClients.cs`, `CairnClient.cs`, and `0096_cairn_api.sql`.

## P19.6 — A temporary NSIS install directory does not isolate running Cairn processes

- kind: tools
- rule: Before running the silent Cairn installer tests on a shared desktop, check for existing Cairn.exe processes and use the unpacked test build if one is active.
- applies_to: electron-builder@26.18.0
- packages: electron-builder@26.18.0
- assumed: NSIS `/D` and separate test profiles kept the install from interacting with open Cairn processes.
- happened: The silent test installer printed five existing `Cairn.exe` PIDs before Playwright started. Those processes were gone by the next process check.
- why: electron-builder's NSIS `CHECK_APP_RUNNING` macro filters by executable name. The silent default accepts the stop prompt without checking which install directory owns the process.
- fix: Check for a running copy before invoking the installer. The existing `CAIRN_E2E_EXE` option exercises the built application without invoking NSIS.
- check: The install's first log lines show the existing PIDs, and `allowOnlyOneInstallerInstance.nsh` shows the name-based match and silent `IDOK`.
- evidence: `artifacts/p19/windows-signin-e2e.log` and electron-builder's NSIS template.
## P19.7 — A reasoning-only retry can leave the old Thinking row active

- kind: my-mistake
- rule: Abandon an attempt when either visible reasoning or answer text was emitted before a stream restart.
- applies_to: other: Cairn's streaming attempt lifecycle
- packages: @cairn/core, @cairn/desktop
- assumed: The answer buffer told us whether the attempt had shown anything.
- happened: A reasoning-only stream ended, retried with a new message ID, and left the first Thinking row active.
- why: Reasoning used a separate buffer. The reset path checked answer text alone, so it omitted the old attempt's abandonment event.
- fix: Track emitted reasoning in the core. End the current Thinking row on retry, completion or turn end in the renderer, including when replaying older logs.
- check: Focused fake-router and timeline regressions passed. The first attempt contains only Thinking, its abandonment refers to its original message ID, and the retry notice remains.
- evidence: `packages/core/src/session/agent.net.test.ts` and `apps/desktop/src/renderer/src/lib/timeline.test.ts`.
- snippet: `if (shown || showedThinking) writeAbandoned(messageId)`.

## P19.8 — An MCP connection can be healthy while its tools are unavailable to a session

- kind: design
- rule: When reporting MCP access, use Cairn's connection state, effective permission and actual request tool definitions together.
- applies_to: other: Cairn's MCP client
- packages: @modelcontextprotocol/client@2.4.0, @cairn/core
- assumed: A connected server in Settings was enough for the model to identify its MCP access.
- happened: The model searched for `.mcp.json`, which cannot report Cairn-managed connections, project switches or model tool exposure.
- why: Discovery and exposure were separate paths. The model saw the final definitions without the reasons some tools were absent.
- fix: Supply a local status summary and refresh discovery on account changes. Enforce project and model restrictions again when an unavailable tool name is called.
- check: A fake MCP server received an allowed call in an existing session. The same session reported two connected servers with zero exposed tools after project and tool restrictions changed.
- evidence: `packages/core/src/upfork/p9-upfork.net.test.ts`.
- snippet: `available = listed.filter(tool => exposed.has(tool.name))`.

## P19.9 — The shell's command inventory cannot report desktop orchestration access

- kind: design
- rule: Answer orchestration capability questions from the active model passport, settings and worker eligibility. Keep the architecture write guard independent of the questionnaire.
- applies_to: other: Cairn's orchestration and architecture gates
- packages: @cairn/core, @cairn/tools
- assumed: The model could infer why orchestra tools were missing and stop after a local shell check.
- happened: A capability question in an empty project led to the architecture questionnaire. The exact abbreviated command from the report, `Get-Command cairn*`, was already classified read-only in the existing policy.
- why: The tool list omitted the eligibility reason. The architecture gate opened the questionnaire on a refused write regardless of the person's request.
- fix: Inject the real desktop status for capability questions. Refuse writes without opening the questionnaire for an informational request and use the existing read-only classifier.
- check: The Windows fake-provider regression let the classifier-proven command start, refused `npm init -y`, recorded no questionnaire event, and reported the fast-tier restriction to the model.
- evidence: `packages/core/src/architecture/architecture.net.test.ts`.
- snippet: `if (gated && informational) return refuseWithoutQuestionnaire()`.

## P19.10 — A renderer can show Copy while Chromium rejects the clipboard write

- kind: tools
- rule: In a hardened Electron window, keep browser clipboard permissions denied and use a trusted, focused main-frame IPC endpoint for explicit text copies.
- applies_to: electron@45.3.1
- packages: electron@45.3.1
- assumed: The existing `navigator.clipboard.writeText` convenience function would work for a button clicked in the conversation.
- happened: The packaged Playwright test clicked Copy on the user's message. The system clipboard still read an empty string.
- why: Cairn rejects page permission requests, including clipboard requests. The renderer's existing copy code could not write through that policy.
- fix: Add a bounded, write-only text call in preload and main. Require the trusted, focused app frame and keep the browser permission policy.
- check: The unpacked Windows test passed. Both copy buttons delivered the exact text to the instrumented Electron clipboard API.
- evidence: `tests/e2e/manual-review-fixes.spec.ts`.
- snippet: `if (trustedMainFrame && focused) clipboard.writeText(checkedText)`.

## P19.11 — Base64 screenshot bytes can exhaust a model budget before a request is sent

- kind: my-mistake
- rule: Estimate vision input by a visual allowance per image. Base64 transport length is independent of the provider's visual token count.
- applies_to: other: Cairn's provider request budgeting
- packages: @cairn/core
- assumed: Counting the serialized provider request was an adequate approximation for all parts.
- happened: The estimate treated two MiB of encoded screenshot data as roughly half a million ASCII text tokens.
- why: The estimator counted image transport bytes alongside text. A vision model receives image tiles or patches.
- fix: Size text as before, remove image bytes from the estimate, and count a separate approximate allowance per image.
- check: The focused test measured the same request estimate for the tiny PNG and a two-MiB encoded body with one image part.
- evidence: `packages/core/src/session/agent.net.test.ts` and `packages/core/src/context/tokens.ts`.
- snippet: `return textEstimate + images * 4096`.

## P19.12 — Unrelated capability guidance can overflow a compacted request

- kind: my-mistake
- rule: Put task-specific capability guidance in the relevant request layer. Keep the fixed prompt within the established minimum supported context.
- applies_to: other: Cairn's context budget and prompt layers
- packages: @cairn/core
- assumed: A few instructions about Git provenance and attachments would fit in the shared system prompt.
- happened: The 60-turn proof stopped at turn 3 with an estimated 3,109 tokens after compaction against a 3,000-token budget.
- why: Unconditional instructions raised the fixed cost and affected the room and timing for compaction, including sessions with neither feature.
- fix: Add Git instructions after a Git question or tool call, and attachment safety instructions when the session carries attachments.
- check: The same proof completed all 60 turns and 120 requests with both pins present. The largest estimate was 2,718 tokens and the fake's largest reported input was 2,811.
- evidence: `artifacts/p19/manual-review/vitest.log` and `focused-final.log`.
- snippet: `if (usedGit || questionAboutGit) layers.slow.push(gitProvenance)`.

## P19.13 — A greeting no longer exercises a blocked UpFork preflight

- kind: my-mistake
- rule: When a feature gates a network call by task intent, use an eligible task in the version of the test that expects its network failure.
- applies_to: other: Cairn's automatic lessons and packaged sign-in recovery test
- packages: @cairn/core, @playwright/test@1.65.0
- assumed: The signed-in recovery test could still send `Say hello.` and observe an unreachable UpFork notice.
- happened: After recovering sign-in and reopening while blocked, the personal-key reply rendered but the unreachable notice did not appear.
- why: The approved lesson filter skips automatic preflight for conversational prompts. The test never attempted the call whose failure it asserted.
- fix: Give the reopened session a concrete TypeScript task. Require a fresh authorization URL for the retry and keep the HTTP, account, unreachable and personal-key assertions.
- check: The old fixture failed locally on the 090aba9 package. The corrected case passed against the same executable with the unreachable selector and timeout unchanged.
- evidence: `artifacts/p19/independent-follow-up/before.log` and `repeat-five.log`.
- snippet: `newSession(app, page, project(), "Debug the TypeScript export in src/values.ts.")`.

## P19.14 — A renderer sandbox test can fail on an outdated bridge allowlist

- kind: my-mistake
- rule: When you add a named preload capability, update the packaged test's exact allowlist and preserve the independent checks for Node globals.
- applies_to: electron@45.3.1
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: The renderer sandbox proof would still pass after adding a trusted-frame clipboard write.
- happened: The `process` assertion passed. The next assertion showed one additional key, `writeClipboardText`.
- why: The packaged proof owns a separate, exhaustive inventory of the only permitted bridge surface.
- fix: Add the single write-only clipboard method to that fixed inventory and assert it is a function.
- check: The old exact inventory failed on 090aba9. The amended proof passed on the same package with the exact equality and the `process` assertion intact.
- evidence: `artifacts/p19/independent-follow-up/before.log` and `repeat-five.log`.
- snippet: `expect(Object.keys(bridge).sort()).toEqual([...allowedKeys, "writeClipboardText"])`.

## P19.15 — pnpm --offline fails with ERR_PNPM_NO_OFFLINE_META when LOCALAPPDATA is missing from a child's environment
- kind: not-in-docs
- rule: If `pnpm install --offline` fails with ERR_PNPM_NO_OFFLINE_META naming `%USERPROFILE%\.pnpm-cache`, check the child gets LOCALAPPDATA: without it pnpm looks for its cache there.
- applies_to: pnpm@>=11 on Windows; other: any allowlisted child environment
- packages: pnpm@12.8.1
- assumed: An allowlist of PATH, TEMP, USERPROFILE and the system folders was enough for package managers.
- happened: `Failed to resolve next@16.4.3 in package mirror "C:\Users\RAMIN\.pnpm-cache\v11/metadata\https%3A+registry.npmjs.org\next.jsonl"`; that folder did not exist. The same test passed when Vitest was started from a shell that had LOCALAPPDATA.
- why: run_command's INHERITED_ENV had no APPDATA, LOCALAPPDATA or ProgramData; pnpm falls back to a home-folder cache.
- fix: Inherit Windows' per-user and program folder variables (no secrets) in childEnvironment.
- check: `pnpm exec vitest run packages/tools/src/run-command-env.test.ts` passes; `$env:LOCALAPPDATA` was empty inside Cairn's own commands before the fix.
- evidence: artifacts/p19-followup-vitest.log
- snippet: ```ts
export const INHERITED_ENV = [..., "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", ...];
```

## P19.16 — A thinking-only reply cut at max_tokens looks like "the model is done" to a loop that checks for tool calls
- kind: my-mistake
- rule: If a worker ends its turn having written nothing, check the last reply's stop reason: `max_tokens` with only thinking means the budget ran out, not that it finished. Ask again and say to be brief.
- applies_to: other: any agent loop over Anthropic Messages or Chat Completions with extended thinking
- packages: none (Cairn's own loop)
- assumed: A completed reply without a tool call is the model's final answer.
- happened: Two orchestra workers' last replies had `stopReason: max_tokens`, content `[{type: thinking, text: ""}]`; the loop wrote `turn.ended` reason `stop` and ran the checks on an unchanged tree.
- why: The loop branched on "no tool calls" alone and never looked at the stop reason.
- fix: Abandon such a reply, ask again with a note to think briefly and write large files in parts; stop after three cuts.
- check: `pnpm exec vitest run packages/core/src/session/output-limit.net.test.ts` passes 2/2.
- evidence: the two sessions' events in the person's cairn.db, read with permission (PROGRESS, P19 follow-up).
- snippet: ```ts
if (last.kind === "assistant" && toolCalls(last).length === 0 && last.stopReason === "max_tokens") { /* abandon, ask again */ }
```

## P19.17 — Personal-model chat adds usage rows to a shared test workspace

- kind: tools
- rule: Give each provider test that creates chat usage its own workspace when another test asserts workspace-wide usage totals.
- applies_to: other: Cairn provider integration tests
- packages: vitest@5.1.0
- assumed: Closing the core after the labeled-model test would isolate the next test.
- happened: AssertionError: expected 6 to be 4. The next test counted both synthetic chats in its month-wide query.
- why: Both cores opened the same on-disk workspace database.
- fix: Open a unique temporary workspace for the labeled-model test and let suite teardown remove it.
- check: The four focused model suites passed all 21 tests with the isolated workspace.
- evidence: `packages/core/src/providers.net.test.ts`, labeled personal model regression.
- snippet: `const modelDir = mkdtempSync(join(dir, "labeled-"));`

## R1.1 — A reference gray can miss AA on muted and diff surfaces

- kind: design
- rule: After changing a muted text token, check the rendered combinations on all surfaces that use it, including selected rows and line numbers on tinted diffs.
- applies_to: other: Cairn shared theme across its native desktop frame and renderer
- packages: electron@45.3.1, tailwindcss@4.3.5, @playwright/test@1.65.0
- assumed: #6b7280 would work as the shared light-mode muted foreground because it read well on white.
- happened: The packaged theme measured 4.23–4.44:1 on some muted and tinted rows, below AA.
- why: The contrast depends on the composited surface behind each text element, including the selected sidebar row and layered diff tints.
- fix: Darken the shared foreground to #606875 and keep the Electron caption symbols in step.
- check: The rendered contrast spec measures frame and gallery text in both themes.
- evidence: Initial failures in local artifacts/phase1-focused.log.
- snippet: `--muted-foreground: #606875;`

## R1.2 — At 125% scaling, DOM boxes and integer viewport APIs use different precision

- kind: tools
- rule: When proving that a drawer fills a container, compare their rendered DOM edges in the same coordinate system.
- applies_to: other: Chromium/Electron geometry assertions on Windows with display scaling
- packages: electron@45.3.1, @playwright/test@1.65.0
- assumed: The width of a full-width drawer's DOM box equals the value of innerWidth.
- happened: The drawer measured 1281.5999755859375 CSS px and innerWidth rounded to 1282, so a strict cross-API comparison failed.
- why: getBoundingClientRect reports fractional CSS pixels and innerWidth reports an integer.
- fix: Compare corresponding left and right DOM edges of the drawer and its actual workspace parent.
- check: The desktop menu and Session details spec asserts zero gap on each edge.
- evidence: Initial failures in local artifacts/phase1-focused.log.
- snippet: `expect({ left: rect.left - parent.left, right: parent.right - rect.right }).toEqual({ left: 0, right: 0 });`

## R3.1 — A small system prompt addition can stop pinned conversations

- kind: design
- rule: When adding an always-on prompt instruction, keep its token cost in budget and rerun the long context proof with pinned items.
- applies_to: other: Cairn request assembly and context compaction
- packages: no dependency change
- assumed: The new copy-ready fence instruction would fit in the existing system prompt budget.
- happened: The 3,000-token proof stopped at turn 3 because the request still needed about 3,031 tokens after compaction.
- why: The stable system instructions contribute to every request and remain present when history is compacted.
- fix: Combine the copy-ready fence instruction with the existing completion guidance in one concise line.
- check: The unchanged 60-turn focused proof passed with 120 requests, an estimated maximum of 2,723 tokens and both pinned items retained.
- evidence: artifacts/cairn-redesign-phase3-final.log records the failure.

## Sarvam v2 — A listed model can still require Provisioned Throughput

- kind: design
- rule: Use the account's chat response to establish access. Match the full entitlement error with or without the documented help suffix.
- applies_to: Sarvam v2 Chat Completions, model discovery and worker selection
- packages: no dependency change
- assumed: Models returned by the list are usable, and the 400 message ends after the organisation sentence.
- happened: Both deepseekv4-pro and kimi-k3.1-pro returned HTTP 400 with the help URL appended. Cairn treated the longer message as a malformed request.
- why: A model listing describes offers. Provisioned Throughput depends on the organisation, and the exact comparison accepted only the shorter message.
- fix: Recognize the two exact messages, report the entitlement failure once and exclude unverified or denied models from automatic choices. Clear access evidence when replacing the key.
- check: The provider and session tests cover both messages, near misses, a single failed call, explicit switching and a later successful request.
- evidence: The owner's v2 checks on 2026-12-30 and the offline fixtures in units.test.ts and agent.net.test.ts.

## Sarvam v2 — Tool turns need their original model's trace

- kind: design
- rule: Preserve the trace on the assistant tool call when replaying that turn to its original model. Keep tool IDs and results paired.
- applies_to: Sarvam v2 workers and resumed sessions
- packages: no dependency change
- assumed: The generic OpenAI-compatible request and the saved model metadata were sufficient for all tool turns.
- happened: Saved conservative passports used max_tokens and the context builder discarded plain reasoning before the next call.
- why: The adapter recognized reasoning_content on input, but only structured reasoning_details reached a later request.
- fix: Apply the v2 policy on discovery and on saved rows. Use max_completion_tokens, serial tools and usage reporting. Replay reasoning_content only with tool calls from the same model row.
- check: The streamed fixture and the worker test cover the tool result, restart and switch to a different model.
- evidence: The owner's nine model checks on 2026-12-30 and the scripted worker in p14-orchestra.net.test.ts.

## Context budgets — count the actual request

- kind: design
- rule: Budget the rendered card and fixed prompt together with the tool schemas and pinned history.
- applies_to: Cairn session assembly and memory
- packages: no dependency change
- assumed: The card selection and renderer used the same limits, and the session catalog was harmless context.
- happened: The card reached 2,061 characters against 2,000. Session choices exposed unrelated project IDs. The replay stopped before asking its question and a 3,000-token session stopped on turn two.
- why: The unknown tier used different line lengths. The catalog sent IDs alongside names. Fixed instructions and repeated tool descriptions consumed the space needed for history.
- fix: Share card formatting, list project names, answer informational questions from the supplied status and use compact instructions at budgets up to 4,000 tokens. Keep custom policies and input schemas intact.
- check: The 92-event replay matched. All 120 calls fit with both pins retained and a largest estimate of 2,696 tokens. All four card ceilings held.
- evidence: Serial Vitest run on 2026-12-31. Reading each term's ULIDs as one SQLite value also reduced row allocation. The 10,000-memory proof measured a 5.99 ms median and 10.87 ms maximum.

## Integration checks — wait for the actual operation

- kind: tools
- rule: Match the request target, distinguish process failures from missing data and wait for active checks before removing their working directory.
- applies_to: Cairn worker recovery, worktrees and P8 verification on Windows
- packages: vitest@5.1.0
- assumed: A worker name anywhere in a body meant the worker had started. A failed HEAD read meant an empty branch. A timed-out test had finished its subprocesses.
- happened: The cut sometimes landed before the worker request. A committed fixture reported no commit. Three check rounds exceeded 20 seconds and cleanup raised EBUSY.
- why: The leader lists worker names. The probe collapsed different Git failures into one message. Vitest timeout does not cancel the agent. The original Git process error was unavailable.
- fix: Match the parsed model field, confirm failed HEAD reads once, and cancel and await pending checks before cleanup. Use the real-process fixture timeout for the multi-round proof.
- check: The interruption produced three requests and one write. Both Git probe cases and all P8 assertions passed.
- evidence: pnpm test --reporter=default --maxWorkers=1 passed 1,209 tests with 16 existing opt-in skips and zero failures.

## TC.1 — A length stop can contain a valid-looking tool call and a visible answer

- kind: my-mistake
- rule: Check the stop reason before dispatch. Keep visible text and discard all calls in a length-limited batch, even if one parses.
- applies_to: other: Cairn agent and worker, OpenAI-compatible streaming
- packages: vitest@5.1.0
- assumed: A tool call among the parts meant the provider had finished the call.
- happened: The fake sent a valid echo beside a cut JSON argument with finish_reason length. The old guard only handled replies with zero calls.
- why: JSON validity describes one argument. It cannot prove the provider finished a batch.
- fix: Project limited replies to text before assigning tool IDs. Derive the continuation and no-progress guard from the log.
- check: output-limit.net.test.ts passed 12 tests. The truncated batch produced zero requests. Only the fresh complete call ran. Five Persian fragments survived replay.
- evidence: Scripted loopback tests on 2026-12-31. A separate worker replay joined the same five-part pattern.

## TC.2 — A stream restart needs a fresh context budget

- kind: design
- rule: After partial text on a restart-only model, return to the session loop to account for the attempt and rebuild the next request.
- applies_to: other: Cairn providers and context manager
- packages: vitest@5.1.0
- assumed: A plain retry of the original request would preserve the visible answer.
- happened: The old restart path removed the partial row. Adding a continuation consumes context that was absent from the original request.
- why: The provider runner owns retries and the session loop owns compaction, tool results and context accounting.
- fix: Hand the retry back after the provider delay. Save the visible fragment and rebuild the next request from the log.
- check: The dropped stream resumed in Persian with a single echo execution. An oversized request stopped before dispatch. The smaller request included its calculated token allowance.
- evidence: output-limit.net.test.ts passed 12 tests. The near-window fixture first measured 10,780 input tokens against 10,569 available.

## TC.3 — A JSON parse error alone cannot identify a classifier output limit

- kind: my-mistake
- rule: Check the classifier finish reason and empty text before parsing. Report malformed JSON without including the source or reply in logs.
- applies_to: other: Cairn memory classifier
- packages: vitest@5.1.0
- assumed: A completed provider event always carried a full JSON array.
- happened: Both empty text and an unfinished array can reach JSON.parse with Unexpected end of JSON input. A length stop can also contain syntactically valid JSON.
- why: The classifier used an independent 1,000-token ceiling and parsed every completed event.
- fix: Reject cut, empty and malformed replies separately. Keep the queue's schema validation and bounded retries.
- check: The loopback classifier rejected a length-limited array, empty text and an unfinished array, then accepted a complete array.
- evidence: output-limit.net.test.ts, 2026-12-31.

## TC.4 — A closing brace can earn another continuation window

- kind: bug
- rule: Use the same visible fragment comparison for the stalled-cut guard and the step budget.
- applies_to: other: Cairn session continuation
- packages: vitest@5.1.0
- assumed: A fragment needed a letter or digit to show progress.
- happened: A closing brace and a standalone emoji both failed that check. A model could stop mid-answer even while adding new symbols.
- why: Both guards tested Unicode letters and numbers independently.
- fix: Ignore whitespace, control and format characters and default-ignorable code points in the comparison key only. Keep the exact text for storage and replay. Remember prior keys so padding cannot keep a loop alive.
- check: Thirty distinct symbols earned step 31. Repeated braces, padded emoji and invisible controls stopped. A repeated tool call was denied after the symbol sequence.
- evidence: output-limit.net.test.ts, 23 passing tests on 2026-12-31.

## SC.1 — A native session request and a worker request have different eligibility

- kind: bug
- rule: Check the actual provider body for the tools and the instructions together. Use the session tools for a direct request before setting project criteria.
- applies_to: other: Cairn 0.1.17, independent sessions and Sarvam v2
- packages: vitest@5.1.0
- assumed: The missing session came from a tier check in the independent session gate.
- happened: On e11a81c the tier check was in the orchestra gate. The reported GLM turn selected criteria and supplied a string estimate. The independent session tool was never called.
- why: Both operations shared a status paragraph. A project with confirmed checks also exposed criteria.
- fix: Put the explicit first action and approval rule under Independent sessions. Put the worker restriction under Internal task splitting.
- check: The loopback GLM body for fast and unknown includes criteria and all three session tools. The scripted start_session waits for approval, opens Second with DeepSeek and returns the reply.
- evidence: p14-orchestra.net.test.ts, Sarvam GLM cases. The actual model's tool choice still needs live verification.

## SC.2 — A queued message can be longer than its delivery event

- kind: bug
- rule: Keep queue removal atomic with complete delivery. Respect the per-event ID limit and the maximum size of one queue message.
- applies_to: other: Cairn 0.1.17 queue
- packages: vitest@5.1.0
- assumed: Merging the queue into a single note preserves the text.
- happened: The input accepts 1,000,000 characters. The earlier loop sliced the merged note at 200,000 and removed every message. The event accepts only 64 IDs.
- why: The queue and delivery schemas used different limits.
- fix: Batch at message boundaries, allow a full single message plus the note header and preserve a full task list.
- check: A batch of 65 messages including a 200,000-character prefix and a final marker produced two delivery events with 64 and 1 IDs. The marker survived and the legacy held entry started a later turn.
- evidence: q1-ask.net.test.ts, held queue replay.
