/**
 * Unit tests for the deterministic scoring in src/scoring.js.
 * Run with: npm test   (Node's built-in runner, no dependencies)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scoreIssue, priorityBand, rankAssignees } from '../src/scoring.js';

function makeIssue(overrides = {}) {
  return {
    fields: {
      priority: { name: 'Medium' },
      issuetype: { name: 'Task' },
      summary: 'Test issue',
      description: '',
      labels: [],
      created: new Date(Date.now() - 2 * 86400000).toISOString(),
      updated: new Date().toISOString(),
      comment: { total: 0 },
      watches: { watchCount: 0 },
      issuelinks: [],
      subtasks: [],
      components: [],
      ...overrides,
    },
  };
}

describe('priorityBand', () => {
  it('maps score ranges to bands', () => {
    assert.equal(priorityBand(95), 'P0-Critical');
    assert.equal(priorityBand(80), 'P0-Critical');
    assert.equal(priorityBand(79), 'P1-High');
    assert.equal(priorityBand(60), 'P1-High');
    assert.equal(priorityBand(59), 'P2-Medium');
    assert.equal(priorityBand(40), 'P2-Medium');
    assert.equal(priorityBand(39), 'P3-Low');
    assert.equal(priorityBand(0), 'P3-Low');
  });
});

describe('scoreIssue', () => {
  it('scores a Highest-priority blocker higher than a plain Low issue', () => {
    const urgent = scoreIssue(
      makeIssue({
        priority: { name: 'Highest' },
        labels: ['blocker'],
        created: new Date(Date.now() - 40 * 86400000).toISOString(),
        comment: { total: 8 },
        issuelinks: [{}, {}, {}],
      }),
    );
    const calm = scoreIssue(makeIssue({ priority: { name: 'Low' } }));
    assert.ok(urgent.score > calm.score, `urgent ${urgent.score} should beat calm ${calm.score}`);
    assert.equal(urgent.band, 'P0-Critical');
  });

  it('is deterministic: same issue, same score', () => {
    const issue = makeIssue({ priority: { name: 'High' }, labels: ['regression'] });
    assert.equal(scoreIssue(issue).score, scoreIssue(issue).score);
  });

  it('stays within 0-100 and always returns reasons', () => {
    const result = scoreIssue(makeIssue());
    assert.ok(result.score >= 0 && result.score <= 100);
    assert.ok(Array.isArray(result.reasons));
  });

  it('handles a missing priority without crashing', () => {
    const result = scoreIssue(makeIssue({ priority: null }));
    assert.ok(result.score >= 0 && result.score <= 100);
    assert.ok(result.reasons.some((r) => r.includes('No priority')));
  });

  it('an issue untouched for 90 days loses freshness points', () => {
    const fresh = scoreIssue(makeIssue());
    const stale = scoreIssue(
      makeIssue({ updated: new Date(Date.now() - 90 * 86400000).toISOString() }),
    );
    assert.ok(stale.score < fresh.score);
    assert.ok(stale.reasons.some((r) => r.includes('abandoned')));
  });

  it('always returns at least 3 reasons, even for a brand-new plain issue', () => {
    const result = scoreIssue(
      makeIssue({
        priority: null,
        issuetype: null,
        summary: '',
        description: '',
        created: new Date().toISOString(),
      }),
    );
    assert.ok(result.reasons.length >= 3, `expected >=3 reasons, got ${result.reasons.length}: ${result.reasons.join(' | ')}`);
    // The numeric breakdown no longer lives in the reasons strings
    // (3.0.0) — it ships as the structured `breakdown` field.
    assert.ok(result.breakdown && typeof result.breakdown.impact === 'number');
  });

  it('returns a breakdown with the five component points that sums to the score', () => {
    const result = scoreIssue(
      makeIssue({
        issuetype: { name: 'Bug' },
        summary: 'Login page crashes on Safari after password reset',
        description: 'Safari shows a blank page, marked URGENT.',
        created: new Date(Date.now() - 10 * 86400000).toISOString(),
        comment: { total: 3 },
        watches: { watchCount: 2 },
        issuelinks: [{}],
      }),
    );
    const b = result.breakdown;
    assert.ok(b, 'breakdown must be present');
    for (const key of ['impact', 'age', 'activity', 'blast', 'freshness']) {
      assert.equal(typeof b[key], 'number', `breakdown.${key} must be a number`);
      assert.ok(b[key] >= 0, `breakdown.${key} must not be negative`);
    }
    assert.ok(b.impact <= 35 && b.age <= 20 && b.activity <= 15 && b.blast <= 15 && b.freshness <= 15);
    // Components are rounded to 1 decimal; the sum must land within
    // rounding distance of the rounded total.
    const sum = b.impact + b.age + b.activity + b.blast + b.freshness;
    assert.ok(
      Math.abs(sum - result.score) < 1,
      `breakdown sum ${sum} should be within 1 of score ${result.score}`,
    );
  });

  it('reasons contain no numeric breakdown rows or Total line', () => {
    const result = scoreIssue(
      makeIssue({
        issuetype: { name: 'Bug' },
        summary: 'Login page crashes on Safari after password reset',
        description: 'Safari shows a blank page, marked URGENT.',
      }),
    );
    assert.ok(
      !result.reasons.some((r) => /\/35|\/20|\/15/.test(r)),
      `no reason should carry a breakdown fraction: ${result.reasons.join(' | ')}`,
    );
    assert.ok(
      !result.reasons.some((r) => r.startsWith('Total')),
      `no Total line in reasons: ${result.reasons.join(' | ')}`,
    );
  });

  it('a Bug with URGENT/crash/白屏 scores at least 10 more than the same Task', () => {
    const bug = scoreIssue(
      makeIssue({
        issuetype: { name: 'Bug' },
        summary: 'Login page crashes on Safari after password reset',
        description: '重設密碼後 Safari 登入頁白屏，標明 URGENT，阻礙登入。',
      }),
    );
    const task = scoreIssue(
      makeIssue({
        issuetype: { name: 'Task' },
        summary: 'Add export to CSV button on reports page',
        description: 'Add a CSV export button following the existing filters.',
      }),
    );
    assert.ok(
      bug.score - task.score >= 10,
      `Bug ${bug.score} should beat Task ${task.score} by >= 10`,
    );
    assert.ok(bug.reasons.some((r) => r.includes('Bug') && r.includes('10')));
    assert.ok(bug.reasons.some((r) => r.includes('urgent') && r.includes('crash') && r.includes('白屏')));
  });

  it('Story gets +2 over Task, all else equal', () => {
    const story = scoreIssue(makeIssue({ issuetype: { name: 'Story' } }));
    const task = scoreIssue(makeIssue({ issuetype: { name: 'Task' } }));
    assert.ok(story.score > task.score, `Story ${story.score} should beat Task ${task.score}`);
  });

  it('keyword bonus is capped at 15 even when all keywords match', () => {
    const all = scoreIssue(
      makeIssue({
        issuetype: { name: 'Task' },
        summary: 'URGENT crash blocking blocker',
        description: '登录失败，白屏，URGENT crash blocking blocker',
      }),
    );
    const three = scoreIssue(
      makeIssue({
        issuetype: { name: 'Task' },
        summary: 'URGENT crash 白屏',
        description: '',
      }),
    );
    assert.equal(all.score, three.score, `capped: all-keywords ${all.score} should equal 3-keywords ${three.score}`);
    assert.ok(all.reasons.some((r) => r.includes('capped at 15')));
  });

  it('reads urgency keywords out of an ADF description object', () => {
    const adf = scoreIssue(
      makeIssue({
        issuetype: { name: 'Bug' },
        summary: 'Login page issue',
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: '登入頁白屏，標明 URGENT' }],
            },
          ],
        },
      }),
    );
    assert.ok(adf.reasons.some((r) => r.includes('白屏') && r.includes('urgent')));
  });

  it("'urgency' alone does not match the 'urgent' keyword (whole-word match)", () => {
    const withUrgency = scoreIssue(
      makeIssue({ summary: 'Check urgency level', description: 'What is the urgency?' }),
    );
    const plain = scoreIssue(makeIssue({ summary: 'Check level', description: 'What is it?' }));
    assert.equal(
      withUrgency.score,
      plain.score,
      `urgency ${withUrgency.score} should score the same as plain ${plain.score}`,
    );
    assert.ok(!withUrgency.reasons.some((r) => r.startsWith('Keywords')));
  });

  it("'low urgency' / 'not urgent' / 'no urgency' do not score as urgent", () => {
    for (const text of [
      'Low urgency, update docs later',
      'This is not urgent',
      'No urgency here',
    ]) {
      const result = scoreIssue(makeIssue({ summary: text, description: '' }));
      assert.ok(
        !result.reasons.some((r) => r.startsWith('Keywords')),
        `"${text}" must not match any keyword: ${result.reasons.join(' | ')}`,
      );
    }
    // A genuinely urgent issue must still match.
    const urgent = scoreIssue(makeIssue({ summary: 'URGENT: login broken', description: '' }));
    assert.ok(urgent.reasons.some((r) => r.startsWith('Keywords') && r.includes('urgent')));
  });

  it("'white screen' matches as an urgency keyword", () => {
    const result = scoreIssue(
      makeIssue({
        issuetype: { name: 'Bug' },
        summary: 'Login page shows white screen on Safari',
        description: 'After password reset the page goes white screen.',
      }),
    );
    assert.ok(result.reasons.some((r) => r.startsWith('Keywords') && r.includes('white screen')));
  });

  it("'blank page' matches as an urgency keyword", () => {
    const result = scoreIssue(
      makeIssue({
        issuetype: { name: 'Bug' },
        summary: 'Login page crashes on Safari after password reset',
        description: 'Safari shows a blank page, marked URGENT.',
      }),
    );
    assert.ok(result.reasons.some((r) => r.startsWith('Keywords') && r.includes('blank page')));
    assert.ok(result.reasons.some((r) => r.includes('urgent') && r.includes('crash') && r.includes('blank page')));
  });

  it("'crashes' matches the 'crash' keyword", () => {
    const result = scoreIssue(
      makeIssue({ summary: 'Login page crashes on Safari', description: '' }),
    );
    assert.ok(result.reasons.some((r) => r.startsWith('Keywords') && r.includes('crash')));
  });

  it('is stable with a fixed `now`: same issue + same now = same score', () => {
    const issue = makeIssue({ priority: { name: 'High' } });
    const now = Date.parse('2026-11-28T12:00:00Z');
    assert.equal(scoreIssue(issue, now).score, scoreIssue(issue, now).score);
    // Age is real: the same issue scores higher 30 days later.
    const later = scoreIssue(issue, now + 30 * 86400000);
    assert.ok(later.score > scoreIssue(issue, now).score);
  });

  it("a genuine URGENT still counts when 'low urgency' appears elsewhere", () => {
    const result = scoreIssue(
      makeIssue({
        summary: 'Low urgency for docs, but URGENT: login is broken',
        description: '',
      }),
    );
    assert.ok(result.reasons.some((r) => r.startsWith('Keywords') && r.includes('urgent')));
    // And a purely negated mention still does not count.
    const negated = scoreIssue(
      makeIssue({ summary: 'Low urgency, update docs later', description: '' }),
    );
    assert.ok(!negated.reasons.some((r) => r.startsWith('Keywords')));
  });

  it('does not crash when labels is not an array', () => {
    const result = scoreIssue(makeIssue({ labels: 'customer-facing' }));
    assert.ok(result.score >= 0 && result.score <= 100);
    assert.ok(Array.isArray(result.reasons));
  });

  it('scores a null/undefined issue without crashing', () => {
    for (const bad of [null, undefined, {}]) {
      const result = scoreIssue(bad);
      assert.ok(result.score >= 0 && result.score <= 100);
      assert.ok(result.reasons.length >= 3);
    }
  });

  it('a stale Highest-priority issue still scores P1 (>= 60), never P2', () => {
    // MOBL-37 shape: Highest, old, stale, almost no activity. Impact
    // alone is now 35 and age 20, so a single comment + a single link
    // is enough to clear P1 — staleness alone can no longer drag a
    // Highest issue down to P2.
    const result = scoreIssue(
      makeIssue({
        priority: { name: 'Highest' },
        issuetype: { name: 'Story' },
        created: new Date(Date.now() - 1264 * 86400000).toISOString(),
        updated: new Date(Date.now() - 90 * 86400000).toISOString(),
        comment: { total: 1 },
        issuelinks: [{}],
      }),
    );
    assert.ok(result.score >= 60, `stale Highest scored ${result.score}, expected >= 60`);
    assert.equal(result.band, 'P1-High');
    assert.ok(
      result.reasons.some((r) => r.includes('Priority "Highest"') && r.includes('45')),
      `expected a Highest priority reason: ${result.reasons.join(' | ')}`,
    );
  });

  it('Critical maps like Highest', () => {
    const base = {
      issuetype: { name: 'Task' },
      created: new Date(Date.now() - 10 * 86400000).toISOString(),
      updated: new Date().toISOString(),
    };
    const critical = scoreIssue(makeIssue({ priority: { name: 'Critical' }, ...base }));
    const highest = scoreIssue(makeIssue({ priority: { name: 'Highest' }, ...base }));
    assert.equal(critical.score, highest.score, `Critical ${critical.score} should equal Highest ${highest.score}`);
    assert.ok(
      critical.reasons.some((r) => r.includes('Priority "Critical"') && r.includes('45')),
      `expected a Critical priority reason: ${critical.reasons.join(' | ')}`,
    );
  });

  it('Lowest stays low (P3)', () => {
    const result = scoreIssue(makeIssue({ priority: { name: 'Lowest' } }));
    assert.ok(result.score < 40, `Lowest scored ${result.score}, expected < 40`);
    assert.equal(result.band, 'P3-Low');
  });

  it('missing priority is still neutral 15 impact points', () => {
    const result = scoreIssue(makeIssue({ priority: null }));
    assert.ok(result.reasons.some((r) => r.includes('No priority set; treated as neutral.')));
    // 15 neutral points, no type/keyword/label bonus: 15/45*35 = 11.7.
    assert.equal(result.breakdown.impact, 11.7);
  });
});

describe('rankAssignees', () => {
  it('prefers component match, then recent similar work, then low load', () => {
    const ranked = rankAssignees(
      [
        { accountId: 'a1', displayName: 'Ana', components: ['API'], recentSimilar: 0, openIssues: 0 },
        { accountId: 'b2', displayName: 'Bo', components: ['UI'], recentSimilar: 3, openIssues: 8 },
        { accountId: 'c3', displayName: 'Cy', components: ['API'], recentSimilar: 2, openIssues: 1 },
      ],
      ['API'],
    );
    assert.equal(ranked[0].accountId, 'c3');
    assert.ok(ranked.every((c) => typeof c.score === 'number' && Array.isArray(c.reasons)));
  });

  it('returns an empty list when there are no candidates', () => {
    assert.deepEqual(rankAssignees([], ['API']), []);
  });

  it('does not crash sorting candidates with a missing displayName', () => {
    const ranked = rankAssignees(
      [
        { accountId: 'a1', components: ['API'], recentSimilar: 1, openIssues: 2 },
        { accountId: 'b2', displayName: 'Bo', components: [], recentSimilar: 0, openIssues: 0 },
      ],
      ['API'],
    );
    assert.equal(ranked.length, 2);
    assert.ok(ranked.every((c) => typeof c.score === 'number'));
  });
});
