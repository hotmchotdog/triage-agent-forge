/**
 * index.js — Forge function handlers for every `action` in manifest.yml,
 * plus the Resolver backing the Jira issue panel.
 *
 * Design rules (see PLAN.md):
 * - v1 actions are READ-ONLY. Nothing here writes to Jira, Confluence or
 *   any other product. That matches the read-only scopes in manifest.yml.
 * - Every handler validates its inputs and returns structured JSON the
 *   agent can quote — never a bare string, never invented data.
 * - Evidence first: file paths, owners and Confluence links are only
 *   named when linked data actually mentions them. When there is no
 *   evidence, the handler says so instead of guessing.
 * - Teamwork Graph is best-effort: if it errors or returns nothing, the
 *   handler still answers from Jira + Confluence and says what is missing.
 */

import ResolverModule from '@forge/resolver';
import { fetchIssue, searchIssues, searchConfluencePages, gatherJiraEvidence } from './context.js';
import { scoreIssue as computeScore, rankAssignees } from './scoring.js';

// @forge/resolver 2.x is a CommonJS package (exports.default = Resolver)
// and this app is ESM ("type": "module"), so a plain
// `import Resolver from '@forge/resolver'` resolves to the CJS namespace
// object { makeResolver, default } — `new Resolver()` then throws
// "out_namespaceObject is not a constructor" at module load, which
// killed every backend function (forge logs, 2026-11-25). The `.default`
// fallback covers both Node ESM interop and Forge's webpack bundling.
const Resolver = ResolverModule.default ?? ResolverModule;

function requireIssueKey(payload) {
  const issueKey = String(payload?.issueKey || '').trim().toUpperCase();
  if (!issueKey) throw new Error('issueKey is required, for example PROJ-123.');
  return issueKey;
}

function errorResult(error) {
  return { error: String(error?.message || error) };
}

