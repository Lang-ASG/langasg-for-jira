import Std

/-!
One context denotes one immutable installation + evidence revision + round UUID.
Inputs to an event are facts at admission, not assertions supplied by a client.
The event order is the order of atomic conditional inserts, not responses.
A fresh UUID starts a fresh history. Transport failures are outside this model.
-/
namespace Voting

inductive Role where | assignee | reporter deriving DecidableEq
inductive Choice where | approve | hold deriving DecidableEq
inductive Join where | bothApprove | bothHold | split deriving DecidableEq
inductive Status where | saved | alreadyRecorded | conflict | stale | forbidden | disabled
  deriving DecidableEq
abbrev Slot := Option Choice
structure Board where
  a : Slot
  b : Slot
  deriving DecidableEq

def empty : Board := ⟨none, none⟩
def slot (s : Board) : Role → Slot
  | .assignee => s.a
  | .reporter => s.b

def put (s : Board) (r : Role) (v : Choice) : Board :=
  match r with
  | .assignee => ⟨s.a.or (some v), s.b⟩
  | .reporter => ⟨s.a, s.b.or (some v)⟩

def status (s : Board) (r : Role) (v : Choice) : Status :=
  match slot s r with
  | none => .saved
  | some old => if old = v then .alreadyRecorded else .conflict

theorem slot_put (s : Board) (r : Role) (v : Choice) (k : Role) :
    slot (put s r v) k = (slot s k).or (if k = r then some v else none) := by
  cases s with | mk a b =>
    cases k <;> cases r <;> cases a <;> cases b <;> rfl

theorem occupied (s : Board) (r : Role) (v old : Choice) (h : slot s r = some old) :
    put s r v = s ∧ status s r v = (if old = v then .alreadyRecorded else .conflict) := by
  constructor
  · cases s with
    | mk a b =>
      cases r
      · change a = some old at h
        rw [h]
        rfl
      · change b = some old at h
        rw [h]
        rfl
  · unfold status
    rw [h]

theorem independent (s : Board) (a b : Choice) :
    put (put s .assignee a) .reporter b = put (put s .reporter b) .assignee a := by
  rfl

structure Context where
  site : Nat
  revision : Nat
  uuid : Nat
  assignee : Nat
  reporter : Nat
  eligibleA : Bool
  eligibleB : Bool
  rootOpen : Bool
  hasLinks : Bool
  clear : Bool

structure Request where
  site : Nat
  revision : Nat
  target : Nat -- UUID selected by the server for this write
  expected : Option Nat -- optional confirmation token
  actor : Option Nat
  enabled : Bool
  live : Bool
  choice : Choice

def owner (c : Context) : Role → Nat
  | .assignee => c.assignee
  | .reporter => c.reporter

def Allowed (c : Context) : Prop :=
  c.rootOpen = true ∧ c.hasLinks = true ∧ c.clear = true ∧
  c.eligibleA = true ∧ c.eligibleB = true ∧ c.assignee ≠ c.reporter

instance (c : Context) : Decidable (Allowed c) := by unfold Allowed; infer_instance

def admit (c : Context) (q : Request) : Except Status Role :=
  match q.actor with
  | none => .error .forbidden
  | some who =>
    if q.enabled = true then
      if q.site = c.site ∧ q.revision = c.revision then
        if Allowed c ∧ (who = c.assignee ∨ who = c.reporter) then
          if q.live = true ∧ q.target = c.uuid ∧ (q.expected = none ∨ q.expected = some c.uuid)
          then .ok (if who = c.assignee then .assignee else .reporter)
          else .error .stale
        else .error .forbidden
      else .error .stale
    else .error .disabled

def cast (c : Context) (s : Board) (q : Request) : Board × Status :=
  match admit c q with
  | .error why => (s, why)
  | .ok r => (put s r q.choice, status s r q.choice)

