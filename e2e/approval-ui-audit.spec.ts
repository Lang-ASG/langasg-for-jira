// UI-1 through UI-10 retain the schedules from the v2.2.0 approval audit.
// Use the production UI and release service. Only Jira, storage, clocks and
// the Forge host transport are simulated. No tests call an external service.
import { expect, test, type Page } from '@playwright/test';
import { checkoutGraph } from '../src/planner';
import { reviewStatus } from '../src/explain';
import { confirmedReleases } from '../src/releases';
import { reportRetained } from '../src/review/privacy';
import { WEEK } from '../src/review/storage';
import type { Analysis, Choice, Mapping } from '../src/contracts';
import { analyzeInput, assignee, reporter, setup, mapping, TEST_SECRET } from '../tests/jira-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const rec = (page: Page) => page.getByRole('region', { name: 'Recommendation' });
const proceed = 'Proceed with your usual release checks.';
const matched = 'The observations matched. Jira may have changed between reads.';
const historical = 'Current readiness is unverified.';

function siteFor() {
  const site = setup(checkoutGraph('111'));
  site.store.time = Date.now();
  return site;
}
type Site = ReturnType<typeof siteFor>;

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

// Seed the requested pair independently of the page under test.
async function pair(site: Site, choice: Choice = 'APPROVE', which = mapping) {
  const payload = { ...analyzeInput, mapping: which };
  const first = await site.service.analyze(assignee, payload);
  if (!first.ok) throw Error('Setup failed');
  for (const id of [assignee, reporter]) {
    const ack = await site.service.cast(id, { ...payload, choice, revision: first.revision });
    expect(ack.status).toBe('saved');
  }
  return first.revision;
}

function reopen(site: Site) {
  const a = site.data.get('PAY-40')!;
  a.fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
  a.fields.updated = new Date(Date.parse(a.fields.updated) + 1000).toISOString();
  a.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '1' }] };
}

async function mount(page: Page, site: Site, options: {
  panel?: Promise<void>; panelKey?: string; firstResponse?: Promise<void>; secondResponse?: Promise<void>;
} = {}) {
  const scans: Analysis[] = [];
  const prompts: { prompt: string }[] = [];
  const casts: unknown[] = [];
  await page.exposeFunction('reviewBridge', async (method: string, args: Record<string, unknown>) => {
    if (method === 'enableTheming') return;
    if (method === 'isRovoEnabled') return true;
    if (method === 'openRovo') {
      prompts.push({ prompt: String(args.prompt) });
      return true;
    }
    if (method === 'getContext') {
      if (options.panel) {
        await options.panel;
        return { moduleKey: 'langasg-release-panel', extension: { issue: { key: options.panelKey ?? 'PAY-42' } } };
      }
      return { moduleKey: 'langasg-release-planner', extension: {} };
    }
    if (method !== 'invoke') throw Error(method);
    const { guarded } = site;
    if (args.functionKey === 'listLinkTypes') return guarded.listLinkTypes(assignee);
    if (args.functionKey === 'searchIssues') return guarded.searchIssues(assignee, args.payload);
    if (args.functionKey === 'analyze') {
      const result = await guarded.analyze(assignee, args.payload);
      if (result.ok) {
        scans.push(result);
        if (scans.length === 1) await options.firstResponse;
        else if (scans.length === 2) await options.secondResponse;
      }
      return result;
    }
    if (args.functionKey === 'cast') {
      casts.push(args.payload);
      return guarded.cast(assignee, args.payload);
    }
    throw Error(String(args.functionKey));
  });
  await page.addInitScript(() => {
    const host = window as unknown as { reviewBridge: (method: string, args: { functionKey?: string }) => Promise<unknown> };
    // Wait for the host response to reach the app and paint. A test that
    // inspects an already visible result too early can miss an overwrite.
    const callBridge = async (method: string, args: { functionKey?: string }) => {
      try {
        return await host.reviewBridge(method, args);
      } finally {
        if (method === 'getContext' || args?.functionKey === 'analyze') {
          const key = method === 'getContext' ? 'contexts' : 'deliveries';
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const { dataset } = document.documentElement;
            dataset[key] = String(Number(dataset[key] || 0) + 1);
          }));
        }
      }
    };
    Object.assign(window, { __bridge: { callBridge } });
  });
  await page.goto('/');
  return { scans, prompts, casts };
}

