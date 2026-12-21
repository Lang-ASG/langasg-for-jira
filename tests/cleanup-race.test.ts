import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutGraph } from '../src/planner';
import { reportRetained } from '../src/review/privacy';
import { ballotKey, reportKey, ROUND_PREFIX } from '../src/review/storage';
import { analyzeInput, assignee, setup } from './jira-fixture';

async function fixture() {
  const { store, service } = setup(checkoutGraph('111'));
  const initial = await service.analyze(assignee, analyzeInput);
  assert.ok(initial.ok);
  const request = { ...analyzeInput, revision: initial.revision };
  const cast = async (choice: string) => {
    const result = await service.cast(assignee, { ...request, choice });
    assert.ok(result.status === 'saved' && result.analysis?.review.roundId);
    return result.analysis.review.roundId;
  };
  const id = await cast('APPROVE');
  const erase = () => reportRetained(store, async () => [
    { accountId: assignee.viewer, status: 'updated' },
  ], store.now);
  const replace = async () => {
    await erase();
    assert.equal(store.data.size, 0);
    assert.notEqual(await cast('HOLD'), id);
    return structuredClone(store.data);
  };
  return { store, id, erase, replace, lock: 'erase:v1:' + id };
}

test('competing erasure rejects before checkpointing and leaves the first transaction intact', async () => {
  const { store, id, erase, lock } = await fixture();
  const remove = store.remove.bind(store);
  store.remove = async keys => {
    assert.ok(keys.includes(lock));
    const lease = store.data.get(lock)!;
    assert.equal(lease.expiresAt - lease.createdAt, 3_600_000);
    const before = structuredClone(store.data);
    await assert.rejects(erase(), /lock unavailable.*Retry/);
    assert.deepEqual(store.data, before);
    assert.ok(store.data.has(ballotKey(id, 'assignee')));
    assert.ok(!store.data.has(reportKey(id)));
    await remove(keys);
  };
  await erase();
  assert.equal(store.data.size, 0);
});

test('a delayed eraser rechecks the UUID after acquisition and preserves the replacement', async () => {
  const { store, erase, replace, lock } = await fixture();
  const put = store.put.bind(store);
  let replacement: typeof store.data | undefined;
  store.put = async (key, ...rest) => {
    if (key === lock) {
      store.put = put;
      replacement = await replace();
    }
    await put(key, ...rest);
  };
  await erase();
  assert.deepEqual(store.data, replacement);
});

test('an elapsed erasure lease cannot release another worker’s lock', async () => {
  const { store, id, erase, lock } = await fixture();
  const get = store.get.bind(store);
  store.get = async <T>(key: string) => {
    const entry = await get<T>(key);
    if (key.startsWith(ROUND_PREFIX) && store.data.has(lock)) {
      store.time += 3_600_000;
      store.data.delete(lock);
      await store.put(lock, { nextWorker: true }, 3600, 'FAIL_IF_EXISTS');
    }
    return entry;
  };
  await assert.rejects(erase(), /lease elapsed.*Retry/);
  assert.deepEqual(store.data.get(lock)?.value, { nextWorker: true });
  assert.ok(store.data.has(ballotKey(id, 'assignee')));
});

for (const timing of ['before', 'during'] as const) {
  test('erasure ' + timing + ' a checkpoint leaves no marker on the retired UUID', async () => {
    const { store, id, replace } = await fixture();
    const put = store.put.bind(store);
    let replacement: typeof store.data | undefined;
    store.put = async (key, ...rest) => {
      if (key === reportKey(id)) {
        assert.equal(timing, 'during');
        replacement = await replace();
      }
      await put(key, ...rest);
    };
    await reportRetained(store, async () => {
      if (timing === 'before') replacement = await replace();
      return [];
    }, store.now);
    assert.deepEqual(store.data, replacement);
  });
}
