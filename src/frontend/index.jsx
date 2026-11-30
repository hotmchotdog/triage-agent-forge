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
 *   - View owner recommendation: candidates come from real Jira data only. The
 *     Test Triage project has no resolved issues and no assignees, so
 *     the honest result is "No owner to recommend", never a made-up name.
 *   - Generate fix plan: steps built from the issue's own title and
 *     description; no invented file paths or links.
 *
 * SCORE BREAKDOWN (2026-11-28, v3.0.0, Gemini Scheme A): the score's
 * "why" was eight lines of text, three of them repeating numbers
 * already shown at the top. Now the five component points arrive as
 * structured data (backend `breakdown` field) and render as five
 * small bars under a "Score breakdown" heading, plus a four-pill band
 * scale (P3/P2/P1/P0, current band coloured). Reasons are slimmed to
 * the explanatory lines only (type / keywords / labels / warnings);
 * the numeric rows and the Total line are gone from the backend and
 * filtered here too, so a stale cached payload can never show them
 * twice. Title moved to the very top (it used to sit under the
 * progress bar). Buttons are full-width, stacked. The empty
 * assignee state is a SectionMessage so it reads as designed, not
 * as an error. Only components verified against the INSTALLED
 * @forge/react 12.6.0 type declarations are used — SectionMessage
 * (children | appearance | title) and Button `shouldFitContainer`
 * were both checked in
 * node_modules/@atlaskit/forge-react-types/dist/types/components/__generated__/;
 * ProgressBar inside Inline is the one first-time combination here,
 * to be confirmed by the browser retest.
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
  SectionMessage,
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

// Score breakdown rows (3.0.0): label + max points per component.
// The values come from the backend `breakdown` field as numbers.
const BREAKDOWN_ROWS = [
  { key: 'impact', label: 'Impact', max: 35 },
  { key: 'age', label: 'Age', max: 20 },
  { key: 'activity', label: 'Activity', max: 15 },
  { key: 'blast', label: 'Blast radius', max: 15 },
  { key: 'freshness', label: 'Freshness', max: 15 },
];

// Band scale pills, low to high. The current band is shown in its
// colour; the rest are neutral grey.
const BAND_SCALE = [
  { key: 'P3', label: 'P3-Low' },
  { key: 'P2', label: 'P2-Medium' },
  { key: 'P1', label: 'P1-High' },
  { key: 'P0', label: 'P0-Critical' },
];

