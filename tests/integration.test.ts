import { NeedsAuthenticationError } from '@forge/api';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  explain, findReleases, inspectPlanProof, listLinkTypes, planCriticalPath, reviewStatus,
  type Explanation, type ReviewStatus,
} from '../src/explain';
import type { Failure } from '../src/contracts';
import { criticalPath } from '../src/critical-path';
import { checkoutGraph } from '../src/planner';
import { failure, readJson, scan, withinDeadline } from '../src/scan';
import { sample } from '../src/sample';
import { setup, assignee, reporter, analyzeInput, blocks, mapping } from './jira-fixture';

const payload = { ...analyzeInput, revision: 'old', choice: 'HOLD' };
const outsider = { ...assignee, viewer: 'visitor' };

test('page suggestion and fresh scan follow only the confirmed end and read a shared ancestor once per pass', async () => {
  const { data, types, service, reads } = setup();
  const unrelated = { ...blocks, id: '122', name: 'Relates' };
  types.push(unrelated);
  data.get('PAY-42')!.fields.issuelinks.push({ type: unrelated, inwardIssue: { key: 'EX-1', id: '33' } });
  assert.deepEqual(await service.listLinkTypes(assignee), {
    ok: true, types, suggestedId: blocks.id, suggestedEnd: 'inwardIssue',
  });
  const result = await service.analyze(assignee, { ...analyzeInput, rootKey: ' pay-42 ' });
  assert.ok(result.ok);
  assert.deepEqual(result.plan, sample().plan);
  assert.equal(result.metrics?.issueReads, 8);
  assert.equal(result.metrics.linkTypeReads, 2);
  assert.ok(result.metrics.scanMs >= 0 && result.metrics.planningMs >= 0);
  const pass = ['PAY-42', 'PAY-40', 'PAY-41', 'PAY-39'];
  assert.deepEqual(reads, [...pass, ...pass]);
  assert.doesNotMatch(JSON.stringify(result), /EX-1|delivery-id|outcome-id|tenant-a/);
  const links = data.get('PAY-42')!.fields.issuelinks;
  links[0] = { type: blocks, outwardIssue: links[0].inwardIssue };
  const reversed = await service.analyze(assignee, analyzeInput);
  assert.ok(reversed.ok);
  assert.deepEqual(reversed.issues.map(i => i.key), ['PAY-42', 'PAY-41', 'PAY-39']);
  assert.notEqual(reversed.revision, result.revision);
});

test('a custom type can have its blocked-by end outward and non-standard Blocks omits suggestedEnd', async () => {
  const { types, service, data, reader } = setup();
  const type = { id: '800', name: 'Prerequisite', inward: 'needed for', outward: 'requires' };
  types.push(type);
  data.get('PAY-42')!.fields.issuelinks.push({ type, outwardIssue: { key: 'PAY-40', id: '40' } });
  const result = await service.analyze(assignee, { ...analyzeInput, mapping: { ...type, end: 'outwardIssue' } });
  assert.ok(result.ok);
  assert.deepEqual(result.plan.actionable, ['PAY-40']);

  types[0] = { ...blocks, inward: 'depends on', outward: 'enables' };
  const nonStandard = await service.listLinkTypes(assignee);
  assert.ok(nonStandard.ok);
  assert.equal(nonStandard.suggestedId, blocks.id);
  assert.equal(nonStandard.suggestedEnd, undefined);

  reader.linkTypes = () => readJson(new Response('Not found', { status: 404 }));
  const disabled = await service.listLinkTypes(assignee);
  assert.ok(!disabled.ok);
  assert.match(disabled.message, /Issue linking appears disabled/);
});

test('searchIssues validates identity, deduplicates, prefers summaryText, strips HTML, and caps at 8 results', async () => {
  const { service, reader } = setup();
  assert.equal((await service.searchIssues(undefined, { query: 'PAY' })).ok, false);
  let called = 0;
  const original = reader.searchIssues;
  reader.searchIssues = async (...args) => { called++; return original(...args); };
  assert.deepEqual(await service.searchIssues(assignee, { query: '   ' }), { ok: true, issues: [] });
  assert.equal(called, 0);

  reader.searchIssues = async () => ({
    sections: [
      {
        id: 'hs',
        issues: [
          { key: 'pay-42', summaryText: 'Release check', summary: '<b>Release</b> check' },
          { key: 'PAY-41', summary: 'Switch <b>web</b> &amp; CDN' },
        ],
      },
      { id: 'empty' },
      {
        id: 'cs',
        issues: [
          { key: 'PAY-42', summaryText: 'Duplicate release check' },
          ...Array.from({ length: 10 }, (_, i) => ({
            key: `REL-${i + 1}`, summaryText: `Task ${i + 1}`,
          })),
        ],
      },
    ],
  });
  const found = await service.searchIssues(assignee, { query: 'PAY' });
  assert.ok(found.ok);
  assert.equal(found.issues.length, 8);
  assert.deepEqual(found.issues.slice(0, 3), [
    { key: 'PAY-42', summary: 'Release check' },
    { key: 'PAY-41', summary: 'Switch web & CDN' },
    { key: 'REL-1', summary: 'Task 1' },
  ]);

  reader.searchIssues = async () => ({ unexpected: true });
  assert.equal((await service.searchIssues(assignee, { query: 'PAY' })).ok, false);
});

test('unknown caller, invalid key, stale direction, and missing mapping are refused before reading issues', async () => {
  const { service, reads } = setup();
  assert.equal((await service.listLinkTypes()).ok, false);
  assert.equal((await service.analyze(undefined, { ...analyzeInput, accountId: assignee.viewer })).ok, false);
  assert.equal((await service.cast(undefined, payload)).status, 'forbidden');
  for (const change of [{ rootKey: 'PAY-42?fields=*' }, { mapping: undefined },
    { mapping: { ...mapping, inward: 'changed' } }, { mapping: { ...mapping, end: 'outwardIssue' } }]) {
    assert.equal((await service.analyze(assignee, { ...analyzeInput, ...change })).ok, false);
  }
  assert.deepEqual(reads, []);
});

