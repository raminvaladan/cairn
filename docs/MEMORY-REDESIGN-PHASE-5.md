# Cairn Memory Redesign Phase 5 — validated learning and selective UpFork

Branch `codex/cairn-memory-v2`, based on `af8c143`. Local commit only; no push and no Phase 6 work.

## Implementation

- Automatic UpFork preflight/product searches tokenize task descriptions into a fixed app-owned engineering vocabulary. Dependency metadata is selected from a strict public-package allowlist and only plain numeric `major.minor.patch` versions are emitted. Unknown-only context makes no call. Error search maps known error families to fixed generic identifiers; unknown free text stays local.
- The built-in model-facing UpFork MCP tools apply the same safe generalization to `search_lessons` and `search_products`; `get_lesson` forwards only a vetted public lesson number. The person-entered Knowledge page search stays an explicit manual path. User-added MCP tools retain their existing behavior.
- Lesson rating and lesson intake use vetted package/version metadata and a generic `Cairn desktop` model label. Rating feedback remains optional and is sent only after the person reviews the visible note and chooses **Send to UpFork**. A direct lesson draft can still be edited and sent as published from its exact-text preview.
- UpFork lesson text is shown to the model as data with source/trust provenance. A local episode is admitted only after the exact application turn has a matching `lesson.applied`, a helpful rating, and a durable `proof.card` with a completed verdict and green check (`exitCode === 0`, `failed === 0`). It preserves the originating task, action/outcome, check command/result, UpFork lesson identifier/title/page/trust, and applied/proof/rating event IDs. Stable identity is the applied lesson event ID; deduplication is scoped to the lesson memory type. The normal desktop rating IPC writes immediately and carries the application turn ID.
- Encrypted local storage is reused. Memory-off prevents admission; forgetting creates the existing source tombstone, so replay cannot restore the forgotten episode. Offline coverage verifies local recall in the opening request, a `memory.recalled` card, and resumption of an interrupted existing session while UpFork is disconnected.
- Saved drafts are editable from the UpFork account, while Cairn’s sent-lessons API list supplies metadata only. Its publish endpoint takes an ID, so a locally cached earlier snapshot could not verify current remote text. Cairn therefore has no saved-draft publish IPC; **Review and publish on UpFork** opens the account action. Drop/take-off confirmation remains in Cairn. No real UpFork post was made; outbound acceptance used the controlled loopback fixture.

## Verification

| Check | Result | Exact output and exit |
|---|---:|---|
| `pnpm exec vitest run packages/core/src/upfork/p9-upfork.net.test.ts packages/core/src/upfork/p9b-lessons.net.test.ts packages/core/src/memory/filing.test.ts packages/core/src/upfork/upfork.test.ts --reporter=dot` | 4 files, 63 passed, 0 failed | `artifacts/phase5/focused-runtime.log`, `focused-runtime.exit.txt` (0) |
| `pnpm exec vitest run packages/core/src/upfork/p9-upfork.net.test.ts --reporter=dot` | 1 file, 23 passed, 0 failed | `artifacts/phase5/focused-proof-replay.log`, `focused-proof-replay.exit.txt` (0) |
| `CAIRN_E2E_EXE=.../release/test/win-unpacked/Cairn.exe pnpm exec playwright test tests/e2e/p9b.spec.ts -g "the draft dialog's two buttons"` | 1 passed | `artifacts/phase5/desktop-p9b.log`, `desktop-p9b.exit.txt` (0) |
| `CAIRN_E2E_EXE=.../release/test/win-unpacked/Cairn.exe pnpm exec playwright test tests/e2e/p9.spec.ts tests/e2e/p9b.spec.ts -g "a session: the error's lesson|the Sent lessons page"` | 2 passed | `artifacts/phase5/desktop-ui-acceptance.log`, `desktop-ui-acceptance.exit.txt` (0) |
| `CAIRN_PACKAGE_TEST_INSPECTOR=on pnpm exec electron-builder --dir --win --config electron-builder.config.cjs --config.directories.output=release/test` | passed | `artifacts/phase5/desktop-unpacked-build-retry.log`, `desktop-unpacked-build-retry.exit.txt` (0) |
| `pnpm typecheck` | passed | `artifacts/phase5/typecheck.log`, `typecheck.exit.txt` (0) |
| `pnpm lint` | passed | `artifacts/phase5/lint.log`, `lint.exit.txt` (0) |
| `pnpm build` | passed | `artifacts/phase5/build.log`, `build.exit.txt` (0; existing renderer chunk-size advisory) |
| Follow-up focused filing/P9 gate: `pnpm exec vitest run packages/core/src/memory/filing.test.ts packages/core/src/upfork/p9-upfork.net.test.ts packages/core/src/upfork/p9-local-api.net.test.ts packages/core/src/upfork/upfork.test.ts --reporter=dot` | 3 files passed, 1 skipped; 50 passed, 5 skipped | `artifacts/phase5/followup-focused.log`, `followup-focused.exit.txt` (0) |
| Follow-up `pnpm typecheck` | passed | `artifacts/phase5/followup-typecheck.log`, `followup-typecheck.exit.txt` (0) |
| Follow-up `pnpm lint` | passed | `artifacts/phase5/followup-lint.log`, `followup-lint.exit.txt` (0) |

