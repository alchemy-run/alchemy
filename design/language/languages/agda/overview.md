# Agda

> A dependently typed functional language and proof assistant: types can mention values, so a type can state a theorem and the program that has that type is its proof. You write both by filling holes in an editor while the type checker tells you what is still owed.

Made by an academic community centred on Chalmers/Gothenburg, TU Delft and Stockholm · Agda 2 dates from Ulf Norell's 2007 thesis; current release 2.9.0 (13 Nov 2026), master is 2.10.0-dev · checker is a Haskell program (also builds to WebAssembly since 2.9); programs compile to Haskell (GHC) or JavaScript · active research language with yearly releases that each break something

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled. The research assessment that used to live here is now [assessment](assessment.md); the full syntax is in [syntax](syntax.md).

## The pitch in one program

A vector whose length is in its type, a function whose type says what it does to lengths, a function with no case for the empty vector, and a theorem about `map` proved by induction, all in one file and all checked by the same checker. **(sketch, built from the manual's `Vec` and PLFA's proof style)**

```agda
module Pitch where

open import Data.Nat using (ℕ; zero; suc; _+_)
open import Relation.Binary.PropositionalEquality using (_≡_; refl; cong)

data Vec (A : Set) : ℕ → Set where          -- an inductive family indexed by ℕ
  []  : Vec A zero
  _∷_ : ∀ {n} → A → Vec A n → Vec A (suc n)
infixr 5 _∷_

_++_ : ∀ {A m n} → Vec A m → Vec A n → Vec A (m + n)   -- the checker evaluates m + n
[]       ++ ys = ys
(x ∷ xs) ++ ys = x ∷ (xs ++ ys)
infixr 5 _++_

head : ∀ {A n} → Vec A (suc n) → A          -- no [] clause: it cannot be needed
head (x ∷ _) = x

map : ∀ {A B n} → (A → B) → Vec A n → Vec B n
map f []       = []
map f (x ∷ xs) = f x ∷ map f xs

-- A theorem is a type; its proof is a recursive function (recursion = induction).
map-++ : ∀ {A B m n} (f : A → B) (xs : Vec A m) (ys : Vec A n)
       → map f (xs ++ ys) ≡ map f xs ++ map f ys
map-++ f []       ys = refl                  -- both sides compute to map f ys
map-++ f (x ∷ xs) ys = cong (f x ∷_) (map-++ f xs ys)
-- While writing, the right-hand side was a hole {! !}; the editor showed
--   Goal: f x ∷ map f (xs ++ ys) ≡ f x ∷ (map f xs ++ map f ys)

_ : head (map suc (1 ∷ 2 ∷ [])) ≡ 2         -- a unit test is a proof by evaluation
_ = refl
```

The length arithmetic in `_++_`'s type, the missing `[]` case of `head`, and both cases of `map-++` are checked by the type checker evaluating the program itself: there is no separate specification language, no SMT solver and no tactic script. Calling `head []` is a type error, not a run-time exception. The "proof" `map-++` is ordinary code that the compiler then throws away, because nothing at run time needs it.

## What makes it different

### Types can mention values, so impossible cases disappear

An **inductive family** is a datatype indexed by values; matching on it refines what the checker knows, so cases that cannot happen need no clause, and missing real cases are errors. **(real, manual "Function definitions"; error from `test/Fail/IncompletePatternMatching`)**

```agda
data Fin : Nat → Set where                    -- numbers below n
  zero : {n : Nat} → Fin (suc n)
  suc  : {n : Nat} → Fin n → Fin (suc n)

lookup : ∀ {A} {n} → Vec A n → Fin n → A
lookup (x ∷ xs) zero    = x                    -- no [] case: Fin 0 is empty
lookup (x ∷ xs) (suc i) = lookup xs i
```

```text
IncompletePatternMatching.agda:14.1-15.15: error: [CoverageIssue]
Incomplete pattern matching for _==_. Missing cases:
  zero == suc x
  suc x == zero
```

The checker turned the clauses into a case tree by unification, dropped the impossible `[]` case, and lists any case you really forgot.

### A proof is a program the checker evaluates

`x ≡ y` is a type whose only constructor is `refl`; a proof by induction is a recursive function; `≡⟨⟩` steps are checked by computation and `≡⟨ e ⟩` steps by a proof `e`. **(real, PLFA "Induction", reformatted and two `≡⟨⟩` steps dropped)**

