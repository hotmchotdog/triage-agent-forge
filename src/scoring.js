/**
 * scoring.js — deterministic, explainable triage scoring.
 *
 * Pure functions only: no Atlassian API calls, no network, no dates
 * from the environment. Every score ships with its reasons, so the
 * agent can show its working instead of asking the user to trust a
 * black-box number.
 *
 * Unit-tested with Node's built-in test runner: `npm test`
 * (see tests/scoring.test.js). No test framework dependency.
 */

// --- Priority mapping -----------------------------------------------------
// Jira priority names -> base impact points (0-35). Unknown / missing
// priority scores 15 (neutral) and is flagged in the reasons.
const PRIORITY_POINTS = {
  Highest: 35,
  High: 28,
  Medium: 20,
  Low: 10,
  Lowest: 5,
};

// Labels that signal real-world impact. Matched case-insensitively.
const IMPACT_LABELS = [
  { label: 'customer-facing', points: 8 },
  { label: 'blocker', points: 10 },
  { label: 'blocking', points: 10 },
  { label: 'security', points: 10 },
  { label: 'data-loss', points: 10 },
  { label: 'regression', points: 7 },
  { label: 'production', points: 7 },
  { label: 'outage', points: 10 },
];

// Issue-type bonus (added to impact, before the 45-point cap).
// Team-managed projects have no Priority field, so without this a
// Bug and a plain Task score identically. Bug reports a defect that
// is already hurting users; Story is user-facing work; Task is neutral.
const TYPE_BONUS = { Bug: 10, Story: 2 };

// Urgency keywords in summary/description: 5 points each, capped at 15.
// English keywords are matched as WHOLE WORDS (word boundaries), so
// 'urgency' does NOT match 'urgent'; inflections do count — 'crash'
// also matches 'crashes', 'crashed', 'crashing'. 'white screen' and
// 'blank page' are two-word phrases matched on word boundaries ('blank
// page' is the wording SCRUM-1 actually uses: 'Safari shows a blank
// page'). Chinese keywords have no word boundaries, so they are matched
// as substrings (e.g. 白屏 in 白屏死机).
const URGENCY_KEYWORDS = [
  { keyword: 'urgent', pattern: /\burgent\b/ },
  { keyword: 'crash', pattern: /\bcrash(?:es|ed|ing)?\b/ },
  { keyword: 'blocking', pattern: /\bblocking\b/ },
  { keyword: 'blocker', pattern: /\bblockers?\b/ },
  { keyword: 'white screen', pattern: /\bwhite\s+screen\b/ },
  { keyword: 'blank page', pattern: /\bblank\s+page\b/ },
  { keyword: '登录失败', pattern: null }, // substring (Chinese)
  { keyword: '白屏', pattern: null }, // substring (Chinese)
];
const KEYWORD_POINTS = 5;
const KEYWORD_CAP = 15;

// Negated urgency: when any of these phrases appears, the 'urgent'
// keyword does not count — 'Low urgency' / 'not urgent' must not
// score as urgent. Checked against the same lower-cased text.
const NEGATED_URGENT_PHRASES = ['low urgency', 'not urgent', 'no urgency', 'low priority'];

// Match urgency keywords against lower-cased summary + description.
// `pattern: null` entries are Chinese keywords, matched as substrings.
function matchUrgencyKeywords(haystack) {
  const lowered = haystack.toLowerCase();
  const urgentNegated = NEGATED_URGENT_PHRASES.some((p) => lowered.includes(p));
  return URGENCY_KEYWORDS.filter(({ keyword, pattern }) => {
    if (keyword === 'urgent' && urgentNegated) return false;
    if (pattern) return pattern.test(lowered);
    return lowered.includes(keyword.toLowerCase());
  }).map(({ keyword }) => keyword);
}

