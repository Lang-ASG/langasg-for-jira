import { expect, test, type Page } from '@playwright/test';
import { checkoutGraph } from '../src/planner';
import { assignee, reporter, setup } from '../tests/jira-fixture';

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
  await expect(page.getByRole('cell', { name: 'Split' })).toHaveCount(2);
  await expect(page.getByText('Both approve')).toBeVisible();
  await page.getByLabel('Reporter').selectOption('APPROVE');
  await expect(page.getByText('Both approve')).toHaveCount(3);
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
  const { service } = fixture;
  const calls: string[] = [];
  const rovoCalls: unknown[] = [];
  const navCalls: unknown[] = [];
  let themed = false;

  if (options.preVoteReporter) {
    const first = await service.analyze(reporter, {
      rootKey: 'PAY-42',
      mapping: { ...fixture.types[0], end: 'inwardIssue' },
    });
    if (!first.ok) throw new Error('Pre-vote analyze failed');
    await service.cast(reporter, {
      rootKey: 'PAY-42',
      mapping: { ...fixture.types[0], end: 'inwardIssue' },
      revision: first.revision,
      choice: 'APPROVE',
    });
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
      case 'listLinkTypes': return service.listLinkTypes(assignee);
      case 'searchIssues': return service.searchIssues(assignee, args.payload);
      case 'analyze': return service.analyze(assignee, args.payload);
      case 'cast': return service.cast(assignee, args.payload);
      default: throw new Error('Unexpected invocation ' + functionKey);
    }
  });
  await page.addInitScript(() => {
    const host = window as unknown as { forgeTestCall: unknown };
    Object.assign(window, { __bridge: { callBridge: host.forgeTestCall } });
  });
  return { ...fixture, calls, rovoCalls, navCalls, themed: () => themed };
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
  await expect(page.getByText('Visible to you')).toBeVisible();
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
  await expect(recommendation(page)).toContainText('can proceed in parallel');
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

test('review confirmation uses single-scan cast analysis and copies completed decision summary', async ({ page }) => {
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
  await expect(page.getByRole('heading', { name: 'Split', exact: true })).toBeVisible();
  await expect(button(page, 'Approve')).toHaveCount(0);
  // cast() returns the refreshed Analysis directly, avoiding a redundant follow-up analyze call.
  expect(calls).toEqual(['listLinkTypes', 'analyze', 'cast']);
  await button(page, 'Copy decision summary').click();
  await expect(button(page, 'Copied summary')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('LangASG Release Decision — PAY-42: Release check');
  expect(copied).toContain('Outcome: Split (Assignee: Hold, Reporter: Approve)');
});

test('jira:issuePanel auto-loads standard Blocks, opens Rovo with context, and links to full planner', async ({ page }) => {
  const { calls, rovoCalls, navCalls, themed } = await mountBridge(page, {
    bits: '000', panelIssueKey: 'PAY-42', rovoEnabled: true,
  });
  await page.goto('/');
  await expect(recommendation(page)).toContainText('Finish PAY-39 to unblock PAY-40 and PAY-41.');
  expect(themed()).toBe(true);
  expect(calls).toEqual(['listLinkTypes', 'analyze']);
  await button(page, 'Ask Rovo').click();
  await expect.poll(() => rovoCalls).toEqual([{
    agentKey: 'langasg-release-guide',
    agentName: 'LangASG Release Guide',
    prompt: 'What does finishing PAY-39 unlock for PAY-42?',
  }]);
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