theorem rejected (c : Context) (s : Board) (q : Request) (why : Status)
    (h : admit c q = .error why) : cast c s q = (s, why) := by
  unfold cast
  rw [h]

theorem authorization (c : Context) (q : Request) (r : Role) (ok : admit c q = .ok r) :
    q.actor = some (owner c r) ∧ q.enabled = true ∧
    Allowed c ∧ q.site = c.site ∧ q.revision = c.revision ∧ q.live = true ∧
    q.target = c.uuid ∧ (q.expected = none ∨ q.expected = some c.uuid) := by
  unfold admit at ok
  split at ok
  · contradiction
  rename_i who actor
  split at ok <;> try contradiction
  rename_i en
  split at ok <;> try contradiction
  rename_i rev
  split at ok <;> try contradiction
  rename_i auth
  split at ok <;> try contradiction
  rename_i fresh
  refine ⟨?_, en, auth.1, rev.1, rev.2, fresh⟩
  split at ok
  · rename_i ha
    cases ok
    exact actor.trans (congrArg some ha)
  · rename_i hn
    cases ok
    exact actor.trans (congrArg some (auth.2.resolve_left hn))

-- Compare the executable update rule with an independent scan for the
-- first authorized request of each role in a history of arbitrary length.
def candidate (c : Context) (r : Role) (q : Request) : Slot :=
  match admit c q with
  | .ok k => if r = k then some q.choice else none
  | .error _ => none

def run (c : Context) : Board → List Request → Board
  | s, [] => s
  | s, q :: qs => run c (cast c s q).1 qs

def first (c : Context) (r : Role) : List Request → Slot
  | [] => none
  | q :: qs => (candidate c r q).or (first c r qs)

-- Filtering a mixed history for a fresh context cannot import old ballots.
def Outside (c : Context) (q : Request) : Prop :=
  q.site ≠ c.site ∨ q.revision ≠ c.revision ∨ q.target ≠ c.uuid ∨ q.live = false ∨
    (q.expected ≠ none ∧ q.expected ≠ some c.uuid)

theorem isolation (c : Context) (s : Board) (qs : List Request)
    (foreign : ∀ q ∈ qs, Outside c q) : run c s qs = s := by
  induction qs with
  | nil => rfl
  | cons q qs ih =>
    have h : (cast c s q).1 = s := by
      unfold cast
      cases a : admit c q with
      | error => rfl
      | ok r =>
        obtain ⟨_, _, _, site, rev, live, target, token⟩ := authorization c q r a
        rcases foreign q (.head _) with bad | bad | bad | bad | ⟨present, mismatch⟩
        · exact False.elim (bad site)
        · exact False.elim (bad rev)
        · exact False.elim (bad target)
        · rw [bad] at live; contradiction
        · exact False.elim (mismatch (token.resolve_left present))
    rw [run, h]
    exact ih (fun p m => foreign p (.tail _ m))

theorem step_slot (c : Context) (r : Role) (q : Request) (s : Board) :
    slot (cast c s q).1 r = (slot s r).or (candidate c r q) := by
  unfold cast candidate
  cases admit c q with
  | error => cases slot s r <;> rfl
  | ok k => exact slot_put _ _ _ _

theorem first_wins (c : Context) (s : Board) (r : Role) (qs : List Request) :
    slot (run c s qs) r = (slot s r).or (first c r qs) := by
  induction qs generalizing s with
  | nil => rw [run, first]; cases slot s r <;> rfl
  | cons q qs ih =>
    rw [run, ih, step_slot, first]
    cases slot s r <;> rfl

theorem write_once (c : Context) (s : Board) (r : Role) (v : Choice)
    (recorded : slot s r = some v) (future : List Request) :
    slot (run c s future) r = some v := by
  rw [first_wins, recorded]
  rfl

