# Cairn Memory Redesign Phase 2 — WIP checkpoint

Branch: `codex/cairn-memory-v2`  
Checkpoint base: `71130559ad5d1f22032a07a9e1c117169b911959`  
Status: **work in progress; not accepted and not a Phase 2 handover**.

This checkpoint contains the Phase 2 continuity search indexes, retrieval service, bounded open/search operations, session-scoped MCP adapter, provider bridge, request context integration, and focused regressions. It is local only. Do not push or begin Phase 3.

## Verification recorded so far

- `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts -t "the card's ceiling|retrieves exact and Persian" --maxWorkers=1 --testTimeout=60000 --silent=false` — exit 0; 2 passed. Confirms all three provider memory definitions remain visible to the eligible unknown-tier model and the turn reaches the fake provider; card ceilings remain satisfied.
- `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts -t "retrieves exact and Persian|projection postings" --maxWorkers=1 --testTimeout=60000 --silent=false` — exit 0; 2 passed. Confirms normalized Persian retrieval, real MCP SDK list/call, bounded open, cross-project isolation, disabled/forgotten behavior, index/source cascade.
- First million-passage attempt — exit 1 due the test's own 120 s timeout, not retrieval failure. It produced the correct last-ordinal hit and measured setup 172409.13 ms / retrieval p95 1469.66 ms before timeout.
- Million-passage rerun after setting the test-specific timeout to 300 s — exit 0; 1 passed. Exact verified hit at passage ordinal 999999; setup 174629.03 ms; local retrieval p95 2582.19 ms; provider excluded. Retrieval p95 remains a concern and needs query plan inspection/optimization.
- A small-tier card ceiling run briefly failed at 16 tokens over the existing budget; compact optional unknown-tier task-recall content and native tool schemas fixed it, without reducing the card. The final focused card run passed.

## Outstanding before acceptance

1. Run `EXPLAIN QUERY PLAN` for the phrase candidate SQL and passage lookup; make the term-leading path selective, then rerun the million-passage benchmark and record setup and retrieval separately.
2. Finish and test effective revision/as-of semantics: no result before first observation; a future successor must not hide the current revision; explicit historical reads must work. Search and open should use the same effective-time rules and no silent latest-revision fallback.
3. Add/confirm session and worker/resume request coverage for internal tools, disabled-memory behavior, Persian source offset checks, wrong-topic and semantic-only evaluation.
4. Run focused checks, build, lint, typecheck, and full serial Vitest on the final snapshot, recording commands, exit codes and logs. Windows fake provider port 7313 requires one Vitest process at a time. Investigate and repeat any whole-suite failures; Phase 1 had two P14 host timing failures that passed isolated without code changes.
5. Write the final Phase 2 handover with evidence and limits, verify both checkout statuses, then make one accepted local commit. Do not push, touch the original checkout or start Phase 3.

Power/battery interruption may leave this checkpoint incomplete. Treat its test results as historical evidence only; rerun relevant gates after subsequent edits.

## Follow-up checkpoint (2026-12-13)

After the WIP commit, query-plan assertions confirmed SQLite selects the term-leading phrase primary index for candidate selection and the entity/revision/term passage index for lexical passage fallback. Exact results now carry passage ordinals and offsets from the keyed phrase postings, verified against decrypted source offsets; this removed the prior passage lookup cost. A subsequent million-fixture attempt measured setup 144548.17 ms and retrieval p95 6.82 ms, found the exact final passage, but failed the test because `passage_ordinal` was not aliased as `ordinal`. The alias is fixed in the active rerun; do not call the earlier result green.

Effective-time changes now select a current revision without letting a future successor hide an older valid revision, reject as-of reads before first observation, permit explicit history, and avoid silent latest fallback when no revision is effective. Focused check after these changes: command `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts -t "retrieves exact and Persian|projection postings|effective and known time|the card's ceiling" --maxWorkers=1 --testTimeout=60000 --silent=false` — exit 0, 4 passed. `pnpm typecheck` was started before the latest work-source-context edits and returned without diagnostics, but its process exit code was not captured; rerun it.

