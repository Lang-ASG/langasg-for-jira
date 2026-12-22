// Exercise the same confirmation-enforcing factory as the Forge resolver.
// Jira and the conditional store are synthetic. Server time is deterministic.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIRMATION_MS } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { confirmedReleases } from '../src/releases';
import { reportRetained } from '../src/review/privacy';
import { ballotKey, ROUND_PREFIX, WEEK } from '../src/review/storage';
import { analyzeInput, assignee, reporter, setup, TEST_SECRET } from './jira-fixture';

const fixture = () => setup(checkoutGraph('111'));
type Site = ReturnType<typeof fixture>;
const stale = { status: 'stale' };

async function intent(site: Site, caller = assignee) {
  const page = await site.guarded.analyze(caller, analyzeInput);
  assert.ok(page.ok && page.source === 'scan' && page.review.state === 'waiting');
  assert.ok(page.confirmation && page.review.role && !page.review.own);
  const { revision, confirmation, review: { roundId } } = page;
  return { ...analyzeInput, choice: 'APPROVE', revision, confirmation, roundId };
}

async function openRound(site: Site) {
  const first = await site.guarded.cast(assignee, await intent(site));
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  return first.analysis.review.roundId;
}

test('disabled voting or an absent or short confirmation secret disables ballot handling', async t => {
  const site = fixture();
  const request = await intent(site);
  const get = t.mock.method(site.store, 'get');
  for (const [enabled, key] of [[true, undefined], [true, 'x'.repeat(31)], [true, ' '.repeat(40)],
    [false, TEST_SECRET]] as const) {
    const service = confirmedReleases(site.reader, site.votes, enabled, key, site.store.now);
    const page = await service.analyze(assignee, analyzeInput);
    assert.ok(page.ok && page.review.state === 'disabled' && !page.confirmation);
    assert.deepEqual(await service.cast(assignee, request), { status: 'disabled' });
  }
  assert.equal(get.mock.callCount(), 0);
  assert.equal(site.store.writes, 0);
});

test('only an eligible reviewer with an unfilled slot on an open scan gets a confirmation', async () => {
  const site = fixture();
  const viewer = await site.guarded.analyze({ ...assignee, viewer: 'observer' }, analyzeInput);
  assert.ok(viewer.ok && !viewer.confirmation);
  const blocked = await setup(checkoutGraph('110')).guarded.analyze(assignee, analyzeInput);
  assert.ok(blocked.ok && blocked.review.state === 'blocked' && !blocked.confirmation);
  await openRound(site);
  const voted = await site.guarded.analyze(assignee, analyzeInput);
  assert.ok(voted.ok && voted.review.own && !voted.confirmation);
  const second = await site.guarded.cast(reporter, await intent(site, reporter));
  assert.ok(second.analysis?.source === 'receipt' && !second.analysis.confirmation);
  const completed = await site.guarded.analyze(reporter, analyzeInput);
  assert.ok(completed.ok && completed.review.state === 'complete' && !completed.confirmation);
});

test('confirmation binds caller, installation, revision, timestamp and the absence of a UUID before I/O', async t => {
  const site = fixture();
  const request = await intent(site);
  assert.equal(request.roundId, undefined);
  const catalog = t.mock.method(site.reader, 'linkTypes');
  const get = t.mock.method(site.store, 'get');
  site.reads.length = 0;
  for (const caller of [reporter, { ...assignee, installation: 'tenant-b' }]) {
    assert.deepEqual(await site.guarded.cast(caller, request), stale);
  }
  const rotated = confirmedReleases(site.reader, site.votes, true, TEST_SECRET + 'rotated', site.store.now);
  assert.deepEqual(await rotated.cast(assignee, request), stale);
  site.store.time++;
  for (const patch of [
    { confirmation: undefined }, { confirmation: '' }, { confirmation: 'bad' },
    { confirmation: request.confirmation.replace(/^\d+/, String(site.store.time)) },
    { revision: '0'.repeat(64) }, { roundId: '' }, { roundId: 'other' },
  ]) assert.deepEqual(await site.guarded.cast(assignee, { ...request, ...patch }), stale);
  assert.deepEqual([site.reads.length, catalog.mock.callCount(), get.mock.callCount(), site.store.writes], [0, 0, 0, 0]);
});