// Stale numeric breakdown rows the backend stopped emitting in 3.0.0
// (impact X/35, "age/freshness contributes X/20", Activity/Blast
// radius lines, Total line, Opened/Updated day lines). Dropped here
// so an old cached payload can never duplicate the breakdown bars.
const BREAKDOWN_REASON_PATTERN =
  /impact \d+(\.\d+)?\/35|age contributes|freshness contributes|^Activity:|^Blast radius:|^Total \d+\/100|^Opened \d+ day\(s\) ago|^Updated \d+ day\(s\) ago/;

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
  // Fallback to the issue key: an empty summary renders an empty
  // <Text> that collapses to nothing (SCRUM-1 reload / SCRUM-3).
  const summaryText = String(triage.summary || triage.issueKey || issueKey);
  // Reasons filter (belt and braces): the backend no longer emits the
  // numeric breakdown rows or the Total line (3.0.0), but drop them
  // here too so a stale cached payload can never show them twice —
  // the numbers already live in the breakdown bars below.
  const reasons = (Array.isArray(triage.reasons) ? triage.reasons : []).filter(
    (r) => !BREAKDOWN_REASON_PATTERN.test(String(r)),
  );
  const band = String(triage.band ?? 'Unknown');
  const score = Number(triage.score);
  const hasScore = Number.isFinite(score);
  const scoreText = hasScore ? String(score) : '?';
  // ProgressBar takes 0..1; clamp so a stray >100 or negative score
  // can never push the bar out of range.
  const barValue = hasScore ? Math.min(1, Math.max(0, score / 100)) : 0;
  const bandKey = band.slice(0, 2).toUpperCase();
  const lozengeAppearance = BAND_APPEARANCE[bandKey] || 'default';
  // Score breakdown: five component points as structured data
  // (3.0.0, backend `breakdown` field). If an old/stale payload has
  // no breakdown, the section is hidden instead of guessing numbers.
  const breakdown =
    triage.breakdown && typeof triage.breakdown === 'object' ? triage.breakdown : null;
  const breakdownValue = (key) => {
    const v = Number(breakdown?.[key]);
    return Number.isFinite(v) ? v : 0;
  };

  return (
    <Stack space="space.200">
      {/* Title first: the score below belongs to this issue. */}
      <Heading size="small">{summaryText}</Heading>
      <Inline space="space.100" alignBlock="center">
        <Heading size="large">{scoreText}/100</Heading>
        <Lozenge appearance={lozengeAppearance}>{band}</Lozenge>
      </Inline>
      <ProgressBar
        value={barValue}
        ariaLabel={`Triage score ${scoreText} out of 100, band ${band}`}
      />
      {breakdown && (
        <Stack space="space.100">
          <Heading size="small">Score breakdown</Heading>
          {BREAKDOWN_ROWS.map((row) => {
            const value = breakdownValue(row.key);
            return (
              <Inline key={row.key} space="space.100" alignBlock="center">
                <Text>{row.label}</Text>
                <ProgressBar
                  value={Math.min(1, Math.max(0, value / row.max))}
                  ariaLabel={`${row.label} contributes ${value.toFixed(1)} out of ${row.max}`}
                />
                <Text>
                  {value.toFixed(1)}/{row.max}
                </Text>
              </Inline>
            );
          })}
        </Stack>
      )}
      {/* Band scale: four pills, the current band in its colour, the
          rest grey — shows where this score sits at a glance. */}
      <Inline space="space.100" alignBlock="center">
        {BAND_SCALE.map((b) => (
          <Lozenge
            key={b.label}
            appearance={b.key === bandKey ? BAND_APPEARANCE[b.key] || 'default' : 'default'}
          >
            {b.label}
          </Lozenge>
        ))}
      </Inline>
      <Heading size="small">Why this score</Heading>
      <List type="unordered">
        {reasons.map((reason, i) => (
          <ListItem key={i}>{String(reason)}</ListItem>
        ))}
      </List>
      <Stack space="space.100">
        <Button
          appearance="primary"
          onClick={loadAssignee}
          isDisabled={assigneeLoading}
          shouldFitContainer
        >
          {assigneeLoading ? 'Finding owner…' : 'View owner recommendation'}
        </Button>
        <Button onClick={loadFixPlan} isDisabled={fixPlanLoading} shouldFitContainer>
          {fixPlanLoading ? 'Generating fix plan…' : 'Generate fix plan'}
        </Button>
      </Stack>
      {assignee && (
        <Stack space="space.100">
          <Heading size="small">Recommended owner</Heading>
          {assignee.error ? (
            <Text>Could not load owner: {String(assignee.error)}</Text>
          ) : !Array.isArray(assignee.candidates) || assignee.candidates.length === 0 ? (
            <SectionMessage appearance="information" title="No owner to recommend">
              <Text>No real users in this test project.</Text>
            </SectionMessage>
          ) : (
            <Stack space="space.100">
              <Text>
                Recommended {String(assignee.candidates[0].displayName || 'Unknown')} (
                {String(Number(assignee.candidates[0].score) || 0)} points)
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
                  {String(c.displayName || 'Unknown')} — {String(Number(c.score) || 0)} points
                </Text>
              ))}
            </Stack>
          )}
        </Stack>
      )}
      {fixPlan && (
        <Stack space="space.100">
          <Heading size="small">Fix plan</Heading>
          {fixPlan.error ? (
            <Text>Could not generate fix plan: {String(fixPlan.error)}</Text>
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
                <Text>Likely areas: {fixPlan.likelyAreas.map(String).join(', ')}</Text>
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
