# Haskell (GHC) and Liquid Haskell: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A lazy, purely functional language with type classes, standardised as Haskell 2010; in practice "Haskell" means the dialect accepted by GHC, with 132 opt-in extensions grouped into language editions (`GHC2024`, default from GHC 10.0) |
| Version read | GHC 9.14.2 User's Guide (9.14.2 released 2026-12-01; 9.14 is the first LTS series); GHC 10.0.1-rc1 (2026-12-15, final expected early 2027); Liquid Haskell v0.9.14.1 (2026-05-07) and its `develop` docs |
| Who | GHC: originally Glasgow University and Microsoft Research; today a community project with full-time developers at Well-Typed and other companies, funded in part through the Haskell Foundation. Liquid Haskell: UCSD Programming Systems group (Jhala, Vazou and others), with Tweag maintaining it as a GHC plugin |
| Related | [design](../../design.md), [concepts](../../concepts.md), [memory-concepts](../../memory-concepts.md) |

Haskell is in this research set for three things it does more of than any other production language: **type-level programming and metaprogramming** (type families, promoted data, type-level strings, GADTs, `Generic`, Template Haskell, typed routes in Servant), **effect systems** (it is where monads, transformers, free monads, algebraic-effect libraries and STM were tried at scale, and where their semantic disagreements are documented), and **Liquid Haskell**, the most mature retrofit of SMT-checked refinement types onto an existing language. Its limits are equally instructive: no dependent function types after fifteen years of incremental work, laziness that makes memory use hard to predict and refinements unsound without termination checking, and web backends that are still previews. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for these pages and not compiled.

## History and status

| Year | Event |
| --- | --- |
| 1990 | Haskell 1.0 report: a common lazy functional language from a committee |
| 1992 | GHC's STG machine paper; GHC becomes the main implementation |
| 1998 / 2010 | Haskell 98 and Haskell 2010 reports (the last standard) |
| 2000 | QuickCheck |
| 2005 | STM in GHC; associated types (type families precursors) |
| 2007–08 | Type families in GHC 6.8.1; Liquid Types (PLDI 2008, for ML) |
| 2012 | `DataKinds` and promotion (GHC 7.4) |
| 2014 | Liquid Haskell papers (ICFP, Haskell Symposium) |
| 2018 | `DerivingVia` (8.6); Linear Haskell paper; refinement reflection (POPL) |
| 2020 | Liquid Haskell becomes a GHC plugin |
| 2021 | `LinearTypes` ships (9.0); GHC2021 edition; Dependent Haskell design accepted as a sketch |
| 2023 | JavaScript and WebAssembly backends merged (9.6, previews); delimited-continuation primops |
| 2024 | GHC2024 edition, `RequiredTypeArguments` (9.10); wasm JSFFI |
| 2025 | 9.14.1 (first LTS): explicit level imports for TH, visible `forall` in GADTs, wasm GHCi/TH |
| 2026 | 9.14.2 (Dec 1); 9.16 renumbered **10.0** (alpha Sept, rc1 Dec 15): GHC2024 default, `Type`/`Constraint` separated, simplified `static` forms |

Status on 2026-12-20: GHC is stable and widely deployed for compilers, finance, blockchain (Cardano), and web services; release cadence is roughly yearly majors with LTS backports. The JS and wasm backends remain "technology preview" and are not in the official binary distributions. Liquid Haskell is maintained ("There is no coordinated roadmap", 2025 release post) and tracks GHC versions. Dependent types beyond erased visible type arguments are unimplemented with no estimate.

## One representative program

A small inventory service: an ADT with a strict field, a type class, a typed effect boundary, STM for shared state, and a type-level route. (sketch)

```haskell
{-# LANGUAGE GHC2024, OverloadedRecordDot #-}
import Control.Concurrent.STM
import qualified Data.Map.Strict as M
import Servant

data Item = Item { name :: Text, qty :: !Int } deriving (Show, Generic)
instance ToJSON Item                                    -- derived from Item's shape

type API = "items" :> Capture "name" Text :> Get '[JSON] Item   -- the route is a type

newtype Store = Store (TVar (M.Map Text Item))

takeOne :: Store -> Text -> STM (Maybe Item)
takeOne (Store tv) n = do
  m <- readTVar tv
  case M.lookup n m of
    Just it | it.qty > 0 -> do
      let it' = it { qty = it.qty - 1 }
      writeTVar tv (M.insert n it' m)                   -- atomic with the read above
      pure (Just it')
    _ -> pure Nothing

server :: Store -> Server API                           -- = Text -> Handler Item, computed from API
server st n = liftIO (atomically (takeOne st n)) >>= maybe (throwError err404) pure
```

