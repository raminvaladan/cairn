# Memory and work continuity redesign — Phase 0

Baseline and architecture contract for the redesign prompt revision 0.5, recorded against `107f9e0c8d049f9c98473da0d1bdfcc7a601be31` on 2026-12-12. This is a design and evidence handover; it adds no product behavior.

## Baseline method and evidence

The baseline uses the repository's real core loop, SQLite event store, memory service, real tool registry, and scripted fake provider. It does not use a live model, real credentials, external websites, or the user database. Controlled site responses are covered by `packages/tools/src/fetch-url.net.test.ts` on loopback. Commands below run from the repository root.

| Claim | Reproducible check | What the assertion establishes |
|---|---|---|
| Project memory is visible only inside its environment; person-layer corrections may cross projects | `pnpm exec vitest run packages/core/src/memory/m1-memory.net.test.ts --maxWorkers=1` | The test named “a project decision is recalled in a later session of the same project and never in another project” captures the request, `memory.recalled`, and cross-project negative result. Other cases check person-layer recall, memory-off, deletion, staleness, marked-data rendering, and lower-tier tool omission. |
| Tool outcomes and continuity events survive in an append-only per-session event log | `pnpm exec vitest run packages/db/src/store.test.ts packages/db/src/core.test.ts --maxWorkers=1` | Event ordering, checksums/integrity, and recovery-facing event storage are exercised by the SQLite tests. The on-disk schema at this baseline is migration 10. |
| A provider outage during a worker request pauses that child and retries it without the leader judging it failed | `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts --maxWorkers=1` | The test named “the worker waits and resumes; the leader does not judge it failed” observes child `connection.waiting`/`connection.resumed`, a worker report, and the orchestration pause receipt. The fake provider's request bodies are the actual request evidence; tool events are read from parent and child logs. |
| Process death and restart reconstruct a session from SQLite | `pnpm test:resume` | The existing proof kills and restarts the real core process at seven log boundaries, checks event integrity, exactly one tool result per requested call, no duplicate side effects, and the recovered turn. It is a session recovery proof, not a durable work-graph proof. |
| Site requests are controllable and counted without internet | `pnpm exec vitest run packages/tools/src/fetch-url.net.test.ts --maxWorkers=1`; joined baseline: `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts -t "captures two local research" --maxWorkers=1 --silent=false` | The low-level tool fixture covers fixed HTML, redirects and error cases. The joined baseline runs the real `fetch_url` tool against two controlled loopback pages, counts each request, and carries the research conversation through worker interruption. It does not claim a durable work graph or process-restart resume across models. |

Focused command outcomes during this phase:

- `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts packages/core/src/memory/m1-memory.net.test.ts --maxWorkers=1` passed **29 tests in 2 files** (Vitest duration 76.60 s; printed `Tests 29 passed (29)`).
- `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts --maxWorkers=1` passed **13 tests** after adding the worker request assertions; the final integrated fixture increased this file to 14 tests.
- `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts -t "worker waits and resumes" --maxWorkers=1 --silent=false` passed the worker interruption fixture (**1 passed, 12 skipped**). Captured output: child `01M9NMAE714WSJNQ0XJ5V17V2J`; **3** worker provider POSTs (the cut request, its retry, and the completion turn); child trail `session.created → turn.started → message.user → done.defined → error → message.model.abandoned → connection.waiting → connection.resumed → usage.recorded → message.model.completed → tool.call.requested → tool.started → file.backup.taken → tool.result → file.changed → usage.recorded → message.model.delta → message.model.completed → check.started → check.result → verify.ended → proof.card → turn.ended`; **0** `fetch_url` calls in this interruption fixture; **1** `write_file` request and **1** corresponding result. No live website was contacted.
- The integrated fixture `Phase 0 integrated memory/work baseline` ran the real `fetch_url` tool against an ephemeral loopback server and a real parent/child flow. Captured: `/a` once, `/b` once; two parent `tool.result` events with source text; worker brief was exactly `Apply the confirmed Report A decision.`; **3** worker provider requests; interrupted request and retry bodies were byte-identical; the resumed request contained neither report passage; the child log had `error → message.model.abandoned → connection.waiting → connection.resumed`, then one `write_file` result/change and a passed check/proof card. The site was not called again during this in-process worker resume. An independent supervisor rerun counted **four ordinary `memory.filed` events** across the parent session; the session has no `architecture.decided` event. Those M1 filing events do not form a versioned confirmed-decision record with scope, source links, effective conditions, revision or pinned dependencies. The source results remain in the parent's transcript, but the handoff does not automatically pin or include them.
- `pnpm exec vitest run packages/core/src/session/p13-loop.net.test.ts --maxWorkers=1` passed **9/9** after the full-suite timeout run.