// --- get-issue-context ----------------------------------------------------
// One call that gathers everything the agent needs to triage an issue:
// the issue itself, related Confluence pages, and team context.
//
// Fallback chain (2026-12-03): Confluence CQL search first; when it
// contributes nothing — error OR zero results — the tool falls back
// to Jira-side evidence (description, comments, linked issues,
// subtasks, plus a JQL text search for related issues) instead of
// returning an empty context. The response always says which sources
// contributed (`contextSources`) and why Confluence is absent
// (`confluenceError`), so a broken search is visible, not silent.
export async function getIssueContext(payload, preFetchedIssue = null) {
  try {
    const issueKey = requireIssueKey(payload);
    // draftFixPlan already fetched the issue — reuse it instead of a
    // second identical GET (the panel + Rovo call this on every triage).
    // BUT the Forge runtime invokes action functions as fn(payload,
    // context), so a direct action/MCP call passes the invocation
    // context as the second argument: truthy, but with no `fields`.
    // Only reuse the second argument when it actually looks like a
    // fetched Jira issue; otherwise fetch. (2026-12-04: live MCP calls
    // returned an empty summary/labels/evidence because the invocation
    // context was mistaken for the issue.)
    const looksLikeIssue = (v) =>
      v && typeof v === 'object' && v.fields && typeof v.fields === 'object';
    const issue = looksLikeIssue(preFetchedIssue)
      ? preFetchedIssue
      : await fetchIssue(issueKey);
    const summary = issue?.fields?.summary || '';
    const keywords = summary.split(/\s+/).filter((w) => w.length > 3).slice(0, 5).join(' ');
    // searchConfluencePages never throws for a failed search — it
    // reports the failure in `error`. Only an unexpected bug throws,
    // and that degrades to an empty Confluence result below.
    let confluence = { pages: [], source: null, error: null };
    try {
      confluence = keywords ? await searchConfluencePages(keywords) : { pages: [], source: null, error: 'no search keywords' };
    } catch (error) {
      confluence = { pages: [], source: null, error: String(error?.message || error) };
    }
    // Jira-side evidence is built from the already-fetched issue
    // (free). The extra JQL related-issues search only runs when
    // Confluence contributed nothing.
    const jiraEvidence = await gatherJiraEvidence(issue, keywords, {
      includeRelated: confluence.pages.length === 0,
    });

    const contextSources = [];
    if (confluence.pages.length > 0) contextSources.push(`confluence:${confluence.source}`);
    if (jiraEvidence.descriptionText) contextSources.push('jira:description');
    if (jiraEvidence.comments.length > 0) contextSources.push('jira:comments');
    if (jiraEvidence.linkedIssues.length > 0) contextSources.push('jira:linked-issues');
    if (jiraEvidence.subtasks.length > 0) contextSources.push('jira:subtasks');
    if (jiraEvidence.relatedIssues.length > 0) contextSources.push('jira:related-issues');

    let contextNote;
    if (confluence.pages.length > 0) {
      contextNote = `Found ${confluence.pages.length} Confluence page(s) via ${confluence.source}.`;
    } else if (contextSources.length > 0) {
      const bits = [];
      if (jiraEvidence.descriptionText) bits.push('description');
      if (jiraEvidence.comments.length > 0) bits.push(`${jiraEvidence.comments.length} comment(s)`);
      if (jiraEvidence.linkedIssues.length > 0) bits.push(`${jiraEvidence.linkedIssues.length} linked issue(s)`);
      if (jiraEvidence.subtasks.length > 0) bits.push(`${jiraEvidence.subtasks.length} subtask(s)`);
      if (jiraEvidence.relatedIssues.length > 0) bits.push(`${jiraEvidence.relatedIssues.length} related issue(s)`);
      contextNote =
        `No Confluence pages found (${confluence.error || 'no pages matched'}); ` +
        `fell back to Jira-side evidence: ${bits.join(', ')}.`;
    } else {
      contextNote =
        `No Confluence pages found (${confluence.error || 'no pages matched'}) and no Jira-side evidence on this issue.`;
    }

    return {
      issueKey,
      summary,
      status: issue?.fields?.status?.name || null,
      priority: issue?.fields?.priority?.name || null,
      assignee: issue?.fields?.assignee?.displayName || null,
      reporter: issue?.fields?.reporter?.displayName || null,
      labels: issue?.fields?.labels || [],
      components: (issue?.fields?.components || []).map((c) => c.name),
      created: issue?.fields?.created || null,
      updated: issue?.fields?.updated || null,
      description: issue?.fields?.description || null,
      confluencePages: confluence.pages,
      confluenceSource: confluence.source,
      confluenceError: confluence.error,
      jiraEvidence,
      contextSources,
      contextNote,
      teamworkGraph: { note: 'Teamwork Graph team lookup is wired in Phase 2 with a curated query saved in Query Builder (see PLAN.md).' },
    };
  } catch (error) {
    return errorResult(error);
  }
}

// --- score-issue ----------------------------------------------------------
export async function scoreIssue(payload) {
  try {
    const issueKey = requireIssueKey(payload);
    const issue = await fetchIssue(issueKey);
    const result = computeScore(issue);
    return { issueKey, ...result };
  } catch (error) {
    return errorResult(error);
  }
}

