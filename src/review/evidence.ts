import { createHash } from 'node:crypto';
import { POLICY_VERSION, type Join, type Person, type Review, type Snapshot } from '../contracts';

export function eligible(person: Person | null): person is Person {
  return !!person && person.active === true && person.accountType === 'atlassian'
    && person.accountId !== 'unknown' && /^[a-zA-Z0-9:-]{1,128}$/.test(person.accountId);
}

// Project only the fields required to bind a decision. In particular, never
// persist summaries, issue keys, display names, or the observing viewer.
export function manifestOf(snapshot: Snapshot) {
  if (!/^[0-9a-f]{64}$/.test(snapshot.historyDigest)) throw new Error('Incomplete change evidence');
  const ids = new Map(snapshot.issues.map(({ key, id }) => [key, id]));
  function idOf(key: string) {
    const id = ids.get(key);
    if (!id) throw new Error('Incomplete review graph');
    return id;
  }

  const { id, end, name, inward, outward } = snapshot.mapping;
  return {
    policy: POLICY_VERSION,
    historyDigest: snapshot.historyDigest,
    installation: snapshot.installation,
    release: idOf(snapshot.rootKey),
    mapping: [id, end, name, inward, outward],
    issues: [...snapshot.issues]
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(issue => [
        issue.id, issue.statusId, issue.category, issue.updated,
        issue.blockers.map(idOf).sort(),
      ]),
    reviewers: [snapshot.assignee, snapshot.reporter].map(person => person?.accountId ?? null),
    eligible: [eligible(snapshot.assignee), eligible(snapshot.reporter)],
  };
}

export type Manifest = ReturnType<typeof manifestOf>;

export function revisionOf(snapshot: Snapshot): string {
  return createHash('sha256').update(JSON.stringify(manifestOf(snapshot))).digest('hex');
}

export interface SafeReview {
  state: Review['state'];
  count?: number;
  join?: Join;
}

// Project only aggregate progress, even when the caller has their own receipt.
function safeReview(value: Review): SafeReview {
  const { state, count, join } = value;
  return {
    state,
    ...((state === 'waiting' || state === 'complete') && count !== undefined && { count }),
    ...(state === 'complete' && join !== undefined && { join }),
  };
}

// Compare across the panel and the read-only tools without disclosing
// a raw storage UUID, side-specific receipt or reviewer identity.
export function aggregate(revision: string, value: Review) {
  const review = safeReview(value);
  const reviewEvidence = createHash('sha256').update(JSON.stringify([
    'langasg/aggregate/v1', revision, value.roundId ?? null, review,
  ])).digest('hex');
  return { review, reviewEvidence };
}
