# Installed-site follow-up

**Status on December 20, 2026.** One consenting account was available. No other user was invited. Live voting was off in development and production. The [automated two-session suite](../e2e/two-reviewers.spec.ts) supplies regression coverage using simulated accounts, Jira and storage. It cannot establish human completion time, Jira authorization, privacy reporting cadence or the behavior of a real Forge storage transaction.

## Timed comparison

Recruit someone who has never seen either test release or this planner. Use two fresh, matched four-issue releases with unrelated names and keys. Both have one shared unfinished prerequisite, two open branches and one open release. Give the participant normal browse rights. Use the same device and connection for both tasks. Keep the answer key out of the participant's view.

1. Randomly assign one graph to Jira alone and the other to LangASG. Alternate the starting tool for the next participant. Keep the LangASG panel closed for the Jira-only task.
2. Read the same prompt both times. “Which task should we finish first to make the most work available immediately? Give its key and the keys of the work that would become available.”
3. Start a stopwatch as soon as the release result or the Jira issue is visible. Stop at the first unassisted answer containing all three keys. Record first-answer errors, corrections and requests for help separately. Mark any assisted or abandoned attempt. Keep elapsed time for attempts over the 60-second target.
4. Record load time separately if desired. The planner’s scan and calculation times measure the software. They do not measure a person's completion time. Use anonymous session numbers and synthetic keys only.

| Session | Tool and order | Graph | First answer correct | Unassisted seconds | Errors or help | Within 60 s |
| --- | --- | --- | --- | --- | --- | --- |
| Pending | Jira | | | | | |
| Pending | LangASG | | | | | |

## Two consenting reviewers

Use the [installed-site checklist](acceptance.md#installed-site-acceptance-checklist), steps 4–7, in a development installation with disposable issues. Confirm privacy administration, reporting cadence and authorization before enabling ballot collection. Use separate authenticated browser profiles. Keep production voting off. Do not use a real release or close a real employee's account to test erasure.

| Check | Evidence required to mark it complete |
| --- | --- |
| Restricted visibility | One profile can see all four issues. The other cannot see one branch. Confirm the limited search, graph, revision and aggregate outputs. Denying a known read clears the previous result. Approvals from different revisions never combine. |
| Blind decision and retry | After restoring equal permissions, both profiles see the same revision. The first choice is visible only to its author. Verify aggregate-only tool responses, a same-choice retry, a conflicting retry and the ordered split. |
| Overlap and stale confirmation | On fresh evidence, synchronize two confirmations. On two empty views expect one save and one request to refresh. Confirm the same round after refreshing the second profile. Then change the evidence while a confirmation is open. The old confirmation must fail. |
| Installation boundary | Compare two authorized installations with equivalent issue data. A saved ballot in one must leave the other unchanged. Separate revision hashes alone are insufficient. |
| Erasure and expiry | Verify an authorized test-account change is reported by the scheduled job, both receipts disappear and a fresh round starts empty. Observe seven-day logical expiry and record physical removal separately. |
| Closeout | Disable development voting and redeploy. Check the flag, release state and cleanup progress. Record version, time and anonymized results without names, account IDs, choices, access tokens or raw requests. |

An independent site admin should also use the [public installation link](../README.md#install-and-try-it) to test external distribution. The contributor installation on the demo site exercises a different installation path.
