# Cairn Code

Cairn Code is a Windows desktop coding agent by UpFork. Open a project, choose a model, and describe a task. Watch the work in the session, inspect the diff in Changes, and read the checks that actually ran in Proof.

- [User guide](docs/USER-GUIDE.md) covers setup, sessions, permissions, project tools, and recovery.
- [Guided review](docs/REVIEW-P19.md) walks through a small Persian-language task and the evidence it produces.
- [Windows distribution](docs/WINDOWS-DISTRIBUTION.md) covers the setup and portable packages.

## Build from source

Use Windows, Git, Node.js 22.12 or later, and the pnpm version pinned in `package.json`.

```powershell
pnpm install --frozen-lockfile
pnpm --filter @cairn/desktop dev
```

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the workspace checks. Run `pnpm package` to build the Windows installer and portable executable under `apps/desktop/release/`.

See [Architecture](docs/ARCHITECTURE.md) for the workspace layout and [Build rules](docs/BUILD-RULES.md) for the desktop test setup. The repository is licensed under [Apache-2.0](LICENSE).
