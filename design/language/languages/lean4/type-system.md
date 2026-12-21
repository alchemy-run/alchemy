# Lean 4: type system

Data, the logic, termination and type classes. Back to [overview](overview.md). Type-level functions, literal types and structure η are on [metaprogramming](metaprogramming.md); `decide`, axioms-as-trust and tactics on [verification](verification.md). Snippets are copied from the sources unless marked **(sketch)**.

---

## 1. Data

### Inductive types

Every type except universes, Π-types and `Quot` is an inductive type. The kernel generates a recursor for each, and checks strict positivity.

```lean
inductive BoolExpr where
  | var (name : String)
  | val (b : Bool)
  | or  (p q : BoolExpr)
  | not (p : BoolExpr)

inductive Tree (α : Type u) where          -- nested: compiled to a mutual inductive
  | mk : α → List (Tree α) → Tree α

inductive MyType : Type where
  | ctor : (MyType → Int) → MyType
-- (kernel) arg #1 of 'MyType.ctor' has a non positive occurrence
```

Mutual and nested inductives are translated to plain ones by the kernel. Induction-recursion and induction-induction are not supported.

### Structures and `extends`

A `structure` is a one-constructor, non-indexed inductive with generated projections, record syntax and functional update. Inheritance is composition plus field copying, linearized C3-style; there is no subtyping.

```lean
structure Point (α : Type u) where
  mk ::
  x : α
  y : α

def zeroX (p : Point Float) : Point Float := { p with x := 0 }

structure RedGreenPoint (α : Type u) extends Point α, RGBValue where
  no_blue : blue = 0
```

### Indexed families: `Vect` and `Fin`

Parameters (before the colon) are uniform; indices (after it) vary per constructor. Matching on an indexed family refines the index, so impossible cases need no arm.

```lean
inductive Vect (α : Type u) : Nat → Type u where
  | nil  : Vect α 0
  | cons : α → Vect α n → Vect α (n + 1)

def Vect.zip : Vect α n → Vect β n → Vect (α × β) n
  | .nil, .nil => .nil
  | .cons x xs, .cons y ys => .cons (x, y) (zip xs ys)   -- mismatched arms are rejected as impossible

structure Fin (n : Nat) where
  val  : Nat
  isLt : LT.lt val n
```

The standard library's `Vector α n` is an `Array` plus a size proof, not an indexed family. FPIL's advice: idiomatic Lean prefers subtypes plus propositions to indexed families, because `Vector α (l₁ + l₂ + l₃)` is not definitionally `Vector α (l₁ + (l₂ + l₃))` and the fix is a cast (`Nat.add_assoc _ _ _ ▸ xs`) or `HEq`.

### Subtypes are refinement types

`{ x : α // p x }` is a structure of a value and a proof. It is represented exactly like `α` at run time, and two elements are definitionally equal when their values are (proof irrelevance plus η).

```lean
def NonEmptyString := { x : String // x ≠ "" }
def nine : { n : Nat // n % 3 = 0 } := ⟨9, by rfl⟩

def FastPos := { x : Nat // x > 0 }     -- keeps Nat's unboxed representation
```

### Pattern matching

Definitions can match directly; numeric patterns use `n + 1`; `nomatch` handles empty types; `match h : e` names the equation.

```lean
def drop : Nat → List α → List α
  | Nat.zero, xs => xs
  | _, [] => []
  | Nat.succ n, x :: xs => drop n xs

def Weekday.isWeekend : Weekday → Bool
  | .saturday | .sunday => true
  | _ => false

def inverse {f : α → β} : (b : β) → ImageOf f b → α
  | .(f a), imf a => a                    -- inaccessible pattern
```

The equation compiler is untrusted: it emits `match_n` auxiliaries over `casesOn`/`brecOn`, which the kernel re-checks. Matches on indexed families elaborate to large terms (`noConfusion`, `Eq.ndrec`, `HEq`).

#### Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Inductive families in the kernel | Precise types, coverage by indices | Index arithmetic needs casts; type-level functions leak their implementation |
| Subtypes as the everyday refinement | Zero runtime cost, proof erased | Every producer must supply a proof by hand or tactic |
| Nominal structures, no subtyping | Simple kernel | Upcasts are explicit `toParent` projections |

---

## 2. The logic

### `Prop`, `Type` and universes

`Prop = Sort 0`, `Type u = Sort (u+1)`. Universes are not cumulative. `imax` is the one rule that makes `Prop` impredicative.

```
Level ::= 0 | 1 | 2 | ... | u, v | Level + n | max Level Level | imax Level Level
-- (x : A) → B : Sort (imax u v),  imax u 0 = 0,  otherwise max u v
```

```lean
example : Sort 5 := Sort 4                                  -- ok
example : Prop := ∀ (P : Prop) (p1 p2 : P), p1 = p2         -- impredicative: still a Prop
def map.{u, v} {α : Type u} {β : Type v} (f : α → β) : List.{u} α → List.{v} β := ...
```

Without cumulativity, `ULift`/`PLift` move values between levels, and a parallel family `PSum`, `PProd`, `PSigma`, `PUnit` exists because unification cannot solve `max 1 u v = ?u + 1`.

### Proof irrelevance and erasure

Any two proofs of the same proposition are definitionally equal, so uniqueness of identity proofs and axiom K hold by `rfl`. To keep that sound, proofs cannot decide data: a `Prop` inductive eliminates into `Type` only if it is empty, has structure η, or is K-like (`Eq`, `And`, `False`).

```lean
theorem Eq.unique {α : Sort u} (x y : α) (p1 p2 : x = y) : p1 = p2 := rfl

def getWitness : (∃ x, p x) → α := fun ⟨x, _⟩ => x
-- error (propRecLargeElim): recursor 'Exists.casesOn' can only eliminate into Prop
```

This is what lets the compiler erase every proof and type: proofs become `lean_box(0)` (see [runtime](runtime.md)).

### Definitional equality

β, δ, ι, ζ, η for functions and single-constructor structures, proof irrelevance and quotient reduction. The manual says plainly that the algorithmic relation "is reflexive and symmetric, but not transitive", that the theory lacks subject reduction and that checking may not terminate, while soundness is unaffected. Function extensionality is a theorem, not a conversion rule. (Structure η in detail, and how transparency levels change what reduces: [metaprogramming](metaprogramming.md).)

```lean
def LengthList (α : Type u) : Nat → Type u
  | 0 => PUnit
  | n + 1 => α × LengthList α n          -- types computed by functions
```

### Quotients

`Quot`, `Quot.mk`, `Quot.lift`, `Quot.ind` are kernel primitives with a definitional computation rule; only `Quot.sound` is an axiom. `funext` is proved from it.

```lean
axiom Quot.sound : ∀ {α : Type u} {r : α → α → Prop} {a b : α},
  r a b → Quot.mk r a = Quot.mk r b
example : Quot.lift f ok (Quot.mk r x) = f x := rfl
```

The manual recommends a canonical representative when one exists: no respect proofs, normalized computation, and it works under nested inductives, where `Quot` is rejected.

```lean
structure Z where          -- integers as canonical pairs, instead of Quot over (Nat × Nat)
  a : Nat
  b : Nat
  canonical : a = 0 ∨ b = 0
```

`Int` itself is `ofNat n | negSucc n`, not a quotient, "unlike a pair of a sign and a Nat, there is a unique representation for 0". `Std.HashMap`/`TreeMap` are data plus a well-formedness proof; `ExtHashMap` makes map equality extensional at the cost of free iteration.

### Axioms

