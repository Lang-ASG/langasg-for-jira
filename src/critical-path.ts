import type { Graph, Plan, Snapshot } from './contracts';
import { plan } from './planner';

// The caller has already checked reachability, cycles and the full expansion
// limit. Enumerate in execution order, preserving both paths through a diamond.
export function dependencyPaths(graph: Graph): string[][] {
  const issues = new Map(graph.issues.map(issue => [issue.key, issue]));
  function from(key: string): string[][] {
    const { blockers } = issues.get(key)!;
    return blockers.length === 0 ? [[key]] :
      blockers.flatMap(child => from(child).map(path => [...path, key]));
  }
  return from(graph.rootKey);
}

function compareChains(a: string[], b: string[]): number {
  if (a.length !== b.length) return b.length - a.length;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return 0;
}

interface CompletionStep {
  step: number;
  finish: string;
  summary: string;
  newlyActionable: string[];
  opensReview: boolean;
}

export function criticalPath(snapshot: Snapshot, baseline: Plan) {
  const { rootKey, installation, viewer } = snapshot;
  const unfinished = new Set(snapshot.issues.filter(i => i.category !== 'done').map(i => i.key));
  // Remove Done issues only after walking the paths. A Done intermediate
  // issue still depends on all its unfinished ancestors.
  const longestChain = dependencyPaths(snapshot)
    .map(path => path.filter(key => unfinished.has(key)))
    .sort(compareChains)[0]!;
  const remainingCount = unfinished.size - Number(unfinished.has(rootKey));

  let issues = snapshot.issues;
  let current = baseline;
  const steps: CompletionStep[] = [];
  for (let step = 1; step <= remainingCount && !current.reviewOpen; step++) {
    const finish = current.actionable[0];
    if (!finish) break;
    const { summary } = issues.find(issue => issue.key === finish)!;
    issues = issues.map(issue => issue.key === finish
      ? { ...issue, category: 'done', status: 'Done', statusId: 'hypothetical' }
      : issue);
    const next = plan({ rootKey, issues }, {
      installation, viewer, scenario: 'critical-path-' + step,
    });
    const newlyActionable = next.actionable.filter(key => !current.actionable.includes(key)).sort();
    steps.push({ step, finish, summary, newlyActionable, opensReview: next.reviewOpen });
    current = next;
  }
  return { longestChain, steps, remainingCount, observedGateOpen: baseline.reviewOpen };
}