async function manual(page: Page, custom?: Mapping) {
  await page.getByLabel('Release issue key').fill('PAY-42');
  await button(page, 'Analyze').click();
  const dialog = page.getByRole('dialog');
  if (custom) {
    await dialog.getByLabel('Link type').selectOption(custom.id);
    await dialog.getByRole('radio', { name: /Inward/ }).check();
  }
  await dialog.getByRole('button', { name: 'Analyze' }).click();
}

async function expectRecord(page: Page) {
  await expect(rec(page)).toContainText('Both approved on revision');
  await expect(rec(page)).toContainText(historical);
  await expect(rec(page)).not.toContainText(proceed);
}

for (const voting of [true, false]) {
  const label = voting ? 'UI-1 approval' : 'UI-10 open gate with voting disabled';
  test(label + ' cannot replace a newer blocked panel scan', async ({ page }) => {
    const site = siteFor();
    if (voting) await pair(site);
    else site.guarded = confirmedReleases(site.reader, site.votes, false, TEST_SECRET, site.store.now);
    const context = latch(), transport = latch();
    const { scans } = await mount(page, site, { panel: context.wait, firstResponse: transport.wait });
    try {
      await manual(page);
      await expect.poll(() => scans.length).toBe(1);
      expect(scans[0].plan.reviewOpen).toBe(true);
      if (voting) expect(scans[0].review.join).toBe('BOTH_APPROVE');
      else expect(scans[0].review.state).toBe('disabled');
      reopen(site);
      context.release();
      await expect(rec(page)).toContainText('Finish PAY-40');
      expect(scans[1].revision).not.toBe(scans[0].revision);
      expect(scans[1].review.state).toBe('blocked');
    } finally {
      context.release();
      transport.release();
    }
    await expect(page.locator('html')).toHaveAttribute('data-deliveries', '2');
    expect(scans.length).toBe(2);
    await expect(rec(page)).toContainText('Finish PAY-40');
    await expect(page.getByText(/^Revision /)).toHaveAttribute('title', scans[1].revision);
    await button(page, 'Table').click();
    await expect(page.getByRole('table', { name: 'Issues and reasons' })).toContainText('Blocked at scan');
    await expect(page.getByText(/Both approved|Proceed with your usual release checks/)).toHaveCount(0);
    if (!voting) expect(site.store.writes).toBe(0);
    await button(page, 'Refresh').click();
    await expect(rec(page)).toContainText('Finish PAY-40');
  });
}

test('UI-2 a failed Change lookup clears the prior result and approval', async ({ page }) => {
  const site = siteFor();
  await pair(site);
  const { scans } = await mount(page, site);
  await manual(page);
  await expectRecord(page);
  reopen(site);
  site.reader.linkTypes = async () => { throw Error('Access denied'); };
  await button(page, 'Change').click();
  await expect(page.getByRole('alert')).toContainText('permissions');
  await expect(rec(page)).toHaveCount(0);
  await expect(page.getByText(/Both approved/)).toHaveCount(0);
  expect(scans.length).toBe(1);
  await button(page, 'Retry previous scan').click();
  await expect(page.getByRole('alert')).toContainText('permissions');
  await expect(rec(page)).toHaveCount(0);
});

test('UI-3 same-revision replacement with opposite votes explicitly reports a changed round', async ({ page }) => {
  const site = siteFor();
  const initial = await pair(site);
  const { scans } = await mount(page, site);
  await manual(page);
  await expectRecord(page);
  await reportRetained(site.store, async () => [{ accountId: reporter.viewer, status: 'updated' }], site.store.now);
  site.store.time += 1000;
  expect(await pair(site, 'HOLD')).toBe(initial);
  await button(page, 'Refresh').click();
  await expect(rec(page)).toContainText('Both held on revision');
  await expect(page.getByRole('status')).toContainText('The observed review round changed.');
  await expect(page.getByRole('status')).toContainText('The observed review details changed.');
  expect(scans[1].review.roundId).not.toBe(scans[0].review.roundId);
  expect(scans[1].review.join).toBe('BOTH_HOLD');
});