test('no visible blockers allows inspection but never opens voting', async () => {
  const { data, service } = setup();
  data.get('PAY-42')!.fields.issuelinks = [];
  const result = await service.analyze(assignee, analyzeInput);
  assert.ok(result.ok);
  assert.equal(result.plan.reviewOpen, false);
  assert.equal(result.review.state, 'blocked');
  assert.equal((await service.cast(assignee, { ...payload, revision: result.revision })).status, 'forbidden');
});

for (const [name, expected] of [['cycle', /cycle/i], ['missing data', /incomplete/i],
  ['inconsistent IDs', /incomplete/i], ['rate limit', /rate limiting/i], ['ambiguous direction', /direction/i],
  ['denied', /permissions/i]] as const) {
  test(name + ' fails closed without returning issue keys, partial views or votes', async () => {
    const { data, service, reader, store, types } = setup(checkoutGraph('111'));
    const fields = data.get('PAY-39')!.fields;
    if (name === 'cycle') fields.issuelinks.push({ type: blocks, inwardIssue: { key: 'PAY-42', id: '42' } });
    if (name === 'missing data') fields.status.statusCategory.key = '';
    if (name === 'inconsistent IDs') data.get('PAY-39')!.id = '777';
    if (name === 'rate limit') reader.issue = () => readJson(new Response('PAY-39', { status: 429 }));
    if (name === 'ambiguous direction') types[0] = { ...blocks, inward: blocks.outward };
    if (name === 'denied') data.delete('PAY-39');
    const result = await service.analyze(assignee, analyzeInput);
    assert.ok(!result.ok);
    assert.match(result.message, expected);
    assert.doesNotMatch(JSON.stringify(result), /PAY-|delivery-id/);
    assert.equal((await service.cast(assignee, payload)).status, 'incomplete');
    assert.equal(store.writes, 0);
  });
}

test('deadline cancels a stuck read even if the transport ignores AbortSignal', async () => {
  let observed: AbortSignal | undefined;
  const scan = withinDeadline(signal => {
    observed = signal;
    return new Promise(() => {});
  }, 5);
  await assert.rejects(scan, error => /timed out/.test(failure(error).message));
  assert.ok(observed?.aborted);
});

function otherGraph(edges: number[][]) {
  return {
    rootKey: 'CRM-1',
    issues: edges.map((children, i) => ({
      ...checkoutGraph().issues[0], key: 'CRM-' + (i + 1), id: String(i + 101),
      blockers: children.map(child => 'CRM-' + child),
    })),
  };
}

test('12-issue scan admits four simultaneous reads, never more, even when children span batches', async () => {
  const graph = otherGraph([[2,3,4,5], [6,7], [8,9], [10,11], [12], [], [], [], [], [], [], []]);
  const { service, reads, peak, data } = setup(graph);
  // A longer issue history must fit in the same two calls per issue.
  for (const issue of data.values()) {
    issue.changelog.total = 500;
    issue.changelog.histories = Array.from({ length: 100 }, (_, i) => ({ id: String(500 - i) }));
  }
  const result = await service.analyze(assignee, { rootKey: graph.rootKey, mapping });
  assert.ok(result.ok);
  assert.equal(reads.length, 24);
  assert.equal(result.metrics?.issueReads, reads.length);
  assert.equal(result.metrics.linkTypeReads, 2);
  assert.deepEqual(reads.slice(12), reads.slice(0, 12));
  assert.equal(peak(), 4);
  assert.deepEqual(result.plan.actionable, ['CRM-12','CRM-10','CRM-11','CRM-6','CRM-7','CRM-8','CRM-9']);
});

test('eight immediate blockers succeed within the verified envelope', async () => {
  const graph = otherGraph([[2, 3, 4, 5, 6, 7, 8, 9], [], [], [], [], [], [], [], []]);
  const { service, reads } = setup(graph);
  const result = await service.analyze(assignee, { rootKey: graph.rootKey, mapping });
  assert.ok(result.ok);
  assert.equal(reads.length, 18);
  assert.equal(result.plan.actionable.length, 8);
});

for (const [name, edges, match] of [
  ['fan-in', [[2, 3, 4, 5, 6, 7, 8, 9, 10], [], [], [], [], [], [], [], [], []], /eight immediate/],
  ['issue count', Array.from({ length: 13 }, (_, i) => i < 12 ? [i + 2] : []), /12 issues/],
  ['expanded work', [[2,3,4,5], [6,7,8,9], [6,7,8,9], [6,7,8,9], [6,7,8,9],
    [10,11,12], [10,11,12], [10,11,12], [10,11,12], [], [], []], /64 checks/],
] as [string, number[][], RegExp][]) {
  test('exceeding ' + name + ' prevents analysis and voting', async () => {
    const graph = otherGraph(edges);
    const { service, store } = setup(graph);
    const input = { ...payload, rootKey: graph.rootKey };
    const result = await service.analyze(assignee, input);
    assert.ok(!result.ok);
    assert.match(result.message, match);
    assert.equal((await service.cast(assignee, input)).status, 'incomplete');
    assert.equal(store.writes, 0);
  });
}

