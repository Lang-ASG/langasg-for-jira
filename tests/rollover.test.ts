import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutGraph } from '../src/planner';
import { reportRetained } from '../src/review/privacy';
import { ballotKey, ROUND_PREFIX, WEEK, type Round } from '../src/review/storage';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

const boundary = 3000 * WEEK;
const skew = 300_000;

async function fixture(offset: number) {
  const { store, service } = setup(checkoutGraph('111'));
  store.time = boundary + offset;
  const scan = await service.analyze(assignee, analyzeInput);
  assert.ok(scan.ok);
  const request = { ...analyzeInput, revision: scan.revision, choice: 'APPROVE' };
  const previous = ROUND_PREFIX + scan.revision + ':2999';
  return { store, service, request, previous };
}

test('a lost seal acknowledgement is recovered by reading the identity-free marker', async () => {
  const { store, service, request, previous } = await fixture(0);
  const put = store.put.bind(store);
  store.put = async (key, ...args) => {
    await put(key, ...args);
    if (key === previous) throw new Error('acknowledgement lost');
  };
  const first = await service.cast(assignee, request);
  assert.equal(first.status, 'saved');
  const seal = store.data.get(previous)!;
  assert.deepEqual(seal.value, { sealed: true, deadline: 0 });
  assert.equal(seal.expiresAt - seal.createdAt, 2 * skew);
  assert.equal((await service.cast(reporter, request)).analysis?.review.join, 'BOTH_APPROVE');
  let reports = 0;
  await reportRetained(store, async accounts => {
    ++reports;
    assert.equal(accounts.length, 2);
    return [{ accountId: assignee.viewer, status: 'closed' }];
  }, store.now);
  assert.equal(reports, 1);
  assert.deepEqual([...store.data.keys()], [previous]);
});

test('a missing or too-short marker fails closed until late previous claims cannot qualify', async () => {
  for (const short of [false, true]) {
    const { store, service, request, previous } = await fixture(1);
    const put = store.put.bind(store);
    store.put = async (key, value, seconds, policy) => {
      if (key !== previous) return put(key, value, seconds, policy);
      if (short) return put(key, value, 1, policy);
      throw new Error('not committed');
    };
    assert.equal((await service.cast(assignee, request)).status, 'incomplete');
    assert.equal(store.data.size, Number(short));
    store.time = boundary + 2 * skew;
    assert.equal((await service.cast(assignee, request)).status, 'saved');
  }
});

test('a transient competing bucket never lets a failed retry erase the winner’s slot', async () => {
  const { store, service, request, previous } = await fixture(10);
  const a = await service.cast(assignee, request);
  const id = a.analysis?.review.roundId;
  assert.ok(id);
  const key = ballotKey(id, 'assignee');
  const original = structuredClone(store.data.get(key));
  const current = store.data.get(ROUND_PREFIX + request.revision + ':3000')!.value as Round;
  const put = store.put.bind(store);
  // Simulate a pre-repair, already in-flight claim overriding the fence.
  store.put = async (k, ...rest) => {
    if (k === key) {
      const opened = boundary - 1000;
      store.data.set(previous, { createdAt: opened, expiresAt: opened + WEEK,
        value: { ...current, id: 'prior', opened, deadline: opened + WEEK } });
    }
    await put(k, ...rest);
  };
  assert.equal((await service.cast(assignee, { ...request, roundId: id })).status, 'stale');
  assert.deepEqual(store.data.get(key), original);
});