test('UI-4 Ask Rovo carries custom mapping and full revision through an opposite default status', async ({ page }) => {
  const site = siteFor();
  const custom = { id: '404', name: 'Depends', inward: 'depends on', outward: 'is needed for' };
  const which: Mapping = { ...custom, end: 'inwardIssue' };
  site.types.push(custom);
  const root = site.data.get('PAY-42')!;
  root.fields.issuelinks.push({ type: custom, inwardIssue: { id: '39', key: 'PAY-39' } });
  const standard = await pair(site);
  const viewed = await pair(site, 'HOLD', which);
  expect(standard).not.toBe(viewed);
  const { prompts, scans } = await mount(page, site);
  await manual(page, which);
  await expect(rec(page)).toContainText('Both held on revision');
  await button(page, 'Ask Rovo').click();
  await expect.poll(() => prompts.length).toBe(1);
  const request = prompts[0].prompt;
  const payload = { releaseKey: 'PAY-42' };
  const expectedReviewEvidence = scans[0].reviewEvidence;
  expect(expectedReviewEvidence).toMatch(/^[0-9a-f]{64}$/);
  const scoped = { ...payload, linkTypeId: custom.id, blockedByEnd: which.end, expectedRevision: viewed, expectedReviewEvidence };
  expect(request).toContain('check-review-status');
  expect(request).toContain(JSON.stringify(scoped));
  expect(request).toContain('stop on mismatch');
  expect(request).not.toMatch(/Depends|delivery-id|outcome-id|confirmation|roundId|APPROVE|HOLD/);
  expect(request).not.toContain(scans[0].review.roundId);
  const a = await reviewStatus(site.reader, assignee, payload, site.votes);
  const b = await reviewStatus(site.reader, assignee, scoped, site.votes);
  if (!a.ok || !b.ok) throw Error('Unexpected action failure');
  expect(a).toMatchObject({ revision: standard, review: { join: 'BOTH_APPROVE' } });
  expect(b).toMatchObject({ revision: viewed, review: { join: 'BOTH_HOLD' } });
  for (const response of [a, b]) {
    expect(response).toMatchObject({ readyNow: null, readiness: 'unverified', deploymentAuthorized: false });
  }
  // Same Jira revision, different round. Even a matching verdict cannot
  // silently make the prior handoff valid for this replacement round.
  await reportRetained(site.store, async () => [{ accountId: reporter.viewer, status: 'updated' }], site.store.now);
  site.store.time += 1000;
  expect(await pair(site, 'HOLD', which)).toBe(viewed);
  const mismatch = await reviewStatus(site.reader, assignee, scoped, site.votes);
  expect(mismatch).toMatchObject({ ok: false });
  expect(mismatch).not.toHaveProperty('review');
});

test('UI-5 delayed delivery and a slow client cannot extend review expiry', async ({ page }) => {
  const site = siteFor();
  const start = Date.now();
  site.store.time = start - WEEK + 10_000;
  await pair(site);
  site.store.time = start;
  const transport = latch();
  await page.clock.install({ time: new Date(start - 60_000) });
  const { scans } = await mount(page, site, { firstResponse: transport.wait });
  try {
    await manual(page);
    await expect.poll(() => scans.length).toBe(1);
    expect(scans[0].review.join).toBe('BOTH_APPROVE');
    site.store.time += 11_000;
    await page.clock.fastForward(11_000);
    // Neither the slow wall clock nor its delta can witness expiry after
    // this rollback. The measured monotonic round trip still must.
    await page.clock.setSystemTime(new Date(start - 60_000));
    expect(site.store.time).toBeGreaterThan(Date.parse(scans[0].review.expiresAt!));
    const check = await site.service.analyze(assignee, analyzeInput);
    expect(check.ok && check.review.count).toBe(0);
  } finally {
    transport.release();
  }
  await expect(rec(page)).toContainText('expired');
  await button(page, 'Review').click();
  await expect(page.getByText(/Both approved/)).toHaveCount(0);
  await expect(button(page, 'Copy decision summary')).toHaveCount(0);
});