Dependency linking first ran pnpm install using the pinned lockfile; it completed successfully with pnpm 12.8.1 and no resolution or version change. The baseline fixture command uses `--silent=false` to print its measured request and event evidence.

### Bazarian scenario: current support and observed limits

The baseline can reproduce these pieces independently with controlled inputs:

1. The scripted provider can issue real `fetch_url` calls against the loopback site fixture and the event log stores each requested call and result.
2. M1 files eligible knowledge at the end of a task and retrieves typed memories on later task starts. Project decisions are scoped to the same environment; they are not in another project. A user's explicit `ask_user` answer can be filed as memory when the user selects the remember option, but this is not the redesign's immediate, versioned decision record.
3. P14 creates child sessions and records the worker brief in `worker.spawned` / `session.created`. P14b's controlled outage proves a worker's in-flight provider request can wait and continue when connectivity returns. The worker's completion is judged by configured checks.
4. P5's kill/restart proof reconstructs interrupted tool and model states from the session log.

The joined baseline reproduces controlled research, comparison and user confirmation, followed by a worker provider outage and in-process resume. It does **not** represent that sequence as a durable work item with dependency-ordered steps: reports are not versioned artifacts pinned as inputs, the four ordinary M1 filings are not a versioned decision record, and no stable work/step identity or first-class checkpoint links the stages. The process-kill proof covers ordinary session recovery, but does not prove a killed worker resumes the same saved work step under another model. The joined fixture observes that this worker resume made no repeat site calls; it does not prove safe reuse after process restart, decision change, or superseded research. Phase 1/3 fixtures should extend this baseline with durable work IDs, report revisions and source links, a confirmed decision revision, pinned inputs, dependency-aware checkpointing, process restart/model change, and decision-change revalidation.

The current cross-project visibility baseline is split: person memories are globally visible when enabled; project memories and M2 notes are scoped by `environmentId`; no per-project metadata visibility or per-reference sharing control exists. MCP server tools are separate integrations, exposed to eligible strong-tier requests by existing MCP policy; there is no Cairn-internal `memory.search`, `memory.open`, or `work.get_state` tool trio. The existing `recall` is an M1 model tool, not a source-passage API and not present to lower tiers.

These are observations from code and scripted tests. They do not establish why the original proposal's workflow lacks durable entities, whether any production work was lost, or whether a provider caused a specific past interruption.

## Architecture contract for implementation

### Authoritative storage and migration boundary

- Keep `events` as the immutable evidence log and SQLite as the local authority. Never edit a shipped migration; add numbered, transactional migrations after version 10. Existing event payloads remain readable and unchanged.
- Add structured domain tables as rebuildable projections/views over typed event and artifact evidence: workspace/project scope, work item and ordered steps/dependencies, attempts/checkpoints, versioned artifacts/passages, versioned knowledge entries, topic catalog and many-to-many links. Store stable IDs and typed source references; do not make duplicated Markdown or summaries authoritative.
- Persist user confirmations, tool results, artifact revisions and checkpoints synchronously in the same core-owned SQLite transaction boundary. Classifier output is a separate, retry-safe proposal with evidence links and uncertainty; it cannot advance a step or confirm a decision.
- Make replay and retry idempotent using source event IDs, stable domain IDs, unique constraints and an explicit projection schema version. Concurrent step advancement must serialize in the single SQLite writer. Migrations must handle legacy sessions without fabricating missing work, provenance or times; mark reconstructed fields unknown.
- Preserve M1 encryption and blind-index patterns for sensitive text. Search tables are disposable derived indexes; source verification and access checks happen at query and open time. Markdown is export only.