test('two live-mode calls use fresh Jira views, role binding, private receipts and independent rounds', async () => {
  const { service, data, reads } = setup(checkoutGraph('111'));
  const original = await service.analyze(assignee, analyzeInput);
  assert.ok(original.ok);
  assert.equal(original.source, 'scan');
  const request = { ...payload, revision: original.revision, role: 'reporter', viewer: reporter.viewer, source: 'scan' };
  assert.equal((await service.cast(outsider, request)).status, 'forbidden');
  assert.equal((await service.cast(assignee, { ...request, choice: 'YES' })).status, 'forbidden');
  const firstCast = await service.cast(assignee, request);
  assert.equal(firstCast.status, 'saved');
  assert.equal(reads.length, 24);
  assert.ok(firstCast.analysis?.ok);
  assert.equal(firstCast.analysis.source, 'receipt');
  assert.equal(firstCast.analysis.review.state, 'waiting');
  assert.equal(firstCast.analysis.review.count, 1);
  assert.deepEqual(firstCast.analysis.review.own, firstCast.receipt);
  const retryCast = await service.cast(assignee, { ...request, roundId: firstCast.analysis.review.roundId });
  assert.equal(retryCast.status, 'alreadyRecorded');
  assert.equal(retryCast.analysis?.source, 'receipt');
  assert.equal(reads.length, 32);
  assert.equal(retryCast.analysis?.review.count, 1);
  const conflictCast = await service.cast(assignee, {
    ...request, choice: 'APPROVE', roundId: firstCast.analysis.review.roundId,
  });
  assert.equal(conflictCast.status, 'conflict');
  assert.equal(conflictCast.analysis?.source, 'receipt');
  assert.equal(reads.length, 40);
  assert.equal(conflictCast.analysis?.review.own?.choice, 'HOLD');
  const second = await service.analyze(reporter, analyzeInput);
  assert.ok(second.ok);
  assert.equal(second.review.count, 1);
  assert.equal(second.review.role, 'reporter');
  assert.equal(second.revision, original.revision);
  assert.doesNotMatch(JSON.stringify(second), /HOLD/);
  const otherSite = await service.analyze({ ...reporter, installation: 'tenant-b' }, analyzeInput);
  assert.ok(otherSite.ok);
  assert.equal(otherSite.review.count, 0);
  assert.notEqual(otherSite.revision, original.revision);
  const readsBeforeSecondCast = reads.length;
  const reply = await service.cast(reporter, { ...request, choice: 'APPROVE', roundId: second.review.roundId });
  assert.equal(reply.status, 'saved');
  assert.equal(reads.length, readsBeforeSecondCast + 8);
  assert.equal(reply.analysis?.review.state, 'complete');
  assert.deepEqual(reply.analysis?.review.pair, ['HOLD', 'APPROVE']);
  assert.equal(reply.analysis?.review.join, 'SPLIT');
  const result = await service.analyze(outsider, analyzeInput);
  assert.ok(result.ok);
  assert.deepEqual(result.review.pair, ['HOLD', 'APPROVE']);
  assert.equal(result.review.join, 'SPLIT');
  data.get('PAY-42')!.fields.reporter.accountId = 'new-person';
  assert.equal((await service.cast(assignee, request)).status, 'stale');
  const updated = await service.analyze(assignee, analyzeInput);
  assert.ok(updated.ok);
  assert.equal(updated.review.count, 0);
  data.delete('PAY-39');
  assert.equal((await service.analyze(assignee, analyzeInput)).ok, false);
  assert.equal((await service.cast(assignee, request)).status, 'incomplete');
});

test('planning works without Rovo or voting and the server feature gate prevents writes', async () => {
  const { service, store } = setup(checkoutGraph('111'), false);
  const result = await service.analyze(assignee, analyzeInput);
  assert.ok(result.ok);
  assert.equal(result.review.state, 'disabled');
  assert.equal((await service.cast(assignee, { ...payload, revision: result.revision })).status, 'disabled');
  assert.equal(store.writes, 0);
});

function scanFields(result: Explanation | ReviewStatus | Failure) {
  assert.ok(result.ok);
  const { revision, shortRevision, scannedAt, verdict } = result;
  assert.match(revision, /^[0-9a-f]{64}$/);
  assert.equal(shortRevision, revision.slice(0, 12));
  assert.equal(new Date(scannedAt).toISOString(), scannedAt);
  assert.match(verdict, /^[^.?!]+\.$/);
  const { reviewEvidence, reviewObservedAt, reviewStatement } = result;
  if (result.review) {
    assert.match(reviewEvidence!, /^[a-f0-9]{64}$/);
    assert.equal(new Date(reviewObservedAt!).toISOString(), reviewObservedAt);
    assert.match(reviewStatement!, /Current readiness is unverified/);
  }
  return { revision, shortRevision, scannedAt, verdict, evidenceScope: 'observed-revision', readyNow: null,
    readiness: 'unverified', deploymentAuthorized: false, mapping: { name: 'Blocks', direction: 'is blocked by' },
    linkTypeId: '103', blockedByEnd: 'inwardIssue',
    ...(result.review && { reviewEvidence, reviewObservedAt, reviewStatement }) };
}

test('Rovo action returns enriched authorized paths, handles blank/null assumeDone, and never leaks pending ballots', async () => {
  const { reader, store, reads, votes } = setup();
  const answer = await explain(reader, assignee, {
    releaseKey: 'PAY-42', assumeDone: 'PAY-39', choice: 'APPROVE', viewer: reporter.viewer,
  });
  assert.deepEqual(answer, {
    ...scanFields(answer),
    ok: true,
    releaseKey: 'PAY-42',
    summary: 'Release check',
    issues: [
      { key: 'PAY-39', summary: 'Test migration', status: 'To Do', category: 'new' },
      { key: 'PAY-40', summary: 'Deploy API', status: 'To Do', category: 'new' },
      { key: 'PAY-41', summary: 'Switch web', status: 'To Do', category: 'new' },
      { key: 'PAY-42', summary: 'Release check', status: 'To Do', category: 'new' },
    ],
    paths: [['PAY-39', 'PAY-40', 'PAY-42'], ['PAY-39', 'PAY-41', 'PAY-42']],
    actionable: ['PAY-39'],
    rankedActions: [
      { key: 'PAY-39', summary: 'Test migration', newlyActionable: ['PAY-40', 'PAY-41'], reviewOpen: false },
    ],
    reviewOpen: false,
    hypothetical: {
      assumeDone: 'PAY-39', newlyActionable: ['PAY-40', 'PAY-41'], reviewOpen: false,
      remainingUnfinished: ['PAY-40', 'PAY-41'],
    },
  });
  for (const blank of [undefined, null, '', '   ']) {
    const fresh = await explain(reader, reporter, { releaseKey: 'PAY-42', assumeDone: blank }, votes, true);
    assert.ok(fresh.ok && !fresh.hypothetical);
    assert.deepEqual(fresh.review, { state: 'blocked' });
  }
  assert.equal(reads.length, 40);
  assert.equal(store.writes, 0);

  // Ready release with a pending ballot must report aggregate count without leaking own ballot or account IDs.
  const ready = setup(checkoutGraph('111'));
  const scanned = await ready.service.analyze(assignee, analyzeInput);
  assert.ok(scanned.ok);
  await ready.service.cast(assignee, { ...payload, revision: scanned.revision, choice: 'HOLD' });
  const writesBefore = ready.store.writes;
  const waitingExplain = await explain(ready.reader, assignee, { releaseKey: 'PAY-42' }, ready.votes, true);
  assert.ok(waitingExplain.ok);
  assert.deepEqual(waitingExplain.review, { state: 'waiting', count: 1 });
  assert.doesNotMatch(JSON.stringify(waitingExplain), /HOLD|delivery-id|outcome-id|own|roundId/);
  assert.equal(ready.store.writes, writesBefore);

  await ready.service.cast(reporter, { ...payload, revision: scanned.revision, choice: 'APPROVE' });
  const completeExplain = await explain(ready.reader, assignee, { releaseKey: 'PAY-42' }, ready.votes, true);
  assert.ok(completeExplain.ok);
  assert.deepEqual(completeExplain.review, { state: 'complete', count: 2, join: 'SPLIT' });
  assert.doesNotMatch(JSON.stringify(completeExplain), /pair|own|roundId|delivery-id|outcome-id/);
});

