# Rattle: verification

Contracts, proofs, the AnTT proof assistant, its kernel and soundness record, and the trusted computing base. Back to [overview](overview.md). What the backend proves about the executable and the x86/Linux model are on [runtime](runtime.md); IO and effect clauses on [effects](effects.md); the crate layout and agent loop on [tooling](tooling.md). Code is quoted from `anthropics/rattle` at commit `3237c14` unless marked **(sketch)**.

---

## 1. Contracts

The text inside a clause's braces is an AnTT proposition. It never runs (`GUIDE.md`, "Contracts").

```rattle
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}
```

```antt
-- rattle/tests/programs/separate/a/specs/Lib.antt
from Prim.Native.Nat use ℕ
from native.Bool use ltb
from std.Bool use cond

abbrev pub larger : ℕ → ℕ → ℕ
larger x y = cond (ltb x y) y x
```

Clauses see **mathematical values**: a `u8` is a `ℕ`, a `Vec<T>` is a `List T`, a `&T` is `x.now`, and a `&mut T` is `x.old` (at the call) and `x.new` (when the borrow ends).

```rattle
pub fn push(&mut self, value: T)
    ensures { self.new ≡ self.old ++ [ value ] }
```

The guide gives the clause table below, and `rattle/docs/REFERENCE.md#each-clause` adds the rest.