```agda
+-assoc : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc zero n p =
  begin (zero + n) + p  ≡⟨⟩  n + p  ≡⟨⟩  zero + (n + p)  ∎
+-assoc (suc m) n p =
  begin
    (suc m + n) + p     ≡⟨⟩
    suc ((m + n) + p)   ≡⟨ cong suc (+-assoc m n p) ⟩
    suc (m + (n + p))   ≡⟨⟩
    suc m + (n + p)
  ∎

+-assoc′ : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)     -- the compact style
+-assoc′ zero    n p                          =  refl
+-assoc′ (suc m) n p  rewrite +-assoc′ m n p  =  refl
```

The termination checker confirmed the recursive call is on a smaller `m`, which is what makes the recursion a valid induction.

### You write code by filling holes

`?` or `{! !}` is a **hole**: a typed gap the file can be checked with. The editor shows its goal and context, splits on variables, refines with constructors and runs proof search. **(real, PLFA "Induction", abridged)**

```text
+-assoc′ m n p = { }0                     -- after C-c C-l (load)
?0 : ((m + n) + p) ≡ (m + (n + p))

-- C-c C-c on m (case split) rewrites the source to:
+-assoc′ zero n p = { }0
+-assoc′ (suc m) n p = { }1

-- C-c C-, in hole 1 (goal and context):
Goal: suc ((m + n) + p) ≡ suc (m + (n + p))
————————————————————————————————————————————————————————————
p : ℕ
n : ℕ
m : ℕ
```

The same commands are a JSON protocol (`agda --interaction-json`) that Emacs, VS Code and the language server drive.

### Every function must terminate and cover every case

A function without an escape pragma terminates on all inputs and handles every case, so a value of type `A` really is an `A`. Datatypes must be **strictly positive** (the type being defined never appears to the left of an arrow in its own constructors). **(real, `test/Fail/*.err`)**

```text
TerminationFailureSlowerWithHigherCutoff.agda:24.1-43.18: error: [TerminationIssue]
Termination checking failed for the following functions:
  f g
Problematic calls:
  g x x

NotStrictlyPositive.agda:12.1-13.23: error: [NotStrictlyPositive]
Bad is not strictly positive, because it occurs
in the first argument of Neg
in the type of the constructor bad
```

Escapes like `{-# NON_TERMINATING #-}` (opt out per definition; it then never unfolds in types), `TERMINATING` and `postulate` are refused by `--safe`, which a module (and everything it imports) can turn on.

### Notation is just names with underscores

Any name with `_` is a **mixfix operator**: each underscore is an argument slot. With `syntax` declarations for binders, this is how libraries build DSLs such as equational reasoning. **(real, manual "Mixfix operators"; PLFA "Equality")**

```agda
if_then_else_ : {A : Set} → Bool → A → A → A
if true then x else y = x
if false then x else y = y

infix 4 _≡_                             -- precedence is a number, default 20

syntax step-≡-⟩ x y≡z x≡y  =  x ≡⟨  x≡y ⟩ y≡z   -- notation that reorders arguments
```

Whitespace matters: `1+2` is one valid name, so operators need spaces around them.

### Type classes are records found by instance search

There is no `class` keyword: any record works, `{{x : C A}}` (or `⦃ x : C A ⦄`) asks the checker to find a value, and `instance` blocks provide candidates. **(real, manual "Instance arguments"; error from `test/Fail/InstanceArgumentsNotFound`)**

```agda
record Monoid {a} (A : Set a) : Set a where
  field
    mempty : A
    _<>_   : A → A → A
open Monoid {{...}} public              -- fields become overloaded functions

instance
  ListMonoid : ∀ {a} {A : Set a} → Monoid (List A)
  ListMonoid = record { mempty = []; _<>_ = _++_ }

mconcat : ∀ {a} {A : Set a} → {{Monoid A}} → List A → A
mconcat []       = mempty
mconcat (x ∷ xs) = x <> mconcat xs
```

```text
InstanceArgumentsNotFound.agda:7.8-9: error: [InstanceNoCandidate]
No instance of type A was found in scope.
```

Constructors can be instances too, so search doubles as a small proof search (`mkFin 5 : Fin 6` checks `5 < 6` silently).

### Proofs and indices cost nothing at run time when marked `@0`

With `--erasure`, a binder marked `@0` may be used only in types and other erased positions; the compiler removes it. Separately, irrelevant arguments (`.(p : P)`) are never compared or evaluated. **(real, manual "Run-time irrelevance"; error from `test/Fail/Erased-data-1`)**

```agda
data Vec (A : Set a) : @0 Nat → Set a where
  []  : Vec A 0
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)    -- cons cells store no length

@0 spec : Nat → Nat        -- slow, but easy to verify: never compiled
impl    : Nat → Nat        -- fast, but hard to understand
proof   : ∀ n → spec n ≡ impl n
```

