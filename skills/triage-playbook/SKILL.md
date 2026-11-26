---
name: triage-playbook
description: Triage a Jira issue end to end — gather context, score priority, and recommend an owner — when a user asks to triage, prioritise, or assign a Jira issue.
allowed-tools: get-issue-context score-issue suggest-assignee
---

# Triage playbook

Use this skill when the user asks to triage, prioritise, or assign a Jira
issue. Do not use it for drafting fix plans (use `fix-drafter`) or for
general questions about a project.

## Steps (in order)

1. **Identify the issue.** If the user gave an issue key (for example
   `PROJ-123`), use it. If they described an issue without a key, call
   `list-open-issues` for the project first and ask the user to confirm
   which issue they mean. Never guess a key.
2. **Gather context.** Call `get-issue-context` once with the issue key.
   Read the summary, status, priority, labels, components, and related
   Confluence pages. If the context says no related page was found, say
   so — do not invent documentation.
3. **Score it.** Call `score-issue` with the same key. Report the score
   (0–100) and the band (`P0-Critical`, `P1-High`, `P2-Medium`,
   `P3-Low`), plus every reason the action returned.
4. **Recommend an owner — only if the user asked for one.** Call
   `suggest-assignee` and present the top 2 candidates with their scores
   and reasons. If the candidate list is empty, say no suitable owner
   was found in recent project history and ask the user who should own it.
5. **Present the result** in this shape, and nothing else:
   - Issue key + summary + current status
   - Priority band and score, with the top 3 reasons
   - Recommended owner (if asked) with reasons
   - What is missing (for example: no priority set, no related doc)

## Rules

- Read-only: this skill never edits, comments on, or reassigns an issue.
  If the user asks to apply the triage, explain that applying is a
  separate, explicit step (Phase 2) and ask for confirmation first.
- Never invent file paths, owners, or documentation links. Every claim
  must come from a tool result. If a tool returns an error, report the
  error and stop — do not retry the same call more than once.
- Keep the answer short. Triage output is a summary, not an essay.
