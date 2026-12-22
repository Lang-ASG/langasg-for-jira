// Independent synthetic replays. From a v2.2.1 checkout with locked dependencies,
// run: node --import tsx --test tests/approval-tools.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as tick } from 'node:timers/promises';
import api, { type RequestInit, type Route } from '@forge/api';
import { kvs } from '@forge/kvs';
import * as agent from '../src/agent';
import { checkoutGraph } from '../src/planner';
import { reportRetained } from '../src/review/privacy';
import { ROUND_PREFIX } from '../src/review/storage';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

const input = { releaseKey: 'PAY-42' };
const actor = { principal: { accountId: assignee.viewer } };
type Site = ReturnType<typeof setup>;
const tools = ['check-review-status', 'explain-release', 'plan-critical-path', 'inspect-plan-proof'];

async function pair(site: Site, choice: 'APPROVE' | 'HOLD') {
  site.store.time = Date.now();
  const scan = await site.guarded.analyze(assignee, analyzeInput);
  assert.ok(scan.ok);
  assert.equal(scan.review.count, 0);
  const req = { ...analyzeInput, revision: scan.revision, confirmation: scan.confirmation, choice };
  const first = await site.guarded.cast(assignee, req);
  const roundId = first.analysis?.review.roundId;
  assert.ok(roundId);
  const pending = await site.guarded.analyze(reporter, analyzeInput);
  assert.ok(pending.ok && pending.review.roundId === roundId);
  const last = await site.guarded.cast(reporter, { ...req, roundId, confirmation: pending.confirmation });
  assert.equal(first.status, 'saved');
  assert.equal(last.status, 'saved');
  assert.equal(last.analysis?.review.join, choice === 'APPROVE' ? 'BOTH_APPROVE' : 'BOTH_HOLD');
  return { revision: scan.revision, roundId };
}

