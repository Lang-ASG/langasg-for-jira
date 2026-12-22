# Release triage from an MCP client

The LangASG Release Guide uses the [release-readiness-triage skill](../skills/release-readiness-triage/SKILL.md) in Rovo. The same six read-only tools are available to approved MCP clients through `langasg-mcp`. Attach the skill file or paste its instructions into your client before asking for a check. The MCP connection alone does not load the skill.

## Connect once

1. Follow [Forge registration and deployment](../README.md#deploy-to-a-development-site) and install on a Jira test site. The archive already contains a registered app ID. Keep it for upgrades and register a separate copy for an independent app. Check that your site supports [Rovo skills](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/) and [external MCP clients](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/). Both features are in Preview.
2. External tools start disabled. A site or organization admin can [enable the six tools](https://developer.atlassian.com/platform/forge/build-a-hello-world-rovo-mcp/) under Atlassian Administration → Apps → Sites → your site → Connected apps → LangASG → Tools. Only connect clients approved to receive Jira issue text.
3. In the [remote endpoint](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/), replace `<appId>` with the UUID after `ari:cloud:ecosystem::app/` in the registered manifest. Use the same URL for each client.

```json
{
  "mcpServers": {
    "langasg-mcp": {
      "url": "https://mcp.atlassian.com/forge/<appId>"
    }
  }
}
```

| Client | Configuration |
| --- | --- |
| [Cursor](https://cursor.com/guides/coding-agent-mcp) | Merge the entry into `.cursor/mcp.json` for one project or `~/.cursor/mcp.json` for all projects. |
| [Claude Desktop](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | In Settings → Connectors, add a custom connector using the URL above and choose OAuth. Managed workspaces may need an administrator to add the connector. |
| [Rovo Dev CLI](https://support.atlassian.com/rovo/docs/connect-to-an-mcp-server-in-rovo-dev-cli/) | Run `acli rovodev mcp` to edit `~/.rovodev/mcp.json`. Merge the same entry and add `"transport": "http"` beside `url`. |

Connect, select the installed site and complete Atlassian OAuth consent as the intended Jira user. Keep credentials out of the configuration. Confirm the six tool names below appear and try `list-link-types` with `{}`. If the site or tools are missing, verify installation, admin settings and client OAuth support.

## Run a check

**Pre-merge prompt** — “Use release-readiness-triage for the checkout release. Find the issue, tell me what can proceed in parallel, simulate the best next completion and draft a PR note with evidence. Do not post it.”

1. Use `find-releases` with `{"query":"checkout","limit":4}`. Confirm the key if more than one issue fits.
2. Run `explain-release` with `{"releaseKey":"PAY-42"}`. For a custom link or missing standard Blocks, use `list-link-types` and confirm which label points to the prerequisite. For example, if type 171 uses the outward label “depende de”, add `{"linkTypeId":"171","blockedByEnd":"outwardIssue"}` to every scan. Stop on ambiguous direction or access failure.
3. Repeat `explain-release` with the first actionable key as `assumeDone`. Use `plan-critical-path` for the longest unfinished chain and hypothetical steps. Each step re-ranks available work by newly unlocked issue count, then ascending key. The chain includes the open release and skips Done issues. `remainingCount` counts unfinished prerequisites.

**Pre-release prompt** — “Recheck PAY-42. Give the visible blockers, blind review progress and a paste-ready release checklist entry with the current revision and scan time.”

4. Run `check-review-status` afresh. A joint approval applies only to the observed revision. The four release tools report `evidenceScope: "observed-revision"`, `readyNow: null`, `readiness: "unverified"` and `deploymentAuthorized: false`. Advise checking Jira again before acting. Report the gate and the actual aggregate state separately. Only report a count or joint outcome if returned. Never infer an individual vote.
5. Run `inspect-plan-proof`. Cite the key, `shortRevision`, `scannedAt`, link direction, issue count, logical / physical / reused counts and one reuse example if available. Totals cover every check. The evidence list is capped at 32 rows. Retain the full SHA-256 `revision` for comparison across scans. Send the selected revision as `expectedRevision` to every related scan. Withhold results on a mismatch.

The four release tools echo the type ID, direction and labels. The path tool names the observed prerequisite gate `observedGateOpen`. The panel supplies its selected inputs through Ask Rovo. The two aggregate tools also accept `expectedReviewEvidence` from an earlier `reviewEvidence` in the same check. A different round, state, count or joint outcome stops the comparison. Request a new explicit check on conflict. Never sort conflicting statuses by response arrival, Jira scan time or review read time.

For a completed outcome use the status tool's exact `reviewStatement`. It identifies the full visible revision, `scannedAt` and `reviewObservedAt`. The latter records the separate aggregate observation. The [offline checks](../tests/audit-messages.mjs) reject false readiness statements even when the deployment field is false. External clients can still misstate results.

All scans reflect the caller's visible links. Verification covers [specific planner rules and bounded cases](acceptance.md). No tool casts a vote, writes to Jira or Forge storage, posts to a PR or authorizes deployment.
