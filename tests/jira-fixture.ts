import type { Graph, LinkType, Mapping } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { confirmedReleases, releaseModel } from '../src/releases';
import { reviewService } from '../src/review/service';
import type { JiraReader } from '../src/scan';
import { FakeStore } from './review-store';

export const TEST_SECRET = 'test-only-'.repeat(4);
export const assignee = { installation: 'tenant-a', viewer: 'delivery-id' };
export const reporter = { ...assignee, viewer: 'outcome-id' };
export const blocks: LinkType = { id: '103', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
export const mapping: Mapping = { ...blocks, end: 'inwardIssue' };
export const analyzeInput = { rootKey: 'PAY-42', mapping };

type Ref = { key: string; id: string };
type Link = { type: LinkType; inwardIssue?: Ref; outwardIssue?: Ref };
const person = (accountId: string) => ({ active: true, accountId, accountType: 'atlassian' });

function rawIssue(graph: Graph, key: string) {
  const issue = graph.issues.find(i => i.key === key)!;
  const target = (key: string) => ({ key, id: graph.issues.find(i => i.key === key)!.id });
  const issuelinks: Link[] = [
    ...issue.blockers.map(k => ({ type: blocks, inwardIssue: target(k) })),
    ...graph.issues.filter(i => i.blockers.includes(key)).map(i => ({ type: blocks, outwardIssue: target(i.key) })),
  ];
  return {
    id: issue.id, key,
    changelog: { startAt: 0, maxResults: 100, total: 0, histories: [] as { id: string }[] },
    fields: {
      summary: issue.summary, updated: issue.updated, issuelinks,
      status: { name: issue.status, id: issue.statusId, statusCategory: { key: issue.category } },
      assignee: person(assignee.viewer), reporter: person(reporter.viewer),
    },
  };
}

export function setup(graph = checkoutGraph(), enabled = true) {
  const data = new Map(graph.issues.map(i => [i.key, rawIssue(graph, i.key)]));
  const types = [blocks];
  const reads: string[] = [];
  let active = 0;
  let peak = 0;
  const reader: JiraReader = {
    async linkTypes() { return { issueLinkTypes: types }; },
    async issue(key) {
      reads.push(key);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (!data.has(key)) throw new Error('Access denied to ' + key);
      return structuredClone(data.get(key));
    },
    async searchIssues(query) {
      const needle = query.trim().toLowerCase();
      const matches = [...data.values()]
        .filter(item => item.key.toLowerCase().includes(needle) || item.fields.summary.toLowerCase().includes(needle))
        .map(item => ({ key: item.key, summaryText: item.fields.summary, summary: `<b>${item.fields.summary}</b>` }));
      return { sections: [{ id: 'cs', issues: matches }] };
    },
  };
  const store = new FakeStore();
  const votes = reviewService(store, store.now);
  // The original finite model starts after confirmation. Exercise real
  // resolver admission with guarded for all UI and confirmation tests.
  const service = releaseModel(reader, votes, enabled);
  const guarded = confirmedReleases(reader, votes, enabled, TEST_SECRET, store.now);
  return { reader, store, votes, data, types, service, guarded, reads, peak: () => peak };
}
