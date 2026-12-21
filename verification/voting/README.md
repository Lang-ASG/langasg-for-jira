# Blind voting verification

**VERIFIED** for the eight frozen claims in `langasg-voting-20261220-r1` under the [declared assumptions](claims.json). The [machine report](verified-r1/closure-report.json) covers the repaired source deployed to [Forge development as 2.3.0](../../docs/live-verification.md). The previous development build 2.2.0 and the original offline archive predate the repair. Voting remained disabled. No live votes were created.

The input root is `050e4e059e80c56478a6046a4c5251b13e95a698cf0817f086a24a7a783d858e`. The initial run and two fresh builds produced identical deterministic results. [Provenance](verified-r1/provenance.json) links all eight claim groups to their [evidence](verified-r1/evidence.json), [verifiers](verified-r1/registry.json) and [frozen inputs](manifest.json).

## What failed in the original service

The [replay driver](races.ts) pauses individual store operations on synthetic data. Both versions use the same schedules, point reads and conditional inserts. The runner reconstructs the three original source files by reversing the [repair](repair.patch) in a temporary directory and checks their SHA-256 values before execution.

| Schedule | Original result | Repaired result |
| --- | --- | --- |
| Delay an old week’s round claim. Let both users approve in the new week. Pause an identical retry, release the old claim, then resume the retry. | The retry deleted a previously confirmed approval. After the older round expired, the **same UUID** accepted a replacement hold and changed from `BOTH_APPROVE` to `SPLIT`. | The earlier claim cannot displace the new one. The retry returns `alreadyRecorded`, the replacement returns `conflict`, and the original pair remains `BOTH_APPROVE` until expiry. |
| Read the first slot before either write and the second slot after both writes. | The second voter saw their own receipt and a count of one, a state that never existed. | The service rereads the missing slot, returning two votes and `SPLIT`. |
| Pause one cleanup after it checks a UUID. Run a second cleanup, attempt a new round and resume the first cleanup. | The delayed cleanup deleted a replacement round, leaving a ballot without its round. | Contention stops the second cleanup before checkpointing. The first transaction finishes, a fresh vote succeeds, and the replay leaves no orphan. |

During the first ten minutes of a new week, a new round must first reserve the preceding bucket with a short-lived, identity-free marker or use a surviving prior round. If the service cannot confirm either, the request returns `incomplete`. An expired key awaiting physical removal can temporarily delay a new vote. Stale retries only remove a ballot after the owning UUID has disappeared or changed. Cleanup takes a one-hour lease specific to the UUID, rereads the bucket and deletes the lease with the round in one transaction. A failed or ambiguous lease acquisition requires a later cleanup retry.

## What Lean proves

Lean 4.37.1 reports **no axiom dependencies** for the 40 named theorems. The implications have explicit hypotheses.

| Model | Theorems | Scope |
| --- | ---: | --- |
| [Voting](../Voting.lean) | 17 | For histories of any finite length in one round, each slot equals its first admitted choice. Rejections preserve state. Distinct slots commute. Approval requires two authorized, distinct actors. Events outside the site, revision, selected UUID or validity conditions cannot fill a slot. A pending choice is hidden from other page viewers and from all tool viewers. |
| [Time](../ReviewTime.lean) | 10 | Current and prior buckets cover an unexpired seven-day round. Logical expiry excludes a retained key. The nominal TTL rounds up by less than a second. |
| [Concurrent reads and writes](../ReviewRace.lean) | 10 | The marker and cutoff exclude late prior claims under the clock and storage assumptions. For two slots that only fill, the corrected read returns a pair that existed during the observation, in either read order. |
| [Erasure](../ReviewErase.lean) | 3 | While the cleanup lease is held and the target key survives, a delayed eraser cannot delete a different replacement. The model also exhibits the original unguarded loss. |

## How the implementation was checked

[The observation encoder](observations.ts) exercises the TypeScript release service, planner, review service and tool handlers with the repository's simulated Jira and storage adapters. Lean checks [809 closed equations](verified-r1/Equations.lean) by reduction against the actual returned fields and stored choices.

| Comparison | Count | Inputs |
| --- | ---: | --- |
| Admission | 512 | Every combination of seven Boolean inputs and four caller classes, including an unauthenticated caller |
| Vote attempts | 216 | Nine possible boards × three callers × two choices × four confirmation modes |
| Page views | 27 | Nine boards × three callers, including receipt visibility and the ordered pair |
| Tool views | 54 | The same 27 views through both explanation and review status |

The two fresh builds each ran 37 focused tests including a Z3 comparison of 1,521 ordered observation pairs. The solver found no mismatch between the permitted aggregates and stable tool responses (`unsat`). The deliberate private-receipt control was detectable (`sat`).

This correspondence is finite. The model takes authenticated identities, eligibility, valid choices, current evidence and selected round as inputs. It assumes unique UUIDs, atomic conditional inserts and transactional deletes, consistent point reads, no early key eviction, and clocks within five minutes. Cleanup assumes lease acquisition through delete commit takes less than one hour and the target key survives that interval. The installed runtime, libraries, proof checker, comparison code and fixtures are trusted as described in [claims.json](claims.json).

The result excludes unrestricted equivalence with TypeScript, untested interleavings, physical retention, side channels, operational availability, real account permissions, privacy reporting cadence and hosted Forge semantics. The [installed-site checks](../../docs/acceptance.md#installed-site-acceptance-checklist) remain open.

## Reproduce

With the locked npm dependencies installed, Elan's Lean 4.37.1 available locally, Python 3.10+ and GNU patch, run this from the project root.

```sh
npm run verify:voting
```

The command verifies the input hashes, runs offline, and prints the path to a new evidence directory. It leaves the recorded run unchanged. Edited inputs require a new verification candidate. The two clean builds start from fresh copies of the inputs and share the installed npm tools and dependencies.

### Separate project checks

All 135 Node tests, type checking, the 19 main Z3 queries, eight earlier planner proofs, the UI build and local lint/bundling passed. The standalone offline manifest check in `npm run check` rejected the previously deployed `app.rovo` metadata with `@forge/manifest` 13.11.0. This packaging issue is outside the voting claims. Authenticated Forge lint and deployment validation accepted the unchanged manifest. Both Jira panels returned fresh read-only scans after deployment. The live ballot paths remain untested.
