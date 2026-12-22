import { configured } from './review/confirmation';
import * as tools from './explain';
import { caller, jira } from './jira';
import { review } from './review';

type ActionContext = { principal?: { accountId?: string } };
const liveVoting = () => process.env.LANGASG_LIVE_VOTING === 'true' && configured(process.env.LANGASG_CONFIRMATION_SECRET);

// Action inputs are untrusted. Only Forge's invocation principal selects the
// viewer. Only the two aggregate status tools receive a review reader.
export function findReleases(payload: unknown, context: ActionContext) {
  return tools.findReleases(jira, caller(context?.principal?.accountId), payload);
}

export function listLinkTypes(_payload: unknown, context: ActionContext) {
  return tools.listLinkTypes(jira, caller(context?.principal?.accountId));
}

export function explainRelease(payload: unknown, context: ActionContext) {
  return tools.explain(jira, caller(context?.principal?.accountId), payload, { review }, liveVoting());
}

export function checkReviewStatus(payload: unknown, context: ActionContext) {
  return tools.reviewStatus(jira, caller(context?.principal?.accountId), payload, { review }, liveVoting());
}

export function planCriticalPath(payload: unknown, context: ActionContext) {
  return tools.planCriticalPath(jira, caller(context?.principal?.accountId), payload);
}

export function inspectPlanProof(payload: unknown, context: ActionContext) {
  return tools.inspectPlanProof(jira, caller(context?.principal?.accountId), payload);
}
