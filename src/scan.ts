import { NeedsAuthenticationError } from '@forge/api';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Failure, Issue, LinkType, Mapping, Person, Snapshot } from './contracts';
import { plan, PlanError } from './planner';

export interface Identity { installation: string; viewer: string }
export interface JiraReader {
  linkTypes(signal: AbortSignal): Promise<unknown>;
  issue(key: string, signal: AbortSignal): Promise<unknown>;
  searchIssues(query: string, signal: AbortSignal): Promise<unknown>;
}

const INVALID = 'Jira returned incomplete or changing data. Verify access and required fields, then retry.';
const LINKING_DISABLED = 'Issue linking appears disabled on this Jira site. Ask a Jira admin to enable issue linking.';
const MAPPING = 'Link direction is unclear or has changed. Check the link type and confirm its blocked-by end again.';
const SELECT = 'Call list-link-types and retry with linkTypeId and blockedByEnd (inwardIssue or outwardIssue).';
const STANDARD = 'No unique standard English Blocks mapping was found. ' + SELECT;
const TIMEOUT = 'The 15-second Jira scan timed out. Retry or choose a smaller release.';
const SCAN_MS = 15_000;
const CONCURRENCY = 4;
const UNAVAILABLE = 'Unable to complete this scan. Check your Jira permissions and try again.';

export class ScanError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}
export function failure(error: unknown): Failure {
  // Forge must receive this exception to prompt for user consent.
  if (error instanceof NeedsAuthenticationError) throw error;
  if (error instanceof ScanError) return { ok: false, message: error.message };
  if (error instanceof PlanError && error.code !== 'GRAPH') return { ok: false, message: error.message };
  return { ok: false, message: UNAVAILABLE };
}

export async function readJson(
  response: Pick<Response, 'ok' | 'status' | 'json'>,
  options?: { notFound?: string },
): Promise<unknown> {
  if (response.status === 429) throw new ScanError('Jira is rate limiting this scan. Wait a moment and retry.', 429);
  if (response.status === 404 && options?.notFound) throw new ScanError(options.notFound, 404);
  if (!response.ok) throw new ScanError(UNAVAILABLE, response.status);
  return response.json();
}

// Racing the deadline also bounds a reader that ignores cancellation. The signal
// prevents further requests from being scheduled when an in-flight read returns.
export async function withinDeadline<T>(run: (signal: AbortSignal) => Promise<T>, ms = SCAN_MS): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ScanError(TIMEOUT));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer!);
    controller.abort();
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ScanError(INVALID);
  return value as Record<string, unknown>;
}
function field(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new ScanError(INVALID);
  return value;
}
export function issueKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,127}-[1-9][0-9]{0,18}$/i.test(value.trim())) {
    throw new ScanError('Enter a valid Jira issue key.');
  }
  return value.trim().toUpperCase();
}

export async function loadTypes(reader: JiraReader, signal: AbortSignal): Promise<LinkType[]> {
  let response: unknown;
  try {
    response = await reader.linkTypes(signal);
  } catch (error) {
    if (error instanceof ScanError && error.status === 404) throw new ScanError(LINKING_DISABLED, 404);
    throw error;
  }
  const { issueLinkTypes } = record(response);
  if (!Array.isArray(issueLinkTypes)) throw new ScanError(INVALID);
  const types = issueLinkTypes.map(item => {
    const { id, name, inward, outward } = record(item);
    return { id: field(id), name: field(name), inward: field(inward), outward: field(outward) };
  });
  if (new Set(types.map(t => t.id)).size !== types.length) throw new ScanError(MAPPING);
  return types;
}
const label = (text: string) => text.trim().toLowerCase();
export function blocks(types: LinkType[]): LinkType | undefined {
  const named = types.filter(type => label(type.name) === 'blocks');
  return named.length === 1 ? named[0] : undefined;
}
export function isStandardBlocks(type: LinkType): boolean {
  return label(type.name) === 'blocks' && label(type.inward) === 'is blocked by' &&
    label(type.outward) === 'blocks';
}

export async function linkCatalog(reader: JiraReader) {
  const types = await withinDeadline(signal => loadTypes(reader, signal));
  const suggested = blocks(types);
  const standard = suggested && isStandardBlocks(suggested) ? suggested : undefined;
  return { types, suggested, standard };
}

