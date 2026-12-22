import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { checkoutGraph } from '../src/planner';
import { manifestOf } from '../src/review/evidence';
import { ballotKey, ROUND_PREFIX, WEEK } from '../src/review/storage';
import { scan } from '../src/scan';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

type Site = ReturnType<typeof setup>;
const { rootKey, mapping } = analyzeInput;

// Every initial observation would authorize this exact ballot. Keep Jira's
// issue timestamp unchanged so only the validation reads reveal the change.
const changes: [string, (site: Site) => void][] = [
  ['reporter deactivated', ({ data }) => { data.get(rootKey)!.fields.reporter.active = false; }],
  ['assignee replaced', ({ data }) => { data.get(rootKey)!.fields.assignee.accountId = 'new'; }],
  ['shared blocker unreadable', ({ data }) => { data.delete('PAY-39'); }],
  ['only the shared blocker history changed', ({ data }) => {
    data.get('PAY-39')!.changelog = {
      startAt: 0, maxResults: 100, total: 2, histories: [{ id: '1001' }, { id: '1002' }],
    };
  }],
  ['link mapping changed', ({ types }) => { types[0] = { ...types[0], inward: 'requires' }; }],
];

for (const [label, change] of changes) {
  for (const first of [true, false]) {
    test(`validation stops the ${first ? 'first' : 'second'} ballot when ${label}`, async t => {
      const site = setup(checkoutGraph('111'));
      const { reader, service, store } = site;
      const view = await service.analyze(assignee, analyzeInput);
      assert.ok(view.ok && view.plan.reviewOpen);
      const request = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
      let roundId: string | undefined;
      if (!first) {
        const saved = await service.cast(assignee, request);
        assert.ok(saved.status === 'saved' && saved.analysis?.review.roundId);
        roundId = saved.analysis.review.roundId;
      }

      const before = structuredClone(store.data);
      const put = t.mock.method(store, 'put');
      const issue = reader.issue;
      let changed = false;
      reader.issue = async (key, signal) => {
        const response = await issue(key, signal);
        // PAY-39 is the final issue discovered. The reader already cloned it.
        if (key === 'PAY-39' && !changed) {
          change(site);
          changed = true;
        }
        return response;
      };
      const result = await service.cast(first ? assignee : reporter, { ...request, roundId });
      assert.ok(changed);
      assert.equal(put.mock.callCount(), 0);
      assert.deepEqual(result, { status: 'incomplete' });
      assert.deepEqual(store.data, before);
    });
  }
}

for (const version of ['v1', 'v2', 'v3']) {
  test(`an unexpired ${version} ballot cannot authorize or contribute to a validated review`, async () => {
    const { reader, service, store } = setup(checkoutGraph('111'));
    // Keep the original manifest shape. Rewriting the policy in a current
    // manifest would accidentally add evidence that legacy ballots never had.
    const { snapshot } = await scan(reader, assignee, rootKey, { mapping });
    const { historyDigest, ...legacy } = manifestOf(snapshot);
    assert.equal(legacy.policy, 'langasg.jira.release.v4');
    assert.match(historyDigest, /^[a-f0-9]{64}$/);
    const manifest = { ...(version === 'v3' ? manifestOf(snapshot) : legacy), policy: 'langasg.jira.release.' + version };
    const revision = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    assert.equal(revision, version === 'v3'
      ? '92d2839ffcd72742fb6c34f2102f2a7a7544ed1c9a37dd5fec3742079c00c0ce'
      : version === 'v1'
      ? '978b7713d2c084f0de495dd659d2942eb1f327c587781b10ee93db7017c14cb6'
      : '37ffeab5b495ad50fd41a9a8ea54c4070bbfe8894550d0df32993fd1ea8606dc');
    const opened = store.now();
    const deadline = opened + WEEK;
    const roundId = 'legacy-round';
    const key = ROUND_PREFIX + revision + ':' + Math.floor(opened / WEEK);
    await store.put(key, { id: roundId, manifest, opened, deadline }, WEEK / 1000, 'FAIL_IF_EXISTS');
    await store.put(ballotKey(roundId, 'assignee'), {
      choice: 'APPROVE', at: new Date(opened).toISOString(), deadline,
    }, WEEK / 1000, 'FAIL_IF_EXISTS');

    const view = await service.analyze(reporter, analyzeInput);
    assert.ok(view.ok && view.plan.reviewOpen);
    assert.notEqual(view.revision, revision);
    assert.deepEqual(view.review, { state: 'waiting', count: 0, role: 'reporter' });
    const stale = { ...analyzeInput, revision, roundId, choice: 'APPROVE' };
    assert.deepEqual(await service.cast(reporter, stale), { status: 'stale' });
    assert.equal(store.writes, 2);

    const fresh = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
    const first = await service.cast(reporter, fresh);
    assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
    assert.notEqual(first.analysis.review.roundId, roundId);
    assert.equal(first.analysis.review.count, 1);
    const second = await service.cast(assignee, { ...fresh, roundId: first.analysis.review.roundId });
    assert.equal(second.status, 'saved');
    assert.equal(second.analysis?.review.join, 'BOTH_APPROVE');
  });
}

