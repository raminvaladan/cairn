# Origin of this fixture

`release-notes/` is a test fixture written for Cairn Code's P13 proofs, in the **open skill format as public skills are
written**: a folder holding `SKILL.md` with YAML front matter (`name`, `description`, and the optional `license` and a
nested `metadata` map), a Markdown body, and other files beside it (`reference.md`, `scripts/group.py`), linked from the
body by relative path. That is the layout of the public skills repositories (for example `anthropics/skills`) and of the
format's published description at agentskills.io.

Its text is original, written for the test: it is not a copy of any published skill. The tests load it and install it
and check that every byte arrives unchanged. `scripts/group.py` is never executed.
