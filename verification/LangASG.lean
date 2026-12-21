/-
LangASG mathematical model. Checked with Lean 4.37.1
  lean +leanprover/lean4:v4.37.1 verification/LangASG.lean

An occurrence is an issue on one path in the expanded DAG. A shared Jira
issue may occur repeatedly. The input has already passed the scan checks.
The proofs concern these definitions, independently of TypeScript and Forge.
-/

namespace LangASG

inductive Tree where
  | node (done : Bool) (children : List Tree)

-- Clearance evaluates each prerequisite subtree, including repeated issues.
mutual
  def clear : Tree → Bool
    | .node done children => done && prerequisitesClear children

  def prerequisitesClear : List Tree → Bool
    | [] => true
    | head :: tail => clear head && prerequisitesClear tail
end

def actionable (done : Bool) (children : List Tree) : Bool :=
  !done && prerequisitesClear children

-- Read off every status in the unfolded tree without evaluating any gates.
mutual
  def statuses : Tree → List Bool
    | .node done children => done :: prerequisiteStatuses children

  def prerequisiteStatuses : List Tree → List Bool
    | [] => []
    | head :: tail => statuses head ++ prerequisiteStatuses tail
end

private theorem all_append (xs ys : List Bool) :
    (xs ++ ys).all id = (xs.all id && ys.all id) := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    rw [List.cons_append, List.all_cons, List.all_cons, ih]
    cases x <;> rfl

theorem prerequisites_clear (children : List Tree) :
    prerequisitesClear children = (prerequisiteStatuses children).all id := by
  induction children using Tree.rec_1
      (motive_1 := fun t => clear t = (statuses t).all id) with
  | node done cs ih =>
    change (done && prerequisitesClear cs) = (done :: prerequisiteStatuses cs).all id
    rw [List.all_cons, ih]
    rfl
  | nil => rfl
  | cons h t ih₁ ih₂ =>
    change (clear h && prerequisitesClear t) = (statuses h ++ prerequisiteStatuses t).all id
    rw [all_append, ih₁, ih₂]

theorem clear_eq (t : Tree) : clear t = (statuses t).all id := by
  cases t with
  | node done cs =>
    change (done && prerequisitesClear cs) = (done :: prerequisiteStatuses cs).all id
    rw [List.all_cons, prerequisites_clear]
    rfl

theorem actionable_iff (done : Bool) (children : List Tree) :
    actionable done children = true ↔
      done = false ∧ (prerequisiteStatuses children).all id = true := by
  unfold actionable
  rw [prerequisites_clear]
  cases done <;> cases (prerequisiteStatuses children).all id <;> decide

def allClear (values : List Bool) : Bool := values.all id
def noOpen (values : List Bool) : Bool := !values.any (!·)

theorem gates_equal (values : List Bool) : allClear values = noOpen values := by
  induction values with
  | nil => rfl
  | cons head tail ih =>
    unfold allClear noOpen at *
    rw [List.all_cons, List.any_cons, ih]
    cases head <;> rfl

theorem or_is_weaker : allClear [false, true] ≠ [false, true].any id := by decide

/-
For a fixed sequence of tasks, Fin n indexes the order in which they complete.
The run function captures frozen facts, including each independent ballot.
Only tasks with the same certificate, equal input values in order, and equal
functions may share. A missing key (in particular for votes) denies reuse.
-/
structure Task (n : Nat) (α : Type) where
  inputs : List (Fin n)
  controls : List (Fin n)
  key : Option String
  run : List α → α

variable {n : Nat} {α : Type} (tasks : Fin n → Task n α)

def Task.eval (t : Task n α) (values : Fin n → α) : α :=
  t.run (t.inputs.map values)

def Ready : Prop :=
  ∀ i j, j ∈ (tasks i).inputs ++ (tasks i).controls → j < i

def Ordinary (values : Fin n → α) : Prop :=
  ∀ i, values i = (tasks i).eval values

-- source records the exact earlier occurrence supplying each cache hit.
variable (source : Fin n → Option (Fin n))

def Cached (values : Fin n → α) : Prop :=
  ∀ i, (source i = none ∧ values i = (tasks i).eval values) ∨
    ∃ (j : Fin n) (key : String), source i = some j ∧ j < i ∧
      (tasks i).key = some key ∧ (tasks j).key = some key ∧
      (tasks i).inputs.map values = (tasks j).inputs.map values ∧
      (∀ xs, (tasks i).run xs = (tasks j).run xs) ∧
      values i = values j

-- Even if two reviewers agree, their unkeyed slots must execute separately.
theorem unkeyed_not_reused (values : Fin n → α) (trace : Cached tasks source values)
    (i : Fin n) (unkeyed : (tasks i).key = none) : source i = none := by
  rcases trace i with direct | ⟨_, _, _, _, keyed, _⟩
  · exact direct.1
  · rw [unkeyed] at keyed
    contradiction

-- Induct in completion order and compare ordered predecessor lists.
private theorem in_order {P : Fin n → Prop}
    (step : ∀ i, (∀ j, j < i → P j) → P i) (i : Fin n) : P i := by
  have finite := (measure Fin.val).wf.apply i
  induction finite with
  | intro i _ ih => exact step i ih

private theorem agree_on {x y : Fin n → α} (ids : List (Fin n))
    (agree : ∀ j, j ∈ ids → x j = y j) : ids.map x = ids.map y := by
  induction ids with
  | nil => rfl
  | cons h t ih =>
    rw [List.map_cons, List.map_cons, agree h (.head _), ih (fun j mem => agree j (.tail _ mem))]

-- An alias chain always ends at a genuine evaluation of the same function.
theorem cached_is_ordinary (values : Fin n → α) (trace : Cached tasks source values) :
    Ordinary tasks values := by
  intro i
  induction i using in_order with
  | step i ih =>
    rcases trace i with direct | ⟨j, _, _, earlier, _, _, inputs, same, hit⟩
    · exact direct.2
    · rw [hit, ih j earlier, Task.eval, Task.eval, inputs, same]

-- Compare all logical results, including downstream votes and the final join.
-- Both executions retain every task's original input and control edges.
theorem trace_preserved (ready : Ready tasks) (ordinary cached : Fin n → α)
    (base : Ordinary tasks ordinary) (trace : Cached tasks source cached) :
    ∀ i, ordinary i = cached i := by
  have evaluated := cached_is_ordinary tasks source cached trace
  intro i
  induction i using in_order with
  | step i ih =>
    rw [base i, evaluated i, Task.eval, Task.eval]
    apply congrArg (tasks i).run
    apply agree_on
    exact fun j mem => ih j (ready i j (List.mem_append_left _ mem))

end LangASG

#print axioms LangASG.prerequisites_clear
#print axioms LangASG.clear_eq
#print axioms LangASG.actionable_iff
#print axioms LangASG.gates_equal
#print axioms LangASG.or_is_weaker
#print axioms LangASG.unkeyed_not_reused
#print axioms LangASG.cached_is_ordinary
#print axioms LangASG.trace_preserved
