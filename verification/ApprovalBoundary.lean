import Voting
import LangASG

/-!
A revision denotes one installation, evidence manifest and unexpired round.
Its graph is the observed prerequisite forest, expanded by path as in LangASG.
An authoritative graph at use is a separate input. Neither a revision identifier
nor two matching observations assert that these two graphs coincide.
-/
namespace ApprovalBoundary

open Voting

structure Graph where
  rootOpen : Bool
  blockers : List LangASG.Tree

-- This is the dependency gate. Reviewer eligibility is an admission condition.
def ReadyNow (actual : Graph) : Prop :=
  actual.rootOpen = true ∧ actual.blockers.isEmpty = false ∧
  (LangASG.prerequisiteStatuses actual.blockers).all id = true

structure Revision where
  site : Nat
  revision : Nat
  uuid : Nat
  assignee : Nat
  reporter : Nat
  eligibleA : Bool
  eligibleB : Bool
  observed : Graph

def Revision.context (r : Revision) : Context :=
  ⟨r.site, r.revision, r.uuid, r.assignee, r.reporter, r.eligibleA, r.eligibleB,
   r.observed.rootOpen, !r.observed.blockers.isEmpty, LangASG.prerequisitesClear r.observed.blockers⟩

def Approved (r : Revision) (qs : List Request) : Prop :=
  decision (run r.context empty qs) = some .bothApprove

-- Require positive evidence for each actor on this exact context.
def BoundVote (r : Revision) (q : Request) (role : Role) : Prop :=
  admit r.context q = .ok role ∧ q.choice = .approve ∧
  q.actor = some (owner r.context role) ∧ q.site = r.site ∧
  q.revision = r.revision ∧ q.target = r.uuid

theorem approval_sources (r : Revision) (qs : List Request) (approved : Approved r qs) :
    Allowed r.context ∧ ∃ a ∈ qs, ∃ b ∈ qs,
      BoundVote r a .assignee ∧ BoundVote r b .reporter ∧ a.actor ≠ b.actor := by
  obtain ⟨a, ma, b, mb, aa, ab, va, vb, distinct⟩ := dual_control r.context qs approved
  obtain ⟨xa, _, ok, sa, ra, _, ta, _⟩ := authorization r.context a _ aa
  obtain ⟨xb, _, _, sb, rb, _, tb, _⟩ := authorization r.context b _ ab
  exact ⟨ok, a, ma, b, mb, ⟨aa, va, xa, sa, ra, ta⟩, ⟨ab, vb, xb, sb, rb, tb⟩, distinct⟩

theorem approved_observation (r : Revision) (qs : List Request) (approved : Approved r qs) :
    ReadyNow r.observed := by
  obtain ⟨root, links, clear, _⟩ := (approval_sources r qs approved).1
  refine ⟨root, ?_, ?_⟩
  · change (!r.observed.blockers.isEmpty) = true at links
    cases h : r.observed.blockers.isEmpty
    · rfl
    · rw [h] at links; contradiction
  · rw [← LangASG.prerequisites_clear]
    exact clear

-- Sufficient external hypotheses. The current gate inputs must include every
-- relevant blocker, even those that could have been hidden during the scan.
theorem approved_with_current_inputs (r : Revision) (qs : List Request) (actual : Graph)
    (approved : Approved r qs)
    (root : actual.rootOpen = r.observed.rootOpen)
    (links : actual.blockers.isEmpty = r.observed.blockers.isEmpty)
    (facts : LangASG.prerequisiteStatuses actual.blockers =
             LangASG.prerequisiteStatuses r.observed.blockers) :
    ReadyNow actual := by
  unfold ReadyNow
  rw [root, links, facts]
  exact approved_observation r qs approved

-- Conditional double collect. Keys range over the discovered resources,
-- including the catalog. A record may have a different type at each key.
-- The two linearization points straddle the discovery barrier. A version
-- cannot decrease or name two different records of the same resource.
-- These are external hypotheses, including for metadata such as eligibility.
theorem common_discovery_cut {Key : Type} {Record : Key → Type}
    (world : (k : Key) → Nat → Record k)
    (observed : (k : Key) → Record k)
    (version : (k : Key) → Record k → Nat)
    (first second : Key → Nat) (cut : Nat)
    (barrier : ∀ k, first k ≤ cut ∧ cut ≤ second k)
    (matching : ∀ k, world k (first k) = observed k ∧ world k (second k) = observed k)
    (monotone : ∀ k i j, i ≤ j → version k (world k i) ≤ version k (world k j))
    (binds : ∀ k i j, version k (world k i) = version k (world k j) → world k i = world k j) :
    ∀ k, world k cut = observed k := by
  intro k
  obtain ⟨lo, hi⟩ := barrier k
  obtain ⟨a, b⟩ := matching k
  refine Eq.trans (binds k cut (first k) ?_) a
  apply Nat.le_antisymm
  · rw [a, ← b]
    exact monotone k _ _ hi
  · exact monotone k _ _ lo

