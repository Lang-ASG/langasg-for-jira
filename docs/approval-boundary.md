# What an approval establishes

**Approved(R)** means the assignee and reporter both approved the same observed
revision in one active review round. **ReadyNow** asks whether the actual release
is open, has at least one blocker and has every transitive prerequisite Done at
the instant of interest. An approval alone cannot answer that question. LangASG
labels a saved ballot as a receipt. Even after a fresh scan, tool results report
`readyNow: null`, `readiness: "unverified"` and `deploymentAuthorized: false`.
[The v2.2.1 model](review-freshness.md) adds request ordering, confirmation
expiry, round selection and disclosure checks. The three service traces now
exercise the guarded submission path.

## Proofs

[ApprovalBoundary.lean](../verification/ApprovalBoundary.lean) imports the
[planner](../verification/LangASG.lean) and [voting](../verification/Voting.lean)
models. A revision in this proof fixes the installation, evidence revision,
round UUID, reviewer identities, eligibility and observed prerequisite forest.
A shared issue occurs on each path that reaches it. The model takes trustworthy
admission facts and a history of conditional ballot inserts as inputs.

* `approval_sources` proves that any history yielding two approvals contains
  authorized approvals by distinct owners for that installation, revision and
  round. `approved_observation` proves the dependency gate for the recorded
  forest. Eligibility is an admission check separate from that gate.
* `approved_with_current_inputs` transfers the result to an actual graph if
  its root openness, presence of blockers and complete ordered list of
  prerequisite statuses still match. These hypotheses include the effects of
  any dependencies outside the viewer's scan.
* `common_discovery_cut` considers a set of resources, such as the discovered
  issues and selected link mapping. Each successful pair of reads must reflect
  the same record at two instants surrounding a common discovery barrier.
  Suppose each resource has a nondecreasing version that identifies all its
  relevant facts. Then at the barrier each version lies between two equal
  versions, so every observed record holds simultaneously. The theorem
  establishes this for the resources read and for that instant only. Applying
  it to Jira would require evidence for these hypotheses, including changes
  to reviewer eligibility. The scanner compares timestamps and changelog
  evidence without assuming they supply such a version.
* `stable_approval`, `aba_witness` and `late_witness` construct three histories.
  `approval_does_not_imply_ready` refutes the inference even with two matching
  reads. `ready_without_approval` gives a ready graph with no votes.
  `indistinguishable` proves that every deterministic rule on the modeled
  read transcript that accepts the stable case also accepts the other two.

## Replaying the counterexamples

[The TypeScript test driver](../verification/boundary.ts) uses the release
service with a synthetic Jira reader and an in-memory conditional store. The
assignee first approves a stable revision. The three schedules below start
when the reporter submits the second approval. PAY-42 stays open and the shared
prerequisite PAY-39 stays Done. Each pair represents the Done bits for PAY-40
and PAY-41 in that order. Gap columns include the intermediate state between
individual edits. The last column samples the actual fixture at the insert.

| Schedule | A₁ | Gap | B₁ | Gap | A₂ | Gap | B₂ | Insert |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Stable | 11 | 11 | 11 | 11 | 11 | 11 | 11 | 11 |
| Unobserved ABA | 10 | 00 | 01 | 00 | 10 | 00 | 01 | 01 |
| Late edit | 11 | 11 | 11 | 11 | 11 | 11 | 11 | 01 |

The scanner reads A, B, A, B as Done in all three cases. The ABA example holds
timestamps and changelog evidence fixed at every read. The blockers are never
both Done during the reporter's scan. The late edit advances both signals
after the last observation, immediately before the conditional insert. Every
case produces two approval receipts for the same round. A subsequent scan
reports the two edited cases blocked.

Run `npm run verify:boundary` with the locked Node dependencies, Python 3
and Lean 4.37.1 via Elan. To retain the generated equalities, use
`npm run verify:boundary -- --output /tmp/Replay.lean`.
[The checker](../scripts/check-boundary.py) builds fresh Lean modules in a
temporary directory. It requires all three traces and checks each measured
state sequence, read transcript and pair of approval and readiness results
by reduction. All ten named theorems and nine generated equalities must
report no axioms. These executions check three concrete correspondences.
They do not verify all TypeScript executions or establish live Jira and Forge
storage semantics.
