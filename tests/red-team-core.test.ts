// Regressions from the v2.2.0 approval audit. Only the synthetic adapters change during a scan.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Graph, LinkType, Mapping } from '../src/contracts';
import { reviewStatus } from '../src/explain';
import { checkoutGraph } from '../src/planner';
import { WEEK } from '../src/review/storage';
import { analyzeInput, assignee, reporter, setup } from './jira-fixture';

type Site = ReturnType<typeof setup>;
const root = analyzeInput.rootKey;

async function approval(site: Site, actor: typeof assignee, mapping = analyzeInput.mapping) {
  const page = await site.guarded.analyze(actor, { rootKey: root, mapping });
  assert.ok(page.ok && page.source === 'scan' && page.plan.reviewOpen);
  assert.ok(page.confirmation && page.review.state === 'waiting');
  const { revision, confirmation, review: { roundId } } = page;
  return { rootKey: root, mapping, revision, confirmation, choice: 'APPROVE', ...(roundId && { roundId }) };
}

async function pendingSecond(site: Site, mapping = analyzeInput.mapping) {
  const cmd = await approval(site, assignee, mapping);
  const first = await site.guarded.cast(assignee, cmd);
  assert.ok(first.status === 'saved' && first.analysis?.review.roundId);
  const second = await approval(site, reporter, mapping);
  assert.equal(second.revision, cmd.revision);
  assert.equal(second.roundId, first.analysis.review.roundId);
  return second;
}

test('restoring a partial view can recover approval but never verifies current readiness', async () => {
  const site = setup(checkoutGraph('110'));
  const { reader, guarded, votes, store } = site;
  const projection = reader.issue;
  let restricted = true;
  reader.issue = async (key, signal) => {
    if (restricted && key === 'PAY-41') throw new Error('Not visible');
    const row = await projection(key, signal) as ReturnType<Site['data']['get']>;
    assert.ok(row);
    if (restricted) row.fields.issuelinks = row.fields.issuelinks.filter(
      e => (e.inwardIssue ?? e.outwardIssue)?.key !== 'PAY-41');
    return row;
  };
  const original = structuredClone(site.data);
  const approved = await pendingSecond(site);
  assert.equal((await guarded.cast(reporter, approved)).status, 'saved');
  const writes = store.writes;
  const payload = { releaseKey: root };
  for (const hide of [true, false, true]) {
    restricted = hide;
    const page = await guarded.analyze(assignee, analyzeInput);
    const status = await reviewStatus(reader, reporter, payload, votes);
    assert.ok(page.ok && status.ok);
    assert.equal(page.source, 'scan');
    assert.equal(page.revision, status.revision);
    assert.equal(page.revision === approved.revision, hide);
    assert.equal(page.plan.reviewOpen, hide);
    assert.equal(page.review.roundId, hide ? approved.roundId : undefined);
    assert.equal(status.review.join, hide ? 'BOTH_APPROVE' : undefined);
    assert.equal(page.review.join, status.review.join);
    assert.equal(status.readyNow, null);
    assert.equal(status.readiness, 'unverified');
    assert.equal(status.deploymentAuthorized, false);
    assert.deepEqual(status.unfinishedBlockers, hide ? [] : ['PAY-41']);
  }
  assert.deepEqual(site.data, original);
  assert.equal(store.writes, writes);
  // In contrast, an explicit failure on a referenced issue stops the whole scan.
  site.data.delete('PAY-41');
  restricted = false;
  assert.equal((await guarded.analyze(assignee, analyzeInput)).ok, false);
});

function relabelSite() {
  const graph: Graph = checkoutGraph('110');
  // PAY-40 (Done) blocks PAY-42 (root), which blocks PAY-41 (open).
  graph.issues = graph.issues.filter(i => i.key !== 'PAY-39');
  for (const i of graph.issues) {
    i.blockers = i.key === root ? ['PAY-40'] : i.key === 'PAY-41' ? [root] : [];
  }
  const site = setup(graph);
  const before: LinkType = { id: '312', name: 'Release dependency', inward: 'requires', outward: 'is required by' };
  const after: LinkType = { ...before, inward: before.outward, outward: before.inward };
  function configure(type: LinkType) {
    site.types[0] = type;
    for (const row of site.data.values()) for (const link of row.fields.issuelinks) link.type = type;
  }
  configure(before);
  const mapping: Mapping = { ...before, end: 'inwardIssue' };
  return { site, after, configure, mapping };
}