// --- suggest-assignee -----------------------------------------------------
// Candidates come from real Jira data only: people who recently resolved
// similar issues in the same project. Workload is their current open count.
export async function suggestAssignee(payload) {
  try {
    const issueKey = requireIssueKey(payload);
    const issue = await fetchIssue(issueKey);
    const projectKey = issue?.fields?.project?.key;
    const components = (issue?.fields?.components || []).map((c) => c.name);
    if (!projectKey) return { issueKey, candidates: [], note: 'Issue has no project; cannot suggest an owner.' };

    const recent = await searchIssues(
      `project = "${projectKey}" AND statusCategory = Done ORDER BY resolved DESC`,
      20,
    );
    const byAccount = new Map();
    for (const item of recent.issues || []) {
      const assignee = item?.fields?.assignee;
      if (!assignee?.accountId) continue;
      const entry = byAccount.get(assignee.accountId) || {
        accountId: assignee.accountId,
        displayName: assignee.displayName,
        components: [],
        recentSimilar: 0,
        openIssues: 0,
      };
      entry.recentSimilar += 1;
      for (const c of item?.fields?.components || []) {
        if (!entry.components.includes(c.name)) entry.components.push(c.name);
      }
      byAccount.set(assignee.accountId, entry);
    }
    // Workload per candidate, capped at 5 JQL calls. Run them in
    // parallel — the sequential version waited ~5 round-trips on every
    // suggest-assignee call. Each candidate still fails soft to 0.
    const candidates = [...byAccount.values()].slice(0, 5);
    await Promise.all(
      candidates.map(async (candidate) => {
        try {
          const open = await searchIssues(
            `assignee = "${candidate.accountId}" AND statusCategory != Done`,
            50,
          );
          candidate.openIssues = open.total ?? (open.issues || []).length;
        } catch {
          candidate.openIssues = 0;
        }
      }),
    );
    const ranked = rankAssignees(candidates, components);
    return { issueKey, projectKey, candidates: ranked };
  } catch (error) {
    return errorResult(error);
  }
}

// --- draft-fix-plan -------------------------------------------------------
// Drafts a plan from evidence only. Linked code is named only when the
// issue links or Confluence pages mention it; otherwise the plan says
// explicitly that no linked code was found.
export async function draftFixPlan(payload) {
  try {
    const issueKey = requireIssueKey(payload);
    const issue = await fetchIssue(issueKey);
    const context = await getIssueContext({ issueKey }, issue);
    if (context.error) return context;
    const score = computeScore(issue);
    const linkedCode = (context.confluencePages || []).length > 0
      ? context.confluencePages.map((p) => p.title)
      : [];
    const relatedIssues = (context.jiraEvidence?.relatedIssues || []).map((r) => ({
      key: r.key,
      summary: r.summary,
    }));
    return {
      issueKey,
      priorityBand: score.band,
      score: score.score,
      summary: context.summary,
      likelyAreas: context.components.length > 0 ? context.components : ['Not determinable from the issue — no components set.'],
      relatedDocs: linkedCode.length > 0
        ? linkedCode
        : relatedIssues.length > 0
          ? ['No related Confluence page found. See relatedIssues for similar Jira issues.']
          : ['No related Confluence page found.'],
      relatedIssues,
      steps: [
        'Reproduce the issue and capture the failing behaviour.',
        'Narrow the cause using the related docs and linked code above.',
        'Implement the smallest fix that addresses the cause.',
        'Add or update a regression test for the failing behaviour.',
        'Ask the recommended owner to review before merging.',
      ],
      testsToRun: [
        'Existing tests for the affected components.',
        'A new regression test for this issue.',
      ],
      risks: [
        'Fix may affect linked issues — check the linked issues before merging.',
        'If no related doc or linked code exists, the first step is to ask the reporter for reproduction steps.',
      ],
      evidenceNote: 'File paths are deliberately NOT listed here: no linked code was found in the issue. Do not invent paths.',
    };
  } catch (error) {
    return errorResult(error);
  }
}

// --- list-open-issues -----------------------------------------------------
export async function listOpenIssues(payload) {
  try {
    const projectKey = String(payload?.projectKey || '').trim().toUpperCase();
    if (!projectKey) throw new Error('projectKey is required, for example PROJ.');
    // projectKey is interpolated into JQL — only a real Jira project
    // key shape is accepted, so a crafted payload cannot break out of
    // the quoted JQL string.
    if (!/^[A-Z0-9]+$/.test(projectKey)) {
      throw new Error(`projectKey "${projectKey}" is not a valid Jira project key, for example PROJ.`);
    }
    const maxResults = Math.min(50, Math.max(1, Number(payload?.maxResults) || 20));
    const data = await searchIssues(
      `project = "${projectKey}" AND statusCategory != Done ORDER BY priority DESC, created ASC`,
      maxResults,
    );
    return {
      projectKey,
      total: data.total ?? (data.issues || []).length,
      issues: (data.issues || []).map((i) => ({
        key: i.key,
        summary: i?.fields?.summary,
        status: i?.fields?.status?.name,
        priority: i?.fields?.priority?.name,
        assignee: i?.fields?.assignee?.displayName || null,
      })),
    };
  } catch (error) {
    return errorResult(error);
  }
}

