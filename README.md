# Triage Agent — Jira Smart Triage Rovo Agent

A Forge app for **Codegeist 2026**, submitted in **Apps for Software Teams**,
also targeting the **Best Agents** and **Best MCP** bonus prizes.

It triages Jira issues with full context: it reads the issue, related
Confluence pages and team context, scores priority, recommends an owner, and
drafts a fix plan. The same five tools are exposed externally through MCP.

## What it does

- **Jira issue panel** (`jira:issuePanel`): every issue gets a deterministic
  triage score out of 100 and a priority band (P0-Critical ≥ 80, P1-High
  60–79, P2-Medium 40–59, P3-Low < 40), with the reasons listed so the score
  is explainable, not a black box.
- **Deterministic scoring** — five dimensions, no LLM call needed for the
  score itself: Impact 35 + Age 20 + Activity 15 + Blast radius 15 +
  Freshness 15. Impact adds issue-type bonuses (Bug +10, Story +2) and
  urgency keywords (+5 each, capped at +15, whole-word matched, negations
  such as "low urgency" / "not urgent" excluded). Keywords include
  `urgent`, `crash`, `blocking`, `blocker`, `white screen`, `blank page`,
  plus Chinese keywords for login failure and white screen (also matched
  as substrings).
- **Rovo Agent** (`rovo:agent` + two `rovo:skill` playbooks) with five
  read-only tools, usable from Rovo Chat, `/ai`, and Automation:
  `get-issue-context`, `score-issue`, `suggest-assignee`,
  `draft-fix-plan`, `list-open-issues`.
- **MCP** (`rovo:mcp`): the same five tools are exposed at
  `https://mcp.atlassian.com/forge/7c792d8e-e333-42cd-970f-6f6da42147e0`
  for external MCP clients (exposure must be enabled by a site admin under
  Admin → Connected apps).

## Verified status (2026-12-02)

- Version **2.12.0**, deployed to **development (Forge 2.12.0) and production (Forge 2.4.0)**.
- Unit tests: **29/29 passing** (`npm test`, Node built-in runner).
- `forge lint`: no issues.
- Jira Priority now dominates Impact: Highest and Critical map to 45 points, so a Highest-priority issue can no longer score as low as P2 (MOBL-37: 55 P2 → 61 P1 after the fix).
- Live panel verified on a test site (`sbcseee.atlassian.net`, project Test Triage, 19 open issues): SCRUM-4 **82/100 P0-Critical**, six P1 (66–79), five P2 (42–55), seven P3 (24–38). SCRUM-26 still proves negation works ("Low urgency" scores no urgency keywords).
- Rovo Chat verified end-to-end on the Forge demo site (`one-atlas-fzur.atlassian.net`, MOBL project): the Triage Agent answered all three prompts — triage (top issue MOBL-37 **61/100 P1-High**), owner recommendation (Mitch Davis), and a 5-step fix plan. Tools invoked: List open issues, Get issue context, Score issue priority.
- MCP verified end-to-end with a real MCP client (MCP Inspector + Atlassian OAuth): all 5 tools called successfully; `score-issue` on SCRUM-4 returned **82 P0**, matching the panel. Tool names carry the `_development` suffix on the dev install; production serves `_production`.
- Not verified: CQL-based Confluence lookup (`get-issue-context` returns no related pages on the test data). Teamwork Graph is not implemented.

## Install

Production installation link (Distribution → Sharing): _to be added once
distribution is enabled in the Developer Console — see the Devpost
submission for the live link._

Requires a Jira site (and Confluence, for the Confluence half of the
install). All scopes are read-only by design.

## Run it locally

```bash
node --version   # 22.x or 24.x
npm install      # install @forge/api, @forge/react, @forge/bridge, @forge/resolver
npm test         # scoring unit tests, no account or network needed
```

## Deploy

```bash
npm install -g @forge/cli
forge login                 # Atlassian account email + API token
forge deploy -e development # or -e production
forge install               # install to a site; re-run with --upgrade after manifest changes
forge lint                  # must pass before submitting
```

## Repo layout

```
manifest.yml                  # rovo:agent / rovo:skill / rovo:mcp / action / jira:issuePanel
src/
  index.js                    # 5 action handlers + issue-panel resolver (getTriage)
  scoring.js                  # deterministic scoring algorithm (pure functions)
  context.js                  # Jira / Confluence / Teamwork Graph data fetching
  frontend/index.jsx          # Jira issue panel (UI Kit, read-only)
skills/
  triage-playbook/SKILL.md    # triage playbook for the agent
  fix-drafter/SKILL.md        # fix-plan playbook for the agent
resource/agent/prompts/       # agent prompt (resource file, keeps manifest < 200 KB)
tests/scoring.test.js         # scoring unit tests
PRIVACY.md                    # privacy policy
TERMS.md                      # terms of service
```

## Notes / limitations

- `POST /rest/api/3/search/jql` and Confluence CQL search are implemented
  but not yet verified live against the test site (marked TODO-VERIFY in
  code); they are exercised after the Rovo trial is opened.
- Teamwork Graph uses a curated-query placeholder (`echo` connectivity
  check) until a curated query is built in the Query Builder.
- The Rovo agent cannot be assigned Jira work items — that capability
  belongs to `rovo:agentConnector` for externally hosted agents, which this
  app intentionally does not include. It works through Rovo Chat, `/ai`,
  and Automation.

## Privacy & terms

- [Privacy Policy](PRIVACY.md) — the app does not store personal data.
- [Terms of Service](TERMS.md) — provided as-is for the Codegeist 2026
  demonstration, free to use, no warranty.