for (const at of ['refresh', 'second vote'] as const) {
  test('link labels contradicting the second catalog stop ' + at, async () => {
    const { site, after, configure, mapping } = relabelSite();
    const { reader, guarded, votes, store } = site;
    const cmd = await pendingSecond(site, mapping);
    if (at === 'refresh') assert.equal((await guarded.cast(reporter, cmd)).status, 'saved');
    const writes = store.writes;
    const events: string[] = [];
    let cats = 0;
    reader.linkTypes = async () => {
      const result = { issueLinkTypes: structuredClone(site.types) };
      events.push('catalog ' + result.issueLinkTypes[0].inward);
      if (++cats === 2) configure(after);
      return result;
    };
    const direct = reader.issue;
    reader.issue = async (key, signal) => {
      const issue = await direct(key, signal) as ReturnType<Site['data']['get']>;
      assert.ok(issue);
      events.push(key + ' ' + issue.fields.issuelinks[0].type.inward);
      return issue;
    };
    if (at === 'refresh') {
      const result = await guarded.analyze(assignee, cmd);
      assert.ok(!result.ok);
      assert.match(result.message, /link direction/i);
      assert.deepEqual(Object.keys(result).sort(), ['message', 'ok']);
    } else {
      const result = await guarded.cast(reporter, cmd);
      assert.deepEqual(result, { status: 'incomplete' });
    }
    assert.equal(store.writes, writes);
    assert.deepEqual(events, ['catalog requires', 'PAY-42 requires', 'PAY-40 requires',
      'catalog requires', 'PAY-42 is required by', 'PAY-40 is required by']);
    // Reconfirming “requires” at the new end shows PAY-41 open.
    assert.equal((await guarded.analyze(assignee, cmd)).ok, false);
    // A label swap alone never changes the actual endpoint. Keeping the fixed inward end
    // still selects Done PAY-40. Only following the "requires" label selects open PAY-41.
    const input = { releaseKey: root, linkTypeId: after.id };
    const fixed = await reviewStatus(reader, assignee, { ...input, blockedByEnd: 'inwardIssue' }, votes);
    assert.ok(fixed.ok && fixed.reviewOpen && fixed.review.state === 'waiting');
    assert.notEqual(fixed.revision, cmd.revision);
    assert.equal(fixed.review.join, undefined);
    const current = await reviewStatus(reader, assignee, { ...input, blockedByEnd: 'outwardIssue' }, votes);
    assert.ok(current.ok);
    assert.deepEqual(current.unfinishedBlockers, ['PAY-41']);
    assert.equal(current.review.state, 'blocked');
    assert.equal(current.review.join, undefined);
  });
}

test('a changed second catalog stops the vote before issue validation', async () => {
  const { site, after, configure, mapping } = relabelSite();
  const { reader, guarded, store, reads } = site;
  const cmd = await pendingSecond(site, mapping);
  const prior = structuredClone(store.data);
  let cats = 0;
  reads.length = 0;
  reader.linkTypes = async () => {
    if (++cats === 2) configure(after);
    return { issueLinkTypes: structuredClone(site.types) };
  };
  const result = await guarded.cast(reporter, cmd);
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(reads, ['PAY-42', 'PAY-40']);
  assert.deepEqual(store.data, prior);
});

test('an expired pre-round confirmation cannot join a replacement round on an unchanged revision', async () => {
  const site = setup(checkoutGraph('111'));
  const { guarded, store } = site;
  const pre = await approval(site, assignee);
  assert.equal(pre.roundId, undefined);
  const old = await guarded.cast(assignee, pre);
  assert.ok(old.status === 'saved' && old.analysis?.review.roundId);
  const other = await approval(site, reporter);
  const oldPair = await guarded.cast(reporter, { ...other, choice: 'HOLD' });
  assert.equal(oldPair.analysis?.review.join, 'SPLIT');

  store.time += WEEK + 1000;
  const later = await approval(site, reporter);
  assert.equal(later.roundId, undefined);
  assert.equal(later.revision, pre.revision);
  const fresh = await guarded.cast(reporter, later);
  assert.ok(fresh.status === 'saved' && fresh.analysis?.review.roundId);
  assert.notEqual(fresh.analysis.review.roundId, old.analysis.review.roundId);

  const prior = structuredClone(store.data);
  assert.equal((await guarded.cast(assignee, pre)).status, 'stale');
  assert.equal((await guarded.cast(assignee, { ...pre, roundId: old.analysis.review.roundId })).status, 'stale');
  assert.deepEqual(store.data, prior);
  const view = await guarded.analyze(reporter, analyzeInput);
  assert.ok(view.ok && view.review.state === 'waiting' && view.review.count === 1);
  assert.equal(view.review.join, undefined);
  assert.equal(view.review.roundId, fresh.analysis.review.roundId);
});

