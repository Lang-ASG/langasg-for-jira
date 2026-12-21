import { POLICY_VERSION } from '../contracts';
import type { Choice, Graph, Issue, Join, Role, Scope } from '../contracts';
import { evaluateGate, truthTable } from './gates';
import type { Gate } from './gates';

export class PlanError extends Error {
  constructor(readonly code: 'GRAPH' | 'CYCLE' | 'EXPANSION', message: string) {
    super(message);
  }
}

type Operation = 'clearance' | Gate | 'review' | 'join';
type ResultType = 'boolean' | 'ballot' | 'decision';
type Fact = Pick<Issue, 'id' | 'key' | 'statusId' | 'category'>;
type Input = { id: string; issueId: string; issueKey: string; type: ResultType };
export interface Task {
  id: string;
  operation: Operation;
  role: Role | null;
  issue: Fact;
  inputs: Input[];
  controls: string[];
}
export interface Step extends Task {
  effect: 'pure' | 'review' | 'join';
  resultType: ResultType;
  value: boolean | Choice | Join | null;
  reusedFrom?: string;
  evidence: string;
}

const binding = (task: Task, type: ResultType): Input => ({
  id: task.id, issueId: task.issue.id, issueKey: task.issue.key, type,
});
const fact = ({ id, key, statusId, category }: Issue): Fact => ({ id, key, statusId, category });

// Expand *paths*, even when two paths have the same ancestor. Keep this pass
// separate so a heavily shared DAG cannot slip past the pre-contraction cap.
export function compile(graph: Graph): Task[] {
  if (graph.issues.length > 12) throw new PlanError('GRAPH', 'Issue limit exceeded');
  const issues = new Map(graph.issues.map(issue => [issue.key, issue]));
  const root = issues.get(graph.rootKey);
  if (!root || issues.size !== graph.issues.length || new Set(graph.issues.map(i => i.id)).size !== issues.size) {
    throw new PlanError('GRAPH', 'Missing or ambiguous issue');
  }
  for (const issue of issues.values()) {
    if (!issue.id || !issue.key || !issue.statusId || !issue.category || !Array.isArray(issue.blockers)) {
      throw new PlanError('GRAPH', 'Missing clearance facts');
    }
    if (issue.blockers.length > 8) throw new PlanError('GRAPH', 'Immediate blocker limit exceeded');
  }

  const tasks: Task[] = [];
  const seen = new Set<string>();
  const slots: Input[] = [];
  for (const role of ['assignee', 'reporter'] as const) {
    const lane = role === 'assignee' ? 'A' : 'B';
    const laneStart = tasks.length;
    const path = new Set<string>();
    let count = 0;
    function expand(key: string): Task {
      if (path.has(key)) throw new PlanError('CYCLE', 'Dependency cycle found. Check the blocker direction and remove circular links before retrying.');
      const issue = issues.get(key);
      if (!issue) throw new PlanError('GRAPH', 'Missing prerequisite');
      if (++count > 64) throw new PlanError('EXPANSION', 'This release exceeds 64 checks per reviewer. Try a smaller release or simplify the blocker paths.');
      seen.add(key);
      path.add(key);
      const inputs = issue.blockers.map(child => binding(expand(child), 'boolean'));
      path.delete(key);
      const operation = key !== graph.rootKey ? 'clearance' : role === 'assignee' ? 'allClear' : 'noOpen';
      const task: Task = {
        id: lane + String(tasks.length + 1 - laneStart).padStart(2, '0'),
        operation, role, issue: fact(issue), inputs, controls: [],
      };
      tasks.push(task);
      return task;
    }
    const gate = expand(root.key);
    const review: Task = {
      id: lane + '-review', operation: 'review', role, issue: fact(root),
      inputs: [], controls: [gate.id],
    };
    tasks.push(review);
    slots.push(binding(review, 'ballot'));
  }
  if (seen.size !== issues.size) throw new PlanError('GRAPH', 'Unreachable issue');
  tasks.push({ id: 'join', operation: 'join', role: null, issue: fact(root), inputs: slots, controls: [] });
  return tasks;
}

export function join(assignee: Choice, reporter: Choice): Join {
  if (!isChoice(assignee) || !isChoice(reporter)) throw new Error('Invalid ballot');
  if (assignee !== reporter) return 'SPLIT';
  return assignee === 'APPROVE' ? 'BOTH_APPROVE' : 'BOTH_HOLD';
}

export function isChoice(value: unknown): value is Choice {
  return value === 'APPROVE' || value === 'HOLD';
}

// Execution properties come from the host's instruction set, never from
// a payload or a caller's assertion that an operation is safe to share.
function properties(op: Operation): Pick<Step, 'effect' | 'resultType'> {
  switch (op) {
    case 'clearance': case 'allClear': case 'noOpen': case 'anyClear':
      return { effect: 'pure', resultType: 'boolean' };
    case 'review': return { effect: 'review', resultType: 'ballot' };
    case 'join': return { effect: 'join', resultType: 'decision' };
    default: throw new Error('Unsupported operation');
  }
}

