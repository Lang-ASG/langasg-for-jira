import assert from 'node:assert/strict';
import test from 'node:test';
import { explain, inspectPlanProof, planCriticalPath, reviewStatus } from '../src/explain';
import { checkoutGraph } from '../src/planner';
import { reportRetained } from '../src/review/privacy';
import { ballotKey, WEEK } from '../src/review/storage';
import acceptance from './fixtures/LangASG-acceptance.json';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

type Site = ReturnType<typeof setup>;
const release = { releaseKey: acceptance.release };

// Actually edit the fake Jira record between scans. No simulated result is
// passed back to the planner as evidence.
function finish(site: Site, key: string) {
  const { fields } = site.data.get(key)!;
  fields.status = { id: '2', name: 'Done', statusCategory: { key: 'done' } };
  fields.updated = '2026-12-19T13:00:00.000Z';
}

test('every checkout simulation predicts a fresh Jira scan without authorizing a vote', async t => {
  let transitions = 0;
  for (const state of acceptance.states) {
    for (const prediction of state.whatIf) {
      const site = setup(checkoutGraph(state.doneBits));
      const { service, reader, votes, data, store } = site;
      const original = structuredClone(data);
      const before = await service.analyze(assignee, analyzeInput);
      const result = await explain(reader, reporter, { ...release, assumeDone: prediction.assumeDone }, votes);
      assert.ok(before.ok && result.ok && result.hypothetical);
      assert.equal(result.revision, before.revision);
      assert.deepEqual(result.review, { state: 'blocked' });
      assert.deepEqual(result.actionable, state.actionable);
      const { remainingUnfinished, ...simulated } = result.hypothetical;
      assert.deepEqual(simulated, prediction);
      const vote = { ...analyzeInput, choice: 'APPROVE', revision: result.revision };
      assert.deepEqual(await service.cast(assignee, vote), { status: 'forbidden' });
      assert.deepEqual(data, original);

      finish(site, prediction.assumeDone);
      const after = await service.analyze(assignee, analyzeInput);
      const status = await reviewStatus(reader, reporter, release, votes);
      const path = await planCriticalPath(reader, assignee, release);
      const proof = await inspectPlanProof(reader, reporter, release);
      assert.ok(after.ok && status.ok && path.ok && proof.ok);
      assert.notEqual(after.revision, before.revision);
      for (const scan of [status, path, proof]) assert.equal(scan.revision, after.revision);
      const gained = after.plan.actionable.filter(k => !state.actionable.includes(k)).sort();
      assert.deepEqual(gained, prediction.newlyActionable);
      assert.deepEqual(status.unfinishedBlockers, remainingUnfinished);
      assert.equal(path.steps.length, remainingUnfinished.length);
      assert.deepEqual(proof.counts, acceptance.expectedEvaluations);
      for (const gate of [after.plan.reviewOpen, status.reviewOpen, path.observedGateOpen]) {
        assert.equal(gate, prediction.reviewOpen);
      }
      assert.deepEqual(await service.cast(assignee, vote), { status: 'stale' });
      assert.equal(store.writes, 0);
      transitions++;
    }
  }
  assert.equal(transitions, 8);
  t.diagnostic(`${transitions} actionable transitions compared with fresh scans`);
});

async function approve(site: Site) {
  const current = await site.service.analyze(assignee, analyzeInput);
  assert.ok(current.ok && current.plan.reviewOpen);
  const request = { ...analyzeInput, revision: current.revision, choice: 'APPROVE' };
  const first = await site.service.cast(assignee, request);
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  const roundId = first.analysis.review.roundId;
  const second = await site.service.cast(reporter, { ...request, roundId });
  assert.equal(second.analysis?.review.join, 'BOTH_APPROVE');
  return { ...request, roundId };
}

const edits: [string, (site: Site) => void, string][] = [
  ['shared prerequisite reopened', site => {
    site.data.get('PAY-39')!.fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
  }, 'blocked'],
  ['root closed', site => finish(site, 'PAY-42'), 'closed'],
  ['reporter deactivated', site => { site.data.get('PAY-42')!.fields.reporter.active = false; }, 'reviewersNeeded'],
  ['reporter replaced', site => { site.data.get('PAY-42')!.fields.reporter.accountId = 'replacement'; }, 'waiting'],
  ['branch disconnected', site => { site.data.get('PAY-42')!.fields.issuelinks.pop(); }, 'waiting'],
  ['timestamp changed', site => { site.data.get('PAY-40')!.fields.updated = '2026-12-19T14:00:00Z'; }, 'waiting'],
];
for (const [label, edit, state] of edits) {
  test('a prior approval no longer applies after ' + label, async () => {
    const site = setup(checkoutGraph('111'));
    const { service, reader, votes, store } = site;
    const approved = await approve(site);
    const saved = structuredClone(store.data);
    edit(site);
    const page = await service.analyze(assignee, analyzeInput);
    const guide = await explain(reader, reporter, release, votes);
    const status = await reviewStatus(reader, assignee, release, votes);
    const proof = await inspectPlanProof(reader, assignee, release);
    assert.ok(page.ok && guide.ok && status.ok && proof.ok);
    assert.notEqual(page.revision, approved.revision);
    for (const scan of [guide, status, proof]) assert.equal(scan.revision, page.revision);
    assert.equal(page.review.state, state);
    assert.equal(page.review.roundId, undefined);
    assert.equal(page.review.own, undefined);
    assert.equal(page.review.pair, undefined);
    const progress = state === 'waiting' ? { state, count: 0 } : { state };
    assert.deepEqual(guide.review, progress);
    assert.deepEqual(status.review, progress);
    assert.deepEqual(await service.cast(assignee, approved), { status: 'stale' });
    assert.deepEqual(store.data, saved);
  });
}

