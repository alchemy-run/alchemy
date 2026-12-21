# Agda: runtime

Agda is checked first and run second, and running is delegated: the compiler lowers checked terms to a small untyped intermediate language (**treeless** syntax) and hands it to a backend. The official backends are GHC Haskell (`MAlonzo`, the default) and JavaScript; agda2hs produces readable Haskell from a restricted fragment; agda2lambox (new, built on 2.9.0) emits MetaCoq λ□ so the verified Peregrine pipeline can produce WASM, C, LLVM, Rust, OCaml and more; agda2rust and agda2scheme are prototypes. Types, proofs, `@0` and irrelevant arguments and erasable types are removed on the way. Memory is the host's: GHC's or JavaScript's garbage collector. Back to [overview](overview.md); memory is on [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Pipeline

**(real, manual "Core language")**

```text
  *.agda file
     ==[ parser (Lexer.x + Parser.y) ]==>
  Concrete syntax
     ==[ nicifier (Syntax.Concrete.Definitions) ]==>
  'Nice' concrete syntax
     ==[ scope checking (Syntax.Translation.ConcreteToAbstract) ]==>
  Abstract syntax
     ==[ type checking (TypeChecking.Rules.*) ]==>
  Internal syntax
     ==[ Agda.Compiler.ToTreeless ]==>
  Treeless syntax
     ==[ different backends (Compiler.MAlonzo.*, Compiler.JS.*, ...) ]==>
  Source code
     ==[ different compilers (GHC compiler, ...) ]==>
  Executable
```

Treeless syntax is in A-normal form ("all the case expressions are targeting a *single* variable, and all alternatives may only peel off one constructor"), uses case expressions rather than case trees, and drops datatype parameters. Checked modules are cached in `.agdai` **interface files** (case trees, solved implicits, with hash-consed sharing), which are also the input to compilation. Backends are plugins: `Agda.Compiler.Backend` exposes the API, 2.7 added a hook for "custom pipelines in compiler backends", and third-party backends (agda2hs, agda2lambox, agda2rust) are separate executables that link Agda as a library.

---

## 2. Backends

| Backend | Status (Dec 2026) | Output | Use |
| --- | --- | --- | --- |
| GHC (`--compile`/`--ghc`, "MAlonzo") | official, default | Haskell modules `MAlonzo.Code.*`, compiled by `ghc` | Running Agda programs; Agda's own tooling |
| JavaScript (`--js`) | official, low usage | ES6 modules `jAgda.M.mjs` (CJS/AMD deprecated in 2.9) | Browser/Node |
| agda2hs | Agda org, active (v1.5, for Agda 2.9.0) | readable Haskell from a "common sublanguage" | Verified Haskell libraries |
| agda2lambox | Agda org, active (built on 2.9.0) | MetaCoq λ□ for Peregrine → WASM, C, LLVM, OCaml, CakeML, Rust, Koka, Lean, F# | Verified extraction |
| agda2rust (omelkonian) | WIP, last push 2024-08 | Rust | Prototype |
| agda2scheme (Cockx) | prototype | Scheme (Chez) | Teaching/experiments |
| agda-core | WIP | (a checker, not a compiler) | Double-checking |
| HTML, LaTeX, Forester, dot, typst | official | documents | Literate output |

### GHC backend (MAlonzo)

MAlonzo emits Haskell in which every Agda definition is a Haskell function, inserting `unsafeCoerce` "everywhere it's needed" (`MAlonzo/Coerce.hs`) where Agda's dependent types exceed Haskell's (generated names like `d76`, so profiles need `agda-ghc-names` to read). Built-ins compile to Haskell types: **(real, manual "FFI")**

| Agda built-in | Haskell type |
| --- | --- |
| `NAT` | `Integer` |
| `INTEGER` | `Integer` |
| `STRING` | `Data.Text.Text` |
| `CHAR` | `Char` |
| `BOOL` | `Bool` |
| `FLOAT` | `Double` |