test('an empty observation cannot join an existing round, and a signed UUID cannot be added, removed or replaced', async t => {
  const site = fixture();
  const empty = await intent(site, reporter);
  const id = await openRound(site);
  assert.deepEqual(await site.guarded.cast(reporter, empty), stale);
  const bound = await intent(site, reporter);
  assert.equal(bound.roundId, id);
  const catalog = t.mock.method(site.reader, 'linkTypes');
  const get = t.mock.method(site.store, 'get');
  for (const attempt of [{ ...empty, roundId: id }, { ...bound, roundId: undefined }, { ...bound, roundId: id + 'x' }]) {
    assert.deepEqual(await site.guarded.cast(reporter, attempt), stale);
  }
  assert.deepEqual([catalog.mock.callCount(), get.mock.callCount(), site.store.writes], [0, 0, 2]);
  const saved = await site.guarded.cast(reporter, bound);
  assert.equal(saved.status, 'saved');
  assert.equal(saved.analysis?.review.join, 'BOTH_APPROVE');
});

test('the five-minute window starts before analysis and excludes future and expired confirmations before I/O', async t => {
  const site = fixture();
  const { store, reader, guarded } = site;
  assert.equal(CONFIRMATION_MS, 300_000);
  const start = store.now();
  const original = reader.issue;
  reader.issue = async (...args) => { store.time += 50; return original(...args); };
  const request = await intent(site);
  assert.ok(store.now() > start);
  reader.issue = original;
  const catalog = t.mock.method(reader, 'linkTypes');
  const get = t.mock.method(store, 'get');
  for (const time of [start - 1, start + CONFIRMATION_MS, start + WEEK]) {
    store.time = time;
    assert.deepEqual(await guarded.cast(assignee, request), stale);
  }
  assert.deepEqual([catalog.mock.callCount(), get.mock.callCount(), store.writes], [0, 0, 0]);
  store.time = start + CONFIRMATION_MS - 1;
  assert.equal((await guarded.cast(assignee, request)).status, 'saved');
});

test('expiry during the Jira validation pass stops before the first KVS lookup', async t => {
  const site = fixture();
  const request = await intent(site);
  const get = t.mock.method(site.store, 'get');
  const issue = site.reader.issue;
  site.reads.length = 0;
  site.reader.issue = async (...args) => {
    const result = await issue(...args);
    if (site.reads.length === 8) site.store.time += CONFIRMATION_MS;
    return result;
  };
  assert.deepEqual(await site.guarded.cast(assignee, request), stale);
  assert.deepEqual([site.reads.length, get.mock.callCount(), site.store.writes], [8, 0, 0]);
});

for (const existing of [false, true]) {
  test('expiry while reading an ' + (existing ? 'existing' : 'empty') + ' round prevents any new write', async () => {
    const site = fixture();
    if (existing) await openRound(site);
    const { store } = site;
    const request = await intent(site, reporter);
    const before = structuredClone(store.data);
    const get = store.get.bind(store);
    let lookups = 0;
    store.get = async <T>(key: string) => {
      const entry = await get<T>(key);
      if (++lookups === 2) store.time += CONFIRMATION_MS;
      return entry;
    };
    assert.deepEqual(await site.guarded.cast(reporter, request), stale);
    assert.equal(lookups, 2);
    assert.deepEqual(store.data, before);
  });
}

test('expiry after a conditional claim can leave an empty round but cannot insert a ballot', async () => {
  const site = fixture();
  const request = await intent(site);
  const put = site.store.put.bind(site.store);
  site.store.put = async (...args) => {
    await put(...args);
    if (args[0].startsWith(ROUND_PREFIX)) site.store.time += CONFIRMATION_MS;
  };
  assert.deepEqual(await site.guarded.cast(assignee, request), stale);
  assert.equal(site.store.writes, 1);
  const fresh = await intent(site);
  assert.ok(fresh.roundId && !site.store.data.has(ballotKey(fresh.roundId, 'assignee')));
  assert.equal((await site.guarded.cast(assignee, fresh)).status, 'saved');
});

test('competing empty observations admit only the winning claimant until the loser reconfirms', async () => {
  const site = fixture();
  const { guarded, store } = site;
  const a = await intent(site);
  const b = await intent(site, reporter);
  const put = store.put.bind(store);
  let attempts = 0;
  let winner: Awaited<ReturnType<typeof guarded.cast>> | undefined;
  // Both calls see empty buckets. The reporter commits first while the
  // assignee's conditional claim is in flight, then loses the acknowledgement.
  store.put = async (...args) => {
    if (args[0].startsWith(ROUND_PREFIX)) {
      if (++attempts === 1) winner = await guarded.cast(reporter, b);
      else {
        await put(...args);
        throw new Error('Claim acknowledgement lost');
      }
    }
    await put(...args);
  };
  const loser = await guarded.cast(assignee, a);
  assert.deepEqual(loser, stale);
  assert.ok(winner?.status === 'saved' && winner.analysis?.review.roundId);
  assert.deepEqual([attempts, store.writes], [2, 2]);
  assert.ok(!store.data.has(ballotKey(winner.analysis.review.roundId, 'assignee')));
  const fresh = await intent(site);
  assert.equal(fresh.roundId, winner.analysis.review.roundId);
  const completed = await guarded.cast(assignee, fresh);
  assert.equal(completed.analysis?.review.join, 'BOTH_APPROVE');
  assert.equal(store.writes, 3);
});