```text
Erased-data-1.agda:7.5-6: error: [DefinitionIsErased]
Identifier c is declared erased, so it cannot be used here
```

The compiler also erases forced indices and single-constructor proof types (`_≡_`, the `Acc` of well-founded recursion) without annotation.

### The logic is a per-file choice

Flags at the top of a file pick the type theory: axiom K (all self-equalities are `refl`) by default, `--without-K` for compatibility with homotopy type theory, `--cubical` for equality as paths, with function extensionality and univalence as theorems and quotients as ordinary datatypes. **(real, manual "Cubical"; `agda/cubical` library)**

```agda
{-# OPTIONS --cubical #-}
funExt : ∀ {ℓ} {A : Set ℓ} {B : A → Set ℓ} {f g : (x : A) → B x} →
           ((x : A) → f x ≡ g x) → f ≡ g
funExt p i x = p x i                       -- a path is a function out of the interval I

data S¹ : Set where                        -- a higher inductive type
  base : S¹
  loop : base ≡ base                       -- a constructor that is an equality

data _/_ {ℓ ℓ'} (A : Type ℓ) (R : A → A → Type ℓ') : Type (ℓ-max ℓ ℓ') where
  [_]     : (a : A) → A / R                -- set quotients, from the cubical library
  eq/     : (a b : A) → (r : R a b) → [ a ] ≡ [ b ]
  squash/ : (x y : A / R) → (p q : x ≡ y) → p ≡ q
```

Under `--without-K`, matching that would need K is refused: `Cannot eliminate reflexive equation x = x of type A because K has been disabled.` **(real, `test/Fail/WithoutK1.err`)**

### Metaprograms run inside the type checker

**Reflection** exposes terms as a datatype (`Term`) and the checker as a monad (`TC`); a `macro` receives quoted arguments plus the hole to fill. The standard library's ring solver is built this way. **(real, manual "Reflection"; `agda-stdlib` `doc/README/Tactic/RingSolver.agda`)**

```agda
macro
  plus-to-times : Term → Term → TC ⊤
  plus-to-times (def (quote _+_) (a ∷ b ∷ [])) hole =
    unify hole (def (quote _*_) (a ∷ b ∷ []))
  plus-to-times v hole = unify hole v

thm : (a b : Nat) → plus-to-times (a + b) ≡ a * b
thm a b = refl
lemma₅ : ∀ x y → (x + y) ^ 2 ≡ x ^ 2 + 2 * x * y + y ^ 2
lemma₅ = solve-∀                           -- proof by reflection, checked like any term
```

Whatever a metaprogram generates is type-checked again, so a buggy macro yields a type error, never an unsound proof.

### Programs run by translation to Haskell or JavaScript

`IO` and its operations are postulates (declared, not defined) bound to host functions with `COMPILE` pragmas; `agda --compile` emits Haskell for GHC, `--js` emits JavaScript modules. **(real, manual "Compilers")**

```agda
module HelloWorld where
open import Agda.Builtin.IO                -- (+ Builtin.Unit, Builtin.String)

postulate putStrLn : String → IO ⊤
{-# FOREIGN GHC import qualified Data.Text.IO as Text #-}
{-# COMPILE GHC putStrLn = Text.putStrLn #-}

main : IO ⊤
main = putStrLn "Hello, World!"
```

Nothing can be proved about `putStrLn` beyond its type, and the compiled program inherits GHC's laziness and garbage collector (or the JS engine's).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Specifications in the types, checked on every load | Dependent types: types are computed from values | Proofs written by hand, often longer than the code |
| No missing cases, no non-termination in checked code | Coverage, termination and positivity checking | Escape pragmas for real loops; `IO` loops need a coinductive encoding |
| A conversational editing loop | Holes and a goal/context/split/refine protocol | Emacs or VS Code with the Agda mode; Unicode input method |
| Readable mathematical notation | Mixfix names and `syntax` declarations | Whitespace-sensitive tokens; precedence puzzles |
| Free proofs at run time | `@0` erasure, irrelevance, forcing analysis | Annotations (implicits are not erased by default) |
| The type theory of your choice | Per-module flags: K, without-K, Cubical, `Prop`, two-level, rewriting | Libraries split by flag; infective flags spread to importers |
| Quotients and univalence that compute | Cubical higher inductive types and Glue types | A boundary case per path constructor; slow normalisation |
| Generic programming and tactics in the same language | Codes-plus-interpretation and the `TC` reflection monad | Untyped de Bruijn `Term`s; no user grammar |