Evaluation is lazy, inherited from GHC. `--ghc-strict-data` makes constructor fields strict; `--ghc-strict` "generates mostly strict code" (GHC 9+); `primForce` compiles to `seq`; `--ghc-trace` instruments calls (2.9).

### JavaScript backend

The JavaScript backend compiles treeless terms to curried JavaScript functions, and built-in naturals to `BigInt`. Its history is thin: issue #5607 "Retire the JS backend?" (2021) opened with "I've found some bugs in the JS backend that suggest to me that this backend is not used a lot"; it was kept ("So, don't retire") after users spoke up. 2.8 added ES6 modules and dropped a buggy unused-argument optimisation; 2.9 switched data representation from Scott-encoded closures to string-tagged arrays (PR #8720). The issue that motivated that change explained the old cost: "every case split creates a fresh object with all branches as closures", and "tail-recursive functions that pattern match cannot benefit from TCO"; no benchmark numbers were given.

What the source shows (Agda master, `src/full/Agda/Compiler/JS/Compiler.hs` and `lib/prim/Agda/Builtin/List.agda`):

```agda
{-# COMPILE JS  List = function(x,v) {
  if (x.length < 1) { return v["[]"](); } else { return v["_∷_"](x[0], x.slice(1)); }
} #-}
{-# COMPILE JS [] = Array() #-}
{-# COMPILE JS _∷_ = function (x) { return function(y) { return [x].concat(y); }; } #-}
```
**(real)** Built-in lists are JavaScript arrays: every cons copies the tail (`[x].concat(y)`) and every match copies it again (`x.slice(1)`), so a list traversal is quadratic. 

```haskell
-- `let x = t in e` is compiled to `(x => e[x()/x])(() => t)` so that `t`
-- is only evaluated inside the body
T.TLet T.NonStrict t e -> do
  t' <- Lambda 0 <$> go t
  e' <- substShift 1 1 [Apply (Local (LocalId 0)) []] <$> go e
  return $ Apply (Lambda 1 e') [t']
```
**(real, abridged)** Evaluation is strict; a non-strict `let` becomes a zero-argument function that is called at each use and not memoised, so a shared lazy binding may be recomputed (my reading of the code; no documentation states this). The `♯` of musical coinduction compiles to a self-replacing memoising thunk. `Float` primitives had JS-specific bugs (2.8 fixed "`primFloatRound` broken in JS"). The standard library has no `COMPILE JS` pragmas, so its `IO` does not run on the JS backend; a JS program supplies its own postulates.

| JS backend fact | Source |
| --- | --- |
| `Nat`/`Int` are `BigInt` | `agda-rts.mjs`, PR #7583 |
| Constructors: string-tagged arrays since 2.9 | 2.9.0 notes, PR #8720 |
| No tail-call handling found | issue #8398 discussion; source search |
| Built-in lists as arrays with O(n) cons | `Agda.Builtin.List` |
| Unknown primitives warn (`UnknownJSPrimitive`, 2.9) | 2.9.0 notes |
| `primForce`/`primForceLemma` appear both in a commented-out "missing" block and in the primitives list; which applies was not verified | `Compiler.hs` lines ~886/980 |

### agda2hs: a common sublanguage

