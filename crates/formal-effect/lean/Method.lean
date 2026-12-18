/-!
# What the prover's answers rest on

`prove.rs` calls a rule `proved` for three reasons that are not the solver's to check: they
are how the questions it is asked add up to a claim about every state a model can reach.
Each is stated and proved here, so that it is known to hold and not only believed.

Nothing here reads the engine's code. It says that the method is sound, where the engine
follows it: that the engine asks the right questions is what its tests hold it to.

    lean crates/formal-effect/lean/Method.lean
-/

namespace FormalEffect

/-- A model as a proof sees it: where an instance starts, and what one step can do. A step
is a command, a decision, a rewrite or a compaction: anything that records. -/
structure System (σ : Type) where
  init : σ → Prop
  step : σ → σ → Prop

/-- The states a model can be in: where it starts, and what any number of steps leave. -/
inductive Reachable {σ : Type} (sys : System σ) : σ → Prop
  | start {s : σ} : sys.init s → Reachable sys s
  | after {s t : σ} : Reachable sys s → sys.step s t → Reachable sys t

/--
**Rules kept together hold of every state that is reached.**

The prover takes a set of rules, the ones an aggregate declares and the ones it tries
beside them, and asks of each: from any state where every rule of the set holds, does every
step leave a state where this one holds? It throws out each rule the solver does not say
yes of, and asks again of what is left, until nothing is thrown out. What is left is `rules`
here: each holds where an instance starts, and each is kept by every step from a state
where all of them hold.

No rule of the set is shown to be kept by itself, and none needs to be. A rule nobody
declared that is kept this way carries the ones that lean on it.
-/
theorem kept_together {σ ι : Type} (sys : System σ) (rules : ι → σ → Prop)
    (starts : ∀ i s, sys.init s → rules i s)
    (kept : ∀ i s t, (∀ j, rules j s) → sys.step s t → rules i t) :
    ∀ s, Reachable sys s → ∀ i, rules i s := by
  intro s reached
  induction reached with
  | start began => exact fun i => starts i _ began
  | after _ stepped held => exact fun i => kept i _ _ held stepped

/--
**A rule proved from states that are never reached is still proved.**

A proof starts from any state the rules allow, and most of those are states no sequence of
commands leaves. That makes a proof harder to have, never wrong: what holds after every
step from a larger set of states holds after every step from the ones reached.
-/
theorem more_states_than_reached {σ : Type} (sys : System σ) (allowed rule : σ → Prop)
    (reached_are_allowed : ∀ s, Reachable sys s → allowed s)
    (starts : ∀ s, sys.init s → rule s)
    (kept : ∀ s t, allowed s → sys.step s t → rule t) :
    ∀ s, Reachable sys s → rule s := by
  intro s reached
  cases reached with
  | start began => exact starts _ began
  | after before stepped => exact kept _ _ (reached_are_allowed _ before) stepped

/--
**The ways through a rule, put together, are the rule.**

A rule that goes one way or another on a condition is followed one way at a time. Each way
has the conditions it was taken on, `taken i`, and what the rule comes to on it, `holds i`.
The prover asks the solver one thing of all of them: that some way's conditions hold and
the rule holds on it. Where exactly one way is taken, as the ways through code are, that is
the same as the rule holding on the way that is taken.
-/
theorem ways_put_together {ι : Type} (taken holds : ι → Prop)
    (one_is_taken : ∃ i, taken i)
    (no_two_are : ∀ i j, taken i → taken j → i = j) :
    (∃ i, taken i ∧ holds i) ↔ (∀ i, taken i → holds i) := by
  constructor
  · intro ⟨i, went, held⟩ j other
    exact no_two_are i j went other ▸ held
  · intro every
    obtain ⟨i, went⟩ := one_is_taken
    exact ⟨i, went, every i went⟩

/-- How far from nothing the largest whole number an instance holds is, after each event:
no step takes it more than a stride past where it was. -/
theorem within_strides (stride : Nat) (largest : Nat → Nat)
    (starts_small : largest 0 ≤ stride)
    (a_stride_at_most : ∀ events, largest (events + 1) ≤ largest events + stride) :
    ∀ events, largest events ≤ (events + 1) * stride := by
  intro events
  induction events with
  | zero => simpa using starts_small
  | succ events held =>
    have step := a_stride_at_most events
    have : (events + 1 + 1) * stride = (events + 1) * stride + stride := by
      rw [Nat.add_mul, Nat.one_mul]
    omega

/--
**A whole number moved by bounded strides is one JavaScript holds exactly.**

JavaScript holds a whole number exactly up to `2^53 - 1`. The prover asks of each step
whether it takes any whole number an instance holds more than `2^20` past the largest it
held. Where none does, and the instance starts within that, every number it holds is exact
for its first `2^32` events: the report says no instance records that many.
-/
theorem exact_for_four_billion_events (largest : Nat → Nat)
    (starts_small : largest 0 ≤ 2 ^ 20)
    (a_stride_at_most : ∀ events, largest (events + 1) ≤ largest events + 2 ^ 20)
    (events : Nat) (few : events < 2 ^ 32) :
    largest events ≤ 2 ^ 53 - 1 := by
  have bound := within_strides (2 ^ 20) largest starts_small a_stride_at_most events
  have : (events + 1) * 2 ^ 20 ≤ 2 ^ 32 * 2 ^ 20 := Nat.mul_le_mul_right _ (by omega)
  have : (2 : Nat) ^ 32 * 2 ^ 20 = 2 ^ 52 := by decide
  have : (2 : Nat) ^ 52 ≤ 2 ^ 53 - 1 := by decide
  omega

/-- The same, of the longer stride the prover falls back on: `2^32` a step, for an
instance's first `2^20` events. -/
theorem exact_for_a_million_events (largest : Nat → Nat)
    (starts_small : largest 0 ≤ 2 ^ 32)
    (a_stride_at_most : ∀ events, largest (events + 1) ≤ largest events + 2 ^ 32)
    (events : Nat) (few : events < 2 ^ 20) :
    largest events ≤ 2 ^ 53 - 1 := by
  have bound := within_strides (2 ^ 32) largest starts_small a_stride_at_most events
  have : (events + 1) * 2 ^ 32 ≤ 2 ^ 20 * 2 ^ 32 := Nat.mul_le_mul_right _ (by omega)
  have : (2 : Nat) ^ 20 * 2 ^ 32 = 2 ^ 52 := by decide
  have : (2 : Nat) ^ 52 ≤ 2 ^ 53 - 1 := by decide
  omega

end FormalEffect
