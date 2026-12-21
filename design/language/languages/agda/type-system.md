# Agda: type system

Agda's type theory is not hidden behind a kernel, tactics or a surface language: the programmer writes the dependently typed terms, the case trees, the universe levels and the modalities directly, and picks the logic per file with flags (`--without-K`, `--cubical`, `--prop`, `--erasure`, `--sized-types`, `--two-level`, `--rewriting`…). This page walks through data, universes, dependent pattern matching, termination and coinduction, implicit and instance arguments, equality (K, without-K, Cubical), irrelevance and erasure, the other modalities, rewriting, and what `--safe` does and does not protect. Back to [overview](overview.md). Mapped types and generic programming by codes are introduced in §13 here and developed on [metaprogramming](metaprogramming.md#2-generic-programming-with-codes).

Version read: the user manual on the `master` branch of `agda/agda` (development version 2.10.0, commit `153f16c`, 2026-12-16) plus the release notes for 2.7.0, 2.8.0, 2.8.0.x and 2.9.0 (released 2026-11-13). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Lean 4 is described in [../lean4/type-system.md](../lean4/type-system.md), Idris 2 in [../idris2/type-system.md](../idris2/type-system.md).

---

## 1. Values and data

### The core grammar

The manual gives the core as a dependently typed λ-calculus whose functions are defined by case trees, not by eliminators. A **case tree** is a nested sequence of pattern-match decisions; Agda's internal syntax keeps them, so there is no translation to recursors before checking. **(real, manual "Core language")**

```text
a ::= x                       -- variable
    | λ x → a                 -- lambda abstraction
    | f                       -- defined function
    | (x : a) → a             -- function space
    | F                       -- data/record type
    | c a                     -- data/record constructor
    | s                       -- sort Seti, Setω+i
```

The JFP paper on pattern matching states the consequence plainly: "In Agda, case trees are part of the core language so the second step [translation to eliminators] is skipped in practice" (Cockx & Abel 2020). Lean, by contrast, compiles matches to `casesOn`/`brecOn` and has the kernel re-check them ([Lean](../lean4/type-system.md)).

### Inductive families

`data` declares an **inductive family**: parameters (before the colon) are fixed, indices (after it) vary per constructor. **(real, manual "Data types")**

```agda
data Vector (A : Set) : Nat → Set where
  []  : Vector A zero
  _∷_ : {n : Nat} → A → Vector A n → Vector A (suc n)

data Even : Nat → Set where
  even-zero  : Even zero
  even-plus2 : {n : Nat} → Even n → Even (suc (suc n))
```

Agda also supports **induction-recursion** (a datatype defined simultaneously with a function over it) and **induction-induction** through forward declarations and `interleaved mutual` blocks, which Lean's kernel does not. The canonical example is a universe of codes. **(real, manual "Mutual recursion")**

```agda
data TypeCode : Set
Interpretation : TypeCode → Set

data TypeCode where
  nat : TypeCode
  pi  : (a : TypeCode) (b : Interpretation a → TypeCode) → TypeCode

Interpretation nat      = Nat
Interpretation (pi a b) = (x : Interpretation a) → Interpretation (b x)
```

### Records with η

A `record` is a dependent tuple with named fields, a generated module of projections, and **η-equality** by default (every value is definitionally its fields re-packed). **(real, manual "Record types")**

```agda
record R : Set where
   field
     a : A
     b : B
     c : C

eta-R : (x : R) → x ≡ record { a = R.a x ; b = R.b x ; c = R.c x }
eta-R r = refl
```

Records can be built by `record { … }`, a named constructor, copatterns (`p56 .Pair.fst = 5`), or from a module (`record { M; z = … }`), and updated with `record old { a = 0 }`. Since 2.8 an unnamed constructor is reachable as `R.constructor`. Recursive records must be declared `inductive` or `coinductive`; since 2.9 Agda no longer silently drops η on a recursive record whose η-expansion could loop: it raises `UnguardedEtaRecord` and the user writes `no-eta-equality` (or forces η with `{-# ETA_EQUALITY #-}`).

| | Lean 4 `structure` | Agda `record` | Idris 2 `record` |
| --- | --- | --- | --- |
| η by default | yes (non-recursive) | yes, also inductive records | yes |
| Recursive | via `inductive` | `inductive` / `coinductive` keyword | yes |
| Copattern definitions | no | yes (prefix or postfix `.field`) | no |
| Inheritance | `extends` | none; superclass instance fields | none |

### Numbers and text

There are no machine numbers in the core: numbers are ordinary datatypes or postulates bound to **built-ins** by `{-# BUILTIN … #-}` pragmas, which give them a fast representation in the checker and in backends. `Nat` is unary in the logic but a Haskell `Integer` (GHC backend) or a `BigInt` (JS backend) at run time; arithmetic built-ins have both an Agda definition (for proofs) and a primitive (for closed terms). **(real, manual "Built-ins")**

```agda
data Nat : Set where
  zero : Nat
  suc  : Nat → Nat
{-# BUILTIN NATURAL Nat #-}

_+_ : Nat → Nat → Nat
zero  + m = m
suc n + m = suc (n + m)
{-# BUILTIN NATPLUS _+_ #-}

data Int : Set where
  pos    : Nat → Int
  negsuc : Nat → Int          -- negsuc n represents -n - 1
```

`Word64` is a postulate with conversions to `Nat` (modulo 2⁶⁴); `Float` is IEEE binary64 "with the restriction that there is exactly one NaN value", and `primFloatEquality` "is not reflexive". `Char` is a Unicode code point (surrogates map to U+FFFD), `String` a postulated type whose only primitives are uncons/to-list/from-list/append/equality/show. Subtraction on `Nat` truncates at zero, as in Lean.

---

## 2. Universes and sorts

### `Set ℓ`, `Level`, `Setω`

A **universe** is a type whose elements are types; Agda's are `Set₀ : Set₁ : Set₂ …` to avoid Girard's paradox. **Universe polymorphism** quantifies over a level `ℓ : Level` with `lzero`, `lsuc` and `_⊔_`, and the checker solves the level equations idempotence, associativity, commutativity, distributivity of `lsuc` over `⊔`, neutrality of `lzero` and subsumption. **(real, manual "Universe levels")**

```agda
data List {n : Level} (A : Set n) : Set n where
  []   : List A
  _::_ : A → List A → List A

data _×_ {n m : Level} (A : Set n) (B : Set m) : Set (n ⊔ m) where
   _,_ : A → B → A × B

_ : {F : (l : Level) → Set l} {l1 l2 : Level} → F (l1 ⊔ l2) → F (l2 ⊔ l1)
_ = λ x → x                                   -- ⊔ is commutative definitionally
```

`(n : Level) → Set n` lives in `Setω`, the bottom of a second hierarchy `Setωᵢ` that is deliberately *not* level-polymorphic. The manual calls this "an intentional design decision" to avoid `Set2ω`.

### The full sort system

