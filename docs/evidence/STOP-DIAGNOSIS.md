# The two stopped turns: what the log records

Read-only evidence for the question "the model stopped twice in the middle of my work: was it the provider's service
or Cairn?". It answers from the person's own `cairn.db`, not from a fixture.

**Where.** `%APPDATA%\Cairn\cairn.db`, table `events`, session `01M8Y0WA34T7W3MKHMZRTSEK4M` (the app's own session for
2026-12-03, mode `bypass`). Read with `node:sqlite` in read-only mode by `extract.mjs` (temporary tooling under `artifacts/`, which Git ignores). Nothing was
modified.

**What is reproduced here.** Only structure: the event number, its time, its type, the reason, the tool's name, the
call id, whether the call succeeded, and a shortened SHA-256 of the output. **No tool output text is copied**, because
that session's subject matter is a wallet file and passphrases. The hash is what proves the point: two reads with the
same hash returned byte-identical text.

**Where the extract lives.** The reader script is `artifacts/stop-evidence/extract.mjs` (temporary tooling, kept out of
Git by `.gitignore`); this document is the kept record of what it printed. Re-run it with:

```powershell
node --disable-warning=ExperimentalWarning artifacts/stop-evidence/extract.mjs
```

## The two stops

Both are the same: `turn.ended` with `reason: "loop_detected"`, raised by Cairn's own loop guard
(`packages/core/src/context/loop-detector.ts`) when three `browser_read` calls in the last eight completed tool results
have the same canonical input (`{}`) and the same success/output hash. The tables list the calls that matter, not every
event in the window; the full print-out is one command away (above).

### Stop 1 — `13:55:26.230Z`, seq 1207, after 28 steps

| seq | time | event | detail |
|---|---|---|---|
| 1148 | 13:53:12 | `browser_open` | ok |
| 1153 | 13:53:31 | `browser_read` | ok, hash `c0ff2bb436e4aba7` |
| 1162 | 13:53:57 | `browser_screenshot` | **failed** |
| 1167 | 13:54:27 | `browser_click` | ok, hash `87a556cdbb219535` |
| 1172 | 13:54:43 | `browser_read` | ok, hash **`c0ff2bb436e4aba7`** (unchanged) |
| 1198 | 13:54:59 | `browser_click` | ok, hash `8b5372758bd59bf2` |
| 1203 | 13:55:26 | `browser_read` | ok, hash **`c0ff2bb436e4aba7`** (unchanged) |
| 1206 | 13:55:26 | `loop.detected` | `kind: repeated_call`, three read call ids |
| 1207 | 13:55:26 | `turn.ended` | `reason: loop_detected`, `steps: 28` |

### Stop 2 — `14:12:01.630Z`, seq 1361, after 9 steps

The person pressed Continue at `14:07:45` (seq 1209). The next turn stopped the same way:

| seq | time | event | detail |
|---|---|---|---|
| 1236 | 14:08:13 | `browser_click` | ok, hash `8b009bb76b307e85` |
| 1243 | 14:08:24 | `browser_read` | ok, hash **`c0ff2bb436e4aba7`** |
| 1302 | 14:09:58 | `browser_click` | **failed** |
| 1307 | 14:10:16 | `browser_read` | ok, hash **`c0ff2bb436e4aba7`** |
| 1351 | 14:11:12 | `browser_click` | ok, hash `8b009bb76b307e85` |
| 1357 | 14:12:01 | `browser_read` | ok, hash **`c0ff2bb436e4aba7`** |
| 1360 | 14:12:01 | `loop.detected` | `kind: repeated_call`, three read call ids |
| 1361 | 14:12:01 | `turn.ended` | `reason: loop_detected`, `steps: 9` |

The same hash `c0ff2bb436e4aba7` appears in both stops: the page never changed across either turn.

## Whose fault: Cairn's, not the provider's

1. **The stop reason is Cairn's own.** `loop_detected` is written by `detectLoop`, by code over the log, never by the
   provider. A provider that refused or failed would end the turn as `error` with its own `ProviderFailure`, or the
   session would wait (`work.waiting`); neither event appears in either window.
2. **The provider answered every time.** Each `browser_read` returned `ok: true` with a full output (1,687 characters,
   identical hash). A provider error would have failed the call, not returned the page.
3. **The provider's own trouble that day is separate**, and it recovered without stopping the work: `core.log` records
   `provider_overloaded` waits at `13:18:27` (recovered after 5,011 ms), `17:05:39` and `16:32:50` (a `question` waiting
   on a replacement model, answered by the person with `model.switched`). None of these is at 13:55 or 14:12.

## What the guard was reacting to, and what it was not

The guard's rule was right about the reads: they really did return the same text three times. What it could not see is
**why** the page never changed: a `browser_click` that reports `ok: true` while leaving the page exactly as it was. So:

- **Cairn's loop guard fired correctly** on the evidence it holds.
- **Cairn's `browser_click` is the upstream cause**: it reports success without confirming any effect, so the model
  retries the only observation it has (`browser_read`), and the guard stops the turn.
- **The provider contributes nothing** to either stop.

## What is fixed, and what is still open

- **Fixed (commit `fae0e0d`):** a false positive of the same family — a read snapshot that returns to an earlier value
  through a successful `browser_open` used to be counted together with the earlier reads and stopped the turn with the
  work done. The guard now resets only its own matching read evidence after a later successful read with the same
  input and a different output; three identical reads after progress still stop
  (`packages/core/src/session/browser.net.test.ts`, four tests).
- **Still open, and this is what the two stops above really show:** `browser_click`
  (`apps/desktop/src/main/browser-pane.ts`) still reports `ok: true` without checking that the page moved, and it has no
  fallback path. Reproduced while writing this: a one-button page whose counter increments on click reported
  `Clicked [1].` and the next `browser_read` still showed `count: 0`. That is the defect behind both stops. It is not
  fixed here, and no test yet covers it.
