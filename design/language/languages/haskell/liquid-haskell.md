# Liquid Haskell: refinement types for GHC

Liquid Haskell (LH) adds **refinement types** to Haskell: a type such as `{v:Int | v > 0}` is an ordinary Haskell type (`Int`) plus a logical predicate the value must satisfy. Specifications live in special comments `{-@ … @-}`, so the program still compiles with plain GHC. LH runs as a **GHC plugin** after type checking, turns each module into **Horn constraints** (implications with unknown predicates), and solves them with its own fixpoint engine, `liquid-fixpoint`, which asks an **SMT solver** (Z3 by default, cvc5 supported) to decide each implication. Unknown refinements are *inferred* from a set of candidate predicates (**qualifiers**); that inference is what "liquid" means. With **refinement reflection** and **proof by logical evaluation (PLE)**, ordinary Haskell functions become proofs. It is the most mature retrofit of SMT-backed verification onto an existing lazy, polymorphic language, and its record of what laziness and type classes cost is the main reason it is in this research set. Back to [overview](overview.md).

Version read: `liquidhaskell` releases up to v0.9.14.1 (GitHub, 2026-05-07; Hackage 0.9.10.1.2 announced 2025-03-20), repository `develop` branch docs as of 2026-12-20. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. F\*'s and Dafny's SMT use are researched in parallel in `languages/fstar/` and `languages/dafny/`.

---

## 1. Refinement types in one example

### A refined signature

A refinement type `{v:T | p}` is the set of values `v` of Haskell type `T` for which predicate `p` holds. A function type can name its arguments and mention them in later refinements. **(real, LH docs "Writing Specifications")**

```haskell
{-@ incr :: x:{v: Int | v > 0} -> {v: Int | v > x} @-}
incr   :: Int -> Int
incr x = x + 1
```

The checker generates the **verification condition** (VC) "if `x > 0` and `v = x + 1` then `v > x`" and asks the SMT solver to prove it.

### A real error message

The plugin post (2020) shows the error format, which is still current: the inferred type of an expression, the required type, and the context of local facts. **(real, LH blog "LiquidHaskell is a GHC Plugin")**

```haskell
{-@ type Pos = {v:Int | 0 < v} @-}
{-@ incr :: Pos -> Pos @-}
incr :: Int -> Int
incr x = x - 1
```

```
**** LIQUID: UNSAFE ************************************************************
/Users/rjhala/research/lh-demo/src/Demo/Lib.hs:7:1: error:
    Liquid Type Mismatch
    .
    The inferred type
      VV : {v : GHC.Types.Int | v == x - 1}
    .
    is not a subtype of the required type
      VV : {VV : GHC.Types.Int | 0 < VV}
    .
    in the context
      x : {v : GHC.Types.Int | 0 < v}
  |
7 | incr x = x - 1
```

A caller that cannot establish the precondition fails at the call, and a guard fixes it, because the branch condition enters the context: **(real, same post)**

```haskell
bump n = incr n                 -- error: inferred {v == n}, required {0 < VV}, context n : Int
bump n | n > 0     = incr n     -- SAFE (2 constraints checked)
       | otherwise = 0
```

Refinements cross packages: a library's specifications ship with it, and a client in another package is checked against them on a normal `cabal build`.

## 2. The specification language

### Aliases, holes and failing specs

**(real, "Writing Specifications")**

```haskell
{-@ type Gt N = {v: Int | N < v} @-}         -- value parameters are upper case
{-@ type SortedList a = [a]<{\fld v -> (v >= fld)}> @-}

{-@ plus1 :: x:_ -> {v:_ | v > x} @-}        -- type hole: Haskell type taken from the signature
{-@ five :: {v:Int | _} @-}                   -- refinement hole: predicate inferred

{-@ fail unsafe @-}                           -- assert that this definition must NOT verify
{-@ unsafe :: () -> { 0 == 1 } @-}
```

Holes in *exported* signatures are replaced by `true` before checking, because "the inferred predicate would only cover the arguments used in the module, while other modules could pass any argument".

### Measures

A **measure** is a Haskell function on one data type, structurally recursive, lifted into the logic. LH strengthens the data constructors with it, so every list carries its `len`. **(real)**

