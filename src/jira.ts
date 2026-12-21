import api, { getAppContext, route } from '@forge/api';
import { readJson, type Identity, type JiraReader } from './scan';

export function caller(accountId: unknown): Identity | undefined {
  if (typeof accountId !== 'string' || !accountId.trim()) return;
  const installation = getAppContext().installationAri.installationId;
  if (installation) return { installation, viewer: accountId };
}

export const jira: JiraReader = {
  async linkTypes(signal) {
    return readJson(
      await api.asUser().requestJira(route`/rest/api/3/issueLinkType`, { signal }),
      { notFound: 'Issue linking appears disabled on this Jira site. Ask a Jira admin to enable issue linking.' },
    );
  },
  async issue(key, signal) {
    return readJson(await api.asUser().requestJira(
      route`/rest/api/3/issue/${key}?fields=summary,status,updated,issuelinks,assignee,reporter`, { signal },
    ));
  },
  async searchIssues(query, signal) {
    // A fixed current search also includes issues outside the viewer's history.
    // The search term is a separate URL parameter and never becomes JQL.
    const currentJQL = 'created IS NOT EMPTY';
    return readJson(await api.asUser().requestJira(
      route`/rest/api/3/issue/picker?query=${query}&showSubTasks=true&currentJQL=${currentJQL}`, { signal },
    ));
  },
};
