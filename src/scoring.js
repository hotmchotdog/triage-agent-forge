/**
 * scoring.js — deterministic, explainable triage scoring.
 *
 * Pure functions only: no Atlassian API calls, no network. Scores are
 * time-dependent — age and freshness are computed against "now" — so
 * scoreIssue() takes an optional `now` (ms since epoch, default
 * Date.now()); pass a fixed `now` in tests and demos to get a stable,
 * reproducible score instead of one that drifts day by day.
 *
 * Unit-tested with Node's built-in test runner: `npm test`
 * (see tests/scoring.test.js). No test framework dependency.
 */

// --- Priority mapping -----------------------------------------------------
// Jira priority names -> base impact points (0-45). Priority is the
// human's explicit severity judgment, so it dominates Impact: Highest
// / Critical alone fills the 45-point impact cap (i.e. the full 35
// impact points), instead of being diluted by normalisation. Unknown /
// missing priority scores 15 (neutral) and is flagged in the reasons.
const PRIORITY_POINTS = {
  Critical: 45,
  Highest: 45,
  High: 35,
  Medium: 25,
  Low: 12,
  Lowest: 6,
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
// Negation is SCOPED, not global: the negated phrases are removed
// first and 'urgent' is tested against what is left, so a genuine
// urgent mention elsewhere in the text still counts —
// 'Low urgency for docs, but URGENT: login is broken' scores urgent.
const NEGATED_URGENT_PHRASES = ['low urgency', 'not urgent', 'no urgency', 'low priority'];

// Match urgency keywords against lower-cased summary + description.
// `pattern: null` entries are Chinese keywords, matched as substrings.
function matchUrgencyKeywords(haystack) {
  const lowered = haystack.toLowerCase();
  let textForUrgent = lowered;
  for (const phrase of NEGATED_URGENT_PHRASES) {
    textForUrgent = textForUrgent.split(phrase).join(' ');
  }
  return URGENCY_KEYWORDS.filter(({ keyword, pattern }) => {
    if (pattern) {
      return keyword === 'urgent' ? pattern.test(textForUrgent) : pattern.test(lowered);
    }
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
export function scoreIssue(issue, now = Date.now()) {
  const reasons = [];
  let score = 0;

  // 1. Impact (max 45 here, then normalised so impact contributes at
  //    most 35 to the total). Priority dominates: Highest / Critical
  //    alone fills the 45-point cap, so a Highest issue can never be
  //    dragged down to P2 by staleness alone.
  const priorityName = issue?.fields?.priority?.name || null;
  let impact = PRIORITY_POINTS[priorityName] ?? 15;
  if (priorityName && !(priorityName in PRIORITY_POINTS)) {
    reasons.push(`Unknown priority "${priorityName}", treated as neutral.`);
  }
  if (!priorityName) reasons.push('No priority set; treated as neutral.');
  if (priorityName && priorityName in PRIORITY_POINTS) {
    reasons.push(`Priority "${priorityName}" adds ${PRIORITY_POINTS[priorityName]} impact points.`);
  }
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
  const labels = (Array.isArray(issue?.fields?.labels) ? issue.fields.labels : []).map((l) => String(l).toLowerCase());
  for (const { label, points } of IMPACT_LABELS) {
    if (labels.includes(label)) {
      impact += points;
      reasons.push(`Label "${label}" adds impact.`);
    }
  }
  impact = Math.min(impact, 45);
  const impactPoints = (impact / 45) * 35;
  score += impactPoints;
  // The numeric breakdown lives in the structured `breakdown` field
  // returned below, not in the reasons strings — the panel draws it
  // as Score breakdown bars (3.0.0). Reasons keep only plain-language
  // explanations (type / keywords / labels / warnings).

  // 2. Age (max 20): 0 days = 0, 30+ days = 20, linear in between.
  const created = issue?.fields?.created ? new Date(issue.fields.created) : null;
  const ageDays = created && !Number.isNaN(created) ? (now - created.getTime()) / 86400000 : 0;
  const agePoints = Math.min(20, Math.max(0, (ageDays / 30) * 20));
  score += agePoints;
  if (ageDays >= 7) reasons.push(`Open for ${Math.floor(ageDays)} days.`);

  // 3. Activity (max 15): comments + watchers, capped.
  const commentCount = issue?.fields?.comment?.total ?? issue?.fields?.comment?.comments?.length ?? 0;
  const watcherCount = issue?.fields?.watches?.watchCount ?? 0;
  const activityPoints = Math.min(15, commentCount * 2 + Math.min(watcherCount, 5));
  score += activityPoints;
  if (commentCount >= 5) reasons.push(`${commentCount} comments — actively discussed.`);

  // 4. Blast radius (max 15): linked issues + subtasks + components.
  const links = issue?.fields?.issuelinks?.length ?? 0;
  const subtasks = issue?.fields?.subtasks?.length ?? 0;
  const components = issue?.fields?.components?.length ?? 0;
  const blastPoints = Math.min(15, links * 3 + subtasks * 2 + components * 2);
  score += blastPoints;
  if (links > 0) reasons.push(`Linked to ${links} other issue(s).`);

  // 5. Freshness (max 15): updated in the last 7 days = full points,
  // decaying to 0 at 60 days without an update. Stale issues sink.
  const updated = issue?.fields?.updated ? new Date(issue.fields.updated) : null;
  const daysSinceUpdate =
    updated && !Number.isNaN(updated) ? (now - updated.getTime()) / 86400000 : 60;
  const freshnessPoints = Math.max(0, 15 - Math.max(0, daysSinceUpdate - 7) * (15 / 53));
  score += freshnessPoints;
  if (daysSinceUpdate > 60) reasons.push('No update for over 60 days — possibly abandoned.');

  const total = Math.round(Math.min(100, Math.max(0, score)));
  const band = priorityBand(total);
  // The five component points ship as structured data (rounded to 1
  // decimal) so the panel can draw the Score breakdown bars — the
  // numbers no longer live inside the reasons strings. The weights
  // and formula above are untouched; this only exposes what was
  // already computed.
  const round1 = (n) => Math.round(n * 10) / 10;
  const breakdown = {
    impact: round1(impactPoints),
    age: round1(agePoints),
    activity: round1(activityPoints),
    blast: round1(blastPoints),
    freshness: round1(freshnessPoints),
  };
  return { score: total, band, reasons, breakdown };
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
    .sort((a, b) => b.score - a.score || String(a.displayName || '').localeCompare(String(b.displayName || '')));
}
