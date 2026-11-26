# Privacy Policy — Triage Agent

Last updated: 2026-11-26.

Triage Agent is a Forge app built for the Atlassian Codegeist 2026
hackathon. This policy explains what data it touches.

## What the app does with data

- The app reads Jira issue data — title, description, comments, watchers,
  linked issues, subtasks, and components — plus related Confluence pages
  and team context, **inside Atlassian Cloud**, only to compute a triage
  score, recommend an owner, and draft a fix plan.
- All processing happens in Atlassian's Forge runtime. The app does **not**
  copy, store, or transmit personal data to any external server.

## What the app does NOT do

- **No storage of personal data.** The app does not write personal data to
  any database, file, or third-party service. Scores are computed on demand
  and returned in the response; nothing is persisted outside Atlassian.
- **No sharing with third parties.** No personal data is sold, shared, or
  sent to advertisers, analytics providers, or any other third party.
- **No tracking.** The app does not set cookies or run tracking scripts.

## Permissions

The app requests read-only scopes only (for example, reading Jira issues
and Confluence content). It cannot modify, delete, or reassign your data.

## Contact

Questions about this policy: open an issue at
https://github.com/hotmchotdog/triage-agent-forge/issues.
