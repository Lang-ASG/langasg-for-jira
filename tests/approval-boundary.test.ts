import assert from 'node:assert/strict';
import test from 'node:test';
import { explain, inspectPlanProof, planCriticalPath, reviewStatus } from '../src/explain';
import { checkoutGraph } from '../src/planner';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

test('neither a receipt nor a fresh matching scan asserts current readiness', async () => {
  const { service, reader, votes, reads } = setup(checkoutGraph('111'));
  const first = await service.analyze(assignee, analyzeInput);
  assert.ok(first.ok && first.source === 'scan');
  const input = { ...analyzeInput, revision: first.revision, choice: 'APPROVE' };
  for (const viewer of [assignee, reporter]) {
    reads.length = 0;
    const ack = await service.cast(viewer, input);
    assert.equal(ack.status, 'saved');
    assert.equal(ack.analysis?.source, 'receipt');
    assert.equal(ack.analysis?.revision, first.revision);
    assert.equal('recordedRoundId' in ack, false);
    assert.equal(reads.length, 8);
  }
  const payload = { releaseKey: first.rootKey };
  const status = await reviewStatus(reader, assignee, payload, votes);
  assert.ok(status.ok);
  assert.equal(status.review.join, 'BOTH_APPROVE');
  assert.match(status.verdict, /observed revision/);
  for (const result of [status, await explain(reader, assignee, payload, votes),
    await inspectPlanProof(reader, assignee, payload), await planCriticalPath(reader, assignee, payload)]) {
    assert.ok(result.ok);
    assert.equal(result.revision, first.revision);
    assert.equal(result.evidenceScope, 'observed-revision');
    assert.equal(result.readyNow, null);
    assert.equal(result.readiness, 'unverified');
    assert.equal(result.deploymentAuthorized, false);
  }
});

test('a replacement round cannot supply the aggregate for a saved receipt', async () => {
  const { service, store, votes } = setup(checkoutGraph('111'));
  const first = await service.analyze(assignee, analyzeInput);
  assert.ok(first.ok);
  const review = votes.review;
  votes.review = async (snapshot, plan, enabled) => {
    store.data.clear();
    for (const viewer of [assignee, reporter]) {
      const ack = await votes.cast({ ...snapshot, ...viewer }, plan, first.revision, 'APPROVE');
      assert.equal(ack.status, 'saved');
    }
    const replacement = await review(snapshot, plan, enabled);
    assert.equal(replacement.join, 'BOTH_APPROVE');
    return replacement;
  };
  const result = await service.cast(assignee, { ...analyzeInput, revision: first.revision, choice: 'HOLD' });
  assert.equal(result.status, 'saved');
  assert.equal(result.receipt?.choice, 'HOLD');
  assert.equal(result.analysis?.source, 'receipt');
  assert.deepEqual(result.analysis?.review, { state: 'unavailable' });
});