```haskell
{-@ measure llen @-}
llen        :: [a] -> Int
llen []     = 0
llen (x:xs) = 1 + llen xs
-- refines (:) and [] with llen, and gives llen :: xs:[a] -> {v:Int | v == llen xs}

{-@ data LL a = BXYZ { size  :: {v: Int | v > 0 }
                     , elems :: {v: [a] | (len v) = size } } @-}
```

The logic itself is quantifier-free: linear arithmetic, equality, uninterpreted functions, `if`, sets/maps/bags via SMT theories. The documented grammar allows multiplication only by a constant (`c * e`); non-linear facts need lemmas or `assume`s.

### Abstract and bounded refinements

An **abstract refinement** is a predicate *parameter* of a type, so a container can carry a relation between its elements. This is how sortedness, binary-search-tree order and dependent pairs are stated. **(real, `tests/pos/Map.hs` as quoted in the docs)**

```haskell
{-@
data Map k a <l :: k -> k -> Bool, r :: k -> k -> Bool>
  = Tip
  | Bin (sz    :: Size)
        (key   :: k)
        (value :: a)
        (left  :: Map <l, r> (k <l key>) a)
        (right :: Map <l, r> (k <r key>) a)
@-}
{-@ type OMap k a = Map <{\root v -> v < root}, {\root v -> v > root}> k a @-}

{-@ incrPair :: Int -> (x::Int, {v:Int | x <= v}) @-}     -- dependent pair, desugars to an abstract refinement
```

**Bounded refinements** (ICFP 2015) add Horn implications between abstract refinements, for example "composing two functions whose refinements are related"; the docs admit "the best documentation for these two advanced features is the relevant papers".

## 3. How it is implemented

### Pipeline

```
Haskell + {-@ specs @-}
   │  GHC: parse, rename, typecheck (LH hooks in at the end of type checking, as a plugin)
   ▼
GHC Core (typed, A-normal form)
   │  LH: refinement type checking → subtyping constraints Γ ⊢ {v | p} <: {v | q}
   ▼
Horn clauses with unknowns κ (one per hole / un-annotated binder)
   │  liquid-fixpoint: predicate abstraction over qualifiers (fixpoint iteration)
   ▼
SMT queries (SMT-LIB) to Z3 or cvc5: "is  Γ ∧ p ⇒ q  valid?"
   ▼
SAFE / UNSAFE with the failing constraint mapped back to source
```

Since 2020 LH is a plugin (`ghc-options: -fplugin=LiquidHaskell`), which gave it per-module incrementality, package-level specs and IDE integration. Until the 2025 release it re-parsed and re-typechecked modules internally; the 2025 release "uses the AST after type checking … for all purposes" (Tweag release post). Each LH release supports specific GHC versions (release tags are named after them, e.g. `v0.9.14.1`), and Tweag published a quantification of per-GHC-upgrade costs because the plugin consumes GHC's internal API.

### Liquid type inference: what is inferred vs annotated

Liquid inference (Rondon, Kawaguchi, Jhala, PLDI 2008) solves unknown refinements as **conjunctions of qualifiers**: templates such as `v > 0`, `v = a + 100`, `len v = len xs`. Qualifiers come from `.hquals` files, `{-@ qualif … @-}` declarations, and are *scraped* from every user signature, measure body and data declaration. The fixpoint starts with all qualifiers and drops those that are not implied, so the result is the strongest conjunction of the given qualifiers.

**(real, docs "Specifying Qualifiers")**

```haskell
{-@ qualif Foo(v:Int, a: Int) { v = a + 100 } @-}
```

| Inferred | Annotated |
| --- | --- |
| Refinements of local `let`/`where` binders, lambda arguments, intermediate expressions | Top-level signatures that other code relies on (exported holes become `true`) |
| Instantiations of polymorphic and abstract refinements at call sites | Measures, reflected functions, refined data definitions |
| Loop invariants (recursive local functions) as long as qualifiers suffice | Termination metrics when the first argument is not the decreasing one |
| Default termination metric: the first argument with a size measure | Lemmas: the user calls them explicitly (`?`, `where` bindings) |

The published annotation costs (§7) are the evidence that this split works for library code: specifications about 2 lines per function, hints about 3.5% of code.

## 4. Termination, totality and laziness

### Why laziness broke soundness

The 2013 post "LiquidHaskell Caught Telling Lies!" shows the problem. Under lazy evaluation a binder may never be evaluated, so a refinement on it is not a fact. **(real, abridged)**