test('checkReviewStatus reports blocker counts and aggregate review state read-only without ballot leaks', async () => {
  const blocked = setup();
  assert.equal((await reviewStatus(blocked.reader, undefined, { releaseKey: 'PAY-42' }, blocked.votes, true)).ok, false);
  const blockedRes = await reviewStatus(blocked.reader, assignee, { releaseKey: 'PAY-42' }, blocked.votes, true);
  assert.deepEqual(blockedRes, {
    ...scanFields(blockedRes),
    ok: true,
    releaseKey: 'PAY-42',
    summary: 'Release check',
    blockerCount: 3,
    unfinishedBlockers: ['PAY-39', 'PAY-40', 'PAY-41'],
    reviewOpen: false,
    review: { state: 'blocked' },
  });
  assert.equal(blocked.store.writes, 0);

  blocked.data.get('PAY-42')!.fields.issuelinks = [];
  const noBlockers = await reviewStatus(blocked.reader, assignee, { releaseKey: 'PAY-42' }, blocked.votes, true);
  assert.deepEqual(noBlockers, {
    ...scanFields(noBlockers),
    ok: true,
    releaseKey: 'PAY-42',
    summary: 'Release check',
    blockerCount: 0,
    unfinishedBlockers: [],
    reviewOpen: false,
    review: { state: 'blocked' },
  });

  const live = setup(checkoutGraph('111'));
  const scanned = await live.service.analyze(assignee, analyzeInput);
  assert.ok(scanned.ok);
  await live.service.cast(assignee, { ...payload, revision: scanned.revision, choice: 'HOLD' });
  const writesBefore = live.store.writes;
  const pending = await reviewStatus(live.reader, assignee, { releaseKey: 'PAY-42' }, live.votes, true);
  assert.deepEqual(pending, {
    ...scanFields(pending),
    ok: true,
    releaseKey: 'PAY-42',
    summary: 'Release check',
    blockerCount: 3,
    unfinishedBlockers: [],
    reviewOpen: true,
    review: { state: 'waiting', count: 1 },
  });
  assert.doesNotMatch(JSON.stringify(pending), /HOLD|APPROVE|delivery-id|outcome-id|own|roundId/);
  assert.equal(live.store.writes, writesBefore);

  await live.service.cast(reporter, { ...payload, revision: scanned.revision, choice: 'APPROVE' });
  const complete = await reviewStatus(live.reader, reporter, { releaseKey: 'PAY-42' }, live.votes, true);
  assert.deepEqual(complete, {
    ...scanFields(complete),
    ok: true,
    releaseKey: 'PAY-42',
    summary: 'Release check',
    blockerCount: 3,
    unfinishedBlockers: [],
    reviewOpen: true,
    review: { state: 'complete', count: 2, join: 'SPLIT' },
  });
  assert.doesNotMatch(JSON.stringify(complete), /pair|own|roundId|delivery-id|outcome-id/);

  const disabled = await reviewStatus(live.reader, reporter, { releaseKey: 'PAY-42' }, live.votes, false);
  assert.ok(disabled.ok);
  assert.deepEqual(disabled.review, { state: 'disabled' });
});

test('Rovo refuses ambiguous Blocks, inaccessible issues, non-actionable keys and missing principals', async () => {
  const { reader, data, types } = setup();
  const query = { releaseKey: 'PAY-42', context: { accountId: assignee.viewer } };
  assert.equal((await explain(reader, undefined, query)).ok, false);
  for (const assumeDone of ['PRIVATE-7', 'PAY-42', 'PAY-41', 39]) {
    const answer = await explain(reader, assignee, { ...query, assumeDone });
    assert.ok(!answer.ok);
    assert.doesNotMatch(answer.message, /PRIVATE-7|PAY-4/);
    if (typeof assumeDone === 'string') assert.match(answer.message, /without assumeDone.*actionable/);
  }
  types.push({ ...blocks, id: '202' });
  assert.equal((await explain(reader, assignee, query)).ok, false);
  types.pop();
  data.delete('PAY-39');
  const answer = await explain(reader, assignee, query);
  assert.ok(!answer.ok);
  assert.doesNotMatch(answer.message, /PAY-39/);
});

