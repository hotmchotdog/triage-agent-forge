---
name: fix-drafter
description: Draft a fix plan for a Jira issue — likely areas, ordered steps, tests to run, and risks — when a user asks how to fix an issue or for a plan to resolve it.
allowed-tools: get-issue-context draft-fix-plan
---

# Fix-plan playbook

Use this skill when the user asks how to fix a Jira issue, or for a plan
to resolve it. Do not use it for triage or assignment (use
`triage-playbook`).

## Steps (in order)

1. **Identify the issue.** Same rule as triage: use the key the user
   gave, or confirm the issue first via `list-open-issues`. Never guess.
2. **Gather context.** Call `get-issue-context` once. Note the components,
   labels, and related Confluence pages. These are the only evidence you
   may use for "likely areas".
3. **Draft the plan.** Call `draft-fix-plan` and present its steps,
   tests, and risks in order. Keep the plan to at most 5 steps.
4. **Present the result** in this shape:
   - Issue key + priority band
   - Likely areas (from components / related docs only)
   - Steps (numbered, in order)
   - Tests to run
   - Risks, including what to check before merging

## Rules

- Never name a file path unless linked code or a related doc actually
  mentions it. If no linked code exists, say "No linked code was found"
  and make step 1 "reproduce the issue and ask the reporter for
  reproduction steps".
- Never claim a fix is tested or verified. The plan is a draft; the
  human (or a CI run) verifies it.
- The plan is read-only advice. Do not edit the issue, create a branch,
  or open a pull request as part of this skill.