// The validation batch starts both requests concurrently. The blocker's direct
// response precedes its reopening, and the root response includes the newer
// status in inwardIssue.fields.status. No timestamp or history marker repeats
// across versions of the changed blocker. This assumes embedded status is present.
for (const projection of ['name only', 'full'] as const) {
  for (const surface of ['analyze', 'reviewStatus', 'cast'] as const) {
    test(surface + ', ' + projection + ': a later linked status signals a reopened blocker and stops the scan', async () => {
      const graph = checkoutGraph('111');
      graph.issues = graph.issues.filter(i => i.key === 'PAY-40' || i.key === root);
      for (const i of graph.issues) i.blockers = i.key === root ? ['PAY-40'] : [];
      const site = setup(graph);
      const { data, reader, guarded, votes, store } = site;
      const blocker = data.get('PAY-40')!;
      const toDo = { id: '1', name: 'To Do', statusCategory: { key: 'new' } };
      const original = reader.issue;
      let armed = false, rootReads = 0, directReads = 0;
      let signalEdit!: () => void;
      const edited = new Promise<void>(resolve => { signalEdit = resolve; });
      const observed: string[] = [];
      reader.issue = async (key, signal) => {
        if (armed && key === root && ++rootReads === 2) await edited;
        const row = await original(key, signal) as ReturnType<Site['data']['get']>;
        assert.ok(row);
        if (key === root) {
          const target = row.fields.issuelinks[0].inwardIssue!;
          const status = structuredClone(blocker.fields.status);
          Object.assign(target, { fields: { status: projection === 'name only' ? { name: status.name } : status } });
          if (armed) observed.push('embedded ' + status.name);
        } else if (armed) {
          observed.push('direct ' + row.fields.status.name);
          if (++directReads === 2) {
            blocker.fields.status = toDo;
            blocker.fields.updated = '2026-12-19T12:00:01.000Z';
            blocker.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '701' }] };
            signalEdit();
          }
        }
        return row;
      };
      const confirm = await pendingSecond(site);
      if (surface !== 'cast') assert.equal((await guarded.cast(reporter, confirm)).status, 'saved');
      const writes = store.writes;
      armed = true;
      if (surface === 'cast') {
        assert.deepEqual(await guarded.cast(reporter, confirm), { status: 'incomplete' });
      } else {
        const result = surface === 'analyze' ? await guarded.analyze(assignee, analyzeInput)
          : await reviewStatus(reader, assignee, { releaseKey: root }, votes);
        assert.ok(!result.ok);
        assert.match(result.message, /changing data/);
        assert.deepEqual(Object.keys(result).sort(), ['message', 'ok']);
      }
      armed = false;
      assert.deepEqual(observed, ['embedded Done', 'direct Done', 'direct Done', 'embedded To Do']);
      assert.equal(blocker.fields.status.statusCategory.key, 'new');
      assert.equal(store.writes, writes);
      const control = await guarded.analyze(assignee, analyzeInput);
      assert.ok(control.ok && !control.plan.reviewOpen && control.review.state === 'blocked');
      assert.notEqual(control.revision, confirm.revision);
    });
  }
}

test('stable contradictory status fields fail even on agreeing passes and in reverse references', async () => {
  for (const status of [
    { name: 'Reopened' }, { id: '777' }, { statusCategory: { key: 'new' } },
    { name: 'Done', id: '2', statusCategory: { key: 'new' } },
    null, {}, { name: '' }, { id: 2 }, { statusCategory: {} },
  ]) {
    const { data, guarded, store } = setup(checkoutGraph('111'));
    const target = data.get(root)!.fields.issuelinks[0].inwardIssue!;
    Object.assign(target, { fields: { status } });
    const result = await guarded.analyze(assignee, analyzeInput);
    assert.ok(!result.ok, JSON.stringify(status));
    assert.match(result.message, /changing data/);
    assert.equal(store.writes, 0);
  }
  const { data, guarded } = setup(checkoutGraph('111'));
  const reverse = data.get('PAY-40')!.fields.issuelinks.find(l => l.outwardIssue?.key === root)!;
  Object.assign(reverse.outwardIssue!, { fields: { status: { name: 'Done' } } });
  assert.equal((await guarded.analyze(assignee, analyzeInput)).ok, false);

  const { site, after, configure } = relabelSite();
  configure(after);
  const openTarget = site.data.get(root)!.fields.issuelinks.find(l => l.outwardIssue)!.outwardIssue!;
  Object.assign(openTarget, { fields: { status: { name: 'Done' } } });
  const outward = await site.guarded.analyze(assignee, {
    rootKey: root, mapping: { ...after, end: 'outwardIssue' },
  });
  assert.ok(!outward.ok);
  assert.match(outward.message, /changing data/);
});

