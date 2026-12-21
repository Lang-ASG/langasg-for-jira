import type { IssueOption } from './contracts';
import { issueKey, record, ScanError, withinDeadline, type JiraReader } from './scan';

const invalidSearch = 'Jira returned incomplete or changing data. Verify access and required fields, then retry.';
const entities: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'",
};
function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|#x27);/g, m => entities[m] ?? m).trim();
}

// Preserve Jira's ranking across picker sections and deduplicate before limiting.
export async function pickIssues(reader: JiraReader, query: string, limit = 8): Promise<IssueOption[]> {
  const data = record(await withinDeadline(signal => reader.searchIssues(query, signal)));
  if (!Array.isArray(data.sections)) throw new ScanError(invalidSearch);
  const issues: IssueOption[] = [];
  const seen = new Set<string>();
  for (const section of data.sections) {
    const sec = record(section);
    if (sec.issues === undefined || sec.issues === null) continue;
    if (!Array.isArray(sec.issues)) throw new ScanError(invalidSearch);
    for (const item of sec.issues) {
      const entry = record(item);
      const key = issueKey(entry.key);
      if (seen.has(key)) continue;
      seen.add(key);
      const summary = typeof entry.summaryText === 'string'
        ? entry.summaryText.trim()
        : typeof entry.summary === 'string' ? stripTags(entry.summary) : '';
      issues.push({ key, summary });
      if (issues.length >= limit) return issues;
    }
  }
  return issues;
}
