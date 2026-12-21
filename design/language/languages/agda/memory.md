# Agda: memory model

Agda has no memory model of its own. A compiled Agda program is a Haskell program (or a JavaScript program), its values live on that host's heap, and the host's **tracing garbage collector** (a runtime that periodically finds unreachable objects by following pointers from roots and frees them) reclaims them. What Agda contributes is **erasure**: types, proofs, `@0` arguments, irrelevant arguments, forced indices and values of erasable types are removed before the host sees the program, so dependent types cost nothing at run time when annotated well. A linear quantity exists inside the compiler but is not exposed. Back to [overview](overview.md); compilation is on [runtime](runtime.md).

Version read: Agda master (2.10.0-dev, 2026-12-16), manual and release notes through 2.9.0, MAlonzo and JS backend sources. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | Host tracing GC: GHC's generational copying collector (GHC backend, agda2hs), the JS engine's collector (JS backend) |
| Decided when | Allocation and freeing: run time, by the host. What exists at run time: compile time, by erasure |
| Tracing GC? | Yes (the host's) |
| Reference counting? | No |
| Programmer annotations | `@0`/`@erased` and `@ω` (with `--erasure`), `.` (irrelevance); `primForce`/`--ghc-strict` for strictness; nothing about ownership |
| What goes wrong at run time | Space leaks from GHC laziness, GC pauses, stack overflow (JS has no tail-call handling), out-of-memory; use-after-free only through FFI code |

---

## 1. The model in one example

Summing a length-indexed vector, with the length erased. Read the comments top to bottom. **(sketch, using the manual's `Vec` declaration)**

```agda
{-# OPTIONS --erasure #-}
data Vec (A : Set) : @0 Nat → Set where       -- the index n is erased: not stored in cons cells
  []  : Vec A 0
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)

sum : ∀ {@0 n} → Vec Nat n → Nat              -- n is not passed at run time
sum []       = 0
sum (x ∷ xs) = x + sum xs                      -- `+` on the built-in Nat: Haskell Integer addition

main : IO ⊤
main = printNat (sum (1 ∷ 2 ∷ 3 ∷ []))
-- GHC backend: Vec becomes a two-constructor Haskell type whose cons has two fields (head, tail);
--   each cons cell and each Integer above the small-int range is a GHC heap object.
-- The list literal is a lazy thunk until `sum` demands it; `sum` builds a chain of `+` thunks
--   unless GHC's strictness analysis evaluates them eagerly.
-- Nothing frees anything explicitly: when `main` no longer references the vector, the next
--   GHC minor collection does not copy it, and its space is reused.
```

The manual's own statement of the first comment: "The GHC backend compiles this to a datatype where the cons constructor takes only two arguments."

## 2. Where values live

### On the host heap, as host values

**(real, manual "Foreign Function Interface")**

| Agda | GHC representation | JS representation |
| --- | --- | --- |
| built-in `Nat`, `Int` | `Integer` (GMP-backed when large) | `BigInt` |
| `String` | `Data.Text.Text` | JS string |
| `Char`, `Bool`, `Float` | `Char`, `Bool`, `Double` | string, boolean, number |
| built-in `List` | Haskell list | JS array (§15) |
| user `data` | a generated Haskell data type (erased fields removed) | string-tagged array (since 2.9) |
| `record` with one relevant field | `newtype` (no box) | — |
| functions | GHC closures | JS closures (curried) |

**(real, manual "Compilers")**

```agda
record PNat : Set where
  field
    n    : Nat
    .p   : Parity n
    @0 q : Parity (suc n)
-- gets compiled by the GHC backend to (up to naming)
--   newtype PNat = PNat'constructor Integer
```

### No layout control

There are no value types, unboxed fields, arenas, regions or stack allocation that the Agda programmer can request; GHC decides boxing, and MAlonzo inserts `unsafeCoerce` wherever Agda's types do not fit Haskell's. Polymorphic code keeps type arguments at run time unless they are erased: the FFI section warns that for `ioReturn : {A : Set} → A → IO A` "compiled calls … will still have `A` as an argument", passed as a placeholder.

## 3. Who frees, and when

The host's collector, always. MAlonzo-generated code is ordinary GHC code, so it gets GHC's generational copying GC (stop-the-world by default; GHC also offers a non-moving old generation, which Agda does not configure). The JS backend's output is collected by the JavaScript engine. Agda's compiler inserts no frees, no counts, no drops. The only compile-time memory decision Agda makes is what to erase (§14).

The type checker is itself a GHC program with its own memory story, which matters for large proofs: interface files use hash-consing ("The compression run to create `.agdai` files introduces sharing"), `--parallel` "roughly doubl[es] the maximum memory usage", and the manual's performance page suggests `+RTS -s` to see "memory usage and time spent on garbage collection".

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Erased values never used at run time | ✔ (`@0` rules) | | |
| Irrelevant values never inspected | ✔ | | |
| Memory safety (no dangling pointers) | | ✔ (host GC, managed heap) | FFI/`COMPILE` code |
| Termination (no infinite loops) | ✔ (total code) | | `NON_TERMINATING`, `TERMINATING` |
| Freedom from space leaks | | | ✔ none (laziness) |
| Bounded stack depth | | | ✔ none |
| Linearity / single use | | | ✔ none (not exposed) |
| Data races | ✔ trivially (no mutation in Agda) | | FFI mutable state |
| Agreement of `COMPILE` code with Agda definitions | | | ✔ none ("discrepancies may lead to undefined behaviour") |

## 5. Aliasing, sharing and mutation

Agda values are immutable and the language has no references, so aliasing is unobservable. Sharing is whatever the host does: GHC shares a `let`-bound thunk among its uses and updates it in place after evaluation (call-by-need). Two Agda-specific facts cut against sharing:

- In the *type checker*, "Agda inlines all let-bound variables during type checking. In particular, let-binding cannot be used to introduce sharing" (manual "let and where").
- In the *JS backend*, a non-strict `let x = t in e` is compiled to `(x => e[x()/x])(() => t)`, so `t` is re-evaluated at each use rather than memoised (reading of `Compiler.hs`; not documented).

There is no in-place update of data: `map f xs` always allocates a new structure (§18.1). Mutable state exists only as Haskell `IORef`s, `MVar`s or JS objects imported through postulates.

## 6. Linearity, affinity, uniqueness in the types

None in the released language. A **linear** value must be used exactly once, an **affine** one at most once, a **unique** one has a single reference ([concepts](../../concepts.md#6-affine-and-linear-values)). Agda's quantities follow McBride's and Atkey's QTT ([memory-concepts](../../memory-concepts.md#54-idris-2-quantitative-type-theory)), but only the 0 and ω points are user-visible. The compiler's own definition: **(real, `src/full/Agda/Syntax/Common.hs`)**

```haskell
data Quantity
  = Quantity0 Q0Origin -- ^ Zero uses @{0}@, erased at runtime.
  | Quantity1 Q1Origin -- ^ Linear use @{1}@ (could be updated destructively).
    -- Mostly TODO (needs postponable constraints between quantities to compute uses).
  | Quantityω QωOrigin -- ^ Unrestricted use @ℕ@.
```

and the parser's table: **(real, `src/full/Agda/Syntax/Concrete/Attribute.hs`)**

```haskell
quantityAttributeTable =
  [ ("0"      , Quantity0 $ Q0       noRange)
  , ("erased" , Quantity0 $ Q0Erased noRange)
  -- TODO: linearity
  -- , ("1"      , Quantity1 $ Q1       noRange)
  -- , ("linear" , Quantity1 $ Q1Linear noRange)
  , ("ω"      , Quantityω $ Qω       noRange)
  , ("plenty" , Quantityω $ QωPlenty noRange)
  ]
```

The reflection API's `Quantity` has only `quantity-0` and `quantity-ω`. Annotations are explicit (there is no inference of `@0`), though forcing analysis erases some indices automatically and parameters are erased in constructor types under `--erasure`. There is polymorphism over neither quantity nor erasure. Since 2.9, lambdas whose type is inferred must state `@0` or `@ω` on every binder.

**Research.** The Agda-formalised graded modal type theory of Abel, Danielsson and Eriksson is "parameterized by a modality structure, 'a kind of partially ordered semiring'", so linear and affine modalities are instances of the formal theory even though the implementation exposes only erasure; a TyDe 2025 paper by the same group studies recursion in it. Idris 2 exposes `1` (and erases implicits by default); its docs list "using linearity for memory management" as an open question ([memory-concepts](../../memory-concepts.md#54-idris-2-quantitative-type-theory), [../idris2/type-system.md](../idris2/type-system.md)). Lean has neither, and gets in-place updates from reference counting instead ([../lean4/memory.md](../lean4/memory.md)).

## 7. Closures

A closure is the host's closure: a GHC function closure (free variables captured as pointers, possibly to thunks) or a JS closure. It can be copied, called any number of times, stored, and passed around; nothing restricts it. Erasure reaches into closures in one documented way: an erased argument of a higher-order function is replaced by a placeholder, not removed, and an erased-index lambda wrapper collapses. **(real, manual "Run-time irrelevance")**

```agda
foldl : (B : @0 Nat → Set b)
      → (f : ∀ {@0 n} → B n → A → B (suc n))
      → (z : B 0)
      → ∀ {@0 n} → Vec A n → B n
foldl B f z []       = z
foldl B f z (x ∷ xs) = foldl (λ n → B (suc n)) (λ {n} → f {suc n}) (f z x) xs
```

```text
-- with @0:      foldl f z xs = case xs of [] -> z; x ∷ xs -> foldl f (f _ z x) xs
-- without @0:   foldl f z xs = case xs of [] -> z; x ∷ xs -> foldl (\ n -> f (1 + n)) (f 0 z x) xs
```

The manual calls the second form "a terrible space leak": each step allocates a new closure wrapping the previous one.

Closures cannot be serialised or sent between processes; there is no runtime representation of code.

## 8. Cyclic and shared data

Inductive values are finite and acyclic as values. Coinductive values are defined by copatterns and compiled to lazily evaluated structures, so whether the heap graph for `repeat a` is a cycle or an unfolding chain is GHC's business (not documented by Agda; unverified). Parent pointers and doubly linked lists cannot be built as values; the usual replacement is an arena indexed by bounded indices, and dependent types make the indices safe (§18.3). Shared immutable data is free: GHC shares by pointer. Agda has no weak references, caches or global mutable state except through FFI.

## 9. Resources that are not memory

Agda has no destructors, `defer`, scopes or must-consume types. A file handle is a postulated `Set` mapped to `System.IO.Handle`, and its lifetime is managed by whatever Haskell function the postulate is compiled to: `withFile`/`bracket` give release on exceptions, a plain `openFile` leaves closing to the program or to GHC's finaliser on the handle. The standard library's `IO.Handle` module covers buffering modes; no `bracket` combinator was found in the standard library's IO modules. Haskell exceptions thrown inside imported functions propagate through Agda code, which has no way to catch them except by importing a catching function.

## 10. Effects, continuations and async

There are no runtime continuations, fibers or effect handlers. `IO` is Haskell's `IO` (or JS functions), and the standard library's coinductive `IO` is a tree of actions that a `NON_TERMINATING` `run` interprets into primitive `IO` ([effects](effects.md#2-coinductive-io-in-the-standard-library)); each `♯`-delayed node is a closure (in JS, a self-replacing memoising thunk). A user-defined continuation monad (`Effect.Monad.Continuation`) can resume a continuation many times, which is safe because values are immutable and costs only allocation.

## 11. Concurrency

Agda has no threads, tasks or atomics. Concurrency is Haskell's (`forkIO`, `MVar`, STM) reached through postulates, and the host GC handles shared data. Because Agda values are immutable, sharing a value between Haskell threads is race-free; any mutable state is Haskell's and carries Haskell's guarantees. The JS backend inherits single-threaded JS.

## 12. Escape hatches

| Hatch | What it allows | Checked? |
| --- | --- | --- |
| `postulate` + `COMPILE GHC`/`COMPILE JS` | Any host function with a matching type | Haskell type matched; behaviour not |
| `COMPILE` on a *defined* Agda function | Different code at run time than in proofs | No: "discrepancies may lead to undefined behaviour" (warning `PragmaCompileDefined` in 2.10-dev) |
| `FOREIGN` | Arbitrary host code in the module | No |
| `primTrustMe`, postulated equalities | `unsafeCoerce` in effect | No; outside `--safe` |
| `--ghc-strict`, `primForce` | Control evaluation order | Semantics-preserving by design |

There are no raw pointers, custom allocators or arenas in Agda source; all of these come from the host.

## 13. What can still go wrong

| Failure | Possible? | Notes |
| --- | --- | --- |
| Use after free, double free | Only in FFI code | Managed host heap |
| Space leaks | Yes, the common one | Lazy thunks (`pow′` example, §16); erased-argument wrappers if not annotated `@0` |
| Out of memory | Yes | Host behaviour; the type checker too (issue #7227 "Save-metas causes OOM during macro execution", fixed 2.7) |
| Stack overflow | Yes | Deep non-tail recursion on GHC; on JS any deep recursion, since the backend does no tail-call optimisation (issue #8398's motivation) |
| GC pauses | Yes | GHC stop-the-world collections; JS engine collections |
| Quadratic list code | Yes, on JS | Built-in lists are arrays with copying cons (§15) |
| Erased code surviving into the binary | Was a bug | 2.8 fixed #7943 "Local erased definition remains in compiled code" and #7944 "Local erased modules break erasure analysis" |
| Wrong results from forcing | Was a bug | 2.8 fixed #7710 "Forcing evaluation can give incorrect results in ghc compiled code" |

## 14. Proofs and erasure

### What `@0` guarantees at run time

The type checker runs in "run-time mode" or "compile-time mode"; in run-time mode it "cannot use erased variables or definitions" and cannot branch on erased arguments except for single-case "erased matches". Types are checked in compile-time mode, so an index can be used in types without being stored. The guarantee is then that compiled code never *needs* an erased value: backends may drop it (constructor fields, top-level definitions, clauses matching erased constructors) or pass a placeholder (higher-order arguments). The guarantee is conditional on the erased-matches setting: the formal theory proves extraction sound "in the sense that programs of natural number type have the same value before and after extraction", for open programs only if "erased matches are not allowed for weak Σ-types", which is why 2.9 split `--erased-matches` into `none`, `empty`, `non-dependent`, `restricted` and `unrestricted`, and why `--erased-matches=unrestricted` is refused with `--safe --without-K`. The formalisation is of a calculus, not of Agda's implementation, and 2.8's erasure bug fixes show the gap is real.

### What else is erased

Irrelevant arguments and fields, types and sorts, indices removed by forcing analysis (Brady, McBride, McKinna), and values of "erasable types": single-constructor types whose fields are erasable, such as `_≡_` and the accessibility predicate `Acc`, so well-founded recursion compiles without its termination proof. Cubical higher constructors can be declared `@0` (e.g. the truncation constructor of `∥_∥`), and clauses matching them are dropped by "(at least some) compiler backends".

### The logic does not see memory

Agda proves properties of values, not of their representation: nothing in the logic talks about allocation, sharing, laziness or GC. agda2hs's paper names the gap in the other direction: proofs assume totality while "Haskell functions can result in an error or fail to terminate".

## 15. Other targets

**JavaScript.** Built-in naturals and integers are `BigInt`; data constructors are string-tagged arrays (2.9; previously Scott-encoded closures, so every match allocated an object of branch closures); built-in lists are JS arrays compiled as **(real, `Agda.Builtin.List`)**

```agda
{-# COMPILE JS  List = function(x,v) {
  if (x.length < 1) { return v["[]"](); } else { return v["_∷_"](x[0], x.slice(1)); }
} #-}
{-# COMPILE JS _∷_ = function (x) { return function(y) { return [x].concat(y); }; } #-}
```

so cons and match both copy, and list recursion is O(n²) in time and allocation. Evaluation is strict with non-memoised thunks for lazy `let`s. Memory is the JS engine's GC.

**agda2hs.** Readable Haskell; GHC's GC. Erasure is mandatory to stay in the Haskell subset.

**agda2lambox → Peregrine.** λ□ programs extracted onward to WASM, C, LLVM, Rust, OCaml and others; each target brings its own memory management (CertiCoq-style backends include their own GC; the Rust target's strategy was not checked; unverified).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| `pow′ (suc n) a = pow′ n (a + a)` leaks space through unevaluated thunks in both checker and compiled code; `primForce` fixes it | manual "Built-ins" | Documented example, no numbers |
| Erasing `@0` indices turns `λ {n} → f {suc n}` into `f`, "removing a terrible space leak" | manual "Run-time irrelevance" | Documented example, no numbers |
| `--parallel` type checking: ~3× faster, ~2× peak memory | 2.9.0 notes | Vendor claim |
| Scott-encoded JS data allocated a closure object per case split | issue #8398 | Qualitative; maintainers asked for benchmarks, none given |

No measurement of compiled Agda's allocation rate, GC time or memory footprint against other languages was found.

## 17. What it costs the programmer

Nothing to write for memory safety, and nothing available for memory control. The costs are erasure bookkeeping and laziness:

- **Erasure annotations are explicit.** `{n : Nat}` is kept at run time unless written `{@0 n : Nat}`; since 2.9 inferred lambdas need `@0`/`@ω` on every binder; agda2hs v1.5 warns its users that "lambda expressions of erased function type now require an explicit `@0` annotation".
- **Erasure errors are clear.** **(real, `test/Fail/Erased-data-1.err`)**

  ```text
  Erased-data-1.agda:7.5-6: error: [DefinitionIsErased]
  Identifier c is declared erased, so it cannot be used here
  when checking that the expression c has type D
  ```
- **Matching on erased data is restricted.** **(real, manual)** `foo n (x ∷ xs) = foo _ xs` with `(@0 xs : Vec Nat n)` fails with "Cannot branch on erased argument of datatype Vec Nat n" unless the length is matched first.
- **Laziness must be managed with `primForce`/`--ghc-strict`,** with no static help.
- **Impossible:** in-place update, unboxed arrays, deterministic resource release, controlling representation.

## 18. Rosetta: six small tasks

### 1. In-place map

Not expressible. `map` allocates a new structure; erasure removes the length index but not the copy. **(sketch)**

```agda
map : ∀ {A B : Set} {@0 n} → (A → B) → Vec A n → Vec B n
map f []       = []
map f (x ∷ xs) = f x ∷ map f xs

doubleAll : ∀ {@0 n} → Vec Nat n → Vec Nat n
doubleAll = map (2 *_)
```

Memory: n new cons cells on the GHC heap (lazily, as they are demanded); the old vector is garbage once unreferenced. Mutation would need a Haskell `IOArray` behind postulates, with no Agda-level guarantee of uniqueness.

### 2. Call a closure twice

Accepted; closures are unrestricted. **(sketch)**

```agda
applyTwice : {A : Set} → (A → A) → A → A
applyTwice f x = f (f x)

main : IO ⊤
main = let big = replicate 1000 1
       in printNat (applyTwice (λ n → n + length big) 0)
-- one GHC closure capturing a pointer to `big` (a thunk until first forced); both calls share it
```

### 3. Tree with parent pointers

Not as linked values. An arena in a vector with `Fin n` parent indices is the idiom, and the dependent type guarantees every index is in bounds. **(sketch)**

```agda
record Node (n : Nat) : Set where
  field
    label  : String
    parent : Maybe (Fin n)      -- an index into the same arena, statically < n
    kids   : List (Fin n)

tree : Vec (Node 3) 3
tree = record { label = "root" ; parent = nothing      ; kids = suc zero ∷ suc (suc zero) ∷ [] }
     ∷ record { label = "a"    ; parent = just zero     ; kids = [] }
     ∷ record { label = "b"    ; parent = just zero     ; kids = [] }
     ∷ []
-- freeing: drop the last reference to `tree`; GHC collects the vector and nodes. No cycles exist.
```

### 4. Open a file, use it, guarantee it is closed

Only through the host. Import Haskell's `withFile`, whose bracket closes the handle on normal return and on exceptions. **(sketch)**

```agda
{-# FOREIGN GHC import qualified System.IO as IO; import qualified Data.Text as T; import qualified Data.Text.IO as TIO #-}
postulate
  Handle   : Set
  withFile : {A : Set} → String → (Handle → IO A) → IO A
  hGetLine : Handle → IO String
{-# COMPILE GHC Handle   = type IO.Handle #-}
{-# COMPILE GHC withFile = \ _ path k -> IO.withFile (T.unpack path) IO.ReadMode k #-}
{-# COMPILE GHC hGetLine = TIO.hGetLine #-}

firstLine : String → IO String
firstLine path = withFile path hGetLine
-- closed by Haskell's bracket; an exception in hGetLine still closes it.
-- Nothing stops the callback from returning the Handle itself and using it after close.
```

### 5. Share a large immutable value between two concurrent tasks

Only through Haskell's threads; the value is shared by pointer, with no copy and no synchronisation needed because it is immutable. **(sketch)**

```agda
postulate
  forkIO : IO ⊤ → IO ⊤
{-# FOREIGN GHC import qualified Control.Concurrent as C #-}
{-# COMPILE GHC forkIO = \ io -> () <$ C.forkIO io #-}

main : IO ⊤
main = let table = replicate 10000000 1 in
       forkIO (printNat (sum table)) >>= λ _ →
       printNat (length table)
-- both threads hold the same heap pointer; GHC's GC keeps `table` alive while either needs it.
-- (whichever thread forces the thunk first evaluates it; GHC blackholing prevents double evaluation)
```

### 6. Use after free / use after move

Neither exists for ordinary values: giving a value to a function never invalidates the caller's name, and the GC keeps it alive. The nearest rejection Agda has is using an *erased* value at run time. **(real, `test/Fail/Erased-data-1.agda` and `.err`)**

```agda
{-# OPTIONS --erasure #-}
data @0 D : Set where
  c : D
_ : D
_ = c
```

```text
Erased-data-1.agda:7.5-6: error: [DefinitionIsErased]
Identifier c is declared erased, so it cannot be used here
when checking that the expression c has type D
```

A handle used after `withFile` returns (task 4) is accepted by the compiler and fails at run time in Haskell with a closed-handle exception.

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| Delegate memory to a GC'd host (GHC, JS) | Zero language design for memory; easy FFI to the host | GC pauses, laziness leaks, no control; rules out "native without a GC" |
| Explicit `@0` erasure with QTT rules (0/ω only) | Proofs and indices cost nothing at run time, checked | Annotation burden; implicits not erased by default; erased-match rules subtle |
| Keep linearity in the core but unexposed (Agda's `Quantity1`) | Room to add it later | No guarantee for in-place update today |
| Erasable-type analysis (`≡`, `Acc` vanish automatically) | Well-founded recursion and equality proofs free at run time | Only for top-level calls the compiler can see |
| Formalise the erasure calculus (graded type theory in Agda) | A soundness theorem for extraction | Covers a calculus, not the implementation |
| Host data representations chosen by pragma | Interop | Per-backend surprises (JS lists quadratic) |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §5.4](../../memory-concepts.md#54-idris-2-quantitative-type-theory) ends "Agda has a `@0` erasure annotation without linearity." That is right for the released surface language; worth adding that Agda's compiler already has a `Quantity1` ("Linear use … Mostly TODO") whose `@1`/`@linear` syntax is commented out, and that, unlike Idris 2, Agda does **not** erase implicit arguments by default.
- memory-concepts' summary table row "How are proofs and indices erased? … Agda: `@0`" lists one mechanism; Agda erases by four: `@0`, irrelevance (`.`), `Prop` (`--prop`), and automatic forcing/erasable-type analysis (`≡`, `Acc`).
- No contradictions with the Lean 4 pages were found.

## Sources

- Agda user manual (master, 2.10.0-dev): `language/runtime-irrelevance.lagda.rst` (erasure rules, `foldl` example), `language/irrelevance.lagda.rst`, `language/let-and-where.lagda.rst` (let does not share), `language/built-ins.lagda.rst` (`primForce`, space leak), `language/foreign-function-interface.lagda.rst` (type mapping, polymorphic arguments, UB warning), `tools/compilers.lagda.rst` (erasable types, `--ghc-strict`), `tools/interface-files.rst`, `tools/performance.rst`: https://agda.readthedocs.io/en/latest/
- Agda source: `src/full/Agda/Syntax/Common.hs` (`Quantity`), `src/full/Agda/Syntax/Concrete/Attribute.hs` (attribute table), `src/full/Agda/Compiler/JS/Compiler.hs` (let/thunk compilation), `src/full/Agda/Compiler/MAlonzo/Coerce.hs` (`unsafeCoerce`), `src/data/lib/prim/Agda/Builtin/List.agda` (JS lists), `src/data/JS/agda-rts.mjs` (BigInt), `test/Fail/Erased-data-1.{agda,err}`.
- Release notes 2.7.0 (#7227), 2.8.0 (#7710, #7943, #7944), 2.9.0 (`--erased-matches`, lambda annotations, `--parallel`, JS tagged arrays): `doc/release-notes/`.
- Issue #8398 (JS Scott encoding, TCO): https://github.com/agda/agda/issues/8398
- Abel, Danielsson, Eriksson, *A graded modal dependent type theory with erasure, formalized*, arXiv:2603.29716 (abstract and erased-matches condition): https://arxiv.org/abs/2603.29716; Eriksson, Abel, Danielsson, *On Recursion in Graded Modal Type Theory*, TyDe '25 (title only, via search).
- Cockx et al., *Reasonable Agda Is Correct Haskell*, Haskell '22 (totality limitation).
- agda2hs `CHANGELOG.md` v1.5 (erased lambda annotation).
- agda2lambox README (Peregrine targets).
- [../lean4/memory.md](../lean4/memory.md), [memory-concepts.md](../../memory-concepts.md), [concepts.md](../../concepts.md) for terms.
