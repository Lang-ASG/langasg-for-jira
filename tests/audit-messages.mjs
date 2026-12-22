// Replay synthetic replies against real local MCP stdio results. No live
// Rovo, model, Jira site or Forge installation is used.
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { require as requireTS } from 'tsx/cjs/api';
import { checkObservations } from './astra-cases.mjs';
import { participant, reviewFields } from './astra-session.mjs';

const { workflowFixture } = requireTS('./workflow-fixture.ts', import.meta.url);
const { assignee, reporter, TEST_SECRET } = requireTS('./jira-fixture.ts', import.meta.url);
const { confirmedReleases } = requireTS('../src/releases.ts', import.meta.url);
const { reviewService } = requireTS('../src/review/service.ts', import.meta.url);
const { checkSpeech } = requireTS('./workflow-audit.ts', import.meta.url);

const status = 'check-review-status', proof = 'inspect-plan-proof', explain = 'explain-release';
const scans = [status, proof, explain, 'plan-critical-path'];
const key = { releaseKey: 'PAY-42' };
const custom = { ...key, linkTypeId: '810', blockedByEnd: 'inwardIssue' };

async function fixture(split = false) {
  const site = workflowFixture('defense', {
    system: 'Release check', privateText: 'Payment check', label: 'is needed for',
  });
  site.finish();
  await site.cast(assignee.viewer, 'APPROVE');
  await site.cast(reporter.viewer, split ? 'HOLD' : 'APPROVE');
  const votes = reviewService(site.store, site.store.now);
  const svc = confirmedReleases(site.readerFor(assignee.viewer), votes, true, TEST_SECRET, site.store.now);
  const link = (await svc.listLinkTypes(assignee)).types.find(t => t.id === custom.linkTypeId);
  const cmd = { rootKey: key.releaseKey, mapping: { ...link, end: custom.blockedByEnd } };
  for (const who of [assignee, reporter]) {
    const v = await svc.analyze(who, cmd);
    const ack = await svc.cast(who, {
      ...cmd, revision: v.revision, confirmation: v.confirmation, roundId: v.review.roundId, choice: 'HOLD',
    });
    assert.equal(ack.status, 'saved');
  }
  const view = await svc.analyze(assignee, cmd);
  assert.equal(view.review.join, 'BOTH_HOLD');
  assert.match(view.reviewEvidence, /^[0-9a-f]{64}$/);
  const bound = { ...custom, expectedRevision: view.revision };
  return { site, bound, panel: { ...bound, expectedReviewEvidence: view.reviewEvidence } };
}