```haskell
{-@ divide :: n:Int -> d:{v:Int | v /= 0} -> Int @-}
{-@ foo :: n:Int -> {v:Nat | v < n} @-}
foo n | n > 0     = n - 1
      | otherwise = foo n            -- diverges for n <= 0

explode = let z = 0
          in  (\x -> 2013 `divide` z) (foo z)
```

LH reasoned "`z == 0`, `x : Nat`, `x < z`" — an inconsistent context — so the `divide` call looked like dead code and the program was declared safe. Because `foo z` is never forced, the program crashes with divide-by-zero. The post's diagnosis: under laziness `{n:Int | 0 <= n}` "*actually* means `(n = ⊥) || (0 <= n)`".

### The fix: stratification by termination

"Refinement Types for Haskell" (ICFP 2014) labels each binder as possibly diverging (`Div`), reducing to weak head normal form (`Wnf`), or to a finite value (`Fin`). Refinements of possibly-diverging binders are *omitted* from VCs; to keep precision, LH proves most functions terminate. **(real, ICFP 2014 §2)**

```
(| x : {v:B | r} |)  =  true        if B is a Div type
                     =  r[x/v]      otherwise
```

Termination checking is therefore on by default. Metrics are inferred (the first argument with a size measure) or written. **(real, "Writing Specifications")**

```haskell
{-@ reverseAcc :: L a -> xs:L a -> L a / [llen xs] @-}
{-@ merge :: Ord a => xs:L a -> ys:L a -> L a / [llen xs + llen ys] @-}
{-@ ack :: m:Int -> n:Int -> Nat / [m, n] @-}          -- lexicographic
{-@ isEven :: n:Nat -> Bool / [n, 0] @-}               -- mutual recursion via a ghost component
{-@ isOdd  :: n:Nat -> Bool / [n, 1] @-}
```

A typical termination failure is a missing non-negativity fact about the measure: **(real)**

```
Liquid Type Mismatch
The inferred type
  VV : {v : Foo a | fooLen v == myLen xs && v == Foo xs}
is not a subtype of the required type
  VV : {VV : Foo a | fooLen VV < fooLen ?a && fooLen VV >= 0}
```

### Escape hatches and what they cost

`{-@ lazy foo @-}` disables termination checking for `foo`, and the docs spell out the consequence: a `lazy` definition of type `{ false }` "effectively makes all checks in the rest of the module to pass". **Totality** is checked by giving `error` the precondition `false`, so every incomplete pattern match is an error unless provably unreachable. The older *global* `invariant` declarations are documented as "*unsound*" and superseded by `using` (local invariants that are proved at constructors).

### Positivity and stratified types

Since a reflected recursive type with a negative occurrence can prove `false`, LH runs a **positivity check** and rejects such types; **(real)**

```haskell
data Evil a = Very (Evil a -> a)
{-@ bad :: Evil Bot -> Bot @-}
bad (Very f) = f (Very f)
{-@ worse :: Bot @-}
worse = bad (Very bad)         -- rejected by the positivity checker
```

and admits a controlled exception, **stratified types**, whose recursive occurrences are indexed by strictly smaller `Ix` values (used for step-indexed semantics of lambda calculi).

## 5. Refinement reflection and PLE: Haskell as a theorem prover

### Reflection

`{-@ reflect f @-}` creates an uninterpreted function `f` in the logic and strengthens the Haskell `f`'s result type with its own definition, so each *call* of `f` in a proof unfolds it once. A proof is a Haskell function returning `()` (aliased `Proof`) whose refinement is the theorem; recursion is induction, case splits are case analysis. **(real, "Haskell as a Theorem Prover", 2016)**

```haskell
{-@ reflect fib @-}
{-@ fib :: i:Nat -> Nat / [i] @-}
fib i | i == 0 = 0 | i == 1 = 1 | otherwise = fib (i-1) + fib (i-2)

{-@ fibUp :: i:Nat -> {fib i <= fib (i+1)} @-}
fibUp i
  | i == 0    = fib 0 <. fib 1 *** QED
  | i == 1    = fib 1 <=. fib 1 + fib 0 <=. fib 2 *** QED
  | otherwise =   fib i
              ==. fib (i-1) + fib (i-2)
              <=. fib i     + fib (i-2) ∵ fibUp (i-1)
              <=. fib i     + fib (i-1) ∵ fibUp (i-2)
              <=. fib (i+1)
              *** QED

{-@ fMono :: f:(Nat -> Int) -> fUp:(z:Nat -> {f z <= f (z+1)})
          -> x:Nat -> y:{Nat|x < y} -> {f x <= f y} / [y] @-}       -- higher-order theorem
```