test('matching partial projections are accepted and cost no extra reads', async () => {
  for (const status of [{ id: '2' }, { name: 'Done' }, { statusCategory: { key: 'done' } }]) {
    const { guarded, data, reads } = setup(checkoutGraph('111'));
    const target = data.get(root)!.fields.issuelinks[0].inwardIssue!;
    Object.assign(target, { fields: { status } });
    const page = await guarded.analyze(assignee, analyzeInput);
    assert.ok(page.ok && page.plan.reviewOpen);
    assert.equal(page.metrics?.linkTypeReads, 2);
    assert.equal(reads.length, 8);
    assert.doesNotMatch(JSON.stringify(page), /issuelinks|inwardIssue":\{|reports":/);
  }
});

test('dropped projections and inconsistent duplicates cannot mask a change', async () => {
  for (const mode of ['status dropped', 'label dropped', 'contradictory duplicate', 'link name changed']) {
    const { guarded, reader, data, reads } = setup(checkoutGraph('111'));
    const links = data.get(root)!.fields.issuelinks;
    const first = links[0];
    Object.assign(first.inwardIssue!, { fields: { status: { name: 'Done' } } });
    const issue = reader.issue;
    reader.issue = (key, signal) => {
      if (key === root && reads.includes(key)) {
        switch (mode) {
          case 'status dropped': Object.assign(first.inwardIssue!, { fields: {} }); break;
          case 'label dropped': first.type = { id: first.type.id } as LinkType; break;
          case 'contradictory duplicate': {
            const duplicate = structuredClone(first);
            Object.assign(duplicate.inwardIssue!, { fields: { status: { name: 'To Do' } } });
            links.push(duplicate);
            break;
          }
          case 'link name changed': first.type = { ...first.type, name: 'New type' }; break;
        }
      }
      return issue(key, signal);
    };
    assert.equal((await guarded.analyze(assignee, analyzeInput)).ok, false, mode);
  }
});

test('another link type can contradict a known blocker but never expand the selected scope', async () => {
  for (const contradiction of [false, true]) {
    const { guarded, data, reads } = setup(checkoutGraph('111'));
    const links = data.get(root)!.fields.issuelinks;
    const type = { ...links[0].type, name: 'Relates', id: '800' };
    const target = structuredClone(links[0].inwardIssue!);
    Object.assign(target, { fields: { status: { name: contradiction ? 'Reopened' : 'Done' } } });
    links.unshift({ type, inwardIssue: target }, { type, outwardIssue: { key: 'OUT-17', id: '8008' } });
    const result = await guarded.analyze(assignee, analyzeInput);
    assert.equal(result.ok, !contradiction);
    assert.ok(reads.length <= 8 && !reads.includes('OUT-17'));
    assert.doesNotMatch(JSON.stringify(result), /OUT-17/);
  }
});

test('a first-pass hint about a later transitive blocker survives discovery without following unrelated links', async () => {
  for (const surface of ['analyze', 'status', 'cast']) {
    const site = setup(checkoutGraph('111'));
    const request = await pendingSecond(site);
    if (surface !== 'cast') assert.equal((await site.guarded.cast(reporter, request)).status, 'saved');
    const writes = site.store.writes;
    const issue = site.reader.issue;
    let pass = 0;
    site.reads.length = 0;
    site.reader.issue = async (key, signal) => {
      const row = await issue(key, signal) as ReturnType<Site['data']['get']>;
      assert.ok(row);
      if (key === root) {
        const type = { ...row.fields.issuelinks[0].type, id: '881', name: 'Relates' };
        const ref = { key: 'PAY-39', id: site.data.get('PAY-39')!.id,
          fields: { status: { name: ++pass === 1 ? 'To Do' : 'Done' } } };
        row.fields.issuelinks.unshift({ type, outwardIssue: ref });
      }
      return row;
    };
    if (surface === 'cast') assert.equal((await site.guarded.cast(reporter, request)).status, 'incomplete');
    else if (surface === 'analyze') assert.equal((await site.guarded.analyze(reporter, analyzeInput)).ok, false);
    else assert.equal((await reviewStatus(site.reader, reporter, { releaseKey: root }, site.votes)).ok, false);
    assert.equal(pass, 2);
    assert.equal(site.store.writes, writes);
    assert.ok(site.reads.length <= 8);
  }
});

test('a stale or absent key cannot conceal contradictory evidence for a directly read ID', async () => {
  for (const key of ['OLD-4', undefined]) {
    const { data, guarded } = setup(checkoutGraph('111'));
    const links = data.get(root)!.fields.issuelinks;
    const type = { ...links[0].type, id: '122', name: 'Relates' };
    const ref = { key, id: data.get('PAY-40')!.id, fields: { status: { name: 'Reopened' } } };
    Object.assign(links, { [links.length]: { type, inwardIssue: ref } });
    assert.equal((await guarded.analyze(assignee, analyzeInput)).ok, false);
  }
});
