# P19 guided review

Use the Windows setup or portable build from the same revision as this guide. The build is for local review.

## Prepare a small project

This PowerShell example creates a new temporary Git project. It needs Git and Node.js available in your terminal.

```powershell
$reviewProject = Join-Path ([IO.Path]::GetTempPath()) ('cairn-review-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $reviewProject | Out-Null
Set-Content -LiteralPath (Join-Path $reviewProject 'package.json') -Value '{"private":true,"scripts":{"test":"node --test"}}' -Encoding ascii
Set-Content -LiteralPath (Join-Path $reviewProject 'greet.cjs') -Value 'module.exports = (name) => `Hello, ${name}!`;' -Encoding ascii
@'
const test = require("node:test");
const assert = require("node:assert/strict");
const greet = require("./greet.cjs");
test("greets by name", () => assert.equal(greet("Ada"), "Welcome, Ada!"));
'@ | Set-Content -LiteralPath (Join-Path $reviewProject 'greet.test.cjs') -Encoding ascii
git -C $reviewProject init -q
$reviewProject
```

## Walk through the app

1. Open **Cairn help** from the question-mark button. Press `Esc` to close it. Try **Open Cairn help** in the command palette (`Ctrl+K`).
2. Add your provider key in the welcome screen or **Settings → Models and keys**. Test the connection. Open the project folder printed by PowerShell. Choose your lesson preference and confirm the detected `npm run test` check.
3. Choose your model and **Manual** mode. Send this prompt.

   > در فایل `greet.cjs` کلمهٔ Hello را به Welcome تغییر بده و آزمون‌ها را اجرا کن.

4. When the model requests permission, check the change and approve it once if it only replaces `Hello` with `Welcome`. Read the reply and look at how Persian prose and `greet.cjs` display together.
5. Open **Changes** and inspect `greet.cjs`. Open **Proof** and confirm the test passed with exit code `0`. The automated review uses a local scripted provider. A live model's wording and tool sequence can vary.
6. In **Settings → Appearance**, switch between Light and Dark. Reopen the session, Proof, and Help to review the same content in both themes.

To replay the installed review with a local provider and collect both themes, run `pnpm package:test`, then `pnpm test:e2e p19.spec.ts`. Individual frames are saved under `artifacts/p19/screens/`.