Agda is a **functional pure type system** (PTS): a set of sorts, axioms `s : s′` (computed by `univSort`) and rules for the sort of a Π-type (`funSort`, `piSort`). The sorts in 2.9/2.10:

| Sort | Flag | Purpose |
| --- | --- | --- |
| `Set ℓ`, `Setωᵢ` | default | Ordinary types |
| `Prop ℓ`, `Propωᵢ` | `--prop` | Definitionally proof-irrelevant propositions (§9) |
| `SSet ℓ`, `SSetωᵢ` | `--two-level` | Strict (non-fibrant) types of two-level type theory (§11) |
| `SizeUniv` | `--sized-types` | Sizes (§5) |
| `IUniv` | `--cubical` | The interval `I` (§8) |
| `LockUniv` | `--guarded` | Ticks for guarded recursion (§5) |
| `LevelUniv` | `--level-universe` | Makes `Level` its own sort so levels cannot depend on ordinary terms |

```text
funSort (Set a)  (Prop b) = Prop (a ⊔ b)
funSort (Prop a) (Set b)  = Set (a ⊔ b)
piSort  (Set ℓ)  (λ x → Set ℓ') = Setω    (if x occurs rigidly in ℓ')
```
**(real, manual "Sort system")** Unlike Lean, `Prop` is **predicative** (`Prop₀ : Set₁`, and `∀ (P : Prop ℓ) → P → P : Prop (lsuc ℓ)`), so there is no `imax`.

### Cumulativity is a flag

With `--cumulativity`, `Set i ≤ Set j` for `i ≤ j`, and lifting is the identity; without it, Agda (like Lean) needs explicit `Lift`. The manual's motivating example is an n-ary function type whose level otherwise needs its own computation. **(real, manual "Cumulativity")**

```agda
module Without-Cumulativity where
  N-ary-level : Level → Level → Nat → Level
  N-ary-level ℓ₁ ℓ₂ zero    = ℓ₂
  N-ary-level ℓ₁ ℓ₂ (suc n) = ℓ₁ ⊔ N-ary-level ℓ₁ ℓ₂ n

  N-ary : ∀ {ℓ₁ ℓ₂} n → Set ℓ₁ → Set ℓ₂ → Set (N-ary-level ℓ₁ ℓ₂ n)

module With-Cumulativity where
  N-ary : Nat → Set ℓ₁ → Set ℓ₂ → Set (ℓ₁ ⊔ ℓ₂)
```

Cumulativity applies only to universes themselves (`List Set` is not a subtype of `List Set₁`), and it is excluded from `--safe` "due to its poor heuristic for solving universe levels". The standard library's design note shows the everyday cost of non-cumulativity: `⊥` and `⊤` are monomorphic at level 0 because level-polymorphic versions "lead to unsolved metas", with `Data.Unit.Polymorphic` as a parallel copy.

### Unsafe universe flags

`--type-in-type`, `--omega-in-omega` and `{-# NO_UNIVERSE_CHECK #-}` turn off level checks; all are refused under `--safe`.

---

## 3. Dependent pattern matching

### Unification decides coverage

Matching on an indexed family unifies the scrutinee's indices with each constructor's; a constructor whose indices conflict is impossible and needs no clause. A **dot pattern** `.t` records a value forced by unification; an **absurd pattern** `()` dismisses a case with no right-hand side. **(real, manual "Function definitions", "Coverage checking")**

```agda
data Square : Nat → Set where
  sq : (m : Nat) → Square (m * m)

root : (n : Nat) → Square n → Nat
root .(m * m) (sq m) = m

one-not-even : Even 1 → ⊥
one-not-even ()

lookup : ∀ {A} {n} → Vec A n → Fin n → A
lookup (x ∷ xs) zero    = x                    -- the [] case is omitted: Fin 0 is empty
lookup (x ∷ xs) (suc i) = lookup xs i
```

The algorithm (Cockx & Abel, "Elaborating dependent (co)pattern matching: No pattern left behind", JFP 2020) was reimplemented in Agda 2.5.4 and "uncovers and fixes multiple issues in the old implementation". It turns clauses into a case tree, checks that every clause is a leaf, and allows absurd clauses to be omitted when no node becomes childless.

### Clauses that do not hold definitionally

Because the case tree is what reduces, a clause written by hand may not be a definitional equation. **(real, manual "Function definitions")**

```agda
max : Nat → Nat → Nat
max zero    n       = n
max m       zero    = m
max (suc m) (suc n) = suc (max m n)

-- Does not work!
lemma : (m : Nat) → max m zero ≡ m
lemma = refl
```