The focused runtime cases inspect the actual loopback MCP request bodies with ordinary customer/private-package canaries, model-directed searches and public lesson-ID scoping; use a sourced lesson on a real Node check that first fails and then passes; rate through the normal recorder; close/reopen SQLite; reject unproved or unrelated green proof; verify stable deduplication; and exercise memory-off, forget/replay, offline recall/open/resume. The follow-up regression verifies that a repeated lesson number takes title, rule, page, and trust only from the exact applied event matched to the rated turn. Its P9 fixture uses TS2307 and asserts that the former fixture-only “widget registry” text is not an approved production signature. The desktop checks use the project’s unpacked inspector executable and isolated profile.

## Independent full-suite and benchmark report

The supervisor independently reran the full suite on final implementation commit `d281aa4` using `pnpm exec vitest run --maxWorkers=1`. It exited 0 with **1,147 tests passed, 16 skipped, and zero failures**, across 112 passed files and four skipped files. The run took 1,109.95 seconds. Evidence is in `artifacts/phase5/supervisor-full-final.log` and `supervisor-full-final.exit.txt`. On the same commit, all 64 independent focused tests passed (`supervisor-focused-final.log`) and `pnpm build` exited 0 with the existing renderer chunk-size advisory (`supervisor-build-final.log`).

The earlier independent full run on `02734c2` recorded 1,145 passes, 16 skips and one failure. Its M1 10,000-record recall benchmark measured 37.79 ms against the 20 ms threshold (`supervisor-full.log`). An isolated baseline run on `af8c143` reproduced the failure at 49.12 ms (`supervisor-benchmark-baseline.log`). The same benchmark passed both in isolation on `d281aa4` (`supervisor-benchmark-final.log`) and in the final full run. The threshold stayed at 20 ms throughout.

The initial Playwright invocation correctly stopped because the installer was absent. The prescribed unpacked test executable was built with `CAIRN_PACKAGE_TEST_INSPECTOR=on` and targeted by `CAIRN_E2E_EXE`; no user installation was replaced. One unpacked build retry was needed because electron-builder could not find `powershell.exe` on the process PATH; adding the Windows PowerShell directory to that process PATH resolved it. The exact failed/retried logs are retained under `artifacts/phase5/`.

## Limits and decisions

- The error signature and topic vocabularies are intentionally conservative. Unknown diagnostics and topics continue locally without an UpFork request; this may omit some useful matches.
- The package allowlist is intentionally small. Private packages, arbitrary package versions, prerelease/build suffixes, URLs, paths, customer identifiers, and provider model labels stay local on automatic/rating paths.
- Cairn does not fetch UpFork’s articles-only `my_lesson_drafts` endpoint because current Cairn OAuth scope is not `articles`. Therefore saved-draft publication stays a clearly labeled UpFork account action. The direct edited draft dialog remains the exact-preview-and-affirmative-choice publication path.
- The direct user-entered Knowledge search and the fields of a draft the person edits and explicitly sends remain broader by design and visible at the point of action. No external publication was exercised.
- No Phase 6 compatibility, isolation, performance, or release work was started. No push was made.

## Workspace boundary

All source and documentation changes are in the dedicated worktree. The original checkout at `5e15398` and its pre-existing untracked paths `tests/e2e/launch-kit.probe.ts` and `tools/` were left untouched. Ignored evidence is under `artifacts/phase5/`.