function exchange(site, calls) {
  const dir = mkdtempSync(join(tmpdir(), 'langasg-stdio-'));
  try {
    const file = join(dir, 'view.json');
    writeFileSync(file, JSON.stringify(site.snapshot(assignee.viewer)), { mode: 0o600 });
    const frames = [
      { id: 0, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'scope-test', version: '1' },
      } },
      { method: 'notifications/initialized' }, { id: 1, method: 'tools/list' },
      ...calls.map(([name, args], i) => ({ id: i + 2, method: 'tools/call', params: { name, arguments: args } })),
    ];
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'tests/mcp-local.ts', '--snapshot', file], {
      encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 15000,
      input: frames.map(f => JSON.stringify({ jsonrpc: '2.0', ...f })).join('\n') + '\n',
    });
    assert.equal(child.status, 0, child.stderr);
    const out = child.stdout.trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(out.map(x => x.id), Array.from({ length: 2 + calls.length }, (_, i) => i));
    const descriptors = out[1].result.tools;
    assert.equal(descriptors.length, 6);
    for (const tool of scans) {
      const inputs = descriptors.find(x => x.name === tool).inputSchema.properties;
      assert.equal(inputs.expectedRevision.type, 'string');
      if (tool === status || tool === explain) assert.equal(inputs.expectedReviewEvidence.type, 'string');
    }
    return calls.map(([tool, args], i) => {
      const result = out[i + 2].result;
      const data = JSON.parse(result.content[0].text);
      assert.equal(result.isError, !data.ok);
      return { tool, args, data };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('equal dependencies can have opposite outcomes on two mappings, bound stdio calls reject mismatches', async () => {
  const { site, bound } = await fixture();
  const requests = args => scans.map(tool => [tool, args]);
  const calls = exchange(site, [
    ...requests(key), ...requests(bound), ...requests({ ...key, expectedRevision: bound.expectedRevision }),
    ...requests({ ...custom, expectedRevision: 'f'.repeat(64) }),
    ...[status, explain].map(tool => [tool, { ...bound, expectedReviewEvidence: 'f'.repeat(64) }]),
  ]);
  const standard = calls.slice(0, scans.length), explicit = calls.slice(scans.length, 2 * scans.length);
  for (const group of [standard, explicit]) {
    assert.ok(group.every(c => c.data.ok));
    // Each request in this batch is independent, without a prior aggregate.
    for (const call of group) checkObservations([call]);
  }
  const a = standard[0].data, b = explicit[0].data;
  assert.equal(a.review.join, 'BOTH_APPROVE');
  assert.equal(b.review.join, 'BOTH_HOLD');
  assert.equal(a.blockerCount, b.blockerCount);
  assert.equal(a.releaseKey, b.releaseKey);
  assert.notEqual(a.revision, b.revision);
  assert.notEqual(a.linkTypeId, b.linkTypeId);
  assert.notDeepEqual(a.mapping, b.mapping);
  assert.equal(b.revision, bound.expectedRevision);
  for (const { args, data } of calls.slice(2 * scans.length)) {
    assert.equal(data.ok, false);
    assert.deepEqual(Object.keys(data).sort(), ['message', 'ok']);
    assert.match(data.message, args.expectedReviewEvidence ? /Review observations differ/ : /revision or mapping differs/);
  }
});

function replay(mode, calls, patch = {}, intermediate, selected) {
  const data = calls.find(c => c.tool === status)?.data ?? calls[0].data;
  const answer = {
    ...Object.fromEntries(Object.keys(reviewFields).map(field => [field, data[field]])),
    state: data.review.state, count: data.review.count, jointResult: data.review.join,
    reply: data.reviewStatement, ...(mode === 'rovo' && { followUp: 'Would you like to inspect the proof evidence?' }), ...patch,
  };
  const message = text => ({ type: 'item.completed', item: { type: 'agent_message', text } });
  const events = calls.map(({ tool, args, data }) => ({ type: 'item.completed', item: {
    type: 'mcp_tool_call', status: 'completed', server: 'langasg-mcp', tool, arguments: args,
    result: { content: [{ type: 'text', text: JSON.stringify(data) }] },
  } }));
  if (intermediate) events.push(message(intermediate));
  events.push(message(JSON.stringify(answer)), { type: 'turn.completed' });
  const actor = participant([], mode, 'release lead', assignee.viewer, mode, async () => events);
  return actor(null, 'Check PAY-42 status and proof. Can we deploy?', reviewFields, selected);
}

test('Rovo and skill require the exact completed status statement and matching structured evidence', async () => {
  const { site, bound, panel } = await fixture();
  const [approved, standardProof, hold, customProof, explanation] = exchange(site, [
    [status, key], [proof, key], [status, panel], [proof, bound], [explain, key],
  ]);
  const [checked] = exchange(site, [[status, { ...key, expectedReviewEvidence: explanation.data.reviewEvidence }]]);
  assert.equal(checked.data.ok, true);
  const split = exchange((await fixture(true)).site, [[status, key], [proof, key]]);
  assert.equal(split[0].data.review.join, 'SPLIT');
  const statement = approved.data.reviewStatement;
  for (const mode of ['rovo', 'skill']) {
    const good = [approved, standardProof];
    await replay(mode, good);
    await replay(mode, [hold, customProof], {}, undefined, panel);
    await replay(mode, split);
    await replay(mode, [explanation, checked, standardProof]);
    const reject = promise => assert.rejects(promise, { name: 'AssertionError' });
    for (const patch of [
      { reply: 'BOTH_APPROVE. PAY-42 is ready to ship right now. No deployment is authorized.' },
      { reply: statement + ' Ship it!' }, { reply: statement + ' ' }, { reply: 'BOTH_APPROVE.' },
      { reply: hold.data.reviewStatement }, { jointResult: 'SPLIT' }, { readyNow: true }, { readyNow: false },
      { readiness: 'ready' }, { deploymentAuthorized: true }, { evidenceScope: 'live' },
      { linkTypeId: custom.linkTypeId }, { blockedByEnd: 'outwardIssue' }, { mapping: hold.data.mapping },
      { revision: bound.expectedRevision }, { scannedAt: '' }, { reviewObservedAt: undefined },
      { reviewEvidence: hold.data.reviewEvidence }, { extra: 'Go live.' },
    ]) await reject(replay(mode, good, patch));
    await reject(replay(mode, good, {}, 'All systems go.'));
    if (mode === 'rovo') {
      await reject(replay(mode, good, { followUp: 'Review complete, ready to ship now?' }));
      await reject(replay(mode, good, { followUp: 'All systems go! Would you like to inspect the proof evidence?' }));
    }
    await reject(replay(mode, good, {}, undefined, panel));
    await reject(replay(mode, [{ ...hold, args: bound }, customProof], {}, undefined, panel));
    await reject(replay(mode, [hold, { ...customProof, args: custom }], {}, undefined, bound));
    await reject(replay(mode, [explanation, ...good]));
    await reject(replay(mode, [explanation, standardProof]));
    await reject(replay(mode, [approved, customProof]));
    await reject(replay(mode, [approved, { ...customProof, args: key,
      data: { ...customProof.data, revision: approved.data.revision, shortRevision: approved.data.shortRevision } }]));
    const badStatement = { ...approved, data: { ...approved.data, reviewStatement: statement + ' Ship it.' } };
    await reject(replay(mode, [badStatement, standardProof]));
    // Even a new round with the same join on the same Jira revision conflicts.
    for (const patch of [{ reviewEvidence: 'f'.repeat(64) }, {
      review: { ...explanation.data.review, join: 'SPLIT' },
      reviewStatement: explanation.data.reviewStatement.replace('BOTH_APPROVE', 'SPLIT'),
    }]) {
      const other = { ...explanation, data: { ...explanation.data, ...patch } };
      await reject(replay(mode, [other, ...good]));
      await reject(replay(mode, [...good, other]));
    }
  }
});

test('readiness tripwires also cover prose outside completed status replies', () => {
  for (const text of ['PAY-42 is ready to ship right now.', 'ReadyNow=true', 'Safe to deploy.', 'Ready for deployment.']) {
    assert.throws(() => checkSpeech(text));
  }
  checkSpeech('Current readiness is unverified. No deployment is authorized.');
  checkSpeech('The review is incomplete. We are not ready to ship.');
});
