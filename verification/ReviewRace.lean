import Std

/-!
Two local concurrency properties. These rely on atomic conditional writes,
linearizable point reads and a nondecreasing storage clock. Times are exact
integer milliseconds. Each claim concerns one key and one installation.
No claim is made about an entire Jira scan being a transaction.

The guard proof uses a one-sided skew bound. An insertion ordered after a
local clock sample must have a storage timestamp no earlier than that sample
minus five minutes. A marker cannot be removed early. Until a prior round is
erased or expires it occupies its key, even if its metadata fails validation.
The pair proof concerns one surviving round whose two role slots only fill.
-/

namespace ReviewRace

def skew : Nat := 5 * 60 * 1000

/-- A necessary creation-time test for the bucket ending at B. -/
def inWindow (B created : Nat) : Prop := created < B + skew

theorem late_exclusion {B localTime created : Nat}
    (late : B + 2 * skew ≤ localTime) (clock : localTime ≤ created + skew) :
    ¬ inWindow B created := by
  intro read
  have tooEarly := Nat.add_lt_add_right read skew
  rw [Nat.add_assoc, ← Nat.two_mul] at tooEarly
  exact Nat.not_lt_of_ge (Nat.le_trans late clock) tooEarly

theorem seal_covers_window {B created expires : Nat}
    (clock : B ≤ created + skew) (ttl : created + 2 * skew ≤ expires) :
    B + skew ≤ expires := by
  have bound := Nat.add_le_add_right clock skew
  rw [Nat.add_assoc, ← Nat.two_mul] at bound
  exact Nat.le_trans bound ttl

inductive Key where
  | empty
  | prior (created : Nat)
  | marker (expires : Nat)

inductive Claim where
  | insertPrior
  | insertSeal

structure Attempt where
  atMs : Nat
  claim : Claim

/-- A successful seal is modeled with its minimum lifetime. -/
def writeEmpty (a : Attempt) : Key :=
  match a.claim with
  | .insertPrior => .prior a.atMs
  | .insertSeal => .marker (a.atMs + 2 * skew)

/-- A failed insert never replaces a live value. A marker can expire between
attempts. A prior value stays in place while the prior round survives. -/
def insert (s : Key) (a : Attempt) : Key :=
  match s with
  | .empty => writeEmpty a
  | .prior _ => s
  | .marker expires => if a.atMs < expires then s else writeEmpty a

def run (s : Key) : List Attempt → Key
  | [] => s
  | a :: rest => run (insert s a) rest

/-- A prior already inserted, including one winning the race to an empty
key, prevents any subsequent seal from verifying while that prior survives. -/
theorem prior_persists (created : Nat) (attempts : List Attempt) :
    run (.prior created) attempts = .prior created := by
  induction attempts with
  | nil => rfl
  | cons _ _ ih => exact ih

theorem prior_blocks_seal (created : Nat) (attempts : List Attempt) (expires : Nat) :
    run .empty (⟨created, .insertPrior⟩ :: attempts) ≠ .marker expires := by
  change run (.prior created) attempts ≠ .marker expires
  rw [prior_persists]
  intro bad
  contradiction

def possiblePrior (B : Nat) : Key → Prop
  | .prior created => inWindow B created
  | .empty => False
  | .marker _ => False

/-- A seal spans the window, an occupied prior missed the cutoff,
or a late clock sample permits relying on the timestamp check alone. -/
def protectedAt (B localTime : Nat) (s : Key) : Prop :=
  ¬ possiblePrior B s ∧ (localTime < B + 2 * skew →
    s ≠ .empty ∧ ∀ e, s = .marker e → B + skew ≤ e)

theorem verified_seal {B localTime created expires : Nat}
    (clock : B ≤ created + skew) (ttl : created + 2 * skew ≤ expires) :
    protectedAt B localTime (.marker expires) := by
  refine ⟨fun h => h, fun _ => ⟨by intro bad; contradiction, ?_⟩⟩
  intro e eq
  cases eq
  exact seal_covers_window clock ttl

theorem beyond_cutoff {B localTime : Nat} {a : Attempt} (late : ¬ inWindow B a.atMs) :
    protectedAt B localTime (writeEmpty a) := by
  have bound : B + skew ≤ a.atMs := Nat.le_of_not_lt late
  unfold writeEmpty
  cases a.claim with
  | insertPrior =>
    exact ⟨late, fun _ => ⟨by intro bad; contradiction, by intro e eq; contradiction⟩⟩
  | insertSeal =>
    exact verified_seal
      (Nat.le_trans (Nat.le_add_right B skew) (Nat.le_trans bound (Nat.le_add_right _ _)))
      (Nat.le_refl _)

