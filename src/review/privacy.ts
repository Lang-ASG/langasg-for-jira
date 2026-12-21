import { ballotKey, reportKey, ttl, WEEK, type Round, type RoundRecord, type Store } from './storage';

type Report = (
  accounts: { accountId: string; updatedAt: string }[]
) => Promise<{ accountId: string; status: 'closed' | 'updated' }[]>;

// The only reporting metadata is two timestamps per round (in role order).
// They expire with that round. No additional account index is retained.
type ReportTimes = [number, number];
interface Retained {
  key: string;
  round: Round;
  times: ReportTimes;
}

// The UUID is unique but the bucket key can be reused. Serialize erasers of
// this UUID from acquisition through the delete commit (strictly under 1 h).
// Never release separately on an ambiguous acknowledgement. TTL handles crashes.
const ERASE_LEASE_SECONDS = 3600;
async function erase(store: Store, { key, round: { id } }: Retained, now: () => number) {
  const lock = 'erase:v1:' + id;
  const start = now();
  try {
    await store.put(lock, { busy: true }, ERASE_LEASE_SECONDS, 'FAIL_IF_EXISTS');
  } catch {
    // A competing worker or lost acknowledgement must stop this batch before
    // the account can be checkpointed as successfully handled.
    throw new Error('Privacy erasure lock unavailable. Retry cleanup.');
  }
  const current = await store.get<RoundRecord>(key);
  if (now() - start >= ERASE_LEASE_SECONDS * 1000) {
    throw new Error('Privacy erasure lease elapsed. Retry cleanup.');
  }
  if (!current || !('id' in current.value) || current.value.id !== id) {
    await store.remove([lock]);
    return;
  }
  await store.remove([key, ballotKey(id, 'assignee'), ballotKey(id, 'reporter'), reportKey(id), lock]);
}

export async function reportRetained(store: Store, report: Report, now = Date.now, cycleDays = 7): Promise<void> {
  const cycle = cycleDays * (WEEK / 7);
  if (!Number.isInteger(cycleDays) || cycleDays < 1 || !Number.isSafeInteger(cycle)) {
    throw new Error('Invalid privacy reporting cycle');
  }
  const rounds = new Map<string, Retained>();
  const accounts = new Map<string, { reported: number; rounds: Set<string> }>();
  let cursor: string | undefined;
  do {
    const page = await store.rounds(cursor);
    cursor = page.nextCursor;
    // Re-read discovered keys to exclude stale index entries. Finish iteration
    // before deleting any keys so cursors aren't invalidated by our own writes.
    await Promise.all(page.keys.map(async key => {
      const entry = await store.get<RoundRecord>(key);
      if (!entry || 'sealed' in entry.value || entry.expiresAt <= now() || entry.value.deadline <= now()) return;
      const round = entry.value;
      const marker = await store.get<ReportTimes>(reportKey(round.id));
      const times: ReportTimes = marker && marker.expiresAt > now() ? marker.value : [0, 0];
      rounds.set(round.id, { key, round, times });
      round.manifest.reviewers.forEach((accountId, index) => {
        if (!accountId || accountId === 'unknown') return;
        const account = accounts.get(accountId) ?? { reported: 0, rounds: new Set<string>() };
        account.reported = Math.max(account.reported, times[index]);
        account.rounds.add(round.id);
        accounts.set(accountId, account);
      });
    }));
  } while (cursor);

  // Copy each account's latest report time to all overlapping rounds. A new
  // round can outlive the one for which the account was originally reported.
  async function sameRound(key: string, id: string) {
    const current = await store.get<RoundRecord>(key);
    return !!current && 'id' in current.value && current.value.id === id;
  }

  async function checkpoint(ids: Iterable<string>) {
    for (const id of ids) {
      const item = rounds.get(id);
      if (!item) continue;
      const [a, b] = item.round.manifest.reviewers;
      const reported = (account: string | null) => account ? accounts.get(account)?.reported ?? 0 : 0;
      const next: ReportTimes = [reported(a), reported(b)];
      if (next.every((time, index) => item.times[index] === time)) continue;
      if (!await sameRound(item.key, id)) continue;
      const time = now();
      if (time < item.round.deadline) {
        await store.put(reportKey(id), next, ttl(item.round.deadline, time), 'OVERRIDE');
        // If an eraser committed between the check and the write, discard
        // only this retired UUID's marker, never the replacement bucket.
        if (!await sameRound(item.key, id)) {
          await store.remove([reportKey(id)]);
          continue;
        }
        item.times = next;
      }
    }
  }

  await checkpoint(rounds.keys());
  const due = [...accounts].filter(([, account]) => !account.reported || account.reported + cycle <= now());
  for (let i = 0; i < due.length; i += 90) {
    const batch = due.slice(i, i + 90).flatMap(([accountId, account]) => {
      let oldest = Infinity;
      for (const id of account.rounds) {
        const round = rounds.get(id)?.round;
        if (round && round.deadline > now()) oldest = Math.min(oldest, round.opened);
      }
      return Number.isFinite(oldest) ? [{ accountId, updatedAt: new Date(oldest).toISOString() }] : [];
    });
    if (!batch.length) continue;
    const updates = await report(batch);
    // Both "closed" and "updated" invalidate an entire pair. Erase each
    // affected round in a transaction before moving on to the next batch.
    for (const { accountId } of updates) {
      for (const id of accounts.get(accountId)?.rounds ?? []) {
        const item = rounds.get(id);
        if (!item) continue;
        await erase(store, item, now);
        rounds.delete(id);
      }
    }
    const affected = new Set<string>();
    const sent = now();
    for (const { accountId } of batch) {
      const account = accounts.get(accountId)!;
      account.reported = sent;
      for (const id of account.rounds) affected.add(id);
    }
    await checkpoint(affected);
  }
}