## Where it falls short

- The whole type checker is trusted: there is no small kernel and no per-theorem list of axioms used, and 10 known proofs of `⊥` were open on 2026-12-20 → [verification](verification.md#the-record-of-inconsistencies)
- Sized types, the most compositional coinduction mechanism, are known unsound and excluded from `--safe` → [type-system](type-system.md#sized-types---sized-types)
- Little proof automation: a small proof search, reflective ring/monoid solvers, SMT only via a third-party library that trusts the solver → [verification](verification.md#3-automation)
- No effect system, concurrency or resource safety in the language; all of it is host code behind postulates → [effects](effects.md#6-concurrency-cancellation-resources)
- Run-time performance is the host's: GHC laziness leaks, and the JS backend copies lists on every cons → [runtime](runtime.md#javascript-backend), [memory](memory.md#17-what-it-costs-the-programmer)
- Packages are paths in a file: no registry, lock file or version solver, and each release breaks libraries → [tooling](tooling.md#2-libraries-and-package-management)
- Cubical Agda does not infer lambdas, transports poorly on indexed families, and can be very slow to normalise → [type-system](type-system.md#costs-and-variants)

## Try reading this

A small command-line program with the standard library: a port number carries a proof that it is in range, a decision procedure produces that proof, a lemma says the smart constructor keeps the number, and a unit test runs at type-checking time. **(sketch, using `agda-stdlib` names checked against its source; `README/IO.agda` for the `Main`/`run` idiom)**

```agda
{-# OPTIONS --guardedness #-}             -- the stdlib's IO is coinductive
module Ports where

open import Data.Nat            using (ℕ; _≤_; _≤?_)
open import Data.Nat.Show       using (show; readMaybe)
open import Data.Maybe          using (Maybe; just; nothing)
open import Data.String         using (String; _++_)
open import Relation.Nullary.Decidable using (yes; no)
open import Relation.Binary.PropositionalEquality using (_≡_; refl)
open import IO

record Port : Set where                    -- a refinement as a record with a proof field
  constructor port
  field
    number  : ℕ
    inRange : number ≤ 65535
open Port

mkPort : ℕ → Maybe Port                    -- the only way to get the proof is to decide it
mkPort n with n ≤? 65535
... | yes p = just (port n p)
... | no  _ = nothing

mkPort-sound : ∀ n {p} → mkPort n ≡ just p → number p ≡ n
mkPort-sound n eq with n ≤? 65535
mkPort-sound n refl | yes _ = refl
mkPort-sound n ()   | no  _                -- absurd: nothing ≡ just p has no proof

describe : String → String
describe s with readMaybe 10 s             -- the base's bound 10 ≤ 16 is proved by evaluation
... | nothing = s ++ " is not a number"
... | just n with mkPort n
...   | nothing = show n ++ " is out of range"
...   | just p  = "port " ++ show (number p)

_ : describe "8080" ≡ "port 8080"          -- a test, run by the type checker
_ = refl

main : Main
main = run do
  putStrLn "port?"
  s ← getLine
  putStrLn (describe s)
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface language, with code: lexical rules, declarations, patterns, `with`, records, modules, modalities, pragmas, Cubical forms, reflection, holes |
| [assessment](assessment.md) | Status as of December 2026, what to take and leave for a new language, open questions, full source list |
| [type-system](type-system.md) | Inductive families, universes and sorts, dependent matching, termination and positivity, coinduction, implicits and instances, K, Cubical Agda, irrelevance/`Prop`/erasure, modalities, rewriting, `--safe` |
| [metaprogramming](metaprogramming.md) | Type-level computation, generic programming with codes, reflection (`Term`, `TC`, macros, tactic arguments, `unquoteDecl`), syntax as a DSL tool |
| [effects](effects.md) | Why there is no effect system: postulated `IO`, the coinductive `IO` of the standard library, totality pragmas, monads and `do` |
| [runtime](runtime.md) | The compilation pipeline and treeless IR, GHC/JS/agda2hs/agda2lambox backends, erasure, FFI, performance evidence |
| [memory](memory.md) | Host garbage collection, what erasure guarantees, the unexposed linear quantity, six small memory tasks |
| [verification](verification.md) | Proofs as programs, equational reasoning, holes, Mimer, reflective solvers, SMT via Schmitty, what is trusted, the soundness-bug record |
| [tooling](tooling.md) | The interaction protocol and editors, libraries and builds, literate Agda, diagnostics, release cadence |