### PLE: proof by logical evaluation

**PLE** (POPL 2018) automates the equational chains: it puts each reflected function in *guard normal form* (`pᵢ ⇒ f x = bᵢ`), repeatedly unfolds applications whose guard the SMT solver proves true, and stops at a fixpoint. The paper proves it complete for equational proofs built from unfoldings and terminating "under certain conditions readily met in practice". With `{-@ LIQUID "--ple" @-}` the proofs shrink to their induction skeleton: **(real, POPL 2018 Fig. 1)**

```haskell
app_assoc :: AppendAssoc          -- xs ++ (ys ++ zs) == (xs ++ ys) ++ zs
app_assoc [] ys zs     = ()
app_assoc (x:xs) ys zs = app_assoc xs ys zs

map_fusion :: MapFusion
map_fusion f g []     = ()
map_fusion f g (x:xs) = map_fusion f g xs
```

The paper's contrast with Dafny and F\*, which encode a recursive function as a quantified axiom: "the automation offered by axioms is a bit of a devil's bargain, as axioms render VC checking undecidable, and in practice automatic axiom instantiation can easily lead to infinite 'matching loops'", which those tools control with triggers or *fuel*. Its example from the Dafny benchmarks fails in a fuel-based tool when fuel is below 3: **(real)**

```haskell
pos n | n < 0     = 0
      | otherwise = 1 + pos (n-1)
test :: y:{y > 5} -> {pos n = 3 + pos (n-3)}
test _ = ()            -- PLE: no fuel, terminates, proves it
```

Later additions: `--ple-local` with `automatic-instances`, `--ple-with-undecided-guards` and `pleUnfold`, `rewrite`/`rewriteWith` (oriented lemmas, experimental, the REST paper ECOOP 2022), inductive predicates as refined GADTs ("very_experimental"), relational signatures (two runs of a function, experimental), opaque reflection of functions whose bodies mention unreflected symbols, and since 2025 experimental reflection of lambdas.

### Proofs at run time

Proof terms are never evaluated: "relying upon laziness to not actually evaluate the proof", or a `RULES` pragma rewriting each proof to `()`. The POPL paper notes the rule is sound only because proofs are total. Laziness, which broke soundness in §4, here makes proofs free.

## 6. Type classes

Type classes are the largest gap. The legacy mechanism refines a class's methods once and refines instances separately (`{-@ instance Compare Int where cmax :: Odd -> Odd -> Odd @-}`), with the restriction that "`liquidHaskell` does not allow refining instances of refined classes". The 2025 release post lists "repairing the support for type classes" as needed work because it "would allow functions to be verified even if they use type classes, which is a large subset of Haskell today". The December 2026 docs describe a `--typeclass` mode in which method types are derived from Haskell signatures and laws are stated as refined methods: **(real)**

```haskell
{-@ LIQUID "--typeclass" @-}
class MyEq a => MyVEq a where
  {-@ lawRefl :: v:a -> {eq v v == True} @-}
  lawRefl :: a -> ()

instance VSemigroup PNat where
  lawAssociative Z     _ _ = ()
  lawAssociative (S p) m n = lawAssociative p m n     -- needs --aux-inline
```

The POPL 2018 evaluation verified Monoid, Functor, Applicative and Monad laws for `Maybe`, list and identity this way, but through explicit instance functions rather than arbitrary class-polymorphic client code.

## 7. Case studies and published costs

### ICFP 2014: termination over 10 KLOC

**(real, ICFP 2014 Table 1)**

| Module | LOC | Functions | Recursive | Marked diverging | Termination hints | Time (s) |
| --- | --- | --- | --- | --- | --- | --- |
| GHC.List | 309 | 66 | 34 | 5 | 0 | 14 |
| Data.List | 504 | 97 | 50 | 2 | 6 | 11 |
| Data.Map.Base | 1396 | 180 | 94 | 0 | 12 | 175 |
| Data.Set.Splay | 149 | 35 | 17 | 0 | 7 | 26 |
| Bytestring | 3505 | 569 | 154 | 8 | 73 | 285 |
| Vector-Algorithms | 1218 | 99 | 31 | 0 | 31 | 85 |
| Text | 3128 | 493 | 124 | 5 | 44 | 481 |
| **Total** | **10209** | **1539** | **504** | **20** | **173** | **1080** |