test('history is bound to each issue and ignores page ordering', async () => {
  const { data, reader } = setup(checkoutGraph('111'));
  const a = data.get('PAY-40')!, b = data.get('PAY-41')!;
  for (const [issue, start] of [[a, 100], [b, 200]] as const) {
    issue.changelog.total = 2;
    issue.changelog.histories = [{ id: String(start) }, { id: String(start + 1) }];
  }
  const digest = async () => (await scan(reader, assignee, rootKey, { mapping })).snapshot.historyDigest;
  const initial = await digest();
  a.changelog.histories.reverse();
  assert.equal(await digest(), initial);
  [a.changelog, b.changelog] = [b.changelog, a.changelog];
  assert.notEqual(await digest(), initial);
});

test('new history alone invalidates a round and history details never reach the page or storage', async () => {
  const { data, reader, service, store } = setup(checkoutGraph('111'));
  const page = data.get('PAY-40')!.changelog;
  const event = { id: '76543210987654', author: { accountId: 'old-user' },
    items: [{ field: 'summary', fromString: 'private old title' }] };
  page.histories = [event];
  page.total = 1;
  const observed = await scan(reader, assignee, rootKey, { mapping });
  const view = await service.analyze(assignee, analyzeInput);
  assert.ok(view.ok && view.plan.reviewOpen);
  const request = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
  const first = await service.cast(assignee, request);
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  const roundId = first.analysis.review.roundId;
  const old = structuredClone(store.data);
  // The current issue fields and count match. Only a different history ID
  // distinguishes this observation from the first reviewer's evidence.
  page.histories = [{ id: '76543210987655' }];
  assert.deepEqual(await service.cast(reporter, { ...request, roundId }), { status: 'stale' });
  const next = await service.analyze(reporter, analyzeInput);
  assert.ok(next.ok && next.plan.reviewOpen);
  assert.notEqual(next.revision, view.revision);
  assert.deepEqual(next.review, { state: 'waiting', count: 0, role: 'reporter' });
  assert.deepEqual(store.data, old);
  assert.doesNotMatch(JSON.stringify([observed, view, first, next, [...store.data]]),
    /7654321098765[45]|old-user|private old title|fromString/);
});

test('a blocker reopened at the second ballot insert leaves only a receipt on the observed revision', async () => {
  const { service, data, store, reads } = setup(checkoutGraph('111'));
  const view = await service.analyze(assignee, analyzeInput);
  assert.ok(view.ok && view.plan.reviewOpen);
  const request = { ...analyzeInput, revision: view.revision, choice: 'APPROVE' };
  const first = await service.cast(assignee, request);
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  const roundId = first.analysis.review.roundId;
  const put = store.put.bind(store);
  const before = reads.length;
  let reopened = false;
  store.put = (...args) => {
    if (args[0] === ballotKey(roundId, 'reporter')) {
      assert.equal(reads.length - before, 8);
      const issue = data.get('PAY-40')!;
      issue.fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
      issue.fields.updated = '2026-12-19T12:00:01.000Z';
      issue.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '1' }] };
      reopened = true;
    }
    return put(...args);
  };
  const saved = await service.cast(reporter, { ...request, roundId });
  assert.ok(reopened && saved.status === 'saved' && saved.analysis?.ok);
  assert.equal(reads.length - before, 8);
  assert.equal(saved.analysis.source, 'receipt');
  assert.equal(saved.analysis.revision, view.revision);
  assert.equal(saved.analysis.review.join, 'BOTH_APPROVE');
  const fresh = await service.analyze(reporter, analyzeInput);
  assert.ok(fresh.ok && !fresh.plan.reviewOpen);
  assert.equal(fresh.source, 'scan');
  assert.notEqual(fresh.revision, view.revision);
  assert.deepEqual(fresh.review, { state: 'blocked' });
});