theorem first_source (c : Context) (r : Role) (v : Choice) (qs : List Request)
    (h : first c r qs = some v) :
    ∃ q ∈ qs, admit c q = .ok r ∧ q.choice = v := by
  induction qs with
  | nil => contradiction
  | cons q qs ih =>
    rw [first] at h
    cases e : candidate c r q with
    | none =>
      rw [e] at h
      obtain ⟨p, mem, a⟩ := ih h
      exact ⟨p, .tail _ mem, a⟩
    | some u =>
      rw [e] at h
      unfold candidate at e
      cases ok : admit c q with
      | error => rw [ok] at e; contradiction
      | ok k =>
        rw [ok] at e
        change (if r = k then some q.choice else none) = some u at e
        split at e
        · rename_i same
          cases same
          exact ⟨q, .head _, ok, (Option.some.inj e).trans (Option.some.inj h)⟩
        · contradiction

def join (a b : Choice) : Join :=
  if a = b then (if a = .approve then .bothApprove else .bothHold) else .split

def pair (s : Board) : Option (Choice × Choice) :=
  s.a.bind fun a => s.b.map fun b => (a,b)

def decision (s : Board) := (pair s).map fun p => join p.1 p.2

theorem complete_iff (s : Board) (j : Join) :
    decision s = some j ↔ ∃ a b, s.a = some a ∧ s.b = some b ∧ join a b = j := by
  cases s with | mk a b =>
    cases a with
    | none =>
      constructor
      · intro h; contradiction
      · rintro ⟨_, _, h, _⟩; contradiction
    | some x =>
      cases b with
      | none =>
        constructor
        · intro h; contradiction
        · rintro ⟨_, _, _, h, _⟩; contradiction
      | some y =>
        constructor
        · exact fun h => ⟨x, y, rfl, rfl, Option.some.inj h⟩
        · rintro ⟨u, v, a, b, eq⟩
          cases a; cases b; cases eq
          rfl

theorem approval_iff (s : Board) :
    decision s = some .bothApprove ↔ s.a = some .approve ∧ s.b = some .approve := by
  cases s with | mk a b =>
    cases a <;> cases b <;> repeat' first | decide | cases ‹Choice›

theorem dual_control (c : Context) (qs : List Request)
    (ok : decision (run c empty qs) = some .bothApprove) :
    ∃ a ∈ qs, ∃ b ∈ qs, admit c a = .ok .assignee ∧ admit c b = .ok .reporter ∧
      a.choice = .approve ∧ b.choice = .approve ∧ a.actor ≠ b.actor := by
  obtain ⟨ha, hb⟩ := (approval_iff _).mp ok
  change slot _ .assignee = _ at ha
  change slot _ .reporter = _ at hb
  rw [first_wins] at ha hb
  obtain ⟨a, ma, aa, va⟩ := first_source c .assignee .approve qs ha
  obtain ⟨b, mb, ab, vb⟩ := first_source c .reporter .approve qs hb
  refine ⟨a, ma, b, mb, aa, ab, va, vb, ?_⟩
  have x := authorization c a _ aa
  have y := authorization c b _ ab
  rw [x.1, y.1]
  exact fun h => x.2.2.1.2.2.2.2.2 (Option.some.inj h)

-- The review fields of a tool and the extra fields of the signed-in page.
def count (s : Board) : Nat := s.a.isSome.toNat + s.b.isSome.toNat
def aggregate (s : Board) := (count s, decision s)
def page (s : Board) (viewer : Option Role) :=
  (aggregate s, viewer.bind (slot s), pair s)
def tool (s : Board) (_viewer : Option Role) := aggregate s

def single (r : Role) (v : Choice) := put empty r v

theorem pending_private (r : Role) (v : Choice) (viewer : Option Role)
    (other : viewer ≠ some r) : page (single r v) viewer = ((1, none), none, none) := by
  cases r <;> cases viewer with
  | none => rfl
  | some k => cases k <;> first | rfl | contradiction

