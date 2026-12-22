# Blind voting verification

**VERIFIED** for the ten frozen claims in `langasg-voting-20261222-r5` under the [declared assumptions](claims.json). The [machine report](verified-r5/closure-report.json) covers review policy v4 and the [approval boundary](../../docs/approval-boundary.md). The [r1](https://github.com/Lang-ASG/langasg-for-jira/tree/v2.0.0/verification/voting/verified-r1) and [r2](https://github.com/Lang-ASG/langasg-for-jira/tree/v2.1.0/verification/voting/verified-r2) records remain available for their original revisions. [r3](https://github.com/Lang-ASG/langasg-for-jira/tree/v2.2.0/verification/voting/verified-r3) covered v2.2.0. A pre-release r4 run was superseded after a further embedded-status replay prompted a scanner change.

The input root is `6320b91d20d9f406b91dfd478dd8cf738541056d108662ff47fec99541c3b1f0`. The initial run and two fresh builds produced identical deterministic results. [Provenance](verified-r5/provenance.json) links all ten claim groups to their [evidence](verified-r5/evidence.json), [verifiers](verified-r5/registry.json) and [frozen inputs](manifest.json).

## What failed in the original service

The [replay driver](races.ts) pauses individual store operations on synthetic data. Both versions use the same schedules, point reads and conditional inserts. The runner reconstructs the three original source files by reversing the [repair](repair.patch) in a temporary directory and checks their SHA-256 values before execution.

| Schedule | Original result | Repaired result |
| --- | --- | --- |
| Delay an old week’s round claim. Let both users approve in the new week. Pause an identical retry, release the old claim, then resume the retry. | The retry deleted a previously confirmed approval. After the older round expired, the **same UUID** accepted a replacement hold and changed from `BOTH_APPROVE` to `SPLIT`. | The earlier claim cannot displace the new one. The retry returns `alreadyRecorded`, the replacement returns `conflict`, and the original pair remains `BOTH_APPROVE` until expiry. |
| Read the first slot before either write and the second slot after both writes. | The second voter saw their own receipt and a count of one, a state that never existed. | The service rereads the missing slot, returning two votes and `SPLIT`. |
| Pause one cleanup after it checks a UUID. Run a second cleanup, attempt a new round and resume the first cleanup. | The delayed cleanup deleted a replacement round, leaving a ballot without its round. | Contention stops the second cleanup before checkpointing. The first transaction finishes, a fresh vote succeeds, and the replay leaves no orphan. |

During the first ten minutes of a new week, a new round must first reserve the preceding bucket with a short-lived, identity-free marker or use a surviving prior round. If the service cannot confirm either, the request returns `incomplete`. An expired key awaiting physical removal can temporarily delay a new vote. Stale retries only remove a ballot after the owning UUID has disappeared or changed. Cleanup takes a one-hour lease specific to the UUID, rereads the bucket and deletes the lease with the round in one transaction. A failed or ambiguous lease acquisition requires a later cleanup retry.

## What Lean proves

Lean 4.37.1 reports **no axiom dependencies** for the 67 named theorems. The implications have explicit hypotheses.

| Model | Theorems | Scope |
| --- | ---: | --- |
| [Voting](../Voting.lean) | 17 | For histories of any finite length in one round, each slot equals its first admitted choice. Rejections preserve state. Distinct slots commute. Approval requires two authorized, distinct actors. Events outside the site, revision, selected UUID or validity conditions cannot fill a slot. A pending choice is hidden from other page viewers and from all tool viewers. |
| [Time](../ReviewTime.lean) | 10 | Current and prior buckets cover an unexpired seven-day round. Logical expiry excludes a retained key. The nominal TTL rounds up by less than a second. |
| [Concurrent reads and writes](../ReviewRace.lean) | 10 | The marker and cutoff exclude late prior claims under the clock and storage assumptions. For two slots that only fill, the corrected read returns a pair that existed during the observation, in either read order. |
| [Erasure](../ReviewErase.lean) | 3 | While the cleanup lease is held and the target key survives, a delayed eraser cannot delete a different replacement. The model also exhibits the original unguarded loss. |
| [Approval](../ApprovalBoundary.lean) | 10 | Approval requires two distinct owners and clearance of the observed graph. Current readiness requires additional evidence. A common instant for the reads follows under explicit version assumptions. |
| [Review freshness](../ReviewFreshness.lean) | 17 | Four audit witnesses and thirteen theorems about request ordering, deadlines, disclosure and confirmation scope under the [model assumptions](../../docs/review-freshness.md). |

## How the implementation was checked

[The observation encoder](observations.ts) exercises the TypeScript release service, planner, review service and tool handlers with the repository's simulated Jira and storage adapters. Lean checks [809 closed equations](verified-r5/Equations.lean) by reduction against the actual returned fields and stored choices.

| Comparison | Count | Inputs |
| --- | ---: | --- |
| Admission | 512 | Every combination of seven Boolean inputs and four caller classes, including an unauthenticated caller |
| Vote attempts | 216 | Nine possible boards × three callers × two choices × four confirmation modes |
| Page views | 27 | Nine boards × three callers, including receipt visibility and the ordered pair |
| Tool views | 54 | The same 27 views through both explanation and review status |

The [approval replay through guarded confirmation](../boundary.ts) adds [nine closed equations](verified-r5/Replay.lean) from three service executions, bringing the total to 818. Lean checks the intermediate states, observed transcript and pair of truth values for approval and readiness in each case.

The two fresh builds each ran 99 focused tests including a Z3 comparison of 1,521 ordered observation pairs. The test verifies the comparison digest and statement against each reference value before abstracting random round IDs and the two observation timestamps. The solver found no mismatch between the permitted aggregates and stable tool responses (`unsat`). The deliberate private-receipt control was detectable (`sat`).

The original transition model begins after admission. The production resolver requires signed confirmation before invoking the review service. The three guarded traces and thirteen server tests exercise that additional boundary. This correspondence is finite. The model takes authenticated identities, eligibility, valid choices, observed evidence and selected round as inputs. It assumes unique UUIDs, atomic conditional inserts and transactional deletes, consistent point reads, no early key eviction, and clocks within five minutes. Cleanup assumes lease acquisition through delete commit takes less than one hour and the target key survives that interval. The installed runtime, libraries, proof checker, comparison code and fixtures are trusted as described in [claims.json](claims.json).

The result excludes unrestricted equivalence with TypeScript, untested interleavings, physical retention, side channels, operational availability, real account permissions, privacy reporting cadence and hosted Forge semantics. The [installed-site checks](../../docs/acceptance.md#installed-site-acceptance-checklist) remain open.

## Reproduce

With the locked npm dependencies installed, Elan's Lean 4.37.1 available locally, Python 3.10+ and GNU patch, run this from the project root.

```sh
npm run verify:voting
```

The command verifies the input hashes, runs offline, and prints the path to a new evidence directory. It leaves the recorded run unchanged. Edited inputs require a new verification candidate. The two clean builds start from fresh copies of the inputs and share the installed npm tools and dependencies.

### Scanner checks

The voting model takes a validated snapshot as input. The [scanner replay](../../docs/scan-consistency.md) checks a finite set of issue-read schedules in the frozen regression, including an undetected change with unchanged timestamps and changelog evidence. The [ballot regressions](../../tests/scan-ballot.test.ts) cover the policy change and confirm that observed drift prevents writes. Neither suite establishes atomic reads across Jira or a transaction between Jira and Forge KVS.
