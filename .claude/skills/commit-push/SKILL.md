---
name: commit-push
description: Commit the current working-tree changes and push them to the current branch's remote. PM-invoked only.
disable-model-invocation: true
argument-hint: "[optional commit message]"
allowed-tools: Bash(git status:*), Bash(git diff:*), Bash(git add:*), Bash(git commit:*), Bash(git push:*), Bash(git fetch:*), Bash(git rev-parse:*), Bash(git log:*), Bash(git branch:*)
---

# Commit and push

The PM typed `/commit-push`. That is their approval to commit and push the current changes now. Do not ask again for that approval.

## Current state

- Branch: !`git branch --show-current`
- Status: !`git status --short`
- Diff summary: !`git diff HEAD --stat`

## Steps

1. If there are no changes, say so and stop.
2. Stage the changed and untracked files by explicit path. Never stage secrets or local-only files: `.env*`, credentials, keys, `.claude/settings.local.json`, `.workflow-usage/`, `node_modules/`, `venv/` or `__pycache__/`. If such a file appears, leave it out and tell the PM.
3. Write the commit message:
   - Use `$ARGUMENTS` if the PM gave one.
   - Otherwise write a short conventional message (`feat`, `fix`, `docs`, `chore`) from the diff. Include the tracker task number, for example `(#68)`, when the change clearly belongs to one.
   - End the message with the attribution lines required by the current session instructions.
4. Commit, then `git push origin <current branch>`. Never force-push and never skip hooks. If the push is rejected, stop and report it. Do not rebase or merge without the PM.
5. Run `git fetch` and confirm that `HEAD` equals the remote branch.
6. Report in at most 5 lines: the commit hash, branch, files committed, anything left out, and that a push to `main` triggers both Vercel production builds. Do not claim the deployment is live.

This command does not change tracker status or Trello. Those stay with the normal handoff rules in `CLAUDE.md`.
