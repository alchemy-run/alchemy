# Agda: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A dependently typed functional programming language and proof assistant, implemented in Haskell, where proofs are programs written interactively by filling holes |
| Version read | Agda 2.9.0 (released 2026-11-13) and the user manual on `master` (2.10.0-dev, commit `153f16c`, 2026-12-16); agda-stdlib master (3.0-dev, released v2.4.1 2026-11-17); agda/cubical master (released v0.9); agda2hs v1.5; read 2026-12-20 |
| Who | An academic open-source community centred on Chalmers/Gothenburg, TU Delft and Stockholm (release notes credit Andreas Abel, Amélia Liao, András Kovács, Jesper Cockx, Ulf Norell and many others); Agda 2 was designed in Ulf Norell's 2007 thesis |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Lean 4](../lean4/overview.md), [Idris 2](../idris2/type-system.md) |

Agda is the dependently typed language in which the type theory is most exposed to the programmer. There is no tactic language standing between the user and the terms, no small kernel standing behind the elaborator, and no fixed logic: you write case trees, universe levels and modalities directly, and choose per module between axiom K and its absence, Cubical type theory with univalence and higher inductive types, definitionally proof-irrelevant `Prop`, erasure, sized types, two-level type theory and user rewrite rules. Programs run by compilation to Haskell or JavaScript, on their garbage collectors. For a designer it is the best place to see what each type-theoretic feature does on its own, and what it costs when they all share one checker.

Snippets across these pages are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this research and not compiled.

## Status (December 2026)

