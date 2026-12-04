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
 * - POST /rest/api/3/search/jql — current Jira search endpoint.
 *   VERIFIED LIVE 2026-11-26 via the 2.9.0 panel test (see
 *   searchIssues below). `forge lint` also passes on it.
 * - Confluence search is v1 CQL ONLY — there is no v2 search endpoint
 *   (verified against the official Confluence Cloud REST API v2
 *   reference, 2026-12-03: v2 covers pages/spaces/labels/comments,
 *   search still lives on v1). Two documented v1 endpoints are tried
 *   in order: GET /wiki/rest/api/content/search (the path in the
 *   official Forge requestConfluence example) and then
 *   GET /wiki/rest/api/search (same CQL, results nested under
 *   `result.content`). Both need the classic `search:confluence`
 *   scope, already in manifest.yml — no scope change.
 * - ENCODING BUG FIXED 2026-12-03: `route` already applies
 *   encodeURIComponent to interpolated query values (Forge docs,
 *   "Path construction (route)", and the installed @forge/api
 *   safeUrl.js). The old code ALSO called encodeURIComponent(cql),
 *   so Confluence received a double-encoded query
 *   (`text%2520~%2520...`) — invalid CQL, rejected or empty. The fix
 *   passes the raw CQL string to `route` and lets it encode once.
 *   This is the most likely cause of the empty-context gap: the
 *   failure was swallowed by getIssueContext's try/catch, so a broken
 *   search was invisible. Live verification on the demo site is still
 *   pending (see searchConfluencePages).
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
// VERIFIED LIVE 2026-11-26: the 2.9.0 panel test clicked "View owner
// recommendation" and reached the empty-candidates success branch (not an
// error), which only happens when this POST returns —
// suggestAssignee's searchIssues call succeeded on the dev site.
// (Earlier TODO-VERIFY predates that test; kept here as the evidence.)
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

// Jira descriptions and comment bodies come back as Atlassian
// Document Format (ADF) — a nested { content: [...] } object whose
// leaf nodes carry `text` — not a plain string. Extract plain text
// from either shape. (Same shape as the private extractText in
// src/scoring.js, kept local here so scoring stays untouched.)
function adfToText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(adfToText).join(' ');
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (Array.isArray(value.content)) return value.content.map(adfToText).join(' ');
  }
  return '';
}

// Map one /wiki/rest/api/content/search result row to a page.
function mapContentSearchRow(r) {
  return {
    id: r.id,
    title: r.title,
    type: r.type,
    url: r._links?.webui ? r._links.webui : null,
  };
}

// Map one /wiki/rest/api/search result row — the content object is
// nested under `content`, with an optional top-level `url`.
function mapSearchRow(r) {
  const c = r.content || r;
  return {
    id: c.id,
    title: c.title,
    type: c.type,
    url: c._links?.webui ? c._links.webui : r.url || null,
  };
}

// Search Confluence pages by CQL text search.
//
// Returns { pages, source, error } instead of throwing: the caller
// (getIssueContext) needs to know WHY Confluence contributed nothing
// so it can say so and fall back to Jira-side evidence, instead of
// silently returning [] as the old try/catch did.
//
// Fallback chain (both endpoints are documented v1 CQL search —
// Confluence REST API v2 has NO search endpoint, so there is no v2
// step; Teamwork Graph is dead code and is NOT used here):
//   1. GET /wiki/rest/api/content/search — the path in the official
//      Forge requestConfluence example.
//   2. GET /wiki/rest/api/search — the other documented v1 CQL
//      endpoint; tried when (1) errors OR returns zero results, since
//      the two endpoints index content differently.
// `source` is 'content-search' | 'search' | null. `error` is the last
// failure message, or 'no pages matched' when both endpoints answered
// with zero results.
//
// LIVE VERIFICATION STILL PENDING: no live Confluence call has ever
// succeeded from this app, and the demo site's Confluence space may
// simply hold no pages — an empty result does not by itself prove the
// endpoint is broken. Verify on the demo site by pointing a test
// issue summary at a real Confluence page title and confirming
// `confluencePages` is non-empty with `confluenceSource` set.
export async function searchConfluencePages(query, limit = 5) {
  if (!query || !String(query).trim()) {
    return { pages: [], source: null, error: 'no search keywords' };
  }
  // Strip characters that would break out of the quoted CQL string.
  // Pass the RAW cql to `route` — it encodes query values itself
  // (encodeURIComponent); pre-encoding double-encodes the query and
  // Confluence rejects it. See the header comment.
  const cql = `text ~ "${String(query).replace(/["\\\n\r]/g, ' ')}"`;
  let lastError = null;

  try {
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=${limit}`, {
        headers: { Accept: 'application/json' },
      });
    const data = await check(response, 'Search Confluence pages (content-search)');
    const pages = (data.results || []).map(mapContentSearchRow);
    if (pages.length > 0) return { pages, source: 'content-search', error: null };
  } catch (error) {
    lastError = String(error?.message || error);
  }

  try {
    const response = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=${limit}`, {
        headers: { Accept: 'application/json' },
      });
    const data = await check(response, 'Search Confluence pages (search)');
    const pages = (data.results || []).map(mapSearchRow);
    if (pages.length > 0) return { pages, source: 'search', error: null };
  } catch (error) {
    lastError = String(error?.message || error);
  }

  return { pages: [], source: null, error: lastError || 'no pages matched' };
}