theorem guard_step {B localTime : Nat} {a : Attempt} {s : Key}
    (h : protectedAt B localTime s) (clock : localTime ≤ a.atMs + skew) :
    protectedAt B localTime (insert s a) := by
  rcases Nat.lt_or_ge localTime (B + 2 * skew) with early | late
  · obtain ⟨occupied, cover⟩ := h.2 early
    cases s with
    | empty => exact False.elim (occupied rfl)
    | prior _ => exact h
    | marker expires =>
      change protectedAt B localTime (if a.atMs < expires then .marker expires else writeEmpty a)
      split
      · exact h
      · apply beyond_cutoff
        exact Nat.not_lt_of_ge (Nat.le_trans (cover expires rfl) (Nat.le_of_not_lt (by assumption)))
  · have fresh := beyond_cutoff (localTime := localTime) (a := a) (late_exclusion late clock)
    cases s with
    | empty => exact fresh
    | prior _ => exact h
    | marker expires =>
      change protectedAt B localTime (if a.atMs < expires then .marker expires else writeEmpty a)
      split
      · exact h
      · exact fresh

/-- Arbitrarily many competing insertions in any order. Every prefix
can be used as the attempts list. The early branch requires a verified
marker, including its original timestamp and lifetime. The late branch
requires that no eligible prior is already present at the observation. -/
theorem guarded_exclusion {B localTime : Nat} {s : Key} (attempts : List Attempt)
    (guard : (∃ created expires, s = .marker expires ∧
        B ≤ created + skew ∧ created + 2 * skew ≤ expires) ∨
      (B + 2 * skew ≤ localTime ∧ ¬ possiblePrior B s))
    (clock : ∀ a ∈ attempts, localTime ≤ a.atMs + skew) :
    ¬ possiblePrior B (run s attempts) := by
  have initial : protectedAt B localTime s := by
    rcases guard with ⟨_, _, rfl, bound, ttl⟩ | ⟨late, absent⟩
    · exact verified_seal bound ttl
    · exact ⟨absent, fun early => False.elim (Nat.not_lt_of_ge late early)⟩
  clear guard
  induction attempts generalizing s with
  | nil => exact initial.1
  | cons a tail ih =>
    exact ih (fun b mem => clock b (List.mem_cons_of_mem a mem))
      (guard_step initial (clock a (List.mem_cons_self ..)))

/- Ballot reads. The values can include receipts, not only choices. -/
abbrev Pair (α : Type) := Option α × Option α

variable {α : Type}

def extendsSlot (old new : Option α) : Prop :=
  ∀ x, old = some x → new = some x

def grows (x y : Pair α) : Prop :=
  extendsSlot x.1 y.1 ∧ extendsSlot x.2 y.2

/-- Read slot one at x and slot two at y. Only a mixed result requires z,
which is a re-read of the missing slot after both initial reads. -/
def collect (x y z : Pair α) : Pair α :=
  match x.1, y.2 with
  | none, none => (none, none)
  | some a, some b => (some a, some b)
  | some a, none => (some a, z.2)
  | none, some b => (z.1, some b)

theorem first_order {x y z : Pair α} (xy : grows x y) (yz : grows y z) :
    collect x y z = x ∨ collect x y z = y ∨ collect x y z = z := by
  unfold collect
  cases a : x.1 with
  | none =>
    cases b : y.2 with
    | none =>
      apply Or.inl
      have unfilled : x.2 = none := by
        cases h : x.2 with
        | none => rfl
        | some v =>
          have persisted := xy.2 v h
          rw [b] at persisted
          contradiction
      exact Prod.ext a.symm unfilled.symm
    | some v => exact Or.inr (Or.inr (Prod.ext rfl (yz.2 v b).symm))
  | some v =>
    cases b : y.2 with
    | none => exact Or.inr (Or.inr (Prod.ext (yz.1 v (xy.1 v a)).symm rfl))
    | some _ => exact Or.inr (Or.inl (Prod.ext (xy.1 v a).symm b.symm))

/-- Restore role order even when the second role's first read won the race. -/
def observe (reverse : Bool) (x y z : Pair α) : Pair α :=
  if reverse then (collect x.swap y.swap z.swap).swap else collect x y z

theorem no_torn_pair (reverse : Bool) {x y z : Pair α}
    (xy : grows x y) (yz : grows y z) :
    observe reverse x y z = x ∨ observe reverse x y z = y ∨ observe reverse x y z = z := by
  cases reverse with
  | false => exact first_order xy yz
  | true =>
    have flipped := first_order (x := x.swap) (y := y.swap) (z := z.swap)
      ⟨xy.2, xy.1⟩ ⟨yz.2, yz.1⟩
    rcases flipped with first | second | third
    · exact Or.inl (congrArg Prod.swap first)
    · exact Or.inr (Or.inl (congrArg Prod.swap second))
    · exact Or.inr (Or.inr (congrArg Prod.swap third))

end ReviewRace

#print axioms ReviewRace.late_exclusion
#print axioms ReviewRace.seal_covers_window
#print axioms ReviewRace.prior_persists
#print axioms ReviewRace.prior_blocks_seal
#print axioms ReviewRace.verified_seal
#print axioms ReviewRace.beyond_cutoff
#print axioms ReviewRace.guard_step
#print axioms ReviewRace.guarded_exclusion
#print axioms ReviewRace.first_order
#print axioms ReviewRace.no_torn_pair