- **Releases.** 2.7.0 (Aug 2024), 2.8.0 (Jul 2025, single self-contained binary), 2.9.0 (13 Nov 2026: parallel checking with `-j`, "substantial performance improvements", Agda running on WebAssembly, local rewrite rules, "around 60 fixes of inconsistencies, internal errors, and regressions"). Master is 2.10.0-dev with nightly builds. Versioning follows the Haskell PVP since 2.7; every major release has breaking changes ([tooling](tooling.md#6-release-cadence-and-project-health)).
- **Libraries.** agda-stdlib 3.0 in development ("tested using Agda 2.8.0 and Agda 2.9.0", `--without-K --safe`); agda/cubical tracks Agda 2.8.0; agda2hs v1.5 targets 2.9.0; agda2lambox (2.9.0) feeds the verified Peregrine extraction pipeline.
- **Soundness record.** The issue label `false` ("Proof of the empty type which checks without known-unsafe flags") had 94 closed and 10 open issues on 2026-12-20; seven open ones are sized types ([verification](verification.md#the-record-of-inconsistencies)).
- **Editors.** Emacs mode built into the binary; VS Code via the Agda Language Server (v12, Dec 2026).

## One representative program

An intrinsically typed type checker from the manual: the result type says the well-typed term erases to the input, pattern-matching binds in `do` refine types, and a pattern synonym hides the `refl`. **(real, manual "Syntactic sugar", abridged)**

```agda
data Term (Γ : Context) : Type → Set where
  var : ∀ {A} (x : A ∈ Γ) → Term Γ A
  lit : (n : Nat) → Term Γ nat
  app : ∀ {A B} (s : Term Γ (A => B)) (t : Term Γ A) → Term Γ B
  lam : ∀ A {B} (t : Term (A ∷ Γ) B) → Term Γ (A => B)

data WellTyped Γ e : Set where
  ok : (A : Type) (t : Term Γ A) → eraseTypes t ≡ e → WellTyped Γ e

pattern _ofType_ x A = ok A x refl

infer : ∀ Γ e → TC (WellTyped Γ e)
infer Γ (lit n)    = pure (lit n ofType nat)
infer Γ (app e e₁) = do
  s ofType A => B ← infer Γ e
    where _ ofType nat → typeError "numbers cannot be applied to arguments"
  t ofType A₁     ← infer Γ e₁
  refl            ← A =?= A₁
  pure (app s t ofType B)
infer Γ (lam A e)  = do
  t ofType B ← infer (A ∷ Γ) e
  pure (lam A t ofType A => B)
```

## Core ideas

### 1. The checker is the trusted base; there is no kernel

Case trees are part of the core language, and so are the unifier, coverage, termination, positivity and every enabled extension. `--safe` forbids the known-unsafe features per module; there is no `#print axioms`, and independent re-checking (`agda-core`) is work in progress. → [verification](verification.md#6-what-is-trusted), [type-system](type-system.md#12-soundness---safe-infective-flags-and-known-holes)

```text
*.agda ─parse→ Concrete ─scope→ Abstract ─type check (trusted)→ Internal ─→ Treeless ─→ GHC / JS / agda2hs / λ□
```

### 2. The logic is chosen per module

K by default; `--without-K` for univalent compatibility; `--cubical` for paths, univalence as a theorem and higher inductive types; `--prop`, `--two-level`, `--rewriting`, `--sized-types`, `--guarded`, `--cohesion`, `--polarity`. Flags are infective or coinfective so incompatible logics never meet. → [type-system](type-system.md#7-equality-k-and---without-k)

```agda
funExt : ∀ {ℓ} {A : Set ℓ} {B : A → Set ℓ} {f g : (x : A) → B x} →
           ((x : A) → f x ≡ g x) → f ≡ g
funExt p i x = p x i                         -- Cubical Agda: a definition, not an axiom
```

### 3. Quotients as ordinary data

Cubical higher inductive types give set quotients, finite sets and even integers-with-one-zero as `data` declarations that compute; the price is a boundary case for every path constructor in every function. → [type-system](type-system.md#higher-inductive-types-and-quotients)

```agda
data _/_ {ℓ ℓ'} (A : Type ℓ) (R : A → A → Type ℓ') : Type (ℓ-max ℓ ℓ') where
  [_] : (a : A) → A / R
  eq/ : (a b : A) → (r : R a b) → [ a ] ≡ [ b ]
  squash/ : (x y : A / R) → (p q : x ≡ y) → p ≡ q
```

### 4. Three kinds of "doesn't matter"

Irrelevance (`.A`), definitionally proof-irrelevant `Prop`, and run-time erasure (`@0`, QTT's 0/ω fragment) are separate mechanisms with separate matching rules; the compiler also erases forced indices and single-constructor proof types. → [type-system](type-system.md#9-irrelevance-prop-and-erasure), [memory](memory.md#14-proofs-and-erasure)

```agda
data Vec (A : Set a) : @0 Nat → Set a where
  []  : Vec A 0
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)
```

### 5. Proofs are hand-written programs, built in holes

Structural recursion is induction, equational reasoning is a mixfix DSL, the editor splits and refines holes. Automation is a small proof search (Mimer), reflective ring/monoid solvers, and SMT via a library that trusts the solver. → [verification](verification.md)

```agda
+-assoc′ : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc′ zero    n p                          =  refl
+-assoc′ (suc m) n p  rewrite +-assoc′ m n p  =  refl
```

### 6. Generic programming by codes; reflection for the rest

A datatype of codes plus an interpretation function gives mapped types and overloading with proofs; elaborator reflection (`Term`, the `TC` monad, macros, tactic arguments, `unquoteDecl`) handles what codes cannot reach, at check time only. → [metaprogramming](metaprogramming.md)

```agda
[_] : Functor -> Set -> Set
[ |Id| ] X = X
[ F |x| G ] X = [ F ] X × [ G ] X
```

### 7. Instance arguments instead of type classes

Any record is a "class"; `{{x : C A}}` is solved by a non-backtracking search over `instance` declarations, and constructors can be instances, which doubles as small proof search. → [type-system](type-system.md#instance-arguments-are-agdas-type-classes)

### 8. Run by translation, on someone else's runtime

Agda lowers to an untyped A-normal-form IR and hands it to GHC (lazy, GC'd) or JavaScript (strict, GC'd, BigInt naturals, arrays for lists). agda2hs carves out a readable-Haskell sublanguage; agda2lambox reaches WASM, C, LLVM and Rust through verified extraction. → [runtime](runtime.md)

## Agda between Lean 4 and Idris 2

| | Lean 4 | Agda | Idris 2 |
| --- | --- | --- | --- |
| Primary identity | prover + fast language | type theory laboratory + prover | dependently typed programming language |
| Trust | small kernel, external re-checkers | whole checker, `--safe` | whole checker |
| Logic | fixed CIC, impredicative `Prop`, K, `Quot` | per-module: K/without-K/Cubical, predicative optional `Prop`, 2LTT | fixed; no without-K or univalent mode |
| Quotients | `Quot` primitive; canonical representatives preferred | HITs (Cubical) | none built in |
| Proof style | tactics, strong automation (`grind`) | terms + holes; little automation | terms + holes, elaborator reflection |
| Erasure | by universe (`Prop`) | `@0` (explicit), irrelevance, `Prop`, forcing | QTT `0` (implicits erased by default) |
| Linearity | none (RC uniqueness at run time) | internal only, not exposed | QTT `1` |
| Metaprogramming | extensible syntax, macros, elaborators | reflection monad, mixfix, no user grammar | elaborator reflection |
| Runtime | native via C, RC with in-place reuse | GHC or JS, tracing GC | Chez Scheme (GC), others |
| JS target | none | official but low-usage backend | yes (Node/browser backends) |

## What to take (options)

- **Modalities as one mechanism.** Erasure, irrelevance, polarity and cohesion share one algebraic treatment of binders; a new language could expose only erasure (and later linearity) on the same machinery. → [type-system](type-system.md#10-other-modalities-the-type-theory-as-a-toolbox)
- **QTT-style erasure with explicit `@0`, plus automatic erasure of forced indices and single-constructor proof types**, so `≡` and `Acc` cost nothing. → [runtime](runtime.md#3-erasure-in-compilation)
- **Case trees in the core and copatterns** as a clean semantics for pattern matching and coinductive records, if they are re-checked by a kernel. → [type-system](type-system.md#3-dependent-pattern-matching)
- **Holes and a command protocol** as the editing and agent interface. → [verification](verification.md#2-holes-and-interactive-development), [tooling](tooling.md#1-the-interaction-protocol-and-editors)
- **Codes + interpretation** as the provable route to mapped types. → [metaprogramming](metaprogramming.md#2-generic-programming-with-codes)
- **Emit λ□ to reach verified native/WASM extraction** instead of writing backends. → [runtime](runtime.md#agda2lambox-and-peregrine)

## What to leave (options)

- **No kernel and no axiom tracking.** The `false` label's ~100 issues are the cost; a small kernel plus per-theorem trust records (Lean) is the alternative. → [verification](verification.md#6-what-is-trusted)
- **Logic as a menu of flags.** Powerful for research, a burden for users and libraries. → [type-system](type-system.md#12-soundness---safe-infective-flags-and-known-holes)
- **Sized types as shipped.** Known inconsistent for a decade. → [type-system](type-system.md#sized-types---sized-types)
- **`IO` as backend postulates** and a garbage-collected host runtime, given our "native without a GC" preference. → [effects](effects.md), [memory](memory.md)
- **The JS backend's data representations** (array lists with copying cons, unmemoised lazy lets). → [runtime](runtime.md#javascript-backend)
- **Fixed grammar** if typed JSX literals are a requirement. → [metaprogramming](metaprogramming.md#4-syntax-as-a-dsl-tool)

## Questions it raises

- **Kernel or elaborator-as-kernel?** Agda is the strongest evidence for a small re-checkable kernel ([design.md open question 19](../../design.md#open-question-19-trust-boundary)).
- **Quotients:** HITs show quotients can be first-class data; is a canonical representation still the better everyday choice ([open question 7](../../design.md#open-question-7-quotients-and-canonical-forms))?
- **K:** if univalence is never wanted, K-by-default is simpler; Agda shows the price of making it optional.
- **Erasure defaults:** erase implicits by default (Idris 2) or only on request (Agda)?
- **Linearity:** Agda kept a linear quantity in its core for years without exposing it; what does it take to finish (inference of uses, polymorphism over quantities) ([open question 21](../../design.md#open-question-21-linearity))?
- **Non-termination:** Agda's pragma approach does not propagate divergence through types ([open question 3](../../design.md#open-question-3-non-termination)).

## Pages

- [assessment.md](assessment.md) — this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md) — data and records, universes and sorts, dependent pattern matching, `with`/`rewrite`, termination and positivity, three coinduction mechanisms, implicits, generalisation, instance arguments, mixfix, K and without-K, Cubical Agda (paths, univalence, HITs, quotients), irrelevance/`Prop`/erasure, the modalities, rewriting and opacity, `--safe` and known holes, codes for mapped/literal types
- [metaprogramming.md](metaprogramming.md) — type-level computation, generic programming by codes, reflection (`Term`, `TC`, macros, tactic arguments, `unquoteDecl`, deriving, `execTC`, proof by reflection), syntax tools, `BUILTIN`/`primitive`/`postulate`, scorecard
- [verification.md](verification.md) — proofs as programs, equational reasoning, holes, Mimer, reflective solvers, Schmitty SMT, trusted base, `false`-label record, comparison with Lean
- [effects.md](effects.md) — postulated `IO`, coinductive IO, totality and pragmas, monads and `do`, effects research
- [runtime.md](runtime.md) — pipeline and treeless IR, GHC/JS/agda2hs/agda2lambox backends, erasure in compilation, FFI, performance evidence
- [tooling.md](tooling.md) — interaction protocol, Emacs/VS Code/ALS, libraries, literate Agda, releases and project health
- [memory.md](memory.md) — memory model: host GC, erasure guarantees, unexposed linearity, six Rosetta tasks

## Sources

All accessed 2026-12-20.

**Agda repository** (`github.com/agda/agda`, shallow clone of master at `153f16c`, 2026-12-16)
- User manual `doc/user-manual/`, read in full: every page of `language/` (core-language, universe-levels, sort-system, cumulativity, data-types, function-definitions, function-types, implicit-arguments, lambda-abstraction, let-and-where, with-abstraction, coverage-checking, termination-checking, positivity-checking, mutual-recursion, record-types, copatterns, coinduction, sized-types, guarded, instance-arguments, generalization-of-declared-variables, mixfix-operators, lexical-structure, syntactic-sugar, syntax-declarations, pattern-synonyms, telescopes, literal-overloading, module-system, abstract-definitions, opaque-definitions, postulates, pragmas, built-ins, without-k, cubical-compatible, cubical, prop, irrelevance, runtime-irrelevance, modalities, flat, polarity, two-level, rewriting, local-rewriting, lossy-unification, safe-agda, reflection, foreign-function-interface); `tools/`: auto, compilers, interface-files, package-system, performance, debugging, search-about, emacs-mode, literate-programming, cabal-flags in full, command-line-options by section (erasure, cubical, safety, parallelism, library options and others), generating-html and generating-latex skimmed; `getting-started/` skimmed. Published at https://agda.readthedocs.io/en/latest/.
- Release notes `doc/release-notes/2.7.0.md`, `2.7.0.1.md`, `2.8.0.md`, `2.8.0.1.md`, `2.8.0.2.md`, `2.9.0.md` (body read in full, issue lists searched), `CHANGELOG.md` (2.10.0).
- Source: `src/full/Agda/Syntax/Common.hs`, `Syntax/Concrete/Attribute.hs`, `Interaction/Base.hs`, `Compiler/JS/Compiler.hs`, `Compiler/MAlonzo/Coerce.hs`, `src/data/lib/prim/Agda/Builtin/{List,Nat,String}.agda`, `src/data/JS/agda-rts.mjs`, `test/Fail/*.err` (error messages).
- GitHub API: releases of agda/agda, agda-stdlib, cubical, agda-language-server; label `false` counts.

**Libraries and tools**
- agda-stdlib (master `f25fe20`): `doc/README/Design/*`, `doc/README/Tactic/RingSolver.agda`, `src/IO/Base.agda`, `src/IO/Primitive/Core.agda`, `CHANGELOG.md`, `standard-library.agda-lib`: https://github.com/agda/agda-stdlib
- agda/cubical (master `374ed76`): README, `cubical.agda-lib`, `Cubical/HITs/SetQuotients/Base.agda`, `Cubical/HITs/ListedFiniteSet/Base.agda`: https://github.com/agda/cubical
- agda2hs (master `bcac475`): README, CHANGELOG (v1.5), `docs/source/introduction.md`, `features.md`: https://github.com/agda/agda2hs
- READMEs: agda2lambox, agda2rust, agda-core, agda-language-server, Schmitty (plus `src/SMT/Backend/Base.agda`), agda-prelude `Tactic/Deriving/Eq.agda`.
- PLFA (`plfa/plfa.github.io`, branch `dev`): Induction, Equality, Relations, DeBruijn chapters.

**Papers** (full text extracted unless noted)
- Norell, *Dependently Typed Programming in Agda*, AFP 2008: https://www.cse.chalmers.se/~ulfn/papers/afp08/tutorial.pdf (§3.2, §4 read).
- Vezzosi, Mörtberg, Abel, *Cubical Agda*, JFP 31 e8 (2021): https://research.chalmers.se/publication/547255/file/547255_Fulltext.pdf (introduction, §2.4–2.5 read).
- Cockx & Abel, *Elaborating dependent (co)pattern matching: No pattern left behind*, JFP 30 (2020) (introduction and contributions read).
- Cockx, Melkonian, Escot, Chapman, Norell, *Reasonable Agda Is Correct Haskell*, Haskell '22 (abstract, §1, Fig. 1, restrictions, §6–7 read).
- Abel, Danielsson, Eriksson, *A graded modal dependent type theory with erasure, formalized*, arXiv:2603.29716 (abstract and erased-match passages).
- Abstracts or search summaries only: Ljungström & Mörtberg (LICS 2023); Cockx, Tabareau, Winterhalter, *The taming of the rew* (POPL 2021, via the manual); Gilbert et al. POPL 2019; effects-in-Agda papers on [effects](effects.md#sources).

**Not read:** the sized-types soundness literature beyond the issue tracker; the guarded/ticked type theory papers; Danielsson's earlier erasure notes; van der Walt & Swierstra's reflection paper (download failed); Agda's own type-checker sources beyond the files listed.
