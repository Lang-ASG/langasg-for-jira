import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { privacy } from '@forge/api';
import { kvs, MetadataField } from '@forge/kvs';
import type { Choice, Person, Snapshot } from '../src/contracts';
import { checkoutGraph, plan } from '../src/planner';
import { cast, cleanup, review, revisionOf } from '../src/review';
import { reviewService } from '../src/review/service';
import { reportRetained } from '../src/review/privacy';
import { FakeStore } from './review-store';
import { ballotKey, ROUND_PREFIX, WEEK, type Round } from '../src/review/storage';
import { manifestOf } from '../src/review/evidence';

const day = WEEK / 7;
const person = (accountId: string): Person => ({ accountId, accountType: 'atlassian', active: true });
function snapshot(viewer = 'alice'): Snapshot {
  return {
    ...checkoutGraph('111'),
    historyDigest: '0'.repeat(64),
    installation: 'site-a', viewer,
    mapping: { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks', end: 'inwardIssue' },
    assignee: person('alice'), reporter: person('bob'),
  };
}
const planned = (facts: Snapshot) => plan(facts, { ...facts, scenario: 'live' });

function harness(store = new FakeStore()) {
  const service = reviewService(store, store.now);
  return {
    store,
    see: (facts = snapshot(), enabled = true) => service.review(facts, planned(facts), enabled),
    vote: (facts: Snapshot, choice: Choice, id?: string, revision = revisionOf(facts)) =>
      service.cast(facts, planned(facts), revision, choice, id),
  };
}

test('canonical revision ignores caller, order and display text but binds identity, topology and status facts', () => {
  const reference = revisionOf(snapshot());
  const other = snapshot('bob');
  other.issues.reverse();
  other.issues[0].blockers.reverse();
  other.issues[0].summary = 'Different display language';
  other.issues[0].status = 'À faire';
  assert.equal(revisionOf(other), reference);
  assert.throws(() => revisionOf({ ...other, historyDigest: '' }));
  const changes: ((f: Snapshot) => void)[] = [
    f => { f.historyDigest = 'a'.repeat(64); },
    f => f.installation = 'site-b',
    f => f.rootKey = 'PAY-40',
    f => f.issues[0].id = '999',
    f => f.issues[0].updated = '2026-12-20T12:00:00Z',
    f => f.issues[0].category = 'new',
    f => f.issues[0].statusId = '123',
    f => f.issues[1].blockers = [],
    f => f.mapping.end = 'outwardIssue',
    f => f.mapping.id = '42',
    f => f.mapping.inward = 'changed',
    f => f.reporter = person('carol'),
    f => { [f.reporter, f.assignee] = [f.assignee, f.reporter]; },
  ];
  for (const change of changes) {
    const changed = snapshot();
    change(changed);
    assert.notEqual(revisionOf(changed), reference);
  }
});

test('blocked, closed, unmapped work and ineligible identities cannot write', async () => {
  const { store, vote, see } = harness();
  assert.deepEqual(await see(snapshot(), false), { state: 'disabled' });
  const blocked = { ...snapshot(), ...checkoutGraph('011') };
  assert.equal((await see(blocked)).state, 'blocked');
  const closed = snapshot();
  closed.issues[3].category = 'done';
  assert.equal((await see(closed)).state, 'closed');
  const empty = snapshot();
  empty.issues = [{ ...empty.issues[3], blockers: [] }];
  assert.equal((await see(empty)).state, 'blocked');
  for (const facts of [blocked, closed, empty, snapshot('mallory')]) {
    assert.equal((await vote(facts, 'APPROVE')).status, 'forbidden');
  }
  for (const reporter of [null, person('alice'), person('unknown'), { ...person('bob'), active: false },
    { ...person('bob'), accountType: 'app' }, { ...person('bob'), accountType: 'customer' }]) {
    const facts = { ...snapshot(), reporter };
    assert.equal((await see(facts)).state, 'reviewersNeeded');
    assert.equal((await vote(facts, 'APPROVE')).status, 'forbidden');
  }
  assert.equal((await vote(snapshot(), 'INVALID' as Choice)).status, 'forbidden');
  assert.equal(store.writes, 0);
});

test('role is server-derived, retries are idempotent, and a peer sees no choice until the join', async () => {
  const { store, vote, see } = harness();
  const alice = { ...snapshot(), role: 'reporter' };
  const bob = snapshot('bob');
  const first = await vote(alice, 'HOLD');
  assert.equal(first.status, 'saved');
  store.time += 1000;
  assert.deepEqual(await vote(alice, 'HOLD'), { status: 'alreadyRecorded', recordedRoundId: first.recordedRoundId, receipt: first.receipt });
  assert.deepEqual(await vote(alice, 'APPROVE'), { status: 'conflict', recordedRoundId: first.recordedRoundId });
  const own = await see(alice);
  assert.equal(own.role, 'assignee');
  assert.deepEqual(own.own, first.receipt);
  assert.ok(own.roundId);
  for (const viewer of [bob, snapshot('observer')]) {
    const seen = await see(viewer);
    assert.equal(seen.count, 1);
    assert.equal(seen.state, 'waiting');
    assert.ok(!('own' in seen || 'pair' in seen || 'join' in seen));
    assert.doesNotMatch(JSON.stringify(seen), /HOLD|alice|bob/);
  }
  assert.equal((await vote(bob, 'APPROVE', 'wrong-round')).status, 'stale');
  assert.equal((await vote(bob, 'APPROVE', own.roundId)).status, 'saved');
  const complete = await see(snapshot('observer'));
  assert.deepEqual(complete.pair, ['HOLD', 'APPROVE']);
  assert.equal(complete.join, 'SPLIT');
  assert.equal(complete.count, 2);
  assert.ok(!complete.own);
  assert.doesNotMatch(JSON.stringify([...store.data]), /PAY-|Release check|Deploy API|Test migration|Switch web|observer/);
});

test('opposite concurrent choices race on one immutable slot, with a single shared round for both roles', async () => {
  const { store, vote, see } = harness();
  const [a, b, peer] = await Promise.all([
    vote(snapshot(), 'APPROVE'), vote(snapshot(), 'HOLD'), vote(snapshot('bob'), 'HOLD'),
  ]);
  assert.deepEqual([a.status, b.status].sort(), ['conflict', 'saved']);
  assert.equal(peer.status, 'saved');
  assert.equal(store.data.size, 3);
  assert.deepEqual((await see()).pair, [a.status === 'saved' ? 'APPROVE' : 'HOLD', 'HOLD']);
});

test('lost write acknowledgements recover only from verified point reads', async () => {
  const { store, vote, see } = harness();
  const original = store.put.bind(store);
  store.put = async (...args) => {
    await original(...args);
    throw new Error('Lost acknowledgement');
  };
  const recovered = await vote(snapshot(), 'APPROVE');
  assert.equal(recovered.status, 'alreadyRecorded');
  assert.deepEqual((await see()).own, recovered.receipt);
  store.put = async () => { throw new Error('Storage unavailable'); };
  assert.deepEqual(await vote(snapshot('bob'), 'HOLD'), { status: 'incomplete' });
  assert.equal((await see()).count, 1);
  store.get = async () => { throw new Error('Read unavailable'); };
  assert.deepEqual(await see(), { state: 'unavailable' });
  assert.deepEqual(await vote(snapshot(), 'APPROVE'), { status: 'incomplete' });
});

test('changed viewer scope, site, reviewer, or timestamp invalidates a complete pair', async () => {
  const { vote, see } = harness();
  const old = revisionOf(snapshot());
  await vote(snapshot(), 'APPROVE');
  await vote(snapshot('bob'), 'APPROVE');
  assert.equal((await see()).join, 'BOTH_APPROVE');
  const reduced = snapshot();
  reduced.issues = reduced.issues.filter(issue => issue.key !== 'PAY-41');
  reduced.issues[2].blockers = ['PAY-40'];
  const touched = snapshot();
  touched.issues[0].updated = '2026-12-20T01:00:00Z';
  for (const changed of [reduced, touched, { ...snapshot(), reporter: person('carol') },
    { ...snapshot(), installation: 'site-b' }]) {
    const state = await see(changed);
    assert.equal(state.count, 0);
    assert.ok(!state.pair);
    assert.equal((await vote(changed, 'HOLD', undefined, old)).status, 'stale');
  }
});

test('a mismatched manifest under the right digest fails closed', async () => {
  const { store, vote, see } = harness();
  await vote(snapshot(), 'APPROVE');
  const key = (await store.rounds()).keys[0];
  const round = store.data.get(key)!.value as Round;
  round.manifest.reviewers.reverse();
  assert.deepEqual(await see(), { state: 'unavailable' });
  assert.equal((await vote(snapshot('bob'), 'HOLD')).status, 'incomplete');
});

test('expiry is rolling, shared by all records, and stale confirmations cannot reopen the old round', async () => {
  const { store, vote, see } = harness();
  store.time = 3000 * WEEK - 1000;
  const expected = store.time + WEEK;
  await vote(snapshot(), 'APPROVE');
  const before = await see();
  store.time += day;
  await vote(snapshot('bob'), 'APPROVE', before.roundId);
  assert.equal((await see()).join, 'BOTH_APPROVE');
  await reportRetained(store, async () => [], store.now);
  assert.equal(store.data.size, 4);
  for (const entry of store.data.values()) assert.equal(entry.expiresAt, expected);
  store.time = expected;
  assert.equal((await see()).count, 0);
  assert.equal((await vote(snapshot('bob'), 'HOLD', before.roundId)).status, 'stale');
  assert.equal((await vote(snapshot(), 'HOLD')).status, 'saved');
  const fresh = await see();
  assert.notEqual(fresh.roundId, before.roundId);
  assert.equal(fresh.count, 1);
  assert.ok(!fresh.join);
  assert.equal((await vote(snapshot('bob'), 'APPROVE', before.roundId)).status, 'stale');
});

test('expired ballot metadata or a write crossing the deadline cannot complete a pair', async () => {
  const { store, vote, see } = harness();
  await vote(snapshot(), 'APPROVE');
  const round = await see();
  store.data.get(ballotKey(round.roundId!, 'assignee'))!.expiresAt = store.time;
  assert.equal((await see()).count, 0);
  store.time += WEEK - 1;
  const original = store.put.bind(store);
  store.put = async (...args) => { store.time += 2; await original(...args); };
  assert.equal((await vote(snapshot('bob'), 'APPROVE', round.roundId)).status, 'stale');
  assert.equal((await see()).count, 0);
});

test('daily privacy scan pages, deduplicates by oldest observation, and erases every affected round', async () => {
  const { store, vote, see } = harness();
  const start = store.time;
  const samples: Snapshot[] = [];
  for (let i = 0; i < 94; i++) {
    const facts = { ...snapshot(), reporter: person('peer-' + i) };
    samples.push(facts);
    await vote(facts, 'HOLD');
    store.time += 1000;
  }
  const batches: number[] = [];
  await reportRetained(store, async accounts => {
    batches.push(accounts.length);
    const shared = accounts.find(item => item.accountId === 'alice');
    if (shared) assert.equal(shared.updatedAt, new Date(start).toISOString());
    return accounts.filter(item => ['peer-0', 'peer-93'].includes(item.accountId))
      .map(({ accountId }) => ({ accountId, status: accountId === 'peer-0' ? 'closed' : 'updated' }));
  }, store.now);
  assert.deepEqual(batches, [90, 5]);
  assert.ok(store.pages > 1);
  assert.equal(store.data.size, 92 * 3);
  assert.equal((await see(samples[0])).count, 0);
  assert.equal((await see(samples[93])).count, 0);
  assert.equal((await see(samples[1])).count, 1);
  store.time += day;
  const fresh = { ...snapshot(), reporter: person('new') };
  await vote(fresh, 'APPROVE');
  await reportRetained(store, async accounts => {
    assert.deepEqual(accounts.map(a => a.accountId), ['new']);
    return [];
  }, store.now);
  store.time += WEEK;
  await reportRetained(store, async () => assert.fail('Expired data was reported'), store.now);
});

test('an invalidation removes all associated revisions, both ballots, and reporting metadata', async () => {
  const { store, vote } = harness();
  for (const id of ['1', '2']) {
    const facts = snapshot();
    facts.mapping.id = id;
    await vote(facts, 'HOLD');
    await vote({ ...facts, viewer: 'bob' }, 'APPROVE');
  }
  await reportRetained(store, async () => [{ accountId: 'alice', status: 'updated' }], store.now);
  assert.equal(store.data.size, 0);
});

test('Forge adapter requests creation and expiry metadata, uses conditional TTL writes, and commits privacy erasure', async t => {
  const memory = new FakeStore();
  const policies: string[] = [];
  const requested: MetadataField[][] = [];
  t.mock.method(kvs, 'get', async (key: string, options: { metadataFields: MetadataField[] }) => {
    requested.push(options.metadataFields);
    const entry = await memory.get(key);
    if (!entry) return;
    return { key, value: entry.value, createdAt: entry.createdAt, expireTime: new Date(entry.expiresAt).toISOString() };
  });
  t.mock.method(kvs, 'set', async (key: string, value: object, options: {
    keyPolicy: 'OVERRIDE' | 'FAIL_IF_EXISTS'; ttl: { unit: string; value: number };
  }) => {
    policies.push(options.keyPolicy);
    assert.equal(options.ttl.unit, 'SECONDS');
    assert.ok(options.ttl.value > 0 && options.ttl.value <= WEEK / 1000);
    memory.time = Date.now();
    await memory.put(key, value, options.ttl.value, options.keyPolicy);
  });
  let queriedLimit = 0;
  const query = {
    where: () => query,
    limit: (n: number) => { queriedLimit = n; return query; },
    getMany: async () => ({ results: (await memory.rounds()).keys.map(key => ({ key })) }),
  };
  t.mock.method(kvs, 'query', () => query);
  const deleted: string[] = [];
  t.mock.method(kvs, 'transact', () => ({
    delete: (key: string) => { deleted.push(key); },
    execute: () => memory.remove(deleted),
  }));
  const report = t.mock.method(privacy, 'reportPersonalData', async () => [{ accountId: 'alice', status: 'closed' }]);
  const facts = snapshot();
  const response = await cast(facts, planned(facts), revisionOf(facts), 'HOLD');
  assert.equal(response.status, 'saved');
  // The imported adapter uses the real clock, possibly just after rollover.
  const seals = [...memory.data].filter(([, e]) => (e.value as { sealed?: boolean }).sealed);
  assert.ok(seals.length <= 1);
  assert.deepEqual(policies, Array(2 + seals.length).fill('FAIL_IF_EXISTS'));
  const state = await review(facts, planned(facts), true);
  assert.equal(state.count, 1);
  assert.ok(requested.every(fields => fields.includes(MetadataField.CREATED_AT) && fields.includes(MetadataField.EXPIRE_TIME)));
  await cleanup();
  assert.equal(queriedLimit, 20);
  assert.equal(report.mock.callCount(), 1);
  assert.deepEqual(policies, Array(3 + seals.length).fill('FAIL_IF_EXISTS'));
  assert.equal(deleted.length, 5);
  assert.ok(deleted.includes('erase:v1:' + state.roundId));
  assert.deepEqual([...memory.data], seals);
});

test('cross-week boundary race deterministically selects the earlier bucket instead of bricking voting', async () => {
  const { store, vote, see } = harness();
  const facts = snapshot();
  const prefix = ROUND_PREFIX + revisionOf(facts) + ':';
  store.time = 3000 * WEEK - 500;
  const first = await vote(facts, 'APPROVE');
  assert.equal(first.status, 'saved');
  const prior = await see(facts);
  assert.ok(prior.roundId);

  // Move into the next week bucket and simulate a concurrent claim landing in bucket 3000.
  store.time = 3000 * WEEK + 500;
  const competing: Round = {
    id: 'competing-round', manifest: manifestOf(facts), opened: store.time, deadline: store.time + WEEK,
  };
  await store.put(prefix + 3000, competing, WEEK / 1000, 'FAIL_IF_EXISTS');

  // Reads and subsequent votes deterministically use the earlier bucket (prior).
  const viewed = await see(snapshot('bob'));
  assert.equal(viewed.state, 'waiting');
  assert.equal(viewed.count, 1);
  assert.equal(viewed.roundId, prior.roundId);

  const second = await vote(snapshot('bob'), 'HOLD', prior.roundId);
  assert.equal(second.status, 'saved');
  const completed = await see(snapshot('observer'));
  assert.equal(completed.state, 'complete');
  assert.equal(completed.roundId, prior.roundId);
  assert.deepEqual(completed.pair, ['APPROVE', 'HOLD']);
  assert.equal(completed.join, 'SPLIT');

  // If a prior round lands mid-claim while a caller writes to the new bucket,
  // the caller converges on the earlier bucket and never leaves a split-brain ballot.
  const raceStore = new FakeStore();
  const race = harness(raceStore);
  raceStore.time = 3000 * WEEK + 100;
  const raceFacts = snapshot();
  const racePrefix = ROUND_PREFIX + revisionOf(raceFacts) + ':';
  const priorOpened = 3000 * WEEK - 100;
  const priorRound: Round = {
    id: 'prior-winner', manifest: manifestOf(raceFacts), opened: priorOpened, deadline: priorOpened + WEEK,
  };
  const origPut = raceStore.put.bind(raceStore);
  let injected = false;
  raceStore.put = async (key, value, seconds, policy) => {
    await origPut(key, value, seconds, policy);
    if (!injected && key === racePrefix + 3000) {
      injected = true;
      raceStore.data.set(racePrefix + 2999, {
        value: priorRound, createdAt: priorOpened, expiresAt: priorRound.deadline,
      });
    }
  };
  const raced = await race.vote(raceFacts, 'APPROVE');
  assert.equal(raced.status, 'saved');
  const afterRace = await race.see(raceFacts);
  assert.equal(afterRace.roundId, 'prior-winner');
  assert.equal(afterRace.count, 1);
  assert.deepEqual(afterRace.own, raced.receipt);
});

test('clock skew tolerance accepts bounded KVS skew at week boundaries and rejects stale or invalid rounds', async () => {
  const { store, see } = harness();
  const facts = snapshot();
  const prefix = ROUND_PREFIX + revisionOf(facts) + ':';
  const minute = 60 * 1000;

  // Bucket 2999 round whose KVS createdAt is skewed +4 minutes into bucket 3000 -> accepted.
  store.time = 3000 * WEEK - 1000;
  const r1: Round = { id: 'skew-plus', manifest: manifestOf(facts), opened: store.time, deadline: store.time + WEEK };
  store.data.set(prefix + 2999, { value: r1, createdAt: 3000 * WEEK + 4 * minute, expiresAt: r1.deadline });
  assert.equal((await see(facts)).roundId, 'skew-plus');

  // Bucket 3000 round whose KVS createdAt is skewed -4 minutes into bucket 2999 -> accepted.
  store.data.clear();
  store.time = 3000 * WEEK + 1000;
  const r2: Round = { id: 'skew-minus', manifest: manifestOf(facts), opened: store.time, deadline: store.time + WEEK };
  store.data.set(prefix + 3000, { value: r2, createdAt: 3000 * WEEK - 4 * minute, expiresAt: r2.deadline });
  assert.equal((await see(facts)).roundId, 'skew-minus');

  // Beyond 5 minutes of skew (either side) -> rejected as stale.
  store.data.set(prefix + 3000, { value: r2, createdAt: 3000 * WEEK - 6 * minute, expiresAt: r2.deadline });
  assert.equal((await see(facts)).roundId, undefined);
  store.data.set(prefix + 3000, { value: r2, createdAt: 3001 * WEEK + 6 * minute, expiresAt: r2.deadline });
  assert.equal((await see(facts)).roundId, undefined);

  // Tampered deadline (opened + WEEK !== deadline) -> fails closed as unavailable.
  store.data.set(prefix + 3000, {
    value: { ...r2, deadline: r2.opened + WEEK + 1000 }, createdAt: store.time, expiresAt: r2.deadline + 1000,
  });
  assert.deepEqual(await see(facts), { state: 'unavailable' });
});

test('storage errors and privacy cleanup failures log sanitized diagnostics without PII', async t => {
  const logs: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args); });
  const { store, see } = harness();
  store.get = async () => { throw new TypeError('secret alice accountId payload'); };
  assert.deepEqual(await see(), { state: 'unavailable' });
  assert.deepEqual(logs.at(-1), ['langasg:review_unavailable', 'TypeError']);

  t.mock.method(kvs, 'query', () => { throw new RangeError('secret bob body'); });
  await assert.rejects(cleanup(), /Review privacy reporting failed/);
  assert.deepEqual(logs.at(-1), ['langasg:privacy_cleanup_failed', 'RangeError']);
  assert.doesNotMatch(JSON.stringify(logs), /alice|bob|secret/);
});

