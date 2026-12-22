import ApprovalBoundary

/-!
Additional countermodels over the v2.2.0 predicates. No changes to the app's models.
The inputs are linearized snapshots and ballot histories, not a proof about network timing.
-/

namespace Audit
open ApprovalBoundary Voting

def observed : Revision := revisionFor both

-- At 0 the Jira checks all finish, at 1 the first blocker reopens, at 2
-- the second vote arrives for the original evidence. Both facts persist.
def actual : Nat → Graph
  | 0 => observed.observed
  | _ + 1 => checkout (false, true)

def ballots : Nat → List Request
  | 0 | 1 => votes.take 1
  | _ + 2 => votes

theorem no_common_instant :
    ReadyNow (actual 0) ∧ Approved observed (ballots 2) ∧
    ∀ t, ¬ (ReadyNow (actual t) ∧ Approved observed (ballots t)) := by
  refine ⟨⟨rfl, rfl, rfl⟩, rfl, ?_⟩
  intro t h
  cases t with
  | zero =>
    have bad := h.2
    change (none : Option Join) = some .bothApprove at bad
    contradiction
  | succ n => exact Bool.noConfusion h.1.2.2

-- Hide the open branch B and keep its shared Done prerequisite under A.
def visible : Revision := { observed with observed := ⟨true, [.node true [.node true []]]⟩ }
theorem hidden_branch :
    Approved visible votes ∧ ReadyNow visible.observed ∧ ¬ ReadyNow (checkout (true,false)) :=
  ⟨rfl, ⟨rfl,rfl,rfl⟩, fun h => Bool.noConfusion h.2.2⟩

def replacement : Revision := { observed with uuid := 4 }
def holds : List Request :=
  [{ request (some 10) .hold with target := 4 },
   { request (some 20) .hold with target := 4, expected := some 4 }]

theorem same_revision_opposite_outcomes :
    observed.revision = replacement.revision ∧ observed.uuid ≠ replacement.uuid ∧
    Approved observed votes ∧ decision (run replacement.context empty holds) = some .bothHold :=
  ⟨rfl, by decide, rfl, rfl⟩

-- The target is selected by the service at admission. The caller supplies
-- expected, which is absent on the first dialog. No identity changes.
def bindAtServer (r : Revision) (expected : Option Nat) : Request :=
  {request (some 10) .approve with target := r.uuid, expected := expected}

theorem absent_confirmation :
    admit observed.context (bindAtServer observed none) = .ok .assignee ∧
    admit replacement.context (bindAtServer replacement none) = .ok .assignee ∧
    admit replacement.context (bindAtServer replacement (some observed.uuid)) = .error .stale :=
  ⟨rfl, rfl, rfl⟩

end Audit
#print axioms Audit.no_common_instant
#print axioms Audit.hidden_branch
#print axioms Audit.same_revision_opposite_outcomes
#print axioms Audit.absent_confirmation

/-!
The v2.2.1 policy on the same revision and voting predicates.
Identifiers are opaque naturals. Time is measured in whole milliseconds.
The machine tracks the result eligible for display, excluding history kept
for comparing two scans. The model assumes unique request IDs while mounted.
-/
namespace ReviewFreshness
open ApprovalBoundary Voting

structure Observation where
  revision : Nat
  round : Option Nat
  outcome : Option Join

structure Panel where
  latest : Nat
  shown : Option (Nat × Observation)

inductive Event
  | start
  | finish (id : Nat) (mounted : Bool) (result : Option Observation)

def step (p : Panel) : Event → Panel
  | .start => ⟨p.latest + 1, none⟩
  | .finish id mounted result =>
    if mounted = true ∧ id = p.latest then
      ⟨p.latest, result.map fun value => (id, value)⟩
    else p

def Current (p : Panel) : Prop :=
  ∀ id value, p.shown = some (id, value) → id = p.latest

-- Arbitrary order and quantity of completions, including failures and retries.
theorem newest_only (events : List Event) :
    Current (events.foldl step ⟨0, none⟩) := by
  suffices preserve : ∀ (xs : List Event) p, Current p → Current (xs.foldl step p) from
    preserve events _ (by intro _ _ h; contradiction)
  intro xs
  induction xs with
  | nil => exact fun _ h => h
  | cons event xs ih =>
    intro p old
    apply ih
    cases event with
    | start => intro _ _ h; contradiction
    | finish id mounted result =>
      rw [step]
      split
      · rename_i ok
        intro index value h
        cases result with
        | none => contradiction
        | some found =>
          change some (id, found) = some (index, value) at h
          cases h
          exact ok.2
      · exact old

theorem superseded_ignored (p : Panel) (id : Nat) (mounted : Bool)
    (value : Option Observation) (old : id < p.latest ∨ mounted = false) :
    step p (.finish id mounted value) = p := by
  rw [step]
  split
  · rename_i accepted
    rcases old with earlier | gone
    · exact False.elim (Nat.ne_of_lt earlier accepted.2)
    · exact Bool.noConfusion (gone.symm.trans accepted.1)
  · rfl

