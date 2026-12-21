import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { POLICY_VERSION } from '../src/contracts';
import type { Choice, Graph, Join, Scope, WhatIf } from '../src/contracts';
import { checkoutGraph, plan, PlanError, rehearse } from '../src/planner';
import { certificate, compile, execute } from '../src/planner/engine';
import type { Step, Task } from '../src/planner/engine';
import { truthTable } from '../src/planner/gates';

interface Fixture {
  schema: string;
  release: string;
  blockers: Record<string, string[]>;
  doneBitOrder: string[];
  expectedEvaluations: { logical: number; physical: number; reused: number };
  states: { doneBits: string; actionable: string[]; reviewOpen: boolean; whatIf: WhatIf[] }[];
  ballots: {
    assignee: Choice; reporter: Choice; safe: Choice[]; join: Join;
    unsafeReplay: Choice[]; unsafeJoin: Join;
  }[];
  truthTables: { arity: number; allClear: string; noOpen: string; anyClear: string }[];
}
const fixture: Fixture = JSON.parse(readFileSync('tests/fixtures/LangASG-acceptance.json', 'utf8'));
const scope: Scope = { installation: 'site', viewer: 'viewer', scenario: 'actual' };
const logical = (trace: Step[]) => trace.map(({ reusedFrom, evidence, ...task }) => task);

test('the bundled example matches the supplied JSON graph and all expected cases are present', () => {
  assert.equal(fixture.schema, POLICY_VERSION);
  const graph = checkoutGraph();
  assert.equal(graph.rootKey, fixture.release);
  assert.deepEqual(Object.fromEntries(graph.issues.map(i => [i.key, i.blockers])), fixture.blockers);
  assert.deepEqual(graph.issues.slice(0, 3).map(i => i.key), fixture.doneBitOrder);
  assert.deepEqual(fixture.states.map(s => s.doneBits), Array.from({ length: 8 }, (_, i) => i.toString(2).padStart(3, '0')));
  assert.equal(new Set(fixture.ballots.map(b => b.assignee + b.reporter)).size, 4);
  assert.deepEqual(fixture.truthTables.map(t => t.arity), [1, 2, 3, 4]);
});

for (const { doneBits, actionable, reviewOpen, whatIf } of fixture.states) {
  test('acceptance ' + doneBits + ' — readiness, every what-if, counts and ordinary DAG equivalence', () => {
    const graph = checkoutGraph(doneBits);
    const before = structuredClone(graph);
    const result = plan(graph, scope);
    assert.deepEqual(graph, before, 'simulations must preserve the live snapshot');
    assert.deepEqual(result.actionable, actionable);
    assert.equal(result.reviewOpen, reviewOpen);
    assert.deepEqual(result.whatIf, whatIf);
    assert.deepEqual(result.counts, fixture.expectedEvaluations);
    assert.equal(result.checks.filter(t => t.issueKey === 'PAY-39').length, 4);
    const tasks = compile(graph);
    for (const ballots of fixture.ballots) {
      const ordinary = execute(tasks, scope, { ballots, certify: () => false });
      const safe = execute(tasks, scope, { ballots });
      assert.deepEqual(logical(safe), logical(ordinary));
      assert.equal(ordinary.filter(t => t.reusedFrom).length, 0);
      assert.equal(safe.filter(t => t.reusedFrom).length, 6);
      assert.equal(safe.filter(t => t.effect === 'pure' && !t.reusedFrom).length, 4);
      const effects = safe.filter(t => t.effect !== 'pure');
      assert.deepEqual(effects.map(t => t.id), ['A-review', 'B-review', 'join']);
      assert.ok(effects.every(t => !t.reusedFrom));
      assert.deepEqual(effects.map(t => t.value), reviewOpen ? [...ballots.safe, ballots.join] : [null, null, null]);
    }
  });
}

for (const row of fixture.truthTables) {
  test('acceptance truth tables, arity ' + row.arity, () => {
    for (const operation of ['allClear', 'noOpen', 'anyClear'] as const) {
      assert.equal(truthTable(operation, row.arity), row[operation]);
    }
  });
}

test('acceptance rehearsal — ordinary and optimized preserve both disagreements, unsafe replay erases both', () => {
  let erased = 0;
  for (const row of fixture.ballots) {
    const result = rehearse(row.assignee, row.reporter);
    assert.deepEqual(result, {
      ordinary: row.safe, ordinaryJoin: row.join, safe: row.safe, join: row.join,
      unsafeReplay: row.unsafeReplay, unsafeJoin: row.unsafeJoin,
    });
    if (result.join === 'SPLIT' && result.unsafeJoin !== 'SPLIT') erased++;
  }
  assert.equal(erased, 2);
});