test('a later Privacy API failure leaves earlier batch receipts in place for retry', async () => {
  const { store, vote } = harness();
  for (let i = 0; i < 95; i++) {
    await vote({ ...snapshot(), reporter: person('peer-' + i) }, 'HOLD');
  }
  const sent = new Set<string>();
  await assert.rejects(reportRetained(store, async accounts => {
    if (sent.size) throw new Error('API unavailable');
    for (const account of accounts) sent.add(account.accountId);
    return [];
  }, store.now), /API unavailable/);
  assert.equal(sent.size, 90);
  store.time += day;
  const retried: string[] = [];
  await reportRetained(store, async accounts => {
    retried.push(...accounts.map(account => account.accountId));
    return [];
  }, store.now);
  assert.equal(retried.length, 6);
  assert.ok(retried.every(id => !sent.has(id)));
});

test('a configured privacy cycle can revisit active accounts before round expiry', async () => {
  const { store, vote } = harness();
  await vote(snapshot(), 'APPROVE');
  const calls: number[] = [];
  const report = async () => { calls.push(store.time); return []; };
  await assert.rejects(reportRetained(store, report, store.now, 0), /Invalid privacy/);
  await reportRetained(store, report, store.now, 2);
  store.time += day;
  await reportRetained(store, report, store.now, 2);
  assert.equal(calls.length, 1);
  store.time += day;
  await reportRetained(store, report, store.now, 2);
  assert.equal(calls.length, 2);
});
