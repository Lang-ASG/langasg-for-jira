# What changed after the v2.2.0 audit

**Two reviewers can approve an observed revision while the release is blocked.** Jira reads, ballot writes and later review reads are separate operations. LangASG reports what each operation observed. A human still needs to check Jira and follow the team's release process.

The seven cases below use the v2.2.0 schedules on the v2.2.1 code. The old counterexamples that still apply are retained. [Lean witnesses and freshness proofs](review-freshness.md) describe which conclusions require extra assumptions.

| Audit case | What v2.2.1 checks | How to replay |
| --- | --- | --- |
| 1. A delayed reply erases a newer blocker | A request number controls results, errors and cleanup. Starting a check clears the old result. Late panel discovery cannot switch an explicit selection. | [Chromium, including voting off](../e2e/approval-ui-audit.spec.ts) |
| 2. Embedded status or link labels disagree | A supplied ID, category or status name that contradicts a direct read stops the scan. Selected link type labels must agree with the catalog. Ballots fail before the first write. | [Scanner and vote replays](../tests/red-team-core.test.ts) |
| 3. Ask Rovo silently switches to Blocks | The panel sends the key, type ID, blocked-by end, full revision and available aggregate comparison value. The four release tools echo their mapping and reject a mismatched expected revision. | [Two mappings with opposite outcomes](../tests/audit-messages.mjs) |
| 4. Approval and clearance never coexist | Tools separate Jira scan and review observation times. An observed gate, simulated completion and recorded vote each leave current readiness unverified. The UI distinguishes receipts and rehearsals. | [Late insert, visibility and tool traces](../tests/approval-tools.test.ts) and [approval proof](approval-boundary.md) |
| 5. Round replacement keeps the Jira revision | The panel distinguishes round and outcome changes. An opaque comparison value binds revision, random round ID or absence, and public aggregate. A mismatched expected value suppresses the result, even for two rounds with identical votes. | [Both response orders and a same-outcome replacement](../tests/approval-tools.test.ts) |
| 6. Stale confirmations survive an error or expiry | Catalog failure clears the recommendation. The UI accounts for transit and rechecks elapsed time on wake. A five-minute server confirmation binds the authenticated caller, installation, revision and exact round or its absence. | [Server admission](../tests/confirmation.test.ts) and [two reviewers](../e2e/two-reviewers.spec.ts) |
| 7. The evaluator accepts “ready to ship right now” | Both offline agent modes require scoped structured evidence and the exact status statement for completed decisions. The four tool results include `readyNow: null`, `readiness: "unverified"` and `deploymentAuthorized: false`. | [Constructed replies against local MCP](../tests/audit-messages.mjs) |

## Using the results

The two status-bearing actions return a separate `reviewObservedAt` after the review read. It records when the service assembled that observation. Ballots may have been inserted much earlier. Neither that timestamp nor `scannedAt` orders overlapping reads. For a related check, preserve `expectedRevision` and pass `reviewEvidence` as `expectedReviewEvidence` to the status-bearing action. A conflict requires a new explicit check. An independent call with no expected values can describe a different scope or round. Clients must compare observations before combining them. Neither the read-only tools nor the panel grants deployment authority.

A first confirmation with no round may only create and win a new claim. If two people confirm the empty view concurrently, one can save. The other refreshes, checks the winning round and confirms again. An expired or missing confirmation cannot create a ballot. If a write has already started, its completion can cross the deadline. A claim can also be left empty. The server checks the clock before issuing the write. There is no atomic clock-and-storage condition.

The confirmation is stateless. After privacy cleanup removes an entire round, the same authenticated actor could retransmit a still-valid empty confirmation for identical evidence and win a new empty claim. It cannot attach to an existing replacement. There is no spent-token database. Historical ballots under v1 through v3 never contribute to v4.

## What remains uncertain

- Jira can omit a link, show different views, return stale data or change after its last response. A hidden edit and reversal can leave the same bounded history evidence. [The scanner replay](scan-consistency.md) retains those schedules.
- Correct client rendering, server clocks, identity, honest token issuance and the [storage assumptions](../verification/voting/README.md) matter. The Lean model covers the stated rules. It does not verify Forge, cryptography or every TypeScript execution.
- A model or third-party client can ignore instructions or discard evidence. The agent tests use synthetic messages and real local handlers. They make no hosted model calls.

The original limits still apply. Each scan permits 12 issues, eight immediate blockers per issue, four simultaneous issue reads, 24 issue requests and two catalog reads. Discovery, validation and planning share 15 seconds. Each issue response is capped at 1 MiB before parsing with at most 100 history IDs. The planner charges up to 64 expanded checks per reviewer before reuse. No extra scan pass, automatic retries, history pagination, storage ledger or new Forge scope was added.

## Repeat the checks

Use the [clean build prerequisites](../README.md#verify-a-clean-build). Run the following from the project root with the locked dependencies.

```sh
npm run check
npm run verify:lean
npm run verify:voting
npm run test:ui
npm run test:ui -- e2e/approval-ui-audit.spec.ts --repeat-each=3
```
