// Emit closed equalities for Lean to check by reduction. The right sides
// come from actual resolver, storage and tool observations, never the model.
import assert from 'node:assert/strict';
import type { Choice, Join, Review } from '../../src/contracts';
import { explain, reviewStatus } from '../../src/explain';
import { checkoutGraph } from '../../src/planner';
import { ballotKey, ROUND_PREFIX, WEEK, type Round } from '../../src/review/storage';
import { setup, analyzeInput, assignee, reporter } from '../../tests/jira-fixture';

const users = [assignee, reporter, { ...assignee, viewer: 'observer' }, undefined];
const ids = ['some 10', 'some 20', 'some 30', 'none'];
const roles = ['assignee', 'reporter', undefined];
const options = [undefined, 'HOLD', 'APPROVE'] as const;
const symbol = { HOLD: '.hold', APPROVE: '.approve' };
const outcomes = { BOTH_APPROVE: '.bothApprove', BOTH_HOLD: '.bothHold', SPLIT: '.split' };
const opt = (x?: Choice) => x === undefined ? 'none' : 'some ' + symbol[x];
const board = (a?: Choice, b?: Choice) => '⟨' + opt(a) + ', ' + opt(b) + '⟩';
type Site = ReturnType<typeof setup>;

function stored({ store }: Site) {
  const rounds = [...store.data].filter(([k]) => k.startsWith(ROUND_PREFIX));
  assert.ok(rounds.length <= 1);
  const id = (rounds[0]?.[1].value as Round | undefined)?.id;
  const read = (role: 'assignee' | 'reporter') => {
    const entry = id && store.data.get(ballotKey(id, role));
    if (!entry) return;
    const choice = (entry.value as { choice: Choice }).choice;
    assert.ok(choice === 'APPROVE' || choice === 'HOLD');
    return choice;
  };
  const a = read('assignee'), b = read('reporter');
  assert.equal(store.data.size, Number(!!id) + Number(!!a) + Number(!!b));
  return board(a, b);
}

function aggregate({ state, count, join }: Pick<Review, 'state' | 'count' | 'join'>) {
  assert.ok(count === 0 || count === 1 || count === 2);
  assert.equal(state, count === 2 ? 'complete' : 'waiting');
  const result = join === undefined ? 'none' : 'some ' + outcomes[join as Join];
  return '(' + count + ', ' + result + ')';
}
const equations: string[] = [];
function emit(kind: string, lhs: string, rhs: string) {
  equations.push('example : ' + lhs + ' = ' + rhs + ' := by rfl -- ' + kind);
}

async function gates() {
  // Independent bits exercise the entire product, including redundant gates.
  for (let bits = 0; bits < 128; ++bits) {
    const [enabled, rootOpen, links, clear, activeA, activeB, distinct] =
      Array.from({ length: 7 }, (_, i) => Boolean(bits & (1 << i)));
    for (let user = 0; user < 4; ++user) {
      const site = setup(checkoutGraph(clear ? '111' : '011'), enabled);
      const fields = site.data.get(analyzeInput.rootKey)!.fields;
      if (!links) fields.issuelinks = [];
      if (!rootOpen) fields.status.statusCategory.key = 'done';
      if (!distinct) fields.reporter.accountId = fields.assignee.accountId;
      fields.assignee.active = activeA;
      fields.reporter.active = activeB;
      const first = await site.service.analyze(assignee, analyzeInput);
      assert.ok(first.ok);
      const result = await site.service.cast(users[user], {
        ...analyzeInput, revision: first.revision, choice: 'HOLD', role: 'reporter',
      });
      if (result.status !== 'saved') assert.equal(site.store.writes, 0);
      const context = [1, 2, 3, 10, distinct ? 20 : 10, activeA, activeB, rootOpen, links, clear].join(', ');
      const q = '⟨1, 2, 3, none, ' + ids[user] + ', ' + enabled + ', true, .hold⟩';
      emit('gate', 'cast ⟨' + context + '⟩ empty ' + q, '(' + stored(site) + ', .' + result.status + ')');
    }
  }
}

async function transitions(a?: Choice, b?: Choice) {
  const site = setup(checkoutGraph('111'));
  const { service, reader, votes, store } = site;
  const scan = await service.analyze(assignee, analyzeInput);
  assert.ok(scan.ok);
  const base = { ...analyzeInput, revision: scan.revision };
  // Establish the empty active board too, via a lost first insert.
  if (!a && !b) {
    const put = store.put.bind(store);
    store.put = async (key, ...args) => {
      if (key.startsWith('vote:')) throw new Error('uncommitted vote');
      await put(key, ...args);
    };
    assert.equal((await service.cast(assignee, { ...base, choice: 'HOLD' })).status, 'incomplete');
    store.put = put;
  }
  for (const [user, choice] of [a, b].entries()) {
    if (choice) assert.equal((await service.cast(users[user], { ...base, choice })).status, 'saved');
  }
  const before = structuredClone(store.data);
  const round = (await store.rounds()).keys[0];
  const { id, deadline } = store.data.get(round)!.value as Round;
  assert.equal(deadline, store.now() + WEEK);
  const s = board(a, b);
  assert.equal(stored(site), s);
  for (let user = 0; user < 3; ++user) {
    const caller = users[user];
    const input = { releaseKey: base.rootKey };
    const view = await service.analyze(caller, analyzeInput);
    assert.ok(view.ok);
    const v = view.review;
    const role = roles[user];
    assert.equal(v.role, role);
    assert.equal(v.roundId, id);
    assert.equal(v.expiresAt, new Date(deadline).toISOString());
    const ordered = v.pair ? 'some (' + symbol[v.pair[0]] + ', ' + symbol[v.pair[1]] + ')' : 'none';
    const viewer = role ? '(some .' + role + ')' : 'none';
    emit('page', 'page ' + s + ' ' + viewer, '(' + aggregate(v) + ', ' + opt(v.own?.choice) + ', ' + ordered + ')');
    for (const action of [explain, reviewStatus]) {
      const result = await action(reader, caller, input, votes);
      assert.ok(result.ok && result.review);
      assert.deepEqual(Object.keys(result.review).sort(), result.review.join
        ? ['count', 'join', 'state'] : ['count', 'state']);
      emit(action === explain ? 'explain' : 'reviewStatus', 'tool ' + s + ' ' + viewer, aggregate(result.review));
    }
    assert.deepEqual(store.data, before);
    for (const choice of ['APPROVE', 'HOLD'] as const) {
      for (const mode of ['initial', 'confirmed', 'staleId', 'staleRevision']) {
        const roundId = mode === 'initial' ? undefined : mode === 'staleId' ? 'other' : id;
        const revision = mode === 'staleRevision' ? 'old' : base.revision;
        const result = await service.cast(caller, { ...base, revision, choice, roundId });
        const q = [1, mode === 'staleRevision' ? 4 : 2, 3,
          !roundId ? 'none' : roundId === id ? 'some 3' : 'some 5',
          ids[user], true, true, symbol[choice]].join(', ');
        if (result.status !== 'saved') assert.deepEqual(store.data, before);
        assert.equal(result.receipt?.choice, ['saved', 'alreadyRecorded'].includes(result.status) ? choice : undefined);
        emit('transition', 'cast ready ' + s + ' ⟨' + q + '⟩', '(' + stored(site) + ', .' + result.status + ')');
        store.data = structuredClone(before);
      }
    }
  }
}

async function main() {
  await gates();
  for (const a of options) for (const b of options) await transitions(a, b);
  console.log('open Voting\n' + equations.join('\n'));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
