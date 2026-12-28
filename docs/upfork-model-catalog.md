# UpFork subscription model catalog (A1.3)

Cairn's core calls the authenticated `/api/cairn/v1/models?schemaVersion=1` route using its existing UpFork transport and OAuth token. It sends `If-None-Match` when revalidating and checks the response schema, exact ETag and model metadata. It refuses JSON responses above one million characters. The renderer receives only the validated preview, status and display fields. The cache is in process memory, scoped to the current sign-in, bounded to 500 models and five minutes since the last authenticated 200/304. The transitory status keeps a recent preview when UpFork is unreachable, clears it when the limit expires, and clears on sign-out, authentication refusal, unsupported schema or old server. Old apps and their bundled configuration are compatible with the unchanged legacy endpoint.

Opening the model picker refreshes the catalog and it rechecks periodically while open. A matching ETag extends the preview; a changed list replaces it, so removed, disabled and newly ineligible models disappear without reinstalling Cairn. Reopening in a new process while offline shows the unavailable state and the person's own models. No hosted model is added to provider accounts, the session model resolver, Auto, model probes or fallback logic. The reserved UpFork account ID is actively refused by the core provider service, including when a renderer sends a forged model reference. Hosted rows are labelled Preview and disabled until the later private execution and admission phases.

The wider picker includes model search, source and free-price filters, favourites, contextual details, limits, capabilities and tier labels. It displays the person's existing known USD prices per million input/output tokens. The Free filter requires both token prices to be known zero. Hosted pricing and free allowances await the versioned A2 rate card. The UpFork mark is a local first-party component. Four BYOK provider marks are static paths from UpFork's existing Simple Icons asset set, selected only by an exact recognised HTTPS service hostname. Other models receive an accessible neutral icon. There is no request to a remote icon URL.

Run `pnpm typecheck`, `pnpm build`, `pnpm exec vitest run packages/core/src/upfork/models.test.ts` and `pnpm package:test` followed by `pnpm test:e2e tests/e2e/a13-model-catalog.spec.ts` on Windows. The desktop test uses a disposable installation and synthetic UpFork/provider servers, with no paid requests. Screenshots are saved to `artifacts/a13`.

A1.3 passed the workspace type checks, production Electron build, changed-file ESLint, and 76 selected unit/network tests. Thirteen pre-existing local UpFork API tests were skipped because their separate local API harness was unavailable. The UpFork repository ran its authenticated HTTP catalog drill against real PostgreSQL. Both installed desktop scenarios passed using the final application archive, including the B1 routed-free filter regression. A subsequent run against the final compressed installer repeated the A1.3 scenario with normal sign-in/sign-out, clean light/dark captures, catalog add/remove, offline recovery, schema mismatch, favourites, filtering, forged hosted reference rejection and retained BYOK. Its temporary installation was uninstalled and the isolation reporter verified no Cairn processes or ports remained and the user's data directory was untouched. The compressed test installer and portable distribution passed the existing size gates and generated their checksums.

## A10.4

The picker requests the optional account representation with `X-Cairn-Details: 1`. A schema 1 server that ignores the header still supplies the original preview. The current snapshot shows the Cairn and Studio plans for the signed-in account, their separate usage windows and local reset times. Each hosted model can show retail components, included units and plan limits. Free pool eligibility comes from the current offer. Personal free models require known zero input and output prices. Prices for personal models use USD per million tokens.

The account snapshot is memory-only. Sign-out, account changes, expiry and authentication errors invalidate it. During a transient outage the picker hides balances and pricing and keeps only bounded previews. Hosted rows remain disabled while the gateway reports executionEnabled=false. Existing BYOK and Auto behavior continue to work. A supported personal model can use a saved reasoning preference for session requests. Default leaves the provider in control. Voice rechecks availability before recording, and the server checks it again on submission.

The OpenAI Blossom is bundled from the [official brand kit](https://openai.com/brand/). Other recognized marks use the existing local asset set. Unknown brands use a neutral icon. No icon URL is accepted from remote data.

For a local upgrade check, use the existing update manifest and installer checks in `docs/WINDOWS-DISTRIBUTION.md`. Run `pnpm typecheck`, `pnpm package:test`, then `pnpm test:e2e tests/e2e/a13-model-catalog.spec.ts`. The test package enables the inspector and must stay local. The test uses synthetic accounts and a disposable installation.

### A10.4 upgrade and quota boundaries

On Windows, set `CAIRN_PREVIOUS_BUILD` and `CAIRN_NEXT_BUILD` to the unpacked inspector builds of the previous and current revisions. Set `CAIRN_E2E_EXE` to a fresh path under the temporary directory such as `$env:TEMP\cairn-upgrade-$([guid]::NewGuid().ToString("N"))\Cairn.exe`. Stage the first build before Playwright checks the executable.

```powershell
$target = Split-Path $env:CAIRN_E2E_EXE
Copy-Item -LiteralPath $env:CAIRN_PREVIOUS_BUILD -Destination $target -Recurse -ErrorAction Stop
New-Item -ItemType File -Path (Join-Path $target '.upgrade-fixture')
pnpm test:e2e tests/e2e/a104-upgrade.spec.ts
```

The test stages the replacement and replaces the files at one disposable path between launches. It keeps the same temporary profile and verifies the saved provider and favourite. This exercises profile compatibility without running an installer against the Windows uninstall registry.

Studio and Cairn share the account and provider safety limits. The server takes the applicable safety caps from both policies and meters them against one provider bucket. User and user-model windows, included allowances and overage consent remain specific to each purpose. Before combining customer quotas, the product owner must specify which plans and services share each window, which cap wins when plans differ, how existing usage and reset anchors carry over, and how included units and overage are charged to each product. Until then the picker reports separate balances.