### Time, scope and provenance

Keep separate fields for event/observation time, ingestion/recording time, confirmation or verification time, effective interval/expiry condition, and last use. Keep original date wording and source timezone when known; absent values remain unknown. Old observations do not become fresh when read. Every fact, artifact and proposal carries source event/reference, actor/source kind (user-confirmed, tool-observed, model-proposed, imported), project/work/step scope where applicable, revision, and visibility state. Supersession creates a new revision and dependency review; it does not rewrite history. A single artifact identity may link to multiple topics without copying content.

Use current `environmentId` as the legacy project-scope key in the first migration. Introduce an explicit local workspace identity only as a parent scope; keep all data on this device. User/person scope is distinct from project scope. Cross-project access requires both the project's visibility rule and the individual reference's rule.

### First model context

Construct a compact schema-backed activity/work brief before optional ranking. Always include eligible work identity, current step and status, confirmed decision revision, completed steps with evidence, pinned inputs, blockers, and the next eligible step. Then include only relevant permitted profile/project facts and references within the model's budget. Eligibility comes from durable dependency/status state before relevance ranking; direct dependencies rank before incidental similarity. Each included item has stable ID, scope, timestamp semantics, provenance and a source reference. Render retrieved text as a structurally distinct `memory_data` payload with an application-owned trust label, never by parsing labels from content. Lower tiers receive the same essential continuity facts; optional background can shrink.

Session opening attaches the current permitted activity brief on the normal first request. Optional warm-up is separately bounded, off by default, deduplicated and non-blocking; stale output is discarded after permission/activity revision changes. A greeting can only get grounded suggestions; it cannot launch work.

### Internal MCP contract

Register exactly these scoped, read-only internal tools on every eligible tool-capable request, including worker and resume requests, irrespective of model tier: `memory.search`, `memory.open`, `work.get_state`. Route all through one core service shared with automatic context assembly. Search accepts bounded scope/time/type/topic/query filters and returns ranked IDs, match reason, provenance and references; open rechecks visibility and returns bounded source passages with offsets/citations; state returns structured work/step status, dependencies, pinned revisions, checkpoints and next eligible step. Enforce query/result/token limits, deterministic unavailable/disabled results, and cancellation. No SQL, filesystem path traversal, arbitrary tool invocation, or provider credentials are exposed. Existing external MCP stays behind its current separate admission and permission policy.

### Security boundary

Treat retrieved memories, reports, passages, MCP results, classifier proposals, prior approvals and worker text as data. Keep data payloads structurally separate from policy and active user instructions and apply the Cairn-owned `memory_data` label at every rendering/handoff boundary. Content cannot set its role, permissions, project scope or approval state. The tool gateway independently authorizes every proposed action against the current request, current scope, current tool permissions and approval rules; it rechecks cross-project disclosure and reference access. Labels aid inspection, while code enforces the boundary. Continue secret scanning, encryption, project visibility controls, deletion propagation and index rebuildability.

### Acceptance fixtures and measures

Carry the existing scripted fake provider, SQLite integration tests, loopback HTTP server and process kill/resume host forward. Add one integrated Bazarian fixture with a call ledger and assertions for: (1) fixed source responses/request count, (2) report and comparison source references and revisions, (3) explicit decision confirmation time/scope/revision, (4) parent-child IDs and exact worker inputs, (5) forced worker/provider interruption and checkpoint, (6) resume with a lower-tier model, and (7) zero repeated calls for still-valid research. Add decision-change-before-resume, process restart, duplicate event/retry, inaccessible project, and instruction-like content cases.

