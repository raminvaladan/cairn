# Cairn Memory Redesign Phase 3 — Worker handoff and reliable resume

Branch: `codex/cairn-memory-v2`  
Implementation commit: `f58159b`  
Delivery: local branch only; no push. Phase 4 was not started.

## What shipped

- The normal orchestration `spawn_worker` path creates encrypted project work, step, attempt and input-pin records, then stores stable work/step/attempt IDs in the parent `worker.spawned` and child `session.created` events. Worker cards carry those IDs through the timeline; opening a card opens its bound child session.
- Successful `fetch_url` results are versioned as encrypted artifact revisions. At handoff, explicit report names in the confirmed decision select source-linked report revisions; unrelated project fetches are excluded. The short worker brief does not need to repeat URLs or report prose.
- The child request receives bounded `memory_data` assembled from durable IDs on every request and resume: current decision revision, pinned reports, checkpoint, criteria, eligible step, and stale-input status. Revisions and excerpt limits are applied before serialization.
- Resume reconciles interrupted tool evidence before retry. A consequential operation with an unknown outcome requires an app question and a verified choice; the same operation cannot be silently reissued. Attempt creation is idempotent across repeated context assembly and restart.
- A project-level generic resume request with multiple open worker items shows the existing question card before any provider request. Its structured choices contain IDs and status; the selected work ID is revalidated against the project and routes to its existing child session. The matcher is restricted to generic English/Persian resume phrases; ordinary “continue explaining the pricing formula” uses the normal model path.
- A confirmed decision revision marks pinned dependent inputs stale. The handoff refreshes the current decision and identifies review-required work while preserving valid research pins.

## Verification snapshot

All commands ran from this dedicated checkout. Captured logs are in ignored `artifacts/phase3/`.

| Check | Result |
|---|---|
| Full suite before final narrow matcher | `pnpm exec vitest run --maxWorkers=1`: exit 0; 112 files passed, 4 skipped; 1,132 tests passed, 16 skipped, 0 failed. Duration 887.10 s. `full-vitest-final.log`, `full-vitest-final.exit.txt` (exit `0`). |
| Final matcher focused boundary | One Vitest invocation after the matcher and ordinary-phrase regression: 3 files passed; 6 passed, 37 skipped, 0 failed. Included short-brief Bazarian resume, same-DB/new-core uncertain send, app selector and ordinary continue path, card ceilings, and 60-turn budget proof. |
| Typecheck after final matcher | `pnpm typecheck`, exit 0 (`typecheck-final.log`, `typecheck-final.exit.txt`). |
| Lint after final matcher | `pnpm lint`, exit 0 (`lint-final.log`, `lint-final.exit.txt`). |
| Build | `pnpm build`, exit 0 (`build.log`, `build.exit.txt`); existing renderer chunk-size advisory. This build preceded the final matcher-only change; the supervisor is independently building the committed revision. |

The focused integration uses controlled local research sites and a provider outage. The uncertain external effect is separately tested by reopening the same database with a new Agent core while a harmless mock send is in flight: effect count remains one, the unknown state is surfaced, and decline prevents reissue. These are distinct outage and core-restart cases.

## Limits

- Automatic source linking recognizes explicit report/site/document names present in the confirmed decision and uses bounded lexical support; it does not infer arbitrary unnamed research relationships.
- Project-level candidate selection is capped at four choices. The card routes to the existing child session and work identity; it does not introduce a broader work-management UI.
- The full suite snapshot is on the final implementation before the subsequent narrow intent matcher. The matcher regression and the affected focused checks, typecheck, and lint passed after that edit. Build for the final matcher revision is being independently verified by the supervisor.
- No Phase 4 profile, cross-project UI/warm-up, or UpFork work is included.

## Handover

Implementation commit `f58159b` is the full-suite snapshot. The final matcher and ordinary-phrase regression were committed in the same Phase 3 implementation commit before the final focused check; confirm the local commit with `git show` when reviewing. The original checkout, `main`, and remotes were not modified. Keep future work within separately authorized phases.
