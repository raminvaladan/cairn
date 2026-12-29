# Cairn memory redesign Phase 4 — implementation and review

Branch `codex/cairn-memory-v2`, based on `f5efb45`. Local only; no push or Phase 5 work.

## Product and decisions

The Memory page accepts user-authored profile entries, stores their text encrypted in the existing person-memory store, identifies the entry as directly supplied by the user, and supports edit and delete. The profile category control distinguishes standing entries, candidates, temporary context and unclassified legacy entries. Candidates and temporary entries are excluded from automatic recall. Existing unclassified entries retain earlier behavior; categorization does not manufacture an inferred profile from project classifier proposals. A directly entered profile has its creation timestamp and user-provided provenance, but has no originating conversation event.

The project section exposes work and source controls. A project's sharing switch enables its name and bounded work metadata across projects. Each decision or artifact requires its own separate opt-in, and both switches and both projects' memory settings are checked again by the app when a source is opened. Both levels default to private. Project work displays statuses derived from durable step completion, attempts, and waiting events. Interrupted attempts are shown as blocked. It does not infer a new execution state or advance a step.

A bounded structured `memory_data` activity brief is added on the first model step of a fresh or opened session, including source IDs, project/work identity, revision and available event and record times. Lower-tier requests receive shorter excerpts. Later tool-loop requests and ordinary later turns do not receive another opening brief. The Session activity inspector shows currently permitted sources and any still-permitted IDs chosen by warm-up; it is a current view, not a historical snapshot of what was sent.

Warm-up defaults off. The Memory page explains that enabling it can send a model request before typing. The desktop opens a tool-free, bounded request for the selected model and scope; it can only select existing source event IDs. Warm-up is keyed to the opening, rechecks activity, model, project, time and authorization revisions, and discards late, failed or revoked results. An instant first message takes the normal path without waiting. Greeting-only messages, including `سلام عزیزم`, cannot execute work; a greeting with a real request follows normal permissions. The model may suggest next steps from sourced data but warm-up never invokes tools or executes work.

## Verification

The independent full serial rerun on implementation commit `2fd6d1a` passed with `pnpm exec vitest run --maxWorkers=1`. Vitest reported 1,139 passed, 16 skipped, and zero failures across 112 passed files and four skipped files. It took 807.82 seconds. Exact evidence is in `artifacts/phase4/supervisor-full-retry.log` and `supervisor-full-retry.exit.txt`.

The earlier independent run on the same commit reported 1,136 passes, 16 skips, and three failures in the worktree, closed-path command, and battery-check suites (`supervisor-full-exact.log`). One failure captured a Windows PowerShell console-pipe termination. All 31 tests across those three files passed on an unchanged isolated rerun (`supervisor-compat-retry.log`), then passed again with the full suite. Before the final implementation, the pre-fix suite reported one memory-card ceiling failure (`full-serial-final.log`). `card-diagnostic.log` captured the empty activity envelope that was then omitted while preserving the original threshold.

The final focused run `focused-final.log` passed eight tests (22 skipped), including the original card ceiling. `phase3-compat.log` passed three worker/resume tests (13 skipped). Both exit codes are zero. The focused tests inspect first model requests under two sharing policies, the tool-free provider request, profile creation/edit/recall, revoked and expired references, warm-up failure, deduplication, instant input, source-ID validation, a low-tier size bound, opening-only behavior, work status and greeting side-effect refusal.

The unpacked Windows test `pnpm exec playwright test tests/e2e/m1.spec.ts` passed independently on the final implementation. It exercises profile creation, editing and deletion, switches, activity inspection and the project-sharing panel. The isolation report found no leftover Cairn processes or ports and no writes to the personal profile. Evidence is in `supervisor-desktop.log` and `supervisor-desktop.exit.txt`. The implementation session's screenshots are in `artifacts/m1/` under `light-phase4-project-sharing.png` and `dark-phase4-project-sharing.png`.

The first `pnpm package:test` failed because the worktree lacked Electron's runtime. UpFork lesson L-6WSN describes this failure. The matching 45.3.1 runtime was copied from the original checkout into ignored worktree `node_modules`; the two executable SHA-256 hashes matched. The test build uses an unpacked inspector executable and does not install over the user's app.

## Reviewer steps and limits

1. Open Memory in a fresh data directory, use **Add to your profile**, edit and delete an entry, and inspect its stated provenance.
2. Expand **Work and sharing** for a project. Toggle project visibility and individual references separately; confirm another project's opening activity changes accordingly. Open a source from the Session activity inspector.
3. Enable warm-up, open a fresh or resumed session with permitted activity, and compare the tool-free warm-up request with the first real request. Turn sharing or memory off while warm-up is in flight and verify the result is discarded.
4. Check a greeting and a greeting combined with a specific task. Inspect `artifacts/phase4/` for exact command output and exit codes.

Warm selection IDs are held in memory for the active core and are not a durable historical audit. Source selection is bounded and recency-oriented; it does not yet calculate changes since the last relevant visit. Cross-project work sharing exposes project/work metadata, not arbitrary work graph contents. Automated promotion of classifier proposals to profile candidates and scoped expiry for temporary profile items remain future work; temporary items are kept out of automatic recall.

Final checks: `pnpm typecheck` (`typecheck-final-fixed.log`), `pnpm lint` (`lint-final-fixed.log`), and `pnpm build` (`build-final-fixed.log`), each exit 0. The build retains its existing renderer chunk-size advisory. The unpacked inspector build used `pnpm exec electron-builder --dir --win --config electron-builder.config.cjs --config.directories.output=release/test` with `CAIRN_PACKAGE_TEST_INSPECTOR=on`; the desktop test used `CAIRN_E2E_EXE` pointing to that unpacked executable. No installed app was replaced.
