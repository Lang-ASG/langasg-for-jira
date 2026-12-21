import Resolver from '@forge/resolver';
import { caller, jira } from './jira';
import { releases } from './releases';
import { cast, review, cleanup } from './review';

const service = releases(jira, { cast, review }, process.env.LANGASG_LIVE_VOTING === 'true');
const resolver = new Resolver();
resolver.define('listLinkTypes', ({ context }) => service.listLinkTypes(caller(context.accountId)));
resolver.define('searchIssues', ({ context, payload }) => service.searchIssues(caller(context.accountId), payload));
resolver.define('analyze', ({ context, payload }) => service.analyze(caller(context.accountId), payload));
resolver.define('cast', ({ context, payload }) => service.cast(caller(context.accountId), payload));
export const handler = resolver.getDefinitions();
export const privacyCleanup = cleanup;