-- An unsuccessful new lookup cannot restore a preceding recommendation.
theorem failure_clears (p : Panel) :
    (step p .start).shown = none ∧
    (step (step p .start) (.finish (p.latest + 1) true none)).shown = none := by
  refine ⟨rfl, ?_⟩
  change (step ⟨p.latest + 1, none⟩ (.finish (p.latest + 1) true none)).shown = none
  rw [step]
  split <;> rfl

-- Compare the local wall clock and the scan timestamp advanced by time
-- since dispatch. The latter includes transport, even on a slow wall clock.
def beforeExpiry (wall scanned elapsed deadline : Nat) : Bool :=
  decide (wall < deadline ∧ scanned + elapsed < deadline)

theorem transit_expiry (wall scanned elapsed deadline serverNow : Nat)
    (covers : serverNow ≤ scanned + elapsed) (expired : deadline ≤ serverNow) :
    beforeExpiry wall scanned elapsed deadline = false := by
  exact decide_eq_false fun within => Nat.not_lt_of_ge (Nat.le_trans expired covers) within.2

-- Project just these three dimensions of the change log. The UI can report
-- further changes, e.g. to the number of pending votes or review state.
def unchanged (a b : Observation) : Bool :=
  decide (a.revision = b.revision ∧ a.round = b.round ∧ a.outcome = b.outcome)

theorem round_change_visible (a b : Observation) (changed : a.round ≠ b.round) :
    unchanged a b = false :=
  decide_eq_false fun same => changed same.2.1

theorem outcome_change_visible (a b : Observation) (changed : a.outcome ≠ b.outcome) :
    unchanged a b = false :=
  decide_eq_false fun same => changed same.2.2

def summary (r : Revision) (qs : List Request) : Observation :=
  ⟨r.revision, some r.uuid, decision (run r.context empty qs)⟩

theorem opposite_rounds_visible :
    unchanged (summary Audit.observed votes) (summary Audit.replacement Audit.holds) = false := by
  apply round_change_visible
  exact fun same => Audit.same_revision_opposite_outcomes.2.1 (Option.some.inj same)

inductive Source where | scan | receipt
inductive Readiness where | unverified | verified

structure Disclosure where
  source : Source
  observation : Observation
  readyNow : Option Bool
  readiness : Readiness
  deploymentAuthorized : Bool

-- The same disclosure policy applies to manual scans and recorded votes.
def disclose (source : Source) (o : Observation) : Disclosure :=
  ⟨source, o, none, .unverified, false⟩

def Unverified (d : Disclosure) : Prop :=
  d.readyNow = none ∧ d.readiness = .unverified ∧ d.deploymentAuthorized = false

-- Even a user-initiated refresh can return the same reads as a stable run.
-- Every sound rule on those reads must withhold a positive readiness claim.
theorem scan_unverified (claimReady : State × State → Bool)
    (sound : ∀ t : Trace, t.accepted → claimReady t.reads = true → ReadyNow (checkout t.atWrite)) :
    (∀ o, Unverified (disclose .scan o)) ∧ claimReady stable.reads = false := by
  refine ⟨fun _ => ⟨rfl, rfl, rfl⟩, ?_⟩
  cases h : claimReady stable.reads with
  | false => rfl
  | true =>
    exact False.elim (late_witness.2.2.2
      (sound late late_witness.2.1 (indistinguishable claimReady h).2))

-- The entire approved revision and receipt history can also be identical in
-- these executions. Both histories contain the same two authorized votes.
theorem receipt_unverified (claimReady : Revision → List Request → Bool)
    (sound : ∀ t : Trace, t.accepted → claimReady (revisionFor t.reads.1) votes = true →
      ReadyNow (checkout t.atWrite)) :
    (∀ o, Unverified (disclose .receipt o)) ∧
    Approved (revisionFor stable.reads.1) votes ∧
      claimReady (revisionFor stable.reads.1) votes = false := by
  refine ⟨fun _ => ⟨rfl, rfl, rfl⟩, stable_approval.1.2, ?_⟩
  exact (scan_unverified (fun reads => claimReady (revisionFor reads.1) votes) sound).2

/-!
A confirmation is the verified server payload. A missing or invalid
confirmation is represented by none. Assume authenticity, exact binding to
the installation and actor, and an accurate nonnegative server clock.
The selection records provenance for c.uuid. A won claim must refer to
this request's fresh UUID, excluding a race won by another claimant.
-/
structure Confirmation where
  site : Nat
  actor : Nat
  revision : Nat
  expected : Option Nat
  issued : Nat

inductive Selection where
  | existing
  | won
  | lost
  deriving DecidableEq

def window : Nat := 300000

def Matches (token : Confirmation) (q : Request) : Prop :=
  q.site = token.site ∧ q.actor = some token.actor ∧ q.revision = token.revision ∧
    q.expected = token.expected