`--exact-split` warns about such clauses (default `--no-exact-split`: the 2.7 plan to make it default was withdrawn, and the manual's function-definitions page still contradicts the option reference on this); a deliberate catch-all is marked `{-# CATCHALL #-}`.

### `with`-abstraction

`with e` adds the value of `e` as a new pattern position *and generalises the goal and the types of the other arguments over every occurrence of `e`*. That generalisation is what makes `with` useful in proofs. **(real, manual "With-abstraction")**

```agda
proof : {A : Set} (p : A → Bool) (xs : List A) → P (filter p xs)
proof p [] = p-nil
proof p (x ∷ xs) with p x
...                 | true  = {! P (x ∷ filter p xs) !}
...                 | false = {! P (filter p xs) !}
```

Internally a `with` becomes an auxiliary function whose type abstracts the scrutinee. Its pitfalls are all documented:

| Pitfall | What happens | Workaround the manual gives |
| --- | --- | --- |
| Only *visible* occurrences are abstracted | Later-appearing `f n` is no longer connected to the new variable | Abstract the lemma too (`with f n \| lemma n`), or `with … in eq` |
| Ill-typed abstraction | `fst p != w of type A when checking that the type (p : Σ A B) (w : A) → H w (snd p) of the generated with function is well-formed` | Abstract more, or write the helper by hand (`C-c C-h` generates it) |
| Termination | The checker sees the helper, so `c₁ (c₂ x) ⟶ c₁ x` under a `with` looks like `x ⟶ c₁ x` | Abstract the recursive call up front |
| Cost | Normalises goal and context to find occurrences | `using x ← e` binds without abstracting |
| Named `where` modules | A proof of `⊥` via ill-typed module parameters (issue #8698, a regression since 2.5.2) | Rejected since 2.9.0 (`NamedWhereModuleUnderWith`) |

`rewrite eq` is sugar for abstracting over the left-hand side of `eq : lhs ≡ rhs` and matching on `refl`. **(real, manual)**

```agda
thm : (a b : Nat) → P (a + b) → P (b + a)
thm a b t rewrite plus-commute a b = t

-- f ps rewrite eq = v   ⟶   f ps with lhs | eq
--                           ...    | .rhs | refl = v

filter-filter : ∀ {A} p (xs : List A) → filter p (filter p xs) ≡ filter p xs
filter-filter p []       = refl
filter-filter p (x ∷ xs) with p x in eq
... | false = filter-filter p xs
... | true rewrite eq = cong (x ∷_) (filter-filter p xs)
```

Irrefutable patterns can be bound with `with (ys , zs) ← splitAt m xs` and, since 2.7, with the cheaper non-abstracting `using (ys , zs) ← splitAt m xs`.

### No primitive `case`

There is no `case` expression; `case_of_` is a library function over a pattern lambda, and pattern lambdas are *generative* (two identical ones are not definitionally equal). **(real, manual "Lambda abstraction")**

```agda
(λ { true → true ; false → false }) == (λ { true → true ; false → false })   -- not provable by refl
```

---

## 4. Termination and positivity

### Size-change termination

Agda checks recursion with a size-change/lexicographic analysis (Abel's *foetus* lineage): every call must decrease a structural argument, possibly lexicographically, across mutual blocks. **(real, manual "Termination checking")**

```agda
ack : Nat → Nat → Nat
ack zero    m       = suc m
ack (suc n) zero    = ack n (suc zero)
ack (suc n) (suc m) = ack n (ack (suc n) m)
```

Since 2.9 the termination depth is iteratively deepened up to 3. There is no well-founded recursion built into the checker; it is a library pattern over the `Acc` predicate, and the compiler erases `Acc` (§9). A failing check names the calls. **(real, `test/Fail/TerminationFailureSlowerWithHigherCutoff.err`)**

```text
TerminationFailureSlowerWithHigherCutoff.agda:24.1-43.18: error: [TerminationIssue]
Termination checking failed for the following functions:
  f g
Problematic calls:
  g x x
    (at TerminationFailureSlowerWithHigherCutoff.agda:38.9-10)
```

### Escape pragmas

| Pragma / flag | Effect | `--safe`? |
| --- | --- | --- |
| `{-# TERMINATING #-}` | Skip the check and *trust* the function: it reduces in types | no |
| `{-# NON_TERMINATING #-}` | Skip the check; the function does not reduce during type checking, only at run time and on `C-u C-c C-n` | no |
| `{-# NON_COVERING #-}`, `--allow-incomplete-matches` | Allow missing cases | no |
| `--termination-depth=N` | Deeper analysis | yes |

`NON_TERMINATING` is the analogue of Lean's `partial` (opaque to the logic); Agda has no `partial_fixpoint`-style middle option.

### Strict positivity, occurrence analysis and polarity

A datatype may occur only strictly positively in its constructors' arguments. Disabling the check gives `⊥` without recursion: **(real, manual "Data types")**

```agda
{-# OPTIONS --no-positivity-check #-}
data Bad : Set where
  bad : (Bad → ⊥) → Bad

self-app : Bad → ⊥
self-app (bad f) = f (bad f)

absurd : ⊥
absurd = self-app (bad self-app)
```

Positivity looks *through* functions: Agda analyses how a function uses its arguments, so `data D where c : ∀ n → Vec D n → D` is accepted when `Vec A n` is defined by recursion into `A × Vec A n`. Since 2.8, `--polarity` makes this explicit with a modality on arguments (§10), which lets the positivity condition be abstracted over. **(real, manual "Polarity")**

```agda
{-# OPTIONS --polarity #-}
data Mu (F : @++ Set → Set) : Set where
  fix : F (Mu F) → Mu F
```

The `NotStrictlyPositive` error explains the path: **(real, `test/Fail/NotStrictlyPositive.err`)**

```text
NotStrictlyPositive.agda:12.1-13.23: error: [NotStrictlyPositive]
Bad is not strictly positive, because it occurs
in the first argument of Neg
in the type of the constructor bad
in the definition of Bad.
```

---

## 5. Coinduction: three generations

A **coinductive** type has possibly infinite values defined by what can be observed of them; definitions must be **productive** (each observation terminates). Agda has three mechanisms.

### Musical notation (old)

`∞ A` (a delayed `A`), `♯_` (delay) and `♭` (force), with guardedness checked together with termination. **(real, manual "Coinduction")**

```agda
data Coℕ : Set where
   zero : Coℕ
   suc  : ∞ Coℕ → Coℕ

inf : Coℕ
inf = suc (♯ inf)
```

The standard library's `IO` still uses it ([effects](effects.md#2-coinductive-io-in-the-standard-library)).

### Coinductive records and copatterns (current, `--guardedness`)

A **copattern** defines a value by its projections; a corecursive call is productive when guarded by a projection. Constructors of coinductive records may be used on the right but do not count as guards (unless marked `INLINE`). **(real, manual)**

```agda
record Stream (A : Set) : Set where
  coinductive
  field
    hd : A
    tl : Stream A

repeat : {A : Set} (a : A) -> Stream A
hd (repeat a) = a
tl (repeat a) = repeat a

record _≈_ {A} (xs : Stream A) (ys : Stream A) : Set where
  coinductive
  field
    hd-≡ : hd xs ≡ hd ys
    tl-≈ : tl xs ≈ tl ys

merge-split-id : ∀ {A} (xs : Stream A) → merge (split xs) ≈ xs
hd-≡ (merge-split-id _)  = refl
tl-≈ (merge-split-id xs) = merge-split-id (tl xs)
```

`--guardedness` is off by default since 2.6.2 and must be requested; 2.9 improved the copattern termination checker.

### Sized types (`--sized-types`)

A **sized type** carries an abstract ordinal `i : Size` bounding the depth of its values, so the checker can see that a function preserves size across definition boundaries. **(real, manual "Sized types")**

```agda
record Lang (i : Size) (A : Set) : Set where
  coinductive
  field
    ν : Bool
    δ : ∀{j : Size< i} → A → Lang j A

_* : ∀ {i A} → Lang i A → Lang i A
ν (a *)   = true
δ (a *) x = δ a x · a *            -- accepted: _·_ is known to preserve size
```

Sized types are **not sound as implemented**. They are excluded from `--safe`, cannot be combined with `--guardedness` under `--safe`, and the issue tracker's `false` label (meaning a proof of `⊥` without unsafe flags) lists open sized-type inconsistencies on 2026-12-20: #1201 "Check needed when ∞ < ∞ is ok for sizes" (2015), #1946, #2820 "Equality is incompatible with sized types", #3026 "Well-founded induction on Size is inconsistent", #6002 "Proof of ⊥ with sized types", #7178 and #8829. The root problem is the rule `∞ < ∞`. One fixed example combining both mechanisms: **(real, `test/Fail/Issue1209-1.agda`)**

```agda
{-# OPTIONS --guardedness --sized-types #-}
data D : (i : Size) → Set where
  cons : ∀ i → Stream (D i) → D (↑ i)

-- BAD: But we can construct an inhabitant.
inh : Stream (D ∞)
head inh = cons ∞ inh  -- Should be rejected by termination checker.
tail inh = inh
```

### Guarded type theory (`--guarded`)

Nakano's later modality with **ticks**: a type `(@tick α : T) → A` is "an `A` available later", and guarded recursion is a fixpoint on such types. The manual page is a stub that refers to Ticked Cubical Type Theory papers; it is research infrastructure, not a library-supported style.

| | Musical | Copatterns + `--guardedness` | Sized types | Guarded (`@tick`) |
| --- | --- | --- | --- | --- |
| In `--safe` | yes | yes | no | yes (experimental) |
| Composes through functions | no | no (syntactic guard) | yes | yes |
| Known unsound | no | no | yes (open issues) | — |
| Used by stdlib | `IO`, `Codata.Musical` | `Codata.Guarded` | `Codata.Sized` (not safe) | no |

Lean 4 has coinduction only for `Prop` (`coinductive`), Idris 2 has `Inf`/`Delay` with a totality check; Agda has the most options and the most known holes.

---

## 6. Implicit arguments, generalisation, instances

### Implicits are unification, nothing more

`{x : A}` is an implicit argument solved by unification; "there are no guarantees that implicit arguments will be solved". They can be given by name (`subst C {y = e}`), bound in lambdas (`λ {A} x → x`), and solved by a **tactic** instead of unification (`{@(tactic t) x : A}`, see [metaprogramming](metaprogramming.md#tactic-arguments)). Unlike Idris 2, implicit arguments are *not* erased by default; erasure is a separate `@0` annotation (§9).

### Generalised variables

A `variable` block declares names that are implicitly bound wherever they appear free in a signature, including variables in *their* types. **(real, manual "Generalization of declared variables")**

```agda
variable
  ℓ : Level
  A : Set ℓ
  x : A

refl′ : x ≡ x
refl′ = refl
-- expands to  refl′ : {x.A.ℓ : Level} {x.A : Set x.A.ℓ} {x : x.A} → x ≡ x
```

Generalised variables are declared, typed and exported, so a typo is an error, unlike Lean's auto-bound implicits. Limits: an implicitly quantified variable cannot depend on an explicit one (issue #3352), and holes cannot introduce new generalisations.

### Instance arguments are Agda's type classes

`{{x : C A}}` (or `⦃ x : C A ⦄`) is an implicit argument solved by **instance search**: a lookup over declarations marked `instance`, plus instance-bound variables in context. There is no `class` keyword; a "class" is any record, and `open C {{...}}` turns its fields into overloaded functions. **(real, manual "Instance arguments")**

```agda
record Monoid {a} (A : Set a) : Set a where
  field
    mempty : A
    _<>_   : A → A → A
open Monoid {{...}} public

instance
  ListMonoid : ∀ {a} {A : Set a} → Monoid (List A)
  ListMonoid = record { mempty = []; _<>_ = _++_ }

mconcat : ∀ {a} {A : Set a} → {{Monoid A}} → List A → A
mconcat [] = mempty
mconcat (x ∷ xs) = x <> mconcat xs
```

Search does not backtrack by default and refuses overlaps; since 2.7 candidates are indexed in discrimination trees, overlap is controlled per instance (`OVERLAPPABLE`, `OVERLAPPING`, `OVERLAPS`, `INCOHERENT`), and `--backtracking-instance-search` exists with an "exponential performance in the worst case" warning. Superclasses are instance-visible record fields (`⦃ eqA ⦄ : Eq A`). Constructors can be instances, which turns instance search into a small proof search. **(real, manual)**

```agda
data _≡_ {a} {A : Set a} (x : A) : A → Set a where
  instance refl : x ≡ x

mkFin : ∀ {n} (m : Nat) → {{suc m - n ≡ 0}} → Fin n
five : Fin 6
five = mkFin 5          -- ok;  mkFin 5 : Fin 5  fails: No instance of type 1 ≡ 0 was found in scope.
```

Irrelevant instance arguments (`.{{_ : NonZero n}}`) need not be unique.

| | Lean 4 classes | Agda instance arguments | Idris 2 interfaces |
| --- | --- | --- | --- |
| Declaration | `class` | any record or datatype | `interface` |
| Search | tabled resolution, heartbeats | discrimination trees, depth limit, no backtracking by default | first-match, with named implementations |
| Overlap | priorities, default instances | per-instance pragmas; ambiguity is postponed, then an error | named implementations |
| `outParam` / functional dependencies | yes | no (instances found from the goal type only) | determining parameters |
| Instance termination | heartbeat bound | not checked; `--instance-search-depth` | — |
| Breaking change in 2026 | — | 2.9 stopped η-expanding non-instance record variables to find instance fields | — |

### Mixfix and Unicode

Any name with underscores is an operator: `if_then_else_`, `_⊢_∈_`, `⟨_∣_⟩`. Precedence is a (possibly fractional) number, default 20; application binds tighter than everything, `→` looser. Unicode is the norm (`ℕ`, `≡`, `∀`, `λ`, `⦃⦄`), entered with the editor's TeX-like input method, and whitespace is significant because `1+2` is a single valid name. **(real, manual "Mixfix operators", "Lexical structure")**

```agda
if_then_else_ : {A : Set} → Bool → A → A → A
if true then x else y = x
if false then x else y = y

_ = (if_then y else z) x          -- a section
infix 4 _≡_
```

`syntax` declarations add binding notation (`syntax Σ A (λ x → B) = [ x ∈ A ] × B`) and are covered on [metaprogramming](metaprogramming.md#4-syntax-as-a-dsl-tool).

---

## 7. Equality: K and `--without-K`

### Why axiom K matters

The identity type `x ≡ y` has one constructor `refl`. **Axiom K** says every proof of `x ≡ x` is `refl`; equivalently, **uniqueness of identity proofs** (UIP). Dependent pattern matching on `refl` validates K by default, because unification may *delete* a trivial equation `x = x`. **(real, manual "Without K")**

```agda
K : {A : Set} {x : A} (P : x ≡ x → Set) → P refl → (x≡x : x ≡ x) → P x≡x
K P p refl = p                        -- rejected under --without-K

J : {A : Set} (P : (x y : A) → x ≡ y → Set) →
    ((x : A) → P x x refl) → (x y : A) (x≡y : x ≡ y) → P x y x≡y
J P p x .x refl = p x                 -- accepted
```

K is convenient for programming (it is why `--with-K` code needs fewer casts) but is false in homotopy type theory, where a type may have many distinct self-equalities (the circle's `loop`). `--without-K` restricts the unifier, restricts structural descent to datatype arguments and guardedness to data/record result types, and forces indices to fit in the datatype's universe. The error names the cause: **(real, `test/Fail/WithoutK1.err`)**

```text
WithoutK1.agda:13.7-11: error: [SplitError.UnificationStuck]
I'm not sure if there should be a case for the constructor refl,
because I get stuck when trying to solve the following unification
problems (inferred index ≟ expected index):
  x ≟ x
Possible reason why unification failed:
  Cannot eliminate reflexive equation x = x of type A because K has
  been disabled.
```

The standard library 3.0 (in development, tested with Agda 2.8.0 and 2.9.0) compiles under `--without-K --safe`, after a period using `--cubical-compatible` ("Modules that previously used `--cubical-compatible` once again use `--without-K`"). `--cubical=compatible` additionally generates the support code Cubical Agda needs to import a module, and is slower.

Lean takes the opposite stance: K holds definitionally for `Eq` in `Prop` and is used freely ([Lean](../lean4/type-system.md)). Idris 2 has no without-K mode (whether its matching validates K was not checked for this page).

---

## 8. Cubical Agda

`--cubical` turns Agda into an implementation of a variant of CCHM **cubical type theory** in which equality is a path, univalence is a theorem that computes, and **higher inductive types** (HITs, datatypes with constructors for equalities) are ordinary `data` declarations. The JFP paper (Vezzosi, Mörtberg, Abel 2021) says these "allow the direct definition of function and propositional extensionality as well as quotient types, all with computational content".

### Paths are functions out of an interval

`I` is an interval type with endpoints `i0`, `i1` and De Morgan operations (`∧`, `∨`, `~`) that hold definitionally. A path `x ≡ y` is a function `I → A` fixed at its endpoints. **(real, manual "Cubical")**

```agda
refl : ∀ {ℓ} {A : Set ℓ} {x : A} → Path A x x
refl {x = x} = λ i → x

sym : ∀ {ℓ} {A : Set ℓ} {x y : A} → x ≡ y → y ≡ x
sym p = λ i → p (~ i)

funExt : ∀ {ℓ} {A : Set ℓ} {B : A → Set ℓ} {f g : (x : A) → B x} →
           ((x : A) → f x ≡ g x) → f ≡ g
funExt p i x = p x i
```

Function extensionality, a postulate in plain Agda and a theorem from `Quot.sound` in Lean, is a one-line definition. `transp` (generalised transport) and `hcomp` (homogeneous composition of partial cubes) supply the rest; `J` is derived, and its computation rule holds only up to a path.

### Univalence via Glue types

**Univalence** says equivalent types are equal. `ua` builds a path from an equivalence with a `Glue` type, and transporting along it applies the equivalence. **(real, manual)**

```agda
ua : ∀ {ℓ} {A B : Set ℓ} → A ≃ B → A ≡ B
ua {_} {A} {B} e i = Glue B λ{ (i = i0) → (A , e)
                             ; (i = i1) → (B , idEquiv B) }

uaβ : ∀ {ℓ} {A B : Set ℓ} (e : A ≃ B) (x : A) → transport (ua e) x ≡ e .fst x
uaβ e x = transportRefl (e .fst x)
```

### Higher inductive types and quotients

A HIT's path constructors are given cases when matching, and the cases must agree on the boundary; such definitions compute for every constructor. **(real, manual)**

```agda
data S¹ : Set where
  base : S¹
  loop : base ≡ base

data ∥_∥ {ℓ} (A : Set ℓ) : Set ℓ where
  ∣_∣ : A → ∥ A ∥
  squash : ∀ (x y : ∥ A ∥) → x ≡ y
```

**Quotients done properly.** The cubical library defines set quotients as a HIT: elements, a path for every related pair, and a truncation constructor making the result a set. **(real, `agda/cubical` `Cubical/HITs/SetQuotients/Base.agda`)**

```agda
data _/_ {ℓ ℓ'} (A : Type ℓ) (R : A → A → Type ℓ') : Type (ℓ-max ℓ ℓ') where
  [_] : (a : A) → A / R
  eq/ : (a b : A) → (r : R a b) → [ a ] ≡ [ b ]
  squash/ : (x y : A / R) → (p q : x ≡ y) → p ≡ q
```

Finite sets are a list with two path constructors (duplicates and swaps) plus truncation, and every function out of them must give the "proof that it respects" each path as a case. **(real, `Cubical/HITs/ListedFiniteSet/Base.agda`, abridged)**

```agda
data LFSet (A : Type ℓ) : Type ℓ where
  []    : LFSet A
  _∷_   : (x : A) → (xs : LFSet A) → LFSet A
  dup   : ∀ x xs   → x ∷ x ∷ xs ≡ x ∷ xs
  comm  : ∀ x y xs → x ∷ y ∷ xs ≡ y ∷ x ∷ xs
  trunc : isSet (LFSet A)

_∈_ : {A : Type ℓ} → A → LFSet A → hProp ℓ
z ∈ []             = ⊥.⊥* , isOfHLevelLift 1 isProp⊥
z ∈ (y ∷ xs)       = (z ≡ₚ y) ⊔ (z ∈ xs)
z ∈ dup x xs i     = proof i   where proof = …  -- an equational proof that ⊔ is idempotent
z ∈ comm x y xs i  = proof i   where proof = …  -- and commutative
x ∈ trunc xs ys p q i j = isSetHProp (x ∈ xs) (x ∈ ys) (cong (x ∈_) p) (cong (x ∈_) q) i j
```

The JFP paper even defines the integers as a HIT that *identifies* the two zeroes (`posneg : pos 0 ≡ neg 0`) instead of shifting one, the opposite of the canonical-representative choice Lean's manual recommends (`Int = ofNat n | negSucc n`, [Lean](../lean4/type-system.md)).

| | Lean 4 `Quot` | Cubical Agda HIT quotients | Canonical representatives (Lean `Int`, Agda `Int`) |
| --- | --- | --- | --- |
| Where it lives | kernel primitive + axiom `Quot.sound` | ordinary `data` with path constructors | ordinary data plus an invariant |
| Respect proofs | one per `Quot.lift` | one case per path constructor, at every higher dimension | none |
| Computation | `Quot.lift f h (mk x) ≡ f x` by `rfl` | definitional for every constructor | definitional |
| Functional extensionality | theorem (from `Quot.sound`) | definition | — |
| Under nested inductives | rejected | supported | — |
| Cost | cheap | boundary bookkeeping (the `_∈_` example), indexed families transport poorly | normal-form functions |
| Run time | erased to the representative | path constructors can be erased (`@0 squash`), point constructors remain | the value |

### Costs and variants

Cubical Agda does not infer lambdas ("lambdas are only checked against given types"); pattern matching on indexed families only partly computes on transports (warning `UnsupportedIndexedMatch`, "work-in-progress", and the cubical library disables it); `Setω` is not fibrant. Computation can be very slow: the "Brunerie number", whose value finishes a proof that π₄(S³) ≅ ℤ/2ℤ, was never computed in its original form; Ljungström and Mörtberg (LICS 2023) found a simplified variant that normalises to −2 "in slightly less than 4 seconds" on a laptop. Variants: `--cubical=erased` (Glue only in erased positions), `--cubical=no-glue` (new in 2.9: transport and composition without univalence, so UIP *or* univalence may be postulated), `--cubical=compatible` (plain code importable from cubical). The internal checker began checking cubical boundaries in 2.10-dev, which "now rejects ill-typed with-abstractions that it accepted before".

Neither Lean 4 nor Idris 2 has a cubical mode.

---

## 9. Irrelevance, `Prop` and erasure

Agda has three different "this does not matter" mechanisms, each a separate design decision.

### Compile-time irrelevance: `.A`

An **irrelevant** argument is type-checked but never evaluated or compared for equality, so two values differing only in it are definitionally equal. **(real, manual "Irrelevance")**

```agda
data SList (bound : Nat) : Set where
  []    : SList bound
  scons : (head : Nat)
        → .(head ≤ bound)        -- note the dot!
        → (tail : SList head)
        → SList bound

l₁≡l₂ : l₁ ≡ l₂                 -- the two lists differ only in the proof
l₁≡l₂ = refl
```

Irrelevant variables cannot be used relevantly, matched on, or returned: `Variable m is declared irrelevant, so it cannot be used here`. Projections of irrelevant fields need `--irrelevant-projections`, which is not `--safe`.

### `Prop`: definitional proof irrelevance (`--prop`)

`Prop` (Gilbert, Cockx, Sozeau, Tabareau, POPL 2019) makes all elements of a type in `Prop` definitionally equal. Matching from `Prop` into `Set` is restricted to absurd patterns, so the manual recommends defining propositions by recursion rather than as datatypes. **(real, manual "Prop")**

```agda
_≤_ : Nat → Nat → Prop
zero  ≤ y     = ⊤
suc x ≤ zero  = ⊥
suc x ≤ suc y = x ≤ y

record Fin (n : Nat) : Set where
  constructor _[_]
  field
    ⟦_⟧   : Nat
    proof : suc ⟦_⟧ ≤ n
```

Unlike Lean's `Prop`, Agda's is predicative, optional (`--no-prop` is the default), and cannot have large elimination even for `≡` (an equality in `Prop` "is only useful for refuting impossible equations"). Bugs remain at the edges: 2.8 fixed "#7761: Propω is not actually proof irrelevant" and "#7503: Cumulativity `Prop <= Set` loses canonicity".

### Run-time irrelevance: `@0` (`--erasure`)

An **erased** argument (`@0` or `@erased`) may be used freely in types and in other erased positions, but nothing at run time may depend on it; the compiler removes it. It is weaker than irrelevance: erased values still matter for type checking. **(real, manual "Run-time irrelevance")**

```agda
data Vec (A : Set a) : @0 Nat → Set a where
  []  : Vec A 0
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)

@0 spec : Nat → Nat   -- slow, but easy to verify
impl    : Nat → Nat   -- fast, but hard to understand
proof   : ∀ n → spec n ≡ impl n

data D : Set where
  always : D
  @0 compile-time-only : D
```

The rules are QTT's (McBride 2016, Atkey 2018): the checker tracks "run-time mode" and "compile-time mode", and types are checked in compile-time mode, so mentioning a variable in a type is not a use. Data types, record types and whole modules can be erased (`data @0 D`, `module @0 M`). Matching on an erased argument is allowed only when "there is at most one valid case", and since 2.9 `--erased-matches=none|empty|non-dependent|restricted|unrestricted` chooses how much of that is allowed, because erased matches interact with `--without-K` and with soundness of extraction (the formalisation of Abel, Danielsson and Eriksson proves extraction sound for open programs only if "erased matches are not allowed for weak Σ-types"). The error is direct: **(real, `test/Fail/Erased-data-1.err`)**

```text
Erased-data-1.agda:7.5-6: error: [DefinitionIsErased]
Identifier c is declared erased, so it cannot be used here
when checking that the expression c has type D
```

```agda
foo : (n : Nat) (@0 xs : Vec Nat n) → Nat
foo n []       = 0
foo n (x ∷ xs) = foo _ xs
-- Error: Cannot branch on erased argument of datatype Vec Nat n
```
**(real, manual)**

Since 2.9, lambdas whose type must be inferred need explicit `@0`/`@ω` on every binder (`λ (@ω x) → x + x`), and `--erased-funext`, `--erased-propext` and `--erased-quotients` provide *erased postulates* that should not affect canonicity of non-erased code.

### What exists for quantities and linearity

Agda's internal `Quantity` type has three constructors, `Quantity0`, `Quantity1` ("Linear use … could be updated destructively. Mostly TODO") and `Quantityω`, but the parser accepts only `@0`/`@erased` and `@ω`/`@plenty`; the `@1`/`@linear` entries are commented out with `-- TODO: linearity` (`src/full/Agda/Syntax/Concrete/Attribute.hs`), and the reflection API's `Quantity` has only `quantity-0` and `quantity-ω`. So: erasure yes, linearity no, in the released language. Idris 2 exposes `0`, `1` and ω and erases implicit arguments by default; Lean erases by universe (`Prop`) and has no quantities ([Idris 2](../idris2/type-system.md), [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

| | Irrelevance `.A` | `Prop` | Erasure `@0` |
| --- | --- | --- | --- |
| Definitionally equal regardless of value | yes | yes | no |
| Usable in types | only irrelevantly | yes | yes |
| Matching allowed | absurd only | absurd only into `Set` | one-case ("erased matches") |
| Removed by compiler | yes | yes | yes |
| Theory | Pfenning-style irrelevance | Gilbert et al. 2019 | QTT (0/ω fragment) |

---

## 10. Other modalities: the type theory as a toolbox

A **modality** annotates a binder with how the variable may be used. Agda's `Modality` record combines relevance, quantity, cohesion and polarity, all composed and divided by the same machinery (manual "Modalities").

| Modality | Annotation | Flag | What it models |
| --- | --- | --- | --- |
| Relevance | `.`, `@irr`, `@shirr` | default on | Irrelevance; shape-irrelevance |
| Quantity | `@0`, `@ω` | `--erasure` | Erasure |
| Cohesion | `@♭`, `@♯` (sharp new in 2.9) | `--cohesion` | Spatial/crisp type theory |
| Polarity | `@++ @+ @- @mixed @unused` | `--polarity` (2.8) | Variance, positivity |
| Lock/tick | `@tick` | `--guarded` | Later modality |
| Local rewrite | `@rewrite` (module params) | `--local-rewriting` (2.9) | Assumed computation rules |

```agda
data ♭ {@♭ l : Level} (@♭ A : Set l) : Set l where
  con : (@♭ x : A) → ♭ A

counit : {@♭ l : Level} {@♭ A : Set l} → ♭ A → A
counit (con x) = x
```
**(real, manual "Flat modality")**

### Two-level type theory (`--two-level`)

A second universe hierarchy `SSet` of strict ("outer", non-fibrant) types where UIP holds even under `--cubical`, used to reason *about* a homotopical inner theory, for example strict natural numbers that map into ordinary ones but not back. **(real, manual "Two-level type theory")**

```agda
data _≡ˢ_ {a} {A : SSet a} (x : A) : A → SSet a where
  reflˢ : x ≡ˢ x

UIP : {a : Level} {A : SSet a} {x y : A} (p q : x ≡ˢ y) → p ≡ˢ q
UIP reflˢ reflˢ = reflˢ
```

These are research features that ship in the main compiler, often with one-page manual entries. That is Agda's identity as "the" language where the type theory is exposed.

---

## 11. Rewriting, `abstract` and `opaque`

### `REWRITE` rules (`--rewriting`)

A **rewrite rule** turns a proved (or postulated) equation into a definitional reduction. The manual's motivating example makes `m + zero` reduce to `m`. **(real, manual "Rewriting")**

```agda
{-# OPTIONS --rewriting #-}
+zero : m + zero ≡ m
+suc  : m + (suc n) ≡ suc (m + n)
{-# REWRITE +zero +suc #-}

+comm : m + n ≡ n + m
+comm {m = zero}  = refl
+comm {m = suc m} = cong suc (+comm {m = m})
```

Rules "are safe to use with `Agda.Builtin.Equality` if `--confluence-check` is enabled", per Cockx, Tabareau and Winterhalter ("The taming of the rew", POPL 2021), but `--rewriting` is excluded from `--safe` because a postulated rule can equate anything. Rewrite rules are imported transitively to preserve subject reduction; 2.9 added `primRewriteNoMatch` and a warning for rules that break subject reduction with definitional singletons. `--local-rewriting` (2.9, experimental) lets module parameters be rewrite rules, "parameterising modules over computation rules" (Leray & Winterhalter); no confluence or termination checking is done for them.

This is the closest Agda comes to Lean's "linear-arithmetic normaliser in conversion" question: a user can add `n + 0 ↦ n` and associativity of `_++_` to definitional equality, at the cost of leaving `--safe`.

### `abstract` and `opaque`

`abstract` hides a definition's body outside its block (like a postulate) and does not unfold it even inside its own type signatures. `opaque` (2.6.4+, based on Gratzer et al., "Controlling unfolding in type theory") is selective: any other `opaque` block can say `unfolding ℤ` to see through it. **(real, manual "Opaque definitions")**

```agda
module Integer where
  opaque
    ℤ : Set
    ℤ = Nat × Nat
    _+ℤ_ : (x y : ℤ) → ℤ
    (p , n) +ℤ (p' , n') = (p + p') , (n + n')

module Integer-ring where
  open Integer
  opaque
    unfolding ℤ
    distlℤ : ∀ x y z → x *ℤ (y +ℤ z) ≡ℤ x *ℤ y +ℤ x *ℤ z
```

Lean's equivalents are transparency levels (`@[irreducible]`, `abbrev`) and the module system's `@[expose]`; Agda's opacity is per block and explicit at the use site.

---

## 12. Soundness: `--safe`, infective flags and known holes

### What `--safe` forbids

`--safe` is a flag, not a kernel: it rejects declarations and options that can prove `⊥`. It is **coinfective**: a safe module may import only safe modules. The full list from the manual (2.10-dev):

| Forbidden under `--safe` | Reason given |
| --- | --- |
| `postulate` | "can be used to assume any axiom" |
| `--allow-unsolved-metas`, `--allow-incomplete-matches`, `NON_COVERING` | unfinished or partial proofs |
| `--no-positivity-check`, `NO_POSITIVITY_CHECK`, `POLARITY` | non-terminating datatypes |
| `--no-termination-check`, `TERMINATING`, `NON_TERMINATING` | "give loopy programs any type" |
| `--type-in-type`, `--omega-in-omega`, `NO_UNIVERSE_CHECK` | Girard–Hurkens paradox |
| `INJECTIVE`, `--injective-type-constructors` | Hur's construction with excluded middle |
| `--sized-types` | "lacks some checks that rule out improper, inconsistent uses of sizes" |
| `--experimental-irrelevance`, `--irrelevant-projections` | potentially unsound |
| `--rewriting` | arbitrary definitional equations |
| `--cubical=compatible` + `--with-K`; `--without-K` + `--flat-split`; `primEraseEquality` + `--without-K` | known inconsistent combinations |
| `--allow-exec` | system calls during type checking |
| `--cumulativity` | poor level-solving heuristic |
| `--large-indices` with `--without-K` or `--forced-argument-recursion` | known inconsistent |
| `COMPILE` pragmas | change meaning at compile time |

Flags are also **infective** (a module using `--rewriting`, `--polarity` or `--cubical` forces importers to use it) so that incompatible logics do not meet. There is no per-definition record of which axioms a theorem depends on; Agda has no `#print axioms` ([verification](verification.md#6-what-is-trusted)).

### Known holes

The issue tracker's `false` label is defined as "Proof of the empty type which checks without known-unsafe flags". On 2026-12-20 it held 94 closed and 10 open issues; seven open ones are sized types (§5), plus #8572 "Inconsistency with univalence because of termination checker" (2026-05). The 2.9.0 release notes count "around 60 fixes of inconsistencies, internal errors, and regressions", including #8453 "False because the `SIGMA` builtin accepts types that are not Σ-types", #8557 "Proof of global choice and of false", #8686 "False via projection-like due to non-injective type of principal argument" and #8698 (named `where` under `with`). 2.7 fixed #7346 "Proof of ⊥ using HIT-indexed type"; 2.8 fixed #7668 "Inductive identity allowed in negative position, inconsistent in Cubical Agda".

| | Lean 4 | Agda | Idris 2 |
| --- | --- | --- | --- |
| Trusted base | small kernel; external kernels replay | the whole type checker (case trees, unifier, termination, positivity) | the whole checker |
| Re-check | `lake comparator`, nanoda, lean4lean | `--double-check` (internal checker re-runs on terms); `agda-core` experimental | none |
| Soundness bug process | rare kernel bugs | dedicated `false` label, ~100 issues over the project's life | — |
| Logic selection | fixed | per-module flags, infective/coinfective | fixed |

---

## 13. Mapped, literal and derived structural types as dependent types

Agda has no row types, no literal types and no structural records: every `record` is nominal. The dependent-types answer to TypeScript's `Partial<T>` and literal unions is a **universe construction**: a datatype of *codes* plus an *interpretation function* from codes to types; functions over the types become functions over codes (Norell, "Dependently typed programming in Agda", §3.2). **(sketch)**

```agda
data Ty : Set where
  nat str : Ty
  opt     : Ty → Ty
  lit     : String → Ty                  -- a "literal type" code

El : Ty → Set
El nat     = Nat
El str     = String
El (opt t) = Maybe (El t)
El (lit s) = Σ String (λ x → x ≡ s)      -- the singleton {x | x ≡ s}

Schema = List (String × Ty)

Row : Schema → Set                        -- a record type computed from a schema
Row []             = ⊤
Row ((_ , t) ∷ s)  = El t × Row s

Partial : Schema → Schema                 -- TypeScript's Partial<T>, as a function on codes
Partial = map (λ (k , t) → (k , opt t))

bucket : Schema
bucket = ("name" , str) ∷ ("acl" , lit "private") ∷ []

b : Row (Partial bucket)
b = just "logs" , nothing , tt
```

Everything here is ordinary Agda: `Partial` is a function you can prove lemmas about (`Row (Partial s)` has a projection to every field), the "literal type" is a Σ-type with an equality, and a literal is accepted only with its proof. What is missing is the bridge from a user's `record` declaration to a `Schema`; that needs reflection ([metaprogramming](metaprogramming.md#2-generic-programming-with-codes)). Literal *overloading* exists (`FROMNAT`, `FROMSTRING` with an instance-provided `Constraint`, so `3 : Fin 5` checks `3 ≤ 4` and `12 : Fin 5` is a missing-instance error), but there is no type of the single string `"GET"`.

---

## Scorecard

| Feature | Agda |
| --- | --- |
| Inductive families | Yes, with induction-recursion and induction-induction; case trees in the core |
| Records | Nominal, η by default, copatterns, superclass fields; no subtyping, no rows |
| Universes | `Set ℓ`, `Setωᵢ`, `Prop`, `SSet`, special sorts; cumulativity optional and unsafe |
| Equality | K by default; `--without-K`; Cubical paths with univalence and HITs |
| Quotients | HITs in Cubical Agda; erased quotients (`--erased-quotients`, 2.9) |
| Refinements | Σ-types with irrelevant, `Prop` or erased proofs |
| Termination | Size-change; `TERMINATING`/`NON_TERMINATING`; no built-in well-founded recursion |
| Coinduction | Musical, copatterns + guardedness, sized types (unsound), ticks |
| Type classes | Instance arguments over records; no `outParam` |
| Erasure / linearity | `@0` erasure; linearity present internally but not exposed |
| Soundness | Flag-based (`--safe`); no small kernel; ~100 `false`-labelled issues historically |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Case trees in the core (Agda) vs elaborated to eliminators (Lean) | Faster checking; clauses are the semantics; copatterns natural | The case-tree checker joins the trusted base |
| Several modalities on binders under one algebra | Erasure, irrelevance, polarity, cohesion with one implementation | Each needs its own soundness story; several are research-grade |
| Logic chosen per module by infective/coinfective flags | One tool for set-level programming and HoTT | Users must understand K, fibrancy, infectivity; libraries split |
| HIT quotients instead of canonical representatives | Real quotients, funext and propext as theorems | Boundary cases in every function; transport on indexed families incomplete; slow normalisation |
| Erasure as a separate `@0` (not by default on implicits) | Explicit, checkable run-time cost | Annotation burden; implicits survive to run time unless marked |
| User rewrite rules with a confluence checker | Index arithmetic (`n + 0`) definitional | Leaves `--safe`; subject reduction is fragile |
| Instance arguments without a class keyword | One mechanism for classes and proof search | No functional dependencies; breaking changes to search (2.9) |

## Questions for us

- **Which "doesn't matter" mechanisms do we need?** Agda shows irrelevance, `Prop` and erasure are three different things with different matching rules; Lean collapses them into `Prop`. Is one (erasure) enough for us?
- **Quotients for `Set`/`Map`:** Cubical HITs prove quotients can be ordinary data that compute, and the cubical `LFSet` shows what every function then owes. Does a canonical representation (sorted, as leaned in [design.md open question 7](../../design.md#open-question-7-quotients-and-canonical-forms)) win on everyday cost?
- **K or not?** Without-K buys compatibility with univalence; with-K buys easier dependent matching. If we never want univalence, K-by-default (Lean, Idris, Agda's default) is the simpler choice.
- **Rewrite rules as an index-arithmetic tool:** do we admit user-supplied definitional equations behind a confluence check, or only a fixed decision procedure in conversion?

## Sources

- Agda user manual, `doc/user-manual/language/*.lagda.rst` at `agda/agda` master `153f16c` (2026-12-16), read in full: core-language, universe-levels, sort-system, cumulativity, data-types, function-definitions, function-types, implicit-arguments, lambda-abstraction, let-and-where, with-abstraction, coverage-checking, termination-checking, positivity-checking, mutual-recursion, record-types, copatterns, coinduction, sized-types, guarded, instance-arguments, generalization-of-declared-variables, mixfix-operators, lexical-structure, syntactic-sugar, syntax-declarations, pattern-synonyms, telescopes, literal-overloading, module-system, abstract-definitions, opaque-definitions, postulates, pragmas, built-ins, without-k, cubical-compatible, cubical, prop, irrelevance, runtime-irrelevance, modalities, flat, polarity, two-level, rewriting, local-rewriting, lossy-unification, safe-agda; also `tools/command-line-options.rst` (option list). Published at https://agda.readthedocs.io/en/latest/.
- Release notes `doc/release-notes/2.7.0.md`, `2.8.0.md`, `2.8.0.1.md`, `2.8.0.2.md`, `2.9.0.md` and `CHANGELOG.md` (2.10.0 development): eta changes, erased-matches, named where under with, instance search change, polarity, cubical variants, issue lists.
- Agda source: `src/full/Agda/Syntax/Common.hs` (`Quantity`, `Modality`), `src/full/Agda/Syntax/Concrete/Attribute.hs` (accepted attributes, commented-out linearity); `test/Fail/*.err` (real error messages: `TerminationFailureSlowerWithHigherCutoff`, `NotStrictlyPositive`, `WithoutK1`, `Erased-data-1`, `Issue1209-1`).
- GitHub issue search, label `false` on `agda/agda` (counts and open issues as of 2026-12-20): https://github.com/agda/agda/labels/false
- `agda/cubical` library at `374ed76`: `Cubical/HITs/SetQuotients/Base.agda`, `Cubical/HITs/ListedFiniteSet/Base.agda`, `cubical.agda-lib`.
- `agda/agda-stdlib` at `f25fe20`: `doc/README/Design/LevelPolymorphism.md`, `CHANGELOG.md` (3.0).
- Vezzosi, Mörtberg, Abel, *Cubical Agda: A dependently typed programming language with univalence and higher inductive types*, JFP 31 e8 (2021), abstract and §2.4 (integers HIT, quotients): https://research.chalmers.se/publication/547255/file/547255_Fulltext.pdf
- Cockx & Abel, *Elaborating dependent (co)pattern matching: No pattern left behind*, JFP 30 (2020), introduction and contributions: https://repository.tudelft.nl/file/File_3075e026-c02b-4047-a527-4ad3304debad
- Abel, Danielsson, Eriksson, *A graded modal dependent type theory with erasure, formalized*, arXiv:2603.29716 (v3, 2026-12-18), abstract and §on erased matches: https://arxiv.org/abs/2603.29716
- Norell, *Dependently Typed Programming in Agda* (AFP 2008), §3.2 universes: https://www.cse.chalmers.se/~ulfn/papers/afp08/tutorial.pdf
- Ljungström & Mörtberg, *Formalising and computing the fourth homotopy group of the 3-sphere in Cubical Agda* (LICS 2023), from the arXiv abstract and search summary only: https://arxiv.org/abs/2302.00151
- Not read in full: the Taming of the Rew paper (only via the manual's summary of it), Gilbert et al. POPL 2019 (`Prop`), the guarded/ticked type theory papers, the Gratzer et al. unfolding paper.
