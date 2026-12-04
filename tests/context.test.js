/**
 * Unit tests for the Confluence/Jira context fallback chain in
 * src/context.js and src/index.js (getIssueContext / draftFixPlan).
 *
 * Run with: npm test   (Node's built-in runner, no dependencies)
 *
 * The Forge runtime APIs are stubbed with node:test `mock.module`
 * (Node 24): the fake `route` mirrors the real @forge/api behaviour —
 * it applies encodeURIComponent to interpolated query values — so the
 * double-encoding regression is caught here, not just in production.
 * Per-test behaviour is driven through the mutable `confluenceHandler`
 * / `jiraHandler` variables, reset in beforeEach.
 */

import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

// --- Fake `route`: mirrors the real @forge/api safeUrl.js -----------------
// Interpolated values after '?' are query parameters and get
// encodeURIComponent; values before that are path parameters.
function fakeRoute(strings, ...values) {
  let mode = 'path';
  let result = '';
  for (let i = 0; i < strings.length; i++) {
    const frag = strings[i];
    if (frag.includes('?') || frag.includes('#')) mode = 'query';
    result += frag;
    if (i < values.length) {
      result += mode === 'query' ? encodeURIComponent(String(values[i])) : String(values[i]);
    }
  }
  return result;
}

// --- Fake @forge/api -------------------------------------------------------
const calls = [];
let confluenceHandler = null;
let jiraHandler = null;

function okResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}
function errorResponse(status) {
  return { ok: false, status, json: async () => ({ message: `HTTP ${status}` }) };
}

const fakeApi = {
  asUser() {
    return {
      requestConfluence: async (path) => {
        const url = typeof path === 'string' ? path : path.value;
        calls.push({ product: 'confluence', url });
        if (confluenceHandler) return confluenceHandler(url);
        return okResponse({ results: [] });
      },
      requestJira: async (path, options) => {
        const url = typeof path === 'string' ? path : path.value;
        calls.push({ product: 'jira', url, body: options?.body || null });
        if (jiraHandler) return jiraHandler(url);
        return okResponse({});
      },
    };
  },
};

mock.module('@forge/api', {
  exports: { default: fakeApi, route: fakeRoute },
});

const { searchConfluencePages, gatherJiraEvidence } = await import('../src/context.js');
const { getIssueContext, draftFixPlan } = await import('../src/index.js');

// --- Fixtures --------------------------------------------------------------
function makeIssue(overrides = {}) {
  return {
    key: 'TEST-1',
    fields: {
      summary: 'Login page crashes on Safari',
      status: { name: 'To Do' },
      priority: { name: 'High' },
      assignee: { displayName: 'Ana' },
      reporter: { displayName: 'Bo' },
      labels: ['web'],
      components: [{ name: 'Login' }],
      created: new Date(Date.now() - 2 * 86400000).toISOString(),
      updated: new Date().toISOString(),
      project: { key: 'TEST' },
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Safari shows a blank page after password reset.' }],
          },
        ],
      },
      comment: {
        total: 2,
        comments: [
          { author: { displayName: 'Cy' }, created: '2026-12-01T10:00:00Z', body: 'Reproduced on Safari 17.' },
          { author: { displayName: 'Di' }, created: '2026-12-02T10:00:00Z', body: 'Same on iOS.' },
        ],
      },
      issuelinks: [
        {
          type: { name: 'Relates' },
          outwardIssue: { key: 'TEST-2', fields: { summary: 'Password reset email never arrives' } },
        },
      ],
      subtasks: [
        { key: 'TEST-3', fields: { summary: 'Add Safari regression test', status: { name: 'To Do' } } },
      ],
      ...overrides,
    },
  };
}

function relatedSearchResponse() {
  return okResponse({
    total: 2,
    issues: [
      { key: 'TEST-4', fields: { summary: 'Login page slow on Safari', status: { name: 'To Do' }, priority: { name: 'Medium' } } },
      { key: 'TEST-5', fields: { summary: 'Safari blank page on checkout', status: { name: 'In Progress' }, priority: { name: 'High' } } },
    ],
  });
}

beforeEach(() => {
  calls.length = 0;
  confluenceHandler = null;
  jiraHandler = (url) => {
    if (url.includes('/rest/api/3/issue/')) return okResponse(makeIssue());
    if (url.includes('/rest/api/3/search/jql')) return relatedSearchResponse();
    return okResponse({});
  };
});

