import api, { getAppContext, route } from '@forge/api';
import { readJson, ScanError, type Identity, type JiraReader } from './scan';

export function caller(accountId: unknown): Identity | undefined {
  if (typeof accountId !== 'string' || !accountId.trim()) return;
  const installation = getAppContext().installationAri.installationId;
  if (installation) return { installation, viewer: accountId };
}

const ISSUE_BYTES = 1024 * 1024;
const TOO_LARGE = 'An issue response exceeded 1 MiB. Choose a smaller release.';

export const jira: JiraReader = {
  async linkTypes(signal) {
    return readJson(
      await api.asUser().requestJira(route`/rest/api/3/issueLinkType`, { signal }),
      { notFound: 'Issue linking appears disabled on this Jira site. Ask a Jira admin to enable issue linking.' },
    );
  },
  async issue(key, signal) {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${key}?fields=summary,status,updated,issuelinks,assignee,reporter&expand=changelog`, { signal },
    );
    if (!response.ok) return readJson(response);
    // Forge exposes a buffered body. Check both the declared and actual byte
    // count before decoding or parsing expanded data.
    if (Number(response.headers.get('content-length')) > ISSUE_BYTES) throw new ScanError(TOO_LARGE);
    const body = await response.arrayBuffer();
    if (body.byteLength > ISSUE_BYTES) throw new ScanError(TOO_LARGE);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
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