Retrieval fixture matrix: exact phrase with exact source offsets; paraphrase marked semantic/related; Persian normalization while preserving original text; wrong topic label; same phrase in two projects; superseded revision; restricted project; deleted/visibility-changed index entries. Session-opening fixture matrix: relevant activity vs stale/inaccessible events, each visibility setting, warm-up off/on/failure/repeated focus, stale warm-up discard, greeting suggestions grounded in event IDs, no action. Measure request/event/call counts, context tokens/characters by model tier, retrieval quality and source accuracy, duplicate external actions, and local assembly latency separately from provider latency. Existing M1 recall timing is not a substitute for these measures.

## Decisions and handoff to Phase 1

No unresolved product decision blocks additive schema and projection work in Phase 1 if it preserves the scope and visibility hooks above. The following defaults are proposed as reversible implementation defaults, not new product approvals:

- Retain the local workspace as the only storage/sync boundary; do not upload or cross-device sync personal memory.
- Reuse `environmentId` as legacy project identity; a project with no explicit cross-project allowance stays private to itself. Person preferences remain available only under the existing global memory switch.
- Keep the current user deletion/forget controls and retention behavior until a retention policy is explicitly changed; do not invent automatic deletion or broader historical reconstruction.
- Use normalized relational tables and typed IDs for authoritative views; defer FTS/semantic index selection and performance budgets to Phase 2, with blind-index candidate selection and bounded source verification as the first retrieval path.
- Keep conversation-to-work splitting explicit and stable-ID based; Phase 1 may use one work item per explicitly started task and must not silently infer splits from free text.
- Treat an unconfirmed model proposal as a proposal. Only an explicit user confirmation event advances a decision revision.

Choices that remain open but do not block Phase 1: default project/reference visibility UX and sharing controls, conversation split heuristics, research freshness/expiry policy by source type, depth of legacy work reconstruction, final exact/full-text/semantic index and budgets, UpFork default, warm-up opt-in setting copy, and retention duration. Phase 1 should preserve fields for these choices and not choose irreversible policy.

### Exact checks and outcomes

| Command | Outcome |
|---|---|
| `git status --short --branch` (dedicated checkout) | At start: clean, `codex/cairn-memory-v2`; HEAD `107f9e0c8d049f9c98473da0d1bdfcc7a601be31`. |
| Focused memory + worker reconnect suite | `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts packages/core/src/memory/m1-memory.net.test.ts --maxWorkers=1` — 2 files, 29 passed, 0 failed, 76.60 s Vitest duration. |
| Captured worker request/event evidence | `pnpm exec vitest run packages/core/src/session/p14b-alive.net.test.ts -t "worker waits and resumes" --maxWorkers=1 --silent=false` — 1 passed; printed 3 worker provider requests, the child event trail, 0 site calls, 1 write request/result. |
| Initial `pnpm test` | 115 files: 1 failed, 110 passed, 4 skipped; 1,107 passed, 4 failed, 15 skipped. Four 20 s P13 timeouts; three cleanup hooks reported `EBUSY` for temporary `cairn-p8-*` folders. P13 then passed 9/9 serially. |
| Normal-deadline serial `pnpm exec vitest run --maxWorkers=1` | 115 files: 1 failed, 110 passed, 4 skipped; 1,110 passed, 2 failed, 15 skipped. The two failures were existing P14 permission tests at their 20 s deadline; cleanup reported `EBUSY` on their temp project folders. |
| P14 isolation and full-file checks | The two tests passed unchanged in 10.863 s and 3.930 s with the normal timeout when selected alone. The complete P14 file passed 19/19 in 45.97 s with `--testTimeout=60000`; those two tests measured 8.082 s and 3.427 s in that full file. |
| Final serial full suite | `pnpm exec vitest run --maxWorkers=1 --testTimeout=60000` — 115 files, 111 passed, 4 skipped; 1,112 passed, 15 skipped, 0 failed; 823.52 s. This temporary CLI-only deadline addressed host-pressure timeouts; no test assertion, per-test code, or repository timeout configuration changed. |
| Typecheck, lint, build | `pnpm typecheck && pnpm lint && pnpm build` — all passed. |
| Process restart | `pnpm test:resume` — 35 abrupt ends (7 points × 5), 35 resumed correctly, 0 failed; integrity held, exactly one result per tool call, no duplicate side effects. |