test('a retired UUID cannot authorize the same revision after privacy erasure, even inside the window', async () => {
  const site = fixture();
  const oldId = await openRound(site);
  const prior = await intent(site, reporter);
  assert.equal(prior.roundId, oldId);
  await reportRetained(site.store, async () => [{ accountId: assignee.viewer, status: 'updated' }], site.store.now);
  site.store.time++;
  assert.deepEqual(await site.guarded.cast(reporter, prior), stale);
  const nextId = await openRound(site);
  assert.notEqual(nextId, oldId);
  const before = structuredClone(site.store.data);
  assert.deepEqual(await site.guarded.cast(reporter, prior), stale);
  assert.deepEqual(await site.guarded.cast(reporter, { ...prior, roundId: nextId }), stale);
  assert.deepEqual(site.store.data, before);
  const fresh = await intent(site, reporter);
  assert.equal(fresh.revision, prior.revision);
  assert.equal(fresh.roundId, nextId);
  assert.equal((await site.guarded.cast(reporter, fresh)).status, 'saved');
});

test('signed analysis and both votes stay inside the existing two-pass Jira and point-read budgets', async t => {
  const site = fixture();
  const { reader, store, guarded } = site;
  const catalog = t.mock.method(reader, 'linkTypes');
  const get = t.mock.method(store, 'get');
  let prior = 0;
  function check(maxPointReads: number, writes: number) {
    assert.equal(catalog.mock.callCount(), 2);
    assert.equal(site.reads.length, 8);
    assert.ok(site.peak() <= 4);
    const lookups = get.mock.callCount() - prior;
    assert.ok(lookups > 0 && lookups <= maxPointReads, 'KVS point reads: ' + lookups);
    prior += lookups;
    assert.equal(store.pages, 0);
    assert.equal(store.writes, writes);
    catalog.mock.resetCalls();
    site.reads.length = 0;
  }
  const a = await intent(site);
  check(2, 0);
  const first = await guarded.cast(assignee, a);
  assert.ok(first.status === 'saved' && !first.analysis?.confirmation);
  check(14, 2);
  const b = await intent(site, reporter);
  check(7, 2);
  const second = await guarded.cast(reporter, b);
  assert.equal(second.analysis?.review.join, 'BOTH_APPROVE');
  check(11, 3);
  const storage = JSON.stringify([...store.data]);
  for (const privateValue of [a.confirmation, b.confirmation, TEST_SECRET]) assert.ok(!storage.includes(privateValue));
});

test('a delayed pre-boundary winner cannot absorb a competing empty confirmation across week rollover', async () => {
  const site = fixture();
  const { store, guarded } = site;
  store.time = 3000 * WEEK - 1;
  const a = await intent(site);
  const b = await intent(site, reporter);
  const previous = ROUND_PREFIX + a.revision + ':2999';
  const put = store.put.bind(store);
  let delayed: Parameters<typeof put> | undefined;
  let competing: Awaited<ReturnType<typeof guarded.cast>> | undefined;
  // A claim is already in flight. After midnight, both lookups still see
  // empty buckets. The delayed claim commits just before the rollover seal.
  store.put = async (...args) => {
    if (args[0] === previous && !('sealed' in args[1])) {
      delayed = args;
      store.time++;
      competing = await guarded.cast(reporter, b);
      return;
    }
    if (args[0] === previous && delayed) await put(...delayed);
    await put(...args);
  };
  const first = await guarded.cast(assignee, a);
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  assert.deepEqual(competing, stale);
  assert.equal(store.writes, 2);
  assert.deepEqual([...store.data.keys()], [previous, ballotKey(first.analysis.review.roundId, 'assignee')]);
  const fresh = await intent(site, reporter);
  assert.equal(fresh.roundId, first.analysis.review.roundId);
  assert.equal((await guarded.cast(reporter, fresh)).status, 'saved');
});
