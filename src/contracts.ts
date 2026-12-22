export type Role = 'assignee' | 'reporter';
export type Choice = 'APPROVE' | 'HOLD';
export type Join = 'BOTH_APPROVE' | 'BOTH_HOLD' | 'SPLIT';
export interface LinkType { id: string; name: string; inward: string; outward: string }
export type Mapping = LinkType & { end: 'inwardIssue' | 'outwardIssue' };
export interface Issue {
  id: string; key: string; summary: string; status: string; statusId: string;
  category: string; // Jira statusCategory.key, e.g. 'done'
  updated: string; blockers: string[]; // issue keys
}
export interface Person { accountId: string; active: boolean; accountType: string }
export interface Graph { rootKey: string; issues: Issue[] }
export interface Snapshot extends Graph {
  historyDigest: string;
  installation: string; viewer: string; mapping: Mapping;
  assignee: Person | null; reporter: Person | null;
}
export interface Scope { installation: string; viewer: string; scenario: string }
export interface WhatIf { assumeDone: string; newlyActionable: string[]; reviewOpen: boolean }
export interface Check {
  id: string; operation: string; issueKey: string; role: Role; value: boolean;
  dependencies: string[]; controls: string[]; reusedFrom?: string; evidence: string;
}
export interface Plan {
  actionable: string[]; // ranked
  clear: Record<string, boolean>; // prerequisites
  reviewOpen: boolean; // clearance gate only
  whatIf: WhatIf[]; checks: Check[];
  counts: { logical: number; physical: number; reused: number };
}
export interface Rehearsal {
  ordinary: [Choice, Choice]; ordinaryJoin: Join;
  safe: [Choice, Choice]; join: Join; unsafeReplay: [Choice, Choice]; unsafeJoin: Join;
}
export interface Receipt { choice: Choice; at: string }
export interface Review {
  state: 'blocked' | 'closed' | 'reviewersNeeded' | 'waiting' | 'complete' | 'disabled' | 'unavailable';
  role?: Role; roundId?: string; count?: number; own?: Receipt; expiresAt?: string;
  pair?: [Choice, Choice]; join?: Join;
}
export type CastResult = {
  status: 'saved' | 'alreadyRecorded' | 'conflict' | 'stale' | 'forbidden' | 'incomplete' | 'disabled';
  receipt?: Receipt;
  analysis?: Analysis;
};
export interface Analysis extends Graph {
  confirmation?: string;
  reviewObservedAt?: string;
  reviewEvidence?: string;
  source?: 'scan' | 'receipt';
  ok: true; sample: boolean; mapping: Mapping; scannedAt: string; revision: string;
  plan: Plan; review: Review;
  metrics?: { issueReads: number; linkTypeReads: number; scanMs: number; planningMs: number };
}
export interface Failure { ok: false; message: string }
export type Result = Analysis | Failure;
export type LinkOptions = {
  ok: true; types: LinkType[]; suggestedId?: string; suggestedEnd?: Mapping['end'];
} | Failure;
export interface IssueOption { key: string; summary: string }
export type IssueSearch = { ok: true; issues: IssueOption[] } | Failure;
export const CONFIRMATION_MS = 5 * 60 * 1000;
export const POLICY_VERSION = 'langasg.jira.release.v4';
