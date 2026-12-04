# Cairn Desktop Field Review Phase 4

New top-level conversations receive an immediate fallback title. Cairn asks the configured model for a bounded title after the first successful desktop turn. The atomic repository update preserves manual renames, including a manual choice equal to the initial text. Prompt refinement is off by default. When enabled it shows a proposal before any task runs and offers the original text, an editable return, or acceptance with optional notes. Attachments remain local until sending the confirmed message.

## Supervisor verification

- Workspace build and typecheck passed. Twenty-three targeted unit tests covered the repository race guards and bounded text helpers.
- The packaged launch regression passed startup in a new draft with last eligible project/model and history intact. The packaged refinement scenario passed pre-send review, optional notes, actual send and the deferred model title. Isolated tests left no app processes or test ports and did not write the personal profile.
- These are targeted receipts. Full integration and the private Setup/Portable build are part of final delivery.

See artifacts/cairn-field-phase4-helpers.log, artifacts/cairn-field-phase4-build.log, artifacts/cairn-field-phase4-windows.log (launch restore pass), and artifacts/cairn-field-phase4-refinement-windows.log.
