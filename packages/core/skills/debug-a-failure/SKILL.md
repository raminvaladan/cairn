---
name: debug-a-failure
description: Find and fix the cause of a failing test, build, type check or error message step by step. Use when a check fails, a command prints an error, or something does not work as expected.
---

# Debug a failure

1. Read the whole error. Find the first line that names a file and a line number.
2. Open that file at that line. Read the code around it before changing anything.
3. Say in one sentence what you think the cause is.
4. Make the smallest change that fixes that cause. Do not weaken or delete the check that failed.
5. Run the same check again. If it still fails, read the new error: it may be a different one.
6. If the same error comes back twice, stop guessing. Read more of the code, or add one print or log line to see
   what really happens, then try again.
7. When it passes, remove any print or log line you added.

Never change a test only to make it pass unless the test itself is wrong. If it is, say why.