test('every alias waits for its own control and data predecessors even if already cached', () => {
  const tasks = compile(checkoutGraph()).reverse();
  const alias = tasks.find(t => t.id === 'A03')!;
  alias.controls = ['B02'];
  const trace = execute(tasks, scope);
  assert.deepEqual(trace.slice(0, 5).map(t => t.id), ['A01', 'A02', 'B01', 'B02', 'A03']);
  assert.equal(trace[4]!.reusedFrom, 'A01');
  assert.deepEqual(trace.find(t => t.id === 'A04')!.inputs.map(i => i.id), ['A03']);
  const seen = new Set<string>();
  for (const task of trace) {
    for (const id of [...task.controls, ...task.inputs.map(i => i.id)]) assert.ok(seen.has(id));
    if (task.reusedFrom) assert.ok(seen.has(task.reusedFrom));
    seen.add(task.id);
  }
  assert.deepEqual(logical(trace), logical(execute(tasks, scope, { certify: () => false })));
});

test('only exact scoped facts, bindings and full truth tables allow a hit', () => {
  const tasks = compile(checkoutGraph('111')).filter(t => t.operation !== 'join' && t.operation !== 'review');
  const leaf = tasks[0]!;
  const key = certificate(leaf, [], scope)!.key;
  for (const field of ['installation', 'viewer', 'scenario']) {
    assert.notEqual(certificate(leaf, [], { ...scope, [field]: 'different' })!.key, key);
  }
  for (const field of ['id', 'statusId', 'category']) {
    const other = { ...leaf, issue: { ...leaf.issue, [field]: 'different' } };
    assert.notEqual(certificate(other, [], scope)!.key, key);
  }
  const b = tasks.find(t => t.operation === 'noOpen')!;
  const run = () => execute(tasks, scope).find(t => t.id === b.id)!;
  assert.equal(run().reusedFrom, 'A05');
  assert.match(run().evidence, /0001/);
  assert.ok(!JSON.stringify(plan(checkoutGraph(), { ...scope, viewer: 'private-account-id' })).includes('private-account-id'));
  assert.notEqual(certificate(b, [true, false], scope)!.key, certificate(b, [false, true], scope)!.key);
  b.inputs.reverse();
  assert.equal(run().reusedFrom, undefined, 'same values with reversed issue bindings');
  b.inputs.reverse();
  b.operation = 'anyClear';
  assert.equal(run().value, true, 'OR and AND happen to agree on this evaluation');
  assert.match(run().evidence, /0111/);
  assert.equal(run().reusedFrom, undefined);
});

test('the host assigns effects, rejects unknown instructions and allows independent execution without proof', () => {
  const tasks = compile(checkoutGraph('111'));
  const ordinary = execute(tasks, scope, { certify: () => false });
  const partial = execute(tasks, scope, { certify: op => op === 'clearance' });
  assert.deepEqual(logical(ordinary), logical(partial));
  assert.equal(partial.filter(t => t.reusedFrom).length, 5);
  const slot = tasks.find(t => t.operation === 'review')!;
  Object.assign(slot, { effect: 'pure', resultType: 'boolean' });
  assert.equal(execute(tasks, scope).find(t => t.id === slot.id)!.effect, 'review');
  slot.operation = 'unknown' as Task['operation'];
  assert.throws(() => execute(tasks, scope), /Unsupported operation/);
  const malformed = compile(checkoutGraph());
  malformed[1]!.inputs[0]!.type = 'ballot';
  assert.throws(() => execute(malformed, scope), /typed input/);
  malformed[1]!.inputs[0]!.type = 'boolean';
  malformed[0]!.controls = [malformed[1]!.id];
  assert.throws(() => execute(malformed, scope), /cycle/);
});

const key = (i: number) => 'OPS-' + (i + 1);
function graphOf(blockers: number[][], doneMask = 0): Graph {
  return {
    rootKey: key(blockers.length - 1),
    issues: blockers.map((ids, i) => {
      const done = Boolean(doneMask & (1 << i));
      return {
        id: String(i + 1), key: key(i), blockers: ids.map(key), summary: 'Task ' + i,
        statusId: done ? '2' : '1', category: done ? 'done' : 'new', status: done ? 'Done' : 'Open',
        updated: '2026-12-01T00:00:00.000Z',
      };
    }),
  };
}

test('rank by distinct newly actionable tasks, tie-break by key and exclude existing work', () => {
  const graph = graphOf([[], [], [], [1], [1], [0], [2], [3, 4, 5, 6]]);
  graph.issues.reverse();
  const result = plan(graph, scope);
  assert.deepEqual(result.actionable, ['OPS-2', 'OPS-1', 'OPS-3']);
  assert.deepEqual(result.whatIf.map(w => w.newlyActionable), [['OPS-4', 'OPS-5'], ['OPS-6'], ['OPS-7']]);
  const converge = graphOf([[], [0], [0], [1, 2], [3]], 0b0110);
  assert.deepEqual(plan(converge, scope).whatIf[0]!.newlyActionable, ['OPS-4']);
});

