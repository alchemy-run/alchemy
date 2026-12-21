# Haskell (GHC): verification

GHC Haskell has no built-in prover and no kernel. Its verification story is a stack of separate tools around an unverified compiler: **types as lightweight proofs** (parametricity, GADTs, phantom types, `ST`-style scoping), **property-based testing** (QuickCheck originated here in 2000 and spawned Hedgehog and state-machine testing), **type-class laws** stated in documentation and checked only by tests, **Liquid Haskell** for SMT-checked refinements, and **translation to proof assistants** (hs-to-coq, now hs-to-rocq; Agda2HS in the other direction). `inspection-testing` checks claims about the *optimiser's output*. There is no official mechanised semantics of GHC Haskell. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Types as lightweight proofs

### Parametricity

A polymorphic type constrains behaviour: a total function `f :: forall a. [a] -> [a]` can only rearrange, drop or duplicate elements, never inspect or invent them ("theorems for free", Wadler 1989). So `map g . f = f . map g` holds for every such `f`. Laziness and `seq` weaken the free theorems (⊥ and `seq` can distinguish functions), which is why they are "lightweight".

### Indexed types and phantom types

GADTs and `DataKinds` make invalid states unrepresentable: a `Vec n a` cannot be indexed out of bounds by a `Fin n`; a `Door 'Open` cannot be locked by a function taking `Door 'Closed`. (sketch)

```haskell
data DoorState = Opened | Closed
data Door (s :: DoorState) = Door String
open  :: Door 'Closed -> Door 'Opened
close :: Door 'Opened -> Door 'Closed
lock  :: Door 'Closed -> IO ()
```

The guarantee is relative to the module boundary (the constructor must be hidden) and to ⊥ (a `Door 'Closed` built with `undefined` type-checks).

### Scoping by rank-2 types

