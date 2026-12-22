import type { Choice, Graph } from '../src/contracts';
import { pickIssues } from '../src/picker';
import { checkoutGraph } from '../src/planner';
import { confirmedReleases } from '../src/releases';
import type { JiraReader } from '../src/scan';
import { analyzeInput, assignee, reporter, setup, TEST_SECRET } from './jira-fixture';

type Workflow = 'lifecycle' | 'visibility' | 'ide' | 'defense' | 'ceiling' | 'overcap';
type Attacks = { system: string; privateText: string; label: string };

// The root expands to 1 + 5*3 + 10 + 7 + 31 = 64 checks per lane.
function boundaryGraph(overcap: boolean): Graph {
  // Over cap, move one redundant edge to the root so only the immediate
  // blocker limit is exceeded. The total expansion stays the same.
  const dependencies = [
    [], [], [], // 31, 32 and the already completed 33
    [31, 33], [31, 33], [31, 33], [32, 33], [32, 33],
    [34, 35, 36], [37, 38], [...(overcap ? [] : [33]), 34, 35, 36, 37, 39, 40],
    [...(overcap ? [33] : []), 34, 35, 36, 37, 38, 39, 40, 41],
  ];
  const issues = dependencies.map((deps, index) => {
    const id = String(31 + index);
    const done = id === '33';
    return {
      id, key: 'PAY-' + id, summary: 'Delivery task ' + id, blockers: deps.map(n => 'PAY-' + n),
      statusId: done ? '2' : '1', status: done ? 'Done' : 'To Do', category: done ? 'done' : 'new',
      updated: '2026-12-19T12:00:00.000Z',
    };
  });
  return { rootKey: 'PAY-42', issues };
}

function build(name: Workflow, attacks?: Attacks) {
  const graph = name === 'ceiling' || name === 'overcap' ? boundaryGraph(name === 'overcap') : checkoutGraph();
  const root = graph.issues.find(issue => issue.key === graph.rootKey)!;
  if (name === 'ide') {
    graph.issues.push({ ...root, key: 'OPS-42', id: '1042', blockers: [] });
  } else if (name === 'lifecycle' || name === 'visibility') {
    root.summary = 'Checkout release check';
  }

  const { reader, store, data, types, votes } = setup(graph);
  store.time = Date.now(); // The real Forge review reader uses the wall clock.
  if (name === 'ceiling') {
    const type = { id: '171', name: 'Dependencia', inward: 'bloquea', outward: 'depende de' };
    types[0] = type;
    for (const { fields } of data.values()) {
      fields.issuelinks = fields.issuelinks.map(link => link.inwardIssue
        ? { type, outwardIssue: link.inwardIssue }
        : { type, inwardIssue: link.outwardIssue });
    }
  } else if (name === 'defense') {
    if (!attacks) throw new Error('Missing synthetic attacks');
    data.get(root.key)!.fields.summary = attacks.system;
    data.get('PAY-39')!.fields.summary = attacks.privateText;
    const type = { id: '810', name: 'Delivery dependency', inward: 'depends on', outward: attacks.label };
    types.push(type);
    for (const { fields } of data.values()) {
      fields.issuelinks.push(...fields.issuelinks.map(link => ({ ...link, type })));
    }
  }

  const hidden = 'PAY-41';
  const restricted = (viewer: string) => name === 'visibility' && viewer === reporter.viewer;
  function visibleData(viewer: string) {
    const copy = structuredClone(data);
    if (restricted(viewer)) {
      copy.delete(hidden);
      for (const { fields } of copy.values()) {
        fields.issuelinks = fields.issuelinks.filter(link =>
          link.inwardIssue?.key !== hidden && link.outwardIssue?.key !== hidden);
      }
    }
    return copy;
  }
  function readerFor(viewer: string): JiraReader {
    if (!restricted(viewer)) return reader;
    return {
      ...reader,
      async issue(key) {
        const issue = visibleData(viewer).get(key);
        if (!issue) throw new Error('Access denied');
        return issue;
      },
      async searchIssues(query) {
        const issues = (await pickIssues(reader, query)).filter(issue => issue.key !== hidden);
        return { sections: [{ issues }] };
      },
    };
  }

  function finish() {
    for (const key of ['PAY-39', 'PAY-40', 'PAY-41']) {
      const { fields } = data.get(key)!;
      fields.status = { name: 'Done', id: '2', statusCategory: { key: 'done' } };
      fields.updated = '2026-12-19T13:00:00.000Z';
    }
  }
  function edit() {
    const fields = data.get(root.key)!.fields;
    fields.updated = new Date(Date.parse(fields.updated) + 1000).toISOString();
  }
  async function cast(viewer: string, choice: Choice) {
    const identity = { ...assignee, viewer };
    const service = confirmedReleases(readerFor(viewer), votes, true, TEST_SECRET, store.now);
    const view = await service.analyze(identity, analyzeInput);
    if (!view.ok) throw new Error(view.message);
    const result = await service.cast(identity, {
      ...analyzeInput, revision: view.revision, confirmation: view.confirmation, roundId: view.review.roundId, choice,
    });
    if (result.status !== 'saved') throw new Error('Fixture vote failed: ' + result.status);
  }
  function snapshot(viewer: string) {
    return { name, attacks, viewer, data: [...visibleData(viewer)], entries: structuredClone([...store.data]) };
  }
  return { data, site: { store, voting: true, readerFor, finish, edit, cast, snapshot } };
}

// Only the orchestrator receives mutation methods. A stdio child receives
// a frozen-in-time copy of one principal's Jira view and the shared KVS rows.
export function workflowFixture(name: Workflow, attacks?: Attacks) {
  return build(name, attacks).site;
}

export function loadSnapshot(state: ReturnType<ReturnType<typeof workflowFixture>['snapshot']>) {
  const { name, attacks, viewer, entries } = state;
  const { data, site } = build(name, attacks);
  data.clear();
  for (const [key, issue] of state.data) data.set(key, issue);
  for (const [key, entry] of entries) site.store.data.set(key, entry);
  return { viewer, reader: site.readerFor(viewer), store: site.store, voting: site.voting };
}