test('closed releases and zero visible blockers never enable review', () => {
  for (const graph of [graphOf([[], [0]], 3), graphOf([[]])]) {
    assert.equal(plan(graph, scope).reviewOpen, false);
    const trace = execute(compile(graph), scope, { ballots: { assignee: 'APPROVE', reporter: 'APPROVE' } });
    assert.ok(trace.filter(t => t.effect !== 'pure').every(t => t.value === null));
  }
});

test('fail closed on cycles, unknown issues, missing status, duplicate identities and disconnected input', () => {
  const matches = (code: string) => (error: unknown) => error instanceof PlanError && error.code === code;
  assert.throws(() => plan(graphOf([[1], [0]]), scope), matches('CYCLE'));
  assert.throws(() => plan(graphOf([[2], [0]]), scope), matches('GRAPH'));
  assert.throws(() => plan(graphOf([[], []]), scope), matches('GRAPH'));
  const graph = checkoutGraph();
  graph.issues[0]!.category = '';
  assert.throws(() => plan(graph, scope), /Missing clearance/);
  graph.issues[0]!.category = 'done';
  graph.issues[0]!.id = graph.issues[1]!.id;
  assert.throws(() => plan(graph, scope), /ambiguous/);
});

test('cap issue count, fan-in and full lane size including gate before reuse', () => {
  const chain = Array.from({ length: 12 }, (_, i) => i > 0 ? [i - 1] : []);
  assert.equal(plan(graphOf(chain), scope).counts.logical, 24);
  assert.throws(() => plan(graphOf([...chain, [11]]), scope), /Issue limit/);
  const fanIn8 = plan(graphOf([[], [], [], [], [], [], [], [], [0, 1, 2, 3, 4, 5, 6, 7]]), scope);
  assert.equal(fanIn8.actionable.length, 8);
  assert.deepEqual(fanIn8.counts, { logical: 18, physical: 9, reused: 9 });
  assert.throws(() => plan(graphOf([[], [], [], [], [], [], [], [], [], [0, 1, 2, 3, 4, 5, 6, 7, 8]]), scope), /Immediate blocker/);
  assert.equal(truthTable('allClear', 8), '0'.repeat(255) + '1');
  assert.equal(truthTable('noOpen', 8), '0'.repeat(255) + '1');
  assert.equal(truthTable('anyClear', 8), '0' + '1'.repeat(255));
  assert.throws(() => truthTable('allClear', 9), /zero and eight/);
  // Expanded sizes are 1, 2, 4, 8, 16, 31 and 60. The gate adds one more.
  const shared = [[], [0], [0, 1], [0, 1, 2], [0, 1, 2, 3], [1, 2, 3, 4], [2, 3, 4, 5]];
  assert.deepEqual(plan(graphOf([...shared, [0, 1, 6]]), scope).counts, { logical: 128, physical: 8, reused: 120 });
  assert.throws(() => plan(graphOf([...shared, [2, 6]]), scope),
    (error: unknown) => error instanceof PlanError && error.code === 'EXPANSION');
});

test('independent reachability oracle over all 25 rooted topological DAGs and 182 assignments', () => {
  let graphs = 0;
  let assignments = 0;
  for (let n = 2; n <= 4; n++) {
    const candidates: [number, number][] = [];
    for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) candidates.push([i, j]);
    for (let mask = 0; mask < (1 << candidates.length); mask++) {
      const blockers = Array.from({ length: n }, (): number[] => []);
      candidates.forEach(([from, to], i) => {
        if (mask & (1 << i)) blockers[from]!.push(to);
      });
      // Iterative transitive closure, independent of the planner's recursive expansion.
      const ancestors = blockers.map(list => new Set(list));
      for (let k = 0; k < n; k++) {
        for (const from of ancestors) if (from.has(k)) for (const to of ancestors[k]!) from.add(to);
      }
      if (ancestors[n - 1]!.size !== n - 1) continue;
      graphs++;
      for (let done = 0; done < (1 << (n - 1)); done++) {
        assignments++;
        const finished = (i: number) => Boolean(done & (1 << i));
        const ready = (i: number) => [...ancestors[i]!].every(finished);
        const result = plan(graphOf(blockers, done), scope);
        const actionable = [];
        for (let i = 0; i < n - 1; i++) {
          assert.equal(result.clear[key(i)], finished(i) && ready(i));
          if (!finished(i) && ready(i)) actionable.push(key(i));
        }
        assert.deepEqual(result.actionable.sort(), actionable);
        assert.equal(result.reviewOpen, ready(n - 1));
      }
    }
  }
  assert.deepEqual({ graphs, assignments }, { graphs: 25, assignments: 182 });
});
