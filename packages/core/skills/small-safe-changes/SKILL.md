---
name: small-safe-changes
description: Change existing code in small steps that keep it working, with a check after each step. Use when editing, refactoring or adding a feature to an existing project.
---

# Small, safe changes

1. Before you edit, read the file and the places that call the code you will change.
2. Change one thing at a time. A step should be small enough to undo in one go.
3. After each step, run the project's checks (type check, lint, tests). Fix a failure before the next step.
4. Keep the existing style of the project: its names, its formatting, its folder layout.
5. Do not rename, move or reformat code you were not asked to touch.
6. When you add behaviour, add or update a test that shows it works.
7. At the end, list the files you changed and what each change does.
