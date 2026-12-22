# Jira scan consistency checks

LangASG reads the selected mapping, discovers the entire visible graph, checks the mapping again and validates each issue. A mismatch stops planning and ballot submission. All discovery reads finish before validation starts. A full scan still costs at most 24 issue requests and two catalog requests. Both passes and the planner share 15 seconds.

## What the scanner compares

Both issue passes use [Get issue](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-get) with `expand=changelog` in the existing request. In addition to normalized issue, link and reviewer fields, the [scanner](../src/scan.ts) compares the reported total and sorted IDs from the expanded page. It requires an offset of zero, nonnegative integral counts, a page of exactly `min(total, maxResults)` entries and at least one ID for nonempty history. Duplicate, missing or malformed IDs, IDs longer than 128 characters and more than 100 entries fail the scan. No extra page is fetched.

The [adapter](../src/jira.ts) checks declared and received byte counts against 1 MiB per issue before JSON parsing. Forge may already have buffered the response. This check bounds input to the parser. A review revision binds one SHA-256 digest over issue IDs and their change evidence. Neither the UI nor voting storage receives raw changelog entries. An unrelated history edit can therefore require a fresh review. A fixed or incomplete view of history can hide a real edit.

### Embedded references in v2.2.1

The scanner compares selected link labels with the confirmed catalog. Any supplied status ID, name or category key must agree with the directly read blocker. Omitted fields cannot establish clearance. Conflicting names, including localization differences, can cause a conservative refusal.

A nonblocking reference can describe an issue that will only be discovered later. The scanner streams these incidental observations into a single digest per source issue, preserving the order Jira returned. Validation checks observed targets by both key and ID against the directly read issues. It compares the digest even for targets that were unknown during discovery. Reordering or changing incidental evidence can therefore require a fresh scan. Selected blocker targets still compare as maps. This never schedules an extra request or adds a target to the graph. The digest stays local to the scan. [Regression cases](../tests/red-team-core.test.ts) include a transitive blocker, a stale key and a missing key.

## Bounded replay

Run `npx --no-install tsx --test tests/scan-consistency.test.ts` or `npm test`. The [test](../tests/scan-consistency.test.ts) exercises the production scanner and planner with synthetic Jira responses. An open release has two blockers A and B with a shared prerequisite that stays Done. The release, mapping and reviewers stay fixed.

The blocker reads occur in order A₁, B₁, A₂, B₂. Each of the three gaps permits zero, one or two status toggles in any order. Four initial status pairs and seven choices per gap give **1,372 schedules per evidence model**. The test records readiness after every toggle, including intermediate states between reads. It checks each scan against the expected acceptance decision and each returned plan against the observed statuses.

| Evidence model | Scans accepted | Scans rejected | First pass looked ready but never was | Such cases accepted |
| --- | ---: | ---: | ---: | ---: |
| Timestamp advances on every toggle | 36 | 1,336 | 17 | 0 |
| Only changelog evidence advances | 36 | 1,336 | 17 | 0 |
| Both signals unchanged | 360 | 1,012 | 17 | 1 |

All three models accept all four stable schedules. The counts describe this finite set of histories and give no estimate of the frequency of Jira races.

## The remaining ABA counterexample

With unchanged timestamps and history observations, each blocker can change and return to its earlier value between its reads. The test retains one such schedule.

| Read | Changes since previous read, in order | A | B | Value read |
| --- | --- | --- | --- | --- |
| A₁ | Initial state | Done | Open | Done |
| B₁ | Reopen A, complete B | Open | Done | Done |
| A₂ | Reopen B, complete A | Done | Open | Done |
| B₂ | Reopen A, complete B | Open | Done | Done |

Both blockers are Open between each pair of changes. They are never both Done. The two observations agree, so the plan opens review incorrectly. A timestamp or history marker that advances on every change exposes this schedule.

## What matching reads establish

Suppose individual reads are linearizable and every relevant change advances a non-repeating version included in the comparison. Each matching resource was then stable between its two reads. All first reads finish before validation starts, so those intervals overlap. The replay checks that accepted blocker values agree at the end of discovery under both advancing models. This argument depends on assumptions the test cannot establish for Jira. In particular, reviewer eligibility and link configuration can change independently of issue timestamps.

In v2.1.0 a blocker could reopen during the final catalog request. The scanner now checks the mapping first in validation, so the subsequent issue reads detect that edit. The mapping itself can still change after its validation.

A [second test](../tests/scan-ballot.test.ts) reopens a blocker after its last observation. The conditional ballot insert can succeed for the old revision. The UI shows a receipt and waits for an explicit refresh. The next scan sees the blocker and withholds the earlier pair. [Lean proves the distinction](approval-boundary.md) and checks stable, invisible ABA and late-edit traces against the TypeScript service.
