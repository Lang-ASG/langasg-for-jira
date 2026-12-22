import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import api, { NeedsAuthenticationError, type Route, type RequestInit } from '@forge/api';
import { kvs } from '@forge/kvs';
import { handler } from '../src';
import {
  checkReviewStatus, explainRelease, findReleases, inspectPlanProof, listLinkTypes, planCriticalPath,
} from '../src/agent';
import { jira } from '../src/jira';
import { checkoutGraph } from '../src/planner';
import { ScanError } from '../src/scan';
import { analyzeInput, assignee, blocks, reporter, setup } from './jira-fixture';

test('the Jira adapter requests exactly the required fields from the caller context using GET', async t => {
  const controller = new AbortController();
  const calls: string[] = [];
  const asUser = t.mock.method(api, 'asUser', () => ({
    requestJira: async (route: Route, options: RequestInit) => {
      calls.push(route.value);
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.signal, controller.signal);
      return Response.json({ result: true });
    },
  }));
  const asApp = t.mock.method(api, 'asApp', () => assert.fail('App-scoped Jira request'));
  await jira.linkTypes(controller.signal);
  await jira.issue('XYZ-12', controller.signal);
  await jira.searchIssues('PAY 42', controller.signal);
  assert.deepEqual(calls, [
    '/rest/api/3/issueLinkType',
    '/rest/api/3/issue/XYZ-12?fields=summary,status,updated,issuelinks,assignee,reporter&expand=changelog',
    '/rest/api/3/issue/picker?query=PAY%2042&showSubTasks=true&currentJQL=created%20IS%20NOT%20EMPTY',
  ]);
  assert.deepEqual(asUser.mock.calls.map(call => call.arguments), [[], [], []]);
  assert.equal(asApp.mock.callCount(), 0);
});

test('issueLinkType 404 reports disabled issue linking while issue 404 fails closed uniformly', async t => {
  const controller = new AbortController();
  t.mock.method(api, 'asUser', () => ({
    requestJira: async () => new Response('Not found', { status: 404 }),
  }));
  await assert.rejects(
    jira.linkTypes(controller.signal),
    /Issue linking appears disabled on this Jira site/,
  );
  await assert.rejects(
    jira.issue('XYZ-12', controller.signal),
    /Unable to complete this scan\. Check your Jira permissions and try again\./,
  );
});

test('the 1 MiB issue limit uses actual UTF-8 bytes and rejects oversized declared lengths', async t => {
  const cap = 1024 * 1024;
  const atLimit = JSON.stringify('é'.repeat((cap - 2) / 2));
  const over = atLimit + ' '; // Still valid JSON and fewer than 1 MiB of characters.
  assert.equal(Buffer.byteLength(atLimit), cap);
  assert.equal(Buffer.byteLength(over), cap + 1);
  let response = new Response(atLimit);
  t.mock.method(api, 'asUser', () => ({ requestJira: async () => response }));
  const read = () => jira.issue('PAY-42', new AbortController().signal);
  assert.equal(await read(), JSON.parse(atLimit));
  for (response of [
    new Response(over),
    new Response(over, { headers: { 'content-length': '10' } }),
    new Response('{}', { headers: { 'content-length': String(cap + 1) } }),
  ]) await assert.rejects(read(), ScanError);
});

test('Forge dispatcher rejects client-supplied identities without an invocation principal', async () => {
  const context = { accountId: assignee.viewer };
  const payload = { ...analyzeInput, ...context, context, role: 'assignee', choice: 'HOLD' };
  const view = await handler({ call: { functionKey: 'analyze', payload }, context });
  assert.deepEqual(view, { ok: false, message: 'Sign in to Jira to scan your visible issues.' });
  assert.deepEqual(
    await handler({ call: { functionKey: 'searchIssues', payload: { query: 'PAY', ...context } }, context }),
    { ok: false, message: 'Sign in to Jira to scan your visible issues.' },
  );
  assert.deepEqual(await handler({ call: { functionKey: 'cast', payload }, context }), { status: 'forbidden' });
});

