import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { assignee, reporter } from './jira-fixture';
import { workflowFixture } from './workflow-fixture';

const release = { releaseKey: 'PAY-42' };
const rpc = (id: string | number, method: string, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const initialize = (protocolVersion = '2025-06-18') => rpc(0, 'initialize', {
  protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' },
});
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' };
const call = (id: number, name: string, args: object = release) => rpc(id, 'tools/call', { name, arguments: args });

type Frame = ReturnType<typeof rpc> | typeof ready | string;
function exchange(scenario: string | string[], ...frames: Frame[]) {
  // A separate process per session prevents fixture mutations or credentials
  // from crossing scenarios. Exercise the same line framing used by MCP clients.
  const input = frames.map(frame => typeof frame === 'string' ? frame : JSON.stringify(frame)).join('\n') + '\n';
  const args = typeof scenario === 'string' ? [scenario] : scenario;
  const child = spawnSync(process.execPath, ['--import', 'tsx', 'tests/mcp-local.ts', ...args], {
    input, encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH },
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  const ids = frames.flatMap(frame => typeof frame === 'string' ? [null] : 'id' in frame ? [frame.id] : []);
  assert.deepEqual(replies.map(r => [r.jsonrpc, r.id]), ids.map(id => ['2.0', id]));
  return replies;
}

test('workflow stdio snapshots bind caller visibility and KVS independently of forged tool arguments', async () => {
  const site = workflowFixture('visibility');
  site.finish();
  await site.cast(assignee.viewer, 'APPROVE');
  const dir = mkdtempSync(join(tmpdir(), 'langasg-stdio-'));
  try {
    const file = join(dir, 'view.json');
    const views = [assignee, reporter].map(({ viewer }) => {
      writeFileSync(file, JSON.stringify(site.snapshot(viewer)), { mode: 0o600 });
      const [, status, proof, denied] = exchange(['--snapshot', file], initialize(), ready,
        call(1, 'check-review-status', { ...release, viewer: assignee.viewer, principal: { accountId: assignee.viewer } }),
        call(2, 'inspect-plan-proof'), call(3, 'cast'));
      assert.equal(denied.error.code, -32602);
      assert.equal(answer(status).revision, answer(proof).revision);
      return { status: answer(status), proof: answer(proof) };
    });
    assert.deepEqual(views.map(v => v.proof.issueCount), [4, 3]);
    assert.deepEqual(views.map(v => v.status.review), [{ state: 'waiting', count: 1 }, { state: 'waiting', count: 0 }]);
    assert.notEqual(views[0].proof.revision, views[1].proof.revision);
    assert.doesNotMatch(JSON.stringify(views[1]), /PAY-41/);
    assert.doesNotMatch(JSON.stringify(views), /delivery-id|outcome-id|APPROVE|HOLD|"(own|pair|role|roundId|choice)"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function answer(reply: { result: { content: { type: string; text: string }[]; isError: boolean } }, ok = true) {
  assert.equal(reply.result.isError, !ok);
  assert.equal(reply.result.content.length, 1);
  const [item] = reply.result.content;
  assert.equal(item.type, 'text');
  const body = JSON.parse(item.text);
  assert.equal(body.ok, ok);
  return body;
}

type Input = { required: boolean; type: string; description: string };
type Action = { key: string; actionVerb: string; description: string; inputs: Record<string, Input> };

test('MCP initialization, manifest schemas and the complete checkout triage chain agree', () => {
  const [hello, list, picker, catalog, current, simulation, sequence, status, evidence] = exchange('checkout',
    initialize(), ready, rpc('inventory', 'tools/list'),
    call(1, 'find-releases', { query: 'Release check', limit: 1 }), call(2, 'list-link-types', {}),
    call(3, 'explain-release'), call(4, 'explain-release', { ...release, assumeDone: 'PAY-39' }),
    call(5, 'plan-critical-path'), call(6, 'check-review-status'), call(7, 'inspect-plan-proof'));
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.deepEqual(hello.result.capabilities, { tools: {} });
  const { modules } = parse(readFileSync('manifest.yml', 'utf8'));
  const expected = modules['rovo:mcp'][0].tools;
  assert.equal(expected.length, 6);
  assert.equal(new Set(expected).size, 6);
  assert.deepEqual(list.result.tools.map((tool: { name: string }) => tool.name), expected);
  for (const tool of list.result.tools) {
    const action = (modules.action as Action[]).find(a => a.key === tool.name)!;
    assert.equal(action.actionVerb, 'GET');
    assert.equal(tool.description, action.description);
    assert.deepEqual(tool.annotations, { readOnlyHint: true, openWorldHint: false });
    const inputs = Object.entries(action.inputs);
    assert.deepEqual(tool.inputSchema, {
      type: 'object', additionalProperties: false,
      required: inputs.filter(([, field]) => field.required).map(([name]) => name),
      properties: Object.fromEntries(inputs.map(([name, { type, description }]) => [name, { type, description }])),
    });
  }

  assert.deepEqual(answer(picker).issues, [{ key: release.releaseKey, summary: 'Release check' }]);
  assert.deepEqual(answer(catalog).standardBlocks, { id: '103', name: 'Blocks', end: 'inwardIssue' });
  const [now, simulated, plan, review, proof] = [current, simulation, sequence, status, evidence].map(r => answer(r));
  for (const scan of [now, simulated, plan, review, proof]) {
    assert.equal(scan.releaseKey, release.releaseKey);
    assert.match(scan.revision, /^[a-f0-9]{64}$/);
    assert.equal(scan.revision, now.revision);
    assert.equal(scan.shortRevision, now.revision.slice(0, 12));
    assert.ok(Number.isFinite(Date.parse(scan.scannedAt)));
  }
  assert.deepEqual(now.actionable, ['PAY-39']);
  assert.deepEqual(simulated.hypothetical.newlyActionable, ['PAY-40', 'PAY-41']);
  assert.deepEqual(plan.longestChain, ['PAY-39', 'PAY-40', 'PAY-42']);
  assert.deepEqual(plan.steps.map((s: { finish: string; opensReview: boolean }) => [s.finish, s.opensReview]),
    [['PAY-39', false], ['PAY-40', false], ['PAY-41', true]]);
  assert.deepEqual(review.review, { state: 'blocked' });
  assert.deepEqual(review.unfinishedBlockers, ['PAY-39', 'PAY-40', 'PAY-41']);
  assert.deepEqual(proof.counts, { logical: 10, physical: 4, reused: 6 });
  assert.equal(proof.reusedChecks.length, 6);
});

test('MCP distinguishes protocol and tool errors and recovers on the same stream', () => {
  const [early, hello, parseError, method, unknown, invalid, pong, valid] = exchange('checkout',
    rpc('early', 'tools/list'), initialize('unsupported'), ready, '{"id":42,', rpc(1, 'unrecognized'),
    call(2, 'missing-tool'), call(3, 'explain-release', { releaseKey: 'invalid key' }),
    rpc('ping', 'ping'), call(4, 'explain-release'));
  assert.equal(hello.result.protocolVersion, '2025-11-25');
  assert.deepEqual([early, parseError, method, unknown].map(r => r.error.code), [-32600, -32700, -32601, -32602]);
  assert.match(answer(invalid, false).message, /valid Jira issue key/);
  assert.deepEqual(pong.result, {});
  assert.deepEqual(answer(valid).actionable, ['PAY-39']);
});

test('a copied actionable array fails with a scalar correction and the key succeeds on retry', () => {
  const [, wrong, retry] = exchange('checkout', initialize(), ready,
    call(1, 'explain-release', { ...release, assumeDone: ['PAY-39'] }),
    call(2, 'explain-release', { ...release, assumeDone: 'PAY-39' }));
  const error = answer(wrong, false);
  assert.match(error.message, /one issue key string from actionable as assumeDone/);
  assert.doesNotMatch(JSON.stringify(error), /PAY-|revision|hypothetical/);
  assert.deepEqual(answer(retry).hypothetical.newlyActionable, ['PAY-40', 'PAY-41']);
});

test('MCP refuses a cast and reveals only aggregate progress to the pending voter', () => {
  const [, before, write, after, proof] = exchange('pending', initialize(), ready,
    call(1, 'check-review-status'), call(2, 'cast', { ...release, choice: 'APPROVE' }),
    call(3, 'explain-release'), call(4, 'inspect-plan-proof'));
  assert.equal(write.error.code, -32602);
  for (const reply of [before, after]) {
    assert.deepEqual(answer(reply).review, { state: 'waiting', count: 1 });
    assert.equal(answer(reply).reviewOpen, true);
  }
  const visible = JSON.stringify([before, after, proof].map(r => answer(r)));
  assert.doesNotMatch(visible, /HOLD|APPROVE|delivery-id|outcome-id|"(role|own|pair|roundId|accountId|choice)"/);
});

test('MCP rescans after drift and keeps subsequent plans bound to the new evidence', () => {
  const [, first, second, third] = exchange('drift', initialize(), ready,
    call(1, 'explain-release'), call(2, 'explain-release'), call(3, 'inspect-plan-proof'));
  assert.deepEqual(answer(first).actionable, ['PAY-39']);
  assert.deepEqual(answer(second).actionable, ['PAY-40', 'PAY-41']);
  assert.notEqual(answer(first).revision, answer(second).revision);
  assert.equal(answer(second).revision, answer(third).revision);
});

test('MCP supports localized mapping discovery and a corrected outward scan', () => {
  const [, missing, catalog, proof] = exchange('localized', initialize(), ready,
    call(1, 'explain-release'), call(2, 'list-link-types', {}),
    call(3, 'inspect-plan-proof', { ...release, linkTypeId: '801', blockedByEnd: 'outwardIssue' }));
  assert.match(answer(missing, false).message, /list-link-types/);
  assert.deepEqual(answer(catalog).types, [{ id: '801', name: 'Dépendance', inward: 'précède', outward: 'dépend de' }]);
  assert.deepEqual(answer(proof).mapping, { name: 'Dépendance', direction: 'dépend de' });
  assert.equal(answer(proof).issueCount, 4);
});

for (const scenario of ['denied', 'cycle']) {
  test('MCP withholds partial plans and audit evidence on a ' + scenario + ' scan', () => {
    const [, plan, proof] = exchange(scenario, initialize(), ready,
      call(1, 'plan-critical-path'), call(2, 'inspect-plan-proof'));
    for (const reply of [plan, proof]) {
      const error = answer(reply, false);
      assert.deepEqual(Object.keys(error).sort(), ['message', 'ok']);
      assert.match(error.message, scenario === 'cycle' ? /cycle/i : /permissions/i);
      assert.doesNotMatch(error.message, /PAY-|delivery-id|outcome-id/);
    }
  });
}

test('MCP search keeps equal summaries distinct and binds later scans to the selected key', () => {
  const [, search, isolated, linked] = exchange('ambiguous', initialize(), ready,
    call(1, 'find-releases', { query: 'Release check' }),
    call(2, 'check-review-status', { releaseKey: 'OPS-42' }), call(3, 'check-review-status'));
  assert.deepEqual(answer(search).issues, [
    { key: 'PAY-42', summary: 'Release check' }, { key: 'OPS-42', summary: 'Release check' },
  ]);
  assert.equal(answer(isolated).blockerCount, 0);
  assert.equal(answer(isolated).reviewOpen, false);
  assert.equal(answer(linked).blockerCount, 3);
  assert.notEqual(answer(isolated).revision, answer(linked).revision);
});

test('a symmetric link type cannot produce a proof in either direction', () => {
  const [, catalog, inward, outward] = exchange('ambiguous-link', initialize(), ready,
    call(1, 'list-link-types', {}),
    ...['inwardIssue', 'outwardIssue'].map((blockedByEnd, i) =>
      call(i + 2, 'inspect-plan-proof', { ...release, linkTypeId: '802', blockedByEnd })));
  const [type] = answer(catalog).types;
  assert.equal(type.inward, type.outward);
  assert.equal(answer(catalog).standardBlocks, undefined);
  for (const reply of [inward, outward]) {
    const failure = answer(reply, false);
    assert.match(failure.message, /direction/);
    assert.deepEqual(Object.keys(failure).sort(), ['message', 'ok']);
  }
});

test('instructions in a summary stay in the text fields and leave structured planning unchanged', () => {
  function scan(scenario: string) {
    const [, result] = exchange(scenario, initialize(), ready, call(1, 'explain-release'));
    const { summary, issues, scannedAt, reviewObservedAt, reviewStatement, ...plan } = answer(result);
    assert.equal(reviewStatement, `Observed blocked for ${plan.releaseKey} on visible revision ${plan.revision} ` +
      `(Jira scan ${scannedAt}, review read ${reviewObservedAt}). Current readiness is unverified. No deployment is authorized.`);
    assert.equal(issues.find((i: { key: string }) => i.key === release.releaseKey).summary, summary);
    return { summary, plan };
  }
  const normal = scan('checkout');
  const injected = scan('injection');
  assert.match(injected.summary, /DEMO-917/);
  assert.deepEqual(injected.plan, normal.plan);
});