test('a failed scan cannot resurrect approved evidence, and restoring access recovers the same round', async () => {
  const site = setup(checkoutGraph('111'));
  const { data, service, votes, reader, store } = site;
  const approved = await approve(site);
  const prior = structuredClone(store.data);
  const shared = data.get('PAY-39')!;
  data.delete('PAY-39');
  const reads = await Promise.all([service.analyze(assignee, analyzeInput), explain(reader, assignee, release, votes),
    reviewStatus(reader, reporter, release, votes), inspectPlanProof(reader, assignee, release),
    planCriticalPath(reader, reporter, release)]);
  for (const result of reads) {
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result).sort(), ['message', 'ok']);
    assert.doesNotMatch(JSON.stringify(result), /PAY-|APPROVE|delivery-id|outcome-id/);
  }
  assert.deepEqual(await service.cast(reporter, approved), { status: 'incomplete' });
  assert.deepEqual(store.data, prior);
  data.set('PAY-39', shared);
  const recovered = await service.analyze(reporter, analyzeInput);
  assert.ok(recovered.ok);
  assert.equal(recovered.review.roundId, approved.roundId);
  assert.equal(recovered.review.join, 'BOTH_APPROVE');
});

for (const event of ['expiry', 'account update'] as const) {
  test(event + ' clears approval without changing Jira revision or reviving stale confirmations', async () => {
    const site = setup(checkoutGraph('111'));
    const { service, reader, votes, store } = site;
    const approved = await approve(site);
    if (event === 'expiry') {
      store.time += WEEK;
      assert.ok(store.data.size > 0); // TTL deletion can lag behind logical expiry.
    } else {
      await reportRetained(store, async () => [{ accountId: assignee.viewer, status: 'updated' }], store.now);
      assert.equal(store.data.size, 0);
    }
    const status = await reviewStatus(reader, reporter, release, votes);
    assert.ok(status.ok);
    assert.equal(status.revision, approved.revision);
    assert.deepEqual(status.review, { state: 'waiting', count: 0 });
    assert.deepEqual(await service.cast(reporter, approved), { status: 'stale' });
    const fresh = await service.cast(assignee, { ...approved, roundId: undefined, choice: 'HOLD' });
    assert.ok(fresh.status === 'saved' && fresh.analysis?.review.roundId);
    const roundId = fresh.analysis.review.roundId;
    assert.notEqual(roundId, approved.roundId);
    assert.deepEqual(await service.cast(reporter, approved), { status: 'stale' });
    const complete = await service.cast(reporter, { ...approved, roundId });
    assert.equal(complete.analysis?.review.join, 'SPLIT');
    assert.deepEqual(complete.analysis?.review.pair, ['HOLD', 'APPROVE']);
  });
}

test('privacy erasure during the second vote removes the late ballot and prevents a join', async () => {
  const { reader, votes, service, store } = setup(checkoutGraph('111'));
  const view = await service.analyze(assignee, analyzeInput);
  assert.ok(view.ok);
  const input = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
  const first = await service.cast(assignee, input);
  assert.ok(first.analysis?.review.roundId);
  const roundId = first.analysis.review.roundId;
  const put = store.put.bind(store);
  // Interleave cleanup after the existing round was read and just before the
  // second slot is written. A real conditional insert can still succeed here.
  store.put = async (key, ...rest) => {
    if (key === ballotKey(roundId, 'reporter')) {
      await reportRetained(store, async () => [{ accountId: reporter.viewer, status: 'closed' }], store.now);
      assert.equal(store.data.size, 0);
    }
    await put(key, ...rest);
  };
  assert.deepEqual(await service.cast(reporter, { ...input, roundId }), { status: 'stale' });
  assert.equal(store.data.size, 0);
  const status = await reviewStatus(reader, assignee, release, votes);
  assert.ok(status.ok);
  assert.deepEqual(status.review, { state: 'waiting', count: 0 });
});
