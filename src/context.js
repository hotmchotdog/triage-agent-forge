/**
 * context.js — gather evidence for triage from Atlassian APIs.
 *
 * All calls use the Forge authenticated fetch APIs from `@forge/api`
 * (`api.asUser().requestJira / requestConfluence / requestTeamworkGraph`),
 * as documented in the official Forge "Atlassian app REST APIs" and
 * "Call the Teamwork Graph API" docs. Calls run as the current user, so
 * the agent only ever sees data that user is allowed to see.
 *
 * API VERIFICATION STATUS (see PLAN.md for the full table):
 * - GET /rest/api/3/issue/{key} — standard Jira Cloud REST API v3;
 *   Forge docs state only /rest/api/3 paths are supported by `forge lint`.
 * - POST /rest/api/3/search/jql — current Jira search endpoint. MUST be
 *   re-verified with `forge lint` + a live dev-site run before submission.
 * - GET /wiki/rest/api/content/search?cql= — Confluence CQL search (v1).
 *   MUST be re-verified against the Confluence REST API docs on the dev
 *   site; v2 may be preferred. If it fails, fall back to Teamwork Graph
 *   page queries.
 * - requestTeamworkGraph — MUST use a curated query or a persisted Cypher
 *   query saved in Query Builder. Raw `cypherQuery` is unavailable to new
 *   apps (official Teamwork Graph docs). `queryTeamworkGraph()` below
 *   takes the caller-supplied GraphQL string; the placeholder in
 *   src/index.js uses the `echo` connectivity query until a real curated
 *   query is saved. Never ship a made-up Cypher query.
 */

import api, { route } from '@forge/api';

function check(response, what) {
  if (!response.ok) {
    throw new Error(`${what} failed: HTTP ${response.status}`);
  }
  return response.json();
}

// Fetch one Jira issue by key, with the fields triage needs.
export async function fetchIssue(issueKey) {
  const response = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}`, {
      headers: { Accept: 'application/json' },
    });
  return check(response, `Fetch issue ${issueKey}`);
}

// Search Jira issues with JQL. Returns the raw search response.
// TODO-VERIFY: POST /rest/api/3/search/jql on the dev site before
// submission (see header comment).
export async function searchIssues(jql, maxResults = 20) {
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jql,
      maxResults,
      fields: [
        'summary',
        'status',
        'priority',
        'assignee',
        'components',
        'labels',
        'created',
        'updated',
        'comment',
        'issuelinks',
        'subtasks',
      ],
    }),
  });
  return check(response, 'Search Jira issues');
}

// Search Confluence pages by CQL text search.
// TODO-VERIFY: against the Confluence REST API docs on the dev site.
// If the v1 CQL endpoint is unavailable, use a Teamwork Graph page
// query instead — do not guess a v2 path.
export async function searchConfluencePages(query, limit = 5) {
  const cql = `text ~ "${query.replace(/"/g, '')}"`;
  const response = await api
    .asUser()
    .requestConfluence(route`/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}`, {
      headers: { Accept: 'application/json' },
    });
  const data = await check(response, 'Search Confluence pages');
  return (data.results || []).map((r) => ({
    id: r.id,
    title: r.title,
    type: r.type,
    url: r._links?.webui ? r._links.webui : null,
  }));
}

// Query Teamwork Graph with a caller-supplied GraphQL string.
// The caller MUST pass a curated query or a persisted Cypher query
// created in Query Builder
// (https://teamwork-graph.atlassian.com/query-builder).
// Returns { data, errors } or { data: null, errors } on failure —
// Teamwork Graph is best-effort context, never a hard failure.
export async function queryTeamworkGraph(graphqlQuery, variables = {}) {
  try {
    const result = await api.asUser().requestTeamworkGraph(graphqlQuery, variables);
    return result || { data: null, errors: [{ message: 'Empty Teamwork Graph response.' }] };
  } catch (error) {
    return { data: null, errors: [{ message: String(error?.message || error) }] };
  }
}

// Connectivity check for Teamwork Graph (official tutorial's `echo`
// query pattern). Use this in smoke tests before wiring real queries.
export async function testTeamworkGraphConnection() {
  return queryTeamworkGraph(`query { echo(message: "triage-agent") }`);
}

// How busy is one user right now? Counts their open issues via JQL.
export async function countOpenIssuesForUser(accountId) {
  const data = await searchIssues(`assignee = "${accountId}" AND statusCategory != Done`, 50);
  return data.total ?? (data.issues || []).length;
}
