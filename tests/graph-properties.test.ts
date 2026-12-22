import assert from 'node:assert/strict';
import test from 'node:test';
import { criticalPath } from '../src/critical-path';
import { plan } from '../src/planner';
import type { Snapshot } from '../src/contracts';
import { assignee, mapping } from './jira-fixture';

const bit = (i: number) => 1 << i;
// Deliberately separate lexical issue order from the topological numbering.
const key = (i: number) => 'OPS-' + (1 + (5 * i) % 13);

function sample(size: number) {
  let state = 12345 + size;
  const draw = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0);
  const graphs = new Map<string, { edges: number[][]; expanded: number }>();
  for (let attempt = 0; attempt < 100 && graphs.size < 4; attempt++) {
    const edges = Array.from({ length: size }, (): number[] => []);
    for (let i = 0; i < size - 1; i++) {
      // One guaranteed later dependent makes every issue reachable from the root.
      const parent = i + 1 + draw() % (size - i - 1);
      for (let j = i + 1; j < size; j++) {
        if (j === parent || draw() % 5 === 0) edges[j].push(i);
      }
    }
    const counts: number[] = [];
    for (const deps of edges) counts.push(deps.reduce((n, j) => n + counts[j], 1));
    const expanded = counts[size - 1];
    if (expanded <= 64 && edges.every(deps => deps.length <= 8)) {
      graphs.set(JSON.stringify(edges), { edges, expanded });
    }
  }
  assert.equal(graphs.size, 4);
  return graphs.values();
}

function oracle(edges: number[][], initial: number) {
  const vertices = edges.map((_, i) => i);
  const work = vertices.slice(0, -1);
  const allWork = bit(work.length) - 1;
  const ancestors: number[] = [];
  for (const deps of edges) ancestors.push(deps.reduce((mask, j) => mask | bit(j) | ancestors[j], 0));

  // Every chain is a totally ordered subset of the reachability relation.
  // Enumerate subsets of unfinished vertices instead of walking direct paths.
  const unfinished = (bit(vertices.length) - 1) & ~initial;
  let longestChain: string[] = [];
  for (let set = unfinished; set; set = (set - 1) & unfinished) {
    const chosen = vertices.filter(i => set & bit(i));
    if (chosen.some(i => set & (bit(i) - 1) & ~ancestors[i])) continue;
    const chain = chosen.map(key);
    if (chain.length > longestChain.length ||
        (chain.length === longestChain.length && chain.join() < longestChain.join())) longestChain = chain;
  }

  // A candidate unlocks exactly those issues whose only unfinished ancestor
  // is that candidate. There is no recursive evaluation or speculative scan.
  function ranked(done: number) {
    const pending = work.filter(i => !(done & bit(i)));
    const missing = ancestors.map(mask => mask & ~done);
    return pending.filter(i => !missing[i]).map(i => ({
      i, assumeDone: key(i), reviewOpen: (done | bit(i)) === allWork,
      newlyActionable: pending.filter(j => missing[j] === bit(i)).map(key).sort(),
    })).sort((a, b) => b.newlyActionable.length - a.newlyActionable.length ||
      (a.assumeDone < b.assumeDone ? -1 : a.assumeDone > b.assumeDone ? 1 : 0));
  }
  const whatIf = ranked(initial).map(({ i, ...change }) => change);
  const clear = Object.fromEntries(work.map(i => [key(i), !((ancestors[i] | bit(i)) & ~initial)]));
  const steps = [];
  let done = initial;
  const remainingCount = work.filter(i => unfinished & bit(i)).length;
  for (let step = 1; step <= remainingCount; step++) {
    const { i, assumeDone, newlyActionable, reviewOpen } = ranked(done)[0];
    steps.push({ step, finish: assumeDone, summary: 'Task ' + i, newlyActionable, opensReview: reviewOpen });
    done |= bit(i);
  }
  const reviewOpen = initial === allWork;
  return {
    clear, whatIf, actionable: whatIf.map(item => item.assumeDone), reviewOpen,
    path: { longestChain, steps, remainingCount, observedGateOpen: reviewOpen },
  };
}

function verify(edges: number[][], expanded: number, mask: number) {
  const size = edges.length;
  const expected = oracle(edges, mask);
  const label = 'edges ' + JSON.stringify(edges) + ', Done mask ' + mask;
  const issues = edges.map((deps, i) => ({
    key: key(i), id: String(100 + i), summary: 'Task ' + i, blockers: deps.map(key),
    category: mask & bit(i) ? 'done' : 'new', status: mask & bit(i) ? 'Done' : 'Open',
    statusId: mask & bit(i) ? '2' : '1', updated: '2026-12-19T00:00:00Z',
  }));
  const reversed = issues.slice().reverse().map(issue => ({ ...issue, blockers: [...issue.blockers].reverse() }));
  let firstTrace: string[] | undefined;
  for (const order of [issues, reversed]) {
    const snapshot: Snapshot = {
      historyDigest: '0'.repeat(64),
      ...assignee, mapping, rootKey: key(size - 1), issues: order, assignee: null, reporter: null,
    };
    const original = structuredClone(snapshot);
    const baseline = plan(snapshot, { ...assignee, scenario: 'generated' });
    const saved = structuredClone(baseline);
    const { actionable, clear, whatIf, reviewOpen, checks, counts } = baseline;
    const path = criticalPath(snapshot, baseline);
    assert.deepEqual({ actionable, clear, whatIf, reviewOpen, path }, expected, label);
    assert.deepEqual(counts, { logical: 2 * expanded, physical: size, reused: 2 * expanded - size }, label);
    // Task IDs follow traversal order. Compare every logical occurrence by
    // issue, role, operation and result, including repeated ancestors.
    const trace = checks.map(({ issueKey, role, operation, value }) => {
      const gate = expected.path.remainingCount === 0;
      assert.equal(value, issueKey === snapshot.rootKey ? gate : expected.clear[issueKey], label);
      return [issueKey, role, operation, value].join();
    }).sort();
    if (firstTrace) assert.deepEqual(trace, firstTrace, label);
    firstTrace = trace;
    assert.deepEqual(snapshot, original, label);
    assert.deepEqual(baseline, saved, label);
  }
  return expected.path.remainingCount;
}

test('generated DAGs preserve readiness, ranking and critical paths across issue and edge order', t => {
  let graphs = 0, shared = 0, states = 0, steps = 0, maxLane = 0, maxBlockers = 0;
  for (let size = 5; size <= 12; size++) {
    const root = bit(size - 1);
    for (const { edges, expanded } of sample(size)) {
      graphs++;
      if (expanded > size) shared++;
      maxLane = Math.max(maxLane, expanded);
      maxBlockers = Math.max(maxBlockers, ...edges.map(deps => deps.length));
      // All open, all clear, first ancestor unfinished, and alternating statuses.
      for (const work of [0, root - 1, root - 2, (root - 1) & 0x555]) {
        for (const mask of [work, work | root]) {
          steps += verify(edges, expanded, mask);
          states++;
        }
      }
    }
  }
  assert.ok(shared > 0);
  t.diagnostic(`${graphs} DAGs (${shared} shared), ${states} states, ${steps} completions, each in two orders`);
  t.diagnostic(`Observed maxima of ${maxLane} checks per reviewer and ${maxBlockers} blockers per issue`);
});