function selectMapping(types: LinkType[], input: unknown): Mapping {
  const provided = record(input);
  const type = types.find(t => t.id === provided.id);
  const end = provided.end;
  if (!type || type.name !== provided.name || type.inward !== provided.inward ||
      type.outward !== provided.outward || label(type.inward) === label(type.outward) ||
      (end !== 'inwardIssue' && end !== 'outwardIssue')) throw new ScanError(MAPPING);
  if (isStandardBlocks(type) && end !== 'inwardIssue') throw new ScanError(MAPPING);
  return { ...type, end };
}
function standardMapping(types: LinkType[]): Mapping {
  const type = blocks(types);
  if (!type || !isStandardBlocks(type)) {
    throw new ScanError(STANDARD);
  }
  return { ...type, end: 'inwardIssue' };
}

function reviewer(value: unknown): Person | null {
  if (!value || typeof value !== 'object') return null;
  const { accountId, accountType, active } = record(value);
  if (typeof accountId !== 'string' || !accountId.trim() || typeof accountType !== 'string' ||
      typeof active !== 'boolean') return null;
  return { accountId, accountType, active };
}

// A bounded change witness, never a version clock. Do not retain history
// bodies, authors, or field values, and never request a second history page.
function changeEvidence(value: unknown) {
  const { startAt, maxResults, total, histories } = record(value);
  if (startAt !== 0 || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
      typeof maxResults !== 'number' || !Number.isSafeInteger(maxResults) || maxResults < 0 ||
      !Array.isArray(histories) || histories.length > 100 || (total > 0 && histories.length === 0) ||
      histories.length !== Math.min(total, maxResults)) throw new ScanError(INVALID);
  const ids = histories.map(item => {
    const id = field(record(item).id);
    if (id.length > 128 || id !== id.trim()) throw new ScanError(INVALID);
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new ScanError(INVALID);
  return { total, ids: ids.sort() };
}

function normalize(value: unknown, expected: string, mapping: Mapping) {
  const raw = record(value);
  const key = issueKey(raw.key);
  const fields = record(raw.fields);
  const status = record(fields.status);
  const updated = field(fields.updated);
  if (key !== expected || !Array.isArray(fields.issuelinks) || !Number.isFinite(Date.parse(updated))) {
    throw new ScanError(INVALID);
  }
  const links = new Map<string, string>();
  for (const item of fields.issuelinks) {
    const link = record(item);
    if (field(record(link.type).id) !== mapping.id) continue;
    const inward = Boolean(link.inwardIssue);
    const outward = Boolean(link.outwardIssue);
    if (inward === outward) throw new ScanError(INVALID);
    if (!link[mapping.end]) continue;
    const target = record(link[mapping.end]);
    const targetKey = issueKey(target.key);
    const targetId = field(target.id);
    if (links.has(targetKey) && links.get(targetKey) !== targetId) throw new ScanError(INVALID);
    links.set(targetKey, targetId);
    if (links.size > 8) throw new ScanError('More than eight immediate blockers. Choose a smaller release or check the link type.');
  }
  const issue: Issue = {
    key, id: field(raw.id), summary: field(fields.summary), updated,
    status: field(status.name), statusId: field(status.id), category: field(record(status.statusCategory).key),
    blockers: [...links.keys()].sort(),
  };
  const history = changeEvidence(raw.changelog);
  return { issue, links, history, assignee: reviewer(fields.assignee), reporter: reviewer(fields.reporter) };
}

export type ScanMode = { standard: true } | { mapping: unknown } |
  { linkTypeId: string; blockedByEnd: Mapping['end'] };

export function optionalString(value: unknown): string | undefined {
  if (value == null) return;
  if (typeof value !== 'string') throw new ScanError('Expected a string input.');
  return value.trim() || undefined;
}

export function actionMapping(input: Record<string, unknown>): ScanMode {
  const linkTypeId = optionalString(input.linkTypeId);
  const blockedByEnd = optionalString(input.blockedByEnd);
  if (!linkTypeId && !blockedByEnd) return { standard: true };
  if (!linkTypeId || (blockedByEnd !== 'inwardIssue' && blockedByEnd !== 'outwardIssue')) {
    throw new ScanError(SELECT);
  }
  return { linkTypeId, blockedByEnd };
}

// Page submissions include the originally confirmed labels. For actions we
// bind the supplied ID to this scan's catalog, never to client-supplied labels.
function resolveMapping(types: LinkType[], mode: ScanMode): Mapping {
  if ('standard' in mode) return standardMapping(types);
  if ('mapping' in mode) return selectMapping(types, mode.mapping);
  const type = types.find(item => item.id === mode.linkTypeId);
  if (!type) throw new ScanError('Unknown link type. ' + SELECT);
  return selectMapping(types, { ...type, end: mode.blockedByEnd });
}

export function scan(reader: JiraReader, identity: Identity, input: unknown, mode: ScanMode) {
  return withinDeadline(async signal => {
    const started = performance.now();
    const rootKey = issueKey(input);
    let issueReads = 0;
    let linkTypeReads = 0;
    function checkDeadline() {
      signal.throwIfAborted();
      // An already resolved read can resume before the timer callback runs.
      if (performance.now() - started >= SCAN_MS) throw new ScanError(TIMEOUT);
    }
    async function readMapping() {
      checkDeadline();
      linkTypeReads++;
      return resolveMapping(await loadTypes(reader, signal), mode);
    }
    const mapping = await readMapping();
    async function readIssue(key: string) {
      checkDeadline();
      issueReads++;
      return normalize(await reader.issue(key, signal), key, mapping);
    }
    const expectedIds = new Map<string, string | undefined>([[rootKey, undefined]]);
    const queue = [rootKey];
    const observed: ReturnType<typeof normalize>[] = [];
    // Admit new keys only after a batch completes, so request ordering is stable
    // and siblings that share an ancestor never schedule two reads of it.
    while (queue.length) {
      const batch = await Promise.all(queue.splice(0, CONCURRENCY).map(readIssue));
      for (const node of batch) {
        const { issue } = node;
        if (issue.key === rootKey) expectedIds.set(rootKey, issue.id);
        if (expectedIds.get(issue.key) !== issue.id) throw new ScanError(INVALID);
        observed.push(node);
        for (const key of issue.blockers) {
          const id = node.links.get(key)!;
          if (expectedIds.has(key)) {
            if (expectedIds.get(key) !== id) throw new ScanError(INVALID);
            continue;
          }
          if (expectedIds.size >= 12) throw new ScanError('More than 12 issues in this scan. Choose a smaller release or check the link type.');
          expectedIds.set(key, id);
          queue.push(key);
        }
      }
    }
    if (new Set(expectedIds.values()).size !== observed.length) throw new ScanError(INVALID);

    // Resolve the catalog again at the discovery barrier. An edit while that
    // read is pending is now upstream of every issue validation.
    if (!isDeepStrictEqual(mapping, await readMapping())) throw new ScanError(MAPPING);
    // Map equality retains target IDs without depending on link order.
    for (let i = 0; i < observed.length; i += CONCURRENCY) {
      await Promise.all(observed.slice(i, i + CONCURRENCY).map(async first => {
        const fresh = await readIssue(first.issue.key);
        if (!isDeepStrictEqual(first, fresh)) throw new ScanError(INVALID);
      }));
    }
    checkDeadline();
    const histories = observed.map(({ issue, history }) => [issue.id, history] as const)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const historyDigest = createHash('sha256').update(JSON.stringify(histories)).digest('hex');
    const { assignee, reporter } = observed[0];
    const issues = observed.map(node => node.issue);
    const snapshot: Snapshot = { rootKey, issues, mapping, assignee, reporter, historyDigest, ...identity };
    const scannedAt = new Date().toISOString();
    const resolved = performance.now();
    const result = plan(snapshot, { ...identity, scenario: 'live' });
    const finished = performance.now();
    if (finished - started >= SCAN_MS) throw new ScanError(TIMEOUT);
    const metrics = {
      issueReads, linkTypeReads, scanMs: Math.round(resolved - started),
      planningMs: Math.round(finished - resolved),
    };
    return { snapshot, plan: result, scannedAt, metrics };
  });
}