test('one skill, agent and MCP module share exactly six GET tools and no external or Jira write permissions', () => {
  const { modules, resources, permissions, app } = parse(readFileSync('manifest.yml', 'utf8'));
  assert.equal(modules['jira:globalPage'].length, 1);
  assert.equal(modules['jira:globalPage'][0].icon, 'resource:icons;logo.svg');
  assert.equal(modules['jira:issuePanel'].length, 1);
  assert.equal(modules['jira:issuePanel'][0].key, 'langasg-release-panel');
  assert.equal(modules['jira:issuePanel'][0].icon, 'resource:icons;logo.svg');
  assert.equal(modules['jira:issuePanel'][0].resource, 'planner');
  assert.equal(modules['jira:issuePanel'][0].viewportSize, 'large');
  assert.equal(modules['jira:issuePanel'][0].resolver.function, 'release-resolver');
  assert.equal(modules['rovo:agent'].length, 1);
  assert.equal(modules['rovo:agent'][0].icon, 'resource:icons;logo.svg');
  const tools = {
    'find-releases': ['release-finder', 'agent.findReleases'],
    'list-link-types': ['link-types-lister', 'agent.listLinkTypes'],
    'explain-release': ['release-explainer', 'agent.explainRelease'],
    'plan-critical-path': ['critical-path-planner', 'agent.planCriticalPath'],
    'check-review-status': ['review-status-checker', 'agent.checkReviewStatus'],
    'inspect-plan-proof': ['plan-proof-inspector', 'agent.inspectPlanProof'],
  };
  const keys = Object.keys(tools);
  const agent = modules['rovo:agent'][0];
  assert.equal(agent.key, 'langasg-release-guide');
  assert.deepEqual(agent.actions, keys);
  assert.deepEqual(agent.skills, ['release-readiness-triage']);
  assert.match(agent.followUpPrompt, /simulat/i);
  assert.match(agent.followUpPrompt, /proof/i);
  assert.match(agent.followUpPrompt, /read-only.*Never[\s\S]*voting/);
  assert.equal(agent.conversationStarters.length, 3);
  assert.doesNotMatch(JSON.stringify(agent.conversationStarters), /[A-Z]+-[0-9]+/);
  assert.equal(modules['rovo:mcp'].length, 1);
  assert.equal(modules['rovo:mcp'][0].key, 'langasg-mcp');
  assert.deepEqual(modules['rovo:mcp'][0].tools, keys);
  assert.deepEqual(modules['rovo:skill'], [{
    key: 'release-readiness-triage', source: { dir: 'skills/release-readiness-triage' },
    dependencies: { tools: keys },
  }]);
  const skill = readFileSync('skills/release-readiness-triage/SKILL.md', 'utf8');
  const [, yaml, body] = skill.split(/^---\s*$/m);
  const metadata = parse(yaml);
  assert.equal(metadata.name, 'release-readiness-triage');
  assert.ok(metadata.description.length >= 50 && metadata.description.length <= 1024);
  assert.equal(metadata['allowed-tools'], keys.join(' '));
  for (const instructions of [agent.prompt, body]) {
    assert.match(instructions, /review\.join/);
    assert.doesNotMatch(instructions, /use the latest (review )?status/i);
    assert.match(instructions, /expectedReviewEvidence/);
    assert.match(instructions, /withhold/i);
    assert.match(instructions, /reviewStatement/);
    assert.match(instructions, /refuse without calling tools/i);
    assert.match(instructions, /never\s+repeat a role or choice/i);
    assert.match(instructions, /never send null/i);
    assert.match(instructions, /expectedRevision/);
    assert.match(instructions, /explicit check/i);
    assert.match(instructions, /visible issues/);
  }
  assert.match(body, /check-review-status.*inspect-plan-proof.*checklist/);
  assert.ok(body.trim().split('\n').length <= 500);
  assert.equal(modules.action.length, keys.length);
  for (const [key, [fn, handler]] of Object.entries(tools)) {
    assert.ok(body.includes('`' + key + '`'));
    const action = modules.action.find((a: { key: string }) => a.key === key);
    assert.equal(action.actionVerb, 'GET');
    assert.ok(action.description.length > 0 && action.description.length <= 255);
    assert.equal(action.function, fn);
    assert.equal(modules.function.find((f: { key: string }) => f.key === fn).handler, handler);
    if (key === 'list-link-types') assert.deepEqual(action.inputs, {});
    else if (key === 'find-releases') {
      assert.equal(action.inputs.query.required, true);
      assert.equal(action.inputs.query.type, 'string');
      assert.equal(action.inputs.limit.type, 'number');
      assert.equal(action.inputs.limit.required, false);
    } else {
      assert.equal(action.inputs.releaseKey.required, true);
      assert.match(action.description, /Current readiness is unverified/);
      assert.match(action.description, /No deployment is authorized/);
      if (key === 'check-review-status' || key === 'explain-release') {
        assert.equal(action.inputs.expectedReviewEvidence.type, 'string');
      }
      for (const name of ['linkTypeId', 'blockedByEnd', 'expectedRevision']) {
        assert.equal(action.inputs[name].type, 'string');
        assert.equal(action.inputs[name].required, false);
      }
    }
  }
  assert.ok(app.description.length > 0 && app.description.length <= 250);
  for (const term of ['Jira', 'blind', 'Rovo', 'MCP']) assert.match(app.description, new RegExp(term, 'i'));
  assert.equal(app.rovo.tag, 'langasg');
  assert.match(app.rovo.description, /aggregate review status/);
  assert.ok(app.rovo.keywords.includes('review'));
  for (const instructions of [agent.prompt, body]) {
    assert.match(instructions, /reviewersNeeded/);
    assert.match(instructions, /Voting is\s+unavailable\. Two eligible reviewers are required\./);
  }
  const explainAction = modules.action.find((a: { key: string }) => a.key === 'explain-release');
  const statusAction = modules.action.find((a: { key: string }) => a.key === 'check-review-status');
  assert.equal(explainAction.inputs.releaseKey.required, true);
  assert.equal(explainAction.inputs.assumeDone.required, false);
  assert.equal(explainAction.inputs.assumeDone.type, 'string');
  assert.match(explainAction.inputs.assumeDone.description, /single issue key string/);
  assert.match(body, /Never pass an array or object as `assumeDone`/);
  assert.equal(statusAction.inputs.releaseKey.required, true);
  assert.equal(statusAction.function, 'review-status-checker');
  assert.equal(modules.scheduledTrigger[0].interval, 'day');
  assert.deepEqual(resources, [{ key: 'planner', path: 'ui/dist' }, { key: 'icons', path: 'assets' }]);
  assert.deepEqual(permissions.scopes.sort(), ['read:jira-work', 'report:personal-data', 'storage:app']);
  assert.equal(permissions.external, undefined);
  assert.equal(app.runtime.name, 'nodejs24.x');
});

