# Cairn Code user guide

## Run your first task

1. Open Cairn Code. Use **Add a key** in the welcome screen, or **Settings → Models and keys** later. Choose your provider. For an OpenAI-compatible provider, enter its API base URL as well. Select the discovered models you want available.
2. Use **Test connection** to check the key and provider. You can also sign in to UpFork to use its available account and knowledge features.
3. Open a folder or create a project. Choose whether Cairn may keep lessons from this project. When Cairn finds project checks, review their commands before confirming them.
4. Choose a model and mode in the composer. **Manual** asks before edits and commands. Start with one small change and describe what success looks like. Review criteria and requests as they appear.
5. Open **Changes** to read the diff. Open **Proof** for the criteria and the checks that ran. An absent or skipped check provides no passing result. **Output** shows the commands the agent ran and their output.

Choose the question-mark button in the top bar for help inside the app. The guide and keyboard shortcuts are available offline.

## Work in a session

- Use **New session** to start another task. The sidebar lists sessions by environment. Search finds archived sessions, and the session menu lets you rename, pin, or archive a session.
- A session uses the folders in its environment. Open **Environments** to manage folders, optional Git worktrees, and environment variables used by commands.
- Expand a row in the timeline to read its details. Use **Tasks** for the model's plan and **Context** to see what the model receives. Pin items you want kept through compaction or drop items you no longer want included.
- Use **Waiting for you** to find permission requests, questions, and held checks. Open a row to go to its session. Use **Overnight board** to see queued, running, and finished work across sessions.
- Use **Browser** to open a project page. Use **Changes → Git** for repository status and Git actions. Inspected changes and a passing proof can help you decide when to commit.
- Write naturally in Persian or English. The interface is English. Persian paragraphs, lists and tables read right to left, while code stays left to right and its Copy button preserves the original characters.

## Knowledge and account controls

Use **Memory** to see and manage remembered facts, **Project knowledge** to inspect project notes and maps, **Skills** to manage instructions the model can use, and **MCP servers** to configure connected tools and their permissions. In **Settings**, review the controls for UpFork knowledge, lesson sharing, memory, and each project's overrides.

The selected model provider receives requests containing the instructions and context used for the task. Provider keys are kept in Windows secure storage and sent to their provider. With UpFork knowledge enabled, Cairn sends search terms to look up lessons. Sharing a drafted lesson requires your action. A settings export excludes keys and sign-ins.

## Recover from a problem

| What you see | What to do |
| --- | --- |
| A key is rejected | Check the key and provider base URL in **Models and keys**, then test the connection again. |
| The provider can't connect | Open **Settings → Network** to check the proxy. A session waiting for the connection shows its current reason in the timeline. |
| Cairn is waiting for you | Open **Waiting for you**, choose the row, and answer in its session. |
| The checks failed | Expand the failed check in **Proof** or the timeline, then inspect its output and the diff before following up. |
| An old session is missing from the sidebar | Search by title or project. Archived results appear in search and can be restored. |

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` | New session |
| `Ctrl+K` | Command palette |
| `Ctrl+,` | Settings |
| `Ctrl+B` | Toggle sidebar |
| `Ctrl+J` | Toggle right panel |
| `F6` / `Shift+F6` | Move between visible workspace regions |
| `Esc` | Close the current dialog or picker |