| Syntax | Meaning |
| --- | --- |
| No contract | No UB, no IO except through arguments or statics; may panic or loop |
| `requires { P }` | Every verified caller proves `P`; no runtime check |
| `ensures name { Q }` | `Q` if it returns; named clauses become separately citable facts |
| `#[never_panics]` / `panics_only_if { P }` | No panic / panics only when `P` |
| `#[total]` / `total_if { P }` | No panic and terminates (if no thread is starved). Total code does no IO, since a syscall may block |
| `#[unconfined]` | May exit and do any IO, such as `println!` |
| `ghost limit: { ℕ }` | A parameter only clauses see ([type-system](type-system.md#4-ghost-code)) |
| `requires io`, `always io`, `ensures io` | Contracts over the log of system calls ([effects](effects.md#2-io-is-a-log-of-exchanges)) |
| `requires* { .. }`, `ensures* { .. }` | Separation-logic ownership of raw memory; proved by hand (§2) |
| `spec { λ run. limited_to .. }` | A limit on effects: panics, syscalls, spawns, mapping ([effects](effects.md#3-effect-limits)) |
| `canceled { .. }` | What holds if an `async fn`'s future is dropped early ([effects](effects.md#5-async-and-cancellation)) |

### Every clause is sugar for one `spec`

In the logic, a function's contract is "one `spec`, which is any predicate on its run. The other clauses are sugar for one" (`rattle/compiler/proving/statements/README.md`). `partial` and `total` triples take an *allows* predicate on operations, a precondition and a postcondition:

```rattle
fn divide(x: u8, y: u8) -> u8
    spec {
        λ run. total (λ _ _ _. no_effects) (λ _ _ y. 0 < y) run (λ _ x y result. result ≡ x / y)
            × partial (λ _ _ _. any_effects) (λ _ _ _. ⊤) run (λ _ _ y _. 0 < y)
    }
```

This reads: "if `0 < y`, it ends with no effects and returns `x / y`; on any call, if it returns, then `0 < y`." The desugaring:

| Written | Means |
| --- | --- |
| Nothing | `partial any_effects ⊤ run ⊤` |
| `requires { P }`, `ensures { Q }` | `partial any_effects P run Q` |
| `panics_only_if { K }` | `partial (panics_only_if K) P run Q` |
| `total_if { T }` | `total_if T (panics_only_if K) P run Q` |
| `ghost x: { X }` | `(x : X) → ..` around the whole spec |
| `requires io` / `always io` / `ensures io` | Starred clauses that own the log of system calls |

So `#[total]`, `panics_only_if`, `requires`/`ensures` and effect limits are all fragments of one predicate. A spec is a first-class AnTT term, so a spec can name the other clauses (`λ run. total_if … requires run ensures`) or bound effects (`spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }`). Impls can't restate a trait's clauses: "an impl adds only when it ends and what it does."

Because contracts sit in the function header, callers see only contracts and never bodies. "A proof sees its callees' contracts and never their bodies" (`rattle/logic/README.md`). That gives the modular early cutoff we want in [§9.3](../../design.md#93-caching-and-early-cutoff) ([tooling](tooling.md#early-cutoff)).

### Contracts can mislead

The threat model spends some 90 bullets on clauses that read one way and mean another, and they are accepted "with no warning". The first one bites everyone (`THREAT_MODEL_DETAILS.md#contracts-that-mislead`):

```rattle
// Looks like "result is Some(LIMIT)". Actually binds a fresh variable LIMIT: matches any Some.
ensures { elim result [ Some LIMIT ↦ ⊤ | None ↦ ⊥ ] }
// Correct:
ensures { result ≡ Some types.LIMIT }
```

Other traps: `-` on `ℕ` stops at 0, `n / 0 = 0`, `--` starts an AnTT comment, and equality is vacuous on `Cell`/`Mutex` contents. An impossible `requires` proves anything. The skill's advice: "break the body on purpose and check that the build refuses it."

---

## 2. Proofs and goal records

The compiler lowers each function to MIR, has the (untrusted) borrow checker pick a typing derivation, and turns that derivation into **named goals**. Ownership goals are discharged automatically. Goals about values are left to the author (`rattle/compiler/proving/derivation/README.md`). "Rules handle ownership, and authors handle values."

### A proof is a record

For `max`, the compiler generates a record type `needs.max-needs` with one field per goal. The proof fills it in (`tests/programs/separate/a/proofs/Lib.antt`):

```antt
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

use Rattle.a.crate.needs as needs
from std.Logic use inl, inr

pub max {𝓁} : needs.max-needs {𝓁}
max = record { returns = λ known. elim known.if-x-y.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
```

The documented forms (`derivation/README.md`):

```antt
pub f {𝓁} : f-needs {𝓁}                       -- all of f's goals
pub f-GOAL {𝓁} : f-GOAL-goal {𝓁}              -- one goal
pub f-by_hand : goals.f                        -- the whole contract, by hand
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
```

`known` holds the facts available at that program point: callees' `ensures`, which way each branch went, and `prove!` hints. Names are generated from the code's shape (`known.if-x-y`, `loop-i`, `lock-head`, `returns-in-None`, `in_bounds-a`, `push-ensures-value`), and "a constant goes by its value, so changing `LIMIT` in `y > LIMIT` renames `if-y-gt100`". The skill's first rule is "Never guess a name: copy it" from the build output. A **closure with no clauses gets an inferred contract** read off its body: its `pre` has one field per goal of its body, its `post` one case per return.

### Loop invariants go in `proofs/Invariants.antt`

```rattle
#[total]
fn count_above(readings: &[u32], limit: u32) -> usize
    ensures { result ≡ specs.above limit readings.now }
{
    let mut count = 0;
    for &x in readings {
        if x > limit { count += 1; }
    }
    count
}
```

```antt
-- rattle/docs/REFERENCE.md#a-loop
abbrev pub count_above {𝓁} : count_above-given {𝓁, _}
count_above = record {
  loop-x = λ now. (now.count + above now.limit now.x-iterator ≡ above now.limit now.readings.now)
                × (now.count + length now.x-iterator ≤ length now.readings.now);
}
```

`x-iterator` is "the list of what is left". A `while` in total code also needs `loop-i-measure = λ now. length now.items - now.i`. A recursive function needs `f-size`.

### A default tactic answers the rest

One line in `proofs/Lib.antt` runs a tactic on every goal that isn't answered by hand, with lemmas added to a ruleset:

```antt
pub ruleset default_tactic = (auto, append-nil, append_assoc)

pub find-returns-clause-miss {𝓁} : find-returns-clause-miss-goal {𝓁}
find-returns-clause-miss known _ i found = grind (elements, known.loop-i.invariant i)
```

Tactics do no induction. You prove the inductive fact about your spec as a lemma and add it to the ruleset:

```antt
pub below-append : (limit : ℕ) (xs ys : List ℕ) → below limit (xs ++ ys) ≡ below limit xs ++ below limit ys
below-append _ [] _ = refl
below-append limit (x ∷ xs) ys = grind (append_assoc, below-append limit xs ys)
```

`prove! { left + right < 256 };` in a body adds a shared intermediate goal. It is "a hint for the generated proof, and no part of any theorem."

### A full answer record: a loop that returns a borrow

This proof is from the proof generator's tests (`rattle/compiler/proving/proof-terms/tests/examples/lists`). It shows the whole surface: generated goal names, `known.*` facts, `.old`/`.new` of a `&mut` traced through a loop, and a measure. The enum `List` becomes an AnTT datatype the crate's specs import from `Rattle.lists.types` ([metaprogramming](metaprogramming.md#8-rattle-types-become-antt-data-types)).

```rattle
#[total]
pub fn last_mut(mut list: &mut List) -> &mut u8
    ensures found { result.old ≡ specs.last list.old }
    ensures updates { list.new ≡ specs.set_last list.old result.new }
{
    loop {                                      // loop-list-init
        match list {
            List::Last(item) => return item,    // returns-in-Last-clause-found and -updates
            List::Cons(_, rest) => list = rest, // loop-list-preserved and -smaller
        }
    }
}
```

```antt
-- proofs/Invariants.antt
last_mut = record {
  loop-list = λ now. record {
    found : last now.list.old ≡ last now.args.list.old;
    updates : (item : ℕ)
        → now.list.new ≡ set_last now.list.old item
        → now.args.list.new ≡ set_last now.args.list.old item;
  };
  loop-list-measure = λ now. count now.list;
}

-- proofs/Lib.antt (two of five fields)
last_mut = record {
  loop-list-init = λ _. record { found = refl; updates = λ _ is_set. is_set };
  returns-in-Last-clause-found = λ known.
      ap last (sym known.in-Last.is) ∙ known.loop-list.invariant.found;
  …
}
```

The invariant's `updates` field is the "prophecy without prophecies". A lent place's value is "whatever its reference ends with", so the loop states how the original borrow's final value follows from the current one's (`derivation/README.md`). Goal names come from the code's shape: "editing other statements renames a goal only if it changes the goal's arm or its loop's first exit … Writing `i < n` as `n > i` does rename `loop-i`."

### Raw pointers: separation logic by hand

Code that follows a raw pointer is proved in an Iris/RustBelt-style separation logic, by a script that steps through the MIR statement by statement (`rattle/docs/BY_HAND.md`):

```antt
main-by_hand G B x uses _ _ =
    implementing src.main [] (goal_contract main-contract none B x)
      (known_by G B.callees goals.main-uses uses) refl refl
      λ _ _ _ _ _. do
        _ ← reserving "byte" "storage" refl
        is_place ← learn [ "byte" ] (room_place _ _)
        storing "byte" refl itself
        addressing refl is_place
        …
        loading _ _ "byte" refl itself
        releasing "byte" "storage" refl (mono (points_room _ _ _) itself)
        returning refl
        leaving [] refl (Written.plain_result G (Ty.int u8) _ (Value.int u8 (pos 7)) λ _. refl)
```

The guide calls this "much more work". A labeled block (`'read: { … }`) can be proved by hand while the compiler proves the rest of the function.

#### Trade-offs

| For | Against |
| --- | --- |
| Goals are generated, named, typed records: proving is "like filling in a struct" | Generated names change when the code changes. `large.md` says to prove only once the design holds still |
| Ownership is automatic; authors only see value goals | The proof generator can fail ("no proof can be generated yet", about 200 documented forms) or produce a proof that doesn't check ("compiler bug: the proof generated .. doesn't check") |
| Invariants and hints live outside the code | The code and its loop invariants sit in different files, linked by generated names |

---

## 3. Who checks what

### Proving: untrusted generators, a proved checker

- **`borrowck`** (Polonius-style): "It isn't trusted: a mistake here costs a good program or a missing proof, never a false theorem."
- **`derivation`** picks a typing derivation from the borrow checker's answer "with no search".
- **`logic/checker`**, proved once, "accepts the derivation by computing, which settles ownership". Only value goals are left.
- **`proof-terms`** cuts proofs "at each join, at each loop's head, and after a few statements", so "No lemma grows with the function". It documents about 200 unsupported forms.
- **`statements`, `descriptions`, `drafts`** and parts of `prover` decide what a clause means. That code is trusted.
- **Linking**: "A goal lists what it uses", so "an edit elsewhere leaves its proof alone". The program's verdict links the crate theorems in layers.

The derivation is handed to AnTT **as data**, and a checker written and proved in AnTT runs it (`rattle/logic/checker/README.md`):

> "A generated proof gives this checker a derivation, as data. The checker tests that each rule applies, and reads off the goals that are left for the author. It is proved once, from the lemmas in `../typing`."

> "**The steps give the code.** `Lowering` turns them into MIR, which has to compute to the function's own. The checker never parses MIR."

This is **proof by reflection at the scale of a whole function**: the derivation is reified, a decision procedure runs on it by evaluation, and one soundness theorem covers every run.

| Stage | Trusted? |
| --- | --- |
| Borrow checker picks a derivation | No |
| Proof-term generator writes it as data | No |
| `logic/checker` runs it in AnTT | Its soundness is proved once |
| Lowering the derivation's steps must compute to the function's own MIR | Checked by evaluation |

### The adversary

The threat model makes the crate's `src/` / `specs/` / `proofs/` split ([tooling](tooling.md#1-crate-layout)) a security boundary. The adversary is "the author of `proofs/`, who may be wrong, lazy or looking for a shortcut". So a proof can't use a hole or declare an axiom, and no spec or exported clause may name anything in `proofs/` (`rattle/docs/THREAT_MODEL_DETAILS.md#the-adversary`). Verdicts print every axiom.

---

## 4. AnTT, the proof assistant

AnTT ("ant") is "a proof assistant for predicative Cartesian cubical type theory: cooltt's cofibrations and extension types, V types, and Cavallo and Harper's indexed higher inductive types, under a small Agda with Rust's modules and tactics as terms" (`antt/docs/overview.md`). It is a Rust library, and Rattle links it.

### What it looks like

From the AnTT skill's worked file (`skills/antt/SKILL.md`):

```antt
data Tree {ℓ} (A : Type ℓ) : Type ℓ where
  leaf : Tree A
  node : Tree A → A → Tree A → Tree A

mirror {ℓ} : {A : Type ℓ} → Tree A → Tree A
mirror leaf = leaf
mirror (node l x r) = node (mirror r) x (mirror l)

-- Induction is recursion. `unfolding` opens definitions, also those of this file.
mirror-mirror {ℓ} : {A : Type ℓ} (t : Tree A) → mirror (mirror t) ≡ t
unfolding mirror
mirror-mirror leaf = refl
mirror-mirror (node l x r) = rw (mirror-mirror l, mirror-mirror r) refl

record Span : Type 0 where
  lo : ℕ
  hi : ℕ
  ordered : lo ≤ hi

widen : Span → Span
widen s = record s { hi = s.hi + 1; ordered = omega s.ordered }
```

A higher inductive type with a path constructor (`antt/README.md`):

```antt
data Bag : Type 0 where
  [] : Bag
  ◌∷◌ : ℕ → Bag → Bag
  swap : (x y : ℕ) (xs : Bag) → x ∷ y ∷ xs ≡ y ∷ x ∷ xs

sum : Bag → ℕ
sum [] = zero
sum (x ∷ xs) = x + sum xs
sum (swap x y xs i) = add_left_comm x y (sum xs) i
```

### Design choices

| Choice | AnTT | Lean 4 ([overview](../lean4/overview.md)) |
| --- | --- | --- |
| Equality | Path types over an interval `𝕀`; `fun_ext` and univalence compute | `Eq` + `propext`, `funext` via quotients |
| Propositions | No `Prop`; a proposition is `IsProp A`. One exception: η at an empty type makes any two proofs of `⊥` or of `¬ A` definitionally equal | Impredicative, proof-irrelevant `Prop` |
| Universes | Predicative, non-cumulative `Type ℓ` | Cumulative-ish via `ULift`, impredicative `Prop` |
| Quotients | Higher inductive types | `Quot` primitive |
| Tactics | **Terms** (`omega`, `grind`, `rw (a, b) t`), no mutable goal state, no scripts | `by` blocks over a goal state |
| Opacity | Definitions shut by default; `unfolding f`, `abbrev`, `unfoldable` (Gratzer et al.'s *controlled unfolding*) | Reducible by default; `@[irreducible]` is an elaborator hint |
| Recursion | Structural, including course-of-values (a derived `Below`) and descent on several arguments; `mutual` by tupling; otherwise `WellFounded.fix` / fuel | `termination_by`, `partial_fixpoint` |
| Classical axioms | Opt-in per project (`lem`, `ac`), listed in every verdict | `Classical.choice` is ambient; `#print axioms` |
| Inference | Miller patterns with pruning and record η, "the most general solution or none". No defaults, no inversion, no level cumulativity | Full higher-order unification heuristics |
| Instances | "the one fit in scope: no priorities, no backtracking"; two fits that aren't equal are refused | Priorities, default instances, backtracking |
| Missing by design | `Prop`, K/UIP, cumulativity, coercions, macros, reflection, `with`, copatterns, tactic scripts, `deriving` ([metaprogramming](metaprogramming.md#10-absent-by-design-macros-reflection-deriving)) | — |
| Missing, with a way round | Coinduction (M-types), nested types (a `mutual` copy), induction-induction/recursion | — |

The README states the agent-first stance: "AnTT is designed for large-scale verification projects consisting primarily of agent-authored code … we favor more predictable algorithms at the cost that the user must sometimes provide additional annotations."

### The elaborator: seven principles for predictable automation

The elaborator spec (`antt/docs/elaborator/`, ~120 pages) opens with the principles that make AnTT predictable for agents (`elaborator/README.md` §0):

> 1. **Forced solutions only.** A blank is solved when the constraints leave one candidate; nothing is chosen, defaulted, or put off past the declaration's end; unfolding changes cost, not answers … 6. **Wait, never retry**: a rule that lacks a type waits before it works, and no check is tried again

The others: what determines an implicit argument is found at the declaration, an instance is the one fit in scope, the report is the interface, cubical structure is never inferred, and nothing is evaluated before its check has held. "One law governs this chapter: **each step takes the most general solution or none**" (`s5-metavariables.md`). Determinism is a stated requirement: the same bytes and binary give the same kernel terms and the same report bytes (`s1-pipeline.md` §1.5).

What follows from that:

- **One run decides.** If the run fails, the group is run a second time "for words", a richer pass that never admits anything and only improves the message.
- **No guessed parses.** "Determinism is the point of this elaborator. The cost is the restrictions below, each producing a specific error rather than a surprising parse." Mixfix uses total numeric precedence and "a missing fixity line never chooses a reading" (`s2`).
- **One namespace.** "one name, one meaning" per module; only constructors overload. A failed group is entered as unadmitted, so dependents report `DependsOnUnadmitted` instead of cascading.
- **Habits table.** `habits.rs` maps spellings from other languages (`->`, `def`, `:=`, `n@(suc m)`) to AnTT. "A hint is a true sentence about AnTT whatever the author meant, and it is only ever added to a refusal."
- **Unfolding help.** When a refusal is stuck on sealed definitions, the session reruns with longer `unfolding` lines (up to 16 tries) and reports the line that worked. The verdict is still that of the text as written.

**Pattern matching** compiles to kernel eliminators through Cockx-style unification steps (`elaborator/matches/`). There is no K and no shortcut such as small inversion, because "no 'no' that an instance could turn ever picks a road." Two clauses become an eliminator plus `J` (`matches/s09.md`):

```antt
keep A n b v = (elim v as (λ y x′. Id ℕ y n → Fin n)
  [ nil        ↦ λ q. J ℕ zero    (λ n′ q′. (b′ : Fin n′) → Fin n′) (λ b′. b′) n q b
  | cons m a t ↦ λ q. J ℕ (suc m) (λ n′ q′. (b′ : Fin n′) (a′ : A) (t′ : Vec A m) → Fin n′) (λ b′ a′ t′. b′) n q b a t ]) refl
```

- **Coverage.** A missing case is refused, and the refusal lists every uncovered case as a clause to paste. Empty cases need an explicit `elim i [ ]`.
- **Termination** is structural by construction.
- **Sealed decision code.** The deciding code is a Rust crate generic over a `Sem` trait whose values have no `Eq`, so "a step whose premise was not asked does not compile" (`s19`).
- **Cost of uniformity.** One compiled form for every indexed split makes computing through `subst`/`coe` costly. Some proofs that `refl` used to finish now hit the step limit (`matches/s10.md`).

**Errors are data.** `antt report` writes one JSON document per run. It holds goals with context and boundary, obligations with a `decided_by` edit (`map {B = ▢}`), and a `trust` object. About 870 coded findings never get renamed, and `finding` is kept separate from `advice` so a host language like Rattle can drop AnTT's advice. A house rule: the first 200 bytes of a message hold its kind, where the two sides differ, and what to write, because "authors often cut AnTT's lines at some 250 characters". Displayed terms are built to paste back, and a test tool (`antt/tools/paste-back`) checks exactly that over ~656k rows: "AnTT's user is an agent, which pastes what a goal or a refusal shows back into its text. A print that can't be read back is bad."

### Tactics are terms

| Goal | Call |
| --- | --- |
| Linear arithmetic over native ℕ | `omega` |
| Equations + arithmetic + case splits + lemmas | `grind (lemmas)` |
| Branchy code over `Bool`/enums/`Option` | `grind_qf` |
| Congruence closure | `cc` |
| Rewriting | `rw (a, ← b) t`, `simp L t` |
| Backward lemma search | `search L` |
| h-levels (`IsProp`, `IsSet`) | `hlevel` |

A tactic call "gives an ordinary term, which the kernel checks. It depends on its goal, its context and what it lists, takes no names from a type's binders, and keeps no state" (`s4` §4.13). Calls are checking-only: a call waits until its goal has no open metavariable, and it never solves the author's metavariables. Each call has its own 10M-step budget (`steps n` raises it to 32M), separate from the 50M per-declaration limit. `rw` emits a `coe` along a found motive. `omega` reads up to 64 atoms of in-scope hypotheses first, multiplies products out, and on failure prints values of the atoms that break the goal. `grind` is congruence closure plus `omega` plus case splits (Nelson–Oppen), and does no induction. How tactics are implemented (elaborator code, host plug-ins) is on [metaprogramming](metaprogramming.md#11-tactics-are-elaborator-code-called-as-terms).

Determinism has one admitted hole. At goals that are data, `search`/`grind` choose a value: "`(i : ℕ) → i ≤ search i` is admitted as `i ≤ i`" (`primer-pitfalls.md`). That is open class C116 in the soundness record, so the docs advise keeping tactic calls out of statements.

`ring`/`linarith`/`field` are solvers written in AnTT (`lib/solver`), called by reflection as `ring (reify atoms) tt` ([metaprogramming](metaprogramming.md#12-proof-by-reflection-reify-and-verified-solvers)). Their searches (Simplex, Gröbner) are unproved and a proved test checks what they find. There is no `exact?` and no `antt search`; the skill says to use ripgrep.

### Opacity is sealing

Every definition is abstract unless marked (`primer.md` §4.11):

```antt
twice : ℕ → ℕ
twice n = n + n

twice-zero : twice zero ≡ zero
unfolding twice
twice-zero = refl
```

In the kernel, an abstract `f` is three items: a proposition symbol, the body, and a sealed constant (`antt/docs/kernel/sealed.md`, after Gratzer–Sterling–Angiuli–Coquand–Birkedal):

```
symbol υf
δf : ℕ → ℕ
δf = λ n. M
sealed f : Sub (ℕ → ℕ) [Υ υf ↦ δf]
```

So an edit to `f`'s clauses rechecks only `f` and declarations that unfold it. Native `+` is bound to sealed constants too, so `x + 1 ≡ suc x` "takes a lemma". There is a cost cliff. When two definitions meet, AnTT unfolds the one higher in the import graph, and the same proof took 50,814 steps in a library named `toys` and 82 in one named `alpha` (`slow-checks/5-order.md`).

### Native extensions

A native extension gives one data type a Rust representation and Rust implementations of its operations. Big naturals (`nat`), characters (`char`) and strings (`string`) are the built-in ones, each paired with an AnTT module that says what each operation means. "The kernel calls the Rust and takes its answer. **It never compares that answer with the module's definition.** That is the trust" (`antt/docs/native-extensions.md`). This is how terms compute fast enough for step-limited checks, and it is a trust boundary every verdict carries. A wrong value proves ⊥; this was demonstrated. A run with an extension enabled is never "clean". The proved kernel does check each operation's laws where it is bound.

---

## 5. The kernel

### Size

It is not small. The overview counts code lines (comments and tests excluded) as of 2026-12-16:

| Component | Lines | Trusted? |
| --- | --- | --- |
| Main kernel `kernels/judge` (incl. bytecode compiler + interpreter) | 17,238 + 8,233 wire | Yes |
| Proved kernel `kernels/proved` | 16,574 | Its Lean proof's *statement* is trusted. The proof is unpublished |
| Cache + reader | 18,601 + 5,453 | Yes, with the cache on (the default) |
| Elaborator ("this text means this term") | 410,123 | Not for typing. Trusted "that a statement means what its text says, that the cache is told all that a group read, and that no text ends the process" (`elaborator/crates.md`) |
| All of AnTT | 501,743 | — |

The overview compares this with Lean's kernel at 5,850 lines (20,000 with its runtime).

### The proved kernel

The **proved kernel** is translated from Rust to Lean with Charon/Aeneas. A Lean theorem (unpublished) says that its accepted, axiom-free definitions have a model, so none proves ⊥. That theorem covers looser rules than AnTT's own (cumulative universes, dropped annotations, seals as their definitions, injectivity of most formers as a rule), "so the consistency of `theory.md` doesn't follow" (`antt/docs/kernel/proved.md`). It gives no model under `lem`/`ac`, so it doesn't cover Mathlib, GRH, or any crate that opts into axioms. It says nothing of the main kernel or of sealing. The proved kernel is written in deliberately restricted Rust so the translation stays tractable: `while` loops, no closures, iterators, traits, `Option` or `?`.

### The theory

It is a predicative Cartesian cubical type theory written against Sterling's thesis, with 25 numbered departures (`kernel/theory.md`). The ones that matter most:

- n-ary extension types replace `PathP`.
- V types plus formal composites replace Glue.
- Cofibration variables are allowed, and contexts split disjunctions eagerly.
- No cumulativity.
- Data follows Cavallo–Harper's schema, with HIT boundaries any agreeing faces.
- η at empty types.

Section 11 is blunt: "No published theorem says that this text is consistent." Agents proved transcriptions of most rules consistent in Agda and Lean. Those proofs are unpublished and leave out records, general data and sealing.

### What the kernel doesn't check, and why that's safe

There is no `fix` at all: a body is checked with its own name out of scope, so there is no termination to check. Strict positivity is grammatical: field types are checked where "the sorts do not exist", and the elaborator rejects non-positive declarations first. Coverage holds by construction of eliminators. A match-compiler bug can produce a wrong function, never a partial one: "never ⊥; and the last case is cheap to exclude: after lowering, the elaborator asks `conv` to confirm each written clause" (`kernel/lowering-contract.md`).

### Wire and export formats

The elaborator sends one LEB128 byte frame per item. Terms are DAGs with de Bruijn indices. Answers are yes, no (with an error kind only: "Where and why are the caller's to find"), or a limit. Each answer lists the *reads* it depended on, which drive the cache (`kernel/wire.md`). A separate export format (`export-format.md`) is designed for small outside checkers: per-item SHA-256, back-references, no binder names. Univalence use shows up as specific tags. In one math library 2 of 45,809 items hold V and 7,832 reach it.

The main kernel's trusted code includes about 60 performance "devices" (hash-consing, a bytecode compiler, remembered calls). A `plain-way` build turns them off, and verdicts must not change (`kernel/judge.md`).

---

## 6. An unusually honest soundness record

`antt/docs/soundness-record.md` logs every "wrong yes" found by AI red-teaming since Aug 31, 2026: **591** in total, of which **31** checked a false statement. Four were closed proofs of ⊥ in the main kernel (two from 32-bit counters wrapping at tens of GiB), and 21 came through the cache. The overview summarizes: "AnTT is three months old, both kernels and the elaborator's core are days old … it was written and attacked by one family of models, and no outside person has audited it; the cache is its weakest part." Stale caches have accepted false statements. Custom axioms with inferred parts can mean different things across builds ("We have used a contrived axiom like this to verify a false contract, including under Bazel").

The recommended verdict of record: an empty cache, then `antt-core --show NAME`, which rechecks with the proved kernel and prints the elaborated statement for a human to compare. Its theorem covers only axiom-free items. Cached items are otherwise "admitted on trust, untyped": "there is no state in which a check uses the cache and has the kernel check every cached item again" (`packaging.md`). The cache key is a SHA-256 of the scope-checked group, its source and the options. It is validated by a Shake-style trace of interface hashes for what the group mentions, plus body hashes only for what it unfolded.

The rest of the tooling attacks the elaborator, because "No second program checks which statement a text means":

- `statement-faults` and `match-faults` plant faults and record who catches them.
- `match-laws` tests that admission is stable under conversion and substitution.
- `second-reading` flips accidents of reading (node numbering, case order) and requires the two readings to convert.
- `limit-ladder` enforces the exit-status contract (0 admitted, 1 refused, 3 limit), so a correct text never exits 1 under a smaller limit.

Each tool has a built-in control that must "bite" (`antt/tools/*/README.md`).

---

## 7. Scale: Mathlib and GRH

Figures from `antt/mathlib/DETAILS.md`, on 16 cores (`antt/README.md` calls the ~6 min cold check "preliminary"):

| Target | Declarations | Time | Memory |
| --- | --- | --- | --- |
| `library` (translated Mathlib, checked) | 401,565 in 11,162 modules | 6 min | 13 GiB |
| `mathlib` (translate and check) | 532,624 | 12 min | 25 GiB |
| `grh` | 194,674 (1.4 GB of terms) | 10 min | 26 GiB |

The library has all but 88 of 230,940 theorems. GRH is an existing Lean proof for Dirichlet L-functions ("The proof is Levent Alpöge's, with Claude", not peer-reviewed). Its statement is restated in about 50 lines over AnTT's own reals, "names nothing that was translated", and rests on `lem` plus `eps`, one choice function per level.

The translation is not a faithful copy of Lean (`mathlib/TRUST.md`):

- Lean's `Prop` becomes Ω, a type of truth values that `lem` makes cover all propositions.
- Every Lean type carries a code into iterative sets, so any two empty types are equal in `U`.
- `Prod`/`PProd`/`PSigma`/`Subtype` collapse to one Σ.
- 146 definitions have other bodies.
- Statement fidelity is checked by comparing 562,741 texts, "a test by a translator that nothing has checked, not a proof."

The translator replays Lean's kernel (adapted from lean4lean) to record what AnTT must unfold. It is untrusted: "a fault makes AnTT refuse."

Smaller benchmarks (`antt/bench/README.md`, preliminary):

| Case | AnTT | smalltt | Agda | Lean |
| --- | --- | --- | --- | --- |
| ForceTree 23 | 2.0 s, 0.8 GB | 11 s, 10 GB | 19 s | 101 s, 15 GB |
| stlc_lessimpl, 10k lines | 0.73 s | 0.63 s | 40 s | 22 s |

Parallel checking promises the same verdicts, steps, messages and cache bytes at any `-j`, which is tested at 1, 4, 16 and 64 jobs (`parallelism.md`). Rattle's logic checks in "24 s for 36" CPU seconds at 8 jobs.

---

## 8. The trusted computing base

From `rattle/docs/THREAT_MODEL.md` and `THREAT_MODEL_DETAILS.md#what-is-trusted`:

| Part | What a bug there could do | Status |
| --- | --- | --- |
| AnTT kernel, elaborator, cache | Accept a false proof or prove another statement | Trusted. "No person has read the kernel line by line" |
| Front end (parse, macros, typeck, lowering to MIR, dialect desugaring) | "Prove a different program" | Trusted. Proven memory-safe, not correct. Parser proved against `specs/Grammar.antt`, but the grammar is a trusted spec |
| How a contract is read into a statement | Prove a different statement | Trusted |
| MIR semantics, program-logic definitions, theorem statements | Make a theorem mean less | Trusted definitions |
| `core`/`alloc`/`std` contracts | Heap overflow, UAF, double free | Trusted |
| x86 + Linux model (A1–A49, L1–L21, U1–U13) | Executable doesn't match MIR on real hardware | Tested (Lean twin only), not proved; one-sided ([runtime](runtime.md#5-the-x86--linux-model)) |
| MIR interpreter | Wrong constant values | Trusted: "The compiler trusts it to compute constants". Proved safe, not proved to agree with the semantics |
| `elaborate` (drops, drop flags, desugaring) | Prove a different program | Trusted; `known` retests its output once |
| `rattle` binary itself (statically links AnTT + musl, built without checking proofs) | Pass any proof, its own included | Trusted. `bootstrap/recheck` rechecks with AnTT alone, but only programs with no async, `asm fn` or foreign code (~35 min, 33 GB on 16 cores), and "That doesn't cover stages 2 to 5" |
| Reference front end (stage 1, written in AnTT, ~25 known mistranslations) | A wrong first compiler | Trusted; its MIR is assumed never to fault |
| Bazel, rules, caches, SHA-256 | Stale proof, wrong syscall table | Trusted |
| Foreign functions' contracts | One false axiom voids everything, memory safety included | Axioms, printed in the verdict |
| Borrow checker, proof generator | — | **Not trusted** (checked by AnTT) |

The compiler is self-hosting and bootstraps from AnTT. Stage 1 is an AnTT program (reference front end + proved backend) that compiles the real compiler, and stages 4 and 5 must match byte for byte (`rattle/bootstrap/README.md`). The compiler's own crates have contracts. `rattle`'s verdict "lists those functions' contracts as about 140 axioms" because it calls AnTT as foreign code. A smaller compiler, `cli/verified`, has no prover and gets a full verdict for its MIR → executable step.

How each layer was tested (`THREAT_MODEL_DETAILS.md#how-it-has-been-tested`):

| Layer | Test |
| --- | --- |
| Front end | Compared with an independent compiler on ~26,000 generated programs and 14,000 inference tests; dozens of bugs, including miscompilations |
| Trait solver | ~420 adversarial programs, then a later audit found unsound programs that compile |
| Backend | Fuzzed against the MIR interpreter; agents compared unoptimized, fueled and O3 runs; no divergence for defined programs |
| Prover | ~230 adversarial programs, then over a thousand false claims; no wrong verdict for source that means what it reads as |
| AnTT's kernel | "attacked … for one morning" by Rattle's team; it changed again after that reading |

**Known front-end bugs** are listed by the dozen: "a call can pick another method", derives that clone in place of a reference, closure capture order, and more. "These programs can still be verified, since the proof describes the MIR that the front end produced rather than the source as you read it." An AI audit "found no miscompilations in the verified backend … but it found dozens of bugs in the front end, foreign code support and contracts."

**Libraries.** A library that builds can still have a false contract. "Only rely on its contracts from a verified program", whose link checks more.

---

## 9. Untrusted search, proved check

Almost every search in the system is untrusted, and a proved or kernel-checked check accepts its answer. This certificate pattern is how a ~1M-line compiler keeps a narrow trusted base.

| Search (untrusted) | Check | Where |
| --- | --- | --- |
| Borrow checker, derivation, proof generator | `logic/checker` runs the derivation; AnTT checks the proof | §3 |
| Register allocation | `check_alloc`, after Rideau–Leroy | [runtime](runtime.md#backend-search-then-a-proved-check) |
| O3 passes ("a search proposes new code, and a check runs old and new") | Proved checks | [runtime](runtime.md#backend-search-then-a-proved-check) |
| Hints, plans, object files | The last build step recomputes the MIR and compares | [runtime](runtime.md#backend-search-then-a-proved-check) |
| `ring`/`linarith` searches (Simplex, Gröbner) | A proved test checks `found` | [metaprogramming](metaprogramming.md#12-proof-by-reflection-reify-and-verified-solvers) |
| Lean → AnTT translator | AnTT refuses on a fault | §7 |
| User heuristics (zlib's compressor) | A checked constructor (`Blocks::repeat`) | [tooling](tooling.md#demos-plain-then-fast-same-contract) |

---

## What we take

- **Treat the proof author as the adversary.** Proofs can't add axioms or holes, specs can't import proofs, and verdicts print every axiom. This is the operational form of our honest verdicts ([§9.2](../../design.md#92-trust)) for an AI-authored codebase.
- **Compiler-generated, named, typed goals as records**, with `known.*` facts per program point and a crate-level default tactic. That is how laws should surface when automation leaves something open ([§9.1](../../design.md#91-laws)).
- **Keep elaborators and checkers out of the TCB by emitting certificates.** Rattle's borrow checker and proof generator are untrusted. Our symbolic engine, refinement checker and IAM inference could emit kernel-checkable evidence the same way.
- **Controlled unfolding, opaque by default.** Good for caching and early cutoff ([§9.3](../../design.md#93-caching-and-early-cutoff)), and good for predictable automation.
- **A refuted-misreading list as documentation.** Rattle's "contracts that mislead" catalogue argues for a contract language whose patterns can't silently bind (constructor-vs-variable ambiguity), and whose arithmetic doesn't truncate.
- **Untrusted search, proved check, everywhere.** Optimizer passes, register allocation, solvers, build hints and the borrow checker all propose, and a proved check or the kernel disposes. Our explicit-state search, SMT calls and IAM inference can follow the same rule ([§10](../../design.md#10-verification-engines)). Heuristics in user code can too: zlib's "A poor heuristic can then produce a larger stream, but never a wrong one" is a domain-model pattern (route all output through a checked constructor).
- **Forced solutions only, and determinism as a tested contract.** The same input gives the same terms and report bytes at any thread count. Elaboration never defaults or guesses, and a second run exists only "for words". This is what our TS-grade inference must not give up ([§6.3](../../design.md#63-inference)): predictability for agents over convenience.
- **The report is the interface.** Stable error codes, `finding` separate from `advice`, a `decided_by` edit for each obligation, printed terms that paste back (and a tool that tests that they do), and the first 200 bytes saying what to write.

## What we leave

- **Cubical type theory as the kernel.** Univalence and HITs buy little for infrastructure and domain models. Lean-style `Prop` with proof irrelevance and quotients (or canonical representatives) fits our erasure story better ([open question 7](../../design.md#open-question-7-quotients-and-canonical-forms)). AnTT's 17k-line kernel is not "small".
- **No SMT.** Rattle bets everything on tactic terms. Our refinement-heavy surface needs SMT discharge, with trust recorded ([open question 4](../../design.md#open-question-4-smt-trust)).
- **A main kernel with ~60 performance devices in the trusted code**, and a large cache admitted on trust. More than half of AnTT's known false statements came through the cache. We should keep the cache outside the trust boundary, or recheck cached items.

## Questions for us

- **SMT or tactic terms?** Rattle shows that tactic-only automation (`grind`, `omega`, rulesets) plus generated goals can carry zlib and a ray tracer, with no SMT in the TCB. Does that weaken the case for trusting SMT, or for reconstructing SMT proofs ([open question 4](../../design.md#open-question-4-smt-trust))?
- **Tactics that choose data.** AnTT's one admitted determinism hole is tactics that pick a value at a data-typed goal (`search i` admitted as `i`). If our laws are discharged by SMT or tactics, should they be banned from statements and types, and only allowed in proofs ([§9.1](../../design.md#91-laws))?
- **One elaborated form for every indexed match.** AnTT refuses short forms so that verdicts are stable under substitution, and pays in step limits. Does our refinement-and-SMT surface need the same stability law, and at what cost?

## Sources

- `rattle/docs/GUIDE.md` ("Contracts"), `REFERENCE.md` (`#each-clause`, `#a-loop`), `BY_HAND.md`, `THREAT_MODEL.md`, `THREAT_MODEL_DETAILS.md` (`#the-adversary`, `#contracts-that-mislead`, `#what-is-trusted`, `#how-it-has-been-tested`)
- `rattle/compiler/proving/statements/README.md`, `derivation/README.md`, `proof-terms/README.md` and `proof-terms/tests/examples/lists/**`; `rattle/logic/README.md`, `rattle/logic/checker/README.md`; `rattle/bootstrap/README.md`
- `tests/programs/separate/a` (`max`), `skills/rattle/SKILL.md`
- `antt/README.md`, `antt/docs/overview.md`, `primer.md`, `primer-pitfalls.md`, `native-extensions.md`, `packaging.md`, `parallelism.md`, `soundness-record.md`, `slow-checks/5-order.md`; `antt/docs/elaborator/**` (`README.md` §0, `s1`, `s2`, `s4`, `s5`, `matches/s09`, `s10`, `s19`, `crates.md`); `antt/docs/kernel/**` (`sealed.md`, `proved.md`, `theory.md`, `wire.md`, `judge.md`, `lowering-contract.md`), `export-format.md`; `antt/mathlib/DETAILS.md`, `TRUST.md`; `antt/bench/README.md`; `antt/tools/*/README.md`; `skills/antt/SKILL.md`
- The `antt/docs/**` and `antt/mathlib/**` reading was done by reading agents; see coverage notes in [overview](assessment.md#sources)
