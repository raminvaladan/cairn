# P18 security review

Review scope on 2026-11-25. Local source, pinned dependency metadata, synthetic protocol validation and existing
regression fixtures. Evidence collected on the Windows reference laptop. Independent acceptance belongs to the
supervisor. The [threat model](THREAT-MODEL.md) lists the individual controls and their original evidence.

## Trust boundaries

The renderer uses the named preload bridge, then Electron main checks the sender and parses messages before
privileged operations. Main talks to the separate core process through versioned schemas. Main owns native folder
selection, the packaged update policy and embedded browser views. The core owns model requests, tool arguments,
session permissions, writes to the event log, and backups. The browser pane has a separate partition per environment.
The model, provider responses, file and tool content, MCP results and browser pages enter as untrusted data.

## Control review

| Threat IDs | Evidence and remaining exposure |
|---|---|
| G1, G2, G3, A1 (architecture) | `guards.test.ts`, `guards.net.test.ts`, `architecture.net.test.ts`, `test:kill`, `test:resume`, `packages/tools/scripts/file-write-proof.mjs`. The folder chooser regression covers the new desktop admission check. A shell process runs with the Windows user's rights and classification is heuristic. Roots previously saved on the machine are trusted. Filesystem changes by other local processes and power loss below the OS are residual risks. |
| U1, U2, U3, U4, U5, U6, V1, V2 | `agent.net.test.ts`, `guards.net.test.ts`, `key-leak.net.test.ts`, `p9-upfork.net.test.ts`, `architecture.net.test.ts`, `environments.net.test.ts`, and installed P11. Existing redaction proof covers representative provider keys and environment values. A complete marker sweep across every tool and arbitrary encoding or transformation of secrets remains open. |
| B1, B2, B3, B4, B5, B6 | Installed P10 and `browser.net.test.ts` cover partitioning, application access, origin and permissions, download approval and origin-labelled text. The P18 synthetic desktop fixture checks denial of a pane ID unknown to main. Saved environments can still be selected from the renderer. Normal browser sessions act with the user's saved site identity. |
| K1, K2, K3, K4, K5, R8 | Managed gateway and donor keys depend on P15/P16 and U2. Server-side key handling, abuse limits and pool review remain outside this desktop evidence. |
| GH1, GH2, R7 | `git.net.test.ts`, `guards.test.ts` and installed P12 cover the fake account, protected commands and Git output. A real GitHub account remains external evidence. |
| M1, M2, M3, M4, M5, M6 | `p9-upfork.net.test.ts`, installed P9, and the pre-existing local fallback proofs. An enabled MCP server can mislabel the effects of a tool. |
| M7, M8, M9 | Installed P9b and the UpFork core tests cover approval, bounds and tightening. Known-format scrubbing still requires the person's review of material they send. |
| MEM1, MEM2, MEM3, MEM4, MEM5, MEM6 | `m1-memory.net.test.ts`, memory store tests and installed M1. The encrypted store and settings leave the documented metadata and historical session exposure in risks 22–26. |
| KNOW1, KNOW2, KNOW3, KNOW4, KNOW5 | `m2-aims.net.test.ts`, index tests and installed M2. Risks 27–29 cover metadata, old maps in local events and ambiguity in symbol names. |
| LIVE1, LIVE2, LIVE3 | Router contracts are exercised with local stand-ins. Real upstream handling, quota and the provider's treatment of content remain external. |
| BENCH1 | P17's independent isolation report is the latest NARSIS evidence at P18 entry. The P18 supervisor run remains separate. |
| R1, R2, R3 | Installed Shell and Design, `main.test.ts`, `ipc.test.ts`, `server.test.ts`, `lint-boundaries.test.ts` and the distribution fuse check. The schema matrix covers malformed envelopes on every renderer channel with a schema, and malformed discriminators or fields on every listed core and nested operation variant. Existing endpoint tests cover valid dispatch. The matrix samples validation and does not exhaust every field value. |
| R4, R5 | `key-leak.net.test.ts`, `secure-storage.spec.ts` and `p9-upfork.net.test.ts`. On Windows, another process with the same account remains outside the protection of DPAPI. |
| R6 | P17's local differential proof covers payload corruption, and the minimum-version case uses a fake account. Signing, clean-user update and recovery after installing a bad release remain open with P17. |
| R9 | The Chromium idle net log and Windows TCP snapshots cover startup with a dead proxy. The P17 working fixture records provider and UpFork traffic for a signed-out task. This is local route evidence. Signed update and signed-in network capture require their own setup. |
| R10 | Loopback bindings are explicit in the local service and test configuration. A cross-interface refusal probe was left out of the P18 synthetic validation scope. |
| O1, O2, N1, N2 | `p14-orchestra.net.test.ts`, `p14b-alive.net.test.ts`, `key-leak.net.test.ts` and installed P14/P14b. Model choices, criteria confirmation and same-account replacement limits are covered by `model-policy.test.ts`, `sp2-contract.net.test.ts` and `l1-router.net.test.ts`. |

The asset and entry-point rows map to the controls above. A1, A2, A7–A9 and E1–E4 use the local file, event and tool
controls. A3–A6 and E6–E8 use secure storage, provider routing and sign-in. E5 and E10 use browser and MCP isolation.
A10, A11 and E11 depend on the managed service. A12 and E9 use the distribution controls. E12 uses the local listener
bindings. The threat model's numbered residuals remain the scope of what these controls promise.

## Dependency advisory scan

`pnpm audit` against the npm registry returned one moderate workspace advisory and no high or critical findings.
`pnpm audit --prod` returned zero advisories. The workspace finding covers `minimatch` versions `9.0.9` and `10.2.6`
in the lint and packaging toolchain. The package SBOM contains 104 components and no `minimatch` entry. The advisory
lists `11.0.1` as the fix, outside the affected parents' pinned major ranges. The build toolchain finding is open
until compatible versions are selected and the build, lint and package checks are repeated.
[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)

## Follow-up

- Supervisor acceptance of the final installed suite on NARSIS.
- P17 release-only checks remain open. Managed gateway, UpFork production and provider-specific external evidence remain with their existing phases.
- General shell confinement, arbitrary-format secret redaction, and live signed-in/update network capture remain residual risks.
