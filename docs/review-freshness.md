# Review freshness in v2.2.1

An approval describes a particular evidence revision and review round.
A refresh can report another observation. Neither establishes the state of
all Jira issues at use. Even when an explicit refresh reports two approvals,
the [release tools](../src/explain.ts) return `readyNow: null`,
`readiness: "unverified"` and `deploymentAuthorized: false`. The UI applies
the same limitation to both scans and vote receipts. The Lean disclosure
model uses these fields to represent the policy for both kinds of evidence.

## What the original audit still establishes

[ReviewFreshness.lean](../verification/ReviewFreshness.lean) retains the
four v2.2.0 witnesses under `Audit`. They use the original
[approval predicates](approval-boundary.md) and
[voting admission rule](../verification/Voting.lean).

| Witness | What can happen |
| --- | --- |
| `no_common_instant` | The graph is clear when read. A blocker reopens before the second vote. Readiness and approval never coincide. |
| `hidden_branch` | Two reviewers approve a visible dependency tree while an omitted branch is open. |
| `same_revision_opposite_outcomes` | A replacement UUID with identical evidence records two holds after the first round recorded two approvals. |
| `absent_confirmation` | The original admission rule permits a request without an expected UUID against either round. An exact UUID excludes the replacement. |

The new `scan_unverified` and `receipt_unverified` theorems check
the modeled disclosures for all observations. They also quantify over
deterministic rules on the two-pass status transcript and on the recorded
revision plus ballots, respectively. If a positive claim must imply actual
readiness at the write in every accepted trace, neither rule can make that
claim even on the stable example. The late-edit trace has identical inputs
and an open blocker at the write. This is a limit on conclusions from that
evidence. An independent authoritative source of current information would
change the premises.

## What the UI model checks

The panel machine models the request IDs and publication checks in
[main.tsx](../ui/main.tsx). A start includes invalidation such as a new
link lookup. Only a mounted completion with the latest ID can publish a
result. A failure has no new observation.

* `newest_only` proves by induction that any displayed result after an
  arbitrary event list belongs to the latest request. `superseded_ignored`
  proves the entire modeled panel state is unchanged by an older response
  or one received while unmounted. `failure_clears` covers invalidation
  followed by failure. This assumes IDs are unique over a mounted lifetime,
  every invalidation advances the ID and the check and update form one step.
* `transit_expiry` models the expiry tests in
  [reviewTimeLeft](../ui/shared.tsx) for a dated review. It assumes that
  the server scan time plus the measured time since dispatch reaches or
  exceeds the server time at evaluation. Then an expired review cannot pass
  even with an arbitrarily slow client wall clock. The implementation uses
  the larger of monotonic and wall-clock elapsed time. The proof does not
  guarantee clock accuracy, timely timer delivery or execution during a
  suspended tab.
* `round_change_visible` and `outcome_change_visible` exclude a match when
  the UUID or outcome changes. `opposite_rounds_visible` applies the test to
  the audit's concrete replacement. The comparison projects revision, round
  and aggregate outcome. A match on those fields still allows changes to
  other displayed details.

## What a confirmation permits

The [Forge resolver](../src/index.ts) uses
[confirmedReleases](../src/releases.ts). Live voting requires the feature flag
and a configured server secret. A scan can issue a confirmation to an eligible
reviewer who still has an empty slot. The [confirmation](../src/review/confirmation.ts)
binds the server's analysis start time, installation, actor, evidence revision
and either the precise round UUID or its absence. The reviewer chooses
approve or hold separately. The [review service](../src/review/service.ts)
rechecks the time window after the Jira reads and before starting a ballot
insert. Each admitted request can attempt a conditional write to that
reviewer's slot.

* `guard_preserves_admission` proves every successful guarded request also
  passes `Voting.admit` with the same role, matches the verified payload and
  passes the time and selection checks. The original eligibility, revision,
  ownership and gate conditions still apply.
* `guard_rejects_expired` rejects future timestamps and ages of 300,000 ms or
  more. This bounds admission time. A storage operation started in the
  window can complete later. Expiry during a claim can leave an empty round.
* `guard_binds_round` proves the request targets the selected UUID. A token
  naming a UUID must match that existing round. A token issued with no round
  can only win its own new claim. If someone else wins, the other reviewer
  must refresh and confirm the observed UUID.
* `guard_witness` exercises both valid cases, a missing confirmation, a lost
  race, a replacement, the time boundary and an old UUID.

The model assumes correct signature verification, trusted caller and clock,
exact integer milliseconds, unique round UUIDs and correct classification of
conditional insert winners. It treats a missing or invalid confirmation as
absent and abstracts rejected confirmation paths as stale. The server signs
an observation without writing a separate record. A still-valid empty
observation can win a new empty slot after an intervening privacy erasure.
The confirmation provides no proof that the slot remained empty throughout
the interval. Jira may also change at any time after its last read.

## Reproduce the checks

Run `npm run verify:freshness` with Python 3 and Lean 4.37.1 via Elan.
[The checker](../scripts/check-freshness.py) compiles fresh modules in a
temporary workspace, imports the result and requires exact axiom-free
reports for the four witnesses and thirteen new theorems. It leaves no
compiled Lean files in the checkout.

Run `node --import tsx --test tests/confirmation.test.ts` with the locked
dependencies for the thirteen [server tests](../tests/confirmation.test.ts).
These include concurrent claims, a lost acknowledgement, a week rollover,
a retired UUID, delays in Jira and storage, and the read and write budgets
for the four-issue checkout. The [UI cases](../e2e/approval-ui-audit.spec.ts)
exercise the presentation behavior in a browser. These synthetic tests and
the model check different parts of the design. They do not prove equivalence
to all TypeScript executions, live platform semantics or how an external
assistant will paraphrase the results.
