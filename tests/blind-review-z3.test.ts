import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { init, killThreads } from 'z3-solver';
import type { Choice } from '../src/contracts';
import { explain, inspectPlanProof, planCriticalPath, reviewStatus } from '../src/explain';
import { checkoutGraph } from '../src/planner';
import acceptance from './fixtures/LangASG-acceptance.json';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

const users = [assignee, reporter, { ...assignee, viewer: 'observer' }];
const input = { releaseKey: acceptance.release };
type Vote = Choice | null;
const options: Vote[] = [null, 'HOLD', 'APPROVE'];

// Intern the full observable values by exact equality. Two outputs that differ in
// a message or an extra field must remain distinguishable to the solver.
function observations() {
  const values = new Map<string, number>();
  return (value: unknown) => {
    const key = JSON.stringify(value);
    if (!values.has(key)) values.set(key, values.size);
    return values.get(key)!;
  };
}

async function collect() {
  const visible = observations();
  const rows = [];
  for (const a of options) for (const b of options) {
    const pair = [a, b];
    const filled = [0, 1].filter(i => pair[i] !== null);
    const joined = acceptance.ballots.find(row => row.assignee === a && row.reporter === b);
    for (const order of filled.length === 2 ? [[0, 1], [1, 0]] : [filled]) {
      const { service, votes, reader, store } = setup(checkoutGraph('111'));
      const initial = await service.analyze(assignee, analyzeInput);
      assert.ok(initial.ok);
      let roundId: string | undefined;
      for (const i of order) {
        const saved = await service.cast(users[i], {
          ...analyzeInput, revision: initial.revision, choice: pair[i], roundId,
        });
        assert.equal(saved.status, 'saved');
        assert.ok(saved.analysis?.review.roundId);
        roundId = saved.analysis.review.roundId;
        store.time += 1000;
      }
      const before = structuredClone(store.data);
      for (const [viewer, user] of users.entries()) {
        const page = await service.analyze(user, analyzeInput);
        assert.ok(page.ok);
        assert.equal(page.review.own?.choice, pair[viewer] ?? undefined);
        assert.deepEqual(page.review.pair, joined?.safe);
        assert.equal(page.review.join, joined?.join);

        const scans = await Promise.all([explain(reader, user, input, votes), reviewStatus(reader, user, input, votes),
          planCriticalPath(reader, user, input), inspectPlanProof(reader, user, input)]);
        const payloads = scans.map((scan, index) => {
          assert.ok(scan.ok);
          assert.equal(scan.revision, initial.revision);
          const { scannedAt, ...stable } = scan;
          assert.equal(new Date(scannedAt).toISOString(), scannedAt);
          if (index < 2) {
            assert.ok('review' in scan);
            assert.deepEqual(scan.review, joined
              ? { state: 'complete', count: 2, join: joined.join }
              : { state: 'waiting', count: filled.length });
            // Verify the complete projection before abstracting the two clock
            // readings and the independent random UUID across histories.
            const { review, reviewEvidence, reviewObservedAt, reviewStatement, scannedAt, ...rest } = scan;
            assert.equal(new Date(reviewObservedAt!).toISOString(), reviewObservedAt);
            assert.equal(reviewStatement, `Observed ${review!.join ?? review!.state} for ${scan.releaseKey} on visible revision ${scan.revision} ` +
              `(Jira scan ${scannedAt}, review read ${reviewObservedAt}). Current readiness is unverified. No deployment is authorized.`);
            assert.equal(reviewEvidence, createHash('sha256').update(JSON.stringify([
              'langasg/aggregate/v1', initial.revision, roundId ?? null, review,
            ])).digest('hex'));
            return { ...rest, review };
          } else assert.ok(!('review' in scan));
          return stable;
        });
        rows.push({ a: options.indexOf(a), b: options.indexOf(b), viewer,
          output: visible(payloads), receipt: options.indexOf(page.review.own?.choice ?? null) });
      }
      assert.deepEqual(store.data, before);
    }
  }
  return rows;
}

test('Z3 compares full tool responses across ballot values, arrival orders and viewers', async t => {
  const rows = await collect();
  assert.equal(rows.length, 39); // 1 empty + 4 single + 8 ordered double histories, three viewers each
  const api = await init();
  const { Int, Solver, And, Or, If, Xor } = new api.Context('main');
  const solver = new Solver();
  try {
    solver.set('timeout', 15_000);
    function select(side: string) {
      const [a, b, viewer, output, receipt] = ['a', 'b', 'viewer', 'output', 'receipt'].map(k => Int.const(side + k));
      solver.add(Or(...rows.map(r => And(a.eq(r.a), b.eq(r.b), viewer.eq(r.viewer),
        output.eq(r.output), receipt.eq(r.receipt)))));
      const count = If(a.eq(0), 0, 1).add(If(b.eq(0), 0, 1));
      // Only when both have voted, the number of approvals determines the public join.
      const approvals = If(count.eq(2), If(a.eq(2), 1, 0).add(If(b.eq(2), 1, 0)), 0);
      return { count, approvals, viewer, output, receipt };
    }
    const x = select('left');
    const y = select('right');
    const sameAggregate = And(x.count.eq(y.count), x.approvals.eq(y.approvals));
    solver.push();
    solver.add(Xor(sameAggregate, x.output.eq(y.output)));
    const mismatch = await solver.check();
    assert.equal(mismatch, 'unsat', mismatch === 'sat' ? solver.model().sexpr() : 'inconclusive visibility check');
    solver.pop();
    // Positive control: returning the page's private receipt would reveal a pending choice.
    solver.add(sameAggregate, x.count.eq(1), x.viewer.eq(y.viewer), x.receipt.gt(0), y.receipt.gt(0), x.receipt.neq(y.receipt));
    const leak = await solver.check();
    assert.equal(leak, 'sat');
    t.diagnostic(`Z3 blind review mismatch ${mismatch} over ${rows.length ** 2} observation pairs, private receipt control ${leak}`);
  } finally {
    solver.release();
    await killThreads(api.em);
  }
});
