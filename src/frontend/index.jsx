/**
 * src/frontend/index.jsx — Jira issue panel (UI Kit 2).
 *
 * Read-only panel: shows the triage score, priority band, and reasons
 * for the issue the user is looking at. It calls the `getTriage`
 * resolver defined in src/index.js via `invoke` from @forge/bridge.
 * The issue key comes from the product context — no guessing, no
 * hard-coded keys.
 *
 * MINIMAL RENDER LESSON (2026-11-25, v2.4.0): only Text inside Stack
 * was safe then, because `Section` is NOT exported by @forge/react
 * in UI Kit 2 (only FormSection / SectionMessage exist), so the named
 * import resolved to `undefined` and the success render path — the
 * ONLY path that used <Section> — threw "Element type is invalid" and
 * unmounted the whole tree. `Strong` is a deprecated UI Kit 1 markup
 * component; not used.
 *
 * VISUAL UPGRADE (2026-11-26, v2.8.0): the panel was plain white
 * Stack + Text and users could not tell the bands apart at a glance.
 * Only components verified against the INSTALLED @forge/react 12.6.0
 * type declarations are used here — checked in
 * node_modules/@forge/react/out/components/ui-kit-components.d.ts and
 * node_modules/@atlaskit/forge-react-types/dist/types/components/__generated__/:
 *   - Heading (size xxlarge…xxsmall) — big score
 *   - Lozenge (appearance danger/warning/inprogress/default/…) — band pill
 *   - Badge (appearance …, numeric children only) — NOT used; the
 *     score is rendered as Heading text instead, a Badge is for tallies
 *   - ProgressBar (value 0..1, ariaLabel) — score bar
 *   - Inline (space, alignBlock) — score + band on one row
 *   - List (type ordered|unordered) + ListItem — reasons, one per line
 *   - Button (onClick, appearance, isDisabled) — interactive actions
 *   - Stack, Text, useProductContext — as before
 * No Section, no Strong. Every render path still coerces the resolver
 * payload to safe primitives first so a malformed payload can never
 * throw and blank the panel.
 *
 * INTERACTIVE BUTTONS (2026-11-26, v2.9.0): the panel was read-only
 * and users felt there was nothing in it. Two buttons now call the
 * getAssignee / getFixPlan resolvers (src/index.js) and expand the
 * result inline — no navigation, no modal:
 *   - 查看负责人推荐: candidates come from real Jira data only. The
 *     Test Triage project has no resolved issues and no assignees, so
 *     the honest result is "暂无可推荐的负责人", never a made-up name.
 *   - 生成修复计划: steps built from the issue's own title and
 *     description; no invented file paths or links.
 */

import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Text,
  Stack,
  Inline,
  Heading,
  Lozenge,
  ProgressBar,
  List,
  ListItem,
  Button,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Band label (as returned by the backend, e.g. "P2-Medium") -> Lozenge
// appearance. Red = most urgent, grey = least. Unknown bands fall
// back to the neutral grey so the panel never breaks on new data.
const BAND_APPEARANCE = {
  P0: 'danger',
  P1: 'warning',
  P2: 'inprogress',
  P3: 'default',
};