test('UI-6 a post-scan reopen at the first KVS lookup leaves only qualified historical observations', async ({ page }) => {
  const site = siteFor();
  const initial = await pair(site);
  const { scans } = await mount(page, site, { panel: Promise.resolve() });
  await expectRecord(page);
  const read = site.store.get.bind(site.store);
  let changed = false;
  const prior = site.reads.length;
  site.store.get = async <T>(key: string) => {
    if (!changed) {
      expect(site.reads.length - prior).toBe(8);
      reopen(site);
      changed = true;
    }
    return read<T>(key);
  };
  await button(page, 'Refresh').click();
  await expect(page.getByRole('status')).toContainText(matched);
  await expectRecord(page);
  expect(changed).toBe(true);
  expect(site.data.get('PAY-40')!.fields.status.name).toBe('Open');
  expect(scans[1].revision).toBe(initial);
  await expect(page.getByText(/^Scanned /)).toHaveAttribute('title', scans[1].scannedAt);
  await expect(page.getByText(/^Review read /)).toHaveAttribute('title', scans[1].reviewObservedAt!);
  await expect(page.locator('svg text').filter({ hasText: /^Open at scan$/ })).toHaveCount(2);
  await button(page, 'Table').click();
  const table = page.getByRole('table', { name: 'Issues and reasons' });
  await expect(table).toContainText('Open at scan');
  await expect(table).toContainText('All visible blockers appeared clear in this scan.');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await button(page, 'Review').click();
  await button(page, 'Copy decision summary').click();
  await expect(button(page, 'Copied summary')).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('Recorded outcome for this revision · Both approved');
  expect(text).toContain(initial);
  expect(text).toContain('Scanned ' + scans[1].scannedAt);
  expect(text).toContain('Review read ' + scans[1].reviewObservedAt);
  expect(text).toContain('Review evidence ' + scans[1].reviewEvidence);
  expect(text).not.toContain(scans[1].review.roundId);
  expect(text).toContain(historical);
  expect(text).toContain('These decisions apply only to the observed revision. Jira may have changed. Refresh before acting.');
  expect(text).not.toContain(proceed);
  await button(page, 'Refresh').click();
  await expect(rec(page)).toContainText('Finish PAY-40');
  expect(scans[2].review.state).toBe('blocked');
  await button(page, 'Assume Done').click();
  await expect(rec(page)).toContainText('Hypothetical');
  await expect(button(page, 'Review')).toBeDisabled();
  await expect(rec(page)).toContainText('would open');
  await expect(rec(page)).not.toContainText(proceed);
});

test('UI-7 invisible ABA on manual refresh preserves the historical record only', async ({ page }) => {
  const site = siteFor();
  const old = await pair(site);
  const { scans } = await mount(page, site, { panel: Promise.resolve() });
  await expectRecord(page);
  const [a, b] = ['PAY-40', 'PAY-41'];
  const A = site.data.get(a)!.fields, B = site.data.get(b)!.fields;
  const doneA = structuredClone(A.status), doneB = structuredClone(B.status);
  const todo = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
  const state = () => [A, B].map(x => x.status.statusCategory.key === 'done' ? '1' : '0').join('');
  B.status = todo;
  const states = [state()];
  const issue = site.reader.issue.bind(site.reader);
  const keys: string[] = [];
  // Force the two parallel responses to be observed at distinct instants.
  let delayB = latch();
  site.reader.issue = async (key, signal) => {
    if (key === b) await delayB.wait;
    const response = await issue(key, signal);
    if (key === a || key === b) {
      keys.push(key);
      if (keys.length < 4) {
        if (key === a) { A.status = todo; states.push(state()); B.status = doneB; }
        else { B.status = todo; states.push(state()); A.status = doneA; }
        states.push(state());
        if (key === a) delayB.release();
        else delayB = latch();
      }
    }
    return response;
  };
  await button(page, 'Refresh').click();
  await expect(page.getByRole('status')).toContainText(matched);
  await expectRecord(page);
  expect(keys).toEqual([a, b, a, b]);
  expect(states).toEqual(['10', '00', '01', '00', '10', '00', '01']);
  expect(state()).toBe('01');
  expect(scans[1].revision).toBe(old);
  site.reader.issue = issue;
  await button(page, 'Refresh').click();
  await expect(rec(page)).toContainText('Finish PAY-40');
});

