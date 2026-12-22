import assert from 'node:assert/strict';
import test from 'node:test';
import { init, killThreads, type Arith, type Bool as Formula } from 'z3-solver';
import { criticalPath } from '../src/critical-path';
import { plan } from '../src/planner';
import { assignee, mapping } from './jira-fixture';

// The last issue is the open release. Feed direct edges to TypeScript and
// independently supply all prerequisite paths (without the root) to Z3.
const cases = [
  { keys: ['PAY-39', 'PAY-40', 'PAY-41', 'PAY-42'],
    edges: [[], [0], [0], [1, 2]], paths: [[0, 1], [0, 2]] },
  { keys: ['CRM-2', 'CRM-3', 'CRM-4', 'CRM-5', 'CRM-6', 'CRM-7', 'CRM-1'],
    edges: [[3], [4], [4], [5], [], [], [2, 1, 0]], paths: [[5, 3, 0], [4, 1], [4, 2]] },
];

test('Z3 critical path — no mismatch on 8 diamond and 64 branching states, key-only policy has a witness', async t => {
  const api = await init();
  const { Bool, Int, Solver, If, Sum, Or, And, Not, Xor, Implies } = new api.Context('main');
  const solver = new Solver();
  try {
    const errors: Formula[] = [];
    const keyOnlyLoses: Formula[] = [];
    let completions = 0;
    for (const { keys, edges, paths } of cases) {
      const rootKey = keys.at(-1)!;
      const work = keys.slice(0, -1);
      assert.deepEqual(work, [...work].sort());
      const n = work.length;
      const initial = work.map(key => Bool.const(key + '_done'));
      const ancestors = work.map((_, i) => paths.filter(p => p.includes(i)).flatMap(p => p.slice(0, p.indexOf(i))));
      const ready = (done: Formula[]) => ancestors.map((deps, i) => And(Not(done[i]), ...deps.map(j => done[j])));

      // Positive base-(n+1) digits rank longer chains first, then smaller
      // keys first. Skipping a Done node preserves its earlier ancestors.
      const ranks = paths.map(path => path.reduce<Arith>((rank, i) =>
        If(initial[i], rank, rank.mul(n + 1).add(n - i)), Int.val(0)));
      const rows = Array.from({ length: 1 << n }, (_, mask) => {
        const bit = (i: number) => Boolean(mask & (1 << i));
        const when = And(...initial.map((flag, i) => bit(i) ? flag : Not(flag)));
        const issues = keys.map((key, i) => ({
          id: String(i + 1), key, summary: key, blockers: edges[i].map(j => keys[j]),
          category: bit(i) ? 'done' : 'new', statusId: bit(i) ? '2' : '1',
          status: bit(i) ? 'Done' : 'Open', updated: '2026-12-19T00:00:00Z',
        }));
        const snapshot = { ...assignee, historyDigest: '0'.repeat(64), rootKey, issues, mapping, assignee: null, reporter: null };
        const result = criticalPath(snapshot, plan(snapshot, { ...assignee, scenario: 'z3' }));
        const { longestChain, remainingCount, steps } = result;
        assert.equal(remainingCount, work.filter((_, i) => !bit(i)).length);
        assert.equal(steps.length, remainingCount);
        completions += steps.length;
        steps.forEach(({ step, newlyActionable }, i) => {
          assert.equal(step, i + 1);
          assert.deepEqual(newlyActionable, work.filter(key => newlyActionable.includes(key)));
        });
        assert.equal(longestChain.at(-1), rootKey);
        const score = longestChain.slice(0, -1).reduce((rank, key) => {
          assert.ok(work.includes(key));
          return rank * (n + 1) + n - work.indexOf(key);
        }, 0);
        errors.push(And(when, Or(And(...ranks.map(r => r.neq(score))), ...ranks.map(r => r.gt(score)))));
        return { when, result };
      });
      const emits = (p: (result: ReturnType<typeof criticalPath>) => boolean) =>
        Or(...rows.filter(row => p(row.result)).map(row => row.when));

      let done = initial;
      errors.push(Xor(And(...done), emits(result => result.observedGateOpen)));
      for (let step = 0; step < n; step++) {
        const before = ready(done);
        const picked = work.map(key => emits(r => r.steps[step]?.finish === key));
        const gains = work.map((_, i) => {
          const after = ready(done.map((d, j) => j === i ? Bool.val(true) : d));
          return Sum(Int.val(0), ...after.map((a, j) => If(And(a, Not(before[j])), 1, 0)));
        });
        const next = done.map((d, i) => Or(d, picked[i]));
        const after = ready(next);
        for (const [i, key] of work.entries()) {
          // An earlier key wins a tie, so beat every earlier candidate strictly.
          const best = And(before[i], ...before.map((other, j) =>
            Implies(other, j < i ? gains[i].gt(gains[j]) : gains[i].ge(gains[j]))));
          errors.push(Xor(picked[i], best),
            Xor(And(after[i], Not(before[i])), emits(r => !!r.steps[step]?.newlyActionable.includes(key))));
          keyOnlyLoses.push(And(before[i], Not(Or(...before.slice(0, i))), Not(best)));
        }
        errors.push(Xor(And(Or(...picked), ...next), emits(r => !!r.steps[step]?.opensReview)));
        done = next;
      }
    }
    solver.set('timeout', 15_000);
    solver.add(Or(...errors));
    const mismatch = await solver.check();
    assert.equal(mismatch, 'unsat', mismatch === 'sat' ? solver.model().sexpr() : 'critical path mismatch check');
    solver.reset();
    solver.add(Or(...keyOnlyLoses));
    const witness = await solver.check();
    assert.equal(witness, 'sat', 'always taking the smallest ready key can forgo a larger gain');
    t.diagnostic(`Z3 critical path mismatch ${mismatch} across ${completions} completions, key-only control ${witness}`);
  } finally {
    solver.release();
    await killThreads(api.em);
  }
});
