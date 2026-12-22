import { NeedsAuthenticationError } from '@forge/api';
import type { CastResult, IssueSearch, LinkOptions, Result } from './contracts';
import { failure, linkCatalog, record, scan, type Identity, type JiraReader } from './scan';
import { pickIssues } from './picker';
import { revisionOf } from './review/evidence';
import type { reviewService } from './review/service';

type Votes = ReturnType<typeof reviewService>;
const denied = { ok: false, message: 'Sign in to Jira to scan your visible issues.' } as const;

// Keep Forge's authentication and storage adapters outside this boundary. In
// particular, client-supplied issue facts, account IDs and roles are never used.
export function releases(reader: JiraReader, votes: Votes, enabled: boolean) {
  async function listLinkTypes(identity?: Identity): Promise<LinkOptions> {
    if (!identity) return denied;
    try {
      const { types, suggested, standard } = await linkCatalog(reader);
      return {
        ok: true, types,
        ...(suggested && { suggestedId: suggested.id }),
        ...(standard && { suggestedEnd: 'inwardIssue' as const }),
      };
    } catch (error) {
      return failure(error);
    }
  }

  async function searchIssues(identity: Identity | undefined, input: unknown): Promise<IssueSearch> {
    if (!identity) return denied;
    try {
      const rawQuery = record(input).query;
      const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
      if (!query) return { ok: true, issues: [] };
      return { ok: true, issues: await pickIssues(reader, query) };
    } catch (error) {
      return failure(error);
    }
  }

  async function analyze(identity: Identity | undefined, input: unknown): Promise<Result> {
    if (!identity) return denied;
    try {
      const { rootKey, mapping } = record(input);
      const { snapshot, plan, scannedAt, metrics } = await scan(reader, identity, rootKey, { mapping });
      const review = await votes.review(snapshot, plan, enabled);
      return {
        ok: true, sample: false, source: 'scan', rootKey: snapshot.rootKey, issues: snapshot.issues,
        mapping: snapshot.mapping, scannedAt, revision: revisionOf(snapshot), plan, review, metrics,
      };
    } catch (error) {
      return failure(error);
    }
  }

  async function cast(identity: Identity | undefined, input: unknown): Promise<CastResult> {
    if (!identity) return { status: 'forbidden' };
    if (!enabled) return { status: 'disabled' };
    try {
      const { rootKey, mapping, choice, revision, roundId } = record(input);
      if ((choice !== 'APPROVE' && choice !== 'HOLD') || typeof revision !== 'string' ||
          (roundId !== undefined && typeof roundId !== 'string')) return { status: 'forbidden' };
      const { snapshot, plan, scannedAt, metrics } = await scan(reader, identity, rootKey, { mapping });
      const outcome = await votes.cast(snapshot, plan, revision, choice, roundId);
      if (outcome.status === 'saved' || outcome.status === 'alreadyRecorded' || outcome.status === 'conflict') {
        const { recordedRoundId, ...ack } = outcome;
        const observed = await votes.review(snapshot, plan, enabled);
        // A privacy purge or rollover may replace the UUID before this read.
        // Never attach the replacement pair to the original receipt.
        const review = recordedRoundId && recordedRoundId === observed.roundId
          ? observed : { state: 'unavailable' as const };
        return {
          ...ack,
          analysis: {
            ok: true, sample: false, source: 'receipt', rootKey: snapshot.rootKey, issues: snapshot.issues,
            mapping: snapshot.mapping, scannedAt, revision: revisionOf(snapshot), plan, review, metrics,
          },
        };
      }
      return outcome;
    } catch (error) {
      if (error instanceof NeedsAuthenticationError) throw error;
      return { status: 'incomplete' };
    }
  }
  return { listLinkTypes, searchIssues, analyze, cast };
}