test('UI-8 an empty-round dialog expires before a later round can accept it', async ({ page }) => {
  const site = siteFor();
  const start = Date.now();
  site.store.time = start;
  await page.clock.install({ time: new Date(start) });
  const { scans, casts } = await mount(page, site);
  await manual(page);
  await button(page, 'Review').click();
  await button(page, 'Approve').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('final for this round');
  const old = scans[0];
  expect(old.review.roundId).toBeUndefined();
  expect(old.review.count).toBe(0);
  const prior = await pair(site, 'HOLD');
  expect(old.revision).toBe(prior);
  const closed = await site.service.analyze(assignee, analyzeInput);
  if (!closed.ok) throw Error('fixture');
  expect(closed.review.join).toBe('BOTH_HOLD');
  site.store.time += WEEK + 1000;
  await page.clock.fastForward(WEEK + 1000);
  const fresh = await site.service.cast(reporter, { ...analyzeInput, revision: prior, choice: 'APPROVE' });
  expect(fresh.status).toBe('saved');
  const id = fresh.analysis?.review.roundId;
  expect(id).toBeTruthy();
  expect(id).not.toBe(closed.review.roundId);
  await expect(dialog).toHaveCount(0);
  await expect(button(page, 'Confirm Approve')).toHaveCount(0);
  await expect(rec(page)).toContainText('expired');
  expect(casts).toHaveLength(0);
  const replay = await site.guarded.cast(assignee, {
    ...analyzeInput, revision: prior, choice: 'APPROVE', confirmation: old.confirmation,
  });
  expect(replay.status).toBe('stale');
  await button(page, 'Refresh').click();
  await expect(rec(page)).toContainText('1 of 2 decisions recorded');
  expect(scans[1].review.roundId).toBe(id);
  expect(scans[1].review.join).toBeUndefined();
});

