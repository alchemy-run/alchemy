# Agda: effects

Agda has no effect system. Pure, total functions are the default and the type checker enforces totality; anything else is either an opaque `IO` type postulated and implemented by the backend's host language (Haskell or JavaScript), a monad written in Agda, or a pragma that switches off termination checking. The standard library wraps the postulated `IO` in a coinductive "deep embedding" so infinite programs can be written without disabling checks; errors, state and partiality are ordinary monads; concurrency and resources exist only on the Haskell side of the FFI. Back to [overview](overview.md). The FFI mechanics are on [runtime](runtime.md#5-ffi).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. `IO` is a postulate

`IO` is a postulated type constructor bound with `BUILTIN IO` "to let Agda check that the `main` function has the right type"; its operations are postulates with backend-specific implementations. At type-checking time they do not reduce; at run time they are Haskell (or JavaScript) functions. **(real, manual "Compilers")**

```agda
module HelloWorld where

open import Agda.Builtin.IO
open import Agda.Builtin.Unit
open import Agda.Builtin.String

postulate
  putStrLn : String → IO ⊤

{-# FOREIGN GHC import qualified Data.Text.IO as Text #-}
{-# COMPILE GHC putStrLn = Text.putStrLn #-}

main : IO ⊤
main = putStrLn "Hello, World!"
```

Norell's 2008 tutorial states the design: "In Agda, these problems are solved by allowing arbitrary Haskell functions to be imported as axioms. At compile time, these imported functions have no reduction behaviour, only at run time is the Haskell function executed." The standard library's primitive layer adds `pure` and `_>>=_` the same way, compiled to Haskell's `return` and `(>>=)` (and, in older pragmas, to UHC). **(real, `agda-stdlib` `src/IO/Primitive/Core.agda`)**

```agda
open import Agda.Builtin.IO public using (IO)

postulate
  pure : A → IO A
  _>>=_  : IO A → (A → IO B) → IO B

{-# COMPILE GHC pure = \_ _ -> return    #-}
{-# COMPILE GHC _>>=_  = \_ _ _ _ -> (>>=) #-}
```

Nothing can be proved about an `IO` program beyond its type: the postulates have no equations. Lean's `IO` is also opaque to the logic but is defined inside Lean as a world-token state monad; Idris 2's `IO` is a linear world-token function ([../idris2/type-system.md](../idris2/type-system.md)).

---

## 2. Coinductive IO in the standard library

A loop like `forever act` is not structurally recursive, so with postulated `IO` it would need `TERMINATING`. The standard library instead defines `IO` as a coinductive syntax tree of actions (musical notation) and isolates the only non-terminating function in the interpreter `run`. **(real, `agda-stdlib` `src/IO/Base.agda`, abridged)**

```agda
{-# OPTIONS --without-K --guardedness #-}

-- One cannot write "infinitely large" computations with the
-- postulated IO monad in IO.Primitive without turning off the
-- termination checker (or going via the FFI, or perhaps abusing
-- something else). The following coinductive deep embedding is
-- introduced to avoid this problem. Possible non-termination is
-- isolated to the run function below.

data IO (A : Set a) : Set (suc a) where
  lift : (m : Prim.IO A) → IO A
  pure : (x : A) → IO A
  bind : {B : Set a} (m : ∞ (IO B)) (f : (x : B) → ∞ (IO A)) → IO A
  seq  : {B : Set a} (m₁ : ∞ (IO B)) (m₂ : ∞ (IO A)) → IO A

{-# NON_TERMINATING #-}
run : IO A → Prim.IO A
run (lift m)    = m
run (pure x)    = Prim.pure x
run (bind m f)  = run (♭ m ) Prim.>>= λ x → run (♭ (f x))
run (seq m₁ m₂) = run (♭ m₁) Prim.>>= λ _ → run (♭ m₂)

forever : IO {a} ⊤ → IO {a} ⊤
forever act = seq (♯ act) (♯ forever act)

untilJust : IO (Maybe A) → IO A
untilJust m = bind (♯ m) λ where
  nothing  → ♯ untilJust m
  (just a) → ♯ pure a
```

The comment inside `untilJust` notes the cost of the encoding: "we are forced to use `bind` & the musical notation explicitly to guarantee that the corecursive call is guarded". Note the universe bump (`IO A : Set (suc a)`) and the `lift!` boilerplate it causes.

This is the free-monad idea (a program as a data structure interpreted at the edge) arrived at for termination reasons, not for handlers.

---

## 3. Totality as the "no effects" guarantee

A function without `IO` in its type, in a module checked without escape pragmas, is total and pure: it terminates on every input and has no side effects. That is the only effect discipline the language enforces.

| Pragma | Meaning for effects | In `--safe` |
| --- | --- | --- |
| none | Total, pure | yes |
| `{-# NON_TERMINATING #-}` | May diverge; never unfolds during type checking | no |
| `{-# TERMINATING #-}` | Claimed total without proof; unfolds in types (can loop the checker or prove `⊥` if wrong) | no |
| `{-# NON_COVERING #-}` | Partial pattern match | no |

So divergence is marked per definition, but not tracked in types: a function calling a `NON_TERMINATING` one has an ordinary type. Lean's `partial` is the same idea; Lean's `partial_fixpoint` and Koka's `div` effect are the alternatives ([../lean4/type-system.md](../lean4/type-system.md)).

### Partiality as a monad

For reasoning about possibly non-terminating code the library offers Capretta's delay monad (`Codata.Sized.Delay`, needs `--sized-types`, so not `--safe`) and `Effect.Monad.Partiality`. **(sketch)**