`runST :: (forall s. ST s a) -> a` proves that mutable references cannot escape; Bluefin uses the same device for effect capabilities (see [effects §10](effects.md#10-st-and-rank-2-scoping)). This is the closest thing to a machine-checked *safety* theorem that ordinary Haskell programmers rely on daily.

## 2. Property-based testing

### QuickCheck

**QuickCheck** (Claessen and Hughes, ICFP 2000) states a property as a Haskell function, generates random inputs from the `Arbitrary` class, and **shrinks** a failing input to a minimal counterexample. **(real, `Test.QuickCheck` docs, QuickCheck 2.19.0.0)**

```haskell
prop_reverse :: [Int] -> Bool
prop_reverse xs = reverse (reverse xs) == xs

-- >>> quickCheck prop_reverse
-- +++ OK, passed 100 tests.

prop_reverse_bad :: [Int] -> Bool
prop_reverse_bad xs = reverse xs == xs
-- >>> quickCheck prop_reverse_bad
-- *** Failed! Falsified (after 3 tests and 3 shrinks):
-- [0,1]
```

The docs warn about a type-defaulting trap: `quickCheck $ \x y -> x == y` passes 100 tests because GHCi defaults `x` and `y` to `()`. `Arbitrary` instances can be derived via `Generic` (`genericArbitrary` libraries, `genericShrink` in QuickCheck itself), and functions are generated with the `Function` class so shrunk counterexamples can show a finite function table.

### Hedgehog: integrated shrinking

**Hedgehog** builds shrinking into the generator so shrunk values still satisfy the generator's invariants ("shrinks obey invariants by construction"), and adds abstract **state-machine testing**: a model, a set of commands with preconditions and postconditions, and random sequences (and parallel interleavings) checked against the real system. **(real, Hedgehog README)**

```haskell
prop_reverse :: Property
prop_reverse =
  property $ do
    xs <- forAll $ Gen.list (Range.linear 0 100) Gen.alpha
    reverse (reverse xs) === xs

tests :: IO Bool
tests = checkParallel $$(discover)        -- typed Template Haskell finds the properties
```

`quickcheck-state-machine` provides the same model-based approach for QuickCheck and has been used for linearizability testing of concurrent APIs. Commercial descendants (Quviq's Erlang QuickCheck) and ports (Hypothesis, fast-check, which effect-ts uses) trace back to this line.

## 3. Type-class laws: stated, not checked

Every major class has laws in its documentation, and nothing in GHC checks them. (laws as stated in `base` documentation; sketch of the presentation)

```haskell
-- Functor:  fmap id == id                 fmap (f . g) == fmap f . fmap g
-- Monad:    return a >>= k == k a         m >>= return == m
--           m >>= (\x -> k x >>= h) == (m >>= k) >>= h
-- Semigroup: (x <> y) <> z == x <> (y <> z)
```

Optimisations depend on them: rewrite rules such as `"map/map"` assume functor laws, and library code assumes `Ord` is a total order (`Data.Set` with a lawless `Ord` silently misbehaves; `Double`'s `NaN` breaks `Ord` and `Eq` laws). The checks available are tests (`quickcheck-classes`, `hedgehog-classes` generate law properties for an instance) and Liquid Haskell, whose POPL 2018 evaluation proved Monoid, Functor, Applicative and Monad laws for `Maybe`, list and identity ([liquid-haskell §7](liquid-haskell.md#7-case-studies-and-published-costs)). The effect-library "semantics zoo" ([effects §4](effects.md#4-higher-order-effects-and-the-semantics-zoo)) is the cost of having no stated laws for handlers: the libraries disagree and none can be called wrong.

## 4. Liquid Haskell

Refinement types, measures, termination checking and reflection + PLE, checked by SMT. Full page: [liquid-haskell](liquid-haskell.md).

## 5. Translation to proof assistants

### hs-to-coq (renamed hs-to-rocq)

**hs-to-coq** translates (total) Haskell source into Coq/Rocq definitions, after which properties are proved in Coq. The repository is now named **hs-to-rocq**; its README states the current target as "GHC 9.10.3; Coq 8.20 (default) or Rocq 9.0" and keeps a "paper-claims-audit.md" recording which historical results were recovered on the current revision. Published uses: "Total Haskell is Reasonable Coq" (CPP 2018, examples including a multiset from GHC's implementation and Hutton's razor compiler) and "Ready, set, verify! applying hs-to-coq to real-world Haskell code" (ICFP 2018 experience report), which the README describes as "the verification of the containers library" (which modules, per general knowledge: `Data.Set` and `Data.IntSet`). The method needs *edit files* mapping Haskell constructs and partiality (`error`, non-structural recursion) onto Coq, so the trusted base includes the translator, the edits and the axioms they introduce.

### Agda2HS

**Agda2HS** goes the other way: write in a common subset of Agda and Haskell, prove properties in Agda, and emit readable Haskell. **(real, README)**

> "The goal of this project is *not* to translate arbitrary Agda code to Haskell. Rather it is to carve out a common sublanguage between Agda and Haskell, with a straightforward translation from the Agda side to the Haskell side. This lets you write your program in the Agda fragment, using full Agda to prove properties about it, and then translate it to nice looking readable Haskell code that you can show your Haskell colleagues without shame."

Introduced in "Reasonable Agda is Correct Haskell" (Haskell Symposium 2022). Proofs are erased in the output; the trusted step is the translation and GHC.

## 6. `inspection-testing`: checking the optimiser

GHC's performance depends on optimisations (fusion, specialisation, unboxing) that are not guaranteed. **`inspection-testing`** is a GHC plugin that checks equations and absence claims about the *Core* GHC produces, failing compilation otherwise. **(real, README)**

```haskell
{-# LANGUAGE TemplateHaskell #-}
import Test.Inspection

lhs, rhs :: (a -> b) -> Maybe a -> Bool
lhs f x = isNothing (fmap f x)
rhs f Nothing = True
rhs f (Just _) = False

inspect $ 'lhs === 'rhs
```

```
examples/Simple.hs:20:1: bad1 === bad2 failed:
    LHS:
        bad1 :: Int
        bad1 = I# 4#

    RHS:
        bad2 :: Int
        bad2 = I# 5#

examples/Simple.hs: error:
    inspection testing unsuccessful
          expected successes: 1
         unexpected failures: 1
```

It also checks "the absence of a certain type (useful in the context of list or stream fusion)": a compile-time assertion that no intermediate list survived. This is verification of a *cost* property, which no other tool in this set provides.

## 7. Formal semantics

There is no official, mechanised semantics of GHC Haskell. The Haskell 2010 Report gives "an informal abstract semantics" and translates sugar into a kernel, but "Although the kernel is not formally specified, it is essentially a slightly sugared variant of the lambda calculus with a straightforward denotational semantics" (Report §1.2); it also fixes that "Errors in Haskell are semantically equivalent to ⊥" (§1.3). Beyond the Report, a few published semantics cover subsets (Launchbury's natural semantics for lazy evaluation, 1993; System FC's metatheory for the typed core). GHC's own safety net is `-dcore-lint` (re-type-checking Core after each pass) and an extensive test suite; Core Lint is not a verified kernel, and type-checker plugins and rewrite rules are outside what it can check (plugins supply unchecked `UnivCo` evidence; rules are only type-checked). Liquid Haskell's soundness arguments are relative to its own core calculus (λ^RF in the reflection work), not to GHC.

| Layer | Checked by | Trusted |
| --- | --- | --- |
| Surface type checking | GHC type checker | GHC, extensions, plugins |
| Core well-typedness | `-dcore-lint` | Lint, RULES equality |
| Refinements | Liquid Haskell + SMT | LH, liquid-fixpoint, Z3/cvc5, `assume`/`lazy` |
| Functional correctness (translated) | Coq/Rocq or Agda | Translator, edit files, GHC for the compiled code |
| Optimiser output | `inspection-testing` | GHC's Core printer and equality |
| Behaviour | QuickCheck / Hedgehog | Generators' coverage |

## What to take (options)

- **Property-based testing as a first-class verification tier** with integrated shrinking and model-based state-machine tests. It is the cheapest evidence and applies to effectful code the prover cannot reach.
- **Laws as checkable artefacts**: Haskell states laws only in prose; an option is to make a class's laws part of its declaration so that law-test generation (and proof obligations, where a prover exists) are automatic.
- **Compile-time assertions about generated code** (`inspection-testing`): equalities between definitions after optimisation and "this type does not appear", so performance claims are checked like types.
- **A common sublanguage with a proof assistant** (Agda2HS) as a route for verified kernels of an application.

## What to leave (options)

- **An unverified compiler with unchecked optimisations** (RULES, plugin evidence) as the base of all verification.
- **Laws only in documentation**: the effect-library disagreements show what it costs.
- **⊥ in every type**, which forces every proof tool (LH, hs-to-coq) to add totality or termination layers.

## Questions it raises

- If a new language has a kernel and SMT, does it still want QuickCheck-style testing in the same toolchain? GHC's experience suggests yes: properties are written long before proofs and catch most bugs.
- Should `inspection-testing`-style claims about compiled code be part of a codebase's gates (diff gates in the Ship sense)?

## Sources

All read 2026-12-20.

- `Test.QuickCheck` Hackage docs, QuickCheck-2.19.0.0 (introduction, failure output, defaulting warning).
- Hedgehog README, https://github.com/hedgehogqa/haskell-hedgehog (features, example).
- hs-to-rocq README, https://github.com/plclub/hs-to-coq (current target, papers, audit note).
- agda2hs README, https://github.com/agda/agda2hs.
- inspection-testing README, https://github.com/nomeata/inspection-testing (synopsis, failure output, capabilities).
- GHC 9.14.2 User's Guide §7.3.4 (plugin evidence) and §6.19.1 (rewrite rules are not verified).
- Haskell 2010 Report, chapter 1 (https://www.haskell.org/onlinereport/haskell2010/haskellch1.html): informal semantics, the kernel, errors as ⊥.
- Vazou et al., POPL 2018 (laws proved with LH).
- Not read: the QuickCheck ICFP 2000 paper, "Theorems for free!", the CPP 2018 and ICFP 2018 hs-to-coq papers, the Agda2HS paper, Launchbury 1993, and `quickcheck-state-machine` / `quickcheck-classes` docs; statements about them are from the cited READMEs or general knowledge.