test('UI-9 voting disabled suppresses a pre-existing pair and rehearsal is explicitly simulated', async ({ page }) => {
  const site = siteFor();
  await pair(site);
  site.guarded = confirmedReleases(site.reader, site.votes, false, TEST_SECRET, site.store.now);
  const { scans } = await mount(page, site);
  await manual(page);
  await expect(rec(page)).toContainText('Live voting is off.');
  await expect(rec(page)).not.toContainText(proceed);
  expect(scans[0].review).toEqual({ state: 'disabled' });
  await button(page, 'Review').click();
  await expect(button(page, 'Copy decision summary')).toHaveCount(0);
  await button(page, 'Rehearse review').click();
  await page.getByLabel('Reporter').selectOption('APPROVE');
  await expect(page.getByText(/This simulation cannot approve a release/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Simulated · Both approved' })).toHaveCount(3);
  await expect(rec(page)).not.toContainText(proceed);
});

for (const reply of ['approval', 'failure']) {
  test('an older ' + reply + ' and its finally cannot clear a newer pending scan', async ({ page }) => {
    const site = siteFor();
    await pair(site);
    const context = latch(), older = latch(), newer = latch();
    const { scans } = await mount(page, site, {
      panel: context.wait, firstResponse: reply === 'failure'
        ? older.wait.then(() => { throw Error('Delayed failure'); }) : older.wait,
      secondResponse: newer.wait,
    });
    try {
      await manual(page);
      await expect.poll(() => scans.length).toBe(1);
      reopen(site);
      context.release();
      await expect.poll(() => scans.length).toBe(2);
      older.release();
      await expect(page.locator('html')).toHaveAttribute('data-deliveries', '1');
      await expect(page.getByRole('status')).toContainText('Reading visible Jira issues');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(rec(page)).toHaveCount(0);
    } finally {
      context.release();
      older.release();
      newer.release();
    }
    await expect(rec(page)).toContainText('Finish PAY-40');
  });
}

test('a late panel context for another key cannot override an explicit analysis', async ({ page }) => {
  const site = siteFor();
  const context = latch(), transport = latch();
  const { scans } = await mount(page, site, { panel: context.wait, panelKey: 'PAY-39', firstResponse: transport.wait });
  try {
    await manual(page);
    await expect.poll(() => scans.length).toBe(1);
    context.release();
    await expect(page.locator('html')).toHaveAttribute('data-contexts', '1');
  } finally {
    context.release();
    transport.release();
  }
  await expect(page.getByRole('heading', { level: 1 })).toContainText('PAY-42');
  await expect(button(page, 'Open full planner')).toHaveCount(0);
  expect(scans).toHaveLength(1);
});

test('a late panel context cannot replace a different key while typing', async ({ page }) => {
  const site = siteFor();
  const context = latch();
  const { scans } = await mount(page, site, { panel: context.wait });
  await page.getByLabel('Release issue key').fill('PAY-39');
  context.release();
  await expect(page.locator('html')).toHaveAttribute('data-contexts', '1');
  await expect(page.getByLabel('Release issue key')).toHaveValue('PAY-39');
  expect(scans).toHaveLength(0);
});

for (const fault of ['mapping mismatch', 'inconsistent approval']) {
  test('the UI withholds a review after detecting ' + fault, async ({ page }) => {
    const site = siteFor();
    await pair(site);
    const analyze = site.guarded.analyze;
    site.guarded.analyze = async (...args) => {
      const response = await analyze(...args);
      if (!response.ok) throw Error('fixture');
      if (fault === 'mapping mismatch') response.mapping = { ...response.mapping, end: 'outwardIssue' };
      else response.review.pair = ['APPROVE', 'HOLD'];
      return response;
    };
    await mount(page, site);
    await manual(page);
    await expect(page.getByRole('alert')).toContainText('Could not verify the Jira scan and review');
    await expect(rec(page)).toHaveCount(0);
    await expect(button(page, 'Review')).toHaveCount(0);
    await expect(button(page, 'Ask Rovo')).toHaveCount(0);
  });
}

test('no confirmation means no ballot controls even when the scan reported an eligible role', async ({ page }) => {
  const site = siteFor();
  const analyze = site.guarded.analyze;
  site.guarded.analyze = async (...args) => {
    const response = await analyze(...args);
    if (response.ok) delete response.confirmation;
    return response;
  };
  const { casts } = await mount(page, site);
  await manual(page);
  await button(page, 'Review').click();
  await expect(page.getByText(/Voting could not be confirmed/)).toBeVisible();
  await expect(button(page, 'Approve')).toHaveCount(0);
  await expect(button(page, 'Hold')).toHaveCount(0);
  expect(casts).toHaveLength(0);
});

for (const expire of ['five minutes', 'earlier round deadline', 'wake from sleep']) {
  test('an open confirmation closes at ' + expire, async ({ page }) => {
    const site = siteFor();
    const start = Date.now();
    if (expire === 'earlier round deadline') {
      site.store.time = start - WEEK + 30_000;
      const view = await site.service.analyze(reporter, analyzeInput);
      if (!view.ok) throw Error('fixture');
      const first = await site.service.cast(reporter, { ...analyzeInput, revision: view.revision, choice: 'APPROVE' });
      expect(first.status).toBe('saved');
    }
    site.store.time = start;
    await page.clock.install({ time: new Date(start) });
    const { casts } = await mount(page, site);
    await manual(page);
    await button(page, 'Review').click();
    await button(page, 'Approve').click();
    await expect(button(page, 'Confirm Approve')).toBeVisible();
    const elapsed = expire === 'earlier round deadline' ? 30_000 : 300_000;
    site.store.time += elapsed;
    if (expire === 'wake from sleep') {
      await page.clock.setSystemTime(new Date(start + elapsed + 60_000));
      await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    } else await page.clock.fastForward(elapsed);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(button(page, 'Approve')).toHaveCount(0);
    await expect(rec(page)).toContainText('expired');
    expect(casts).toHaveLength(0);
  });
}
