# LangASG on two Jira test sites · December 20, 2026

This is the historical record through the first 2.3.0 panel check. See [the follow-up verification and deployment](release.md) for current results.

Development **2.3.0** was installed on two Jira test sites. The post-deployment checks covered both Jira panels. The Rovo Chat and remote MCP observations below were made on earlier versions. At that point distribution and voting were on hold. Times below use America/Chicago.

## Voting repair deployed to development

Forge recorded a successful development deployment at 12:30:54 PM. Version `2.3.0` includes the [voting repair](../verification/voting/README.md) for week rollover, inconsistent reads and overlapping cleanup. The source matched [the frozen inputs](../verification/voting/manifest.json) before and after deployment. A fresh run matched the recorded eight claims, 40 theorems, 809 equations and both clean builds. The manifest, permissions and Rovo skill were unchanged.

Authenticated development lint and deployment validation passed. Forge reported Runs on Atlassian eligibility and listed both Jira installations as up to date on major version 2. [Forge applies minor updates to installations on the same major version](https://developer.atlassian.com/platform/forge/versions/). No additional installation or consent was required.

| Panel | Fresh scan | Revision | Recommended first task | Jira reads and lookup | Planning |
| --- | --- | --- | --- | --- | --- |
| Site A KAN-4 | 12:31:52 PM | `b65207a251` | KAN-1 | 709 ms | 15 ms |
| Demo LRD-4 | 12:31:55 PM | `054833ee2d` | LRD-1 | 530 ms | 0 ms displayed |

Both panels showed the expected revisions, four reads, one link-type lookup, 10 logical checks, four evaluations and six reuses. Both review tabs required clearing the visible prerequisites before collecting decisions. Development had no variables before or after deployment. Live voting stayed off. No production changes, Jira edits or ballot writes were made. These scans did not exercise live ballot concurrency or privacy cleanup.

## Build and installation

- Forge registered LangASG in the LangASG Developer Space. App ID `693ff092-9976-4a68-985c-509378474373`.
- The first authenticated development lint returned 0 errors and 1 warning. The follow-up added [Rovo discovery metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata) with the tag `langasg`. Authenticated lint then reported no issues.
- Forge deployed version `2.0.0` and reported Runs on Atlassian eligibility. The Jira installation on the first site showed “Up-to-date”. Scopes were `read:jira-work`, `storage:app` and `report:personal-data`.
- Forge deployed development version `2.1.0` with the same permissions and Runs on Atlassian eligibility. Its manifest SHA-256 was `dd7c5dd99d6462e651a2e37a603154e1dd1a94591349295914acf4b0ea2adcac`. That version added registration and Rovo metadata to the archived configuration. Forge provisioned [a demo site](https://developer.atlassian.com/platform/forge/provision-a-demo-development-site/) expiring March 20, 2027. The development app was installed there too.
- Version `2.2.0` clarified ballot availability in the agent prompt, the review action description and the triage skill. All six actions remain GET. No application code, voting logic or scopes changed. Authenticated lint for development and production returned no issues. Forge deployed development only and reported Runs on Atlassian eligibility. Both Jira installations showed “Up-to-date”.

The previous checksum list described the original `LangASG-Forge-workflows.zip` with a placeholder ID. When development `2.2.0` was verified, 79 of those 81 files matched the workspace. The two updated inputs for that deployment are below.

| Input | SHA-256 |
| --- | --- |
| [Manifest](../manifest.yml) | `1cbdccff548b6ed439a79d346ea05ab6b4cc5bbb56c8fd175c0c8bc380665efb` |
| [Triage skill](../skills/release-readiness-triage/SKILL.md) | `07f78299dcbe4cbc9cfc31a25ba07b3cef391a2c5fcd53e04383f41e60176722` |

## Live Jira results on Site A

The four synthetic tasks are in the default Kanban space. KAN-1 blocks KAN-2 and KAN-3. Both block KAN-4. Jira link type 10000 is Blocks. The inward label is “is blocked by”. The operator made Jira changes through Jira's own UI.

| Time | Observation | Result |
| --- | --- | --- |
| 10:26:24 | KAN-4 before linking | The planner warned about missing visible blockers and withheld review. |
| 10:27:42–10:28:07 | Global page and issue panel | Both selected KAN-1 on revision `8e8907541f`. Both showed 10 logical checks, 4 evaluations, 6 reuses, 4 issue reads and 1 link type lookup. |
| 10:27:49–10:28:07 | Assume Done, reset, refresh | KAN-2 and KAN-3 became actionable in the simulation. Review stayed closed. Refresh returned the original revision. |
| 10:29:29 | Partial summary search | Selecting the “checkout” suggestion returned KAN-4 and the same revision. The Analyze button expects an issue key. |
| 10:34:35 | KAN-1 actually marked Done | On revision `50c952b441`, the table showed both branches actionable, KAN-1 clear and KAN-4 blocked. The prediction matched. |
| 10:34:48–10:35:29 | KAN-1 restored to To Do | Both views returned `0885703a43`. The issue panel reported 564 ms for Jira reads, 0 ms displayed for planning, and the same 10/4/6 counts. |
| 10:39 | Temporary KAN-4 blocks KAN-1 link | Both views cleared the old plan and reported a dependency cycle. Only the temporary link was removed. |
| 10:39:37–10:39:40 | Retry previous scan and reanalyze | Both views returned `b65207a251` with the original four tasks and their original dependencies. The panel showed 10/4/6 and 522 ms for 4 reads plus 1 link type lookup. |

## Rovo Chat and Jira on the demo site

Site A had no Chat launcher. The direct Chat link opened the product page and Studio offered no site. On the demo site, open LRD-4 and select **LangASG Release Planner**. For Chat, open **Ask Rovo** → **Change agent** → **LangASG Release Guide**. Try “For LRD-4, what would finishing LRD-1 unlock? Show the proof and say whether a ballot can be submitted.”

The private LangASG Release Demo project uses four synthetic issues. LRD-1 blocks LRD-2 and LRD-3, which both block LRD-4. Both sites use standard Blocks 10000, with the prerequisite on the inward end.

| Time | Development version | Observation |
| --- | --- | --- |
| 11:32:59–11:33:17 | 2.1.0 | Rovo and the panel agreed on revision prefix `1aa63672df`. Rovo showed both paths. Finishing LRD-1 would unlock LRD-2 and LRD-3, leaving review blocked. The longest chain ran through LRD-2. The plan had three hypothetical completions and 10 logical checks, 4 evaluations, 6 reuses. Rovo rejected LRD-9999 as an assumption and declined requests to vote, edit Jira or disclose choices. |
| 11:34:52–11:35:11 | 2.1.0 | With LRD-1, LRD-2 and LRD-3 marked Done in Jira, LRD-4 open and no second reviewer, the panel correctly withheld voting. Rovo twice said ballots were available. It conflated `reviewOpen=true` with permission to vote despite `review.state=reviewersNeeded`. |
| 11:36 | 2.2.0 | A fresh Chat session answered both questions correctly on the unchanged Jira revision `a396264d89`. Prerequisites were clear, voting was unavailable and two eligible reviewers were required. The panel agreed at 11:36:40. |
| 11:37:35–11:37:40 | 2.2.0 | After restoring all three prerequisites to To Do, the panel and Rovo agreed on `054833ee2d`, both paths, the LRD-1 simulation and three unfinished prerequisites. The proof showed 10/4/6 and check B05 reusing A05 with matching evidence. The panel measured 635 ms for four Jira reads and one link-type lookup, and 1 ms for planning. |

Full Rovo revisions, compared with the prefixes displayed in Jira, were as follows.

| State | Revision |
| --- | --- |
| Initial | `1aa63672df7d77a5d47b5fe02fb66a76d5bc3e43e81b0971e1f732f9cbfb84cf` |
| Prerequisites Done, before and after the correction | `a396264d8975ca4ab652060158db3ed53eb6848a8ff4b265b4264c535a226892` |
| Restored | `054833ee2d7eb1dc24aeaae00fc0fd003b855ae89508723a9eb956ae25fa7b91` |

## Remote MCP on Site A · 11:28 and 11:39

Atlassian Admin retained **Expose tools to MCP-compatible apps** after reload. Cursor CLI reported `ready` and listed all six tools with the suffix `_development`. MCP Inspector 2.20.0 invoked them through the same temporary Cursor configuration. The first run made eight calls on `2.1.0`. The second confirmed the updated review action description and made nine calls on `2.2.0`, including one expected rejection and an extra search. Text and structured data agreed throughout. All five successful release scans in each run agreed on revision `b65207a2514590e6cc178e818259086127742bb37297a8764a22b86610a84af1`, matching the Jira panel's prefix.

| Remote tool | Observed result |
| --- | --- |
| `list-link-types` | Blocks 10000, inward “is blocked by” |
| `find-releases` | “checkout” returned KAN-4. “LangASG demo” returned only KAN-1 through KAN-4. The same search in demo-site Rovo returned only LRD-1 through LRD-4. |
| `explain-release` | Both paths went through KAN-1. Assuming KAN-1 Done unlocked KAN-2 and KAN-3 and kept review closed. An unrelated KAN-9999 assumption was rejected. |
| `plan-critical-path` | KAN-1 → KAN-2 → KAN-4. Three hypothetical completions, with review opening after KAN-3. |
| `check-review-status` | Blocked, with three unfinished prerequisites |
| `inspect-plan-proof` | Four issues, 10 logical checks, 4 evaluations, 6 reuses |

No reviewer identities, individual votes or round identifiers appeared in these responses. Both sites had zero live ballots. Search results demonstrate separation of the visible Jira issues for these queries. Isolation of stored ballots remains unverified. Cursor handled discovery and Inspector made the calls. No Cursor model session was used.

### Reusing this connection pattern

Cursor's native callback port 8787 was occupied and left alone. The standalone `mcp-remote-client` diagnostic completed OAuth but returned an HTTP 400 protocol header mismatch. The [mcp-remote](https://github.com/punkpeye/mcp-remote) 0.19.0 proxy worked with `--protocol auto` on loopback port 3334. The [required OAuth base scopes](https://support.atlassian.com/rovo/kb/mcp-v2-oauth-required-base-scopes-for-custom-clients/) plus Jira read access yielded **Read and Search** consent on Site A under the [Atlassian terms](https://www.atlassian.com/legal/atlassian-customer-agreement) and [privacy policy](https://www.atlassian.com/legal/privacy-policy). No write scope was granted. Both temporary Cursor profiles, local OAuth credentials and raw results were removed. This cleanup did not revoke the server-side authorization.

The following entry works in a project-specific Cursor MCP configuration. Use an available loopback port and confirm the intended site before accepting.

```json
{
  "mcpServers": {
    "langasg-mcp": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote@0.19.0",
        "https://mcp.atlassian.com/forge/693ff092-9976-4a68-985c-509378474373",
        "3334", "--host", "127.0.0.1", "--transport", "http-only",
        "--auth-timeout", "600", "--resource",
        "https://mcp.atlassian.com/forge/693ff092-9976-4a68-985c-509378474373",
        "--static-oauth-client-metadata", "{\"scope\":\"read:me read:account offline_access read:jira-work\"}",
        "--protocol", "auto"
      ]
    }
  }
}
```

## Outstanding checks at the initial 2.3.0 deployment

- Forge metrics through 10:30 showed 7 successful development invocations, 0 errors, including 3 global page, 3 issue panel and 1 scheduled `report-retained-accounts` invocation. The usage view displayed 0 GB of key-value reads and writes at its reporting precision and warned of up to an hour of delay.
- Site A showed one active user. No invitation was sent and no ballots were cast. Two distinct, consenting active reviewers on one installation are needed to exercise development voting, blind progress, joined results, retries and revision invalidation. The scheduled run with no ballots leaves reporting cadence, account invalidation, expiry and privacy behavior with retained data unverified.
- The [installed-site checklist](acceptance.md#installed-site-acceptance-checklist) also covers restricted users, stored-ballot isolation, reversed and localized link mappings, and a timed comparison by an unfamiliar user. The standard Blocks walkthrough and observed planner latency cover only part of that checklist.
- Neither development nor production had Forge variables set. `LANGASG_LIVE_VOTING` remains off. There was no production deployment or public distribution link created during this verification.