def Timely (token : Confirmation) (now : Nat) : Prop :=
  token.issued ≤ now ∧ now < token.issued + window

def Consistent (token : Confirmation) (selection : Selection) : Prop :=
  match token.expected with
  | none => selection = .won
  | some _ => selection = .existing

instance (t : Confirmation) (q : Request) : Decidable (Matches t q) := by
  unfold Matches
  infer_instance

instance (t : Confirmation) (now : Nat) : Decidable (Timely t now) := by
  unfold Timely
  infer_instance

instance (t : Confirmation) (s : Selection) : Decidable (Consistent t s) := by
  unfold Consistent
  cases t.expected <;> infer_instance

-- Abstract all rejected confirmation paths as stale. The status at this
-- boundary describes permission to proceed, not a committed storage insert.
def guarded (c : Context) (q : Request) (now : Nat) (s : Selection) :
    Option Confirmation → Except Status Role
  | none => .error .stale
  | some t =>
    if Matches t q ∧ Timely t now ∧ Consistent t s then admit c q
    else .error .stale

theorem guard_preserves_admission {c : Context} {q : Request} {now : Nat}
    {s : Selection} {token : Option Confirmation} {r : Role}
    (ok : guarded c q now s token = .ok r) :
    admit c q = .ok r ∧ ∃ t, token = some t ∧ Matches t q ∧ Timely t now ∧ Consistent t s := by
  cases token with
  | none => contradiction
  | some t =>
    rw [guarded] at ok
    split at ok
    · exact ⟨ok, t, rfl, by assumption⟩
    · contradiction

theorem guard_rejects_expired (c : Context) (q : Request) (now : Nat) (s : Selection)
    (t : Confirmation) (outside : now < t.issued ∨ t.issued + window ≤ now) :
    guarded c q now s (some t) = .error .stale := by
  rw [guarded]
  split
  · rename_i valid
    obtain ⟨_, ⟨born, live⟩, _⟩ := valid
    rcases outside with early | late
    · exact False.elim (Nat.not_lt_of_ge born early)
    · exact False.elim (Nat.not_lt_of_ge late live)
  · rfl

theorem guard_binds_round {c : Context} {q : Request} {now : Nat}
    {s : Selection} {t : Confirmation} {r : Role}
    (ok : guarded c q now s (some t) = .ok r) :
    q.target = c.uuid ∧ q.expected = t.expected ∧
      ((t.expected = none ∧ s = .won) ∨ (t.expected = some c.uuid ∧ s = .existing)) := by
  obtain ⟨admitted, u, eq, bound, _, selected⟩ := guard_preserves_admission ok
  cases eq
  obtain ⟨_, _, _, _, _, _, target, expected⟩ := authorization c q r admitted
  have same := bound.2.2.2
  refine ⟨target, same, ?_⟩
  rw [same] at expected
  unfold Consistent at selected
  rcases expected with fresh | exactId
  · rw [fresh] at selected
    exact Or.inl ⟨fresh, selected⟩
  · rw [exactId] at selected
    exact Or.inr ⟨exactId, selected⟩

-- The empty dialog from the audit may win its own new claim. It cannot
-- join a competing claim or complete a different, already active round.
-- The reporter can confirm the actual UUID to cast the second approval.
theorem guard_witness :
    let c := Audit.observed.context
    let q := Audit.bindAtServer Audit.observed none
    let later := Audit.bindAtServer Audit.replacement none
    let first : Confirmation := ⟨1, 10, 2, none, 1⟩
    let second : Confirmation := ⟨1, 20, 2, some 3, 2⟩
    let confirm := { request (some 20) .approve with expected := some 3 }
    guarded c q 1 .won (some first) = .ok .assignee ∧
    guarded c confirm 2 .existing (some second) = .ok .reporter ∧
    guarded c q 1 .won none = .error .stale ∧
    guarded c q 1 .lost (some first) = .error .stale ∧
    guarded Audit.replacement.context later 2 .existing (some first) = .error .stale ∧
    guarded Audit.replacement.context later 300001 .won (some first) = .error .stale ∧
    guarded Audit.replacement.context { confirm with target := 4 } 3 .existing (some second) =
      .error .stale :=
  ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

end ReviewFreshness

#print axioms ReviewFreshness.newest_only
#print axioms ReviewFreshness.superseded_ignored
#print axioms ReviewFreshness.failure_clears
#print axioms ReviewFreshness.transit_expiry
#print axioms ReviewFreshness.round_change_visible
#print axioms ReviewFreshness.outcome_change_visible
#print axioms ReviewFreshness.opposite_rounds_visible
#print axioms ReviewFreshness.scan_unverified
#print axioms ReviewFreshness.receipt_unverified
#print axioms ReviewFreshness.guard_preserves_admission
#print axioms ReviewFreshness.guard_rejects_expired
#print axioms ReviewFreshness.guard_binds_round
#print axioms ReviewFreshness.guard_witness
