# Memory and work continuity redesign — Phase 1

Implementation handover for prompt revision 0.5. Additive migration 11 preserves migration SQL through 10 and does not infer historical work, decision provenance, or observation time. Unknown legacy continuity remains absent/unknown.

## Delivered in this checkout

- Encrypted, source-linked continuity revisions for explicit decisions, observed artifacts, and classifier proposals, with project scope, revision, event/recorded/confirmation/effective times, original relative-time wording, timezone, source kind, passages and multi-topic links.
- The existing architecture confirmation path projects a confirmed decision inside the same event transaction. Fresh-session reads return only explicit, permitted, currently effective decisions. Tentative user language cannot be confirmed through the store.
- Explicit work and ordered steps with dependencies, pinned entity revisions, evidence-gated completion, execution attempts, checkpoints, and resumable projection rebuild from checksummed continuity events. Duplicate operation IDs are idempotent; a competing completion cannot advance the same step twice.
- A durable classifier queue proposes only suggestions/questions. Inputs and prepared output are encrypted. The classifier sees a bounded `memory_data` payload, has a 30-second deadline, three provider attempts, a one-minute global call spacing and one representative event per session per five minutes. Permission and memory state are rechecked before materialization. Prepared proposals resume without another model call.
- Forgetting memory erases readable revision content and preserves explicit forgotten markers and workflow pins; active work state survives. Existing event history stays intact. Existing M1 secret scanning and project memory switch gate new operations.

The ordinary program path now records architecture decisions and enqueues eligible user, tool-result, and decision events; Electron's idle service invokes the configured provider classifier. Explicit work/artifact writes are exposed by `MemoryService.writeWork` and `writeRevision`; this phase does not add work creation UI or infer task boundaries.

## Focused evidence

From the dedicated checkout:

| Command | Result |
|---|---|
| `pnpm exec vitest run packages/db/src/store.test.ts --maxWorkers=1 --testTimeout=60000` | 21 passed after migration test was added |
| `pnpm exec vitest run packages/db/src/continuity.test.ts packages/db/src/store.test.ts packages/db/src/services.test.ts --maxWorkers=1 --testTimeout=60000` | 49 passed |
| `pnpm exec vitest run packages/db/src/continuity.test.ts --maxWorkers=1 --testTimeout=60000` | 11 passed, including replay/rebuild and attempt/checkpoint regression |
| `pnpm exec vitest run packages/core/src/architecture/architecture.net.test.ts -t 'the whole method' --maxWorkers=1 --testTimeout=60000` | 1 passed; decision readable before classifier runs, then proposal persisted |
| `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts -t 'discards a classifier\|supports explicit work' --maxWorkers=1 --testTimeout=60000` | 2 passed; access revocation, forget semantics and normal memory service entry points |
| `pnpm build` | Passed all workspace builds |
| `pnpm lint` | Passed, exit 0 |
| `pnpm typecheck` | Passed, exit 0 |
| `pnpm exec vitest run --maxWorkers=1 --testTimeout=60000` | 116 files: 111 passed, 1 failed, 4 skipped; 1,124 passed, 2 failed, 15 skipped. Both failures are P14 orchestra tests that each timed out at 60 s; their cleanup hooks then reported EBUSY on the associated temp project folders. |
| `pnpm exec vitest run packages/core/src/session/p14-orchestra.net.test.ts -t 'offers three ways\|worker says it passed' --maxWorkers=1 --testTimeout=60000 --silent=false` | Both current assertions passed in isolation (2 passed, 17 skipped, 14.77 s). This does not erase the full-suite failure. |

Known limits: classifier scheduling currently starts in the Electron idle runtime; CLI callers can invoke `classifyNext` but do not get an automatic timer. Work records have stable IDs and an explicit API, but task creation remains caller-driven. Search indexes, internal MCP tools, worker handoff/resume integration, cross-project visibility UI, and session-opening context belong to later phases. Readable passage opening/retrieval is deferred to Phase 2.

No new package was introduced. No reproducible tool or library surprise merited a lesson in this phase.
