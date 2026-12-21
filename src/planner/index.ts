import type { Check, Choice, Graph, Plan, Rehearsal, Scope } from '../contracts';
import { compile, execute, isChoice, join } from './engine';

export { join };
export { PlanError } from './engine';

function evaluate(graph: Graph, scope: Scope) {
  const trace = execute(compile(graph), scope);
  const checks: Check[] = [];
  const clear: Record<string, boolean> = {};
  for (const step of trace) {
    if (step.effect !== 'pure' || typeof step.value !== 'boolean' || !step.role) continue;
    if (step.operation === 'clearance') clear[step.issue.key] = step.value;
    checks.push({
      id: step.id, operation: step.operation, role: step.role, issueKey: step.issue.key,
      dependencies: step.inputs.map(input => input.id), controls: step.controls, value: step.value,
      ...(step.reusedFrom && { reusedFrom: step.reusedFrom }), evidence: step.evidence,
    });
  }
  const root = graph.issues.find(issue => issue.key === graph.rootKey)!;
  const releaseReady = checks.filter(check => check.operation !== 'clearance').every(check => check.value);
  const reviewOpen = root.category !== 'done' && root.blockers.length > 0 && releaseReady;
  const actionable = graph.issues
    .filter(issue => issue !== root && issue.category !== 'done' && issue.blockers.every(key => clear[key]))
    .map(issue => issue.key)
    .sort();
  return { checks, clear, reviewOpen, actionable };
}

export function plan(graph: Graph, scope: Scope): Plan {
  const { checks, clear, reviewOpen, actionable } = evaluate(graph, scope);
  const logical = checks.length;
  const reused = checks.filter(check => check.reusedFrom).length;
  const whatIf = actionable.map(assumeDone => {
    const issues = graph.issues.map(issue => issue.key === assumeDone
      ? { ...issue, category: 'done', statusId: 'hypothetical', status: 'Done' }
      : issue);
    const next = evaluate({ rootKey: graph.rootKey, issues }, {
      ...scope, scenario: JSON.stringify([scope.scenario, 'assumeDone', assumeDone]),
    });
    const newlyActionable = next.actionable.filter(key => !actionable.includes(key));
    return { assumeDone, newlyActionable, reviewOpen: next.reviewOpen };
  });
  // Stable sort preserves ascending issue key order within each gain.
  whatIf.sort((a, b) => b.newlyActionable.length - a.newlyActionable.length);
  return {
    actionable: whatIf.map(item => item.assumeDone), clear, reviewOpen, whatIf, checks,
    counts: { logical, physical: logical - reused, reused },
  };
}

export function checkoutGraph(doneBits = '000'): Graph {
  if (!/^[01]{3}$/.test(doneBits)) throw new Error('Expected three Done bits');
  const blockers = [[], ['PAY-39'], ['PAY-39'], ['PAY-40', 'PAY-41']];
  const summaries = ['Test migration', 'Deploy API', 'Switch web', 'Release check'];
  return {
    rootKey: 'PAY-42',
    issues: summaries.map((summary, i) => {
      const done = doneBits[i] === '1';
      return {
        id: String(39 + i), key: 'PAY-' + (39 + i), summary, blockers: blockers[i]!,
        statusId: done ? '2' : '1', category: done ? 'done' : 'new', status: done ? 'Done' : 'To Do',
        updated: '2026-12-19T12:00:00.000Z',
      };
    }),
  };
}

// There is deliberately no external effect channel here. Only this synthetic
// example can display the intentionally incorrect "copy assignee" result.
export function rehearse(assignee: Choice, reporter: Choice): Rehearsal {
  const tasks = compile(checkoutGraph('111'));
  const scope = { installation: 'sample', viewer: 'sample', scenario: 'rehearsal' };
  function run(optimized: boolean) {
    const trace = execute(tasks, scope, { ballots: { assignee, reporter }, certify: () => optimized });
    const first = trace.find(step => step.operation === 'review' && step.role === 'assignee')!.value;
    const second = trace.find(step => step.operation === 'review' && step.role === 'reporter')!.value;
    const decision = trace.find(step => step.operation === 'join')!.value;
    if (!isChoice(first) || !isChoice(second) || decision !== join(first, second)) {
      throw new Error('Incomplete rehearsal');
    }
    const pair: [Choice, Choice] = [first, second];
    return { pair, decision };
  }
  const ordinary = run(false);
  const safe = run(true);
  return {
    ordinary: ordinary.pair, ordinaryJoin: ordinary.decision, safe: safe.pair, join: safe.decision,
    unsafeReplay: [assignee, assignee], unsafeJoin: join(assignee, assignee),
  };
}
