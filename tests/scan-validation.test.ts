import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutGraph } from '../src/planner';
import { scan, ScanError, type ScanMode } from '../src/scan';
import { analyzeInput, assignee, blocks, mapping, setup } from './jira-fixture';

const { rootKey } = analyzeInput;

test('a release that was always blocked cannot open review from mixed Jira reads', async () => {
  const { reader, data, reads } = setup(checkoutGraph('110'));
  const a = data.get('PAY-40')!.fields;
  const b = data.get('PAY-41')!.fields;
  const events: string[] = [];
  const read = reader.issue;
  let releaseB!: () => void;
  const aRead = new Promise<void>(resolve => { releaseB = resolve; });
  reader.issue = async (key, signal) => {
    if (reads.includes(key)) return read(key, signal);
    if (key === 'PAY-40') {
      const first = await read(key, signal);
      events.push('read A done');
      releaseB();
      return first;
    }
    if (key === 'PAY-41') {
      await aRead;
      const done = a.status;
      a.status = b.status;
      events.push('reopen A');
      b.status = done;
      events.push('complete B');
      const first = await read(key, signal);
      events.push('read B done');
      return first;
    }
    return read(key, signal);
  };

  await assert.rejects(scan(reader, assignee, rootKey, { standard: true }), /changing data/);
  assert.deepEqual(events, ['read A done', 'reopen A', 'complete B', 'read B done']);
});

// Change only the second observation of the selected issue, keeping the timestamp
// identical except in the timestamp test.
function changeOnReread(change: (data: ReturnType<typeof setup>['data']) => void, target = rootKey) {
  const { reader, data, reads } = setup(checkoutGraph('111'));
  const read = reader.issue;
  reader.issue = (key, signal) => {
    if (key === target && reads.includes(key)) change(data);
    return read(key, signal);
  };
  return scan(reader, assignee, rootKey, { mapping });
}

test('validation compares individual issue fields, reviewer eligibility and edge bindings', async () => {
  const root = setup().data.get(rootKey)!;
  const changes: Record<string, (issue: typeof root) => void> = {
    key: i => { i.key = 'PAY-43'; },
    ID: i => { i.id = '999'; },
    updated: i => { i.fields.updated = '2026-12-20T12:00:00.000Z'; },
    summary: i => { i.fields.summary += ' changed'; },
    'status ID': i => { i.fields.status.id = '3'; },
    'status name': i => { i.fields.status.name = 'On hold'; },
    'status category': i => { i.fields.status.statusCategory.key = 'indeterminate'; },
    'added blocker': i => { i.fields.issuelinks.push({ type: blocks, inwardIssue: { key: 'PAY-39', id: '39' } }); },
    'removed blocker': i => { i.fields.issuelinks.pop(); },
    'target ID': i => { i.fields.issuelinks[0].inwardIssue!.id = '999'; },
  };
  for (const role of ['assignee', 'reporter'] as const) {
    changes[role + ' ID'] = i => { i.fields[role].accountId = 'different'; };
    changes[role + ' account type'] = i => { i.fields[role].accountType = 'app'; };
    changes[role + ' eligibility'] = i => { i.fields[role].active = false; };
  }
  for (const [name, change] of Object.entries(changes)) {
    await assert.rejects(changeOnReread(data => change(data.get(rootKey)!)), /changing data/, name);
  }
  await assert.rejects(changeOnReread(data => {
    data.get('PAY-39')!.fields.status.statusCategory.key = 'new';
  }, 'PAY-39'), /changing data/, 'shared transitive blocker');
});

test('reordered or duplicate links with the same target IDs are equivalent', async () => {
  const result = await changeOnReread(data => {
    const links = data.get(rootKey)!.fields.issuelinks;
    links.reverse();
    links.push(links[0]);
  });
  assert.equal(result.plan.reviewOpen, true);
  assert.equal(result.metrics.issueReads, 8);
});