function admit(tasks: readonly Task[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (byId.size !== tasks.length) throw new Error('Duplicate task ID');
  for (const task of tasks) {
    const { effect } = properties(task.operation);
    if (task.controls.some(id => !byId.has(id))) throw new Error('Unknown control predecessor');
    for (const input of task.inputs) {
      const parent = byId.get(input.id);
      if (!parent || parent.issue.id !== input.issueId || parent.issue.key !== input.issueKey ||
          properties(parent.operation).resultType !== input.type ||
          input.type !== (effect === 'join' ? 'ballot' : 'boolean')) {
        throw new Error('Invalid typed input');
      }
    }
    if (effect === 'join') {
      if (task.inputs.length !== 2 || byId.get(task.inputs[0]!.id)?.role !== 'assignee'
          || byId.get(task.inputs[1]!.id)?.role !== 'reporter') throw new Error('Invalid review order');
    } else if (!task.role || task.inputs.length > 8) {
      throw new Error('Invalid task');
    } else if (effect === 'review') {
      const gate = byId.get(task.controls[0]!);
      if (task.inputs.length || !gate || gate.role !== task.role
          || gate.operation !== (task.role === 'assignee' ? 'allClear' : 'noOpen')) {
        throw new Error('Missing review gate');
      }
    }
  }
}

// The canonical tuple itself is the Map key. String equality checks every
// field on a hit. IDs of occurrences and role are intentionally absent.
// No table (or scope data) is persisted beyond this snapshot execution.
export function certificate(task: Task, values: boolean[], scope: Scope) {
  const { operation, issue } = task;
  if (operation === 'review' || operation === 'join') return null;
  const bindings = task.inputs.map(({ issueId }, i) => [issueId, values[i]]);
  const table = operation === 'clearance' ? null : truthTable(operation, values.length);
  const signature = table === null
    ? ['clearance', issue.id, issue.statusId, issue.category]
    : ['gate', table];
  const key = JSON.stringify([
    'planner-v1', POLICY_VERSION, 'boolean', scope.installation, scope.viewer, scope.scenario, signature, bindings,
  ]);
  const facts = table === null
    ? issue.key + ' (ID ' + issue.id + '), status ' + issue.statusId + ' / ' + issue.category
    : 'Full truth table ' + table + ' (lexicographic, 0 first)';
  const labels = task.inputs.map(({ issueKey, issueId }, i) =>
    issueKey + ' (ID ' + issueId + ') = ' + Number(values[i]));
  const inputs = labels.length ? 'Inputs in order are ' + labels.join(', ') : 'No prerequisites';
  return { key, evidence: facts + '. ' + inputs + '. Same viewer, snapshot and scenario.' };
}

export interface ExecutionOptions {
  ballots?: Record<Role, Choice>;
  // If a supported operation has no certificate, run it independently.
  certify?: (op: Operation) => boolean;
}

export function execute(tasks: readonly Task[], scope: Scope, options: ExecutionOptions = {}): Step[] {
  admit(tasks);
  const pending = tasks.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const completed = new Map<string, Step>();
  const cache = new Map<string, { id: string; value: boolean }>();
  while (pending.length > 0) {
    // Do not redirect logical edges to an earlier physical instance. Even a
    // perfect alias must wait for every one of its own predecessors.
    const index = pending.findIndex(t =>
      t.inputs.every(i => completed.has(i.id)) && t.controls.every(id => completed.has(id)));
    if (index < 0) throw new Error('Task dependency cycle');
    const task = pending.splice(index, 1)[0]!;
    const step: Step = { ...task, ...properties(task.operation), value: null, evidence: '' };
    const inputs = task.inputs.map(({ id }) => completed.get(id)!.value);
    switch (task.operation) {
      case 'review': {
        const gate = completed.get(task.controls[0]!)!;
        if (gate.value && gate.inputs.length && task.issue.category !== 'done') {
          step.value = options.ballots?.[task.role!] ?? null;
        }
        break;
      }
      case 'join': {
        const [a, b] = inputs;
        if (isChoice(a) && isChoice(b)) step.value = join(a, b);
        break;
      }
      default: {
        const values = inputs as boolean[]; // admitted Boolean predecessors only
        const proof = options.certify?.(task.operation) === false ? null : certificate(task, values, scope);
        const hit = proof && cache.get(proof.key);
        if (proof) step.evidence = proof.evidence;
        if (hit) {
          step.reusedFrom = hit.id;
          step.value = hit.value;
        } else {
          step.value = task.operation === 'clearance'
            ? task.issue.category === 'done' && values.every(value => value)
            : evaluateGate(task.operation, values);
          if (proof) cache.set(proof.key, { id: task.id, value: step.value });
        }
      }
    }
    completed.set(task.id, Object.freeze(step));
  }
  return [...completed.values()];
}