agda2hs is "not to translate arbitrary Agda code to Haskell. Rather it is to carve out a common sublanguage between Agda and Haskell". Users mark definitions with `{-# COMPILE AGDA2HS f #-}`, enable `--erasure`, use the `agda2hs-base` prelude ("Using Agda's standard library with agda2hs is not supported"), and get Haskell a reviewer can read. **(real, Cockx et al., Haskell '22, Fig. 1, Agda side)**

```agda
data Tree (@0 l u : Nat) : Set where
  Leaf : (@0 pf : l ≤ u) → Tree l u
  Node : (x : Nat) → Tree l x → Tree x u → Tree l u
{-# COMPILE AGDA2HS Tree #-}

insert : {@0 l u : Nat} (x : Nat) → Tree l u
       → @0 (l ≤ x) → @0 (x ≤ u) → Tree l u
insert x (Leaf _) l≤x x≤u = Node x (Leaf l≤x) (Leaf x≤u)
insert x (Node y l r) l≤x x≤u =
  case compare x y of λ where
    (LT x≤y) → Node y (insert x l l≤x x≤y) r
    (EQ x≡y) → Node y l r
    (GT y≤x) → Node y l (insert x r y≤x x≤u)
{-# COMPILE AGDA2HS insert #-}
```

```haskell
data Tree = Leaf
          | Node Natural Tree Tree

insert :: Natural -> Tree -> Tree
insert x Leaf = Node x Leaf Leaf
insert x (Node y l r)
  = case compare x y of
        LT -> Node y (insert x l) r
        EQ -> Node y l r
        GT -> Node y l (insert x r)
```
**(real, same figure, Haskell side; the extracted PDF text shows `EQ -> Node x l r`, which I take to be a typo or extraction error)**

Restrictions from the paper and docs: no term-indexed datatypes in the output ("UNSUPPORTED: term-indexed datatypes"), type quantifiers only at the top level, type class instances must be globally unique, and proofs assume totality while "Haskell functions can result in an error or fail to terminate". The paper's case study is IOG (Cardano) verifying a program generator. v1.5 added `COMPILE AGDA2HS … to …` (map to an existing Haskell definition, checked) and compiles an instance argument `⦃ a ≡ b ⦄` to a Haskell equality constraint.

### agda2lambox and Peregrine

agda2lambox compiles Agda's internal syntax to MetaCoq's λ□ (LambdaBox), the erased calculus behind Rocq's verified extraction, "for further verified extraction to WASM or Rust using the Peregrine tool"; Peregrine then targets "WASM, C, LLVM, OCaml, CakeML, Rust, Koka, Lean and F#". A `--typed` mode emits typed λ□ for Rust and typed Koka; `--rocq` emits a `.v` file that checks well-formedness and evaluates the program in Rocq. Its test suite covers `test/agda2lambox`, `test/agda2rust`, `test/agda2hs`. This is the only path from Agda to native code through a *verified* erasure and compilation chain; the Agda-to-λ□ step itself is not verified (the backend is Haskell code).

---

## 3. Erasure in compilation

The compilers remove, in decreasing order of guarantee:

| Removed | Why it is safe |
| --- | --- |
| `@0` arguments, fields, constructors, definitions, modules | The checker forbids run-time use ([type-system](type-system.md#run-time-irrelevance-0---erasure)) |
| Irrelevant (`.`) arguments and fields | Never evaluated |
| Types, levels, sorts | Erased datatypes/records compile to a placeholder (`"*"` in JS) |
| Forced constructor indices | Brady–McBride–McKinna forcing analysis ("Inductive families need not store their indices"), automatic |
| Values of **erasable types**: single-constructor types whose fields are erasable (`_≡_`, `Acc`) | Calls to top-level functions returning them, and matches on them, are dropped |

**(real, manual "Compilers")**

```agda
record PNat : Set where
  field
    n    : Nat
    .p   : Parity n
    @0 q : Parity (suc n)
-- GHC backend:  newtype PNat = PNat'constructor Integer
```

Erasure matters for performance, not just size: the manual's `foldl` on vectors compiles `λ {n} → f {suc n}` to `f` when `n` is `@0`, "removing a terrible space leak". Erased higher-order arguments are replaced by a placeholder value rather than removed. Well-founded recursion's `Acc` proofs are erased, so functions defined by well-founded recursion "ignore the accessibility proof". Clauses matching erased constructors in non-erased positions "are omitted by (at least some) compiler backends".

---

## 4. Evaluation strategy

Three evaluators coexist and differ:

| Where | Strategy |
| --- | --- |
| Type checker (conversion, `C-c C-n`) | Call-by-need-ish reduction on internal terms; built-in arithmetic on closed `Nat` uses GMP; `NON_TERMINATING` functions do not reduce |
| GHC backend | Lazy (GHC); optionally strict data or mostly-strict code |
| JS backend | Strict, with non-memoised thunks for non-strict lets |

The manual's `primForce` example shows the GHC laziness cost: `pow′ (suc n) a = pow′ n (a + a)` has "a space leak … caused by unevaluated `a + a` thunks", fixed with `f $! x = primForce x f`. Issue #7710 ("Forcing evaluation can give incorrect results in ghc compiled code"), fixed in 2.8, was a correctness bug in this area.

---

## 5. FFI

`COMPILE` and `FOREIGN` pragmas are backend-scoped. GHC forms: **(real, manual "Foreign Function Interface")**

```agda
{-# COMPILE GHC <Name> = <HaskellCode> #-}
{-# COMPILE GHC <Name> = type <HaskellType> #-}
{-# COMPILE GHC <Name> = data <HaskellData> (<HsCon1> | .. | <HsConN>) #-}
{-# COMPILE GHC <Name> as <HaskellName> #-}

postulate FileHandle : Set
{-# COMPILE GHC FileHandle = type System.IO.Handle #-}

data Maybe (A : Set) : Set where
  nothing : Maybe A
  just    : A → Maybe A
{-# COMPILE GHC Maybe = data Maybe (Nothing | Just) #-}

postulate
  ioReturn : {A : Set} → A → IO A
{-# COMPILE GHC ioReturn = \ _ x -> return x #-}     -- type arguments are passed and must be dropped
```

The compiler checks Haskell types against Agda types and data constructors against each other. Haskell type classes cannot be imported directly; the manual's workaround reifies a dictionary as a Haskell GADT and maps it to an Agda instance argument. Giving a `COMPILE` body to a *defined* Agda function is allowed and dangerous: "there are no checks to ensure that the Agda code and the Haskell code behave the same and **discrepancies may lead to undefined behaviour**" (2.10-dev adds a `PragmaCompileDefined` warning). `COMPILE` is forbidden by `--safe`. JavaScript uses `{-# COMPILE JS Name = <JsCode> #-}`, where a datatype's code is a matcher taking the value and a table of branch functions keyed by constructor name.

Calling Agda from Haskell uses `COMPILE GHC f as hsName`; the Haskell type keeps erased-to-`()` type arguments (`idAgdaFromHs :: () -> a -> a`). There is no C ABI.

---

## 6. Serialization of values and closures

None. There is no runtime representation of types, no reflection, no stable encoding of closures, and no content addressing of definitions. Interface files serialise *checked modules* for the type checker (with sharing), not runtime values. Deriving a codec is a reflection-based library task ([metaprogramming](metaprogramming.md#deriving-via-reflection)).

---

## 7. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| `--parallel`/`-j` type-checks modules in parallel; "a speedup of ~3x, at the cost of roughly doubling the maximum memory usage" for large libraries | 2.9.0 release notes | Vendor claim, no table |
| "Substantial performance improvements" to type checking (Kovács, Liao, Mullanix) | 2.9.0 highlights | Unquantified |
| Instance search via discrimination trees "should never be slower than the previous implementation" | 2.7.0 notes | Qualitative |
| `optimise-heavily` build flag on by default "leads to a faster Agda binary" | 2.8.0 notes | Qualitative |
| `--without-K` checks "quite a bit faster" than `--cubical=compatible` | manual | Qualitative |
| Pattern matching on builtin `Nat` (Integer) is slower than on unary naturals for unary-heavy code | manual "Compilers" | Qualitative |
| A simplified Brunerie number normalises "in slightly less than 4 seconds" in Cubical Agda; the original does not normalise in practice | Ljungström & Mörtberg, LICS 2023 | Measured, one machine |
| Agda itself runs on WebAssembly (2.9 highlight) | 2.9.0 notes | Feature, no numbers |

No current benchmark of *compiled* Agda code (GHC or JS backend) against other languages was found. Agda is not used for performance-sensitive production code; the agda2hs route exists precisely so verified code runs as ordinary Haskell.

---

## 8. Memory

Values live on the host heap and are freed by the host's tracing garbage collector (GHC's generational GC, or the JavaScript engine's). Agda adds no ownership, reference counting or linearity at run time; erasure is the only memory-relevant language feature. Details, including what `@0` guarantees at run time and the unexposed linear quantity, are on [memory](memory.md).

---

## Trade-offs

| Gain | Cost |
| --- | --- |
| Small compiler: treeless IR plus host languages | Run-time behaviour is the host's (laziness, GC, `Integer`) |
| Backend plugin API | Each backend reimplements built-ins; JS lags GHC |
| Aggressive erasure (`@0`, irrelevance, forcing, erasable types) | Erasure guarantees differ by mechanism; some only "at least some" backends |
| Readable-Haskell route (agda2hs) | Only a sublanguage; no indexed types in output |
| Verified-extraction route (agda2lambox → Peregrine) | Young; the Agda → λ□ step is unverified |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| A treeless, ANF intermediate language between checking and backends | Many backends from one middle-end | Arity and strictness information lost (issue #4280 blamed the middle-end) |
| Built-in types bound by pragma with per-backend representations | `Nat` as GMP/BigInt with unary proofs | Behaviour drift between backends (floats, lists in JS) |
| Emitting a verified-extraction IR (λ□) instead of writing native backends | LLVM, WASM, Rust targets with a verified tail | Dependency on Rocq/MetaRocq; typed λ□ needed for some targets |
| A "common sublanguage" backend (agda2hs) for interop | Auditable output in the host language | Users must stay inside the subset |
| Lists as JS arrays | Easy interop | Quadratic list code unless the representation is persistent |

## Questions for us

- **Is "emit λ□ and use Peregrine" a viable JS/LLVM strategy for us?** It is the one place a dependently typed language reaches native and WASM through verified erasure; its typed λ□ and Rocq dependency would be the price ([design.md §14](../../design.md#14-compilation-and-interop)).
- **How should built-in data look in JS?** Agda's arrays-with-copying is the cautionary example for TypeScript interop.
- **One evaluator or three?** Agda's checker, GHC and JS evaluate the same term under different strategies; our "the code the prover reasons about is the code that runs" requirement argues for one semantics.

## Sources

- Agda user manual: `language/core-language.lagda.rst` (pipeline, treeless), `tools/compilers.lagda.rst` (GHC and JS backends, erasure, erasable types), `language/foreign-function-interface.lagda.rst`, `language/runtime-irrelevance.lagda.rst`, `language/built-ins.lagda.rst` (`primForce`, `STATIC`), `tools/interface-files.rst`, `tools/performance.rst`: https://agda.readthedocs.io/en/latest/
- Agda source at master `153f16c`: `src/full/Agda/Compiler/JS/Compiler.hs` (990 lines; let/thunk compilation, tagged arrays), `src/data/JS/agda-rts.mjs` (BigInt primitives), `src/data/lib/prim/Agda/Builtin/List.agda`, `Nat.agda`, `String.agda` (JS pragmas).
- Release notes 2.7.0, 2.8.0, 2.9.0: `doc/release-notes/`.
- Issues: #5607 "Retire the JS backend?" (https://github.com/agda/agda/issues/5607), #8398 "JS backend: use tagged arrays instead of Scott encoding" (https://github.com/agda/agda/issues/8398), #7531, #4280 (via search summary).
- Cockx, Melkonian, Escot, Chapman, Norell, *Reasonable Agda Is Correct Haskell: Writing Verified Haskell using agda2hs*, Haskell '22 (abstract, §1, Fig. 1, restrictions, conclusion): https://jesper.sikanda.be/files/reasonable-agda-is-correct-haskell.pdf
- agda2hs README, `CHANGELOG.md` (v1.5), `docs/source/introduction.md`, `features.md`: https://github.com/agda/agda2hs
- agda2lambox README: https://github.com/agda/agda2lambox
- agda2rust README: https://github.com/omelkonian/agda2rust; agda2scheme: https://github.com/jespercockx/agda2scheme; agda-core: https://github.com/jespercockx/agda-core
- agda-stdlib `src/IO/Primitive/Core.agda` (GHC/UHC pragmas only).
- Ljungström & Mörtberg, arXiv:2302.00151 (abstract via search).
