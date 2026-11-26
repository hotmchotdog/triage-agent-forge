/**
 * src/frontend/index.jsx — Jira issue panel (UI Kit 2).
 *
 * Read-only panel: shows the triage score, priority band, and reasons
 * for the issue the user is looking at. It calls the `getTriage`
 * resolver defined in src/index.js via `invoke` from @forge/bridge.
 * The issue key comes from the product context — no guessing, no
 * hard-coded keys.
 *
 * MINIMAL RENDER (2026-11-25, v2.4.0): only Text inside Stack.
 * Root cause of the 2.0.0–2.3.0 blank panel, verified at runtime:
 * `Section` is NOT exported by @forge/react in UI Kit 2 (only
 * FormSection / SectionMessage exist), so the named import resolved
 * to `undefined` and the success render path — the ONLY path that
 * used <Section> — threw "Element type is invalid" and unmounted
 * the whole tree. That is why "Scoring…" showed and then the panel
 * went blank, while the backend logs showed getTriage succeeding.
 * `Strong` is a deprecated UI Kit 1 markup component; not used.
 * Keep this file to Text + Stack only until the panel is proven
 * to render in Jira.
 */

import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Stack, useProductContext } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const context = useProductContext();
  const [triage, setTriage] = useState(null);
  const [error, setError] = useState(null);

  // The issue key is only available once the product context loads.
  const issueKey = context?.extension?.issue?.key;

  useEffect(() => {
    if (!issueKey) return;
    invoke('getTriage', { issueKey })
      .then(setTriage)
      .catch((err) => setError(String(err?.message || err)));
  }, [issueKey]);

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
  const scoreText = Number.isFinite(score) ? String(score) : '?';

  return (
    <Stack space="space.100">
      <Text>{String(triage.issueKey || issueKey)} — {band} ({scoreText}/100)</Text>
      {/* Fallback to the issue key: an empty summary renders an empty
          <Text> that collapses to nothing (SCRUM-1 reload / SCRUM-3). */}
      <Text>{String(triage.summary || triage.issueKey || issueKey)}</Text>
      {reasons.map((reason, i) => (
        <Text key={i}>• {String(reason)}</Text>
      ))}
      <Text>Ask Triage Agent in Rovo Chat for the owner and a fix plan.</Text>
    </Stack>
  );
};

ForgeReconciler.render(<App />);
