import { expect, test, type Page } from '@playwright/test';
import type { Analysis } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { analyzeInput, assignee, reporter, setup } from '../tests/jira-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const recommendation = (page: Page) => page.getByRole('region', { name: 'Recommendation' });

test('checkout walkthrough works offline from the Forge bridge and Rovo', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await button(page, 'Try the checkout example').click();
  await expect(recommendation(page)).toContainText('Finish PAY-39 to unblock PAY-40 and PAY-41.');
  await button(page, 'Why this task?').click();
  await expect(recommendation(page)).toContainText('PAY-40, PAY-41 and PAY-42');
  await expect(page.locator('path[marker-end="url(#focus)"]')).toHaveCount(4);
  await button(page, 'Assume Done').click();
  await expect(recommendation(page)).toContainText('Hypothetical');
  await expect(recommendation(page)).toContainText('PAY-40 and PAY-41 become actionable');
  await expect(button(page, 'Review')).toBeDisabled();
  await button(page, 'Table').click();
  const table = page.getByRole('table', { name: 'Issues and reasons' });
  await expect(table.getByRole('cell', { name: 'Actionable' })).toHaveCount(2);
  await expect(table.getByRole('cell', { name: 'Assumed Done' })).toHaveCount(1);
  await button(page, 'Reset').click();
  await expect(recommendation(page)).toContainText('Finish PAY-39');
  await button(page, 'Inspect plan').click();
  await expect(page.getByText('10 logical checks · 4 evaluations · 6 reuses')).toBeVisible();
  await button(page, 'B05').click();
  await expect(page.getByText(/Full truth table 0001/)).toBeVisible();
  await button(page, 'Actual evaluations').click();
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(4);
  await button(page, 'Rehearse review').click();
  await expect(page.getByText(/This simulation cannot approve a release/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Simulated · Split' })).toHaveCount(2);
  await expect(page.getByText('Both approved')).toBeVisible();
  await page.getByLabel('Reporter').selectOption('APPROVE');
  await expect(page.getByText('Both approved')).toHaveCount(3);
  await button(page, 'Review').click();
  await expect(button(page, 'Approve')).toHaveCount(0);
  await button(page, 'Refresh').click();
  await expect(page.getByRole('status')).toContainText('No inputs changed');
  expect(errors).toEqual([]);
});

test('narrow screens retain keyboard access to the example and the table', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto('/');
  await button(page, 'Try the checkout example').press('Enter');
  await button(page, 'Table').press('Enter');
  await expect(page.getByRole('rowheader')).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await button(page, 'Assume Done').press('Enter');
  await button(page, 'Refresh').press('Enter');
  await expect(recommendation(page)).toContainText('Next action');
});

interface BridgeOptions {
  bits: string;
  panelIssueKey?: string;
  rovoEnabled?: boolean;
  preVoteReporter?: boolean;
}

// Replace only the host-owned callBridge. The installed @forge/bridge client,
// React build, resolver service, planner and review protocol all run here.
async function mountBridge(page: Page, options: BridgeOptions) {
  const fixture = setup(checkoutGraph(options.bits));
  fixture.store.time = Date.now();
  const { guarded } = fixture;
  const calls: string[] = [];
  const analyses: Analysis[] = [];
  const rovoCalls: unknown[] = [];
  const navCalls: unknown[] = [];
  let themed = false;

  if (options.preVoteReporter) {
    const first = await fixture.service.analyze(reporter, analyzeInput);
    if (!first.ok) throw new Error('Pre-vote analyze failed');
    const vote = await fixture.service.cast(reporter, { ...analyzeInput, revision: first.revision, choice: 'APPROVE' });
    expect(vote.status).toBe('saved');
  }

  await page.exposeFunction('forgeTestCall', (method: string, args: Record<string, unknown>) => {
    if (method === 'enableTheming') {
      themed = true;
      return undefined;
    }
    if (method === 'getContext') {
      return options.panelIssueKey
        ? { moduleKey: 'langasg-release-panel', extension: { issue: { key: options.panelIssueKey } } }
        : { moduleKey: 'langasg-release-planner', extension: {} };
    }
    if (method === 'isRovoEnabled') return Boolean(options.rovoEnabled);
    if (method === 'openRovo') {
      rovoCalls.push(args);
      return true;
    }
    if (method === 'navigate') {
      navCalls.push(args);
      return undefined;
    }
    if (method !== 'invoke') throw new Error('Unexpected method ' + method);
    const functionKey = String(args.functionKey);
    calls.push(functionKey);
    switch (functionKey) {
      case 'listLinkTypes': return guarded.listLinkTypes(assignee);
      case 'searchIssues': return guarded.searchIssues(assignee, args.payload);
      case 'analyze': return guarded.analyze(assignee, args.payload).then(result => {
        if (result.ok) analyses.push(result);
        return result;
      });
      case 'cast': return guarded.cast(assignee, args.payload);
      default: throw new Error('Unexpected invocation ' + functionKey);
    }
  });
  await page.addInitScript(() => {
    const host = window as unknown as { forgeTestCall: unknown };
    Object.assign(window, { __bridge: { callBridge: host.forgeTestCall } });
  });
  return { ...fixture, calls, analyses, rovoCalls, navCalls, themed: () => themed };
}