test('missing, malformed and oversized changelogs fail closed even if both reads would match', async () => {
  const one = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '1' }] };
  const malformed: Record<string, unknown> = {
    missing: undefined,
    null: null,
    'missing metadata': { histories: [] },
    'wrong type': { ...one, total: '1' },
    'negative total': { ...one, total: -1 },
    'fractional total': { ...one, total: 1.5 },
    'unsafe count': { ...one, total: Number.MAX_SAFE_INTEGER + 1 },
    'invalid offset': { ...one, startAt: -1 },
    'invalid page size': { ...one, maxResults: 0 },
    'extra entries': { ...one, total: 0 },
    'empty history with a nonzero total': { ...one, histories: [] },
    'missing page': { ...one, histories: undefined },
    'non-array page': { ...one, histories: {} },
    'null entry': { ...one, histories: [null] },
    'missing ID': { ...one, histories: [{}] },
    'numeric ID': { ...one, histories: [{ id: 1 }] },
    'blank ID': { ...one, histories: [{ id: '  ' }] },
    'oversized ID': { ...one, histories: [{ id: '1'.repeat(129) }] },
    'duplicate ID': { ...one, total: 2, histories: [{ id: '1' }, { id: '1' }] },
    'page larger than declared': { ...one, total: 2, maxResults: 1,
      histories: [{ id: '1' }, { id: '2' }] },
    'too many entries': { ...one, total: 101, maxResults: 101,
      histories: Array.from({ length: 101 }, (_, i) => ({ id: String(i + 1) })) },
  };
  for (const [name, changelog] of Object.entries(malformed)) {
    const { data, reader, reads } = setup();
    Object.assign(data.get(rootKey)!, { changelog });
    await assert.rejects(scan(reader, assignee, rootKey, { mapping }), ScanError, name);
    assert.deepEqual(reads, [rootKey], name);
  }
});

test('changelog evidence compares both the total and the set of IDs in the bounded page', async () => {
  const histories = Array.from({ length: 100 }, (_, i) => ({ id: String(i + 10) }));
  for (const change of ['order', 'total', 'id']) {
    const { reader, reads, data } = setup(checkoutGraph('111'));
    const page = data.get('PAY-39')!.changelog;
    page.histories = structuredClone(histories);
    page.total = 120;
    const read = reader.issue;
    reader.issue = (key, signal) => {
      if (key === 'PAY-39' && reads.includes(key)) {
        if (change === 'order') page.histories.reverse();
        if (change === 'total') page.total += 1;
        if (change === 'id') page.histories[10].id = '500';
      }
      return read(key, signal);
    };
    const pending = scan(reader, assignee, rootKey, { mapping });
    if (change === 'order') assert.equal((await pending).plan.reviewOpen, true);
    else await assert.rejects(pending, /changing data/, change);
    assert.equal(reads.length, 8);
  }
});

test('validation resolves the selected mapping again for standard, page and action scans', async () => {
  const action: ScanMode = { linkTypeId: blocks.id, blockedByEnd: 'inwardIssue' };
  for (const [mode, change] of [
    [{ standard: true }, { id: '999' }],
    [{ mapping }, { inward: 'depends on' }],
    [action, { name: 'Prerequisite' }],
    [action, { inward: 'requires' }],
    [action, { outward: 'enables' }],
    [action, { inward: blocks.outward, outward: blocks.inward }],
  ] as const) {
    const { reader } = setup();
    let calls = 0;
    reader.linkTypes = async () => ({ issueLinkTypes: [++calls === 1 ? blocks : { ...blocks, ...change }] });
    await assert.rejects(scan(reader, assignee, rootKey, mode), ScanError, JSON.stringify(change));
    assert.equal(calls, 2);
  }
});

test('an exhausted discovery budget schedules no validation reads even before timers run', async t => {
  const { reader, reads } = setup();
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const read = reader.issue;
  reader.issue = async (key, signal) => {
    const result = await read(key, signal);
    if (key === 'PAY-39') elapsed = 15_000;
    return result;
  };
  await assert.rejects(scan(reader, assignee, rootKey, { standard: true }), /15-second Jira scan timed out/);
  assert.deepEqual(reads, ['PAY-42', 'PAY-40', 'PAY-41', 'PAY-39']);
});

for (const stall of ['issue', 'catalog']) {
  test('a stalled validation ' + stall + ' times out within the original scan budget', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { reader, reads } = setup();
    let catalogReads = 0;
    let stalled: AbortSignal | undefined;
    const read = reader.issue;
    reader.issue = (key, signal) => {
      if (stall === 'issue' && key === rootKey && reads.includes(key)) {
        stalled = signal;
        return new Promise(() => {});
      }
      return read(key, signal);
    };
    reader.linkTypes = async signal => {
      if (++catalogReads === 1) t.mock.timers.tick(14_999);
      else if (stall === 'catalog') {
        stalled = signal;
        return new Promise(() => {});
      }
      return { issueLinkTypes: [blocks] };
    };
    const pending = scan(reader, assignee, rootKey, { standard: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(stalled && !stalled.aborted);
    t.mock.timers.tick(1);
    await assert.rejects(pending, /15-second Jira scan timed out/);
    assert.ok(stalled.aborted);
    assert.equal(catalogReads, 2);
    if (stall === 'catalog') assert.equal(reads.length, 4);
  });
}