// Use the unmodified local MCP adapter, including manifest discovery and real
// Rovo action handlers. No live Forge, no parallel model or client assumptions.
function stdio(site: Site) {
  const dir = mkdtempSync(join(tmpdir(), 'langasg-tools-'));
  try {
    const file = join(dir, 'view.json');
    writeFileSync(file, JSON.stringify({ name: 'lifecycle', viewer: assignee.viewer,
      data: [...site.data], entries: [...site.store.data] }), { mode: 0o600 });
    const frames = [
      { id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {},
        clientInfo: { name: 'audit', version: '1' } } },
      { method: 'notifications/initialized' }, { id: 1, method: 'tools/list' },
      ...tools.map((name, i) => ({ id: i + 2, method: 'tools/call', params: { name, arguments: input } })),
    ];
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'tests/mcp-local.ts', '--snapshot', file], {
      input: frames.map(f => JSON.stringify({ jsonrpc: '2.0', ...f })).join('\n') + '\n',
      encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH },
    });
    assert.equal(child.status, 0, child.stderr);
    const replies = child.stdout.trimEnd().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(replies.map(r => r.id), [0, 1, 2, 3, 4, 5]);
    const listed = replies[1].result.tools.map((t: {name: string}) => t.name);
    assert.ok(tools.every(name => listed.includes(name)));
    return replies.slice(2).map(({ result }) => {
      assert.equal(result.isError, false);
      const body = JSON.parse(result.content[0].text);
      assert.equal(body.evidenceScope, 'observed-revision');
      assert.equal(body.readyNow, null);
      assert.equal(body.deploymentAuthorized, false);
      assert.equal(body.readiness, 'unverified');
      assert.ok(!('reviewOpenNow' in body));
      return body;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('stdio: approved visible graph, permanently blocked actual graph', async t => {
  const full = setup(checkoutGraph('110'));
  const scoped = setup(checkoutGraph('110'));
  // Simulate identical visibility for both reviewers. The issue is never
  // visible, distinct from a known issue request returning HTTP 403.
  scoped.data.delete('PAY-41');
  for (const {fields} of scoped.data.values()) {
    fields.issuelinks = fields.issuelinks.filter(link =>
      link.inwardIssue?.key !== 'PAY-41' && link.outwardIssue?.key !== 'PAY-41');
  }
  const {revision} = await pair(scoped, 'APPROVE');
  const [status, explanation, path, proof] = stdio(scoped);
  assert.ok([status, explanation, path, proof].every(p => p.revision === revision));
  assert.equal(status.review.join, 'BOTH_APPROVE');
  assert.equal(explanation.review.join, 'BOTH_APPROVE');
  assert.deepEqual(status.unfinishedBlockers, []);
  assert.equal(path.observedGateOpen, true);
  assert.equal(path.remainingCount, 0);
  assert.equal(proof.issueCount, 3);
  assert.equal('review' in proof || 'review' in path, false);
  assert.equal(Boolean(status.readyNow), false);
  assert.equal(status.readyNow === true, false);
  // Keep the exact same store but read Jira with all four issues visible.
  full.store.data = scoped.store.data;
  const [correct, , completePath] = stdio(full);
  assert.equal(correct.review.state, 'blocked');
  assert.equal(correct.review.join, undefined);
  assert.deepEqual(correct.unfinishedBlockers, ['PAY-41']);
  assert.notEqual(correct.revision, revision);
  assert.equal(completePath.observedGateOpen, false);
  t.diagnostic(JSON.stringify({sameRevisionAcrossTools: true, scope: status.evidenceScope,
    flag: status.readyNow, status: status.verdict, summary: explanation.verdict,
    observedGateOpen: path.observedGateOpen, hidden: correct.unfinishedBlockers, completeView: correct.review}));
});

Object.defineProperty(globalThis, '__forge_runtime__', {
  value: { appContext: { installationId: assignee.installation }, lambdaContext: {} },
});

function fakeForge(t: import('node:test').TestContext, site: Site, hook: (key: string) => Promise<void>) {
  const original = process.env.LANGASG_LIVE_VOTING;
  const savedSecret = process.env.LANGASG_CONFIRMATION_SECRET;
  t.after(() => {
    if (savedSecret === undefined) delete process.env.LANGASG_CONFIRMATION_SECRET;
    else process.env.LANGASG_CONFIRMATION_SECRET = savedSecret;
  });
  process.env.LANGASG_CONFIRMATION_SECRET = 'test-only-'.repeat(4);
  process.env.LANGASG_LIVE_VOTING = 'true';
  t.after(() => {
    if (original === undefined) delete process.env.LANGASG_LIVE_VOTING;
    else process.env.LANGASG_LIVE_VOTING = original;
  });
  t.mock.method(api, 'asUser', () => ({
    requestJira: async (route: Route, options: RequestInit) => {
      const path = new URL(route.value, 'https://fixture.invalid').pathname;
      const signal = options.signal ?? new AbortController().signal;
      assert.equal(options.method ?? 'GET', 'GET');
      if (path === '/rest/api/3/issueLinkType') return Response.json(await site.reader.linkTypes(signal));
      assert.match(path, /^\/rest\/api\/3\/issue\/PAY-\d+$/);
      return Response.json(await site.reader.issue(path.split('/').pop()!, signal));
    },
  }));
  t.mock.method(kvs, 'get', async (key: string) => {
    await hook('before:' + key);
    const row = await site.store.get(key);
    await hook('after:' + key);
    return row && { value: row.value, createdAt: row.createdAt, expireTime: new Date(row.expiresAt).toISOString() };
  });
}

function reopen(site: Site) {
  const target = site.data.get('PAY-40')!;
  target.fields.status = { name: 'Open', id: '1', statusCategory: { key: 'new' } };
  target.fields.updated = '2026-12-19T12:02:00Z';
  target.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '11' }] };
}

