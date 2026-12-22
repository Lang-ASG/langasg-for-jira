import type { Failure, Review, Snapshot, WhatIf } from './contracts';
import { criticalPath, dependencyPaths } from './critical-path';
import { pickIssues } from './picker';
import { aggregate, revisionOf, type SafeReview } from './review/evidence';
import { reviewBlocker, type reviewService } from './review/service';
import {
  actionMapping, failure, issueKey, linkCatalog, optionalString, record, scan, ScanError,
  type Identity, type JiraReader,
} from './scan';

export type ReviewReader = Pick<ReturnType<typeof reviewService>, 'review'>;
async function readAction<T extends { ok: true }>(
  identity: Identity | undefined, run: (caller: Identity) => Promise<T>,
): Promise<T | Failure> {
  if (!identity) return { ok: false, message: 'A signed-in Jira user is required.' };
  try {
    return await run(identity);
  } catch (error) {
    return failure(error);
  }
}

// Caller-visible text may itself contain a Jira mention or a known account ID.
// Never pass a Jira user object, raw cache certificate or KVS record to a tool.
function cleanText(identity: Identity, snapshot?: Snapshot) {
  const known = new Set([identity.viewer, snapshot?.assignee?.accountId, snapshot?.reporter?.accountId]);
  // Match known IDs literally, including after punctuation such as "owner:".
  // Very short IDs need token boundaries to avoid obscuring ordinary words.
  const ids = [...known].filter((id): id is string => !!id && id.length >= 6);
  return (text: string) => {
    // Do not try to parse nested receipts or reviewer assignments from Jira text.
    if (/\b(?:own|pair|choice|role)["']?\s*[:=]|\b(?:roundId|assignee|reporter)\b/i.test(text)) return '';
    let result = text
      .replace(/\[~accountid:[^\]]+\]|\[redacted\]/gi, ' ')
      .replace(/["']?\baccountid["']?\s*[:=]\s*["']?[^\s,"'<>)}\]]+["']?/gi, ' ')
      .replace(/[^\s<>()]+/g, token => token.includes('@') ? ' ' : token)
      .replace(/\b(?:\d+:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, ' ')
      .replace(/\b[a-z0-9]{24}\b/gi, token => /\d/.test(token) && /[a-z]/i.test(token) ? ' ' : token);
    for (const id of ids) result = result.replaceAll(id, ' ');
    result = result.replace(/[a-z0-9_-]+/gi, token => known.has(token) ? ' ' : token);
    return result === text ? text : result.replace(/\s+/g, ' ').trim();
  };
}

export function findReleases(reader: JiraReader, identity: Identity | undefined, payload: unknown) {
  return readAction(identity, async caller => {
    const input = record(payload);
    const query = optionalString(input.query)?.replace(/\s+/g, ' ');
    if (!query) throw new ScanError('Enter a release name, partial summary or issue key prefix.');
    const value = input.limit ?? 8;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new ScanError('Use a numeric result limit.');
    const limit = Math.min(8, Math.max(1, Math.trunc(value)));
    const clean = cleanText(caller);
    const issues = (await pickIssues(reader, query, limit))
      .map(({ key, summary }) => ({ key, summary: clean(summary) }));
    const nextStep = !issues.length ? 'Try another search term or ask for the exact Jira release key.'
      : issues.length > 1 ? 'If several keys fit, ask which one before calling explain-release.'
      : 'Confirm the matching issue key and pass it as releaseKey to explain-release.';
    return { ok: true, query: clean(query), issues, nextStep };
  });
}

export function listLinkTypes(reader: JiraReader, identity: Identity | undefined) {
  return readAction(identity, async caller => {
    const { types, standard } = await linkCatalog(reader);
    const clean = cleanText(caller);
    // IDs must round-trip exactly. A sanitized ID could select a different link.
    if (types.some(type => clean(type.id) !== type.id)) throw new ScanError('Invalid Jira link type ID.');
    return {
      ok: true,
      types: types.map(({ id, name, inward, outward }) =>
        ({ id, name: clean(name), inward: clean(inward), outward: clean(outward) })),
      ...(standard && { standardBlocks: { id: standard.id, name: clean(standard.name), end: 'inwardIssue' as const } }),
    };
  });
}

async function readRelease(reader: JiraReader, caller: Identity, input: Record<string, unknown>) {
  if (input.expectedRevision !== undefined &&
      (typeof input.expectedRevision !== 'string' || !/^[0-9a-f]{64}$/.test(input.expectedRevision))) {
    throw new ScanError('Supply the full revision from the selected scan.');
  }
  const { snapshot, plan, scannedAt } = await scan(reader, caller, input.releaseKey, actionMapping(input));
  const root = snapshot.issues.find(item => item.key === snapshot.rootKey)!;
  const revision = revisionOf(snapshot);
  if (input.expectedRevision !== undefined && input.expectedRevision !== revision) {
    throw new ScanError('The selected revision or mapping differs. Refresh the Jira panel before comparing evidence.');
  }
  const { id, end, name, inward, outward } = snapshot.mapping;
  const clean = cleanText(caller, snapshot);
  if (clean(id) !== id) throw new ScanError('Invalid Jira link type ID.');
  const metadata = {
    evidenceScope: 'observed-revision' as const, readyNow: null, readiness: 'unverified' as const,
    deploymentAuthorized: false as const, linkTypeId: id, blockedByEnd: end,
    mapping: { name: clean(name), direction: clean(end === 'inwardIssue' ? inward : outward) },
    releaseKey: root.key, summary: clean(root.summary), revision, shortRevision: revision.slice(0, 12), scannedAt,
  };
  return { snapshot, plan, root, metadata, clean };
}

export interface IssueSummary { key: string; summary: string; status: string; category: string }
export interface RankedAction { key: string; summary: string; newlyActionable: string[]; reviewOpen: boolean }

type Metadata = Awaited<ReturnType<typeof readRelease>>['metadata'];
function reviewObservation(metadata: Metadata, value: Review, expected: unknown) {
  const reviewObservedAt = new Date().toISOString();
  const { review, reviewEvidence } = aggregate(metadata.revision, value);
  if (expected !== undefined && expected !== reviewEvidence) {
    throw new ScanError('Review observations differ. Withhold the result and request a new check.');
  }
  const reviewStatement = `Observed ${review.join ?? review.state} for ${metadata.releaseKey} on visible revision ${metadata.revision} ` +
    `(Jira scan ${metadata.scannedAt}, review read ${reviewObservedAt}). Current readiness is unverified. No deployment is authorized.`;
  return { review, reviewObservedAt, reviewEvidence, reviewStatement };
}

type Observation = ReturnType<typeof reviewObservation>;
export interface Explanation extends Metadata, Partial<Observation> {
  ok: true;
  issues: IssueSummary[];
  paths: string[][];
  actionable: string[];
  rankedActions: RankedAction[];
  reviewOpen: boolean;
  review?: SafeReview;
  hypothetical?: WhatIf & { remainingUnfinished: string[] };
  verdict: string;
}

export interface ReviewStatus extends Metadata, Observation {
  ok: true;
  blockerCount: number;
  unfinishedBlockers: string[];
  reviewOpen: boolean;
  review: SafeReview;
  verdict: string;
}

function unfinished(snapshot: Snapshot, except?: string) {
  return snapshot.issues.filter(i => i.key !== snapshot.rootKey && i.key !== except && i.category !== 'done')
    .map(i => i.key).sort();
}

function workVerdict(key: string, closed: boolean, ranked: RankedAction[], change?: WhatIf) {
  if (change) {
    const gain = change.newlyActionable.length ? change.newlyActionable.join(', ') : 'no additional work';
    return 'Finishing ' + change.assumeDone + ' would unlock ' + gain +
      (change.reviewOpen ? ' and open the review gate' : ' and leave the review gate closed') + ' for ' + key + '.';
  }
  if (closed) return key + ' was Done at scan time and voting was closed.';
  if (!ranked.length) return 'At scan time, no open blockers were visible for ' + key + ' and current readiness remains unverified.';
  const first = ranked[0];
  if (first.newlyActionable.length) return 'Finish ' + first.key + ' to unlock ' + first.newlyActionable.join(', ') + '.';
  if (ranked.length > 1) return ranked.map(item => item.key).join(', ') + ' can proceed in parallel.';
  return 'Finish ' + first.key + (first.reviewOpen ? ' to open the review gate for ' + key : ' next') + '.';
}

export function explain(
  reader: JiraReader, identity: Identity | undefined, payload: unknown,
  votes?: ReviewReader, enabled = Boolean(votes),
): Promise<Explanation | Failure> {
  return readAction(identity, async caller => {
    const input = record(payload);
    if (input.assumeDone != null && typeof input.assumeDone !== 'string') {
      throw new ScanError('Pass one issue key string from actionable as assumeDone. Omit it for current facts.');
    }
    const raw = optionalString(input.assumeDone);
    const assumption = raw && issueKey(raw);
    const { metadata, snapshot, plan, root, clean } = await readRelease(reader, caller, input);
    if (!root.blockers.length) throw new ScanError('No visible blockers. Verify the link direction and your access in Jira.');
    const change = plan.whatIf.find(item => item.assumeDone === assumption);
    if (assumption && !change) {
      throw new ScanError('Run explain-release without assumeDone, then choose one key from the current actionable list.');
    }
    const issues = [...snapshot.issues]
      .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      .map(({ key, summary, status, category }) => ({
        key, summary: clean(summary), status: clean(status), category: clean(category),
      }));
    const byKey = new Map(issues.map(issue => [issue.key, issue]));
    const rankedActions = plan.whatIf.map(({ assumeDone: key, newlyActionable, reviewOpen }) => ({
      key, summary: byKey.get(key)!.summary, newlyActionable, reviewOpen,
    }));
    return {
      ok: true, ...metadata, issues, paths: dependencyPaths(snapshot), actionable: plan.actionable,
      rankedActions, reviewOpen: plan.reviewOpen,
      verdict: workVerdict(root.key, root.category === 'done', rankedActions, change),
      ...(votes && reviewObservation(metadata, await votes.review(snapshot, plan, enabled), input.expectedReviewEvidence)),
      ...(change && { hypothetical: { ...change, remainingUnfinished: unfinished(snapshot, change.assumeDone) } }),
    };
  });
}

function reviewVerdict(key: string, review: SafeReview, remaining: number) {
  switch (review.state) {
    case 'closed': return key + ' was Done at scan time and voting was closed.';
    case 'blocked': return remaining
      ? key + ' had ' + remaining + ' unfinished visible prerequisite' + (remaining === 1 ? '' : 's') + '.'
      : 'No visible blockers for ' + key + ' were found, so review stays closed until the mapping is verified.';
    case 'disabled': return 'Live voting is disabled for ' + key + '.';
    case 'unavailable': return 'Review progress for ' + key + ' is unavailable.';
    case 'reviewersNeeded': return key + ' needs two eligible reviewers.';
    case 'waiting': return key + ' was awaiting review' +
      (review.count === undefined ? '' : ' with ' + review.count + ' of 2 decisions recorded') + '.';
    case 'complete': return 'Review for ' + key + ' was complete only for this observed revision' +
      (review.join ? ' with outcome ' + review.join : '') + ', and current readiness is unverified.';
  }
}

export function reviewStatus(
  reader: JiraReader, identity: Identity | undefined, payload: unknown,
  votes?: ReviewReader, enabled = Boolean(votes),
): Promise<ReviewStatus | Failure> {
  return readAction(identity, async caller => {
    const input = record(payload);
    const { snapshot, plan, metadata } = await readRelease(reader, caller, input);
    const unfinishedBlockers = unfinished(snapshot);
    const observation = reviewObservation(metadata, votes ? await votes.review(snapshot, plan, enabled)
      : reviewBlocker(snapshot, plan) ?? { state: enabled ? 'unavailable' : 'disabled' }, input.expectedReviewEvidence);
    return {
      ok: true, ...metadata, blockerCount: snapshot.issues.length - 1, unfinishedBlockers,
      reviewOpen: plan.reviewOpen, ...observation, verdict: reviewVerdict(snapshot.rootKey, observation.review, unfinishedBlockers.length),
    };
  });
}

export function planCriticalPath(reader: JiraReader, identity: Identity | undefined, payload: unknown) {
  return readAction(identity, async caller => {
    const { snapshot, plan, metadata, clean } = await readRelease(reader, caller, record(payload));
    const path = criticalPath(snapshot, plan);
    return { ok: true, ...metadata, ...path, steps: path.steps.map(step => ({ ...step, summary: clean(step.summary) })) };
  });
}

const verificationNotes = 'Lean 4 (8 axiom-free theorems) checks clearance equivalence, gate extensionality and ' +
  'unkeyed review-slot isolation in the model. Z3 SMT (19 obligations) checks bounded readiness, ' +
  'allClear vs noOpen truth tables for arity 0..8 and finite planner and ballot cases. ' +
  'A separate Lean model shows why two approvals for an observed revision cannot establish current readiness.';

export function inspectPlanProof(reader: JiraReader, identity: Identity | undefined, payload: unknown) {
  return readAction(identity, async caller => {
    const { snapshot, plan, metadata, clean } = await readRelease(reader, caller, record(payload));
    // Keep totals exact even when a large expansion needs an abbreviated audit trail.
    const reusedChecks = plan.checks.flatMap(({ id, operation, issueKey, reusedFrom, evidence }) =>
      reusedFrom ? [{ id, operation, issueKey, reusedFrom, evidence: clean(evidence) }] : []).slice(0, 32);
    return {
      ok: true, ...metadata,
      issueCount: snapshot.issues.length, counts: plan.counts, reusedChecks, verificationNotes,
    };
  });
}