/-!
Executable witnesses. PAY-39 stays Done under both branches. Status pairs
denote PAY-40 and PAY-41. All other observations, including the compared history
markers, are fixed. Each gap records the state between the two individual edits,
or the unchanged state when there is no edit. A final edit may precede the write.
-/
abbrev State := Bool × Bool

def checkout (s : State) : Graph :=
  ⟨true, [.node s.1 [.node true []], .node s.2 [.node true []]]⟩

def revisionFor (s : State) : Revision := ⟨1, 2, 3, 10, 20, true, true, checkout s⟩

def votes : List Request :=
  [request (some 10) .approve, { request (some 20) .approve with expected := some 3 }]

structure Trace where
  a₁ : State
  gap₁ : State
  b₁ : State
  gap₂ : State
  a₂ : State
  gap₃ : State
  b₂ : State
  atWrite : State

def Trace.states (t : Trace) : List State :=
  [t.a₁, t.gap₁, t.b₁, t.gap₂, t.a₂, t.gap₃, t.b₂, t.atWrite]

def Trace.reads (t : Trace) : State × State :=
  ((t.a₁.1, t.b₁.2), (t.a₂.1, t.b₂.2))

def Trace.accepted (t : Trace) : Prop :=
  t.reads.1 = t.reads.2 ∧ Approved (revisionFor t.reads.1) votes

-- Reduce the very same predicates when checking the TypeScript traces.
instance (t : Trace) : Decidable t.accepted := by
  unfold Trace.accepted Approved
  infer_instance

instance (g : Graph) : Decidable (ReadyNow g) := by
  unfold ReadyNow
  infer_instance

def Trace.outcome (t : Trace) : Bool × Bool :=
  (decide t.accepted, decide (ReadyNow (checkout t.atWrite)))

def both : State := (true, true)
def stable : Trace := ⟨both, both, both, both, both, both, both, both⟩
def aba : Trace :=
  ⟨(true,false), (false,false), (false,true), (false,false),
   (true,false), (false,false), (false,true), (false,true)⟩
def late : Trace := { stable with atWrite := (false,true) }

theorem stable_approval : stable.accepted ∧ ReadyNow (checkout stable.atWrite) :=
  ⟨⟨rfl, rfl⟩, rfl, rfl, rfl⟩

theorem aba_witness :
    aba.reads = stable.reads ∧ aba.accepted ∧
    ∀ s ∈ aba.states, ¬ ReadyNow (checkout s) := by
  refine ⟨rfl, ⟨rfl, rfl⟩, ?_⟩
  intro s mem h
  repeat' cases mem <;> first | exact Bool.noConfusion h.2.2 | rename_i mem

theorem late_witness :
    late.reads = stable.reads ∧ late.accepted ∧
    ReadyNow (checkout late.b₂) ∧ ¬ ReadyNow (checkout late.atWrite) := by
  exact ⟨rfl, ⟨rfl, rfl⟩, ⟨rfl, rfl, rfl⟩, fun h => Bool.noConfusion h.2.2⟩

theorem approval_does_not_imply_ready :
    ¬ (∀ t : Trace, t.reads.1 = t.reads.2 →
        Approved (revisionFor t.reads.1) votes → ReadyNow (checkout t.atWrite)) := by
  intro inferReady
  exact late_witness.2.2.2 (inferReady late late_witness.2.1.1 late_witness.2.1.2)

theorem ready_without_approval :
    ReadyNow (checkout both) ∧ ¬ Approved (revisionFor both) [] := by
  refine ⟨⟨rfl, rfl, rfl⟩, ?_⟩
  intro h
  change none = some Join.bothApprove at h
  contradiction

-- Any deterministic rule on this transcript that accepts a stable ready case
-- also accepts the two bad cases. This excludes the trivial always-reject rule.
theorem indistinguishable (rule : State × State → Bool) (accept : rule stable.reads = true) :
    rule aba.reads = true ∧ rule late.reads = true := by
  rw [aba_witness.1, late_witness.1]
  exact ⟨accept, accept⟩

end ApprovalBoundary

#print axioms ApprovalBoundary.approval_sources
#print axioms ApprovalBoundary.approved_observation
#print axioms ApprovalBoundary.approved_with_current_inputs
#print axioms ApprovalBoundary.common_discovery_cut
#print axioms ApprovalBoundary.stable_approval
#print axioms ApprovalBoundary.aba_witness
#print axioms ApprovalBoundary.late_witness
#print axioms ApprovalBoundary.approval_does_not_imply_ready
#print axioms ApprovalBoundary.ready_without_approval
#print axioms ApprovalBoundary.indistinguishable