for (const handler of ['checkReviewStatus', 'explainRelease'] as const) {
  test('action ' + handler + ': reopen during the first KVS read after the scan', async t => {
    const site = setup(checkoutGraph('111'));
    const {revision} = await pair(site, 'APPROVE');
    site.reads.length = 0;
    let changed = false;
    fakeForge(t, site, async () => {
      if (changed) return;
      assert.equal(site.reads.length, 8);
      changed = true;
      reopen(site);
    });
    const stale = await agent[handler](input, actor);
    assert.ok(changed && stale.ok);
    assert.equal(stale.revision, revision);
    assert.equal(stale.readyNow, null);
    assert.match(stale.verdict, /readiness (?:remains|is) unverified/);
    assert.match(stale.reviewStatement!, /Current readiness is unverified/);
    assert.equal(stale.review?.join, 'BOTH_APPROVE');
    assert.equal(stale.reviewOpen, true);
    assert.equal(site.data.get('PAY-40')!.fields.status.name, 'Open');
    const current = await agent.checkReviewStatus(input, actor);
    assert.ok(current.ok);
    assert.notEqual(current.revision, revision);
    assert.equal(current.review.state, 'blocked');
    assert.equal(current.review.join, undefined);
    t.diagnostic(JSON.stringify({verdict: stale.verdict, flag: stale.readyNow, join: stale.review.join,
      next: current.verdict}));
  });
}

for (const ordering of ['later-scan', 'later-arrival'] as const) {
  test('action: stale BOTH_APPROVE on one revision if preferring ' + ordering, async t => {
    const site = setup(checkoutGraph('111'));
    const old = await pair(site, 'APPROVE');
    const key = [...site.store.data].find(([k, row]) => k.startsWith(ROUND_PREFIX) &&
      (row.value as { id?: string }).id === old.roundId)![0];
    // Pause before the first current-bucket lookup, or after capturing the
    // same point read in stillActive. The KVS operations remain linearizable.
    let resume!: () => void, pause!: () => void;
    const paused = new Promise<void>(resolve => { pause = resolve; });
    const resumed = new Promise<void>(resolve => { resume = resolve; });
    let checkpoints = 0;
    fakeForge(t, site, async point => {
      const before = ordering === 'later-scan';
      if (point !== (before ? 'before:' : 'after:') + key) return;
      if (++checkpoints === (before ? 1 : 2)) {
        pause();
        await resumed;
      }
    });
    const run = () => agent.checkReviewStatus(input, actor);
    const a = run();
    await Promise.race([paused, a.then(() => { throw new Error('Missed KVS pause'); })]);
    await tick(5); // separate the scan timestamps
    async function replace() {
      await reportRetained(site.store, async () => [{accountId: assignee.viewer, status:'updated'}], site.store.now);
      const next = await pair(site, 'HOLD');
      assert.notEqual(next.roundId, old.roundId);
      assert.equal(next.revision, old.revision);
    }
    if (ordering === 'later-arrival') await replace();
    const second = await run();
    if (ordering === 'later-scan') await replace();
    resume();
    const first = await a;
    const control = await run();
    assert.ok(first.ok && second.ok && control.ok);
    assert.ok(first.scannedAt < second.scannedAt);
    assert.ok([first, second, control].every(r => r.revision === old.revision && r.readyNow === null && r.readiness === 'unverified' && !r.deploymentAuthorized));
    assert.equal(control.review.join, 'BOTH_HOLD');
    const stale = ordering === 'later-scan' ? second : first;
    const latest = stale === first ? second : first;
    assert.equal(stale.review.join, 'BOTH_APPROVE');
    assert.equal(latest.review.join, 'BOTH_HOLD');
    assert.notEqual(stale.reviewEvidence, latest.reviewEvidence);
    assert.equal(latest.reviewEvidence, control.reviewEvidence);
    assert.ok(!JSON.stringify(stale).includes(old.roundId));
    const mismatch = await agent.checkReviewStatus({ ...input, expectedRevision: old.revision,
      expectedReviewEvidence: stale.reviewEvidence }, actor);
    assert.ok(!mismatch.ok && !('review' in mismatch));
    assert.match(mismatch.message, /observations differ/);
    assert.deepEqual(Object.keys(stale.review).sort(), ['count','join','state']);
    t.diagnostic(JSON.stringify({sameRevision:true, firstScanLastArrival:first.review.join,
      secondScanFirstArrival:second.review.join, afterBoth:control.review.join}));
  });
}