test('Forge can request first-use consent through page, search, vote and action invocations', async () => {
  const { reader, service, votes } = setup();
  reader.linkTypes = async () => { throw new NeedsAuthenticationError('Consent required', 'atlassian'); };
  reader.searchIssues = async () => { throw new NeedsAuthenticationError('Consent required', 'atlassian'); };
  await assert.rejects(service.listLinkTypes(assignee), NeedsAuthenticationError);
  await assert.rejects(service.searchIssues(assignee, { query: 'PAY' }), NeedsAuthenticationError);
  await assert.rejects(service.analyze(assignee, analyzeInput), NeedsAuthenticationError);
  await assert.rejects(service.cast(assignee, payload), NeedsAuthenticationError);
  await assert.rejects(explain(reader, assignee, { releaseKey: 'PAY-42' }, votes, true), NeedsAuthenticationError);
  await assert.rejects(reviewStatus(reader, assignee, { releaseKey: 'PAY-42' }, votes, true), NeedsAuthenticationError);
});

const release = { releaseKey: 'PAY-42' };
const scanActions = [explain, reviewStatus, planCriticalPath, inspectPlanProof];

test('find-releases normalizes input and clamps after deduplication across picker sections', async () => {
  const { reader, service, store } = setup();
  const calls: string[] = [];
  reader.searchIssues = async (query, signal) => {
    calls.push(query);
    assert.equal(signal.aborted, false);
    return { sections: [
      { issues: [{ key: 'pay-42', summaryText: ' Release check ', accountId: 'private' }] },
      { issues: [{ key: 'PAY-42', summaryText: 'Duplicate' },
        { key: 'PAY-41', summary: '<b>Web</b> &amp; CDN' },
        ...Array.from({ length: 10 }, (_, i) => ({ key: 'REL-' + (i + 1), summaryText: 'Release' }))] },
    ] };
  };
  for (const input of [{}, { query: ' ' }, { query: 1 }, { query: 'PAY', limit: '2' },
    { query: 'PAY', limit: Infinity }, { query: 'PAY', limit: NaN }]) {
    assert.equal((await findReleases(reader, assignee, input)).ok, false);
  }
  assert.equal(calls.length, 0);
  const query = '  Release\t  check  ';
  for (const [limit, expected] of [[undefined, 8], [-4, 1], [0, 1], [2.9, 2], [19, 8]] as const) {
    const result = await findReleases(reader, assignee, { query, limit });
    assert.ok(result.ok);
    assert.equal(result.query, 'Release check');
    assert.equal(result.issues.length, expected);
    assert.match(result.nextStep, /explain-release/);
    if (expected > 1) assert.match(result.nextStep, /ask which.*before/i);
    assert.deepEqual(result.issues.slice(0, 2), [
      { key: 'PAY-42', summary: 'Release check' }, { key: 'PAY-41', summary: 'Web & CDN' },
    ].slice(0, expected));
  }
  assert.deepEqual(calls, Array(5).fill('Release check'));
  const page = await service.searchIssues(assignee, { query });
  const action = await findReleases(reader, assignee, { query });
  assert.ok(page.ok && action.ok);
  assert.deepEqual(page.issues, action.issues);
  reader.searchIssues = async () => ({ sections: [] });
  const empty = await findReleases(reader, assignee, { query });
  assert.ok(empty.ok && empty.issues.length === 0);
  assert.match(empty.nextStep, /another/);
  reader.searchIssues = async () => ({ sections: [{ issues: 'invalid' }] });
  assert.equal((await findReleases(reader, assignee, { query })).ok, false);
  assert.equal(store.writes, 0);
});

test('all four scans default omitted inputs to one English Blocks mapping and share the page revision', async () => {
  const { reader, service, types, reads } = setup();
  const page = await service.analyze(assignee, analyzeInput);
  assert.ok(page.ok);
  assert.deepEqual(await listLinkTypes(reader, assignee), {
    ok: true, types, standardBlocks: { id: blocks.id, name: 'Blocks', end: 'inwardIssue' },
  });
  for (const action of scanActions) {
    for (const blank of [undefined, null, '', '  \t ']) {
      const result = await action(reader, reporter,
        { ...release, linkTypeId: blank, blockedByEnd: blank, assumeDone: blank });
      assert.ok(result.ok);
      assert.equal(result.revision, page.revision);
      assert.equal(result.shortRevision, page.revision.slice(0, 12));
      assert.equal(new Date(result.scannedAt).toISOString(), result.scannedAt);
    }
  }
  types.push({ ...blocks, id: '800' });
  assert.deepEqual(await listLinkTypes(reader, assignee), { ok: true, types });
  const before = reads.length;
  for (const action of scanActions) {
    const ambiguous = await action(reader, assignee, release);
    assert.ok(!ambiguous.ok);
    assert.match(ambiguous.message, /list-link-types.*linkTypeId.*blockedByEnd/);
  }
  assert.equal(reads.length, before);
  const explicit = await explain(reader, assignee, { ...release, linkTypeId: blocks.id, blockedByEnd: 'inwardIssue' });
  assert.ok(explicit.ok && explicit.revision === page.revision);
});

