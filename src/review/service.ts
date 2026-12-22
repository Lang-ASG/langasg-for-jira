import { inWindow, type AdmissionWindow } from './confirmation';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { NeedsAuthenticationError } from '@forge/api';
import type { CastResult, Choice, Plan, Receipt, Review, Role, Snapshot } from '../contracts';
import { join } from '../planner';
import { eligible, manifestOf, revisionOf, type Manifest } from './evidence';
import { ballotKey, ROUND_PREFIX, ttl, WEEK, type Round, type RoundRecord, type Store } from './storage';

type Ballot = Receipt & { deadline: number };
type ActiveRound = { key: string; round: Round };

const SKEW = 5 * 60 * 1000;

export function reviewBlocker(snapshot: Snapshot, plan: Plan): Review | undefined {
  const root = snapshot.issues.find(issue => issue.key === snapshot.rootKey);
  if (root?.category === 'done') return { state: 'closed' };
  if (!root?.blockers.length || !plan.reviewOpen) return { state: 'blocked' };
  const { assignee, reporter } = snapshot;
  if (!eligible(assignee) || !eligible(reporter) || assignee.accountId === reporter.accountId) {
    return { state: 'reviewersNeeded' };
  }
}

function roleOf(snapshot: Snapshot): Role | undefined {
  if (snapshot.viewer === snapshot.assignee?.accountId) return 'assignee';
  if (snapshot.viewer === snapshot.reporter?.accountId) return 'reporter';
}

function isChoice(value: unknown): value is Choice {
  return value === 'APPROVE' || value === 'HOLD';
}