// Gather Jira-side evidence for an issue from the already-fetched
// issue object — no extra API call except the related-issues JQL
// search, which only runs when `includeRelated` is true (the caller
// passes true when Confluence contributed nothing, so the common path
// costs no extra call).
//
// Returns { descriptionText, comments, linkedIssues, subtasks,
// relatedIssues }. Never throws: a failed related-issues search
// degrades to [] instead of breaking the whole context call.
export async function gatherJiraEvidence(issue, keywords, { includeRelated = false } = {}) {
  const descriptionText = adfToText(issue?.fields?.description);
  const comments = (issue?.fields?.comment?.comments || []).slice(-5).map((c) => ({
    author: c.author?.displayName || null,
    created: c.created || null,
    body: adfToText(c.body).slice(0, 500),
  }));
  const linkedIssues = (issue?.fields?.issuelinks || [])
    .map((l) => {
      const other = l.outwardIssue || l.inwardIssue;
      if (!other?.key) return null;
      return {
        key: other.key,
        summary: other.fields?.summary || null,
        type: l.type?.name || null,
        direction: l.outwardIssue ? 'outward' : 'inward',
      };
    })
    .filter(Boolean);
  const subtasks = (issue?.fields?.subtasks || []).map((s) => ({
    key: s.key,
    summary: s.fields?.summary || null,
    status: s.fields?.status?.name || null,
  }));

  let relatedIssues = [];
  const projectKey = issue?.fields?.project?.key;
  const issueKey = issue?.key;
  if (includeRelated && keywords && projectKey && issueKey) {
    // JQL `text ~ "a b c"` is a PHRASE search — the whole multi-word
    // string matches almost nothing live (2026-12-04: related came back
    // empty for SCRUM-4). Search per-word with OR instead.
    const terms = String(keywords)
      .split(/\s+/)
      .filter((w) => w.length > 3)
      .slice(0, 3)
      .map((t) => t.replace(/["\\\n\r]/g, ' '));
    if (terms.length > 0) {
      try {
        const textClause = terms.map((t) => `text ~ "${t}"`).join(' OR ');
        const data = await searchIssues(
          `(${textClause}) AND project = "${projectKey}" AND key != "${issueKey}" ORDER BY updated DESC`,
          5,
        );
        relatedIssues = (data.issues || []).map((i) => ({
          key: i.key,
          summary: i?.fields?.summary || null,
          status: i?.fields?.status?.name || null,
          priority: i?.fields?.priority?.name || null,
        }));
      } catch {
        relatedIssues = [];
      }
    }
  }
  return { descriptionText, comments, linkedIssues, subtasks, relatedIssues };
}

// Query Teamwork Graph with a caller-supplied GraphQL string.
// The caller MUST pass a curated query or a persisted Cypher query
// created in Query Builder
// (https://teamwork-graph.atlassian.com/query-builder).
// Returns { data, errors } or { data: null, errors } on failure —
// Teamwork Graph is best-effort context, never a hard failure.
//
// STATUS (2026-11-28): DEAD CODE — nothing in src/index.js calls this
// (getIssueContext returns a static note instead). The `echo` query in
// testTeamworkGraphConnection() below has never executed anywhere.
// Do NOT claim Teamwork Graph is verified: it needs a curated query
// saved in Query Builder plus a Rovo-trial run to verify end to end.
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
