---
name: release-notes
description: Write release notes from a list of merged changes, grouped by kind, in plain language for users. Use when the user asks for release notes, a changelog entry or a summary of what changed in a version.
license: Apache-2.0
metadata:
  author: example-org
  version: "1.2"
---

# Release notes

## When to use this skill

Use it when someone asks for release notes, a changelog entry, or "what changed in this version".

## Steps

1. Collect the merged changes since the last release (commit subjects or pull request titles).
2. Group them under **Added**, **Changed**, **Fixed** and **Removed**. Leave out changes that only touch tests or tooling.
3. Rewrite each line for a user: say what they will notice, not how it was built.
4. Put breaking changes first, under **Breaking**, with what the user must do.
5. If `scripts/group.py` is available, it groups conventional commit subjects for you:

   ```bash
   python scripts/group.py < changes.txt
   ```

See [reference.md](reference.md) for the wording guide.
