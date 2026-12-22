// Replay the same three interleavings on the archived and repaired services.
// Barriers control storage operations. Only the watchdog uses wall-clock time.
import assert from 'node:assert/strict';
import type { Choice, Review, Snapshot } from '../../src/contracts';
import { checkoutGraph, plan } from '../../src/planner';
import { revisionOf } from '../../src/review/evidence';
import { reportRetained } from '../../src/review/privacy';
import { reviewService } from '../../src/review/service';
import { ballotKey, ROUND_PREFIX, WEEK } from '../../src/review/storage';
import { FakeStore } from '../../tests/review-store';

function barrier() {
  let signal!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { signal = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  return { reached, release, pause() { signal(); return paused; } };
}

function fixture() {
  const person = (accountId: string) => ({ accountId, accountType: 'atlassian', active: true });
  const facts: Snapshot = {
    historyDigest: '0'.repeat(64),
    ...checkoutGraph('111'), installation: 'site-a', viewer: 'alice',
    mapping: { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks', end: 'inwardIssue' },
    assignee: person('alice'), reporter: person('bob'),
  };
  const store = new FakeStore();
  const service = reviewService(store, store.now);
  const revision = revisionOf(facts);
  const p = plan(facts, { ...facts, scenario: 'live' });
  return {
    store, revision,
    cast: async (viewer: string, choice: Choice) =>
      (await service.cast({ ...facts, viewer }, p, revision, choice)).status,
    read: (viewer = 'alice') => service.review({ ...facts, viewer }, p, true),
  };
}

async function rollover() {
  const { store, revision, cast, read } = fixture();
  const boundary = 3000 * WEEK;
  const old = barrier(), retry = barrier();
  const write = store.put.bind(store);
  let slot: string | undefined;
  store.put = async (key, value, ...args) => {
    if (key === ROUND_PREFIX + revision + ':2999' && 'id' in value) await old.pause();
    if (key === slot) await retry.pause();
    await write(key, value, ...args);
  };
  store.time = boundary - 1000;
  const delayed = cast('alice', 'HOLD');
  await old.reached;
  store.time = boundary + 100;
  const votes = [await cast('alice', 'APPROVE'), await cast('bob', 'APPROVE')];
  const initial = await read();
  assert.ok(initial.roundId);
  slot = ballotKey(initial.roundId, 'assignee');
  store.time = boundary + 250;
  const repeated = cast('alice', 'APPROVE');
  await retry.reached;
  store.time = boundary + 500;
  old.release();
  const late = await delayed;
  const stayedCurrent = (await read()).roundId === initial.roundId;
  retry.release();
  const replay = await repeated;
  const keptSlot = store.data.has(slot);
  store.time = boundary + WEEK - 1000;
  const replacement = await cast('alice', 'HOLD');
  const final = await read();
  store.time = boundary + WEEK + 100;
  const expired = await read();
  return { votes, initial: initial.join, late, stayedCurrent, replay, keptSlot, replacement,
    sameRound: final.roundId === initial.roundId, final: final.join, expiredCount: expired.count };
}

// The only real slot sets are empty, assignee only, then both. A reporter
// receipt with count one would therefore describe a state that never existed.
async function tornRead() {
  const { store, cast, read } = fixture();
  const a = barrier(), b = barrier();
  const put = store.put.bind(store);
  store.put = async (key, ...args) => {
    if (key.endsWith(':assignee')) await a.pause();
    await put(key, ...args);
  };
  const pending = cast('alice', 'APPROVE');
  await a.reached;
  const get = store.get.bind(store);
  let first = true;
  store.get = async <T>(key: string) => {
    if (first && key.endsWith(':reporter')) {
      first = false;
      await b.pause();
    }
    return get<T>(key);
  };
  const observing = read('bob');
  await b.reached;
  a.release();
  const votes = [await pending, await cast('bob', 'HOLD')];
  b.release();
  const view = ({ count, own, join }: Review) => ({ count, own: own?.choice, join: join ?? null });
  return { votes, observed: view(await observing), final: view(await read('bob')) };
}

async function cleanup() {
  const { store, cast, read } = fixture();
  const erase = () => reportRetained(store, async () => [{ accountId: 'alice', status: 'updated' }], store.now);
  const deletion = barrier();
  const remove = store.remove.bind(store);
  let first = true;
  store.remove = async keys => {
    if (first && keys.some(k => k.startsWith(ROUND_PREFIX))) {
      first = false;
      await deletion.pause();
    }
    await remove(keys);
  };
  assert.equal(await cast('alice', 'APPROVE'), 'saved');
  const pending = erase();
  await deletion.reached;
  let contended = false;
  try {
    await erase();
  } catch (error) {
    assert.ok(error instanceof Error && error.message === 'Privacy erasure lock unavailable. Retry cleanup.');
    contended = true;
  }
  const during = await cast('alice', 'HOLD');
  const before = await read();
  assert.ok(before.roundId);
  deletion.release();
  await pending;
  const after = await read();
  const keptSlot = store.data.has(ballotKey(before.roundId, 'assignee'));
  const fresh = await cast('alice', 'HOLD');
  const final = await read();
  return { contended, during, orphan: keptSlot && after.roundId !== before.roundId,
    fresh, finalCount: final.count, finalOwn: final.own?.choice };
}

async function main() {
  const watchdog = setTimeout(() => { throw new Error('Replay barrier not reached'); }, 15_000);
  try {
    const result = { rollover: await rollover(), tornRead: await tornRead(), cleanup: await cleanup() };
    console.log(JSON.stringify(result));
  } finally {
    clearTimeout(watchdog);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