Automatic prompt context now includes bounded source excerpts for current effective revisions pinned to the next eligible work step, alongside structured work state. Small tiers receive a 180-character / one-source cap; other tiers receive an 800-character / up-to-three-source cap. This behavior has a focused assertion for work state and a pinned source; complete typecheck and final request regressions remain outstanding.

## Indexed ordinal fixture update

The small normalized-source/MCP regression now rewrites one passage to ordinal 7 and its exact phrase posting, then asserts returned ordinal 7 and exact original UTF-16 source offsets. The focused retrieval/projection/effective-time group passed 3/3 after this fixture. Exact open passage resolution now uses the entity/revision/phrase index and verifies the candidate range against decrypted original source. The previous map-based million attempts returned fallback ordinal 0, despite finding the right phrase; that implementation has been replaced and is not accepted evidence.

## Whole-run failure and repair checkpoint

The first full `pnpm test` completed exit 1 after 12m06s: 1125 passed, 4 failed, 16 skipped. Saved output is `artifacts/phase2/test.log`; `artifacts/phase2/test.exit` is `1`. Failures and repairs:

- `tests/lint-boundaries.test.ts`: one protocol import case exceeded the default 20 s timeout during the whole run (21.5 s). The exact filtered group passed five isolated consecutive runs (3 passed each, 2.59–5.70 s). The test source keeps its original timeout. The final whole run will use a CLI-wide 60 s timeout only.
- `packages/db/src/store.test.ts`: the populated version-10 migration assertion still expected schema version 11; updated to 12 for the new index migration.
- `packages/db/src/services.test.ts`: the exact guarded-domain inventory did not account for the three new integer-HMAC term tables; added those tables to its documented encrypted/index exceptions.
- `packages/db/src/continuity.test.ts`: adding a recorded-at cutoff directly to Phase 1 `readEffectiveDecision` changed established effective-interval behavior. Reverted that default behavior and added optional `knownBy`; Phase 2 as-of reads pass their historical instant as the cutoff. The existing Phase 1 interval test remains unchanged and an as-of known-time assertion was added.

After fixes, focused results: DB store/services/continuity/lint-boundary group 104/104; memory retrieval/card/Persian/MCP/source deletion/effective-time group 4/4; orchestration worker exposure 1/1; resumed request exposure 1/1. `pnpm typecheck`, `pnpm lint`, and `pnpm build` each exit 0 on the current code. The current build keeps the usual renderer chunk-size advisory.

The provider-facing `memory_search` schema now accepts optional `asOf`; the small-tier ceiling test remains unchanged and passes. The provider schema keeps other controls compact. The new proposal/suggestion regression verifies restricted state does not enter results. No code change is made to the lint-boundary test's timeout.

## Passing full-run evidence and idle-timer correction

`pnpm exec vitest run --testTimeout=60000` — exit 0, 112 files passed, 4 skipped; 1129 tests passed, 16 skipped (1145 total), duration 760.46 s. Exact output and exit are `artifacts/phase2/test-final.log` and `artifacts/phase2/test-final.exit` (`0`). The CLI-wide timeout avoids changing the permanent test timeout; no Vitest process remains.

A final review then found the idle search-index rebuild callback had been scheduled twice and `close()` cleared the same timer twice. It now schedules one timer, retries every 2.5 s while the runtime is busy, and has one cleanup path. Focused runtime regression `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts -t "schedules one background index rebuild" --maxWorkers=1 --testTimeout=15000 --silent=false` — exit 0, 1 passed. This fix is after the passing whole run; rerun typecheck, lint, build and the full CLI-wide-timeout suite on the exact final snapshot before acceptance.

## Busy-at-first-timer regression detail

The first attempt at the timer test used an empty database; the first request correctly marked that empty index ready, so no rebuild was expected. The final fixture seeds two project revisions and forgets the active project, leaving an older project revision for the background rebuild while the active project's request remains in `indexing`. With a 4 s fake provider response, the 2.5 s timer fires while busy, defers, then runs once after idle. The test passes: `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts -t "retries one background index rebuild" --maxWorkers=1 --testTimeout=20000 --silent=false` — exit 0, 1 passed. Rerun typecheck, lint, build and the full CLI-wide-timeout suite after this follow-up before acceptance.