async function openJira(page: Page, bits: string, extra: Partial<BridgeOptions> = {}) {
  const ctx = await mountBridge(page, { bits, ...extra });
  await page.goto('/');
  await page.getByLabel('Release issue key').fill('pay-42');
  await button(page, 'Analyze').click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: 'Analyze' });
  // Standard Blocks pre-selects the inward "is blocked by" direction for 1-click confirmation.
  await expect(dialog.getByRole('radio', { name: /is blocked by/ })).toBeChecked();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByText('Visible at scan time')).toBeVisible();
  return ctx;
}

test('simulation and rehearsal never invoke cast, refresh shows changes and revocation clears the view', async ({ page }) => {
  const { data, calls } = await openJira(page, '000');
  await button(page, 'Assume Done').click();
  await button(page, 'Rehearse review').click();
  await page.getByLabel('Assignee').selectOption('HOLD');
  expect(calls).toEqual(['listLinkTypes', 'analyze']);
  data.get('PAY-39')!.fields.status = { id: '2', name: 'Done', statusCategory: { key: 'done' } };
  await button(page, 'Refresh').click();
  await expect(page.getByRole('status')).toContainText('PAY-39 changed status');
  await expect(recommendation(page)).toContainText('were actionable in parallel at scan time');
  // Clicking an actionable SVG card updates the selected task directly from the graph.
  await page.getByRole('button', { name: /Select PAY-41/ }).click();
  await expect(page.getByLabel('Explore an actionable issue')).toHaveValue('PAY-41');
  data.delete('PAY-39');
  await button(page, 'Refresh').click();
  await expect(page.getByRole('alert')).toContainText('permissions');
  await expect(recommendation(page)).toHaveCount(0);
  await expect(button(page, 'Retry previous scan')).toBeVisible();
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'analyze', 'analyze']);
});

test('confirmation produces a revision-bound receipt and summary without an extra scan', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const { calls } = await openJira(page, '111', { preVoteReporter: true });
  await button(page, 'Review').click();
  await expect(page.getByText(/Two-person voting and data cleanup/)).toBeVisible();
  await button(page, 'Approve').click();
  await expect(page.getByRole('dialog')).toContainText(/seven days/);
  await button(page, 'Cancel').click();
  expect(calls).toEqual(['listLinkTypes', 'analyze']);
  await button(page, 'Hold').click();
  await button(page, 'Confirm Hold').click();
  await expect(page.getByRole('status')).toContainText('Decision saved.');
  await expect(page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recorded · Split', exact: true })).toBeVisible();
  await expect(button(page, 'Approve')).toHaveCount(0);
  await expect(recommendation(page)).toHaveCount(0);
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'cast']);
  const revision = await page.getByText(/^Revision /).getAttribute('title');
  expect(revision).toMatch(/^[a-f0-9]{64}$/);
  await button(page, 'Copy decision summary').click();
  await expect(button(page, 'Copied summary')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('LangASG review record · PAY-42 · Current readiness is unverified.');
  expect(copied).toContain('Revision ' + revision);
  expect(copied).toContain('Review read ' + await page.getByText(/^Review read /).getAttribute('title'));
  expect(copied).toMatch(/Review evidence [a-f0-9]{64}/);
  expect(copied).toContain('Recorded outcome for this revision · Split (Assignee · Hold, Reporter · Approve)');
  expect(copied).toContain('Jira may have changed. Refresh before acting.');
});

test('a lost cast acknowledgement cannot trigger a silent scan or restore the old plan', async ({ page }) => {
  const { calls, guarded: service, store } = await openJira(page, '111', { preVoteReporter: true });
  const cast = service.cast;
  service.cast = async (...args) => {
    await cast(...args);
    throw new Error('Lost reply');
  };
  const writes = store.writes;
  await button(page, 'Review').click();
  await button(page, 'Approve').click();
  await button(page, 'Confirm Approve').click();
  await expect(page.getByRole('alert')).toContainText('The vote could not be verified.');
  expect(store.writes).toBe(writes + 1);
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'cast']);
  await expect(recommendation(page)).toHaveCount(0);
  await expect(button(page, 'Approve')).toHaveCount(0);
  await button(page, 'Refresh').click();
  await expect(recommendation(page)).toContainText('Both approved on revision');
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'cast', 'analyze']);
});

test('history evidence invalidates approvals even when the visible issue fields return to their old values', async ({ page }) => {
  const { data, calls } = await openJira(page, '111', { preVoteReporter: true });
  await button(page, 'Review').click();
  await button(page, 'Approve').click();
  await button(page, 'Confirm Approve').click();
  await expect(page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible();
  await button(page, 'Refresh').click();
  await expect(recommendation(page)).toContainText('Both approved on revision');
  const previous = await page.getByText(/^Revision /).getAttribute('title');
  // The issue's current status and updated timestamp are identical. Only
  // the visible history of the two transitions distinguishes this ABA.
  data.get('PAY-40')!.changelog = {
    startAt: 0, maxResults: 100, total: 2, histories: [{ id: '701' }, { id: '702' }],
  };
  await button(page, 'Refresh').click();
  await expect(page.getByRole('status')).toContainText('The review evidence changed. New revision.');
  expect(await page.getByText(/^Revision /).getAttribute('title')).not.toBe(previous);
  await expect(recommendation(page)).toContainText('0 of 2 decisions recorded.');
  await button(page, 'Review').click();
  await expect(button(page, 'Copy decision summary')).toHaveCount(0);
  await expect(button(page, 'Approve')).toBeVisible();
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'cast', 'analyze', 'analyze']);
});