describe('searchConfluencePages', () => {
  it('returns pages from content-search with source recorded (CQL success path)', async () => {
    confluenceHandler = () => okResponse({
      results: [
        { id: '11', title: 'Login troubleshooting', type: 'page', _links: { webui: '/pages/11' } },
        { id: '22', title: 'Safari known issues', type: 'page', _links: { webui: '/pages/22' } },
      ],
    });
    const result = await searchConfluencePages('Login page crashes Safari');
    assert.equal(result.pages.length, 2);
    assert.equal(result.pages[0].title, 'Login troubleshooting');
    assert.equal(result.source, 'content-search');
    assert.equal(result.error, null);
  });

  it('does not double-encode the CQL query passed to route', async () => {
    confluenceHandler = () => okResponse({ results: [] });
    await searchConfluencePages('Login page crashes Safari');
    const url = calls.find((c) => c.product === 'confluence').url;
    // Single-encoded: spaces become %20, quotes become %22.
    assert.ok(url.includes('cql=text%20~%20%22Login%20page%20crashes%20Safari%22'), `unexpected URL: ${url}`);
    // Double-encoded would contain %25 (the encoded '%' of %20).
    assert.ok(!url.includes('%25'), `CQL was double-encoded: ${url}`);
  });

  it('falls back to /wiki/rest/api/search when content-search fails', async () => {
    confluenceHandler = (url) => {
      if (url.includes('/wiki/rest/api/content/search')) return errorResponse(404);
      return okResponse({
        results: [
          { content: { id: '33', title: 'Reset password guide', type: 'page', _links: { webui: '/pages/33' } }, excerpt: 'reset...' },
        ],
      });
    };
    const result = await searchConfluencePages('Login page crashes Safari');
    assert.equal(result.pages.length, 1);
    assert.equal(result.pages[0].title, 'Reset password guide');
    assert.equal(result.source, 'search');
    assert.equal(result.error, null);
  });

  it('returns an error (not a throw) when both Confluence endpoints fail', async () => {
    confluenceHandler = () => errorResponse(500);
    const result = await searchConfluencePages('Login page crashes Safari');
    assert.deepEqual(result.pages, []);
    assert.equal(result.source, null);
    assert.ok(result.error && result.error.includes('500'), `expected an error message, got: ${result.error}`);
  });

  it('returns an error object for an empty query instead of searching', async () => {
    const result = await searchConfluencePages('');
    assert.deepEqual(result.pages, []);
    assert.equal(result.source, null);
    assert.equal(result.error, 'no search keywords');
    assert.equal(calls.filter((c) => c.product === 'confluence').length, 0);
  });
});

describe('gatherJiraEvidence', () => {
  it('extracts description text, comments, linked issues and subtasks from the fetched issue', async () => {
    const evidence = await gatherJiraEvidence(makeIssue(), 'Login page crashes Safari');
    assert.ok(evidence.descriptionText.includes('blank page'), `description: ${evidence.descriptionText}`);
    assert.equal(evidence.comments.length, 2);
    assert.equal(evidence.comments[0].author, 'Cy');
    assert.equal(evidence.linkedIssues.length, 1);
    assert.equal(evidence.linkedIssues[0].key, 'TEST-2');
    assert.equal(evidence.subtasks.length, 1);
    assert.equal(evidence.subtasks[0].key, 'TEST-3');
    // No related-issues search without includeRelated.
    assert.deepEqual(evidence.relatedIssues, []);
    assert.equal(calls.filter((c) => c.product === 'jira').length, 0);
  });

  it('finds related issues by JQL text search when includeRelated is true', async () => {
    const evidence = await gatherJiraEvidence(makeIssue(), 'Login page crashes Safari', { includeRelated: true });
    assert.equal(evidence.relatedIssues.length, 2);
    assert.equal(evidence.relatedIssues[0].key, 'TEST-4');
    assert.ok(calls.some((c) => c.product === 'jira' && c.url.includes('/rest/api/3/search/jql')));
  });

  it('searches related issues per-word with OR, not as one phrase', async () => {
    // JQL `text ~ "a b c"` is a phrase search and matches nothing live;
    // the query must be `(text ~ "a" OR text ~ "b" ...)`.
    await gatherJiraEvidence(makeIssue(), 'Login page crashes Safari', { includeRelated: true });
    const call = calls.find((c) => c.product === 'jira' && c.url.includes('/rest/api/3/search/jql'));
    assert.ok(call, 'expected a JQL search call');
    const jql = JSON.parse(call.body).jql;
    assert.ok(jql.includes('text ~ "Login" OR text ~ "page" OR text ~ "crashes"'), `unexpected JQL: ${jql}`);
    assert.ok(!jql.includes('text ~ "Login page crashes Safari"'), `phrase search slipped back in: ${jql}`);
  });

  it('degrades to an empty related list when the JQL search fails', async () => {
    jiraHandler = (url) => {
      if (url.includes('/rest/api/3/search/jql')) return errorResponse(500);
      return okResponse(makeIssue());
    };
    const evidence = await gatherJiraEvidence(makeIssue(), 'Login page crashes Safari', { includeRelated: true });
    assert.deepEqual(evidence.relatedIssues, []);
    assert.ok(evidence.descriptionText.length > 0, 'other evidence must survive a failed related search');
  });
});

