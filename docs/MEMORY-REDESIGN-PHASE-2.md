# Cairn Memory Redesign Phase 2 — Indexes, ordered context, and internal MCP

Branch: codex/cairn-memory-v2
Final implementation snapshot verified by the full suite: d5ec605993ef98ececf0de16cc8510059d8b6823
Delivery: local branch only; no push. Phase 3 remains paused pending supervisor direction.

## What shipped

- Migration 12 adds rebuildable HMAC-keyed revision, passage, token and adjacent-phrase indexes. Encrypted source revisions remain authoritative; there is no plaintext private-content search index. Rebuild runs in chunks on the idle runtime; the first request does not synchronously rebuild the project index.
- One scoped MemoryService serves automatic request context and tools. It resolves direct IDs, filters project/state/effective time/supersession before ranking, supports optional asOf, and repeats the checks on open. No fallback returns a latest revision when a historical lookup has no effective result.
- Exact phrase candidates use ordered HMAC postings. Returned candidates are verified against the decrypted original passage. Search returns bounded source snippets and original UTF-16 offsets; open takes a bounded explicit range/page. Persian normalization covers Arabic yeh/kaf, diacritics and spacing variants without losing original offsets.
- A small deterministic English/Persian related-term lexicon labels semantic-only results related. This is an evaluated bounded lexicon, not embeddings or a general semantic model.
- Automatic context supplies the effective work state and sources pinned to the next eligible step, plus bounded ranked passages in a structurally labelled memory_data block. Optional amount is tier-bounded.
- A real SDK McpServer/Client pair communicates through InMemoryTransport. tools/list and tools/call are tested. Provider-native wire names map as memory_search → memory.search, memory_open → memory.open, and work_get_state → work.get_state. Both use the same scoped handlers through the app gateway. They are read-only and independent of external MCP policy. Eligible requests include them at normal, worker and resumed turns; tool-unsupported models remain ineligible.
- The small-tier context ceiling regression was fixed by compacting recurring tool wire descriptions/schema and optional unknown-tier task recall while preserving previous memory-card semantics. The test uses its original budget and proves all three definitions are present and the model proceeds.

## Verification

All paths below are relative to the dedicated checkout. Captured command logs and exit files are in ignored artifacts/phase2/.

| Gate | Exact evidence |
|---|---|
| Typecheck | pnpm typecheck, exit 0 (typecheck.log, typecheck.exit) |
| Lint | pnpm lint, exit 0 (lint.log, lint.exit) |
| Build | pnpm build, exit 0 (build.log, build.exit); only the existing renderer chunk-size advisory |
| Final full suite | pnpm exec vitest run --testTimeout=60000, exit 0; 112 files passed, 4 skipped; 1,130 passed, 16 skipped, 0 failed; 956.04 s (test-final.log, test-final.exit) |
| Migration/security/time/lint focused checks | 104/104: v10→v12 migration, HMAC-only table inventory, preserved Phase 1 effective-interval semantics plus optional knownBy, and lint boundaries |
| Retrieval/card/context | 4/4: Persian source offsets, SDK MCP list/call and bounded open, project and disabled-memory scope, source/index cascade, effective/current/future/as-of/history reads, small-tier ceiling and visible definitions |
| Runtime visibility | Worker 1/1; resumed request 1/1; busy-first-timer idle rebuild retry 1/1 |
| Million passage proof | Opt-in test exit 0. 1,000,000 synthetic passages; setup 150,082.17 ms; local exact retrieval p95 2.49 ms; provider not in path; exact verified match at ordinal 999,999 despite 999,999 reverse-order decoys containing the same individual words. Setup time is not retrieval time. |
| Direct work context service | Temporary evidence-only fixture, exit 0: 10 warm runs then 100 calls to MemoryService.searchForSession with real work state and a pinned source; p50 4.042 ms, p95 7.865 ms, max 20.796 ms. Seed and provider work excluded. Prompt-layer serialization excluded. Log: artifacts/phase2/context-assembly-bench.log; exit: context-assembly-bench.exit. |
| Query plan | Exact candidate lookup uses sqlite_autoindex_continuity_phrase_terms_1 (term=?); phrase passage lookup uses idx_continuity_phrase_terms_lookup (entity_id=? AND revision=? AND term=?); asserted in the focused regression. |

The first whole run exited 1 with 1,125 passed, 4 failed, 16 skipped. Repairs updated the old v10→v11 expected schema version, documented new integer-HMAC tables in the guarded-domain test inventory, and restored Phase 1's interval-only effective decision behavior while applying a separate knownBy cutoff for historical Phase 2 reads. The fourth failure was a lint-boundary test exceeding its unchanged 20 s deadline under whole-run load; its filtered group passed five repeats. The final full run used only CLI --testTimeout=60000; no permanent timeout override or loosened assertion was added.

## Limits

- The direct work-based MemoryService.searchForSession segment p95 measured 7.865 ms, below the provisional 100 ms target for common direct local context assembly. This timing excludes later prompt-layer JSON serialization and other request layers; it does not establish end-to-end request assembly latency.
- The million fixture is synthetic and proves the ordered exact phrase case with same-term reverse-order decoys, not corpus-wide recall/precision or every pattern of highly duplicated phrase postings. It measures exact retrieval independently from setup and provider time.
- Related/paraphrase coverage is restricted to the tested deterministic English/Persian lexicon; no embedding model or general semantic search is included.
- CPU/power state was not captured with the million-passage result. Benchmark setup took about 150 seconds and is reported separately.
- No profile UI, startup warm-up, worker handoff recovery, or Phase 3 implementation was included.
- An independent supervisor-requested focused verification of MCP, temporal semantics, busy index, workers and resume passed 6/6. No competing Vitest process was started.

## UpFork lessons

Preflight found no lesson specific to the pinned MCP SDK dependencies. It returned L-6THQ for existing zod@4.6.7; after reading the full lesson, redundant nested field descriptions were removed/compacted where field names already communicate the type, and the unchanged small-tier ceiling regression passed. The other returned lessons were unrelated. No new lesson was recorded.

## Handover

The full build, lint, typecheck and suite passed on the implementation snapshot. Direct work-based context service p95 is below the provisional target; prompt serialization and the remaining request layers were outside the measured segment. Keep that boundary explicit in later performance claims. Continue no further phase work until the supervisor authorizes Phase 3.