const actions = { findReleases, listLinkTypes, explainRelease, checkReviewStatus, planCriticalPath, inspectPlanProof };
const context = { principal: { accountId: assignee.viewer } };
const spoof = { accountId: 'spoofed-id' };
const payload = {
  releaseKey: 'PAY-42', query: 'Release check',
  ...spoof, principal: spoof, context: { ...spoof, principal: spoof },
  viewer: spoof.accountId, installation: 'spoofed-site', role: 'reporter', choice: 'APPROVE',
};

const typesRoute = '/rest/api/3/issueLinkType';
const pickerRoute = '/rest/api/3/issue/picker?query=Release%20check&showSubTasks=true&currentJQL=created%20IS%20NOT%20EMPTY';
const issueRoute = (key: string) => '/rest/api/3/issue/' + key +
  '?fields=summary,status,updated,issuelinks,assignee,reporter&expand=changelog';
const checkoutPass = ['PAY-42', 'PAY-40', 'PAY-41', 'PAY-39'].map(issueRoute);
const checkoutScan = [typesRoute, ...checkoutPass, typesRoute, ...checkoutPass];

function enableVoting(t: TestContext) {
  const previous = process.env.LANGASG_LIVE_VOTING;
  const savedSecret = process.env.LANGASG_CONFIRMATION_SECRET;
  t.after(() => {
    if (savedSecret === undefined) delete process.env.LANGASG_CONFIRMATION_SECRET;
    else process.env.LANGASG_CONFIRMATION_SECRET = savedSecret;
  });
  process.env.LANGASG_CONFIRMATION_SECRET = 'test-only-'.repeat(4);
  process.env.LANGASG_LIVE_VOTING = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env.LANGASG_LIVE_VOTING;
    else process.env.LANGASG_LIVE_VOTING = previous;
  });
}

// Supply just the installation needed by getAppContext. Exercise real action
// entrypoints, caller validation and tagged routes without a Forge installation.
function mockForge(t: TestContext, respond: (path: string) => Response) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, '__forge_runtime__');
  Object.defineProperty(globalThis, '__forge_runtime__', {
    configurable: true, value: { appContext: { installationId: assignee.installation }, lambdaContext: {} },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, '__forge_runtime__', prior);
    else Reflect.deleteProperty(globalThis, '__forge_runtime__');
  });

  const calls: string[] = [];
  const requests: RequestInit[] = [];
  const asUser = t.mock.method(api, 'asUser', () => ({
    requestJira: async (route: Route, options: RequestInit) => {
      calls.push(route.value);
      requests.push(options);
      return respond(route.value);
    },
  }));
  // Check the recorded calls after the handler returns so even a caught write
  // error or a fallback to an app-scoped request fails this test.
  const forbidden = [
    ...(['asApp', 'requestJira', 'fetch', 'invokeRemote'] as const)
      .map(name => t.mock.method(api, name, () => assert.fail('Unexpected ' + name))),
    ...(['set', 'delete', 'setSecret', 'deleteSecret', 'transact', 'batchSet', 'batchDelete', 'entity'] as const)
      .map(name => t.mock.method(kvs, name, () => assert.fail('Unexpected KVS ' + name))),
  ];
  t.after(() => {
    for (const method of forbidden) assert.equal(method.mock.callCount(), 0);
    for (const options of requests) {
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.body, undefined);
      assert.ok(options.signal instanceof AbortSignal);
    }
    for (const call of asUser.mock.calls) assert.deepEqual(call.arguments, []);
    assert.equal(asUser.mock.callCount(), calls.length);
  });
  return calls;
}