test('the UI rejects a cast labelled as a fresh scan and a scan labelled as a receipt', async ({ page }) => {
  const { calls, guarded: service } = await openJira(page, '111', { preVoteReporter: true });
  const cast = service.cast;
  service.cast = async (...args) => {
    const result = await cast(...args);
    if (result.analysis) result.analysis.source = 'scan';
    return result;
  };
  await button(page, 'Review').click();
  await button(page, 'Approve').click();
  await button(page, 'Confirm Approve').click();
  await expect(page.getByRole('alert')).toContainText('The vote could not be verified.');
  await expect(recommendation(page)).toHaveCount(0);
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'cast']);

  const analyze = service.analyze;
  service.analyze = async (...args) => {
    const result = await analyze(...args);
    if (result.ok) result.source = 'receipt';
    return result;
  };
  await button(page, 'Refresh').click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the Jira scan and review.');
  await expect(recommendation(page)).toHaveCount(0);
  await expect(button(page, 'Copy decision summary')).toHaveCount(0);
});

test('issue panel and explicit refresh show historical approvals only', async ({ page }) => {
  const { calls, service } = await mountBridge(page, { bits: '111', panelIssueKey: 'PAY-42', preVoteReporter: true });
  const result = await service.analyze(assignee, analyzeInput);
  if (!result.ok) throw new Error(result.message);
  const vote = await service.cast(assignee, {
    ...analyzeInput, revision: result.revision, roundId: result.review.roundId, choice: 'APPROVE',
  });
  expect(vote.status).toBe('saved');
  await page.goto('/');
  await button(page, 'Review').click();
  await expect(page.getByRole('heading', { name: 'Recorded · Both approved', exact: true })).toBeVisible();
  await expect(recommendation(page)).toContainText('Current readiness is unverified.');
  await expect(recommendation(page)).not.toContainText('Proceed with your usual release checks.');
  expect(calls).toEqual(['listLinkTypes', 'analyze']);
  await button(page, 'Refresh').click();
  await expect(recommendation(page)).toContainText('Both approved on revision');
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'analyze']);
});

test('jira:issuePanel auto-loads standard Blocks, opens Rovo with context, and links to full planner', async ({ page }) => {
  const { calls, analyses, rovoCalls, navCalls, themed } = await mountBridge(page, {
    bits: '000', panelIssueKey: 'PAY-42', rovoEnabled: true,
  });
  await page.goto('/');
  await expect(recommendation(page)).toContainText('Finish PAY-39 to unblock PAY-40 and PAY-41.');
  expect(themed()).toBe(true);
  expect(calls).toEqual(['listLinkTypes', 'analyze']);
  await button(page, 'Ask Rovo').click();
  const revision = await page.getByText(/^Revision /).getAttribute('title');
  expect(revision).toMatch(/^[a-f0-9]{64}$/);
  await expect.poll(() => rovoCalls).toEqual([{
    agentKey: 'langasg-release-guide',
    agentName: 'LangASG Release Guide',
    prompt: expect.stringContaining('What does finishing PAY-39 unlock for PAY-42?'),
  }]);
  const { prompt } = rovoCalls[0] as { prompt: string };
  expect(analyses[0].reviewEvidence).toMatch(/^[0-9a-f]{64}$/);
  expect(prompt).toContain(JSON.stringify({
    releaseKey: 'PAY-42', linkTypeId: analyzeInput.mapping.id, blockedByEnd: analyzeInput.mapping.end,
    expectedRevision: revision, expectedReviewEvidence: analyses[0].reviewEvidence, assumeDone: 'PAY-39',
  }));
  expect(prompt).toContain('stop on mismatch');
  expect(prompt).not.toMatch(/reporter|assignee|confirmation|roundId|APPROVE|HOLD/);
  await button(page, 'Open full planner').click();
  await expect.poll(() => navCalls).toEqual([{ target: 'module', moduleKey: 'langasg-release-planner', type: 'new-tab' }]);
});

test('issue search autocomplete picks a release key on Start', async ({ page }) => {
  const { calls } = await mountBridge(page, { bits: '000' });
  await page.goto('/');
  await page.getByLabel('Release issue key').fill('Release');
  const option = page.getByRole('button', { name: /PAY-42.*Release check/ });
  await expect(option).toBeVisible();
  await option.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Analyze' }).click();
  await expect(recommendation(page)).toContainText('Finish PAY-39');
  expect(calls).toEqual(['searchIssues', 'listLinkTypes', 'analyze']);
});
