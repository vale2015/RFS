# Agentic development: proposed presentation additions

Proposed content for [RFS Agentic Workflows](../../docs/presentations/RFS_Agentic_Workflows.html). The presentation already explains the AI team, the task flow, the seven builder/reviewer pairs, token measurement, model routing and research intake. The additions below show how the agents work in practice: safeguards, real examples and results. Do not put dates in new presentation content.

Status: proposals only. The PM reviewed items 1–4 in the presentation and chose to keep the presentation as it was.

## High value

1. **A real task, start to finish.** Follow one feature through the whole workflow: #81 staff registration, built in four phases (database migration and plan, then security controls, then profile/document/costing services, then forms and document panel). Show which agent did each phase, what the reviewer checked and where the PM signed off. This is a concrete example to sit beside the abstract flow diagram.
2. **What the reviewers caught.** Add a small "caught before release" panel using the #81 reviews: the data review found an old chat-draft size limit still in place; the security review found four upload-check issues and then a PDF check that a crafted file could slow down; the screens review found three form defects and a broken reload. Each passed after fixes. (Correction: the #8 review passed first time, so #8 is not an example here.)
3. **Safeguards and human control.** Make the limits easy to see in one slide or table:
   - Reviewers cannot edit files.
   - Each engineer agent has its own list of permitted tools (#68 action 13).
   - Deployments, production data changes and changes to protected branches need specific PM approval.
   - A defect goes back for fixing at most twice; after that it is reported to the PM.
   - Secrets and staff/customer records never go into agent briefs or Trello comments.
4. **How context is managed.** Show how each agent starts fresh: a current-state index, a task packet briefing capped at 500 words, a handoff of at most 200 words and a context handover note. This explains why agents working one at a time don't lose track of the work.

## Medium value

5. **Skills library.** One grid showing the 17 reusable procedures in `.claude/skills/` (triage, implementation per area, QA, security review, backlog handoff, Trello sync, token analysis). Agents follow written procedures, not improvised ones.
6. **Tracker, Git and live service kept separate.** A visual showing that written code, a Git push, an applied database change, a live deployment and PM acceptance are five different states. A task is Done only when it has evidence for the states that apply to it.
7. **Moving the runtime.** A short before/after panel on #72: the development runtime moved from Codex to Claude Code, the roles became subagent definitions with fixed model and effort settings, and a routing check rejects drift from the model plan.
8. **Measured improvement loop.** Expand the token section with one before/after result from a fresh-session measurement of optimisation actions 10–12, if the figures support a claim. Otherwise keep the current wording that savings are not yet shown.

## Optional

9. **Lessons and limits.** A frank slide covering what agents still need humans for (scope, acceptance, approvals, external services), where measurement coverage is partial, and what didn't work the first time.
10. **Scale at a glance.** A row of stat tiles for agents, skills, specialist areas and commits on `main`, using counts checked against the repository when the slide is made.

## Before adding

- Check each fact against the tracker and Git at the time of editing. Item 10 needs fresh counts.
- Keep the existing non-technical tone and diagram style.
- Leave out dates, as the PM asked.