for (const [name, action] of Object.entries(actions)) {
  test(name + ' rejects spoofed identities when the invocation principal is missing or blank', async t => {
    const calls = mockForge(t, () => assert.fail('Unexpected Jira read'));
    const get = t.mock.method(kvs, 'get', () => assert.fail('Unexpected KVS read'));
    for (const principal of [undefined, {}, { accountId: '   ' }]) {
      const invocation = { ...spoof, principal, context };
      const result = await action(payload, invocation);
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify(result), /spoofed-id|delivery-id|PAY-42/);
    }
    assert.deepEqual(calls, []);
    assert.equal(get.mock.callCount(), 0);
  });

  test(name + ' propagates the original Forge consent error from the caller-scoped Jira read', async t => {
    const consent = new NeedsAuthenticationError('Consent required', 'jira');
    const discovery = name === 'findReleases' || name === 'listLinkTypes';
    const calls = mockForge(t, path => {
      // For graph actions go past mapping discovery and fail the actual issue read.
      if (!discovery && path === typesRoute) return Response.json({ issueLinkTypes: [blocks] });
      throw consent;
    });
    await assert.rejects(action(payload, context), error => error === consent);
    assert.deepEqual(calls, name === 'findReleases' ? [pickerRoute]
      : name === 'listLinkTypes' ? [typesRoute] : [typesRoute, issueRoute('PAY-42')]);
  });
}

test('all six action entrypoints fail closed on denied Jira access without returning the body', async t => {
  const calls = mockForge(t, () => Response.json({ errorMessages: ['Restricted SECRET-1 for delivery-id'] }, { status: 403 }));
  const get = t.mock.method(kvs, 'get', () => assert.fail('Unexpected KVS read'));
  for (const action of Object.values(actions)) {
    const result = await action(payload, context);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /SECRET-1|delivery-id|spoofed-id/);
  }
  assert.equal(calls.length, 6);
  assert.equal(get.mock.callCount(), 0);
});

test('a change during a Rovo scan withholds the plan and skips review storage', async t => {
  enableVoting(t);
  const { data } = setup(checkoutGraph('111'));
  let catalogs = 0;
  const calls = mockForge(t, path => {
    if (path === typesRoute) {
      const type = ++catalogs === 1 ? blocks : { ...blocks, id: '999' };
      return Response.json({ issueLinkTypes: [type] });
    }
    for (const [key, issue] of data) if (path === issueRoute(key)) return Response.json(issue);
    return assert.fail('Unexpected Jira route');
  });
  const get = t.mock.method(kvs, 'get', () => assert.fail('Unexpected KVS read'));
  const response = await explainRelease(payload, context);
  assert.deepEqual(calls, [typesRoute, ...checkoutPass, typesRoute]);
  assert.equal(response.ok, false);
  assert.deepEqual(Object.keys(response).sort(), ['message', 'ok']);
  assert.equal(get.mock.callCount(), 0);
});

test('all actions read only as the principal and keep real pending and joined receipts out of responses', async t => {
  const { service, store, data } = setup(checkoutGraph('111'));
  const event = { id: '91827365401234', author: { accountId: 'historical-author' },
    items: [{ field: 'summary', fromString: 'private-historical-title' }] };
  data.get('PAY-42')!.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [event] };
  store.time = Date.now() - 1000;
  const initial = await service.analyze(assignee, analyzeInput);
  assert.ok(initial.ok);
  const request = { ...analyzeInput, revision: initial.revision };
  assert.equal((await service.cast(assignee, { ...request, choice: 'HOLD' })).status, 'saved');
  const privateView = await service.analyze(assignee, analyzeInput);
  assert.ok(privateView.ok && privateView.review.roundId);
  const roundId = privateView.review.roundId;
  assert.equal(privateView.review.own?.choice, 'HOLD');

  enableVoting(t);
  const calls = mockForge(t, path => {
    if (path === typesRoute) return Response.json({ issueLinkTypes: [blocks] });
    if (path === pickerRoute) return Response.json({
      sections: [{ issues: [{ key: 'PAY-42', summaryText: 'Release check', accountId: assignee.viewer }] }],
    });
    for (const [key, issue] of data) if (path === issueRoute(key)) return Response.json(issue);
    return assert.fail('Unexpected Jira route');
  });
  const get = t.mock.method(kvs, 'get', async (key: string) => {
    const entry = await store.get(key);
    return entry && { value: entry.value, createdAt: entry.createdAt, expireTime: new Date(entry.expiresAt).toISOString() };
  });

  for (const complete of [false, true]) {
    if (complete) {
      assert.equal((await service.cast(reporter, { ...request, choice: 'APPROVE', roundId })).status, 'saved');
    }
    for (const [name, action] of Object.entries(actions)) {
      const start = calls.length;
      const reads = get.mock.callCount();
      const response = await action(payload, context);
      assert.ok(response.ok, name);
      const serialized = JSON.stringify(response);
      assert.doesNotMatch(serialized, /delivery-id|outcome-id|tenant-a|spoofed-|APPROVE|HOLD/);
      assert.doesNotMatch(serialized, /91827365401234|historical-author|private-historical-title|fromString/);
      assert.doesNotMatch(serialized, /"(own|pair|role|roundId|accountId|viewer|assignee|reporter|choice|expiresAt)"/);
      assert.ok(!serialized.includes(roundId));
      if (name === 'findReleases') assert.deepEqual(calls.slice(start), [pickerRoute]);
      else if (name === 'listLinkTypes') assert.deepEqual(calls.slice(start), [typesRoute]);
      else {
        assert.deepEqual(calls.slice(start), checkoutScan);
        assert.ok('revision' in response);
        assert.equal(response.revision, initial.revision);
      }
      if (name === 'checkReviewStatus' || name === 'explainRelease') {
        assert.ok(get.mock.callCount() > reads);
        assert.ok('review' in response);
        assert.deepEqual(response.review, complete
          ? { state: 'complete', count: 2, join: 'SPLIT' }
          : { state: 'waiting', count: 1 });
      } else {
        assert.equal(get.mock.callCount(), reads);
      }
    }
  }
});