theorem tool_blind (r t : Role) (v w : Choice) (x y : Option Role) :
    tool (single r v) x = tool (single t w) y := by
  cases r <;> cases t <;> rfl

theorem swap_private (s : Board) : aggregate s = aggregate ⟨s.b, s.a⟩ := by
  cases s with | mk a b =>
    cases a <;> cases b <;> first | rfl | (rename_i x y; cases x <;> cases y <;> rfl)

-- Concrete realizability, including a disagreement and an invalidated token.
def ready : Context := ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩
def request (actor : Option Nat) (vote : Choice) : Request :=
  ⟨1, 2, 3, none, actor, true, true, vote⟩

theorem witnesses :
    decision (run ready empty [request (some 10) .approve, request (some 20) .approve]) = some .bothApprove ∧
    decision (run ready empty [request (some 20) .hold, request (some 10) .approve]) = some .split ∧
    decision (run ready empty [request (some 10) .hold, request (some 20) .hold]) = some .bothHold ∧
    cast ready empty { request (some 10) .approve with expected := some 8 } = (empty, .stale) := by
  exact ⟨rfl, rfl, rfl, rfl⟩

end Voting
#print axioms Voting.slot_put
#print axioms Voting.occupied
#print axioms Voting.independent
#print axioms Voting.rejected
#print axioms Voting.authorization
#print axioms Voting.isolation
#print axioms Voting.step_slot
#print axioms Voting.first_wins
#print axioms Voting.write_once
#print axioms Voting.first_source
#print axioms Voting.complete_iff
#print axioms Voting.approval_iff
#print axioms Voting.dual_control
#print axioms Voting.pending_private
#print axioms Voting.tool_blind
#print axioms Voting.swap_private
#print axioms Voting.witnesses