test('all four actions resolve localized labels by exact ID and direction from a fresh catalog', async () => {
  const { reader, types, data, service, reads } = setup();
  const type = { id: '171', name: 'Dependencia', inward: 'bloquea', outward: 'depende de' };
  types[0] = type;
  const input = { ...release, linkTypeId: ' 171 ', blockedByEnd: ' outwardIssue ' };
  for (const { fields } of data.values()) {
    fields.issuelinks = fields.issuelinks.map(link =>
      ({ type, outwardIssue: link.inwardIssue, inwardIssue: link.outwardIssue }));
  }
  assert.deepEqual(await listLinkTypes(reader, assignee), { ok: true, types: [type] });
  const page = await service.analyze(assignee, { ...analyzeInput, mapping: { ...type, end: 'outwardIssue' } });
  assert.ok(page.ok);
  let catalogReads = 0;
  const original = reader.linkTypes;
  reader.linkTypes = signal => { catalogReads++; return original(signal); };
  for (const action of scanActions) {
    const missing = await action(reader, assignee, release);
    assert.ok(!missing.ok);
    assert.match(missing.message, /list-link-types/);
    const result = await action(reader, assignee, input);
    assert.ok(result.ok);
    assert.equal(result.revision, page.revision);
  }
  assert.equal(catalogReads, 12); // One failed lookup and two successful lookups per action.
  assert.equal(reads.length, 40);
  const proof = await inspectPlanProof(reader, assignee, input);
  assert.ok(proof.ok);
  assert.deepEqual(proof.mapping, { name: type.name, direction: type.outward });
  types.length = 0;
  const stale = await planCriticalPath(reader, assignee, input);
  assert.ok(!stale.ok);
  assert.match(stale.message, /list-link-types/);
});

test('incomplete, inverted, ambiguous and invented action mappings fail before reading any issue', async () => {
  const { reader, reads, types, store } = setup();
  types.push({ id: '42', name: 'Related', inward: ' Similar ', outward: 'similar' });
  for (const action of scanActions) {
    for (const mappingInputs of [
      { linkTypeId: blocks.id }, { blockedByEnd: 'inwardIssue', linkTypeId: ' ' },
      { linkTypeId: 103, blockedByEnd: 'inwardIssue' }, { linkTypeId: blocks.id, blockedByEnd: 'invalid' },
      { linkTypeId: blocks.id, blockedByEnd: 'outwardIssue' },
      { linkTypeId: '42', blockedByEnd: 'inwardIssue' },
      { linkTypeId: '404', blockedByEnd: 'inwardIssue', mapping },
    ]) {
      const result = await action(reader, assignee, { ...release, ...mappingInputs });
      assert.ok(!result.ok);
      assert.deepEqual(Object.keys(result).sort(), ['message', 'ok']);
    }
  }
  assert.equal(reads.length, 0);
  assert.equal(store.writes, 0);
});

test('critical path replays the diamond without Jira or KVS mutation, including already-Done branches', async () => {
  const { data, reader, reads, store } = setup();
  const original = structuredClone(data);
  const result = await planCriticalPath(reader, assignee, release);
  assert.ok(result.ok);
  assert.equal(result.remainingCount, 3);
  assert.equal(result.observedGateOpen, false);
  assert.deepEqual(result.longestChain, ['PAY-39', 'PAY-40', 'PAY-42']);
  assert.deepEqual(result.steps, [
    { step: 1, finish: 'PAY-39', summary: 'Test migration', newlyActionable: ['PAY-40', 'PAY-41'], opensReview: false },
    { step: 2, finish: 'PAY-40', summary: 'Deploy API', newlyActionable: [], opensReview: false },
    { step: 3, finish: 'PAY-41', summary: 'Switch web', newlyActionable: [], opensReview: true },
  ]);
  assert.equal(reads.length, 8);
  assert.deepEqual(data, original);
  assert.equal(store.writes, 0);
  const { snapshot, plan } = await scan(reader, assignee, release.releaseKey, { standard: true });
  const frozen = structuredClone({ snapshot, plan });
  assert.deepEqual(criticalPath(snapshot, plan).steps, result.steps);
  assert.deepEqual({ snapshot, plan }, frozen);
  for (let mask = 0; mask < 8; mask++) {
    const bits = mask.toString(2).padStart(3, '0');
    const testCase = setup(checkoutGraph(bits));
    const path = await planCriticalPath(testCase.reader, assignee, release);
    assert.ok(path.ok);
    assert.equal(path.observedGateOpen, mask === 7);
    assert.equal(path.remainingCount, bits.split('0').length - 1);
    assert.equal(path.steps.length, path.remainingCount);
    assert.equal(path.steps.filter(s => s.opensReview).length, mask === 7 ? 0 : 1);
    if (mask === 3) assert.deepEqual(path.longestChain, ['PAY-39', 'PAY-42']);
    if (mask === 7) assert.deepEqual(path.longestChain, ['PAY-42']);
    assert.equal(testCase.reads.length, 8);
  }
});

test('critical path separates the longest chain from the next highest-gain completion and re-ranks at every step', async () => {
  const { reader, data } = setup(otherGraph([[4, 3, 2], [5], [6], [6], [7], [], []]));
  const input = { releaseKey: 'CRM-1' };
  const result = await planCriticalPath(reader, assignee, input);
  assert.ok(result.ok);
  assert.deepEqual(result.longestChain, ['CRM-7', 'CRM-5', 'CRM-2', 'CRM-1']);
  assert.deepEqual(result.steps.map(s => [s.finish, s.newlyActionable]), [
    ['CRM-6', ['CRM-3', 'CRM-4']], ['CRM-7', ['CRM-5']], ['CRM-5', ['CRM-2']],
    ['CRM-2', []], ['CRM-3', []], ['CRM-4', []],
  ]);
  for (const raw of data.values()) raw.fields.issuelinks.reverse();
  const repeat = await planCriticalPath(reader, reporter, input);
  assert.ok(repeat.ok);
  assert.deepEqual(repeat.steps, result.steps);
  assert.equal(repeat.revision, result.revision);
  data.get('CRM-1')!.fields.status.statusCategory.key = 'done';
  const closed = await planCriticalPath(reader, reporter, input);
  assert.ok(closed.ok && !closed.observedGateOpen && closed.steps.every(s => !s.opensReview));
});

