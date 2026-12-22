import { expect, test as base, type Page } from '@playwright/test';
import type { Analysis, CastResult } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { releases } from '../src/releases';
import { reportRetained } from '../src/review/privacy';
import { reviewService } from '../src/review/service';
import { ballotKey, ROUND_PREFIX } from '../src/review/storage';
import { assignee, reporter, setup } from '../tests/jira-fixture';
import { workflowFixture } from '../tests/workflow-fixture';

type Site = ReturnType<typeof setup>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

// The browser never selects its caller. Each simulated Forge host binds one
// identity to a separate browser context. Both use the same Jira and KVS fixtures.
async function openReviewer(page: Page, site: Pick<Site, 'service'>, identity: typeof assignee) {
  const scans: Analysis[] = [];
  const casts: { payload: unknown; result: CastResult }[] = [];
  await page.exposeFunction('reviewBridge', async (method: string, args: Record<string, unknown>) => {
    if (method === 'enableTheming') return;
    if (method === 'isRovoEnabled') return false;
    if (method === 'getContext') return {
      moduleKey: 'langasg-release-panel', extension: { issue: { key: 'PAY-42' } },
    };
    if (method !== 'invoke') throw new Error('Unexpected bridge method ' + method);
    const { functionKey, payload } = args;
    if (functionKey === 'listLinkTypes') return site.service.listLinkTypes(identity);
    if (functionKey === 'analyze') {
      const response = await site.service.analyze(identity, payload);
      if (response.ok) scans.push(response);
      return response;
    }
    if (functionKey === 'cast') {
      const result = await site.service.cast(identity, payload);
      casts.push({ payload, result });
      return result;
    }
    throw new Error('Unexpected invocation ' + functionKey);
  });
  await page.addInitScript(() => {
    const host = window as unknown as { reviewBridge: unknown };
    Object.assign(window, { __bridge: { callBridge: host.reviewBridge } });
  });
  await page.goto('/');
  await button(page, 'Review').click();
  const role = identity.viewer === assignee.viewer ? 'Assignee' : 'Reporter';
  await expect(page.getByRole('heading', { name: 'Vote as ' + role })).toBeVisible();
  await expect(page.getByText('0 of 2 recorded', { exact: true })).toBeVisible();

  async function refresh() {
    await button(page, 'Refresh').click();
    await button(page, 'Review').click();
    return scans.at(-1)!;
  }
  async function choose(choice: 'Approve' | 'Hold') {
    await button(page, choice).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Record ${choice} for PAY-42 as ${role}?`);
    return dialog.getByRole('button', { name: 'Confirm ' + choice });
  }
  return { page, casts, refresh, choose, initial: scans[0] };
}

type Session = Awaited<ReturnType<typeof openReviewer>>;
const test = base.extend<{ pair: { site: Site; delivery: Session; outcome: Session } }>({
  pair: async ({ browser, page, baseURL }, use) => {
    const site = setup(checkoutGraph('111'));
    const second = await browser.newContext({ baseURL });
    try {
      const [delivery, outcome] = await Promise.all([
        openReviewer(page, site, assignee),
        openReviewer(await second.newPage(), site, reporter),
      ]);
      expect(delivery.page.context()).not.toBe(outcome.page.context());
      expect(delivery.initial.revision).toBe(outcome.initial.revision);
      await use({ site, delivery, outcome });
    } finally {
      await second.close();
    }
  },
});

for (const boundary of ['a hidden branch', 'a different installation'] as const) {
  test(`approvals stay separate across ${boundary}, even with a shared simulated store`,
    async ({ browser, page, baseURL }) => {
      const hidden = boundary === 'a hidden branch';
      const fixture = workflowFixture(hidden ? 'visibility' : 'lifecycle');
      fixture.finish();
      const votes = reviewService(fixture.store, fixture.store.now);
      const host = (identity: typeof assignee) => ({
        service: releases(fixture.readerFor(identity.viewer), votes, true),
      });
      const other = hidden ? reporter : { ...reporter, installation: 'tenant-b' };
      const context = await browser.newContext({ baseURL });
      try {
        const a = await openReviewer(page, host(assignee), assignee);
        const b = await openReviewer(await context.newPage(), host(other), other);
        expect(a.initial.revision).not.toBe(b.initial.revision);
        if (hidden) {
          expect(JSON.stringify(a.initial)).toContain('PAY-41');
          expect(JSON.stringify(b.initial)).not.toContain('PAY-41');
        } else {
          expect(a.initial.issues).toEqual(b.initial.issues);
        }
        await (await a.choose('Approve')).click();
        await expect(a.page.getByText('1 of 2 recorded', { exact: true })).toBeVisible();
        expect((await b.refresh()).review.count).toBe(0);
        await (await b.choose('Approve')).click();
        await expect(b.page.getByText('1 of 2 recorded', { exact: true })).toBeVisible();
        const [one, two] = await Promise.all([a.refresh(), b.refresh()]);
        expect(one.review.roundId).not.toBe(two.review.roundId);
        for (const { review } of [one, two]) {
          expect(review).toMatchObject({ state: 'waiting', count: 1, roundId: expect.any(String) });
          expect(review).not.toHaveProperty('join');
          expect(review).not.toHaveProperty('pair');
        }
        for (const session of [a, b]) {
          await expect(button(session.page, 'Copy decision summary')).toHaveCount(0);
          await expect(session.page.getByText(/Release recommended/)).toHaveCount(0);
        }
      } finally {
        await context.close();
      }
    });
}

test('two simulated reviewers keep the first receipt private, join a split and lose the pair after erasure',
  async ({ pair: { site, delivery, outcome } }) => {
    await (await delivery.choose('Approve')).click();
    await expect(delivery.page.getByText('Your decision was Approve.')).toBeVisible();
    await expect(button(delivery.page, 'Hold')).toHaveCount(0);
    const first = delivery.casts[0];
    expect(first.result.status).toBe('saved');
    const roundId = first.result.analysis!.review.roundId!;
    expect(roundId).toBeTruthy();

    // Redeliver the exact request as the original caller after a lost acknowledgement.
    const writes = site.store.writes;
    const retry = await site.service.cast(assignee, first.payload);
    expect(retry.status).toBe('alreadyRecorded');
    expect(retry.receipt).toEqual(first.result.receipt);
    expect(site.store.writes).toBe(writes);

    const pending = await outcome.refresh();
    expect(pending.review).toEqual({
      state: 'waiting', count: 1, role: 'reporter', roundId, expiresAt: expect.any(String),
    });
    expect(JSON.stringify(pending)).not.toMatch(/APPROVE|HOLD|delivery-id|outcome-id/);
    await expect(outcome.page.getByText('1 of 2 recorded', { exact: true })).toBeVisible();
    await expect(outcome.page.getByText(/Your decision was/)).toHaveCount(0);
    await expect(button(outcome.page, 'Copy decision summary')).toHaveCount(0);
    await (await outcome.choose('Hold')).click();
    await expect(outcome.page.getByRole('status')).toContainText('Decision saved.');
    expect(outcome.casts[0].payload).toMatchObject({ roundId, revision: pending.revision });
    const completed = await delivery.refresh();
    expect(completed.review).toMatchObject({ roundId, count: 2, pair: ['APPROVE', 'HOLD'], join: 'SPLIT' });
    for (const { page } of [delivery, outcome]) {
      await expect(page.getByRole('heading', { name: 'Split', exact: true })).toBeVisible();
      await expect(page.getByText('Assignee · Approve Reporter · Hold')).toBeVisible();
    }

    // Exercise the production cleanup function with a simulated privacy response.
    await reportRetained(site.store, async accounts => {
      expect(accounts.map(a => a.accountId).sort()).toEqual([assignee.viewer, reporter.viewer].sort());
      return [{ accountId: reporter.viewer, status: 'updated' }];
    }, site.store.now);
    for (const role of ['assignee', 'reporter'] as const) {
      expect(await site.store.get(ballotKey(roundId, role))).toBeUndefined();
    }
    for (const session of [delivery, outcome]) {
      const fresh = await session.refresh();
      expect(fresh.revision).toBe(pending.revision);
      expect(fresh.review).toEqual(session.initial.review);
      await expect(session.page.getByText('0 of 2 recorded', { exact: true })).toBeVisible();
      await expect(button(session.page, 'Copy decision summary')).toHaveCount(0);
    }
  });

test('a change during confirmation stops the vote and refreshes the release',
  async ({ pair: { site, delivery, outcome } }) => {
    const { page } = delivery;
    await button(page, 'Inspect plan').click();
    await expect(page.getByText(/8 issue reads \+ 2 link type lookups/)).toBeVisible();
    await button(page, 'Review').click();
    const confirm = await delivery.choose('Approve');
    const read = site.reader.issue;
    let observations = 0;
    site.reader.issue = (key, signal) => {
      if (key === 'PAY-39' && ++observations === 2) {
        site.data.get(key)!.fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
      }
      return read(key, signal);
    };
    await confirm.click();
    await expect(page.getByRole('status')).toContainText('The vote could not be verified.');
    expect(delivery.casts[0].result).toEqual({ status: 'incomplete' });
    expect(site.store.writes).toBe(0);
    await expect(button(page, 'Approve')).toHaveCount(0);
    expect((await outcome.refresh()).review.state).toBe('blocked');
  });

test('a stale dialog cannot vote and overlapping approvals on fresh evidence converge on one round',
  async ({ pair: { site, delivery, outcome } }) => {
    const stale = await delivery.choose('Hold');
    const changed = site.data.get('PAY-39')!.fields;
    changed.updated = new Date(Date.parse(changed.updated) + 1000).toISOString();
    await stale.click();
    await expect(delivery.page.getByRole('status')).toContainText('The release or round changed.');
    expect(delivery.casts[0].result).toEqual({ status: 'stale' });
    expect(site.store.writes).toBe(0);

    const updated = await outcome.refresh();
    expect(updated.revision).not.toBe(delivery.initial.revision);
    const reviewers = [delivery, outcome];
    const confirmations = await Promise.all(reviewers.map(session => session.choose('Approve')));

    // Pause at the storage boundary until both requests have independently
    // observed an empty round. Preserve the store's atomic insert semantics.
    const insert = site.store.put.bind(site.store);
    const claims: string[] = [];
    let resume!: () => void;
    const barrier = new Promise<void>(resolve => { resume = resolve; });
    site.store.put = async (key, value, ttl, policy) => {
      if (key.startsWith(ROUND_PREFIX) && 'manifest' in value) {
        claims.push(key);
        await barrier;
      }
      return insert(key, value, ttl, policy);
    };
    try {
      await Promise.all(confirmations.map(confirm => confirm.click()));
      await expect.poll(() => claims.length).toBe(2);
      expect(claims[0]).toBe(claims[1]);
    } finally {
      resume();
    }
    for (const session of reviewers) {
      await expect(session.page.getByRole('status')).toContainText('Decision saved.');
      const cast = session.casts.at(-1)!;
      expect(cast.payload).toMatchObject({ revision: updated.revision, choice: 'APPROVE' });
      expect(cast.payload).not.toHaveProperty('roundId');
      expect(cast.result.status).toBe('saved');
    }
    const [a, b] = await Promise.all(reviewers.map(session => session.refresh()));
    expect(a.review.roundId).toBeTruthy();
    expect(a.review.roundId).toBe(b.review.roundId);
    for (const { page } of reviewers) {
      await expect(page.getByRole('heading', { name: 'Both approve', exact: true })).toBeVisible();
      await expect(page.getByText('Release recommended. No Jira changes were made.')).toBeVisible();
    }
  });
