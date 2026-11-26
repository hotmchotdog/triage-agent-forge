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
    assert.ok(result.reasons.some((r) => r.includes('Total')));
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
});
