import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { checkoutGraph } from '../src/planner';
import { manifestOf } from '../src/review/evidence';
import { ballotKey, ROUND_PREFIX, WEEK } from '../src/review/storage';
import { scan } from '../src/scan';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

type Site = ReturnType<typeof setup>;
const { rootKey, mapping } = analyzeInput;

// Every initial observation would authorize this exact ballot. Keep Jira's
// issue timestamp unchanged so only the validation reads reveal the change.
const changes: [string, (site: Site) => void][] = [
  ['reporter deactivated', ({ data }) => { data.get(rootKey)!.fields.reporter.active = false; }],
  ['assignee replaced', ({ data }) => { data.get(rootKey)!.fields.assignee.accountId = 'new'; }],
  ['shared blocker unreadable', ({ data }) => { data.delete('PAY-39'); }],
  ['link mapping changed', ({ types }) => { types[0] = { ...types[0], inward: 'requires' }; }],
];

for (const [label, change] of changes) {
  for (const first of [true, false]) {
    test(`validation stops the ${first ? 'first' : 'second'} ballot when ${label}`, async t => {
      const site = setup(checkoutGraph('111'));
      const { reader, service, store } = site;
      const view = await service.analyze(assignee, analyzeInput);
      assert.ok(view.ok && view.plan.reviewOpen);
      const request = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
      let roundId: string | undefined;
      if (!first) {
        const saved = await service.cast(assignee, request);
        assert.ok(saved.status === 'saved' && saved.analysis?.review.roundId);
        roundId = saved.analysis.review.roundId;
      }

      const before = structuredClone(store.data);
      const put = t.mock.method(store, 'put');
      const issue = reader.issue;
      let changed = false;
      reader.issue = async (key, signal) => {
        const response = await issue(key, signal);
        // PAY-39 is the final issue discovered. The reader already cloned it.
        if (key === 'PAY-39' && !changed) {
          change(site);
          changed = true;
        }
        return response;
      };
      const result = await service.cast(first ? assignee : reporter, { ...request, roundId });
      assert.ok(changed);
      assert.equal(put.mock.callCount(), 0);
      assert.deepEqual(result, { status: 'incomplete' });
      assert.deepEqual(store.data, before);
    });
  }
}

test('a live v1 ballot cannot authorize or contribute to a validated review', async () => {
  const { reader, service, store } = setup(checkoutGraph('111'));
  const { snapshot } = await scan(reader, assignee, rootKey, { mapping });
  const manifest = { ...manifestOf(snapshot), policy: 'langasg.jira.release.v1' };
  const revision = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  const opened = store.now();
  const deadline = opened + WEEK;
  const roundId = 'legacy-round';
  const key = ROUND_PREFIX + revision + ':' + Math.floor(opened / WEEK);
  await store.put(key, { id: roundId, manifest, opened, deadline }, WEEK / 1000, 'FAIL_IF_EXISTS');
  await store.put(ballotKey(roundId, 'assignee'), {
    choice: 'APPROVE', at: new Date(opened).toISOString(), deadline,
  }, WEEK / 1000, 'FAIL_IF_EXISTS');

  const view = await service.analyze(reporter, analyzeInput);
  assert.ok(view.ok && view.plan.reviewOpen);
  assert.notEqual(view.revision, revision);
  assert.deepEqual(view.review, { state: 'waiting', count: 0, role: 'reporter' });
  const stale = { ...analyzeInput, revision, roundId, choice: 'APPROVE' };
  assert.deepEqual(await service.cast(reporter, stale), { status: 'stale' });
  assert.equal(store.writes, 2);

  const fresh = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
  const first = await service.cast(reporter, fresh);
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  assert.notEqual(first.analysis.review.roundId, roundId);
  assert.equal(first.analysis.review.count, 1);
  const second = await service.cast(assignee, { ...fresh, roundId: first.analysis.review.roundId });
  assert.equal(second.status, 'saved');
  assert.equal(second.analysis?.review.join, 'BOTH_APPROVE');
});