describe('getIssueContext fallback chain', () => {
  it('CQL success: Confluence pages present, source recorded, Jira evidence alongside', async () => {
    confluenceHandler = () => okResponse({
      results: [{ id: '11', title: 'Login troubleshooting', type: 'page', _links: { webui: '/pages/11' } }],
    });
    const result = await getIssueContext({ issueKey: 'TEST-1' }, makeIssue());
    assert.equal(result.confluencePages.length, 1);
    assert.equal(result.confluenceSource, 'content-search');
    assert.equal(result.confluenceError, null);
    assert.ok(result.contextSources.includes('confluence:content-search'));
    assert.ok(result.contextSources.includes('jira:description'));
    assert.ok(result.contextNote.includes('Found 1 Confluence page(s)'));
    // No related-issues JQL call when Confluence worked.
    assert.equal(calls.filter((c) => c.product === 'jira').length, 0);
  });

  it('CQL failure: Confluence empty but Jira-side evidence fills the context', async () => {
    confluenceHandler = () => errorResponse(500);
    const result = await getIssueContext({ issueKey: 'TEST-1' }, makeIssue());
    assert.deepEqual(result.confluencePages, []);
    assert.equal(result.confluenceSource, null);
    assert.ok(result.confluenceError && result.confluenceError.includes('500'));
    assert.ok(result.jiraEvidence.descriptionText.includes('blank page'));
    assert.equal(result.jiraEvidence.comments.length, 2);
    assert.equal(result.jiraEvidence.linkedIssues.length, 1);
    assert.equal(result.jiraEvidence.relatedIssues.length, 2);
    assert.ok(result.contextSources.includes('jira:related-issues'));
    assert.ok(!result.contextSources.some((s) => s.startsWith('confluence:')));
    assert.ok(result.contextNote.includes('fell back to Jira-side evidence'));
  });

  it('Confluence answers empty (200, no results) but the issue is rich: Jira evidence still returned', async () => {
    confluenceHandler = () => okResponse({ results: [] });
    const result = await getIssueContext({ issueKey: 'TEST-1' }, makeIssue());
    assert.deepEqual(result.confluencePages, []);
    assert.equal(result.confluenceError, 'no pages matched');
    assert.ok(result.jiraEvidence.descriptionText.length > 0);
    assert.equal(result.jiraEvidence.relatedIssues.length, 2);
    assert.ok(result.contextSources.includes('jira:description'));
    assert.ok(result.contextNote.includes('fell back to Jira-side evidence'));
  });

  it('says so plainly when neither Confluence nor Jira has anything', async () => {
    confluenceHandler = () => okResponse({ results: [] });
    jiraHandler = (url) => {
      if (url.includes('/rest/api/3/search/jql')) return okResponse({ total: 0, issues: [] });
      return okResponse(makeIssue());
    };
    const bare = makeIssue({
      description: '',
      comment: { total: 0, comments: [] },
      issuelinks: [],
      subtasks: [],
    });
    const result = await getIssueContext({ issueKey: 'TEST-1' }, bare);
    assert.deepEqual(result.confluencePages, []);
    assert.deepEqual(result.contextSources, []);
    assert.ok(result.contextNote.includes('no Jira-side evidence'));
  });
});

describe('getIssueContext second argument (direct action invocation)', () => {
  it('ignores the Forge invocation context passed as second argument and fetches the issue', async () => {
    // The Forge runtime calls action functions as fn(payload, context);
    // a direct MCP/Rovo call therefore passes a truthy invocation
    // context object (no `fields`) as the second argument. It must not
    // be mistaken for a pre-fetched issue (2026-12-04 live bug: empty
    // summary, labels and evidence on every MCP call).
    const fakeForgeContext = {
      installContext: 'ari:cloud:ecosystem::installation/abc',
      principal: { accountId: '712020:abc' },
      appId: '7c792d8e-e333-42cd-970f-6f6da42147e0',
    };
    const result = await getIssueContext({ issueKey: 'TEST-1' }, fakeForgeContext);
    assert.equal(result.summary, 'Login page crashes on Safari');
    assert.deepEqual(result.labels, ['web']);
    assert.ok(result.jiraEvidence.descriptionText.includes('blank page'));
    assert.ok(calls.some((c) => c.product === 'jira' && c.url.includes('/rest/api/3/issue/TEST-1')));
  });

  it('fetches the issue when called with no second argument', async () => {
    const result = await getIssueContext({ issueKey: 'TEST-1' });
    assert.equal(result.summary, 'Login page crashes on Safari');
    assert.ok(calls.some((c) => c.product === 'jira' && c.url.includes('/rest/api/3/issue/TEST-1')));
  });
});

describe('draftFixPlan with the fallback chain', () => {
  it('lists related Jira issues when no Confluence pages exist', async () => {
    confluenceHandler = () => {
      throw new Error('network down');
    };
    const plan = await draftFixPlan({ issueKey: 'TEST-1' });
    assert.equal(plan.relatedIssues.length, 2);
    assert.equal(plan.relatedIssues[0].key, 'TEST-4');
    assert.ok(plan.relatedDocs[0].includes('See relatedIssues'));
  });

  it('still lists Confluence docs first when Confluence works', async () => {
    confluenceHandler = () => okResponse({
      results: [{ id: '11', title: 'Login troubleshooting', type: 'page', _links: { webui: '/pages/11' } }],
    });
    const plan = await draftFixPlan({ issueKey: 'TEST-1' });
    assert.deepEqual(plan.relatedDocs, ['Login troubleshooting']);
  });
});