Three standard axioms (`propext`, `Classical.choice`, `Quot.sound`). `sorry` is the axiom `sorryAx`; each native computation adds a dedicated axiom. `#print axioms` gives the transitive set ([verification](verification.md#axioms-are-tracked)).

```lean
axiom Nat.otherZero : Nat
def f : Nat := Nat.otherZero
-- `Nat.otherZero` not supported by code generator; consider marking definition as `noncomputable`
```

Prop-valued axioms never block compilation (proofs are erased); data-valued ones (`choice`) require `noncomputable`.

#### Trade-offs

Impredicative, proof-irrelevant `Prop` makes erasure sound and proofs cheap, but forbids extracting witnesses from `∃`/`∨`; data must go through `Subtype`/`Sigma`. Casts via `propext`/`funext` leave closed `Nat` terms stuck in `#reduce` (the book names observational and cubical type theory as research directions, not solutions). Quotients give canonical equality but are clumsy; Lean's own library mostly uses canonical representatives instead.

---

## 3. Termination

The elaborator tries, in order: an explicit clause, structural recursion on each parameter, then a well-founded measure it infers. The **compiler sees the recursive pre-definition**; the **kernel sees a recursor or `WellFounded.fix` translation**. That split is what makes `partial`, `unsafe` and `implemented_by` possible.

### Structural

Lean builds `brecOn` course-of-values tables. Equations hold by `rfl`.

```lean
def half : Nat → Nat
  | 0 | 1 => 0
  | n + 2 => half n + 1
termination_by structural n => n
```

`match (n, k)` hides the link to the arguments; `match n, k` keeps it.

### Well-founded: `termination_by`, `decreasing_by`

Obligations come from `if h : …`, match refinements, and `for x in xs` membership; `decreasing_tactic` closes them with `simp`, `omega` and `assumption`.

```lean
def ack : Nat → Nat → Nat
  | 0,   y   => y+1
  | x+1, 0   => ack x 1
  | x+1, y+1 => ack x (ack (x+1) y)
termination_by x y => (x, y)

def div (x y : Nat) : Nat :=
  if h : 0 < y ∧ y ≤ x then
    have : x - y < x := Nat.sub_lt (Nat.lt_of_lt_of_le h.1 h.2) h.1
    div (x - y) y + 1
  else 0
```

Well-founded functions are irreducible: `div 8 2 = 4` is not `rfl`. Equations hold through generated lemmas (`f.eq_def`, `f.eq_N`), and `fun_induction f` gives an induction principle that follows the function's branches. `termination_by?` prints the measure Lean inferred; failures print a table of tried measures.

### `partial_fixpoint`: non-termination you can still reason about

For tail-recursive functions or monadic ones in an order-enriched monad such as `Option`, Lean takes a least fixpoint and generates a partial-correctness principle. Equations hold propositionally.

```lean
def ack : (n m : Nat) → Option Nat
  | 0,   y   => some (y+1)
  | x+1, 0   => ack x 1
  | x+1, y+1 => do ack x (← ack (x+1) y)
partial_fixpoint
```

`coinductive` and `inductive_fixpoint` give greatest and least fixpoint predicates, for `Prop` only:

```lean
coinductive InfSeq (r : α → α → Prop) : α → Prop where
  | step : r a b → InfSeq r b → InfSeq r a
```

### `partial`, `unsafe`, `opaque`, `implemented_by`

`partial def` is checked as if recursion were fine, then becomes an opaque constant: callable, never unfolded in proofs. It needs an inhabited return type. `unsafe` code is invisible to the logic. `@[implemented_by]` swaps the compiled body for another, unchecked.

```lean
partial def serve (s : Socket) : IO Unit := do
  let req ← s.recv
  s.send (handle req)
  serve s                                   -- (sketch)

@[implemented_by unsafeImpl] opaque Tree.beq : Tree → Tree → Bool   -- kernel sees the reference def
```

The recommended workflow (FPIL): write it `partial`, test it, replace `partial` with `termination_by`, copy the leftover goals into `have : … := by sorry`, then prove them.

#### Trade-offs

| Mechanism | Unfolds in proofs | Reasoning available | Runs |
| --- | --- | --- | --- |
| structural | by `rfl` | full | yes |
| well-founded | by lemmas only | full | yes |
| `partial_fixpoint` | by lemmas only | partial correctness | yes |
| `partial` | never | none | yes |
| `unsafe` / `implemented_by` | n/a | none / about the reference def | yes |

One warning from the manual: well-founded preprocessing rewrites the *logical* definition only, so a diverging compiled function can pass without `partial`.

---

## 4. Type classes and coercions

### Classes are structures; search is tabled resolution

A class is a structure; instance-implicit arguments `[C α]` are filled by tabled resolution (Selsam, Ullrich, de Moura 2020) over discrimination trees. Search runs only once non-output arguments are known; it is bounded by `synthInstance.maxHeartbeats` (20000) and `maxSize` (128).

```lean
class Inhabited (α : Sort u) where
  default : α

instance [Inhabited α] [Inhabited β] : Inhabited (α × β) where
  default := (default, default)

instance (priority := low) [SizeOf α] : WellFoundedRelation α := sizeOfWFRel
```

Using search as a type-level compute engine (`outParam` arithmetic) is on [metaprogramming](metaprogramming.md#type-class-resolution-as-computation).

### `outParam` and default instances

Operators are heterogeneous classes; `outParam` lets the result type be computed, and `@[default_instance]` breaks ties when inputs are unknown (that is how `2` becomes a `Nat`).

```lean
class HMul (α : Type u) (β : Type v) (γ : outParam (Type w)) where
  hMul : α → β → γ

@[default_instance] instance [Mul α] : HMul α α α where hMul := Mul.mul

class GetElem (coll : Type) (idx : Type) (item : outParam Type)
    (inBounds : outParam (coll → idx → Prop)) where
  getElem : (c : coll) → (i : idx) → inBounds c i → item
```

`GetElem` is why `xs[i]` carries a bounds proof discharged by `get_elem_tactic`; `xs[i]?`, `xs[i]!` and `xs[i]'h` are the alternatives.

### Coercions

Inserted when the expected and inferred types differ, found by searching `CoeT` chains `CoeHead? CoeOut* Coe* CoeTail?`, or one `CoeDep` that sees the term itself.

```lean
instance : Coe Even Nat where coe := Even.number
instance : CoeDep (List α) (x :: xs) (NonEmptyList α) where
  coe := ⟨x :: xs, by simp⟩
instance : CoeFun Writer (·.Writes → String → String) where coe w := w.write

def sub  (n k : Nat) : Int := n - k      -- ↑n - ↑k:   sub 4 8 = -4
def sub' (n k : Nat) : Int := ↑(n - k)   -- truncate:  sub' 4 8 = 0
```

Coercions are not tried for field notation or numeric literals.

### `Decidable`

`Decidable p` is data: the bridge from a `Prop` to a runtime `Bool`. `if` needs it; `if h : c` puts the proof in scope.

```lean
class inductive Decidable (p : Prop) where
  | isFalse (h : ¬p) : Decidable p
  | isTrue  (h : p)  : Decidable p

deriving instance DecidableEq for BoolExpr
#eval decide (BoolExpr.val true = BoolExpr.val false)   -- false
```

The list of built-in deriving handlers and how to write one: [metaprogramming](metaprogramming.md#2-derived-structural-types).

#### Trade-offs

Instances are not canonical (the manual's `Heap'` example puts the `Ord` instance in the type to avoid mixing). Search is a Prolog program: stuck problems, heartbeat limits, and `outParam`/`semiOutParam`/default-instance annotations act as mode declarations. Coercion insertion order changes meaning (`sub` vs `sub'`).

---

## Scorecard

Summary of the facts above.

| Feature | Lean 4 |
| --- | --- |
| Inductive families | In the kernel; strict positivity; no induction-recursion or induction-induction |
| Refinements | Subtypes, erased at run time; proofs supplied by hand or tactic |
| Records | Nominal `structure`, `extends` by composition; no subtyping, no rows |
| Universes | Non-cumulative; impredicative `Prop` via `imax`; `ULift`/`PLift` and `P`-prefixed duplicates |
| Proof irrelevance | Definitional; enables full erasure; no witness extraction from `∃`/`∨` |
| Definitional equality | Not transitive algorithmically; no subject reduction; funext is a theorem |
| Quotients | Kernel primitive, one axiom (`Quot.sound`); manual prefers canonical representatives |
| Axioms | Three standard; `noncomputable` for data-valued ones |
| Termination | Structural, well-founded, `partial_fixpoint`, `partial`, `unsafe`/`implemented_by` |
| Type classes | Tabled resolution, heartbeat-bounded, non-canonical instances; `outParam`, default instances |
| Coercions | `CoeT` chains plus `CoeDep`; insertion order can change meaning |

## What we take

- **The termination ladder, including `partial_fixpoint`.** New from this research: Lean already has a middle option between total and opaque, partial correctness for monadic non-terminating code ([open question 3](../../design.md#open-question-3-non-termination)).
- **Subtypes as erased refinements** and `Decidable` as the `Prop`→runtime bridge ([§6.1](../../design.md#61-refinements-and-dependent-types)).

## What we leave

- **Type classes as the answer to everything.** Unchanged, now with specifics: non-canonical instances, heartbeat-bounded search, and `outParam`/default-instance annotations that users must understand.
- **`Prop`/`Type`/universe levels exposed to everyday users**, including the `P`-prefixed duplicate families. Keep proof irrelevance and erasure internally.
- **Auto-bound implicits by default.** The manual notes typos silently become type variables.

## Questions for us

- **Quotients or canonical representatives?** Research changes the lean here: Lean's manual prefers canonical representatives (`Z`, `Int`, sorted maps with a well-formedness proof) and rejects `Quot` under nested inductives. That supports built-in canonical `Set`/`Map` with quotient semantics only in the kernel ([open question 7](../../design.md#open-question-7-quotients-and-canonical-forms)).
- **`partial`, `Div`, or `partial_fixpoint`?** Monadic non-termination with partial-correctness lemmas may let servers and event loops stay reasonable about without a `Div` effect ([open question 3](../../design.md#open-question-3-non-termination)).
- **Definitional equality and index arithmetic.** Lean leaves `n + (m + k)` vs `(n + m) + k` to casts. Do we put a linear-arithmetic normalizer into conversion checking, given refinements will produce such indices constantly?

## Sources

- Lean reference manual (https://lean-lang.org/doc/reference/latest/): `The-Type-System/` (`Functions`, `Propositions`, `Universes`, `Inductive-Types`, `Quotients`), `Definitions/` (`Recursive-Definitions`, `Theorems`, `Modifiers`, …), `Terms/` (`Pattern-Matching`, `Structures-and-Constructors`, `Conditionals`, …), `Type-Classes/`, `Coercions/`, `Axioms/`, `Basic-Types/` (`Subtypes`, `Integers`, `Maps-and-Sets`, `Finite-Natural-Numbers`, …), `Basic-Propositions/`, `Error-Explanations/` (`propRecLargeElim`, `synthInstanceFailed`, …)
- *Theorem Proving in Lean 4*: `Dependent-Type-Theory`, `Inductive-Types`, `Induction-and-Recursion`, `Structures-and-Records`, `Type-Classes`, `Axioms-and-Computation`
- *Functional Programming in Lean*: `Programming-with-Dependent-Types/` (`Indexed-Families`, `Indices___-Parameters___-and-Universe-Levels`, `Pitfalls-of-Programming-with-Dependent-Types`), `Overloading-and-Type-Classes/`, `Programming___-Proving___-and-Performance/`
- Full page list: [overview](assessment.md#sources)