// --- Jira issue panel resolver --------------------------------------------
// Backs the `triage-panel` jira:issuePanel module. The frontend
// (src/frontend/index.jsx) calls invoke('getTriage', { issueKey }).
const resolver = new Resolver();
resolver.define('getTriage', async (req) => {
  const issueKey = String(req?.payload?.issueKey || '').trim().toUpperCase();
  // Diagnostic logging (2026-11-25): 2.2.0 retest showed a blank panel
  // with zero backend log lines, so log every invocation to prove
  // whether the frontend ever reaches this resolver.
  console.log(`[getTriage] invoked issueKey=${issueKey || '(missing)'}`);
  if (!issueKey) return { error: 'issueKey is required.' };
  try {
    const issue = await fetchIssue(issueKey);
    const result = computeScore(issue);
    console.log(`[getTriage] success issueKey=${issueKey} score=${result.score} band=${result.band}`);
    return {
      issueKey,
      // Fallback to the issue key so the panel always has a visible
      // title line: an empty summary used to render an empty <Text>
      // that collapsed to nothing (SCRUM-1 reload / SCRUM-3, 2.4.0).
      summary: issue?.fields?.summary || issueKey,
      status: issue?.fields?.status?.name || null,
      ...result,
    };
  } catch (error) {
    // Return { error } instead of rejecting so the panel renders
    // "Could not score ..." text instead of failing silently.
    console.error(`[getTriage] failed issueKey=${issueKey}: ${error?.message || error}`);
    return { error: String(error?.message || error) };
  }
});

// --- Interactive panel resolvers (2.9.0) ------------------------------------
// Back the two panel buttons in src/frontend/index.jsx. Both reuse the
// existing read-only handlers above — no scoring logic is duplicated
// here, and nothing writes to Jira.
//   getAssignee -> suggestAssignee(): candidates come from REAL Jira
//   data only (people who recently resolved issues in this project).
//   In the Test Triage project all 3 issues are To Do and unassigned,
//   so candidates is honestly empty — the panel says so instead of
//   inventing a name (Alice/Bob only exist in unit tests).
//   getFixPlan -> draftFixPlan(): steps built from the issue's own
//   title/description plus related docs; no invented file paths.
resolver.define('getAssignee', async (req) => {
  const issueKey = String(req?.payload?.issueKey || '').trim().toUpperCase();
  console.log(`[getAssignee] invoked issueKey=${issueKey || '(missing)'}`);
  if (!issueKey) return { error: 'issueKey is required.' };
  const result = await suggestAssignee({ issueKey });
  if (result.error) {
    console.error(`[getAssignee] failed issueKey=${issueKey}: ${result.error}`);
  } else {
    console.log(`[getAssignee] success issueKey=${issueKey} candidates=${(result.candidates || []).length}`);
  }
  return result;
});

resolver.define('getFixPlan', async (req) => {
  const issueKey = String(req?.payload?.issueKey || '').trim().toUpperCase();
  console.log(`[getFixPlan] invoked issueKey=${issueKey || '(missing)'}`);
  if (!issueKey) return { error: 'issueKey is required.' };
  const result = await draftFixPlan({ issueKey });
  if (result.error) {
    console.error(`[getFixPlan] failed issueKey=${issueKey}: ${result.error}`);
  } else {
    console.log(`[getFixPlan] success issueKey=${issueKey} steps=${(result.steps || []).length}`);
  }
  return result;
});

export const handler = resolver.getDefinitions();
