import Std

/-!
Integer time model of src/review/service.ts and src/review/storage.ts.
All instants are nonnegative exact milliseconds. Floor and ceiling are specified
by their defining intervals, assuming the host implements those intervals on
the timestamps in use. Bucket coverage assumes the clock has not gone backwards
past the opening time. Selection is over two observed candidates after identity,
manifest, metadata, bucket and storage checks. It assumes a common read instant,
not atomicity of asynchronous reads or stability across a later insertion.
-/

namespace ReviewTime

def week : Nat := 7 * 24 * 60 * 60 * 1000

/-- The floor of t / width is i. -/
def Bucket (width t i : Nat) : Prop :=
  i * width ≤ t ∧ t < (i + 1) * width

theorem bucket_exists {w : Nat} (positive : 0 < w) (t : Nat) :
    ∃ i, Bucket w t i := by
  induction t with
  | zero =>
    refine ⟨0, ?_, ?_⟩
    · rw [Nat.zero_mul]
      exact Nat.le_refl _
    · rw [Nat.zero_add, Nat.one_mul]
      exact positive
  | succ t ih =>
    obtain ⟨i, lo, hi⟩ := ih
    rcases Nat.eq_or_lt_of_le (Nat.succ_le_of_lt hi) with boundary | below
    · refine ⟨i + 1, Nat.le_of_eq boundary.symm, ?_⟩
      change t.succ < (i + 1 + 1) * w
      rw [boundary, Nat.succ_mul (i + 1)]
      exact Nat.lt_add_of_pos_right positive
    · exact ⟨i, Nat.le_trans lo (Nat.le_succ t), below⟩

theorem bucket_mono {w s t i j : Nat} (a : Bucket w s i) (b : Bucket w t j)
    (order : s ≤ t) : i ≤ j := by
  apply Nat.le_of_not_lt
  intro earlier
  have lower := Nat.mul_le_mul_right w (Nat.succ_le_of_lt earlier)
  exact Nat.not_lt_of_ge (Nat.le_trans lower (Nat.le_trans a.1 order)) b.2

/-- The current and previous week suffice for every still-live opening. -/
theorem bucket_coverage {opened now i j : Nat} (a : Bucket week opened i)
    (b : Bucket week now j) (order : opened ≤ now) (live : now < opened + week) :
    j = i ∨ j = i + 1 := by
  have bound : j ≤ i + 1 := by
    apply Nat.le_of_not_lt
    intro later
    have lower := Nat.mul_le_mul_right week (Nat.succ_le_of_lt later)
    rw [Nat.succ_mul (i + 1)] at lower
    exact Nat.not_lt_of_ge (Nat.le_trans lower b.1)
      (Nat.lt_trans live (Nat.add_lt_add_right a.2 week))
  rcases Nat.eq_or_lt_of_le (bucket_mono a b order) with same | next
  · exact Or.inl same.symm
  · exact Or.inr (Nat.le_antisymm bound (Nat.succ_le_of_lt next))

/-- Each candidate carries its opening time and the expiry metadata of its key. -/
structure Round where
  id : Nat
  opened : Nat
  expires : Nat

def usable (now : Nat) (r : Round) : Prop :=
  now < r.expires ∧ now < r.opened + week

def readAt (now : Nat) (r : Round) : Option Round :=
  if now < r.expires then
    if now < r.opened + week then some r else none
  else none

theorem read_live {now : Nat} {r : Round} (ok : usable now r) :
    readAt now r = some r := by
  unfold readAt
  rw [ite_eq_left ok.1, ite_eq_left ok.2]

/-- Even a key retained beyond its deadline cannot pass the local time check. -/
theorem read_expired {now : Nat} {r : Round}
    (late : r.expires ≤ now ∨ r.opened + week ≤ now) : readAt now r = none := by
  unfold readAt
  rcases late with ttl | deadline
  · rw [ite_eq_right (Nat.not_lt_of_ge ttl)]
  · rw [ite_eq_right (Nat.not_lt_of_ge deadline)]
    split <;> rfl

def select (now : Nat) (prior current : Option Round) : Option Round :=
  match prior.bind (readAt now) with
  | some r => some r
  | none => current.bind (readAt now)

theorem prior_wins {now : Nat} {r : Round} (current : Option Round)
    (live : usable now r) : select now (some r) current = some r := by
  unfold select
  rw [Option.bind_some, read_live live]

theorem fall_back {now : Nat} {prior current : Round}
    (late : prior.expires ≤ now ∨ prior.opened + week ≤ now)
    (live : usable now current) : select now (some prior) (some current) = some current := by
  unfold select
  rw [Option.bind_some, read_expired late, Option.bind_some, read_live live]

/-- Every observed winner, whether prior or current, is before both deadlines. -/
theorem select_live {now : Nat} {prior current : Option Round} {r : Round}
    (winner : select now prior current = some r) : usable now r := by
  have safe (entry : Option Round) (found : entry.bind (readAt now) = some r) :
      usable now r := by
    cases entry with
    | none => contradiction
    | some s =>
      rw [Option.bind_some] at found
      unfold readAt at found
      split at found
      · split at found
        · cases found
          exact ⟨by assumption, by assumption⟩
        · contradiction
      · contradiction
  unfold select at winner
  cases h : prior.bind (readAt now) with
  | none =>
    rw [h] at winner
    exact safe current winner
  | some s =>
    rw [h] at winner
    cases winner
    exact safe prior h

/-- For positive remaining time, ceil(remaining / 1000) is one plus
the bucket containing its last millisecond. -/
def Ttl (now deadline seconds : Nat) : Prop :=
  ∃ d i, now + (d + 1) = deadline ∧ Bucket 1000 d i ∧ seconds = i + 1

theorem ttl_exists_iff (now deadline : Nat) :
    (∃ seconds, Ttl now deadline seconds) ↔ now < deadline := by
  constructor
  · rintro ⟨_, d, _, eq, _, _⟩
    rw [← eq]
    exact Nat.lt_add_of_pos_right (Nat.succ_pos d)
  · intro live
    obtain ⟨d, eq⟩ := Nat.le.dest (Nat.succ_le_of_lt live)
    obtain ⟨i, slot⟩ := bucket_exists (w := 1000) (by decide) d
    rw [Nat.succ_add] at eq
    exact ⟨i + 1, d, i, eq, slot, rfl⟩

/-- No early expiry from rounding. The nominal TTL overshoots by at most
999 ms at the time of calculation, independent of storage write latency. -/
theorem ttl_bounds {now deadline seconds : Nat} (t : Ttl now deadline seconds) :
    0 < seconds ∧ deadline ≤ now + seconds * 1000 ∧
      now + seconds * 1000 < deadline + 1000 := by
  obtain ⟨d, i, eq, slot, rfl⟩ := t
  rw [← eq]
  refine ⟨Nat.succ_pos i, Nat.add_le_add_left (Nat.succ_le_of_lt slot.2) now, ?_⟩
  rw [Nat.succ_mul i, Nat.add_assoc now (d + 1)]
  exact Nat.add_lt_add_left (Nat.add_lt_add_right (Nat.lt_succ_of_le slot.1) 1000) now

end ReviewTime

#print axioms ReviewTime.bucket_exists
#print axioms ReviewTime.bucket_mono
#print axioms ReviewTime.bucket_coverage
#print axioms ReviewTime.read_live
#print axioms ReviewTime.read_expired
#print axioms ReviewTime.prior_wins
#print axioms ReviewTime.fall_back
#print axioms ReviewTime.select_live
#print axioms ReviewTime.ttl_exists_iff
#print axioms ReviewTime.ttl_bounds