// A successful status request and a successful proof request agree on the full
// revision. The approved pair and actual readiness never coexist in this run.
test('status and proof with one revision can describe a release that was never both ready and approved', async t => {
  const site = setup(checkoutGraph('111'));
  site.store.time = Date.now();
  const initial = await site.guarded.analyze(assignee, analyzeInput);
  assert.ok(initial.ok);
  const req = {...analyzeInput, revision: initial.revision, confirmation: initial.confirmation, choice:'APPROVE'};
  const a = await site.guarded.cast(assignee, req);
  const roundId = a.analysis?.review.roundId;
  assert.ok(a.status === 'saved' && roundId && a.analysis?.review.count === 1);
  const pending = await site.guarded.analyze(reporter, analyzeInput);
  assert.ok(pending.ok && pending.review.roundId === roundId);
  const row = 'vote:v1:' + roundId + ':reporter';
  const timeline: Array<[string,boolean,boolean]> = [];
  function record(stage:string) {
    const current = site.data.get('PAY-40')!.fields.status.statusCategory.key === 'done';
    const both = site.store.data.has(row);
    timeline.push([stage, current, both]);
    assert.ok(!both || !current);
  }
  let insertedAt = '';
  let ran = false;
  fakeForge(t, site, async () => {
    if (ran) return;
    ran = true;
    record('after status Jira reads');
    await tick(10);
    site.store.time = Date.now();
    const put = site.store.put.bind(site.store);
    site.store.put = async (key, val, ttl, policy) => {
      assert.equal(key, row);
      reopen(site);
      record('reopen before second insert');
      await put(key, val, ttl, policy);
      record('second insert');
    };
    const b = await site.guarded.cast(reporter, {...req, roundId, confirmation: pending.confirmation});
    assert.ok(b.status === 'saved' && b.receipt && b.analysis?.source === 'receipt');
    insertedAt = b.receipt.at;
  });
  const proof = await agent.inspectPlanProof(input, actor);
  assert.ok(proof.ok && !ran);
  record('after proof');
  const status = await agent.checkReviewStatus(input, actor);
  assert.ok(status.ok && ran);
  record('status returns');
  assert.equal(status.reviewOpen, true);
  assert.equal(status.review.join, 'BOTH_APPROVE');
  assert.equal(status.revision, proof.revision);
  assert.equal(status.readyNow, null);
  assert.ok(status.scannedAt < insertedAt && insertedAt <= status.reviewObservedAt);
  const next = await agent.checkReviewStatus(input, actor);
  assert.ok(next.ok && next.review.state === 'blocked' && next.revision !== proof.revision);
  t.diagnostic(JSON.stringify({columns:['event','actualGate','twoVotes'], timeline,
    sameRevision:true, scanPrecedesSecondBallot:true, status:status.review, next:next.review}));
});

test('control: voting off cannot surface a stored pair through either action', async t => {
  const site = setup(checkoutGraph('111'));
  await pair(site,'APPROVE');
  fakeForge(t,site,async()=>{throw new Error('unexpected store read')});
  process.env.LANGASG_LIVE_VOTING = 'false';
  for(const call of [agent.checkReviewStatus,agent.explainRelease]) {
    const v=await call(input,actor);
    assert.ok(v.ok && v.reviewOpen);
    assert.deepEqual(v.review,{state:'disabled'});
    assert.equal(v.readyNow,null);
  }
});

test('a panel check also rejects a same-outcome replacement on the same Jira revision', async t => {
  const site = setup(checkoutGraph('111'));
  const old = await pair(site, 'APPROVE');
  fakeForge(t, site, async () => {});
  const panel = await site.guarded.analyze(assignee, analyzeInput);
  assert.ok(panel.ok && panel.reviewEvidence);
  const request = { ...input, expectedRevision: panel.revision, expectedReviewEvidence: panel.reviewEvidence };
  const before = await agent.checkReviewStatus(request, actor);
  assert.ok(before.ok && before.review.join === 'BOTH_APPROVE');
  assert.equal(before.reviewEvidence, panel.reviewEvidence);
  await reportRetained(site.store, async () => [{ accountId: assignee.viewer, status: 'updated' }], site.store.now);
  const next = await pair(site, 'APPROVE');
  assert.equal(next.revision, old.revision);
  assert.notEqual(next.roundId, old.roundId);
  for (const tool of [agent.explainRelease, agent.checkReviewStatus]) {
    const result = await tool(request, actor);
    assert.ok(!result.ok && !('review' in result));
    assert.match(result.message, /observations differ/);
  }
});