open Voting
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 10, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, false, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, false, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, false⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, false, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, false, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, false, true, .hold⟩ = (⟨none, none⟩, .disabled) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, false, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .saved) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .saved) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : cast ⟨1, 2, 3, 10, 20, true, true, true, true, true⟩ empty ⟨1, 2, 3, none, none, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- gate
example : page ⟨none, none⟩ (some .assignee) = ((0, none), none, none) := by rfl -- page
example : tool ⟨none, none⟩ (some .assignee) = (0, none) := by rfl -- explain
example : tool ⟨none, none⟩ (some .assignee) = (0, none) := by rfl -- reviewStatus
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .approve, none⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, none⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : page ⟨none, none⟩ (some .reporter) = ((0, none), none, none) := by rfl -- page
example : tool ⟨none, none⟩ (some .reporter) = (0, none) := by rfl -- explain
example : tool ⟨none, none⟩ (some .reporter) = (0, none) := by rfl -- reviewStatus
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨none, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨none, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : page ⟨none, none⟩ none = ((0, none), none, none) := by rfl -- page
example : tool ⟨none, none⟩ none = (0, none) := by rfl -- explain
example : tool ⟨none, none⟩ none = (0, none) := by rfl -- reviewStatus
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨none, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨none, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨none, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨none, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, none⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨none, none⟩, .stale) := by rfl -- transition
example : page ⟨none, some .hold⟩ (some .assignee) = ((1, none), none, none) := by rfl -- page
example : tool ⟨none, some .hold⟩ (some .assignee) = (1, none) := by rfl -- explain
example : tool ⟨none, some .hold⟩ (some .assignee) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨none, some .hold⟩ (some .reporter) = ((1, none), some .hold, none) := by rfl -- page
example : tool ⟨none, some .hold⟩ (some .reporter) = (1, none) := by rfl -- explain
example : tool ⟨none, some .hold⟩ (some .reporter) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨none, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨none, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨none, some .hold⟩ none = ((1, none), none, none) := by rfl -- page
example : tool ⟨none, some .hold⟩ none = (1, none) := by rfl -- explain
example : tool ⟨none, some .hold⟩ none = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨none, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨none, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨none, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨none, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨none, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .hold⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨none, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨none, some .approve⟩ (some .assignee) = ((1, none), none, none) := by rfl -- page
example : tool ⟨none, some .approve⟩ (some .assignee) = (1, none) := by rfl -- explain
example : tool ⟨none, some .approve⟩ (some .assignee) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨none, some .approve⟩ (some .reporter) = ((1, none), some .approve, none) := by rfl -- page
example : tool ⟨none, some .approve⟩ (some .reporter) = (1, none) := by rfl -- explain
example : tool ⟨none, some .approve⟩ (some .reporter) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨none, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨none, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨none, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨none, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨none, some .approve⟩ none = ((1, none), none, none) := by rfl -- page
example : tool ⟨none, some .approve⟩ none = (1, none) := by rfl -- explain
example : tool ⟨none, some .approve⟩ none = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨none, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨none, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨none, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨none, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨none, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨none, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨none, some .approve⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨none, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, none⟩ (some .assignee) = ((1, none), some .hold, none) := by rfl -- page
example : tool ⟨some .hold, none⟩ (some .assignee) = (1, none) := by rfl -- explain
example : tool ⟨some .hold, none⟩ (some .assignee) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .hold, none⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .hold, none⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, none⟩ (some .reporter) = ((1, none), none, none) := by rfl -- page
example : tool ⟨some .hold, none⟩ (some .reporter) = (1, none) := by rfl -- explain
example : tool ⟨some .hold, none⟩ (some .reporter) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, none⟩ none = ((1, none), none, none) := by rfl -- page
example : tool ⟨some .hold, none⟩ none = (1, none) := by rfl -- explain
example : tool ⟨some .hold, none⟩ none = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨some .hold, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .hold, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨some .hold, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨some .hold, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .hold, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨some .hold, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, none⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .hold, none⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, some .hold⟩ (some .assignee) = ((2, some .bothHold), some .hold, some (.hold, .hold)) := by rfl -- page
example : tool ⟨some .hold, some .hold⟩ (some .assignee) = (2, some .bothHold) := by rfl -- explain
example : tool ⟨some .hold, some .hold⟩ (some .assignee) = (2, some .bothHold) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, some .hold⟩ (some .reporter) = ((2, some .bothHold), some .hold, some (.hold, .hold)) := by rfl -- page
example : tool ⟨some .hold, some .hold⟩ (some .reporter) = (2, some .bothHold) := by rfl -- explain
example : tool ⟨some .hold, some .hold⟩ (some .reporter) = (2, some .bothHold) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, some .hold⟩ none = ((2, some .bothHold), none, some (.hold, .hold)) := by rfl -- page
example : tool ⟨some .hold, some .hold⟩ none = (2, some .bothHold) := by rfl -- explain
example : tool ⟨some .hold, some .hold⟩ none = (2, some .bothHold) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .hold⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .hold, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, some .approve⟩ (some .assignee) = ((2, some .split), some .hold, some (.hold, .approve)) := by rfl -- page
example : tool ⟨some .hold, some .approve⟩ (some .assignee) = (2, some .split) := by rfl -- explain
example : tool ⟨some .hold, some .approve⟩ (some .assignee) = (2, some .split) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, some .approve⟩ (some .reporter) = ((2, some .split), some .approve, some (.hold, .approve)) := by rfl -- page
example : tool ⟨some .hold, some .approve⟩ (some .reporter) = (2, some .split) := by rfl -- explain
example : tool ⟨some .hold, some .approve⟩ (some .reporter) = (2, some .split) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨some .hold, some .approve⟩ none = ((2, some .split), none, some (.hold, .approve)) := by rfl -- page
example : tool ⟨some .hold, some .approve⟩ none = (2, some .split) := by rfl -- explain
example : tool ⟨some .hold, some .approve⟩ none = (2, some .split) := by rfl -- reviewStatus
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .hold, some .approve⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .hold, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, none⟩ (some .assignee) = ((1, none), some .approve, none) := by rfl -- page
example : tool ⟨some .approve, none⟩ (some .assignee) = (1, none) := by rfl -- explain
example : tool ⟨some .approve, none⟩ (some .assignee) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .approve, none⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, none⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .approve, none⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .approve, none⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, none⟩ (some .reporter) = ((1, none), none, none) := by rfl -- page
example : tool ⟨some .approve, none⟩ (some .reporter) = (1, none) := by rfl -- explain
example : tool ⟨some .approve, none⟩ (some .reporter) = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .saved) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, none⟩ none = ((1, none), none, none) := by rfl -- page
example : tool ⟨some .approve, none⟩ none = (1, none) := by rfl -- explain
example : tool ⟨some .approve, none⟩ none = (1, none) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨some .approve, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .approve, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨some .approve, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨some .approve, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .approve, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨some .approve, none⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, none⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .approve, none⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, some .hold⟩ (some .assignee) = ((2, some .split), some .approve, some (.approve, .hold)) := by rfl -- page
example : tool ⟨some .approve, some .hold⟩ (some .assignee) = (2, some .split) := by rfl -- explain
example : tool ⟨some .approve, some .hold⟩ (some .assignee) = (2, some .split) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, some .hold⟩ (some .reporter) = ((2, some .split), some .hold, some (.approve, .hold)) := by rfl -- page
example : tool ⟨some .approve, some .hold⟩ (some .reporter) = (2, some .split) := by rfl -- explain
example : tool ⟨some .approve, some .hold⟩ (some .reporter) = (2, some .split) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, some .hold⟩ none = ((2, some .split), none, some (.approve, .hold)) := by rfl -- page
example : tool ⟨some .approve, some .hold⟩ none = (2, some .split) := by rfl -- explain
example : tool ⟨some .approve, some .hold⟩ none = (2, some .split) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .hold⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .approve, some .hold⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, some .approve⟩ (some .assignee) = ((2, some .bothApprove), some .approve, some (.approve, .approve)) := by rfl -- page
example : tool ⟨some .approve, some .approve⟩ (some .assignee) = (2, some .bothApprove) := by rfl -- explain
example : tool ⟨some .approve, some .approve⟩ (some .assignee) = (2, some .bothApprove) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, none, some 10, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 5, some 10, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 4, 3, some 3, some 10, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, none, some 10, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 5, some 10, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 4, 3, some 3, some 10, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, some .approve⟩ (some .reporter) = ((2, some .bothApprove), some .approve, some (.approve, .approve)) := by rfl -- page
example : tool ⟨some .approve, some .approve⟩ (some .reporter) = (2, some .bothApprove) := by rfl -- explain
example : tool ⟨some .approve, some .approve⟩ (some .reporter) = (2, some .bothApprove) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, none, some 20, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .alreadyRecorded) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 5, some 20, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 4, 3, some 3, some 20, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, none, some 20, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .conflict) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 5, some 20, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 4, 3, some 3, some 20, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : page ⟨some .approve, some .approve⟩ none = ((2, some .bothApprove), none, some (.approve, .approve)) := by rfl -- page
example : tool ⟨some .approve, some .approve⟩ none = (2, some .bothApprove) := by rfl -- explain
example : tool ⟨some .approve, some .approve⟩ none = (2, some .bothApprove) := by rfl -- reviewStatus
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, none, some 30, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 5, some 30, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 4, 3, some 3, some 30, true, true, .approve⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, none, some 30, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 2, 3, some 5, some 30, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .forbidden) := by rfl -- transition
example : cast ready ⟨some .approve, some .approve⟩ ⟨1, 4, 3, some 3, some 30, true, true, .hold⟩ = (⟨some .approve, some .approve⟩, .stale) := by rfl -- transition
