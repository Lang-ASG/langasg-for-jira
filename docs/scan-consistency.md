# Jira scan consistency checks

LangASG rereads every discovered issue and checks the selected link mapping again before planning or accepting a ballot. A detected difference stops the operation. Two matching observations still leave room for changes between reads or after validation.

## Bounded replay

Run `npx --no-install tsx --test tests/scan-consistency.test.ts` or `npm test`. The [test](../tests/scan-consistency.test.ts) exercises the production scanner and planner with synthetic Jira responses. An open release has two blockers A and B with a shared prerequisite that stays Done. The release, mapping and reviewers stay fixed.

The blocker reads occur in order A₁, B₁, A₂, B₂. Each of the three gaps permits zero, one or two status toggles in any order. Four initial status pairs and seven choices per gap give **1,372 schedules per timestamp model**. The test records readiness after every toggle, including intermediate states between reads. It checks each scan against the expected acceptance decision and each returned plan against the observed statuses.

| Timestamp model | Scans accepted | Scans rejected | First pass looked ready but never was | Such cases accepted |
| --- | ---: | ---: | ---: | ---: |
| Advances on every toggle | 36 | 1,336 | 17 | 0 |
| Unchanged across toggles | 360 | 1,012 | 17 | 1 |

Both models accept all four stable schedules. The counts describe this finite set of histories and give no estimate of the frequency of Jira races.

## The remaining ABA counterexample

With unchanged timestamps, each blocker can change and return to its earlier value between its reads. The test retains one such schedule.

| Read | Changes since previous read, in order | A | B | Value read |
| --- | --- | --- | --- | --- |
| A₁ | Initial state | Done | Open | Done |
| B₁ | Reopen A, complete B | Open | Done | Done |
| A₂ | Reopen B, complete A | Done | Open | Done |
| B₂ | Reopen A, complete B | Open | Done | Done |

Both blockers are Open between each pair of changes. They are never both Done. The two observations agree, so the plan opens review incorrectly. A timestamp that advances on every change exposes this schedule.

## What matching reads establish

Suppose individual reads are linearizable and every relevant change advances a non-repeating version included in the comparison. Each matching resource was then stable between its two reads. All first reads finish before validation starts, so those intervals overlap. The replay checks that accepted blocker values agree at the end of discovery under the advancing model. This argument depends on assumptions the test cannot establish for Jira. In particular, reviewer eligibility and link configuration can change independently of issue timestamps.

A separate test reopens A after the issue rereads, during the final catalog request. The scan returns a ready plan and the next scan sees the blocker. Rescanning on ballot submission narrows the time-of-check to time-of-use window. It cannot make Jira reads and a ballot write one transaction.