// Jira descriptions come back as Atlassian Document Format (ADF) — a
// nested { content: [...] } object whose leaf nodes carry `text` —
// not a plain string. Extract plain text from either shape.
function extractText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(extractText).join(' ');
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (Array.isArray(value.content)) return value.content.map(extractText).join(' ');
  }
  return '';
}

// --- Scoring --------------------------------------------------------------
// Weights (total 100):
//   impact    35  priority + impact labels
//   age       20  days open, capped (older = more urgent, up to a point)
//   activity  15  comments / updates / watchers — a live issue matters more
//   blast     15  linked issues, linked PRs, components touched
//   freshness 15  recently updated issues get full points; stale ones lose
//                 points so the queue does not surface abandoned work
export function scoreIssue(issue) {
  const reasons = [];
  let score = 0;

  // 1. Impact (max 35 + up to 10 label bonus, capped at 45 total here,
  //    then normalised so impact contributes at most 35 to the total).
  const priorityName = issue?.fields?.priority?.name || null;
  let impact = PRIORITY_POINTS[priorityName] ?? 15;
  if (priorityName && !(priorityName in PRIORITY_POINTS)) {
    reasons.push(`Unknown priority "${priorityName}", treated as neutral.`);
  }
  if (!priorityName) reasons.push('No priority set; treated as neutral.');
  // Issue type + urgency keywords: the only signal left when the
  // project has no Priority field (team-managed projects).
  const issueType = issue?.fields?.issuetype?.name || null;
  const typeBonus = (issueType && TYPE_BONUS[issueType]) || 0;
  const summaryText = String(issue?.fields?.summary || '');
  const descriptionText = extractText(issue?.fields?.description);
  const haystack = `${summaryText} ${descriptionText}`.toLowerCase();
  const matchedKeywords = matchUrgencyKeywords(haystack);
  const keywordBonus = Math.min(KEYWORD_CAP, matchedKeywords.length * KEYWORD_POINTS);
  if (typeBonus > 0) {
    reasons.push(`Issue type "${issueType}" adds ${typeBonus} impact points.`);
  } else if (issueType) {
    reasons.push(`Issue type "${issueType}" adds no impact bonus.`);
  } else {
    reasons.push('No issue type; no type bonus.');
  }
  if (matchedKeywords.length > 0) {
    reasons.push(
      `Keywords "${matchedKeywords.join(', ')}" add ${keywordBonus} impact points (${KEYWORD_POINTS} each, capped at ${KEYWORD_CAP}).`,
    );
  } else {
    reasons.push('No urgency keywords in summary/description.');
  }
  impact += typeBonus + keywordBonus;
  const labels = (issue?.fields?.labels || []).map((l) => String(l).toLowerCase());
  for (const { label, points } of IMPACT_LABELS) {
    if (labels.includes(label)) {
      impact += points;
      reasons.push(`Label "${label}" adds impact.`);
    }
  }
  impact = Math.min(impact, 45);
  const impactPoints = (impact / 45) * 35;
  score += impactPoints;
  reasons.push(`Priority ${priorityName || 'none'}: impact ${impactPoints.toFixed(1)}/35.`);

  // 2. Age (max 20): 0 days = 0, 30+ days = 20, linear in between.
  const created = issue?.fields?.created ? new Date(issue.fields.created) : null;
  const ageDays = created && !Number.isNaN(created) ? (Date.now() - created.getTime()) / 86400000 : 0;
  const agePoints = Math.min(20, Math.max(0, (ageDays / 30) * 20));
  score += agePoints;
  if (ageDays >= 30) reasons.push(`Open for ${Math.floor(ageDays)} days.`);
  else if (ageDays >= 7) reasons.push(`Open for ${Math.floor(ageDays)} days.`);
  else reasons.push(`Opened ${Math.floor(ageDays)} day(s) ago; age contributes ${agePoints.toFixed(1)}/20.`);

  // 3. Activity (max 15): comments + watchers, capped.
  const commentCount = issue?.fields?.comment?.total ?? issue?.fields?.comment?.comments?.length ?? 0;
  const watcherCount = issue?.fields?.watches?.watchCount ?? 0;
  const activityPoints = Math.min(15, commentCount * 2 + Math.min(watcherCount, 5));
  score += activityPoints;
  if (commentCount >= 5) reasons.push(`${commentCount} comments — actively discussed.`);
  else reasons.push(`Activity: ${commentCount} comment(s), ${watcherCount} watcher(s) — ${activityPoints}/15.`);

  // 4. Blast radius (max 15): linked issues + subtasks + components.
  const links = issue?.fields?.issuelinks?.length ?? 0;
  const subtasks = issue?.fields?.subtasks?.length ?? 0;
  const components = issue?.fields?.components?.length ?? 0;
  const blastPoints = Math.min(15, links * 3 + subtasks * 2 + components * 2);
  score += blastPoints;
  if (links > 0) reasons.push(`Linked to ${links} other issue(s).`);
  else reasons.push(`Blast radius: ${links} link(s), ${subtasks} subtask(s), ${components} component(s) — ${blastPoints}/15.`);

  // 5. Freshness (max 15): updated in the last 7 days = full points,
  // decaying to 0 at 60 days without an update. Stale issues sink.
  const updated = issue?.fields?.updated ? new Date(issue.fields.updated) : null;
  const daysSinceUpdate =
    updated && !Number.isNaN(updated) ? (Date.now() - updated.getTime()) / 86400000 : 60;
  const freshnessPoints = Math.max(0, 15 - Math.max(0, daysSinceUpdate - 7) * (15 / 53));
  score += freshnessPoints;
  if (daysSinceUpdate > 60) reasons.push('No update for over 60 days — possibly abandoned.');
  else reasons.push(`Updated ${Math.floor(daysSinceUpdate)} day(s) ago; freshness contributes ${freshnessPoints.toFixed(1)}/15.`);

  const total = Math.round(Math.min(100, Math.max(0, score)));
  const band = priorityBand(total);
  // Guarantee: every score ships with an explainable breakdown, so the
  // panel never renders an empty reasons list — even a brand-new,
  // unlabelled, unlinked issue gets at least 3 reasons (type, keywords,
  // and this breakdown, plus the priority line above).
  reasons.push(`Total ${total}/100 — band ${band}.`);
  return { score: total, band, reasons };
}