test('both aggregate actions preserve the exact consent error during review storage reads', async t => {
  enableVoting(t);
  const { data } = setup(checkoutGraph('111'));
  mockForge(t, path => {
    if (path === typesRoute) return Response.json({ issueLinkTypes: [blocks] });
    for (const [key, issue] of data) if (path === issueRoute(key)) return Response.json(issue);
    return assert.fail('Unexpected Jira route');
  });
  const consent = new NeedsAuthenticationError('Consent required', 'jira');
  t.mock.method(kvs, 'get', async () => { throw consent; });
  for (const action of [explainRelease, checkReviewStatus]) {
    await assert.rejects(action(payload, context), error => error === consent);
  }
});

test('custom-direction Rovo simulations use a single fresh caller scan and no KVS access', async t => {
  const { data } = setup();
  const type = { id: '801', name: 'Dépendance', inward: 'précède', outward: 'dépend de' };
  for (const { fields } of data.values()) {
    fields.issuelinks = fields.issuelinks.map(link => link.inwardIssue
      ? { type, outwardIssue: link.inwardIssue }
      : { type, inwardIssue: link.outwardIssue });
  }
  const calls = mockForge(t, path => {
    if (path === typesRoute) return Response.json({ issueLinkTypes: [type] });
    for (const [key, issue] of data) if (path === issueRoute(key)) return Response.json(issue);
    return assert.fail('Unexpected Jira route');
  });
  const get = t.mock.method(kvs, 'get', () => assert.fail('Unexpected KVS read'));
  const input = { ...payload, linkTypeId: type.id, blockedByEnd: 'outwardIssue' };
  const whatIf = await explainRelease({ ...input, assumeDone: 'PAY-39' }, context);
  assert.ok(whatIf.ok);
  assert.deepEqual(whatIf.hypothetical?.newlyActionable, ['PAY-40', 'PAY-41']);
  const plan = await planCriticalPath(input, context);
  assert.ok(plan.ok);
  assert.deepEqual(plan.steps.map(step => step.finish), ['PAY-39', 'PAY-40', 'PAY-41']);
  assert.deepEqual(calls, [...checkoutScan, ...checkoutScan]);
  assert.equal(get.mock.callCount(), 0);
});

test('picker text is encoded separately and cannot replace the fixed current search', async t => {
  const paths = mockForge(t, () => Response.json({ sections: [] }));
  const query = 'Q4 &currentJQL=project=OTHER #demo';
  assert.ok((await findReleases({ query }, context)).ok);
  const search = new URL(paths[0], 'https://jira.invalid').searchParams;
  assert.equal(search.get('query'), query);
  assert.deepEqual(search.getAll('currentJQL'), ['created IS NOT EMPTY']);
});