const App = () => {
  const context = useProductContext();
  const [triage, setTriage] = useState(null);
  const [error, setError] = useState(null);
  // Interactive results: null = not requested yet. Each button loads
  // on demand so the panel stays fast on first open.
  const [assignee, setAssignee] = useState(null);
  const [assigneeLoading, setAssigneeLoading] = useState(false);
  const [fixPlan, setFixPlan] = useState(null);
  const [fixPlanLoading, setFixPlanLoading] = useState(false);

  // The issue key is only available once the product context loads.
  const issueKey = context?.extension?.issue?.key;

  useEffect(() => {
    if (!issueKey) return;
    invoke('getTriage', { issueKey })
      .then(setTriage)
      .catch((err) => setError(String(err?.message || err)));
  }, [issueKey]);

  const loadAssignee = () => {
    if (!issueKey || assigneeLoading) return;
    setAssigneeLoading(true);
    invoke('getAssignee', { issueKey })
      .then(setAssignee)
      .catch((err) => setAssignee({ error: String(err?.message || err) }))
      .finally(() => setAssigneeLoading(false));
  };

  const loadFixPlan = () => {
    if (!issueKey || fixPlanLoading) return;
    setFixPlanLoading(true);
    invoke('getFixPlan', { issueKey })
      .then(setFixPlan)
      .catch((err) => setFixPlan({ error: String(err?.message || err) }))
      .finally(() => setFixPlanLoading(false));
  };

  if (error) return <Text>Could not load the triage summary: {error}</Text>;
  if (!issueKey) return <Text>Loading issue…</Text>;
  if (!triage) return <Text>Scoring {issueKey}…</Text>;
  if (triage.error) return <Text>Could not score {issueKey}: {triage.error}</Text>;

  // Defensive: never let a malformed resolver payload crash the render
  // into a blank panel (a render throw unmounts the whole UI Kit tree
  // with no error text). Coerce everything to safe primitives.
  const reasons = Array.isArray(triage.reasons) ? triage.reasons : [];
  const band = String(triage.band ?? 'Unknown');
  const score = Number(triage.score);
  const hasScore = Number.isFinite(score);
  const scoreText = hasScore ? String(score) : '?';
  // ProgressBar takes 0..1; clamp so a stray >100 or negative score
  // can never push the bar out of range.
  const barValue = hasScore ? Math.min(1, Math.max(0, score / 100)) : 0;
  const bandKey = band.slice(0, 2).toUpperCase();
  const lozengeAppearance = BAND_APPEARANCE[bandKey] || 'default';

  return (
    <Stack space="space.200">
      <Text>{String(triage.issueKey || issueKey)}</Text>
      <Inline space="space.100" alignBlock="center">
        <Heading size="large">{scoreText}/100</Heading>
        <Lozenge appearance={lozengeAppearance}>{band}</Lozenge>
      </Inline>
      <ProgressBar
        value={barValue}
        ariaLabel={`Triage score ${scoreText} out of 100, band ${band}`}
      />
      {/* Fallback to the issue key: an empty summary renders an empty
          <Text> that collapses to nothing (SCRUM-1 reload / SCRUM-3). */}
      <Text>{String(triage.summary || triage.issueKey || issueKey)}</Text>
      <Heading size="small">Why this score</Heading>
      <List type="unordered">
        {reasons.map((reason, i) => (
          <ListItem key={i}>{String(reason)}</ListItem>
        ))}
      </List>
      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={loadAssignee} isDisabled={assigneeLoading}>
          {assigneeLoading ? '正在查找负责人…' : '查看负责人推荐'}
        </Button>
        <Button onClick={loadFixPlan} isDisabled={fixPlanLoading}>
          {fixPlanLoading ? '正在生成修复计划…' : '生成修复计划'}
        </Button>
      </Inline>
      {assignee && (
        <Stack space="space.100">
          <Heading size="small">推荐负责人</Heading>
          {assignee.error ? (
            <Text>查不到负责人：{String(assignee.error)}</Text>
          ) : !Array.isArray(assignee.candidates) || assignee.candidates.length === 0 ? (
            <Text>暂无可推荐的负责人（测试项目无真实用户）。</Text>
          ) : (
            <Stack space="space.100">
              <Text>
                推荐 {String(assignee.candidates[0].displayName || '未知')}（
                {String(Number(assignee.candidates[0].score) || 0)} 分）
              </Text>
              <List type="unordered">
                {(Array.isArray(assignee.candidates[0].reasons)
                  ? assignee.candidates[0].reasons
                  : []
                ).map((r, i) => (
                  <ListItem key={i}>{String(r)}</ListItem>
                ))}
              </List>
              {assignee.candidates.slice(1).map((c, i) => (
                <Text key={i}>
                  {String(c.displayName || '未知')} — {String(Number(c.score) || 0)} 分
                </Text>
              ))}
            </Stack>
          )}
        </Stack>
      )}
      {fixPlan && (
        <Stack space="space.100">
          <Heading size="small">修复计划</Heading>
          {fixPlan.error ? (
            <Text>生成不了修复计划：{String(fixPlan.error)}</Text>
          ) : (
            <Stack space="space.100">
              <List type="ordered">
                {(Array.isArray(fixPlan.steps) ? fixPlan.steps : [])
                  .slice(0, 5)
                  .map((step, i) => (
                    <ListItem key={i}>{String(step)}</ListItem>
                  ))}
              </List>
              {Array.isArray(fixPlan.likelyAreas) && fixPlan.likelyAreas.length > 0 && (
                <Text>可能涉及：{fixPlan.likelyAreas.map(String).join('、')}</Text>
              )}
            </Stack>
          )}
        </Stack>
      )}
      <Text>Ask Triage Agent in Rovo Chat for the owner and a fix plan.</Text>
    </Stack>
  );
};

ForgeReconciler.render(<App />);