What each line leans on: `deriving Generic` + an empty instance ([metaprogramming §4](metaprogramming.md#4-derived-structural-code)); `"items" :> Capture …` as a type interpreted by a type family ([metaprogramming §2](metaprogramming.md#2-typed-routes-servant)); `STM` restricting the transaction to `TVar` effects ([effects §8](effects.md#8-concurrency)); `!Int` preventing a thunk build-up in a long-lived map ([memory §13](memory.md#13-what-can-still-go-wrong)).

## Core ideas

### 1. Types at two levels, with a gap between them

Type families, promoted constructors, `Symbol`/`Natural` literals and GADTs give a rich type-level language, but it is a *separate* language from terms: functions are written twice or bridged with singletons. → [metaprogramming §1](metaprogramming.md#1-type-level-programming)

```haskell
type family F a where F Int = Double; F a = String       -- a type-level function
vshow :: forall a -> Show a => a -> String               -- visible, erased type argument (9.10)
```

### 2. Interfaces as types with many interpreters

Servant's API type drives server, client and docs; `Generic`'s `Rep` drives JSON, equality and shrinking. → [metaprogramming §2](metaprogramming.md#2-typed-routes-servant), [§4](metaprogramming.md#4-derived-structural-code)

### 3. Compile-time code with explicit levels

Template Haskell quotes and splices syntax trees, with a stage restriction and, since 9.14, explicit `import splice` / `import quote`. → [metaprogramming §5](metaprogramming.md#5-template-haskell-compile-time-code-generation)

### 4. Effects as types, and their unresolved semantics

`IO`, transformers, mtl, freer monads, and eight effect libraries; scoped operations (`catch`, `listen`) give different answers in different libraries; the newest winners are typed wrappers over `ReaderT IO`. → [effects §4–6](effects.md#4-higher-order-effects-and-the-semantics-zoo)

### 5. Laziness everywhere

Every lifted type contains ⊥; thunks update in place; space leaks are the characteristic failure; refinements need termination checking to be sound. → [type-system §1](type-system.md#laziness-and-bottom-in-every-type), [memory §13](memory.md#13-what-can-still-go-wrong), [liquid-haskell §4](liquid-haskell.md#4-termination-totality-and-laziness)

### 6. Linearity on arrows, erased

`a %1 -> b` licenses safe in-place arrays, typestate and manual off-heap pools without changing the GC. → [type-system §6](type-system.md#6-linear-types), [memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)

### 7. Refinements as a plugin

Liquid Haskell checks `{v:Int | v > 0}` with Horn constraints and SMT, infers refinements from qualifiers, and turns Haskell functions into proofs with reflection and PLE. → [liquid-haskell](liquid-haskell.md)

### 8. Code shipped by key, data shipped by region

`static e` names closed code by a binary-local key; compact regions ship evaluated data as raw memory; both only between copies of the same binary. → [metaprogramming §8](metaprogramming.md#8-closures-that-cross-machines-staticpointers)

## What to take (options)

- **Interfaces as first-class type-level values with several interpreters** (Servant), and **shape-derived instances with named strategies** (`Generic`, `DerivingVia`).
- **Typed runtime type representations that yield equality evidence** (`TypeRep a`, `eqTypeRep`).
- **Explicit levels for compile-time imports**; **static code plus serialisable environment** for closures, with captures restricted to top level (GHC 10.0's lesson).
- **Analytic effects** (typed capabilities over a direct-style runtime) as the predictable default, with value-level capabilities (Bluefin) for multiple effects of one type; and a **fixed semantics for scoped operations** before handlers ship.
- **STM**, **masking** and **green threads with an I/O manager** as runtime services.
- **Liquid inference + reflection + PLE** as an SMT layer that avoids quantified axioms; termination as the price of soundness under non-strictness.
- **Property-based testing, type-directed search and compile-time checks on optimiser output** (`inspection-testing`) as standard tooling.

## What to leave (options)

- **Two languages (types and terms)** that must be kept in sync by hand or by singletons.
- **Pervasive laziness** as the default evaluation strategy for a language whose users need predictable memory and sound refinements.
- **Extensions as the unit of language evolution**, with features experimental for years.
- **Unchecked optimisation rules and plugin evidence** inside the trusted base.
- **Single-target compilers** for web backends, and the native GC embedded in wasm linear memory.
- **Laws only in documentation.**

## Questions it raises

- Can a language offer Haskell's type-level expressiveness *without* a separate type-level language, i.e. as ordinary functions in a dependently typed core, while keeping Haskell's predictable erasure? (Dependent Haskell's `foreach` vs `forall` table is the clearest statement of the erasure requirement.)
- Should refinements be a plugin layer over a simpler type system (Liquid Haskell) or part of the core types (F\*, Lean subtypes)? LH shows the plugin route lags the host compiler and struggles with type classes.
- Which effect semantics for scoped operations: continuation-based (eff, Heftia), `IO`-based (effectful, Bluefin) or elaboration-based (hefty algebras)? The zoo programs on [effects](effects.md#the-zoo-same-program-different-answers) are ready-made acceptance tests.
- If closures are shipped by content hash rather than binary-local key, does the "captures must be top-level" rule still apply, or can a captured environment be serialised by type (as Cloud Haskell's `Static (Serializable a)` dictionaries do)?
- What is the right default for strictness? Haskell's experience is that laziness gives modularity and costs predictability; `StrictData` per module is the community's partial retreat.

## Pages

- [assessment.md](assessment.md) — this page
- [type-system.md](type-system.md) — ADTs, laziness and ⊥, type classes (dictionaries, coherence, fundeps), higher kinds and ranks, newtypes/`Coercible`/roles, inference with extensions, linear types, soundness holes
- [metaprogramming.md](metaprogramming.md) — type families, `DataKinds`, `TypeLits` and symbols, custom type errors, `RequiredTypeArguments`, Dependent Haskell status, singletons, Servant, records and `Partial`/`Pick`/`Omit`, `Generic`/`DerivingVia`/aeson, Template Haskell and explicit levels, quasi-quoters, plugins, rewrite rules, `Typeable`/`Data`, static pointers, scorecard
- [effects.md](effects.md) — `IO`, transformers/mtl, freer monads, higher-order effects and the semantics zoo, unlifting and `ReaderT IO`, the same program in mtl/polysemy/fused-effects/cleff/effectful/Bluefin/Heftia/eff, delimited-continuation primops, exceptions and masking, STM, `async`, lazy I/O, `ST`
- [liquid-haskell.md](liquid-haskell.md) — refinement types, measures, abstract refinements, plugin and Horn-constraint pipeline, liquid inference, laziness and termination, reflection and PLE, type classes, published costs, limits, comparison with F\* and Dafny
- [runtime.md](runtime.md) — Core/STG/Cmm pipeline, laziness cost model, RTS (green threads, capabilities, I/O manager), JS and wasm backends, FFI, serialization, performance evidence
- [memory.md](memory.md) — heap objects and thunks, generational copying and non-moving GC, pinned memory, space leaks, linear types and off-heap pools, compact regions, wasm/JS heaps, six Rosetta tasks
- [verification.md](verification.md) — types as lightweight proofs, QuickCheck/Hedgehog, laws, hs-to-rocq, Agda2HS, inspection-testing, formal semantics status
- [tooling.md](tooling.md) — GHCup, Cabal/Hackage/Stack/Nix, HLS, GHCi, Haddock and Hoogle (type search), formatters, proposals and stability, LTS, compile times

## Sources

Primary sources, read 2026-12-20 (each page lists exactly what it used):

- **GHC 9.14.2 User's Guide**, https://downloads.haskell.org/ghc/latest/docs/users_guide/: 47 extension pages and 12 chapter pages downloaded and read, a few only skimmed as each page notes (type families, data kinds, poly kinds, GADTs, type literals, type errors, required type arguments, type abstractions/applications, rank and impredicative types, functional dependencies, quantified constraints, roles, linear types, `HasField`/record dot/record update, generics, deriving (via, any-class, standalone, strategies, newtype), default signatures, Template Haskell, static pointers, rewrite rules, representation polymorphism, primitives, strict, FFI, STM, concurrent, Safe Haskell, call stacks, deferred type errors, typed holes, control/table; extending GHC, wasm, JavaScript, runtime control, GHCi (skimmed), profiling (skimmed), concurrency, optimisation (skimmed), code generators, debug info (skimmed)).
- **GHC release notes** 9.6.1, 9.8.1, 9.10.1, 9.12.1, 9.14.1, 9.14.2; **GHC 10.0.1** alpha1 and rc1 announcements (discourse.haskell.org).
- **Haskell 2010 Report**, chapter 1, https://www.haskell.org/onlinereport/haskell2010/haskellch1.html.
- **GHC proposals** #313, #378, #583, #682, #732 (github.com/ghc-proposals/ghc-proposals).
- **Papers read**: "Linear Haskell" (POPL 2018); "Refinement Types for Haskell" (ICFP 2014); "LiquidHaskell: Experience with Refinement Types in the Real World" (Haskell 2014); "Refinement Reflection" (POPL 2018).
- **Liquid Haskell** docs and blog posts (`develop` branch), release list.
- **Libraries**: Servant tutorial and source; effectful, Bluefin, polysemy, fused-effects, cleff, Heftia, eff READMEs and docs; the effect semantics zoo; linear-base; distributed-closure; `GHC.Compact`; `Type.Reflection`; `GHC.TypeLits`; aeson; async; stm; `Control.Exception`; unliftio-core; QuickCheck; Hedgehog; hs-to-rocq; agda2hs; inspection-testing.
- **Status pages**: Serokell Dependent Haskell roadmap (https://ghc.serokell.io/dh, updated 2026-11-30); HLS and cabal-install 2026 release announcements (via search); Hoogle JSON API.
- **Not available**: the GHC GitLab wiki (bot protection blocked automated reads), so GHC commentary pages (heap objects, pointer tagging, Dependent Haskell wiki, JS backend status) were not read; where pages rely on them the text says so.
