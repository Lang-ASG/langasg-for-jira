// Executable proof obligations. An unexpected answer (including unknown) fails
// the build. Z3 is a development dependency and never runs in a Forge handler.
import assert from 'node:assert/strict';
import { init, killThreads, type Bool as Formula, type Context } from 'z3-solver';
import { checkoutGraph, join, plan, rehearse } from '../src/planner';
import { truthTable, type Gate } from '../src/planner/gates';
import type { Choice } from '../src/contracts';

async function verify(ctx: Context<'main'>) {
  const { Bool, Solver, And, Or, Not, Xor, Implies } = ctx;
  async function check(name: string, query: Formula, expected: 'sat' | 'unsat' = 'unsat', showWitness = true) {
    const solver = new Solver();
    try {
      solver.set('timeout', 120_000);
      solver.add(query);
      const answer = await solver.check();
      if (answer === 'unknown') throw new Error(name + ' was inconclusive: ' + solver.reasonUnknown());
      const witness = answer === 'sat' && showWitness ? ' ' + solver.model().sexpr().replace(/\s+/g, ' ').trim() : '';
      assert.equal(answer, expected, name + ' returned ' + answer + witness);
      console.log(answer + '  ' + name + witness);
    } finally {
      solver.release();
    }
  }

  // All finite DAGs up to the app's issue bound admit this numbering. Pad
  // smaller ones with isolated vertices. No concrete graph or status is fixed.
  const nodes = Array.from({ length: 12 }, (_, i) => i);
  const root = nodes.length - 1;
  const done = nodes.map(i => Bool.const('done_' + i));
  const edge = nodes.map(i => nodes.map(j =>
    j < i ? Bool.const('blocks_' + j + '_' + i) : Bool.val(false)));
  const clear: Formula[] = [];
  const ready = nodes.map(i => {
    const all = And(...nodes.slice(0, i).map(j => Implies(edge[i][j], clear[j])));
    clear.push(And(done[i], all));
    return And(Not(done[i]), all);
  });

  // Independent specification: transitive closure by Warshall's algorithm.
  // A Done issue waiting on unfinished work cannot clear a downstream gate.
  const path = edge.map(row => [...row]);
  for (const k of nodes) {
    for (let i = k + 1; i <= root; i++) {
      for (let j = 0; j < k; j++) path[i][j] = Or(path[i][j], And(path[i][k], path[k][j]));
    }
  }
  const allAncestorsDone = nodes.map(i => And(...nodes.map(j => Implies(path[i][j], done[j]))));
  await check('DAG clearance differs from transitive Done (up to 12 issues)',
    Or(...nodes.map(i => Xor(clear[i], And(done[i], allAncestorsDone[i])))));
  await check('DAG actionability or release gate differs from reachability',
    Or(...nodes.map(i => {
      const relevant = i === root ? Or(...edge[i]) : path[root][i];
      return And(relevant, Xor(ready[i], And(Not(done[i]), allAncestorsDone[i])));
    })));

  // Complete exactly one visible actionable prerequisite. Independently
  // characterize the gain by looking for a *sole* unfinished ancestor.
  const work = nodes.slice(0, root);
  const finish = work.map(i => Bool.const('finish_' + i));
  const allowed = And(Or(...finish), ...work.map(i => Implies(finish[i],
    And(path[root][i], ready[i], Not(Or(...finish.slice(i + 1)))))));
  const afterClear: Formula[] = [];
  const changed: Formula[] = [];
  for (const i of nodes) {
    const nowDone = i === root ? done[i] : Or(done[i], finish[i]);
    const free = And(...nodes.slice(0, i).map(j => Implies(edge[i][j], afterClear[j])));
    afterClear.push(And(nowDone, free));
    const gain = And(Not(ready[i]), Not(nowDone), free);
    const onlyMissing = And(Not(done[i]),
      Or(...work.map(j => And(path[i][j], finish[j]))),
      ...work.map(j => Implies(path[i][j], Or(done[j], finish[j]))));
    changed.push(Xor(gain, onlyMissing), And(clear[i], Not(afterClear[i])));
  }
  await check('one actionable completion loses clearance or gives an incorrect gain', And(allowed, Or(...changed)));
  await check('one actionable completion can open review',
    And(allowed, Not(ready[root]), Not(done[root]), ...work.map(i => Implies(edge[root][i], afterClear[i]))), 'sat', false);

  // Encode the actual TypeScript truth tables as disjunctions of input rows.
  function match(inputs: Formula[], index: number) {
    return And(...inputs.map((input, j) => index & (1 << (inputs.length - 1 - j)) ? input : Not(input)));
  }
  function gate(op: Gate, inputs: Formula[]) {
    const outputs = truthTable(op, inputs.length);
    assert.equal(outputs.length, 1 << inputs.length);
    return Or(...[...outputs].flatMap((bit, i) => bit === '1' ? [match(inputs, i)] : []));
  }
  const inputs = Array.from({ length: 8 }, (_, i) => Bool.const('x' + i));
  for (let n = 0; n <= 8; n++) {
    const xs = inputs.slice(0, n);
    await check('gate mismatch at arity ' + n, Or(
      Xor(gate('allClear', xs), And(...xs)),
      Xor(gate('noOpen', xs), And(...xs)),
      Xor(gate('anyClear', xs), Or(...xs)),
    ));
  }
  await check('weaker gate passes a blocked pair',
    And(gate('anyClear', inputs.slice(0, 2)), Not(gate('allClear', inputs.slice(0, 2)))), 'sat');

  const keys = ['PAY-39', 'PAY-40', 'PAY-41'];
  const flags = keys.map(key => Bool.const('done_' + key));
  // An independent direct characterization for this diamond, in issue order.
  function diamond([a, b, c]: Formula[]) {
    return {
      actions: [Not(a), And(a, Not(b)), And(a, Not(c))],
      clear: [a, And(a, b), And(a, c)], open: And(a, b, c),
    };
  }
  const reference = diamond(flags);
  const mismatch: Formula[] = [];
  const unsoundAliases: Formula[] = [];
  for (let row = 0; row < 8; row++) {
    const graph = checkoutGraph(row.toString(2).padStart(3, '0'));
    const result = plan(graph, { installation: 'test', viewer: 'test', scenario: 'fixture' });
    const errors = [Xor(reference.open, result.reviewOpen)];
    for (const [i, key] of keys.entries()) {
      errors.push(Xor(reference.actions[i], result.actionable.includes(key)),
                  Xor(reference.clear[i], result.clear[key]));
      const change = result.whatIf.find(item => item.assumeDone === key);
      errors.push(Xor(reference.actions[i], !!change));
      if (change) {
        const after = diamond(flags.map((v, j) => i === j ? Bool.val(true) : v));
        errors.push(Xor(after.open, change.reviewOpen));
        keys.forEach((other, j) => errors.push(Xor(
          And(after.actions[j], Not(reference.actions[j])), change.newlyActionable.includes(other))));
      }
    }
    // Reconstruct each occurrence independently from its own ordered edges,
    // ignoring cache redirection. Test every chosen alias on ALL status vectors.
    const values = new Map<string, Formula>();
    let aliases = 0;
    for (const task of result.checks) {
      const deps = task.dependencies.map(id => {
        const value = values.get(id);
        assert.ok(value, 'missing data predecessor');
        return value;
      });
      assert.ok(task.controls.every(id => values.has(id)), 'missing control predecessor');
      const index = keys.indexOf(task.issueKey);
      const value = task.operation === 'clearance' ? And(flags[index], ...deps) :
        gate(task.operation as Gate, deps);
      errors.push(Xor(value, task.value), Xor(value, index < 0 ? reference.open : reference.clear[index]));
      if (task.reusedFrom) {
        const source = values.get(task.reusedFrom);
        assert.ok(source, 'reuse before completion');
        unsoundAliases.push(Xor(value, source));
        aliases++;
      }
      values.set(task.id, value);
    }
    assert.equal(values.size, 10);
    assert.equal(aliases, 6);
    mismatch.push(And(match(flags, row), Or(...errors)));
  }
  await check('checkout planner or one-step simulation disagrees with diamond semantics', Or(...mismatch));
  await check('a checkout reuse changes an occurrence value', Or(...unsoundAliases));

  const a = Bool.const('assignee_approves');
  const b = Bool.const('reporter_approves');
  const votes: Choice[] = ['HOLD', 'APPROVE'];
  const disagreements: Formula[] = [];
  const falseApprovals: Formula[] = [];
  for (const [i, first] of votes.entries()) for (const [j, second] of votes.entries()) {
    const condition = match([a, b], 2 * i + j);
    const replay = rehearse(first, second);
    const errors: Formula[] = [];
    for (const pair of [replay.safe, replay.ordinary]) {
      errors.push(Xor(a, pair[0] === 'APPROVE'), Xor(b, pair[1] === 'APPROVE'));
    }
    for (const result of [replay.join, replay.ordinaryJoin, join(first, second)]) {
      errors.push(Xor(And(a, b), result === 'BOTH_APPROVE'), Xor(Xor(a, b), result === 'SPLIT'),
        Xor(And(Not(a), Not(b)), result === 'BOTH_HOLD'));
    }
    disagreements.push(And(condition, Or(...errors)));
    falseApprovals.push(And(condition, Not(And(a, b)), replay.unsafeJoin === 'BOTH_APPROVE'));
  }
  await check('ordinary, optimized or live join loses a role or gives the wrong outcome', Or(...disagreements));
  await check('unsafe reuse falsely approves', Or(...falseApprovals), 'sat');
  await check('unsafe false approval differs from assignee Approve and reporter Hold',
    Xor(Or(...falseApprovals), And(a, Not(b))));
}

async function main() {
  const api = await init();
  try {
    console.log('Z3 ' + api.getVersionString());
    await verify(new api.Context('main'));
  } finally {
    await killThreads(api.em);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
