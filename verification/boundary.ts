// Synthetic Jira and KVS only. Drive the production scan, planner and review
// service, then send the measured states and responses to Lean.
import assert from 'node:assert/strict';
import type { Receipt } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { ballotKey, ROUND_PREFIX, type Round } from '../src/review/storage';
import { analyzeInput, assignee, reporter, setup } from '../tests/jira-fixture';

const a = 'PAY-40', b = 'PAY-41';
type State = [boolean, boolean];

async function replay(schedule: 'stable' | 'aba' | 'late') {
  const { data, reader, guarded: service, store, types } = setup(checkoutGraph('111'));
  const first = await service.analyze(assignee, analyzeInput);
  assert.ok(first.ok && first.plan.reviewOpen);
  assert.equal(first.source, 'scan');
  assert.equal(first.review.role, 'assignee');
  assert.equal(first.review.count, 0);
  assert.deepEqual(Object.fromEntries(first.issues.map(i => [i.key, i.blockers])), {
    'PAY-42': [a, b], [a]: ['PAY-39'], [b]: ['PAY-39'], 'PAY-39': [],
  });
  const ballot = { ...analyzeInput, revision: first.revision, choice: 'APPROVE' };
  const one = await service.cast(assignee, { ...ballot, confirmation: first.confirmation });
  assert.equal(one.status, 'saved');
  assert.equal(one.receipt?.choice, 'APPROVE');
  assert.equal(one.analysis?.source, 'receipt');
  assert.equal(one.analysis?.revision, ballot.revision);

  const second = await service.analyze(reporter, analyzeInput);
  assert.ok(second.ok && second.plan.reviewOpen && second.review.roundId);
  assert.equal(second.source, 'scan');
  assert.equal(second.revision, ballot.revision);
  assert.equal(second.review.role, 'reporter');
  assert.equal(second.review.count, 1);
  const roundId = second.review.roundId;
  assert.equal(one.analysis?.review.roundId, roundId);
  assert.equal(one.analysis?.review.role, 'assignee');
  const keys = [...store.data.keys()].filter(k => k.startsWith(ROUND_PREFIX + ballot.revision + ':'));
  assert.equal(keys.length, 1);
  const round = (await store.get<Round>(keys[0]))!.value;
  assert.equal(round.id, roundId);
  assert.equal(round.manifest.installation, assignee.installation);
  assert.deepEqual(round.manifest.reviewers, [assignee.viewer, reporter.viewer]);
  assert.deepEqual(round.manifest.eligible, [true, true]);
  assert.notEqual(assignee.viewer, reporter.viewer);

  // Keep the entire response for every key equal to the original fixture.
  // In ABA, individual edits are invisible to the timestamp and history reads.
  const original = structuredClone(data);
  const fields = (key: string) => data.get(key)!.fields;
  const done = (key: string) => fields(key).status.statusCategory.key === 'done';
  const state = (): State => [done(a), done(b)];
  const reopen = (key: string) => {
    fields(key).status = { id: '1', name: 'To Do', statusCategory: { key: 'new' } };
  };
  const states: State[] = [], reads: boolean[] = [], calls: string[] = [];
  const { issue, linkTypes } = reader;
  if (schedule === 'aba') reopen(b);
  reader.linkTypes = async signal => {
    calls.push('catalog');
    const response = await linkTypes(signal);
    assert.deepEqual(response, { issueLinkTypes: types });
    return response;
  };
  reader.issue = async (key, signal) => {
    signal.throwIfAborted();
    calls.push(key);
    // Capture synchronously before allowing the next concurrent read.
    const response = structuredClone(data.get(key)!);
    assert.deepEqual(response, original.get(key));
    if (key === a || key === b) {
      states.push(state());
      reads.push(response.fields.status.statusCategory.key === 'done');
      if (reads.length < 4) {
        if (schedule === 'aba') reopen(key);
        states.push(state()); // include the state between the two single-issue edits
        if (schedule === 'aba') {
          const other = key === a ? b : a;
          fields(other).status = original.get(other)!.fields.status;
        }
      }
    }
    return response;
  };

  const put = store.put.bind(store);
  const writes = store.writes;
  let readyNow: boolean | undefined;
  store.put = async (key, value, ttl, policy) => {
    assert.equal(key, ballotKey(roundId, 'reporter'));
    assert.equal(policy, 'FAIL_IF_EXISTS');
    if (schedule === 'late') {
      reopen(a);
      fields(a).updated = '2026-12-19T12:00:01.000Z';
      data.get(a)!.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '1' }] };
    }
    states.push(state());
    readyNow = !done('PAY-42') && done(a) && done(b) && done('PAY-39');
    return put(key, value, ttl, policy);
  };

  const two = await service.cast(reporter, { ...ballot, roundId, confirmation: second.confirmation });
  const pass = ['catalog', 'PAY-42', a, b, 'PAY-39'];
  assert.deepEqual(calls, [...pass, ...pass]);
  assert.equal(two.status, 'saved');
  assert.equal(two.receipt?.choice, 'APPROVE');
  assert.equal(two.analysis?.source, 'receipt');
  assert.equal(two.analysis?.revision, ballot.revision);
  assert.equal(two.analysis?.review.roundId, roundId);
  assert.equal(two.analysis?.review.role, 'reporter');
  assert.equal(two.analysis?.review.join, 'BOTH_APPROVE');
  assert.equal(store.writes, writes + 1);
  assert.deepEqual((await store.get<Round>(keys[0]))!.value, round);
  const left = await store.get<Receipt>(ballotKey(roundId, 'assignee'));
  const right = await store.get<Receipt>(ballotKey(roundId, 'reporter'));
  assert.ok(left && right && left.expiresAt > store.now() && right.expiresAt > store.now());
  const approved = left.value.choice === 'APPROVE' && right.value.choice === 'APPROVE';

  // A fresh scan sees the post-write world, independently of the receipt.
  Object.assign(reader, { issue, linkTypes });
  const next = await service.analyze(reporter, analyzeInput);
  assert.ok(next.ok);
  assert.equal(next.source, 'scan');
  assert.equal(next.plan.reviewOpen, readyNow);
  if (readyNow) {
    assert.equal(next.revision, ballot.revision);
    assert.equal(next.review.roundId, roundId);
    assert.equal(next.review.join, 'BOTH_APPROVE');
  } else {
    assert.notEqual(next.revision, ballot.revision);
    assert.equal(next.review.state, 'blocked');
    assert.equal(next.review.join, undefined);
  }
  return { states, reads, approved, readyNow };
}

async function main() {
  const stable = await replay('stable');
  const aba = await replay('aba');
  const late = await replay('late');
  console.log(JSON.stringify({ stable, aba, late }));
}
void main();