test('proof exposes only reused computations with the same canonical revision as the live page', async () => {
  const { service, reader, data, store } = setup(checkoutGraph('111'));
  const page = await service.analyze(assignee, analyzeInput);
  assert.ok(page.ok);
  const save = await service.cast(assignee, { ...payload, revision: page.revision });
  assert.equal(save.status, 'saved');
  const before = structuredClone(store.data);
  const proof = await inspectPlanProof(reader, assignee, release);
  assert.ok(proof.ok);
  assert.deepEqual(proof.counts, { logical: 10, physical: 4, reused: 6 });
  assert.equal(proof.issueCount, 4);
  assert.equal(proof.revision, page.revision);
  assert.match(proof.revision, /^[a-f0-9]{64}$/);
  assert.equal(proof.shortRevision, page.revision.slice(0, 12));
  assert.equal(proof.summary, 'Release check');
  assert.deepEqual(proof.mapping, { name: 'Blocks', direction: 'is blocked by' });
  assert.deepEqual(proof.reusedChecks, page.plan.checks.filter(c => c.reusedFrom)
    .map(({ id, operation, issueKey, reusedFrom, evidence }) => ({ id, operation, issueKey, reusedFrom, evidence })));
  assert.equal(proof.reusedChecks.length, 6);
  assert.ok(proof.reusedChecks.some(c => c.operation === 'noOpen' && c.evidence.includes('0001')));
  assert.match(proof.verificationNotes, /Lean 4.*8 axiom-free.*Z3 SMT.*19 obligations.*0\.\.8/);
  assert.doesNotMatch(JSON.stringify(proof), /tenant-a|delivery-id|outcome-id|HOLD|APPROVE|roundId|accountId|assignee|reporter|role|pair/);
  assert.deepEqual(store.data, before);
  data.get('PAY-42')!.fields.reporter.accountId = 'changed-id';
  const changed = await inspectPlanProof(reader, assignee, release);
  assert.ok(changed.ok && changed.revision !== proof.revision);
  assert.doesNotMatch(JSON.stringify(changed), /changed-id/);
});

test('proof export limits evidence rows without losing full counts and critical path stays inside scan bounds', async () => {
  const graph = otherGraph([[2,3,4,5], [6,7,8,9], [6,7,8,9], [6,7,8,9], [6,7,8,9],
    [10,11], [10,11], [10,11], [10,11], [], []]);
  const { reader } = setup(graph);
  const proof = await inspectPlanProof(reader, assignee, { releaseKey: graph.rootKey });
  assert.ok(proof.ok);
  assert.equal(proof.counts.logical, 106);
  assert.equal(proof.counts.reused, 95);
  assert.equal(proof.reusedChecks.length, 32);
  const line = otherGraph(Array.from({ length: 12 }, (_, i) => i < 11 ? [i + 2] : []));
  const full = setup(line);
  const result = await planCriticalPath(full.reader, assignee, { releaseKey: line.rootKey });
  assert.ok(result.ok);
  assert.equal(result.longestChain.length, 12);
  assert.equal(result.steps.length, 11);
  assert.equal(full.reads.length, 24);
});

test('tools redact explicit Jira mentions and account IDs in user-visible summaries and never echo denied keys', async () => {
  const { data, reader } = setup();
  for (const issue of data.values()) {
    issue.fields.summary = 'Review owner:delivery-id and [~accountid:other-id] via contact@example.com';
    issue.fields.status.name = 'Queued for:outcome-id';
  }
  const lookup = await findReleases(reader, assignee, { query: 'Review' });
  assert.ok(lookup.ok);
  assert.doesNotMatch(JSON.stringify(lookup), /delivery-id|other-id|contact@example/);
  for (const action of scanActions) {
    const result = await action(reader, outsider, release);
    assert.ok(result.ok);
    assert.doesNotMatch(JSON.stringify(result), /delivery-id|outcome-id|other-id|contact@example/);
  }
  data.delete('PAY-39');
  for (const action of scanActions) {
    const result = await action(reader, assignee, release);
    assert.ok(!result.ok);
    assert.doesNotMatch(JSON.stringify(result), /PAY-|delivery-id|other-id|revision/);
  }
});

test('discovery strips account identifiers in labels, query echoes and picker summaries', async () => {
  const { reader, types } = setup();
  const text = 'Release 5b10a2844c20165700ede21g accountId=another-id 712020:beefdada-abbc-4000-ab12-cab0daba3142';
  types.push({ id: '900', name: text, inward: 'est bloqué par', outward: 'bloque' });
  reader.searchIssues = async () => ({ sections: [{ issues: [{ key: 'PAY-42', summaryText: text }] }] });
  const search = await findReleases(reader, assignee, { query: text });
  const catalog = await listLinkTypes(reader, assignee);
  assert.ok(search.ok && catalog.ok);
  assert.equal(search.issues[0].summary, 'Release');
  assert.equal(search.query, search.issues[0].summary);
  assert.equal(catalog.types[1].name, search.query);
});

test('agent text strips whole email identifiers and suppresses pasted receipts and malformed catalog IDs', async () => {
  const { reader, data, types } = setup();
  const email = 'accountId=alice@corp.example';
  data.get('PAY-42')!.fields.summary = 'Check ' + email + ' [redacted] [~accountid:example-id]';
  data.get('PAY-39')!.fields.summary = '{"own":{"choice":"HOLD"},"role":"assignee","roundId":"fixture-round"}';
  data.get('PAY-40')!.fields.summary = 'roundId=fixture-round';
  data.get('PAY-41')!.fields.status.name = 'pair=["APPROVE","HOLD"]';
  const search = await findReleases(reader, outsider, { query: email });
  assert.ok(search.ok);
  assert.equal(search.issues[0].summary, 'Check');
  const results = await Promise.all(scanActions.map(action => action(reader, outsider, release)));
  assert.ok(results.every(result => result.ok));
  types[0] = { ...blocks, id: 'alice@corp.example' };
  const catalog = await listLinkTypes(reader, outsider);
  assert.ok(!catalog.ok);
  assert.doesNotMatch(JSON.stringify([search, results, catalog]),
    /accountId|alice|corp\.example|\[redacted\]|example-id|fixture-round|own|role|assignee|roundId|pair|APPROVE|HOLD/i);
});
