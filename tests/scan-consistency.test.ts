import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutGraph } from '../src/planner';
import { scan, ScanError, type JiraReader } from '../src/scan';
import { analyzeInput, assignee, setup } from './jira-fixture';

const a = 'PAY-40', b = 'PAY-41';
const gaps = ['', 'A', 'B', 'AA', 'AB', 'BA', 'BB'];
const done = (version: number) => version % 2 === 1;

// A and B toggle between Open and Done. Keep *every* intermediate state,
// including the one between two mutations in the same gap.
function history(A: number, B: number, changes: string[]) {
  const reads = [{ A, B }];
  let everReady = done(A) && done(B);
  for (const gap of changes) {
    for (const change of gap) {
      if (change === 'A') A++;
      else B++;
      everReady ||= done(A) && done(B);
    }
    reads.push({ A, B });
  }
  return { reads, everReady };
}

for (const evidence of ['advancing timestamps', 'advancing changelogs only', 'unchanged evidence']) {
  const advancing = evidence !== 'unchanged evidence';
  test(`double collect with ${evidence} over all bounded A1 B1 A2 B2 histories`, async t => {
    const { data, reader } = setup(checkoutGraph('111'));
    let accepted = 0, rejected = 0, impossibleFirst = 0;
    const impossibleAccepted: string[] = [];
    for (const A of [0, 1]) for (const B of [0, 1]) {
      for (const first of gaps) for (const middle of gaps) for (const last of gaps) {
        const label = `${A}${B} ${first}/${middle}/${last}`;
        const { reads: [a1, b1, a2, b2], everReady } = history(A, B, [first, middle, last]);
        const versions = [a1.A, b1.B, a2.A, b2.B];
        let index = 0;
        const replay: JiraReader = {
          ...reader,
          async issue(key) {
            const issue = data.get(key)!;
            if (key !== a && key !== b) return issue;
            assert.equal(key, [a, b, a, b][index], label);
            const version = versions[index++];
            const status = done(version) ? issue.fields.status :
              { id: '1', name: 'Open', statusCategory: { key: 'new' } };
            const updated = new Date(evidence === 'advancing timestamps' ? version * 1000 : 0).toISOString();
            const total = evidence === 'advancing changelogs only' ? version : 0;
            const histories = Array.from({ length: total }, (_, i) => ({ id: String(i + 1) }));
            const changelog = { startAt: 0, maxResults: 100, total, histories };
            return { ...issue, changelog, fields: { ...issue.fields, status, updated } };
          },
        };

        const ready = done(a1.A) && done(b1.B);
        if (ready && !everReady) impossibleFirst++;
        const matches = advancing ? a1.A === a2.A && b1.B === b2.B :
          done(a1.A) === done(a2.A) && done(b1.B) === done(b2.B);
        const result = scan(replay, assignee, analyzeInput.rootKey, { standard: true });
        if (!matches) {
          await assert.rejects(result, ScanError, label);
          rejected++;
          continue;
        }
        const { plan } = await result;
        assert.equal(index, 4, label);
        assert.equal(plan.reviewOpen, ready, label);
        assert.equal(plan.clear[a], done(a1.A), label);
        assert.equal(plan.clear[b], done(b1.B), label);
        // With non-repeating versions, both values held at the end of discovery.
        if (advancing) assert.equal(plan.clear[a], done(b1.A), label);
        if (plan.reviewOpen && !everReady) impossibleAccepted.push(label);
        accepted++;
      }
    }
    assert.deepEqual({ accepted, rejected, impossibleFirst }, advancing
      ? { accepted: 36, rejected: 1336, impossibleFirst: 17 }
      : { accepted: 360, rejected: 1012, impossibleFirst: 17 });
    assert.deepEqual(impossibleAccepted, advancing ? [] : ['10 AB/BA/AB']);
    t.diagnostic(`${accepted} accepted, ${rejected} rejected, impossible openings: ${impossibleAccepted.length}`);
  });
}

test('reopening a blocker during catalog validation is now caught by the issue rereads', async () => {
  const { reader, data } = setup(checkoutGraph('111'));
  const catalog = reader.linkTypes;
  let calls = 0;
  reader.linkTypes = async signal => {
    if (++calls === 2) {
      const fields = data.get(a)!.fields;
      fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
      fields.updated = '2026-12-19T12:00:01.000Z';
    }
    return catalog(signal);
  };
  const run = () => scan(reader, assignee, analyzeInput.rootKey, { standard: true });
  await assert.rejects(run(), /changing data/);
  assert.equal(calls, 2);
  assert.equal((await run()).plan.reviewOpen, false);
});

test('a fresh edit after the last issue observation can still make the returned plan stale', async () => {
  const { reader, data } = setup(checkoutGraph('111'));
  let aReads = 0;
  const read = reader.issue;
  reader.issue = async (key, signal) => {
    const response = await read(key, signal);
    // The reader has already captured the blocker's final response.
    if (key === a && ++aReads === 2) {
      const issue = data.get(a)!;
      issue.fields.status = { id: '1', name: 'Open', statusCategory: { key: 'new' } };
      issue.fields.updated = '2026-12-19T12:00:01.000Z';
      issue.changelog = { startAt: 0, maxResults: 100, total: 1, histories: [{ id: '1' }] };
    }
    return response;
  };
  const run = () => scan(reader, assignee, analyzeInput.rootKey, { standard: true });
  assert.equal((await run()).plan.reviewOpen, true);
  assert.equal(data.get(a)!.fields.status.name, 'Open');
  assert.equal((await run()).plan.reviewOpen, false);
});