export function reviewService(store: Store, now = Date.now) {
  // Forge can return expired objects for up to 48 hours. Use immutable,
  // week-partitioned claims instead of deleting an expired key and racing its
  // replacement. A rolling seven-day round can occupy either of two buckets.
  async function readRound(key: string, bucket: number, manifest: Manifest): Promise<Round | undefined> {
    const entry = await store.get<RoundRecord>(key);
    if (!entry || 'sealed' in entry.value || entry.expiresAt <= now() || entry.value.deadline <= now()) return;
    // Allow bounded KVS-vs-Lambda clock skew around the week bucket boundary,
    // while rejecting stale or post-expiry writes.
    if (entry.createdAt < bucket * WEEK - SKEW || entry.createdAt >= (bucket + 1) * WEEK + SKEW) return;
    const round = entry.value;
    if (!round.id || round.opened + WEEK !== round.deadline || !isDeepStrictEqual(manifest, round.manifest)) {
      throw new Error('Review evidence mismatch');
    }
    return round;
  }

  async function current(snapshot: Snapshot, claim: boolean, window?: AdmissionWindow): Promise<ActiveRound | undefined> {
    const manifest = manifestOf(snapshot);
    const prefix = ROUND_PREFIX + revisionOf(snapshot) + ':';
    const opened = now();
    const bucket = Math.floor(opened / WEEK);
    const key = prefix + bucket;
    const previous = prefix + (bucket - 1);
    const [prior, active] = await Promise.all([
      readRound(previous, bucket - 1, manifest),
      readRound(key, bucket, manifest),
    ]);
    // An existing rolling round stays authoritative across a week rollover.
    // A signed observation of an empty slot may only create its own round.
    // Never attach it to a competing claim, even across a week boundary.
    const creating = claim && !!window;
    if (creating && (prior || active || !inWindow(window, now()))) return;
    if (prior) return { key: previous, round: prior };
    if (active) return { key, round: active };
    if (!claim || Math.floor(now() / WEEK) !== bucket) return;

    // A put started before the boundary may still land after both point
    // reads. Win that very same slot before issuing any new round. Once
    // local time is past boundary + 2*skew, a late put's KVS createdAt is
    // at least boundary + skew and readRound already excludes it.
    if (opened < bucket * WEEK + 2 * SKEW) {
      const seal: RoundRecord = { sealed: true, deadline: 0 };
      try {
        await store.put(previous, seal, 2 * SKEW / 1000, 'FAIL_IF_EXISTS');
      } catch { /* a concurrent claim or a lost acknowledgement */ }
      const fence = await store.get<RoundRecord>(previous);
      if (!fence || !('sealed' in fence.value) || fence.value.sealed !== true ||
          fence.createdAt < bucket * WEEK - SKEW || fence.expiresAt < bucket * WEEK + SKEW ||
          fence.expiresAt <= now()) {
        const winner = await readRound(previous, bucket - 1, manifest);
        if (creating && winner) return;
        if (winner) return { key: previous, round: winner };
        throw new Error('Could not exclude a delayed review claim');
      }
    }

    if (!inWindow(window, now())) return;
    const candidate: Round = { id: randomUUID(), manifest, opened, deadline: opened + WEEK };
    // Both a conflict and a lost acknowledgement require reading the winner.
    try {
      await store.put(key, candidate, ttl(candidate.deadline, now()), 'FAIL_IF_EXISTS');
    } catch { /* resolved by point read below */ }
    const [priorWinner, winner] = await Promise.all([
      readRound(previous, bucket - 1, manifest),
      readRound(key, bucket, manifest),
    ]);
    if (creating && (priorWinner || winner?.id !== candidate.id)) return;
    if (priorWinner) return { key: previous, round: priorWinner };
    if (!winner) throw new Error('Could not verify round');
    return { key, round: winner };
  }

  async function stillActive({ key, round }: ActiveRound): Promise<boolean> {
    const bucket = Math.floor(round.opened / WEEK);
    const latest = await readRound(key, bucket, round.manifest);
    if (latest?.id !== round.id) return false;
    if (bucket === Math.floor(now() / WEEK)) {
      const prefix = key.slice(0, key.lastIndexOf(':') + 1);
      if (await readRound(prefix + (bucket - 1), bucket - 1, round.manifest)) return false;
    }
    return now() < round.deadline;
  }

  async function receipt(round: Round, role: Role): Promise<Receipt | undefined> {
    const entry = await store.get<Ballot>(ballotKey(round.id, role));
    if (!entry || entry.expiresAt <= now() || entry.createdAt >= round.deadline) return;
    const { choice, at, deadline } = entry.value;
    if (!isChoice(choice) || deadline !== round.deadline ||
        !(Date.parse(at) >= round.opened && Date.parse(at) < deadline)) {
      throw new Error('Invalid ballot');
    }
    return { choice, at };
  }

  async function review(snapshot: Snapshot, plan: Plan, enabled: boolean): Promise<Review> {
    const reason = reviewBlocker(snapshot, plan);
    if (reason) return reason;
    if (!enabled) return { state: 'disabled' };
    const role = roleOf(snapshot);
    const waiting: Review = { state: 'waiting', count: 0, ...(role && { role }) };
    try {
      const active = await current(snapshot, false);
      if (!active) return waiting;
      const { round } = active;
      let [assignee, reporter] = await Promise.all([receipt(round, 'assignee'), receipt(round, 'reporter')]);
      // Two independent point reads can straddle both writes. With immutable
      // slots, rechecking the missing side yields a pair that coexisted.
      if (assignee && !reporter) reporter = await receipt(round, 'reporter');
      else if (reporter && !assignee) assignee = await receipt(round, 'assignee');
      if (!await stillActive(active)) return waiting;
      const own = role === 'assignee' ? assignee : role === 'reporter' ? reporter : undefined;
      const visible: Review = {
        ...waiting,
        count: Number(!!assignee) + Number(!!reporter),
        roundId: round.id,
        expiresAt: new Date(round.deadline).toISOString(),
        ...(own && { own }),
      };
      if (!assignee || !reporter) return visible;
      const pair: [Choice, Choice] = [assignee.choice, reporter.choice];
      return { ...visible, state: 'complete', pair, join: join(...pair) };
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      // A storage failure must never be mistaken for an empty, complete, or disabled round.
      console.error('langasg:review_unavailable', error instanceof Error ? error.name : 'unknown');
      return { state: 'unavailable' };
    }
  }

  async function cast(snapshot: Snapshot, plan: Plan, revision: string, choice: Choice,
                      expectedRoundId?: string, window?: AdmissionWindow): Promise<CastResult & { recordedRoundId?: string }> {
    try {
      if (!inWindow(window, now()) || revision !== revisionOf(snapshot)) return { status: 'stale' };
      const role = roleOf(snapshot);
      if (!role || !isChoice(choice) || reviewBlocker(snapshot, plan)) return { status: 'forbidden' };
      const active = await current(snapshot, expectedRoundId === undefined, window);
      if (!active || (expectedRoundId !== undefined && active.round.id !== expectedRoundId)) {
        return { status: 'stale' };
      }
      const { round } = active;
      const time = now();
      if (time >= round.deadline || !inWindow(window, time)) return { status: 'stale' };
      const key = ballotKey(round.id, role);
      const ballot: Ballot = { choice, at: new Date(time).toISOString(), deadline: round.deadline };
      let saved = false;
      try {
        await store.put(key, ballot, ttl(round.deadline, time), 'FAIL_IF_EXISTS');
        saved = true;
      } catch { /* a retry may already own this slot */ }
      const own = await receipt(round, role);
      if (!await stillActive(active)) {
        // A stale retry can have lost the conditional insert. Never delete a
        // receipt merely because another bucket is preferred. Only clean up
        // after the original UUID has actually been erased or replaced.
        const owner = await store.get<RoundRecord>(active.key);
        if (!owner || !('id' in owner.value) || owner.value.id !== round.id) await store.remove([key]);
        return { status: 'stale' };
      }
      if (!own) return { status: 'incomplete' };
      if (own.choice !== choice) return { status: 'conflict', recordedRoundId: round.id };
      return { status: saved ? 'saved' : 'alreadyRecorded', recordedRoundId: round.id, receipt: own };
    } catch {
      return { status: 'incomplete' };
    }
  }

  return { review, cast };
}