export function priorityBand(score) {
  if (score >= 80) return 'P0-Critical';
  if (score >= 60) return 'P1-High';
  if (score >= 40) return 'P2-Medium';
  return 'P3-Low';
}

// --- Assignee suggestion --------------------------------------------------
// Rank candidates by: component match (40) + recent similar work (30) +
// current load (30, fewer open issues is better). All inputs must come
// from real Jira data — never invent a candidate.
//   candidates: [{ accountId, displayName, components[], recentSimilar, openIssues }]
//   issueComponents: string[] from the issue being triaged.
export function rankAssignees(candidates, issueComponents = []) {
  const wanted = new Set(issueComponents.map((c) => String(c).toLowerCase()));
  return candidates
    .map((c) => {
      const theirComponents = (c.components || []).map((x) => String(x).toLowerCase());
      const componentMatch = theirComponents.filter((x) => wanted.has(x)).length;
      const componentPoints = wanted.size === 0 ? 20 : (componentMatch / wanted.size) * 40;
      const similarPoints = Math.min(30, (c.recentSimilar || 0) * 10);
      const loadPoints = Math.max(0, 30 - (c.openIssues || 0) * 5);
      const total = Math.round(componentPoints + similarPoints + loadPoints);
      const reasons = [];
      if (componentMatch > 0) reasons.push(`Owns ${componentMatch} matching component(s).`);
      if (c.recentSimilar > 0) reasons.push(`Resolved ${c.recentSimilar} similar issue(s) recently.`);
      reasons.push(`${c.openIssues || 0} open issue(s) right now.`);
      return { ...c, score: total, reasons };
    })
    .sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName));
}
