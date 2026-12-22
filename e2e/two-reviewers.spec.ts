import { expect, test as base, type Page } from '@playwright/test';
import type { Analysis, CastResult } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { confirmedReleases } from '../src/releases';
import { reportRetained } from '../src/review/privacy';
import { reviewService } from '../src/review/service';
import { ballotKey, ROUND_PREFIX } from '../src/review/storage';
import { assignee, reporter, setup, TEST_SECRET } from '../tests/jira-fixture';
import { workflowFixture } from '../tests/workflow-fixture';

type Site = ReturnType<typeof setup>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

// The browser never selects its caller. Each simulated Forge host binds one
// identity to a separate browser context. Both use the same Jira and KVS fixtures.
async function openReviewer(page: Page, site: Pick<Site, 'guarded'>, identity: typeof assignee) {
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
    if (functionKey === 'listLinkTypes') return site.guarded.listLinkTypes(identity);
    if (functionKey === 'analyze') {
      const response = await site.guarded.analyze(identity, payload);
      if (response.ok) scans.push(response);
      return response;
    }
    if (functionKey === 'cast') {
      const result = await site.guarded.cast(identity, payload);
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
    site.store.time = Date.now();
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
      fixture.store.time = Date.now();
      const votes = reviewService(fixture.store, fixture.store.now);
      const host = (identity: typeof assignee) => ({
        guarded: confirmedReleases(fixture.readerFor(identity.viewer), votes, true, TEST_SECRET, fixture.store.now),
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
          await expect(session.page.getByText(/Both approved on revision/)).toHaveCount(0);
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
    const retry = await site.guarded.cast(assignee, first.payload);
    // An empty-round confirmation cannot be replayed into the occupied round.
    expect(retry.status).toBe('stale');
    expect((await delivery.refresh()).review.own).toEqual(first.result.receipt);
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
      await expect(page.getByRole('heading', { name: 'Recorded · Split', exact: true })).toBeVisible();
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

test('a change during confirmation stops the vote and requires an explicit refresh',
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
    await expect(page.getByRole('alert')).toContainText('The vote could not be verified.');
    expect(delivery.casts[0].result).toEqual({ status: 'incomplete' });
    expect(site.store.writes).toBe(0);
    await expect(button(page, 'Approve')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Recommendation' })).toHaveCount(0);
    expect((await delivery.refresh()).review.state).toBe('blocked');
    expect((await outcome.refresh()).review.state).toBe('blocked');
  });

test('a blocker reopening at the second vote write leaves only a historical receipt until refresh',
  async ({ pair: { site, delivery, outcome } }) => {
    await (await delivery.choose('Approve')).click();
    await expect(delivery.page.getByText('Your decision was Approve.')).toBeVisible();
    const pending = await outcome.refresh();
    const { page } = outcome;
    const confirm = await outcome.choose('Approve');
    const target = ballotKey(pending.review.roundId!, 'reporter');
    const insert = site.store.put.bind(site.store);
    const reads = site.reads.length;
    const writes = site.store.writes;
    let readsAtWrite = 0;
    site.store.put = async (key, value, ttl, policy) => {
      if (key === target) {
        // Jira changes after the last validated read, before KVS acknowledges.
        readsAtWrite = site.reads.length - reads;
        const fields = site.data.get('PAY-40')!.fields;
        fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
        fields.updated = new Date(Date.parse(fields.updated) + 1000).toISOString();
      }
      return insert(key, value, ttl, policy);
    };
    await confirm.click();
    await expect(page.getByRole('status')).toContainText('Decision saved.');
    expect(readsAtWrite).toBe(8);
    expect(site.reads.length - reads).toBe(readsAtWrite);
    expect(site.store.writes).toBe(writes + 1);
    expect((await site.store.get(target))?.value).toMatchObject({ choice: 'APPROVE' });
    expect(outcome.casts[0].result).toMatchObject({
      status: 'saved', receipt: { choice: 'APPROVE' },
      analysis: { source: 'receipt', revision: pending.revision, review: { state: 'complete', join: 'BOTH_APPROVE' } },
    });
    await expect(page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible();
    await expect(page.getByText('Recorded · Both approved', { exact: true })).toBeVisible();
    await expect(page.getByText(/Jira may have changed since the scan/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Recommendation' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Plan views' })).toHaveCount(0);
    await expect(page.getByText(/Release recommended|Proceed with your usual release checks/)).toHaveCount(0);

    const refreshed = await outcome.refresh();
    expect(refreshed.source).toBe('scan');
    expect(refreshed.revision).not.toBe(pending.revision);
    expect(refreshed.review).toEqual({ state: 'blocked' });
    expect(site.reads.length - reads).toBe(16);
    await expect(page.getByRole('status')).toContainText('Decisions from the previous revision do not count.');
    await expect(page.getByRole('region', { name: 'Recommendation' })).toContainText('Finish PAY-40');
    await expect(button(page, 'Copy decision summary')).toHaveCount(0);
    await expect(page.getByText('Recorded · Both approved', { exact: true })).toHaveCount(0);
  });

test('one empty-round confirmation wins and the other must refresh to join its round',
  async ({ pair: { site, delivery, outcome } }) => {
    const stale = await delivery.choose('Hold');
    const changed = site.data.get('PAY-39')!.fields;
    changed.updated = new Date(Date.parse(changed.updated) + 1000).toISOString();
    await stale.click();
    await expect(delivery.page.getByRole('alert')).toContainText('The release or round changed.');
    expect(delivery.casts[0].result).toEqual({ status: 'stale' });
    expect(site.store.writes).toBe(0);

    const updated = await outcome.refresh();
    expect(updated.revision).not.toBe(delivery.initial.revision);
    expect((await delivery.refresh()).revision).toBe(updated.revision);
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
    await expect.poll(() => reviewers.map(session => session.casts.at(-1)?.result.status).sort())
      .toEqual(['saved', 'stale']);
    for (const session of reviewers) {
      const cast = session.casts.at(-1)!;
      expect(cast.payload).toMatchObject({ revision: updated.revision, choice: 'APPROVE', confirmation: expect.any(String) });
      expect(cast.payload).not.toHaveProperty('roundId');
      await expect(session.page.getByRole('region', { name: 'Recommendation' })).toHaveCount(0);
      if (cast.result.status === 'saved') {
        await expect(session.page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible();
        continue;
      }
      await expect(session.page.getByRole('alert')).toContainText('The release or round changed.');
      const observed = await session.refresh();
      expect(observed.review).toMatchObject({ roundId: expect.any(String), count: 1 });
      await (await session.choose('Approve')).click();
      await expect(session.page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible();
      expect(session.casts.at(-1)?.payload).toMatchObject({
        roundId: observed.review.roundId, confirmation: observed.confirmation,
      });
    }
    const [a, b] = await Promise.all(reviewers.map(session => session.refresh()));
    expect(a.review.roundId).toBeTruthy();
    expect(a.review.roundId).toBe(b.review.roundId);
    for (const { page } of reviewers) {
      await expect(page.getByRole('heading', { name: 'Recorded · Both approved', exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Recommendation' })).toContainText(
        `Both approved on revision ${updated.revision.slice(0, 10)}. Current readiness is unverified.`);
      await expect(page.getByText(/These decisions cannot certify current release readiness/)).toBeVisible();
    }
  });
