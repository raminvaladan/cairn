# Verify the version before investigating a fix

Before reading implementation files, interpreting logs, or claiming a fix works, establish which code the user ran and which checkout you are about to inspect. Repeat the check when changing directories, worktrees, or builds.

Run these commands from the candidate checkout and record the results together.

```sh
git rev-parse --show-toplevel
git branch --show-current
git rev-parse HEAD
git status --short --branch
node -p "require('./apps/desktop/package.json').version"
```

A blank branch means detached HEAD. Report local changes and untracked files that affect the result. A directory name is never a version. For an installed app, compare its reported version and available build or release evidence with the checkout. A version string alone cannot identify a commit. If the installed revision is unknown, label the conclusion as source-only.

For a question about the latest main, refresh the remote reference with `git fetch origin main` and compare `git rev-parse HEAD` with `git rev-parse origin/main`. If offline, say the remote is unverified. If the revisions differ, inspect the requested revision in a separate worktree or use `git show <revision>:<path>`. Preserve local changes. Never silently mix files from different revisions.

Compare the known failing revision with the target using `git diff --name-status <before> <target>`. Read the current code for every relevant stage, including the caller, provider, recovery path, UI and regression tests. A search for the expected fix alone can miss a second mechanism.

For output limits, distinguish the per-request token budget from automatic continuation and the step checkpoint. To prove continuation, force a cut with a scripted provider, check the next request and verify the original text survives without duplicated tools or missing fragments. A complete reply alone proves neither a higher budget nor continuation. Quote measured usage only when available. Distinguish simulated tests from live results.

Include the checkout, version, commit, relevant file locations, test evidence and unresolved uncertainty in the report.