Headline claims: 96% of recursive functions proved terminating, "a modest 1.7 lines of termination-annotations per 100 lines of code", the default metric sufficient for 65.7%. Machine: Xeon X5600, 32 GB; no benchmark above 1 GB.

### Haskell Symposium 2014: real-world properties

Across 11,512 lines in 56 modules (the libraries above plus HsColour and XMonad's StackSet), 1,975 lines of specification; "the total overhead due to hints, i.e. the sum of Annot and Qualif, is 3.5% of LOC". The study found a real bug in `Data.Text`'s `mapAccumL`, which could write past an array bound. Its listed limitations remain recognisable in 2026: ghost parameters, imprecision on bit operations and fixed-width integers (linear arithmetic over unbounded integers), higher-order functions needing manual specialisation (`sum . map length`), functions-as-data (stream fusion) not measurable, lazy `where` binders flagged as unsafe, and error messages over A-normalised intermediate variables.

### POPL 2018: reflection and PLE

**(real, POPL 2018 Table 1, selected rows)**

| Benchmark | Impl (lines) | Spec | Proof without PLE | Time | Proof with PLE | Time | SMT queries with PLE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fibonacci | 7 | 10 | 38 | 2.74 s | 16 | 1.92 s | 79 |
| Monoid laws | 33 | 50 | 109 | 4.47 s | 33 | 4.22 s | 209 |
| Applicative laws | 62 | 110 | 241 | 12.00 s | 74 | 10.00 s | 1090 |
| Unification | 51 | 60 | 85 | 4.77 s | 21 | 5.64 s | 422 |
| Concurrent sets | 597 | 329 | 339 | 40.10 s | 229 | 40.70 s | 861 |
| **Total** | **1176** | **1279** | **1524** | **148.76 s** | **638** | **150.88 s** | **4068** |

"PLE drastically reduces the proof effort: by a factor of 2−5×", with verification time unchanged overall even though SMT queries rise from 1,626 to 4,068. Specifications are about as large as implementations in this suite (1,279 vs 1,176 lines), which is the realistic cost of *functional correctness* as opposed to safety.

## 8. Limits

| Limit | Status (Dec 2026) |
| --- | --- |
| Type classes | Legacy support partial; `--typeclass` mode in progress; repair named as priority (2025) |
| Local recursive definitions cannot be reflected | Open (issue #2480 cited in the 2025 post) |
| Logic is first-order, linear arithmetic; non-linear and bit-vector facts need lemmas or `assume` | By design; real-world paper names it |
| `lazy`, `assume`, global `invariant` are unchecked and can make a module vacuous | Documented |
| Proof stability: results depend on SMT heuristics and LH's constraint generation; the 2025 post notes per-GHC-upgrade breakage and lists improving "error messages, and its tracing and logging" | Partially quantified (Tweag upgrade-cost post); no published study of SMT-version brittleness was found |
| Coupling to GHC internals: each GHC release needs an LH release | Ongoing; release tags per GHC version |
| "There is no coordinated roadmap for Liquid Haskell" | 2025 release post |
| Performance: whole-module SMT checking; minutes for multi-thousand-line modules in the 2014 tables | No recent numbers found |

## 9. Comparison with F\* and Dafny

| | Liquid Haskell | F\* | Dafny |
| --- | --- | --- | --- |
| Host | Retrofit to GHC Haskell (lazy, type classes, existing libraries) | Designed together with its logic | Designed together with its logic |
| Where specs live | Comments; plain GHC ignores them | Types | Contracts (`requires`/`ensures`) |
| Unknown predicates | Inferred from qualifiers (liquid inference) | Written or inferred by unification | Written (loop invariants needed) |
| Recursive functions in the logic | Reflected; unfolded by PLE without quantifiers | Encoded as axioms with fuel | Encoded as axioms with fuel/triggers |
| Termination | Required for soundness under laziness; inferred metric | Required (total by default) | Required (`decreases`, often inferred) |
| Proof style | Haskell functions returning `()` plus equational combinators | Lemmas, tactics, SMT | Lemmas, calc blocks, SMT |
| Trusted base | LH, liquid-fixpoint, SMT, GHC's Core | F\*, SMT | Dafny, Boogie, SMT |

Details of F\*'s and Dafny's encodings are on their own pages (`languages/fstar/`, `languages/dafny/`); the PLE paper's comparison above is the authors' position, not a neutral benchmark.

## What to take (options)

- **Refinements as a separable layer** checked by a plugin over an existing type system, so code compiles without the verifier. Cost: the verifier is always catching up with the host compiler.
- **Liquid inference from qualifiers** for local binders, with explicit signatures at module boundaries and exported holes defaulting to `true`. Cost: qualifier choice limits what is inferred.
- **Reflection + PLE instead of quantified axioms**: user functions enter the logic as definitions unfolded by guarded evaluation, avoiding matching loops and fuel.
- **Termination as the price of sound refinements under laziness or any non-strict construct** (lazy bindings, thunks, generators). A strict language avoids most of this; a language with lazy fields or effects that may not run needs the stratification idea.
- **Measures that refine constructors** (length, size, elements) as the cheapest way to state container invariants.
- **Proofs erased by construction** (`()`-typed, total, never forced).

## What to leave (options)

- **Specifications in comments** with a separate name-resolution story (the 2025 overhaul of LH's name resolution exists because of it).
- **Unsound escape hatches without tracking** (`lazy`, `assume`, global `invariant`): Lean-style named axioms visible to `#print axioms` are the alternative (see `languages/lean4/verification.md`).
- **Type classes added after the fact.**

## Questions it raises

- If refinements and dependent types coexist, which facts go to SMT (decidable fragment) and which to a kernel? LH's answer is "SMT for everything, Haskell recursion for induction"; Lean's is "kernel for everything, SMT as a tactic that emits proofs".
- Is liquid inference (strongest conjunction of qualifiers) a good default for IAM-style facts, where the qualifiers could be generated from effect rows?
- Can PLE-style guarded unfolding be the default evaluation strategy for a verifier's definitional unfolding?

## Sources

All read 2026-12-20.

- LH documentation, `docs/mkDocs/docs/` on the `develop` branch of https://github.com/ucsd-progsys/liquidhaskell, read in full: `specifications.md` (all annotation forms, measures, abstract refinements, termination, lemmas, stratified types, grammar, qualifiers, relational types), `papers.md`; `options.md` read for the Theorem Proving, PLE and Typeclasses sections and the section list; `index.md`, `install.md`.
- LH blog posts (same directory): "LiquidHaskell Caught Telling Lies!" (2013-11-23) and "Getting To the Bottom" (2013-12-02) on laziness; "Haskell as a Theorem Prover" (2016-09-18) on reflection; "LiquidHaskell is a GHC Plugin" (2020-08-20) for error messages and packaging; "A hundred pull requests for Liquid Haskell" (2025-03-20, also on the Tweag blog).
- Release list via the GitHub API (latest tag v0.9.14.1, 2026-05-07).
- Vazou, Seidel, Jhala, Vytiniotis, Peyton Jones, "Refinement Types for Haskell", ICFP 2014, https://ranjitjhala.github.io/static/refinement_types_for_haskell.pdf: abstract, §2 (lazy evaluation and stratification), §5 evaluation and Table 1 read in full.
- Vazou, Seidel, Jhala, "LiquidHaskell: Experience with Refinement Types in the Real World", Haskell Symposium 2014, https://ranjitjhala.github.io/static/real_world_liquid.pdf: §7 (results, limitations, Table 1) and the `Text` bug section.
- Vazou, Tondwalkar, Choudhury, Scott, Newton, Wadler, Jhala, "Refinement Reflection: Complete Verification with SMT", POPL 2018, https://ranjitjhala.github.io/static/refinement_reflection.pdf: §2 (overview, soundness and laziness, PLE vs axiomatization) and §7 (evaluation) read in full; formal sections skimmed.
- GHC 9.14.2 User's Guide §7.3.4 (type-checker plugins), for the plugin mechanism LH relies on.
- Not read: the PLDI 2008 "Liquid Types" paper (inference description above follows the ICFP 2014 and docs summaries); the ESOP 2013 abstract refinements and ICFP 2015 bounded refinements papers; Tweag's 2024 upgrade-cost and 2025 refactoring posts (cited via the 2025 release post).