```agda
data Delay (A : Set) (i : Size) : Set where
  now   : A → Delay A i
  later : Thunk (Delay A) i → Delay A i
```

Delay-monad semantics is how Agda formalisations model general recursion and interpreters (Danielsson's work, and PLFA's evaluator with a gas counter instead).

---

## 4. Monads, `do` and errors

The standard library has `Effect.Monad` with `State`, `Reader`, `Writer`, `Error`, `Identity`, `Continuation`, `Random`, `Partiality`, `IO` and indexed and predicate variants, as instance-argument records. `do` desugars to whatever `_>>=_` and `_>>_` are in scope, so it works for any monad-shaped API, and since 2.9 `M.do` picks the operators from module `M`. **(real, manual "Syntactic sugar")**

```agda
module Add where
  _>>_ : Nat → Nat → Nat
  x >> y = x + y

qualified-example : Nat
qualified-example = Add.do
  1
  2
  3
```

Errors are values: `Either`/`_⊎_`, `Maybe`, `Dec`, or an error monad. There are no exceptions, and a failed pattern bind in `do` must give its other cases in a `where` clause (`true ← p x ∷ [] where false → []`).

---

## 5. Algebraic effects and handlers: research libraries only

Effects-and-handlers work in Agda is formalisation, not a programming library:

| Work | What it provides |
| --- | --- |
| *Hefty algebras: Modular elaboration of higher-order effects* (JFP) | Free-monad syntax trees over effect signatures, handlers as folds, higher-order effects by elaboration, in Agda |
| *Algebraic Effects Meet Hoare Logic in Cubical Agda* (Kidney, Yang, Wu) | Free monads quotiented by effect equations using HITs; an effect-generic Hoare logic |
| `scoped-effects-agda` (bachelor thesis) | Scoped effects (`catch`, `local`), pinned to Agda 2.6.1 |
| *Modal μ-Calculus for Free in Agda* | Coinductive free monad, verified against an embedded modal μ-calculus |

The Cubical Agda paper is the interesting one for our design: quotients make "a program up to the effect laws" an ordinary type, so equal programs are equal, which a plain free monad cannot express.

---

## 6. Concurrency, cancellation, resources

The language has none. Threads, `MVar`s, async IO and bracket-style resource handling are Haskell functions imported through `COMPILE GHC` pragmas, with the type safety the pragma's Agda type gives them and no more. The standard library's `IO.Handle` and `IO.Finite`/`IO.Infinite` cover files and console; there is no `bracket` in the standard library that guarantees release on failure (unverified beyond reading the module list). JavaScript code gets the same treatment through `COMPILE JS`.

---

## Comparison

| | Lean 4 | Agda | Idris 2 |
| --- | --- | --- | --- |
| `IO` | defined in Lean, opaque to proofs | postulate, implemented by the backend | linear world token |
| Infinite programs | `partial` / `partial_fixpoint` | coinductive deep embedding + `NON_TERMINATING` `run` | `Inf`/`Delay`, `covering` |
| Effect polymorphism | monad classes, transformers | monad records, instance arguments | interfaces; `Control.App` effect library |
| Verification of effectful code | `vcgen` Hoare triples | by hand, over free/delay monads | by hand |
| Concurrency | `Task`, `Async` | via Haskell FFI only | via Chez/backends |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Totality as the default and only enforced discipline | Every pure function is a theorem-safe function | Real programs need an opaque `IO` and an escape pragma |
| `IO` as postulates implemented by the host | Tiny language core; any host library usable | Nothing provable; per-backend implementations |
| Programs as coinductive data interpreted at the edge | Infinite programs without unsafe pragmas in user code | Encoding noise (`♯`, `bind`), universe bump, one unsafe `run` |
| Quotiented free monads (Cubical) | Effect laws as definitional structure | Research-grade; HIT costs |

## Questions for us

- **Where does non-termination live?** Agda marks it per definition with pragmas and does not propagate it; Koka puts it in the effect row. Our "verified code refuses `Div`" idea needs propagation ([design.md open question 3](../../design.md#open-question-3-non-termination)).
- **Do handlers need laws?** The Cubical free-monad work shows effect equations can be part of the type; do our Layers need that to verify reconciliation?

## Sources

- Agda user manual: `tools/compilers.lagda.rst` (Hello World), `language/built-ins` (IO), `language/termination-checking` (pragmas), `language/syntactic-sugar` (do, qualified do), `language/coverage-checking` (`NON_COVERING`): https://agda.readthedocs.io/en/latest/
- agda-stdlib at `f25fe20`: `src/IO/Base.agda`, `src/IO/Primitive/Core.agda`, `src/Effect/Monad/*` (module list), `src/Codata/Sized/Delay.agda` (module list): https://github.com/agda/agda-stdlib
- Norell, *Dependently Typed Programming in Agda* (AFP 2008), §4 Compiling Agda programs.
- Effects research, from search results and abstracts only (not read in full): Poulsen & van der Rest, *Hefty algebras* (JFP); Kidney, Yang, Wu, *Algebraic Effects Meet Hoare Logic in Cubical Agda* (https://yangzhixuan.github.io/pdf/free.pdf); `JonasHoefer/scoped-effects-agda` README; *Modal μ-Calculus for Free in Agda* (TU Delft repository).
- Comparisons: [../lean4/effects.md](../lean4/effects.md), [../idris2/type-system.md](../idris2/type-system.md).
