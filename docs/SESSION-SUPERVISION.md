# Session supervision

Eligible top-level turns advertise native supervision tools on every request. The model chooses a tool through the provider adapter. A proposed independent session or follow-up needs a one-time approval showing the project, model and message. A supervised session has its own sidebar entry and runs in Manual mode. Status reads are limited to sessions created by the requesting supervisor on the same account.

Worker eligibility still depends on the orchestra setting, leader passport and available worker prices. Existing orchestra offers and standing permission apply. Delegated sessions cannot delegate again. A session operation blocks shell commands in the same turn. Before a model selects a native tool, ordinary shell permissions apply. The model receives instructions to avoid shell probing, including when delegation is unavailable.

The supervisor receives the names and IDs of eligible local projects and enabled model keys for its account. These metadata are part of the model request. The project list excludes folders with a saved start-session denial. Tool calls use registered project identifiers or names.

## Remaining language-dependent behavior

The focused tool set in `packages/tools/src/index.ts` still uses first-message keywords for web, browser, desktop, Git and GitHub tools. The desktop and shutdown additions in `agent.ts` also use current-message keywords. Skill selection, Git context, MCP status and greeting handling have text-based heuristics. Those paths are independent of session supervision.

The local offline launcher redirects UpFork and connectivity checks to loopback. Studio plan visibility requires an online account catalog. Offline catalog previews omit account details. Voice requires available service quotes and connectivity. Local provider fixtures can still be used with a fresh profile.
