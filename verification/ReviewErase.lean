/-!
A guard for erasing one UUID. We distinguish the target UUID from every
replacement in the same bucket. Events are ordered from successful acquisition
through the atomic transaction, strictly within one lease. Other writers may
try to claim this key or to erase it. A concurrent eraser of the target must
acquire the same lock. Failed inserts, timeouts before submitting a delete,
and unrelated reads are stutters. The target's storage key survives until
commit (no external deletion or physical TTL eviction during this interval).
-/
namespace ReviewErase

inductive Bucket where | vacant | target | replacement
inductive Event where | claim | eraseTarget | eraseOther | observe

def acquire (held : Bool) : Bool := !held

def step (held : Bool) (s : Bucket) (e : Event) : Bucket :=
  match e with
  | .claim => match s with
    | .vacant => .replacement
    | .target | .replacement => s
  | .eraseTarget => if acquire held then
      match s with
      | .target => .vacant
      | .vacant | .replacement => s
    else s
  | .eraseOther => match s with
    | .replacement => .vacant
    | .vacant | .target => s
  | .observe => s

def run (held : Bool) : Bucket → List Event → Bucket
  | s, [] => s
  | s, e :: es => run held (step held s e) es

-- Only the read after acquisition enables a delete. A mismatch releases
-- just the lock. The submitted delete itself is unconditional.
def commit (checked current : Bucket) : Bucket :=
  match checked with
  | .target => .vacant
  | .vacant | .replacement => current

theorem held_preserves_target (es : List Event) : run true .target es = .target := by
  induction es with
  | nil => rfl
  | cons e es ih => cases e <;> exact ih

theorem replacement_safe (checked : Bucket) (es : List Event)
    (h : run true checked es = .replacement) :
    commit checked (run true checked es) = .replacement := by
  cases checked with
  | target => rw [held_preserves_target] at h; contradiction
  | vacant | replacement => exact h

-- Counterexample for the original read-then-delete without mutual exclusion.
theorem unguarded_loss :
    run false .target [.eraseTarget, .claim] = .replacement ∧
    commit .target (run false .target [.eraseTarget, .claim]) = .vacant :=
  ⟨rfl, rfl⟩

end ReviewErase

#print axioms ReviewErase.held_preserves_target
#print axioms ReviewErase.replacement_safe
#print axioms ReviewErase.unguarded_loss
