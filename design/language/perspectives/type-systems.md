# Perspective: type systems

The `type-system.md` pages compared axis by axis: all forty-two folders under [languages/](../languages/) (the original thirteen; Batch A: Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt; Batch B: Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell with Liquid Haskell, Racket; Batch C: Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix). Batch C is the document's main source on the non-dependent routes to structural types: rows (Ur/Web, PureScript, Links, Flix), set-theoretic types (Elixir) and one lattice of values (CUE). **Nothing is designed yet** ([README](../README.md)): this page lays out what each language does and what each choice costs, and decides nothing. What matters to us is in [design.md §1](../design.md#1-requirements): one canonical form per value ([§1.1](../design.md#11-javascripts-value-model)), sound types the verifier consumes directly ([§1.2](../design.md#12-typescripts-types)), exact numbers, scalar-value text, literal, union and intersection types, dependent types, and effects in the language ([§1.6](../design.md#16-additional-requirements-from-the-design-discussion)). Terms (witness, universes, affine, refinement vs dependent) are in [concepts.md](../concepts.md).

Code is copied from the language pages with their labels kept: **(real)** (Wing) means copied from the language's repository, **(sketch)** means the page wrote it and did not run it, *(Claimed)* is a vendor statement (mostly Blood's), **Real**, **Verified** and **Inferred** (with a confidence) are Blood's labels for its published source, what we observed in its released compiler, and our conclusions, *(source only)* is a feature missing from the docs (Vine). Batch A pages label snippets **(real)** / **(sketch)** throughout; Hylo adds **Implemented** (the current `hylo-new` compiler), **Implemented (old)** (the retired compiler), **Specified** and **Planned**; OxCaml tags facts **[OCaml 5]** (upstream) or **[OxCaml · Stable / Beta / Alpha]**; Valen (Vale's successor) snippets come from its author's posts and prototype repository. Batch B pages use **(real)** / **(sketch)** with the source named inside the label (`(real, manual "Data types")`, `(real, Brady 2021 §3.1)`, `(real, ulib/Prims.fst)`); error messages are real compiler output unless marked otherwise. Liquid Haskell's material is on its own page, [haskell/liquid-haskell.md](../languages/haskell/liquid-haskell.md); Cedar's validator is on [cedar/type-system.md](../languages/cedar/type-system.md) and its IAM material on [policies-as-types](../languages/cedar/policies-as-types.md). Batch C pages use **(real)** / **(sketch)** throughout and ran nothing; CUE's **(real)** spec examples are checked by `go test ./doc/ref`; Elixir's `$ …` signatures come from its papers and are "not accepted by any released compiler"; Flix marks type-level Booleans "experimental. Do not use in production" and its restrictable variants are a research feature the book does not document. Ur/Web's type-level records are on [urweb/metaprogramming.md](../languages/urweb/metaprogramming.md), PureScript's row computations on [purescript/metaprogramming.md](../languages/purescript/metaprogramming.md), and the NixOS module system's option types on [nix/modules.md](../languages/nix/modules.md).

---

## 1. Matrix

Split into four tables by family; every column is kept. The original thirteen:

| Language | Value model | Numbers | Text | ADTs | Unions / literals | Dependent | Refinements | Ownership | Effects in types | Soundness |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [TypeScript + effect](../languages/typescript-effect/type-system.md) | Mutable objects, identity; `Equal`/`Hash` runtime protocol | One IEEE `number` + `bigint` | UTF-16 `string` | Discriminated unions, `Data.TaggedEnum` | **Strong**: literals, `as const`, flow narrowing | None | Runtime values (Schema filters, brands by cast) | None | `Effect<A, E, R>` by encoding | Unsound by design, erased |
| [Lean 4](../languages/lean4/type-system.md) | Immutable inductives, nominal structures | `Nat`, `Int` canonical | (not on page) | Inductive families | None at surface | **Full** (CIC, universes) | Subtypes `{x // p x}`, erased | None | Monads | Small kernel, 3 axioms |
| [Rattle](../languages/rattle/type-system.md) | Rust values, `&`/`&mut` | Fixed widths; every operator an obligation | `str` not a type; slicing on char boundaries | Rust enums | None | In clauses and ghost code, not types | Ghost fields + `impl Model` | **Linear by default** | Effect marks ([effects](../languages/rattle/effects.md)) | Proved to x86; borrow checker untrusted |
| [Bend 2](../languages/bend2/type-system.md) | Pure; `Data` copyable, `Type` affine | `Nat` (unary in theory), `U32` bit-vector, `F32` axioms | Linked list of `Char` | `type … is Data` | Equality singletons; label enums in core | **Full**, `Type : Type` | `Exists(A, P)` pairs | Quantities `-x x +x` | IO monad, affine handles | Lean-proved theory; `@unsafe` reported |
| [Vine](../languages/vine/type-system.md) | Places; mutation is rewiring | `N32`/`I32`/`F32` (one `N32` at run time) | `Char` = scalar | Nominal `struct`/`enum` | Unions *(source only)* | None | None | Flexibility `T T? T+ T*` | One linear `IO` | Not discussed |
| [Blood](../languages/blood/type-system.md) | Single owners, value semantics; parameters are read borrows; `@derive(Copy)` (older `copy struct`) | `u8…i64 f16 f32 f64`, `simd<T, N>`; overflow checked, `@overflow(wrap)` | UTF-8 `str`; `std.text.Char` is a refined `u32` | Structs and enums with record variants and field defaults; traits and `impl` | None (enums, `.Some(x)` shorthand) | None: sizes only in built-ins (`[T; N]`), no const generics | `type T = uN where …` (unsigned bases only), `requires`/`ensures`; proved, refuted or trapped | `linear`, `move`/`mut` at both ends, `-> view T from { p }` | `needs` / `fails` rows | Ownership re-checked on the IR; `std.Unsafe` a capability apps can't hold; compiler source private |
| [Unison](../languages/unison/type-system.md) | Immutable; identity = hash | `Nat` (clamps at 0), `Int`, `Float` | `Text`, `Char` | `structural` vs `unique`; GADTs | None (nominal enums) | None (GADT indices only) | None | None | Ability rows per arrow | Partiality unchecked |
| [Ship](../languages/ship/type-system.md) | `mut` fields shared through aliases | `Int`, `Std.Bits`, SIMD | `String` | Variants + `with`/`Project`/`sparse` | Tags with open/closed rows | Path-indexed instance types | `ensure` (runtime; compile time for constants) | Modes: locality, linearity, uniqueness | `effects` / `errors` rows | Not discussed |
| [Zig](../languages/zig/type-system.md) | Mutable, explicit layout | Arbitrary widths, `comptime_int` | `"GET"` is `*const [3:0]u8` | `union(enum)` | Enum literals; exhaustive `switch` | `[n]T` with comptime `n` | `@compileError` by hand | None | Authority passed explicitly | Checks only in `debug`/`safe` |
| [Scala 3](../languages/scala3/type-system.md) | JVM objects | JVM numbers | `String` | `enum` incl. GADTs | `\|`, `&`, singleton for every literal | Path-dependent, not term | Opaque types, `erased`, libraries (Iron) | Capture sets, `consume`, separation | Capture checking | DOT; holes at the edges |
| [Python](../languages/python/type-system.md) | Objects with observable identity | Bignum `int`, `Decimal`, `Fraction`, `float` | Code points (surrogates allowed) | Enums, `TypedDict`, dataclasses | `Literal`, `LiteralString`, `TypeIs` | Overloads; Pyrefly `IntVar` (exp.) | `NewType` (one-way) | None | None | Gradual, unsound, 4 checkers |
| [C# / F#](../languages/csharp/type-system.md) | Value vs reference types; records | Fixed widths, unchecked by default; `decimal` | UTF-16 `char`; `Rune` | `closed` records, `union`, F# DUs | None (enums, consts) | F# type-provider static params | F# units of measure | `ref struct` (overview) | `Task<T>` only | Advisory nulls, runtime-checked |
| [Wing](../languages/wing/type-system.md) | Immutable by default (`let`, `Array`/`Map`/`Json`; `Mut*` opt-in); value equality for data, reference for classes | One `num` (IEEE double), no integer type | `str` = JS string (UTF-16) | Immutable structs, nominal classes, C-style enums; no sums (#977) | None; optionals `T?` only | None | None (`fromJson` validates shape at run time) | None (GC) | Phase (`inflight`/preflight) on every function type; permissions inferred outside types | Checker only, erased; covariant `Mut*`, `unsafeCast`, `extern` assumed |

Batch A (ownership and effects):

| Language | Value model | Numbers | Text | ADTs | Unions / literals | Dependent | Refinements | Ownership | Effects in types | Soundness |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Rust](../languages/rust/type-system.md) | Owned values moved on use; `&T` shared / `&mut T` exclusive | Fixed widths; overflow panics in debug, wraps in release; `checked_*`/`wrapping_*` | UTF-8 `str`/`String`, `char` = scalar; no integer indexing | `enum`, exhaustive `match`, `#[non_exhaustive]` | None (no `A \| B`, no literal types); `!` stable in 1.100 | Const generics over ints/`bool`/`char`, no arithmetic on stable | None on stable (newtypes; pattern types unstable) | **Affine by default**, `Copy` opt-in; lifetimes in types with variance | None: `async`/`const`/`unsafe`/`try` as colours | 181 open `I-unsound`; #25860 open since 2015; RustBelt proves a model |
| [Swift](../languages/swift/type-system.md) | Value types with copy-on-write; ARC'd classes with identity | Fixed widths, overflow traps (`&+` wraps); no bignum | `String` of grapheme clusters, UTF-8, opaque indices | `enum` with payloads, `indirect` | None; literal protocols type a literal by context | Integer generic parameters (6.2), no arithmetic | None (failable `init`, `precondition`) | `~Copyable`, `~Escapable`, `borrowing`/`consuming` | `async`, `throws(E)`, isolation, `sending` as function-type attributes | Safe subset; no formal semantics; solver can time out |
| [Hylo](../languages/hylo/type-system.md) | Mutable value semantics: no stored references, values are trees | Fixed widths, overflow traps; no bignum | No `String` in `hylo-new` (UTF-8 in the old compiler) | `enum`, `match` (Implemented to typing, 2026-12-20) | Structural unions in the old compiler, dropped in `hylo-new`; no literal types | Integer value parameters `T[n]`; size arithmetic Specified | None (`precondition`) | Conventions `let`/`inout`/`sink`/`set`; `Movable`/`Copyable`/`Deinitializable` | Access effects in conventions only | Swiftlet core proved; givens incoherent; spec "quite outdated" |
| [Vale](../languages/vale/type-system.md) | Mutable structs, `imm` deeply immutable; owning, borrow, weak references | 32-bit `int`, `i64`, `float`; overflow undocumented | Immutable `str` | Sealed interfaces, heap + vtable; no `match` yet | None ("variants" Planned) | Const generics over ints, strings, ownership, type lists | None | Ownership × region × kind on every reference; linear by withholding `drop`; Valen: paths | `pure` (regions, prototype); Valen `mut(self)` | Safety by run-time generation checks; no formal semantics |
| [Koka](../languages/koka/type-system.md) | Immutable ADTs; `value`/`reference` modifiers | Arbitrary-precision `int`; division total (`x / 0 == 0`) | UTF-8 `string`, `char` code point | `type`, `co type`, `div type`, `open type` | None | None (phantom indices, rank-2) | None | None in types (Perceus at run time) | **Inferred effect row on every arrow** | Paper proofs per calculus; `unsafe-total`, `pretend-*` |
| [OxCaml](../languages/oxcaml/type-system.md) | OCaml values on a GC; unboxed `#( … )`, `mutable` fields | 63-bit `int` wraps; unboxed `float#`, `int32_u`, SIMD | `string` = bytes, no encoding | Variants, records, GADTs | Polymorphic variants with open/closed rows; no literal types | GADT indices; capsule brands | `private` types | **Modes beside types** (9 axes); kinds carry layout | Untyped OCaml 5 handlers; `yielding` mode, `Handler.t @ local` | Calculi proved (ICFP 2024 paper, POPL 2025 Rocq/Iris); `Obj.magic`, `Marshal` |
| [ATS](../languages/ats/type-system.md) | Two layers: statics (sorts) index an impure ML; flat or boxed tuples | C machine integers; indices unbounded, overflow not modelled | C `char*` indexed by length | `datatype` / `datavtype` / `dataprop` / `dataview` | Singleton types `int(3)`, `bool(b)`; no strings | **DML-style indices** over decidable sorts, Fourier–Motzkin or Z3 | Subset sorts `{a:int \| a >= 0}`, guards | **Linear by sort** (`viewtype`, `view`); `!T >> U`, `~T` | Four tags (`:<>`, `:<!exn>`, `:<!wrt>`, `ntm`) | Calculi proved; `praxi`, `$UNSAFE.cast`, C trusted |
| [Move](../languages/move/type-system.md) | Trees of values; references second-class; no heap | `u8…u256` (signed on Aptos ≥ 2.3); arithmetic and casts abort, shifts lose bits | Library `String` = UTF-8-checked `vector<u8>` | `struct`, `enum`; no recursive types | None | None | None in types (separate spec language) | **Abilities** `copy`/`drop`/`store`/`key`; none = linear; only the declaring module destroys | Aborts only; `acquires` (now optional) | Resource-safety theorem; bytecode verifier unformalized; verifier bugs |
| [SPARK](../languages/spark/type-system.md) | Value records; types vs subtypes; `limited` types | Range, modular, fixed, decimal types; overflow a proof obligation | Latin-1 `String` arrays | Variant records with discriminants | Enumerations + `Static_Predicate` | Discriminants and array bounds | **Ranges, predicates, invariants**: proved or run-time checked | Ownership by access-type kind; `limited` | `Global`/`Depends` aspects (not types) | DO-333 "sound analysis"; written assumptions list |
| [Effekt](../languages/effekt/type-system.md) | Immutable values; value types vs second-class block types | `Int` backend-dependent (i64 LLVM, double JS) | UTF-8 (LLVM) or JS string; `Char` code point | Nominal ADTs, records, existentials; no GADTs | None | Capture sets may name block parameters | None | None (scope only) | **Effect sets** `/ {E}` + **capture sets** `at {c}` | System C in Coq; open #1176 |

Batch B (provers, specification, language-oriented):

| Language | Value model | Numbers | Text | ADTs | Unions / literals | Dependent | Refinements | Ownership | Effects in types | Soundness |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Idris 2](../languages/idris2/type-system.md) | Immutable, strict; nominal records with dependent fields | `Integer` bignum; `Int` width per backend (32-bit on JS); `Nat` unary in the logic, `Integer` when compiled | `String`, `Char` (encoding not on page) | Indexed families, `with` and views | None; literals checked by a `fromInteger`/`fromString` that demands an `auto` proof | **Full**: types computed by total functions; `Type : Type` | Dependent pairs `(x : a ** P x)`, value + quantity-0 proof | **Quantity `0`/`1`/ω on every binder**: erased, linear (not unique), unrestricted | Linear world-passing `IO`; `Control.App` types the exception list | `Type : Type`; 12 open "proof of false" issues; whole checker trusted |
| [Agda](../languages/agda/type-system.md) | Immutable inductive families; records with η by default | `Nat` unary (Haskell `Integer` / JS `BigInt` at run time); `Word64`, `Float` with one NaN | `Char` code point; `String` postulated (uncons, append, equality) | Inductive families, induction-recursion, coinductive records, HITs under `--cubical` | None; `FROMNAT`/`FROMSTRING` overloading with an instance constraint | **Full**: universe polymorphism (`Set ℓ`, `Setω`), case trees in the core | Σ-types with irrelevant (`.`), `Prop` or erased (`@0`) proofs | `@0` erasure; a linear quantity exists internally, not exposed | None (postulated `IO`, monads) | Whole checker trusted; `--safe` per module; 10 open `false` issues |
| [Rocq](../languages/rocq/type-system.md) | Immutable inductives; primitive projections give η | `nat` unary, binary `Z`; primitive `int63`, `float64`, arrays, strings declared as axioms | Stdlib `string` = list of `ascii`; primitive byte strings | Inductive and coinductive families, mutual and nested in the kernel | None; subset `{ s : string \| s = "GET" }` | **Full** (CIC): cumulative universes, impredicative `Prop`, `SProp`, sort polymorphism | `sig` `{x : A \| P x}` with the proof in `Prop` (erased) | None (ownership only as a logic: Iris, RustBelt) | None (monads, interaction trees) | Small kernel + `rocqchk`; ~110 critical bugs since 8.0, 5 open; `vm_compute` trusted unlisted |
| [F*](../languages/fstar/type-system.md) | Immutable inductives, nominal records; `=` only on `eqtype`, `==` on anything | Unbounded `int`; machine integers whose operators carry overflow preconditions | `string` kept valid UTF-8 (Dec 2026) | Inductives with discriminators `C?`; exhaustiveness proved by SMT | None; singleton refinements `x:int{x = 17}` | **Full**, *extensional* (equality reflection); predicative universes plus impredicative `prop` | **Central**: `x:t{p}` proved by Z3, no proof terms | None in types (affine types removed 2015); Pulse separation logic | Label lattice `Tot`/`GTot`/`Nd`/`Div`/`St`/`Ex`/`ML`/`Tac`; specs as `squash` binders since Aug 2026 | No kernel; undecidable checking; 26 soundness bugs (Everest), 9 fixed in 2026 |
| [Dafny](../languages/dafny/type-system.md) | Value types (no identity) vs reference types (heap, identity); `C` vs nullable `C?` | Unbounded `int`, exact `real`, `bvN`, newtypes as machine ints; `fp32`/`fp64` on master | `string` = `seq<char>`, `char` a scalar value by default | `datatype`, `codatatype`; partial destructors are obligations | None; subset `x: int \| x == 3` | **None**: no value-indexed types, no type of types | **Subset types and newtypes**, proved by Z3 at each assignment | None (dynamic frames in specs; Linear Dafny fork unmerged) | Function vs method split; `reads`/`modifies`; arrows `~>` ⊇ `-->` ⊇ `->` | No formal proof; Boogie, prelude and Z3 trusted |
| [Cedar](../languages/cedar/type-system.md) (validator) | Seven kinds of value, no null, no functions; entities nominal by type + id | `Long` (64-bit, overflow errors, no division); `decimal` extension | `String`: equality and `like` only | None (records, sets, entities) | **Singleton `True`/`False`**; enumerated entity types; no unions in strict mode | None; one check per request environment | **Capabilities** from `has` (occurrence typing for optional attributes) | None | None (total, effect-free) | Validation soundness proved in Lean; three errors survive |
| [TLA+ / Quint](../languages/tla/type-system.md) | TLA+: untyped sets; Quint: immutable values, structural records | Unbounded integers (TLC caps at 2^31 − 1); no floats | Uninterpreted identifiers in practice | Quint sum types, exhaustive `match`; no recursion | None (TLA+: any set is a union) | None (invariants; `TypeOK`) | Invariants, a Lean `Inv` structure on the proof path | None; one assignment per variable per step | TLA+ levels; **Quint modes** checked by inferred `Read`/`Update` effects | Quint types "no proven properties"; Snowcat records self-described unsound |
| [P](../languages/p/type-system.md) | Value semantics: every assignment and send copies | `int` (64-bit in the checker, unbounded in PVerifier), `float` | `string`, `format` and `+` only | None: named tuples, enums; events act as the tagged union | None; `any` and `data` supertypes with checked casts | None | None (PVerifier contracts) | None (`move`/`swap` removed) | Machine references typed by **permissions** (sendable event sets) | Casts and nulls caught only on explored schedules; transparent aliases |
| [Haskell](../languages/haskell/type-system.md) (+ [Liquid Haskell](../languages/haskell/liquid-haskell.md)) | Immutable, lazy; ⊥ in every lifted type | `Int` wraps, `Integer`, `Natural`; overloaded literals with defaulting | `String = [Char]`; `Text` (UTF-8) in practice | ADTs, GADTs, type families | Type-level `Symbol`/`Natural` literals (`DataKinds`); none at the term level | **None** (no Π); singletons; erased `forall a ->` | Liquid Haskell plugin `{v:Int \| v > 0}`, SMT with liquid inference | `LinearTypes`: multiplicity on arrows (Experimental) | Monads (`IO`, transformers, effect libraries) | System FC re-checked by Core Lint; ⊥ makes types no logic; `unsafeCoerce`, Safe Haskell |
| [Racket](../languages/racket/type-system.md) (+ Typed Racket) | Tagged dynamic values; immutable pairs, mutable strings; `eq?`/`eqv?`/`equal?` | Exact bignums and rationals, flonums | Code points | Nominal `struct`; `#:prefab` structs named by shape | **Untagged unions, singleton types and occurrence typing** (Typed Racket) | Experimental dependent function types (linear integer arithmetic) | Contracts (`->i`) at run time; experimental `Refine` | None (custodians at run time) | None in types | Typed Racket Deep sound via contracts with blame; Shallow first-order; Optional unsound |

Batch C (web, staging, infrastructure, data):

| Language | Value model | Numbers | Text | ADTs | Unions / literals | Dependent | Refinements | Ownership | Effects in types | Soundness |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Ur/Web](../languages/urweb/type-system.md) | Immutable; records structural and unordered (`$` of a type-level map); mutable state only in `source` cells and SQL | `int` = C 64-bit on the server, JS number in the browser; no bignum | UTF-8 `string` (byte and UTF-8 functions both exist) | ML datatypes, no GADTs; row-typed `variant r` | None; **field names are a kind `Name`**, with no string form | **None by design**: "type-level computation without dependency" | None (SQL `CHECK` at run time) | None | One `transaction` monad (+ `signal`); server/client side not in types | Featherweight Ur proved in Coq; full Ur unproved; class search can loop; well-typed programs may not compile |
| [Links](../languages/links/type-system.md) | Immutable; structural records and variants; mutable DOM references | `Int` (OCaml 63-bit server, JS number client), `Float` with `+.`; no overloading | `String` base type (once `[Char]`) | Polymorphic variants, equi-recursive `mu`; no declarations needed | None; nullary-tag variants | None | None (subkinds `Base`, `Session`) | **Linearity as a subkind** (`Lin`/`Unl`), session types | **Row on every arrow, labels present / absent (`Op-`) / polymorphic**; `wild`, `hear` | Calculi proved; multi-shot + linear hole fixed only behind a flag; tier crossings decoded unchecked |
| [PureScript](../languages/purescript/type-system.md) | Immutable; records are plain JS objects; identity unobservable in safe code | `Int` wraps at 32 bits (`\|0`), `Number` IEEE; type-level `Int` unbounded | UTF-16 `String`, lone surrogates allowed; `Char` one code unit | Haskell ADTs, no GADTs; incomplete match infers a `Partial` constraint | Type-level `Symbol`/`Int`/`Boolean` only; `Variant` open sums over rows | None (`Vec (n :: Int)` only for literal lengths) | None (smart constructors, phantoms) | None (`ST` rank-2 region) | `Effect`/`Aff` untracked; the `Eff` row was removed in 2018; `Run` rows as a library | Sound except FFI and `unsafe*`; `__proto__` labels; 1000-step instance search |
| [Elixir](../languages/elixir/type-system.md) | Immutable BEAM terms, dynamically typed; maps and structs | Unbounded integers, IEEE floats; integers indivisible in types | UTF-8 binaries; bit syntax | None: tagged tuples and atoms by convention | **Set-theoretic**: `or`, `and`, `not`, singleton atoms, cofinite atom sets; no string or number literal types | None | Guards read as type tests; no integer subsets | None (process isolation) | None | **Gradual, erased and sound** by strong arrows (core proved, LMCS 2026); users cannot write signatures yet |
| [Julia](../languages/julia/type-system.md) | Immutable `struct` (egal) vs `mutable struct` (identity); dynamic, nominal lattice | Machine ints wrap (1.14 adds `+%`), `BigInt`, `Rational`; promotion | UTF-8 bytes, byte-indexed, malformed representable | None: abstract type + subtypes; `@enum` | `Union{A,B}`, `Type{T}` singletons, **values as type parameters** (`Val{x}`) | None (`SVector{3}`, checked at run time) | None (inner constructors) | None | None in types (compiler effect analysis) | No static types; subtyping **undecidable** (PLDI 2024); JET neither sound nor complete |
| [Terra](../languages/terra/type-system.md) | C values, pointers; nominal structs, interned tuples | Sized ints, `float`/`double`; implicit narrowing conversions | None: `rawstring` (`&int8`) | None: structs with untagged unions inside | None | None; types are Lua values computed at compile time | None | None (RAII pull request open) | None | C-level: unsafe casts, no run-time checks |
| [Nix](../languages/nix/type-system.md) | Immutable lazy values; attribute sets as records, modules and objects | 64-bit `int`, overflow is an error; IEEE `float` | Bytes plus **string context** (the store paths a string mentions) | None: `_type` tags by convention; module `attrTag` | None (`types.enum` at evaluation) | None | `assert`, module option types (`ints.between`, `addCheck`) at evaluation | None | None in types; string context tracks build dependencies in values | No static types; no language standard, behaviour is the implementation |
| [CUE](../languages/cue/type-system.md) | **One lattice for types, constraints and values**; `&` is the meet | Arbitrary precision; `int` and `float` disjoint; fixed widths are bounds | UTF-8 `string`, `bytes` | Disjunctions of structs, discriminated by unification | **Every value is its own type; nothing widens** | Cross-field constraints only (`max?: int & >min`) | **Everything is a refinement**, checked on concrete data | None | None (effects in a separate tooling layer) | Value-level; defaults swallow errors; termination argued, not proved |
| [Flix](../languages/flix/type-system.md) | Immutable values; mutable arrays and references scoped to regions | JVM signed fixed widths, `BigInt`, `BigDecimal`; division by zero is zero; no implicit conversions | Java `String`; `Char` a UTF-16 code unit | Nominal `enum`s, exhaustive; restrictable variants (research) | None; restrictable variants index the set of cases | None (type-level Booleans, experimental) | None ("in progress") | None (regions scope mutation, free nothing) | **Effects as set formulas** (`+`, `&`, `~`, `-`), inferred; `Read[r]`/`Write[r]` | Calculi proved (Rocq for System F<:B); `unchecked_cast`, `unsafe IO`, refused in `plain`/`paranoid` dependencies |

---

## 2. Axes

### 2.1 Value model and equality

The question: is "same value" a property of the type, a runtime protocol, or memory identity?

```ts
// TypeScript + effect: a runtime protocol the type system can't see
class Person implements Equal.Equal {
  [Equal.symbol](that: Equal.Equal) { return that instanceof Person && this.id === that.id && this.name === that.name }
  [Hash.symbol]() { return Hash.hash(this.id) }            // must agree with equality, unchecked
}
// source, Equal.ts: "Objects must not be mutated after their first comparison" (hashes cached in WeakMaps)
```

```python
# Python: identity is observable and unspecified for equal immutables
a = 1; b = 1;  a is b     # (sketch) "may or may not" be the same object
t = ([1], 2); t[0].append(3)   # t is "still considered immutable", but its value changed
hash(1) == hash(1.0) == hash(Fraction(1)) == hash(Decimal(1))   # required: equal ⇒ equal hash
```

```csharp
// C#: value equality synthesized, but shallow, and struct defaults skip constructors
var o2 = o with { Qty = 3 };              // clone + set; shallow copy
t.Notes.Add("hot");                       // readonly field, mutable contents
var r = default(Range);                   // Lo = 0, Hi = 0: no invariant check ran (sketch)
```

```unison
-- Unison: a type's identity is the hash of its shape, unless it is `unique`
structural type Optional a = None | Some a
structural type Maybe x    = Nothing | Just x      -- the SAME type: #5isltsdct9fhcrvu
type Suit = Hearts | Spades | Diamonds | Clubs     -- unique (default): a GUID in the hash
```

```ship
// Ship: mutable fields are visible through every alias
type Tally = { label: String; count: mut Int };
fn bump(t: Tally, delta: Int): Int = { t.count := t.count + delta; t.count };
```

```vi
// Vine: mutation is reconnecting a wire, so it stays pure
x = 5;           // x in space position: drop old value, fill space
x *= 2;          // x in place position: read 5, write 10
```

```wing
// Wing (real): immutable unless marked; mutable and immutable containers are unrelated types
let var sum = 0;
let arr3: MutArray<num> = [1, 2, 3];
// error: Expected type to be "MutArray<num>", but got "Array<num>" instead
let m1 = Map<str>{"a" => "hi"};
m1.set("a", "bye");
// error: Member "set" does not exist in "Map"
```

Collections, structs and `Json` compare by value, and "the mutability of a collection does not affect its equality"; classes compare by reference. The emitted JavaScript freezes nothing, so Wing's immutability is a checker fact only, and class instances are "mutability unknown" ([immutability](../languages/wing/type-system.md#5-immutability-by-default)).

```hylo
// Hylo (real, overview; Implemented): no stored references, and no implicit copy of any type
var p = (4, 2)
var q = p          // consumes p (no implicit copy); write p.copy() to keep both
```

Because composition in Hylo always means whole/part, equality, copying and hashing can be synthesized from the parts ([values](../languages/hylo/type-system.md#values-and-data)). Move gets the same tree shape from a different rule: references can't be stored in structs or storage, because "every Move value must be serializable", so "a reference can be canonically represented as a rooted path of fields" ([no stored references](../languages/move/type-system.md#no-stored-references)). Swift keeps value semantics for structs and collections by copy-on-write over reference counts, with classes and actors as the identity-bearing exception ([values](../languages/swift/type-system.md#1-values-and-data)). Vale and Valen sit at the other end: mutable structs with any number of aliases, made safe by run-time generation checks (Vale) or by compile-time paths (Valen, [successor](../languages/vale/successor.md#aliased-mutation-accepted)).

Lean's `Int` is `ofNat n | negSucc n` because "unlike a pair of a sign and a Nat, there is a unique representation for 0" ([quotients](../languages/lean4/type-system.md#quotients)). Zig identifies a generic type by creation site and comptime arguments, so `List(i32) == List(i32)` ([generics](../languages/zig/type-system.md#generic-data-structures-are-functions-returning-types)).

Batch B adds three splits. Dafny puts the line between *value types* (`int`, datatypes, `seq`, `set`, `map`, compared structurally) and *reference types* (classes, arrays, with identity); only references appear in `reads`/`modifies` frames, and `C` is literally the subset type `c: C? | c != null` ([values versus references](../languages/dafny/type-system.md#1-values-versus-references)). F* has two equalities, a decidable one that runs and a logical one that doesn't:

```fstar
// F* (real, part1_equality.rst): `=` exists only on an eqtype (no functions inside); `==` is a proposition
val ( = ) (#a:eqtype) (x:a) (y:a) : bool
val ( == ) (#a:Type) (x:a) (y:a) : prop
```

A function-typed field silently moves a type out of `eqtype` and requires `noeq` ([equality](../languages/fstar/type-system.md#equality---and-eqtype)). P has value semantics by eager deep clone on every assignment and send, and that is what makes its covariant collections sound: "a `seq[int]` passed as `seq[any]` is a copy" ([any and data](../languages/p/type-system.md#the-universal-supertypes-any-and-data)). Cedar entities are equal iff type and id are equal, whatever their attributes; a reference to an entity absent from the store is still a value, chosen instead of a null ([entities](../languages/cedar/type-system.md#2-entities-and-the-hierarchy)). Agda gives every record definitional η (a record value is its fields re-packed), and Rocq gets the same from primitive projections ([Agda records](../languages/agda/type-system.md#records-with-η)). Racket keeps three equalities (`eq?`, `eqv?`, `equal?`), and two `equal?` hash tables can differ in internal order ([Racket equality](../languages/racket/type-system.md#14-equality)).

Batch C is mostly immutable values with no stored identity, and differs on what equality means. Julia's line is the declaration: an immutable `struct` is a value (two with equal fields are `===`, "egal"), a `mutable struct` has identity ([Julia values](../languages/julia/type-system.md#1-values-and-data)). In safe PureScript identity is not observable at all; it reappears only through the FFI ([PureScript values](../languages/purescript/type-system.md#1-values-and-data)). Links types `==` as `(a, a) -> Bool` for every `a`, so comparing two functions type-checks and fails at run time ([Links polymorphism](../languages/links/type-system.md#7-polymorphism-ml-explicit-first-class)). Nix makes functions never equal, except inside a container, where pointer equality short-circuits:

```nix
# Nix (sketch, following the manual's rule; the last line is real): identity leaks into equality
let f = x: x; in f == f            # false
let f = x: x; in [ f ] == [ f ]    # true
let x = { x = x; }; in x == x      # true: cyclic structures compare by identity
```

The manual calls the benefit "disputable" ([Nix equality](../languages/nix/type-system.md#equality-is-partly-by-identity)). Ur/Web, PureScript, Links and Flix make records structural and order-insensitive (Ur/Web: a record type is `$` of a type-level map, equal up to permutation), so field order cannot distinguish two values; Ur/Web pays for this with a separate value, the folder, when code must iterate in an order (§2.4). CUE has no identity at all: a value is a point in a lattice and the same field may be declared in any file ([CUE lattice](../languages/cue/type-system.md#1-one-lattice-for-types-constraints-and-values)).

| Option | Who | Trade-off |
| --- | --- | --- |
| Observable identity + mutable objects | Python, TS, Scala, C# classes | Equal values distinguishable; "same state?" is a design problem ([§1.1](../design.md#11-javascripts-value-model)) |
| Value equality synthesized per declaration | C# records, F# records, effect `Data.Class` | Shallow: a `List<T>` field compares by reference |
| Equality as a runtime protocol | effect `Equal`/`Hash` | Hash/equality agreement unchecked; caches forbid later mutation |
| Canonical representative in the type | Lean `Int`, `Z` with `canonical : a = 0 ∨ b = 0` | No quotient proofs; needs a normal form per type |
| Quotient types | Lean `Quot` (one axiom); Cubical Agda HITs, Rocq setoids (§2.12) | Clumsy; rejected under nested inductives (Lean); boundary cases per function (HITs); a `Proper` proof per function (setoids) |
| Identity = content hash | Unison | Structurally equal declarations merge (`Author` = `Book`) unless `unique` |
| Aliased mutation, tracked | Ship `mut`, C# reference types | Breaks canonical forms |
| Pure mutation by rewiring | Vine places | Needs interaction-net semantics |
| Immutable by default, mutation as separate `Mut*` types and `let var` | Wing | Checked statically, erased at run time; `extern` JS can still mutate |
| Equal numbers hash equal across types | Python | Requires a shared numeric hash (mod `2**61 - 1`) |
| Mutable value semantics: no stored references, explicit copies, values are trees | Hylo (Implemented), Swift structs (CoW over ARC) | Graphs and shared state become indices or unsafe code; Swift's copies are silent |
| Values are trees because references are second-class | Move | Serialization total; no borrowed views in data, parent pointers need ids |
| Deeply immutable variant of a struct (`imm`) gets derived `==`/`hash` | Vale | Immutable structs may contain only immutable members |
| Aliased mutation, checked at run time (generations) or by paths | Vale, Valen | Observable identity; Vale halts on a dangling reference |
| Value types and reference types in one language; frames name references only | Dafny | Two reasoning regimes; quantifiers over types that may hold references need `(!new)` |
| Two equalities: decidable `=` on `eqtype`, propositional `==` on anything | F* | `f1 = f2` a type error, `f1 == f2` fine; a function field changes a type's equality class |
| Value semantics by deep clone on every assignment and send | P | Covariant collections become sound; foreign types must implement `Clone` correctly or values are shared |
| Definitional η for records | Agda (default), Rocq (primitive projections) | Recursive records need `no-eta-equality` (Agda 2.9 `UnguardedEtaRecord`) |
| Identity, `eqv?` and structural equality side by side | Racket | No single canonical form; `eq?`-hashed tables observe identity |
| Entities equal by type + id; dangling references are values | Cedar | Reading an absent entity's attribute is a run-time error the validator does not rule out |
| Immutable structs equal by content ("egal"), mutable structs by identity, chosen per declaration | Julia | Mutability changes layout and equality together |
| Identity unobservable in the safe language | PureScript, Elixir, CUE | Recovered through the FFI or `unsafe-reference` (PureScript); mutation lives elsewhere (Elixir processes and ETS, CUE's tooling layer) |
| Polymorphic `==` checked at run time | Links (`(a, a) -> Bool`), Nix (functions unequal, except by identity inside containers) | `f == g` type-checks (Links) or depends on where it is written (Nix) |
| Unordered structural records, equal up to permutation; iteration order a separate value (folder) | Ur/Web (also PureScript, Links, Flix rows; PureScript's `RowToList` sorts by label) | Every generic function takes an order witness (Ur/Web) or sees labels alphabetically (PureScript) |

### 2.2 Numeric towers

```ts
// TypeScript: one IEEE number, a separate bigint that throws when mixed
0.1 + 0.2 === 0.3                 // false
Object.is(-0, 0)                  // false, yet -0 === 0
1n + 1                            // TypeError: cannot mix BigInt and other types
```

```rattle
// Rattle: operators are proof obligations, nothing checked at run time
pub fn find(items: &[u32], key: u32) -> Option<usize>
{   ... if items[i] == key { return Some(i); }   // in bounds: proved
    i += 1;                                      // no overflow: proved
}
```

```python
# Bend 2: F32 has no definition at all, only an axiom
law F32.add:       # Base: an axiom, nothing can be proved about it
  for a: F32
  for b: F32
  F32
```

```zig
// Zig: a width-indexed numeric family is an ordinary comptime function
pub fn Float(comptime bit_count: u8) type {
    return switch (bit_count) {
        16 => f16, 32 => f32, 64 => f64, 80 => f80, 128 => f128,
        else => @compileError("invalid float bit count"),
    };
}
```

```csharp
// C#: overflow is a lexical context, not a type
int a = x + 1;              // -2147483648, silently
int b = checked(x + 1);     // OverflowException
```

```python
# Python Decimal: exact, but the context is ambient
Decimal('0.1') + Decimal('0.1') + Decimal('0.1') - Decimal('0.3')   # Decimal('0.0')
Decimal('3.214').quantize(TWOPLACES, context=Context(traps=[Inexact]))   # raises Inexact
```

```fsharp
// F#: units checked, normalized and erased
[<Measure>] type cm
[<Measure>] type ml = cm^3
let convertg2kg (x : float<g>) = x / 1000.0<g/kg>
```

```ada
-- SPARK (real, UG "Type Contracts"): an integer type is its range; overflow is a proof obligation
type Nat is range 0 .. Integer'Last;
-- (sketch, Ada RM from general knowledge, unverified against the 2022 text)
type Byte  is mod 2**8;                       --  wraps by definition: the only types without overflow checks
type Money is delta 0.01 digits 14;           --  decimal fixed point: exact cents
```

```koka
// Koka (real, comment in std/core/int.kk): `int` is arbitrary precision and division is total
// "for the case where `d==0` we have that D%0 == D and D/0 == 0", so `x / y` has effect `total`, not `exn`
```

```move
// Move (real, as quoted by Certora): every operator aborts on overflow except shifts, which lose bits silently.
// This hand-written check had the wrong mask; it is the root of the Cetus exploit (about $223M).
public fun checked_shlw(n: u256): (u256, bool) {
    let mask = 0xffffffffffffffff << 192;   // should be 1 << 192, compared with >=
    if (n > mask) { (0, true) } else { ((n << 64), false) }
}
```

```effekt
// Effekt (real, stdlib effekt.effekt): one `Int`, three meanings
// LLVM: int64_t (64-bit integer)
// JS: 64-bit floating-point (64-bit IEEE 754)
// Chez: 64-bit integer
```

```dafny
// Dafny (real, Reference Manual §5.2.3; fp64 is on master, unreleased): IEEE hazards become proof obligations
method FloatingPointArithmetic() {
  var a: fp64 := ~0.1;          // approximate literals need `~`
  var b: fp64 := ~0.2;
  var c: fp64 := ~0.3;
  assert a + b != c;  // 0.1 + 0.2 != 0.3 due to rounding
}
// arithmetic and `<` require non-NaN operands; compiled `==` requires non-NaN and same-signed zeros
```

```fstar
// F* (real, part1_modules.rst): one operator name per type, overflow as a precondition, `int` unbounded
let f (x y : FStar.UInt32.t) (n m : FStar.SizeT.t) (i j : int)
  : Pure (FStar.UInt32.t & FStar.SizeT.t & int)
         (requires FStar.UInt32.fits (v x + v y) /\ FStar.SizeT.fits (v n + v m))
         (ensures fun _ -> True)
  = x + y, n + m, i + j
```

Dafny's manual warns that converting a variable to `fp64` "may cause verification timeouts due to Z3's difficulty combining quantifiers and floats" ([floating point](../languages/dafny/type-system.md#floating-point-arrived-late-with-obligations)). Its machine integers are newtypes over `int` (`newtype int32 = x | -0x8000_0000 <= x < 0x8000_0000`), so overflow is an obligation and the compiler picks a native representation by range; on JavaScript only `"number"` exists, so every other bounded type is a big-number object there ([numbers](../languages/dafny/type-system.md#2-numbers-and-text)). Rocq's machine numbers enter the kernel as *axioms with specifications* (`Primitive int := #int63_type. Axiom eqb_correct : …`), listed by `Print Assumptions`; one critical bug was a wrong `PrimFloat.leb` specification ([Rocq numbers](../languages/rocq/type-system.md#3-numbers-and-text)). Lean, Agda and Idris 2 do the opposite for `Nat`: an ordinary unary inductive that the compiler maps to a bignum. Cedar's `Long` errors on overflow and has no division; the validator does not track overflow, so `arithBoundsError` survives its soundness theorem ([soundness](../languages/cedar/type-system.md#what-validation-guarantees-the-soundness-theorem)). Haskell's numeric literals are overloaded (`3 :: Num a => a` is `fromInteger 3`) and resolved by `default (Integer, Double)`; `Int` overflow wraps, and Liquid Haskell reasons about `Int` as a mathematical integer, which its own papers list as imprecise ([Haskell numbers](../languages/haskell/type-system.md#numbers-and-text)). P's `int` is a 64-bit `long` in the checker and an unbounded `integer` in PVerifier, so "a proof about `integer` may not hold for the checked/implemented `long`" ([P soundness](../languages/p/type-system.md#soundness-and-known-holes)).

ATS types C's `int` addition as `int(i+j)` over unbounded indices, so "index arithmetic does not model overflow of the machine values it describes" ([numbers](../languages/ats/type-system.md#numbers-text-tuples-records)). Rust and Swift differ on the default: Rust panics on overflow in debug builds and wraps in release builds; Swift traps in both and spells wrapping `&+` ([Rust numbers](../languages/rust/type-system.md#numbers-and-text), [Swift numbers](../languages/swift/type-system.md#2-numbers-and-text)).

CUE makes fixed widths constraints on one exact number type, so a width is a bound like any other:

```cue
// CUE (real, spec "Predeclared identifiers" and tour "Numbers"): int and float are disjoint; widths are bounds
uint8:  >=0 & <=255
int64:  >=-9_223_372_036_854_775_808 & <=9_223_372_036_854_775_807
e: 4 & float    // _|_ conflicting values 4 and float (mismatched types int and float)
```

Until v0.18 the implementation rounded integer `+ - *` to 34 decimal digits, against the spec's "give an error if unable to represent an integer value precisely" ([CUE numbers](../languages/cue/type-system.md#numbers-arbitrary-precision-int-and-float-disjoint)). Nix's 64-bit integers raise an evaluation error on overflow and on division by zero ([Nix numbers](../languages/nix/type-system.md#2-numbers-and-text)); Flix defines division by zero as zero ("Controversial", its own docs say) and forbids every implicit numeric conversion, widening included ([Flix primitives](../languages/flix/type-system.md#primitives)); Terra's implementation converts any primitive to any other non-`bool` primitive implicitly, narrowing and float-to-int included ([Terra conversions](../languages/terra/type-system.md#implicit-conversions-are-wide)). Julia wraps, and 1.14 added explicit wrapping operators `+%`, `-%`, `*%` so that "in a future version, there may be opt-in support to detect unannotated wrapping in the default operators" ([Julia numbers](../languages/julia/type-system.md#2-numbers-and-text)). PureScript's `Int` wraps at 32 bits through `|0`, while its type-level `Int` literals are unbounded, so reflecting one out of range is a run-time error ([PureScript numbers](../languages/purescript/type-system.md#2-numbers-and-text)). Ur/Web and Links have one integer type with two meanings, by tier: a 64-bit C (Ur/Web) or 63-bit OCaml (Links) integer on the server and a JavaScript number in the browser. Elixir's integers are unbounded and, in its type system, "indivisible": there are no integer singleton or range types.

| Option | Who | Trade-off |
| --- | --- | --- |
| One float type | TS, Wing (`num`; `\` floor division) | `-0`, `NaN`, 2^53, float remainder all leak into "integers" |
| Exact bignum `int` + stdlib `Decimal`/`Fraction` | Python | Implicit widening (`1 + 2.0`); `Decimal` precision and rounding are per-thread context |
| Fixed widths, wrap by default | C#, Vine (`N32`) | Silent wraparound; lossy implicit `int`→`float` (C#) |
| Fixed widths, overflow checked, per-function opt-out | Blood `@overflow(wrap)` (1,930 uses) | Runtime checks unless a dominating guard proves them away (difference constraints, Inferred) |
| Every operator a proof obligation, `wrapping_*` opt-out | Rattle | Needs a prover for ordinary arithmetic; `MaybeNan<f64>` for floats |
| Unary `Nat` in the theory, machine word when compiled | Bend (48-bit cap), Lean `Nat` | Provable; compiled limit (Bend stops above 2^48−1) |
| Bit-vector integers in the theory | Bend `U32` = `Word(32n)` | Provable bit by bit, slow to reason about |
| Floats as axioms | Bend `F32` | Nothing provable; NaN payloads differ C vs JS |
| Arbitrary-width ints + arbitrary-precision comptime ints | Zig `u18`, `comptime_int` | Coerces only if the value fits |
| Saturating `Nat` subtraction | Unison (`0 - 1 == 0`) | Partiality hidden as a wrong answer |
| Units as normalized, erased type data | F# | One dimension (units), no general indices |
| Overflow traps by default, wrapping operators `&+` | Swift, Hylo, Move (all ops abort except shifts) | Run-time traps; Move's unchecked shifts were the bug class behind Cetus |
| Overflow panics in debug, wraps in release; `checked_*`/`wrapping_*`/`saturating_*` | Rust | Same source, two semantics by build mode; `as` truncates silently |
| Integer types declared by range; modular, binary fixed-point and decimal types; no implicit conversion | SPARK (Ada) | Each range is a free assumption for the prover; verbose conversions; floats with NaN/infinity treated as invalid |
| Arbitrary-precision `int` with total division (`D/0 == 0`) | Koka | Division by zero is a wrong-looking answer, not an error (cf. Lean) |
| Unbounded index arithmetic over machine integers | ATS | The type `int(i+j)` can be false after C overflow |
| Backend-dependent `Int` (i64 native, double on JS) | Effekt | One program, different answers per target; Effekt's own page lists it under "leave" |
| 63-bit tagged `int` that wraps; unboxed `float#`, `int32_u`, SIMD in kinds | OxCaml | No overflow checking; unboxed types need layout-aware generics |
| Unbounded `int` in specs and code; machine integers as newtypes with overflow obligations, native representation chosen by range | Dafny | JS gets big-number objects for every bounded type except `"number"`; `-128 <= c < 128` ill-typed for `c: int8` |
| Unbounded `int`; machine-integer operators with `fits` preconditions, wrapping as a separate operator (`+%^`) | F* | Every arithmetic site an SMT obligation |
| Floats with NaN and signed-zero obligations; ghost `==` bitwise | Dafny `fp64` (master) | Z3 struggles with quantifiers plus floats; C# backend only so far |
| Machine numbers as kernel primitives specified by axioms | Rocq (`int63`, `float64`, arrays, strings) | Specifications trusted; a wrong spec is a kernel bug |
| Unary `Nat` in the logic, bignum when compiled | Idris 2 (any type shaped like `Nat`), Agda (`BUILTIN NATURAL`), Lean | Arithmetic needs built-ins to be fast in the checker |
| Width of `Int` decided by the backend | Idris 2 (32-bit `Number` on JS, 64-bit on Chez), Effekt | Docs advise fixed-width types for portable semantics |
| 64-bit `Long` that errors on overflow, no division | Cedar | Overflow left to run time (`arithBoundsError`) |
| Overloaded literals with defaulting rules | Haskell (`fromInteger`, `default (Integer, Double)`) | `Int` wraps silently; the verifier must know which arithmetic it reasons about |
| Exact numeric tower (bignums, rationals) with boxed flonums | Racket | Exact arithmetic is the default; floats allocate unless unboxed |
| Different integer semantics per engine | P (`long` in PChecker, unbounded in PVerifier), TLA+ (TLC caps at 2^31 − 1, Apalache uses SMT integers) | A proof and a check can disagree on overflow |
| One arbitrary-precision number line, `int` and `float` disjoint, fixed widths as bounds (`uint8: >=0 & <=255`) | CUE | Exact and simple for configuration; no IEEE floats, which programs and SMT float theories need |
| 64-bit integers whose overflow and division by zero are evaluation errors | Nix | No wrapping surprises; no bignum |
| Fixed widths, no implicit conversions at all, division by zero equals zero | Flix | `x / 0 == 0` (as Koka); overflow presumably wraps (unverified) |
| Implicit conversions between all primitives, narrowing and float-to-int included | Terra | Silent truncation; "contradicts the exact-number requirement" (Terra's page) |
| Wrapping by default with explicit wrapping operators (`+%`) so plain ones can later be checked | Julia 1.14 | Today both behave the same |
| Unbounded integers, integers indivisible in the type system | Elixir | No integer literal or range types |
| One integer type whose width depends on the tier (C or OCaml on the server, JS number in the browser) | Ur/Web, Links | Above 2^53 behaviour in the browser undocumented (Ur/Web, unverified) |
| 32-bit wrapping `Int` at the value level, unbounded `Int` at the type level | PureScript | The same spelling means a bounded value and an unbounded type |

Signals worth a checklist, from Python's `Decimal`: inexact, rounded, overflow, division by zero, invalid operation ([numbers](../languages/python/type-system.md#numbers), [open question 9](../design.md#open-question-9-decimal)). Floats in verified code: [open question 10](../design.md#open-question-10-floats-in-verified-code).

### 2.3 Text

```csharp
// C#: char is a UTF-16 code unit
string s = "𐑉";            // Deseret letter: two chars, U+D801 U+DC49
char.ToUpperInvariant(s[0]); // operates on half a character
ReadOnlySpan<byte> auth = "AUTH "u8;   // UTF-8 literal: a span, not a string
```

```python
# Python: code points, lone surrogates allowed; full case folding is a separate call
'straße'.lower()      # 'straße'
'straße'.casefold()   # 'strasse'
def run(q: LiteralString): ...   # tracks literal-ness through +, join, f-strings (sketch)
```

```zig
// Zig: the length is in the type, the bytes are not
// "GET" : *const [3:0]u8
```

| Option | Who | Trade-off |
| --- | --- | --- |
| UTF-16 code units | TS, C# (`Rune` as a validated scalar), Wing (`str`, indexed by `num`), PureScript (`Char` is one code unit, so astral characters "cannot be represented as `Char` values"), Flix (Java `String`) | Lone surrogates; half-character operations |
| Code points incl. surrogates, no char type | Python | `s[0] == s[0:1]`; can't match scalar-value `Text` ([§5.3](../design.md#53-text)) |
| Unicode scalar `Char` | Vine, Unison (`?a`), Bend (`Chr{code: U32}`) | Bend's `String` is a linked list: slow |
| Byte slice, length in type | Zig | No encoding guarantee in the type |
| Bytes that stay valid UTF-8; scalar `Char` as a refined `u32` (`< 1114112`, surrogates excluded) | Blood | No `+` on `str`; a refined `str` is not built yet; `push_byte` carries `requires b < 128` |
| Slicing obligation on char boundaries | Rattle (`&a[i..j]` on text) | Needs proofs for every slice |
| Provenance type (`LiteralString`) | Python | Tracks literal-ness, not the value |
| String types computed at type level | TS template literals ([metaprogramming](../languages/typescript-effect/metaprogramming.md)) | Erased; no value proof behind them |
| UTF-8 bytes, scalar `char`, no integer indexing; byte-range slicing panics off a char boundary | Rust | Indexing a string is a type error; slicing is a run-time check |
| Grapheme-cluster `Character`, opaque `String.Index` | Swift | Integer positions unavailable; `UTF8Span` for byte views |
| `String` indexed by its length, `charNZ` elements | ATS | Bounds proved statically; contents not in the type; C `char*` encoding |
| UTF-8-checked `vector<u8>` as a library type | Move | Text has no special status |
| Typed string interpolation through a literal protocol | Swift `ExpressibleByStringInterpolation` | Interpolated parameters arrive separately (SQL builders); no compile-time access to the characters |
| Latin-1 `String` as a fixed-length array | SPARK | No text type in the sense of [§5.3](../design.md#53-text) |
| Bytes with no encoding (`string`, `char` 8-bit, `Uchar.t` aside) | OxCaml (OCaml) | Encoding is a convention |
| Representation per backend (UTF-8 on LLVM, JS string on JS) | Effekt | Text semantics differ by target; Koka keeps UTF-8 with `sslice` views on every target |
| `string` = `seq<char>`, `char` a scalar value by default (`--unicode-char`) | Dafny | `<` on strings means *prefix*; libraries record which char mode they were built with |
| Strings with equality and `*`-patterns only | Cedar | A size operation was dropped after differential testing found the Lean model and Rust disagreeing (bytes vs code points vs graphemes) |
| Strings as uninterpreted identifiers | Apalache (each literal a unique constant), Quint ("strings are just more liberal identifiers") | No string theory on purpose: "we should not introduce hard problems" (Quint RFC007) |
| `string` checked to stay valid UTF-8 | F* (since Dec 2026, PR #4947) | — |
| List-of-`ascii` strings in the library, primitive byte strings in the kernel | Rocq | Two representations; the primitive one is an axiom |
| Postulated `String` with a handful of primitives; `Char` a code point, surrogates mapped to U+FFFD | Agda | No string reasoning beyond the primitives |
| `String = [Char]` linked list; `Text` (UTF-8) and `ByteString` in libraries | Haskell | The default string type is a list |
| Mutable strings from procedures, immutable from the reader | Racket | `immutable?` tells which |
| UTF-8 bytes indexed by byte offset | Julia (malformed UTF-8 representable), Ur/Web (byte and UTF-8 functions side by side since 2019) | Two length functions in Ur/Web (`strlen` vs `strlenUtf8`) |
| `String` a base type, no longer `[Char]` | Links | The list version let non-SQL string code into queries (a recorded hole, now fixed) |
| Valid UTF-8 `string` (no surrogates) beside `bytes`; `len` counts bytes; RE2 regexes as constraints | CUE | Comparison byte-wise |
| UTF-8 binaries typed field by field with bit syntax (`<<head::binary-size(2), rest::binary>>`), checked per segment at run time | Elixir | A typed view of bytes, not of text |
| Bytes plus a **string context**: the set of store paths the string mentions, unioned by concatenation and interpolation | Nix | Dependencies tracked in values, untyped; `unsafeDiscardStringContext` drops them; attribute names must be context-free |
| No string type; `rawstring` = `&int8` | Terra | Text is C library calls or Lua at compile time |

### 2.4 Algebraic data, records and rows

Same idea, a tagged sum with exhaustive match:

```lean
inductive BoolExpr where            -- Lean: the kernel generates a recursor
  | var (name : String)
  | val (b : Bool)
  | or  (p q : BoolExpr)
  | not (p : BoolExpr)
```

```scala
enum Expr[A]:                       // Scala 3: one enum for enums, ADTs and GADTs
  case Var(name: String)
  case Apply[A, B](fun: Expr[B => A], arg: Expr[B]) extends Expr[A]
```

```zig
const Event = union(enum) {         // Zig: adding a variant breaks every switch without `else`
    deposited: u64,
    withdrawn: u64,
    closed,
};
```

```fsharp
type Shape =                        // F#: named cases with named fields
    | Rectangle of width : float * length : float
    | Circle of radius : float
```

```blood
pub linear struct Link {            // Blood (Real, crypt libs/relay/link.blood): a kind on the declaration
    client: ws.WsClient
    session: Session
}
pub struct std.json.Attrs {         // Blood (Real, std/json.blood): field defaults
    omit_empty: bool = false,
    rename: str = "",
    // …
}
```

```python
type Shape is Data:                 # Bend 2: the kind says whether values copy
  Circle{r: U32}
  Square{s: U32}
```

```ats
// ATS (real, book ch. 10): a constructor carries an index equation; matching assumes it
datatype list (a:t@ype+, int) =
  | list_nil (a, 0) of ()
  | {n:nat} list_cons (a, n+1) of (a, list (a, n))
```

```ada
-- SPARK (real, UG logging_discr): a discriminant selects the variant and sizes a field
type Log_Type (Kind : Log_Kind; Capacity : Natural) is record
   case Kind is
      when Min_Max_Values =>
         Min_Entry : Integer;
         Max_Entry : Integer;
      when Last_Values =>
         Log_Data : Integer_Array (1 .. Capacity);
         Log_Size : Natural;
   end case;
end record;
```

```move
// Move (real, Aptos Move Book): abilities on the declaration; recursion forbidden even through generics
struct Pair(u64, u8) has copy, drop;
struct Foo<T> {
  x: Foo<u64> // error! 'Foo' containing 'Foo'
}
```

ATS has four data forms, one per pair of linear/non-linear and program/proof (`datatype`, `datavtype`, `dataprop`, `dataview`), and the proof forms are erased ([ATS ADTs](../languages/ats/type-system.md#algebraic-datatypes-refined-by-indices)). Move has no `Box`, so lists and trees are built from vectors, tables or object ids ([Move ADTs](../languages/move/type-system.md#algebraic-data-types-structs-and-enums)). Vale's sums are sealed interfaces whose cases are separate structs on the heap, with exhaustive `match` still Planned ([Vale ADTs](../languages/vale/type-system.md#3-algebraic-data-types-interfaces-and-sealed-interfaces)). Koka splits recursive data by termination: `type` is finite and inductive, `co type` co-inductive, `div type` arbitrary, and a negative occurrence needs `div type` ([Koka data](../languages/koka/type-system.md#inductive-co-inductive-divergent)).

Records and rows, from fixed to open:

```unison
-- Unison 2.0: anonymous records, sorted fields, row variables, type-changing update
setName : {name: Text | r} -> v -> {name: v | r}
sum3 {extra: "ignored", x: 1, y: 2, z: 3}  -- 6: functions take supersets
```

```ship
// Ship: derived record types keep the base type's invariants
type SeatSummary = Project(Account, .handle, .seats);
type AccountPatch = sparse { ..Account };   // every field Option: keep, clear, replace
```

```python
class Movie(TypedDict, closed=True):         # Python: closedness is explicit (PEP 728)
    name: str
    year: ReadOnly[int]
    rating: NotRequired[float]
```

```scala
type Person = (name: String, age: Int)       // Scala 3: named tuple, names erased
```

```wing
// Wing (real): immutable structs with multiple inheritance; the compiler derives a JSON schema
struct Foo { f: str; }
struct Bar extends Foo { b: num; }
let jBar = { f: "bar", b: 10};
let b = Bar.fromJson(jBar);                  // validated; tryFromJson returns Bar?
```

Wing has records but no sums: enums are C-style constants and #977 "Algebraic data types" is open ([structs](../languages/wing/type-system.md#4-structs-classes-interfaces-enums), [schema](../languages/wing/metaprogramming.md#2-derived-structural-types-struct--json-schema)).

```quint
// Quint (real, testFixture/apalache/genericRowParam.qnt): structural records with an explicit row variable
module base {
  type Generic[other] = { foo: int | other }
  var s: Generic[other]
}
module genericRowParam {
  import base.*
  type Concrete = Generic[{ bar: bool }]
  action init = s' = { foo: 1, bar: true }
  action step = s' = if (s.bar) { ...s, foo: s.foo + 1 } else s
}
```

Quint's rows are Leijen-style ("Extensible records with scoped labels"), with no `keyof`, mapped types or type-level computation over them ([records with rows](../languages/tla/type-system.md#records-with-rows)). The record discipline was a retrofit: Apalache's first typing of TLA+'s heterogeneous record sets let `m.a > m.b` check across shapes, and its docs still call it "the current (unsound) typing discipline" until specs move to explicit variants ([Snowcat](../languages/tla/type-system.md#apalaches-snowcat-types-in-comments)). Cedar records allow depth subtyping only, "to make the SMT encoding … tractable" ([subtyping](../languages/cedar/type-system.md#subtyping-equality-and-the-strict-restrictions)); P's named tuples are structural but two with different field names are different types, with no width subtyping and no spread ([records](../languages/p/type-system.md#records-tuples-and-named-tuples)).

Batch C brings four row systems and two non-row alternatives. Ur/Web makes field names a kind (`Name`), type-level records a kind (`{K}`), and adds `$` (record type from a row), `++` (concatenation of rows that share no name) and disjointness constraints `[r1 ~ r2]` that the compiler always proves itself ("There is no syntax for writing manual proofs"):

```ur
(* Ur/Web (real, tutorial ch. 2): `::` is an explicit type argument, `:::` an inferred one *)
fun project [nm :: Name] [t ::: Type] [ts ::: {Type}] [[nm] ~ ts] (r : $([nm = t] ++ ts)) : t = r.nm
project [#B] r          (* t, ts and the disjointness proof are inferred *)

(* type-checks only because `map f (c1 ++ c2) ≡ map f c1 ++ map f c2` is a definitional equality *)
fun concat [f :: Type -> Type] [r1 :: {Type}] [r2 :: {Type}] [r1 ~ r2]
           (r1 : $(map f r1)) (r2 : $(map f r2)) : $(map f (r1 ++ r2)) = r1 ++ r2
```

The checker knows commutativity and associativity of `++`, map fusion, map identity and map over concatenation; the PLDI paper counts 580 disjointness proofs, 13 uses of distributivity and 5 of fusion in one ORM component, none written by hand ([what normalisation the checker performs](../languages/urweb/metaprogramming.md#what-normalisation-the-checker-performs)). There is no subtyping, because "symmetric concatenation of records" would make it ambiguous which side drops a field ([records](../languages/urweb/type-system.md#records-are-structural-and-unordered)). PureScript has rows as a kind (`Row k`) reused for records, `Variant`, `Run` effect sets and UI slots, with row polymorphism inferred and no subtyping:

```purescript
-- PureScript (real, language reference and compiler test failing/ExtraRecordField)
addProps o = o.foo + o.bar + 1
-- inferred:  forall r. { foo :: Int, bar :: Int | r } -> Int

full :: { first :: String, last :: String } -> String
oops = full { first: "Jane", last: "Smith", age: 29 }
--   Type of expression contains additional label age.
```

Five row relations are solved by the compiler, not by user instances: `Cons`, `Lacks`, `Union`, `Nub` and `RowToList` (which lists a closed row's fields sorted by label), each with functional dependencies in the useful directions; rows may contain a label twice (Leijen's scoped labels), which is why `Record.delete` needs a `Lacks` constraint ([compiler-solved row constraints](../languages/purescript/type-system.md#65-compiler-solved-row-constraints)). Links uses one Rémy-style row for records, variants, effects and session choices, with each label present, absent or presence-polymorphic:

```links
# Links (real, tests/records.tests): extension needs the label absent; `l-` says so
fun (r : (|a)) {(l=42|r)}          # rejected: a might already contain l
fun (x : (a{%b}|%c)) {x : ()}      # a possibly-absent label in a closed row
# stdout : fun : (()) -> ()
```

Links rows say "at least these fields" and "these fields are absent", and stop there: no `keyof`, no iteration, no type-level computation; the one built-in map over a row derives a table's writable and needed rows from its read row ([what rows give a mapped-types goal](../languages/links/type-system.md#what-rows-give-a-mapped-types-goal-and-what-they-do-not)). Flix's records are row-polymorphic too (`{ +z = 3 | p1 }` extends, `{ -y | p1 }` restricts), every argument but the last is a singleton record so named arguments cannot be swapped, and records cannot have trait instances ([Flix records](../languages/flix/type-system.md#3-records-and-row-polymorphism)).

Elixir's map types and CUE's structs reach the same ground without rows. Elixir writes "this key is absent" as a type, and the checker computes such types for library calls:

```elixir
# Elixir (real, "Gradual set-theoretic types" reference and cheatsheet)
%{name: binary(), age: integer()}                 # closed: exactly these keys
%{..., name: binary(), age: integer()}            # open
%{name: binary(), age: if_set(integer())}         # optional key
%{..., age: not_set()}                            # result type of Map.delete(map, :age)
%{atom() => binary(), root: integer()}            # all atom keys binary, except :root
```

CUE has width subtyping built in (`{a: 1, b: 1} ⊑ {a: 1}`), three field states ordered `{a: x} ⊑ {a!: x} ⊑ {a?: x}`, and closedness: a definition closes recursively, `...` reopens one level, and closedness is "the one concept CUE has redefined repeatedly", with breaking changes in v0.18 ([CUE closedness](../languages/cue/type-system.md#closedness-is-still-moving)). Julia's `NamedTuple{(:a, :b), Tuple{Float64, String}}` puts field names in the type as a tuple of symbols, and `merge`/`structdiff` compute derived named-tuple types inside `@generated` functions, at run time per type ([Julia generated functions](../languages/julia/metaprogramming.md#6-generated-functions-code-from-types)). Nix's attribute sets are its only records, modules and objects, typed by convention (`_type`) and, for configuration, by the module system's `submodule` and `freeformType` ([submodule](../languages/nix/modules.md#submodule-typed-nested-records)). Terra has nominal C structs with untagged unions inside and structural, interned tuples.

Agda declares a datatype together with a function over it (induction-recursion), the shape a universe of codes needs; Lean's kernel does not accept it:

```agda
-- Agda (real, manual "Mutual recursion")
data TypeCode : Set
Interpretation : TypeCode → Set

data TypeCode where
  nat : TypeCode
  pi  : (a : TypeCode) (b : Interpretation a → TypeCode) → TypeCode

Interpretation nat      = Nat
Interpretation (pi a b) = (x : Interpretation a) → Interpretation (b x)
```

```fstar
// F* (real, Part1.Inductives.fst): exhaustiveness is semantic; the refinement makes the third arm unreachable
let only_two_as_int (x:three { not (Three_of_three? x) })
  : int
  = match x with
    | One_of_three -> 1
    | Two_of_three -> 2                 // no third arm: SMT proves it unreachable
```

Dafny generates the same discriminators (`Cons?`) and makes destructors partial: `Cons(5, Nil).tail.head` is an ill-formedness obligation, not a run-time exception ([datatypes](../languages/dafny/type-system.md#3-algebraic-datatypes)). Rocq has coinductive types in its kernel and the manual itself steers users from the "positive" style, which breaks subject reduction, to records with primitive projections ([coinductive types](../languages/rocq/type-system.md#coinductive-types-positive-versus-negative)); Agda has three coinduction mechanisms, one of them (sized types) known inconsistent ([coinduction](../languages/agda/type-system.md#5-coinduction-three-generations)). P has no sum types at all: the event (a name plus a typed payload, dispatched by the current state's handler table) is its tagged union, and the alternative is `any` with a run-time `as` cast ([P unions](../languages/p/type-system.md#unions-literals-and-sum-types-absent)).

| Option | Who | Trade-off |
| --- | --- | --- |
| Inductive types with kernel recursors, positivity check | Lean | No induction-recursion; nested inductives compiled to mutual ones |
| Indexed families (GADTs over values) | Lean `Vect`, Bend | Index arithmetic needs casts (§2.6) |
| GADTs over types only | Unison, Scala `enum` | No value indices (`Vec` needs Peano types) |
| Kind on the declaration (`is Data`, `linear`, `enum*`; Blood's `Copy` moved to `@derive(Copy)`, checked structurally; Move `has copy, drop, store, key`; ATS `datavtype`) | Bend, Blood, Vine, Move, ATS | Copyability visible in the type; generic code needs bounds (`?Discard`, `T*`, Move `T: drop`) |
| Closed class hierarchies | C# 15 `closed` | Closure not transitive; exhaustiveness depends on visibility |
| Discriminated object unions | TS, effect `TaggedEnum` | Tag uniqueness is a convention; generics need `WithGenerics` |
| Nominal records, `extends` by composition | Lean `structure` | No subtyping; explicit `toParent` |
| `embed` promotion by projection | Ship | Clashing names not promoted |
| Row-polymorphic anonymous records | Unison 2.0, Ship tag rows | Rows can't be mapped, keyed or iterated (Unison) |
| Derived record types (`Project`, `sparse`, `Partial`) | Ship (keeps `ensure`), TS mapped types | TS's `Partial` drops refinements; Python has none, nor does any Batch A language (Rust generates sibling structs with derive macros; Swift key paths reach one field at a time, with no enumeration). Batch B: Idris 2 and Agda write `Partial` as an ordinary function over a schema value (§2.6); Haskell approximates it with higher-kinded data (`User Maybe`), `Generic`-mapped representations or type-level rows, none over a plain `data` declaration in one line ([Haskell `Partial`](../languages/haskell/metaprogramming.md#partial-pick-omit-attempts-and-their-cost)). Batch C: Ur/Web (`$(map option r)`) and PureScript (`Union`, `RowToList` classes) compute them over rows, CUE over a schema with comprehensions; see the [side-by-side](#side-by-side-partial-pick-omit-and-a-typed-pick) |
| Closed vs open vs `extra_items` structural dicts | Python `TypedDict` | Purely static: `Movie(...)` is a plain `dict` |
| Field defaults in the declaration | Blood, Koka (`realname : string = name`) | Default construction never bypasses fields (cf. C# `default(T)`) |
| Immutable records only, schema derived for `fromJson` | Wing structs | No sum types; extra fields ignored on decode; the schema is fixed by the compiler, no user codecs |
| Nominal `enum` + `struct`, exhaustive `match`, `#[non_exhaustive]` for library growth | Rust, Swift (`@frozen` / `@unknown default`), Hylo (`match` to typing) | No structural records; Swift tuples can't conform to protocols |
| Constructors with index equations, four data forms (program/proof × linear/not) | ATS | Indices from a fixed constraint domain only |
| Variant records with discriminants that size fields | SPARK | No pattern matching with bindings; discriminant checks on field access |
| Sealed interfaces of heap structs | Vale | Every case behind a pointer and vtable; no `match` yet |
| `type` / `co type` / `div type` / `open type` + `extend type` | Koka | Termination class chosen on the declaration; open types need catch-all arms |
| No recursive types, abilities on the declaration | Move | Recursive structure through vectors, tables or ids |
| Field defaults and copy constructors with named arguments (`brian(age = …)`) | Koka | Record update is a plain function call |
| Labelled tuples (`~sum:0, ~product:1`), unboxed records `#{ … }` | OxCaml (labelled tuples upstream in 5.4) | Partial patterns need the type from context |
| Boxed functions only in data (`Op[Z](…, combine: (Z, Z) => Z at {})`); existential constructor parameters | Effekt | A stored function must declare its capture set |
| Induction-recursion and induction-induction; case trees, not eliminators, in the core | Agda | The case-tree checker joins the trusted base |
| Mutual, nested and coinductive inductives as kernel primitives | Rocq | Positive coinductive types break subject reduction; negative ones lose η |
| Exhaustiveness decided by SMT from refinements; discriminators `C?` and refined projectors | F*, Dafny (partial destructors as obligations) | Coverage errors come from the solver |
| Structural records with explicit row variables, spread update; exhaustive sum types | Quint | No recursion, no mapped types over rows |
| Records with depth-only subtyping, no width subtyping | Cedar | Exact SMT encoding of records as datatypes; less flexible than TypeScript |
| Named tuples only, no sums, no recursive types; events as the tagged union | P | Trees and lists go to foreign types the checker cannot see |
| Nominal ADTs and GADTs; zero-cost `newtype` with roles | Haskell | Incomplete matches warn, record selectors on the wrong constructor crash |
| Nominal `struct` plus `#:prefab` structs named by shape (readable, serializable) | Racket | Two identities for structs |
| Names as a kind, rows as a kind, `$`/`++`/`map` with their laws in definitional equality, disjointness proved automatically | Ur/Web | Only uniform maps; every generic function carries `[r1 ~ r2]` binders and a folder; no subtyping |
| Rows as one kind reused for records, open variants, effect sets and slots; five compiler-solved relations; duplicate labels | PureScript | Duplicates force `Lacks`/`Nub` constraints; results only through constraints (§2.6) |
| One row for records, variants, effects and session choices, with presence (`l:A`), absence (`l-`) and presence variables | Links | Presence variables appear in inferred types; no iteration over rows |
| Extend (`+z`), update and restrict (`-y`) on row-polymorphic records; records as named arguments | Flix | Records cannot have trait instances; no mapped types |
| Map types with required, optional (`if_set`), absent (`not_set`) keys, open (`...`) or closed, plus domain keys (`atom() => binary()`) | Elixir | Domain keys only at the top of each basic type; users cannot yet name types |
| Width subtyping built into the order; regular / required (`!`) / optional (`?`) fields; closed definitions, `...` to reopen | CUE | Closedness interacts with everything and changed in 2026 |
| Field names as a tuple of symbols in the type (`NamedTuple`); derived types computed by `@generated` code | Julia | Checked at run time only; `DataFrame` is not parameterized by column types |
| A record per option tree, typed by merge rules (`submodule`, `freeformType`, `attrTag`) | Nix module system | Types checked during evaluation; `either` picks the first shallow match |
| Variants matched by a record of handlers (`match : variant ts -> $(map (fn t' => t' -> t) ts) -> t`), so exhaustiveness is a record equation | Ur/Web | — |
| No sum types: abstract supertype plus subtypes, or a struct with an untagged `union` | Julia (`MethodError` for a missing case), Terra, Elixir (tagged tuples), Nix (`_type` tags) | Exhaustiveness unchecked (Elixir's checker reports redundant and unreachable clauses since 1.20) |

#### Side by side: `Partial`, `Pick`, `Omit` and a typed `pick`

The derived-record cases from [design §6.2](../design.md#62-type-level-computation), in the routes the studied languages offer: TypeScript's mapped types, rows with built-in laws (Ur/Web), rows with solver-built relations (PureScript), one lattice of values (CUE), types computed by total functions (Idris 2, already in [§2.6](#mapped-and-literal-types-written-as-dependent-types)), and Haskell's type-level libraries. Snippets are from each language's metaprogramming page.

```ts
// TypeScript (real, metaprogramming page): every case is a library alias over mapped types; `as` remaps or drops keys
type Concrete<T> = { [K in keyof T]-?: T[K] }                              // Required<T>
type DropKind<T> = { [K in keyof T as Exclude<K, "kind">]: T[K] }          // Omit<T, "kind">
type Getters<T>  = { [K in keyof T as `get${Capitalize<K & string>}`]: () => T[K] }
const Person = (args: Omit<Person, "_tag">): Person => ({ ...args, _tag: "Person" })
// (sketch, not on the page) the usual typed pick: keys are a value whose literal type is kept
declare function pick<T, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K>
```

```ur
(* Ur/Web (sketch, metaprogramming §6; Partial is the real tlc.ur pattern) *)
con optionify = map option
val p : $(optionify [A = int, B = string]) = {A = Some 1, B = None}     (* Partial: fields present, as option *)

val noA  = x -- #A                                                       (* Omit one field *)
val noAB = x --- [A = _, B = _]                                          (* Omit several *)

(* Pick: the dropped row is inferred from the expected type *)
fun pick [keep ::: {Type}] [drop ::: {Type}] [keep ~ drop] (r : $(keep ++ drop)) : $keep = r --- drop
val ab : {A : int, B : float} = pick {A = 1, B = 2.0, C = "x"}

(* a typed pick with the keys written by the caller: a type argument, not a value *)
fun pickK [keep :: {Type}] [drop ::: {Type}] [keep ~ drop] (r : $(keep ++ drop)) : $keep = r --- drop
val ab' = pickK [[A = _, B = _]] {A = 1, B = 2.0, C = "x"}
```

```purescript
-- PureScript (real, react-basic-dom): Partial as "a subset of the fields may be given", absent not Nothing
div :: forall attrs attrs_. Union attrs attrs_ Props_div => Record attrs -> JSX

-- (real, purescript-record) Omit one field, with Lacks because rows may repeat a label
delete :: forall r1 r2 l a. IsSymbol l => Lacks l r1 => Cons l a r1 r2 => Proxy l -> Record r2 -> Record r1

-- (real, purescript-record-extra) Pick: the kept keys come from the result type and are reflected to strings
pick :: forall a r b l. Row.Union b r a => RL.RowToList b l => Keys l => Record a -> Record b
ab :: { a :: Int, b :: String }
ab = pick { a: 1, b: "x", c: true }          -- (sketch) keys inferred from the annotation

-- (sketch) Partial as "every field Maybe": a class over the RowList; the result has no name of its own
class MaybeFields :: RowList Type -> Row Type -> Constraint
class MaybeFields rl out | rl -> out
emptyPatch :: forall rl p. RowToList User rl => MaybeFields rl p => … => Record p
```

```cue
// CUE (sketch, type-system §13): a schema is a value, so a derived schema is a comprehension over it
#User: {
	name:  string
	email: =~"@"
	age:   int & >=0
}
#PartialUser: {
	for k, v in #User {
		(k)?: v
	}
}
#Public: {                                     // Omit email
	for k, v in #User if k != "email" {
		(k): v
	}
}
patch: #PartialUser & {email: "a@b.c"}         // ok: name and age absent
```

```haskell
-- Haskell (sketch, metaprogramming page): higher-kinded data, or an anonymous row from row-types
data User f = User { name :: f String, age :: f Int }
type PartialUser = User Maybe                 -- Partial<User>, if User was written with f

type UserR    = "name" .== String .+ "age" .== Int
type NameOnly = Rec (UserR .- "age")          -- Omit<User, "age">, over a row that is not the declared User
```

Idris 2's version is the schema-and-function construction in §2.6: `Partial = map (\(k, t) => (k, Maybe t))` over a `List (String, Type)`, and a field lookup `get k r` that demands an `auto` proof of `HasField k t s`.

| Route | `Partial` | `Pick` / `Omit` | Typed `pick(obj, keys)` | Run-time keys | Remap keys, filter by value type | Can the result type be named? | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TypeScript mapped types | Yes, homomorphic (keeps `?`, `readonly`) | Yes | Yes, keys a value with literal types | Only as a union of literal keys | Yes (`as`, conditional types, `Capitalize`) | Yes (`type P = Partial<User>`) | Unsound and erased; drops refinements; checker budgets |
| Ur/Web rows | `$(map option r)`: fields present as `option`, never absent | Yes (`--`, `---`, `keep ++ drop`) | Keys a type argument (`pickK [[A = _, B = _]]`) | Impossible: the schema must be static | **Impossible**: names have no string form, `map` is uniform | Yes (`con optionify = map option`) | `[r1 ~ r2]` binders and folders in signatures; errors print `map` and unification variables |
| PureScript rows | Yes: `Union given missing All` (absent fields), or a mapping class | Yes (`Record.Extra.pick`, `Record.delete`) | Keys come from the result type (annotation or `@`) | Impossible | Yes (`Symbol.Append`, instance chains; no built-in `Capitalize`) | **No**: only as a constraint's output | Compile time grows with row size (~800 ms over a 200-field row against 25 ms; errors of ~152 KB reported) |
| CUE lattice | An incomplete value already is one; or a comprehension `(k)?: v` | Comprehension with `if`; no omit operator | — (functions are a 2026 experiment) | Yes: there is no static phase, so keys are values (analysis) | Dynamic labels `(k)` (analysis) | Per schema (`#PartialUser`); generic only through the functions experiment (analysis) | `for` skips optional and required fields; checked only during evaluation |
| Idris 2 / Agda schemas | `map` on the schema | List functions on the schema (analysis) | `get k r` with an `auto` proof | In principle: a schema can be a run-time value of a dependent pair (analysis) | Strings are values; whether `unpack`/`split` reduce during unification is unverified | Yes | Not over existing `record` declarations without reflection; errors read as failed proof search |
| Haskell libraries | HKD (`User Maybe`) or `HKD User Maybe` (`higgledy`) | Row types (`.-`), not over a declared `data` | — | No | Type families over `Symbol` (analysis) | HKD yes; rows and `Generic` no | HKD rewrites the declaration; rows and `Generic` cost compile time and long errors |

The table separates two questions that TypeScript answers together (analysis). Whether a derived type can **inspect names and field types** splits Ur/Web (no, by design, "to keep parametricity and inference") from PureScript and TypeScript (yes). Whether the result can be **named** splits PureScript (no: "There is no `type Patch r = …` that a user can name") from Ur/Web (yes: type-level functions are ordinary constructors). PureScript's own options section proposes making the row relations "ordinary total functions on rows so results can be named", which is the Idris 2 route.

The other Batch C languages cover less of the table. Links and Flix remove or add one literal label (`(l-|a)`, `{ -y | p }`) and have no type-level iteration; Elixir's checker computes `%{..., age: not_set()}` for `Map.delete(map, :age)` but users cannot write or name such a type; Julia derives `NamedTuple` types with `merge` and `structdiff` (its `Omit`) at run time; the Nix module system derives option documentation and checks, not types; Terra computes struct layouts in Lua (exotypes), unchecked.

### 2.5 Unions, literals and narrowing

The same `"GET" | "POST"` in each language:

```ts
type Method = "GET" | "POST"                                   // TypeScript
const req2 = { url: "https://x", method: "GET" } as const      // keeps the literal
const palette = { … } satisfies Record<"red" | "green" | "blue", string | RGB>
```

```scala
val m: "GET" = "GET"                                           // Scala 3: every literal a singleton
val a = if cond then UserName("Eve") else Password(123)        // a: ID   (soft union widened)
val b: UserName | Password = if cond then UserName("Eve") else Password(123)  // kept
```

```python
Literal[Literal[1, 2], "foo"]      # Python: == Literal[1, 2, "foo"]
Literal[3 + 4]                     # ✗ "Arbitrary expressions ... are not allowed"
reveal_type(foo + 5)               # int: arithmetic never stays literal (pyright extends this)
```

```python
# Bend 2 (sketch): a literal union is a disjunction of equality proofs
def OneOf(+s: String, ls: List<&2, String>) -> Type:
  match ls:
    case Nil{}:
      Empty
    case Con{l, rest}:
      Or({s == l : String}, OneOf(s, rest))
def post() -> Method():
  ("POST", Inr{Inl{{==}}})
```

```
# BendTT core: label enumerations, and the fallback arm sees <L \ k>
Nat.arms : ∀t : <Zero, Succ> -> *2 = λ{.Zero: <()>; λ{.Succ: Σp : Nat -> <()>; λ{}}}
```

```lisp
;; Ship: tags instead of literal types; rows are open [> ] or closed [< ]
;> the branches of `if` differ: `:timeout` is [> :timeout ] and `x` is 'r
(fn unlacked_rigid_branch_join (types (open 'r)) ((c Bool) (x 'r))
  (returns 'r)
  (if c :timeout x))
```

```csharp
public enum Method { Get, Post }              // C#: nominal; (Method)42 is legal
public union Pet(Cat, Dog, Bird);             // C# 15: union of existing types, boxed
```

```wing
// Wing (sketch of what is missing): no literal types, no unions, no user generics
let x: "GET" = "GET";
struct Partial<T> { … }
```

Wing has none of the three (#977 and #104 open since 2022), and its standard library shows the cost: `Json.values()` returns `Json` "because at the moment we cannot represent heterogenous arrays in Wing" ([what the type system lacks](../languages/wing/type-system.md#11-what-the-type-system-lacks)).

```ocaml
(* OxCaml / OCaml (sketch): polymorphic variants are tags typed by open or closed rows *)
let verb_of = function `Get -> "GET" | `Post -> "POST"
(* val verb_of : [< `Get | `Post ] -> string *)
let parse = function "GET" -> `Get | "POST" -> `Post | s -> `Other s
(* val parse : string -> [> `Get | `Other of string | `Post ] *)
type read_only = [ `Get | `Head ]
type method_ = [ read_only | `Post | `Put ]              (* union by inclusion *)
let is_safe : method_ -> bool = function #read_only -> true | _ -> false
```

```swift
// Swift (sketch): no literal types; a literal is typed by the context's ExpressibleBy… protocol
struct Path: ExpressibleByStringLiteral {
  let segments: [String]
  init(stringLiteral value: String) { segments = value.split(separator: "/").map(String.init) }
}
let p: Path = "users/42/posts"     // the literal is typed by context
```

```ats
// ATS (real, book ch. 9): singleton types over index sorts are the only literal types
fun g1int_add {i,j:int} (int i, int j): int (i+j)
typedef charNZ = [c:int | c != '\000'] char (c)
```

```hylo
// Hylo (real, old compiler test UnionNarrowing.hylo; Implemented (old), dropped in hylo-new)
public fun main() {
  var x: Union<{a: Bool}, {b: Int}> = (b: 42)
  if let y: {b: _} = x {
    precondition(y.0 == 42)
  } else {
    fatal_error()
  }
}
```

OxCaml's polymorphic variants are the nearest Batch A gets to TypeScript's string-literal unions, but the tags are not strings and there is no type-level subtraction ([OxCaml unions](../languages/oxcaml/type-system.md#unions-and-literals-polymorphic-variants-ocaml-5)). Swift's literal value never reaches the type ([literal protocols](../languages/swift/type-system.md#literal-protocols)). Hylo's old compiler had structural unions ordered by a subtyping lattice (`(A | B) <: (A | B | C)`, `Optional` was a union); `hylo-new` replaced them with enums ([Hylo unions](../languages/hylo/type-system.md#unions-and-literals)). Rust, Koka, Effekt, Move, Vale and SPARK have no unions or literal types; SPARK covers "one of these words" with an enumeration plus a `Static_Predicate` ([SPARK unions](../languages/spark/type-system.md#4-unions-and-literals)).

Batch B's versions of `"GET" | "POST"`:

```idris
-- Idris 2 (sketch, metaprogramming page; modelled on the real `Fin` literal check): a literal is accepted
-- by a `fromString` that demands a compile-time proof, so no separate literal-type feature is needed
data Method = GET | POST
parseMethod : String -> Maybe Method
fromString : (s : String) -> {auto 0 ok : IsJust (parseMethod s)} -> Method
fromString s {ok} = fromJust (parseMethod s)

m : Method
m = "GET"        -- "PUT" fails: Can't find an implementation for IsJust (parseMethod "PUT")
```

```haskell
-- Haskell (real, User's Guide §6.4.16): `Symbol` is a type-level string literal; KnownSymbol brings it down
data Label (l :: Symbol) = Get
class Has a l b | a l -> b where
  from :: a -> Label l -> b
instance Has Point "x" Int where from (Point x _) _ = x
example = from (Point 1 2) (Get :: Label "x")
```

```racket
;; Typed Racket (real, TR Reference §1.2): booleans, symbols and keywords are singletons by default;
;; numbers and strings are singletons "when written as types"
> #t
- : True
> 0
- : Integer [more precisely: Zero]
```

```fstar
// F* (real, part1_getting_off_the_ground.rst): a singleton is a refinement, "F*'s nearest thing to a literal type"
let zero = x:int{ x = 0 }
```

Rocq writes the same as a subset type, `{ s : string | s = "GET"%string }`, and Dafny as `x: int | x == 3`; Agda's sketch encodes a literal code `lit s` whose meaning is `Σ String (λ x → x ≡ s)` (§2.6). In all three a literal is a value plus a proof obligation, not a type the checker compares structurally ([Rocq unions](../languages/rocq/type-system.md#4-unions-and-literals), [Dafny](../languages/dafny/type-system.md#4-unions-and-literals-absent)). Haskell's `Symbol`s have a small closed operator set (`AppendSymbol`, `ConsSymbol`, `UnconsSymbol`, comparisons), enough to parse a string character by character in a type family, with no regex, split or case conversion ([type-level strings](../languages/haskell/metaprogramming.md#type-level-naturals-and-strings-literal-types)). Typed Racket's singletons have no operations at all: they are members of unions and targets of narrowing ([literal types](../languages/racket/type-system.md#44-literal-and-singleton-types)). Quint, P and TLA+ have none; TLA+ needs none, because any set is already an untagged union, and that is what made types hard to retrofit ([Quint literals](../languages/tla/type-system.md#literal-and-union-types)).

Cedar's validator has only two singleton types, `True` and `False`, and uses them to skip code that cannot run:

```cedar
// Cedar (real, syntax-operators.md): the validator models short-circuiting only when it knows the value
false && 3                                  //Evaluates to false (due to short circuiting) //Validates
(3 == 4) && 3                               //Evaluates to false (due to short circuiting) //Doesn't validate
(User::"alice" == Action::"viewPhoto") && 3 //Evaluates to false //Validates
```

Cedar checks each policy once per request environment (a concrete principal type, action and resource type) instead of giving `resource` a union type; in one environment `resource is List` is `True`, in another `False`, and the branch that reads an attribute the other type lacks is never checked there ([one check per request environment](../languages/cedar/type-system.md#one-check-per-request-environment)).

Batch C's versions. CUE has no literal-type feature because a literal is already the most specific value containing it, and a union is a join in the lattice:

```cue
// CUE (sketch, type-system §13): literal unions are disjunctions; nothing widens because there is nothing to widen to
#Method: "GET" | "POST" | "PUT" | "DELETE"
#Route: {method: #Method, path: =~"^/"}
r:   #Route & {method: "GET", path: "/users"}
bad: #Route & {method: "get", path: "/users"}   // 4 errors in empty disjunction
```

Elixir interprets a type as the set of values it contains, so it has unions (`or`), intersections (`and`) and negations (`not`), and every atom is a type; atom types are finite or cofinite sets ("all atoms except"):

```elixir
# Elixir (real, cheatsheet and reference): singleton atoms, negation, and an intersection of arrows for two clauses
atom() and not nil
boolean() = true or false
(integer() -> binary()) and (binary() -> atom())
```

Its subtyping is semantic, so `{integer() or string(), boolean()}` and `{integer(), boolean()} or {string(), boolean()}` are the same type, which the papers say "Typed Racket, Flow, or TypeScript … cannot deduce"; literal types exist for atoms only, and integers are indivisible ([the type language](../languages/elixir/type-system.md#8-the-type-language-in-detail)). Flix's restrictable variants make the set of cases a value may have a type-level set formula, computed by the same Boolean unification as its effects:

```flix
// Flix (real, ECOOP 2023 paper, abridged; a research feature, undocumented in the 2026 book)
def eval(e: Expr[~Var]): Bool =
    choose e {
        // Var case omitted: We can only evaluate closed terms.
        case Cst(b) => b
        case Not(x) => not eval(x)
        ...
    }
def simplify(e: Expr[s]): Expr[(s - Xor) + {Not, And, Or}] = ...   // with choose*
```

Links gets the same "every case except one" from row absence: `case -A as x -> f(x)` binds `x` at a variant type where `A` is absent ([extensible cases](../languages/links/type-system.md#5-polymorphic-variants-and-extensible-cases)). PureScript has literals only at the type level (`Symbol`, `Int`, `Boolean`, `Ordering`), with compiler-solved operations (`Symbol.Append`, `Cons`, `Compare`; `Int.Add`, `Mul`, `ToString`) and `Reflectable` to bring one down to a value; `"a" :: String` at the value level, and a string-literal union is a nominal `data` or a `Variant` ([PureScript literals](../languages/purescript/type-system.md#4-unions-and-literals)). Julia's literals reach dispatch as type parameters, `Val{x}` for any plain-bits value, and the manual warns that each distinct value is a new specialization ([Julia literals](../languages/julia/type-system.md#4-unions-singletons-and-literal-types)). Ur/Web's only literals are field names, which "have no string form at run time". Links, Flix, Terra and Nix have none (Nix's `types.enum [ "A" "B" ]` is an evaluation-time check).

Narrowing, side by side:

```ts
function pad(p: number | string | null, s: string) {      // TS: follows control flow
  if (p === null) return s
  if (typeof p === "number") return " ".repeat(p) + s
  return p + s                                             // p: string
}
function liar(x: unknown): x is number { return true }     // compiles: guards are unchecked
```

```python
def is_str(x: object) -> TypeIs[str]: return isinstance(x, str)   # Python: both branches narrow
def f(x: str | int):
    if is_str(x): assert_type(x, str)
    else:         assert_type(x, int)
```

```racket
;; Typed Racket (real, TR Guide §5.1–5.2): a predicate's type carries the proposition it proves;
;; the Racket page calls this the design TypeScript's narrowing descends from
(: flexible-length (-> (U String (Listof Any)) Integer))
(define (flexible-length str-or-lst)
  (if (string? str-or-lst)
      (string-length str-or-lst)
      (length str-or-lst)))

> string?
- : (-> Any Boolean : String)
(: listof-string? (-> (Listof Any) Boolean : (Listof String)))   ; a user predicate must declare it
(: legal-id? (Any -> Boolean : #:+ Symbol))                        ; one-sided: only success implies
```

Unlike TypeScript's `x is T`, a Typed Racket predicate imported from untyped code becomes a contract checked at the boundary, so a lying guard is caught at run time with blame ([occurrence typing](../languages/racket/type-system.md#42-occurrence-typing)). Narrowing follows `cond`, `match`, `let` aliases and immutable struct fields, and stops at any variable that is ever `set!`; TypeScript narrows until the assignment.

```lean
-- Cedar validator (real, Cedar/Validation/Typechecker.lean, abridged): `e has a` proves a capability;
-- reading an optional attribute requires it
public def getAttrInRecord (ty : CedarType) (rty : RecordType) (x : Expr) (a : Attr) (c : Capabilities) … :=
  match rty.find? a with
  | .some (.required aty) => ok aty
  | .some (.optional aty) => if (x, .attr a) ∈ c then ok aty else err (.attrNotFound ty a)
  | .none                 => err (.attrNotFound ty a)
```

```text
for policy `0`, unable to guarantee safety of access to optional attribute `opt` on entity type `F`
help: try testing for the attribute's presence with `e has opt && ..`
```

Cedar's capabilities are keyed on the *expression* (`principal has manager && principal.manager == …`), because Cedar has no `let` to bind a name; `&&` and `if` thread the guard's capabilities into the branch, and an `if` with an unknown guard intersects them ([capabilities](../languages/cedar/type-system.md#capabilities-occurrence-typing-for-optional-attributes)).

```elixir
# Elixir 1.20 (real, CHANGELOG-1.20): guards and clause order narrow by negation; no annotations anywhere
def example(x) when is_map_key(x, :foo)          # x : %{..., foo: dynamic()}
def example(x) when not is_map_key(x, :foo)      # x : %{..., foo: not_set()}

case System.get_env("SOME_VAR") do
  nil -> :not_found
  value -> {:ok, String.upcase(value)}           # value : binary(), nil removed
end
```

Negation is what makes clause-ordered narrowing exact: after a `nil ->` clause the next sees `t and not nil`. The LMCS paper ports the If-T narrowing benchmark: 12 of 13 items, the miss being a boolean saved in a variable, which 1.21 addresses (`y = is_integer(x); if y, …`) ([precision evidence](../languages/elixir/type-system.md#12-precision-evidence)). Julia narrows by dispatch instead: each method sees one concrete type, and inference splits small unions (up to four members by default) ([Julia vs TypeScript](../languages/julia/type-system.md#12-compared-with-typescript)).

```lisp
;; Ship: mutation invalidates a narrowing
;> `only_ok` takes [ :ok(Int) ] for `x`, but `y` is [ :err(String) | :ok(Int) ]
(fn mutable_local_invalidated ((x Outcome) (other Outcome)) (returns Int)
  (do (let (mut y) x)
      (if (matches y (:ok _)) (do (set y other) (only_ok y)) 0)))
```

```ts
// Bend's residuals print as `Shape - Circle{}`: TS's Exclude kept inside the checker
// bend.ts compare_go, ADT case: removing more constructors fits removing fewer
return b.r.every((c) => a.r.includes(c)) && a.x.every(...);
```

| Option | Who | Trade-off |
| --- | --- | --- |
| Literal types + untagged unions + flow narrowing | TS | Narrowing over shapes and `typeof`; unsound guards; erased |
| Every literal a singleton; soft unions widen to a join | Scala 3 | Inference loses the union unless `transparent` or annotated; erased to LUB |
| `Literal[...]`, enum = union of member literals | Python | No arithmetic on literals in the spec; narrowing left to checkers |
| Literal union as computed `Or` of equalities | Bend surface | Using it means building a proof; no narrowing |
| Label enumerations with subtractive match | BendTT core, Bend residuals | Closed sets only; open `Text` literals need another story |
| Polymorphic tags, open/closed rows | Ship, OxCaml/OCaml polymorphic variants (inferred, union by inclusion, `#read_only` patterns) | No string/number literal types; literal patterns never exhaust `Int`; large rows in errors (OCaml) |
| Union of existing types, separate from tagged sums | C# 15 `union` + `closed` | Ambiguous cases are errors; default contents `null` |
| Structural unions with a subtyping lattice (`Any` top, `Never` bottom), narrowed by `if let` | Hylo old compiler (dropped in `hylo-new`) | Removed in the rewrite; the page gives no reason |
| Literal typed by context through a protocol (`ExpressibleByStringLiteral`, typed interpolation) | Swift, Hylo (number literals) | Literal value never in the type; inference cost (solver timeouts, §3) |
| Singleton types over index sorts (`int(3)`, `bool(b)`, `char(c)`) | ATS | No string-literal types: string indices are lengths |
| Enumeration + `Static_Predicate` subtype | SPARK | Nominal; usable in `case` and `for` |
| Nominal enums only | Unison, C# `enum`, Vine, Wing, Blood, Rust, Koka, Effekt, Move, Vale (variants Planned), Quint (nullary sum types), P (`enum`, coercible to `int`), Dafny (`datatype`), Flix, Julia (`@enum`), Terra (a Lua table of `int` constants), Ur/Web (`variant` of `unit`s), Links (nullary-tag variants) | `"GET"` is just `Text`; C# enums admit any integer |
| Untagged unions, singleton types for booleans/symbols/keywords (and literals written as types), occurrence typing with declared propositions; sound at untyped boundaries through contracts | Typed Racket | No operations on literal types; mutated variables lose narrowing; boundary checks cost (§3) |
| Literal checked by a restricted `fromString`/`fromInteger` that demands an `auto` proof | Idris 2 (`Fin` literals real, string literals sketched), Agda (`FROMNAT`/`FROMSTRING` with an instance constraint: `12 : Fin 5` is a missing instance) | Errors read as failed proof searches; relies on the parser reducing at compile time |
| Type-level `Symbol`/`Natural` literals with a closed operator set, reflected by `KnownSymbol` | Haskell | Literals live only at the type level; `KnownNat (a + b)` does not reduce to `(KnownNat a, KnownNat b)` |
| Singletons as refinements or subset types (`x:int{x = 0}`, `{ s \| s = "GET" }`, `x: int \| x == 3`) | F*, Rocq, Dafny | Using one is a proof obligation; no structural comparison of literal types |
| Only `True`/`False` singletons, used to skip dead branches | Cedar validator | One special case; `(3 == 4)` gets `Bool`, not `False` |
| One typecheck per environment instead of union types | Cedar | Cost grows with the number of environments (O(n·a)); unions appear only by enumeration |
| Capabilities from `has` keyed on expressions | Cedar | Fragile under refactoring; a language with `let` would key on variables |
| Untyped sets as unions; tagged-record idiom replaced by explicit variants once types arrived | TLA+, Apalache `Variants` | Untyped specs had to be rewritten before the symbolic checker could type them |
| User predicates narrowing two sides (`A ∧ R`, `A ∧ ¬R`) | Python `TypeIs`, TS `x is T`, Typed Racket `(-> Any Boolean : T)` (one-sided with `#:+`/`#:-`) | Bodies unchecked in Python and TS; Typed Racket checks typed bodies and wraps untyped ones in contracts |
| Intersections for narrowing | ty (`Person \| (Animal & <Protocol …>)`), TS `&`, Scala `&`, Elixir `and` (also an intersection of arrows per multi-clause function); Swift `P & Q` is protocol composition only | Python spec has none; TS `{ name: string } & { name: number }` silently `never` |
| Exhaustiveness via a bottom type | TS `never`, effect `Match.exhaustive`, Python `Never`, Zig `switch`, Rust `!` (stable in 1.100: `let Ok(v) = res` is irrefutable for `Result<T, !>`), Effekt `Nothing` (`match {}`) | C# reports a warning then throws at run time; Rust needed 10 years and 5 attempts |
| Exhaustiveness as a modifier on the match (`case+` error, `case` warning, `case-` silent); clauses checked independently unless `=>>` | ATS | Sequential reasoning is opt-in for checker speed |
| Impossible cases decided by index unification (Agda absurd pattern `()`, Idris and Lean omit them) or written by hand (Rocq `False_rect`) | Agda, Idris 2, Lean; Rocq without Equations | Rocq's kernel `match` makes every impossible branch explicit |
| Coverage proved by SMT from a refinement on the scrutinee | F*, Dafny | Undecidable in general; errors from the solver |
| Mandatory exhaustive `match`; overlapping `CASE` removed because it resolves through `CHOOSE` | Quint | — |
| "Unhandled event" found by the checker per state, not by the compiler | P | Only on explored schedules |
| Incomplete matches as warnings; `-Wincomplete-record-selectors` in `-Wall` since 9.14 | Haskell | Run-time crash if ignored; Liquid Haskell makes them errors by giving `error` the precondition `false` |
| Set-theoretic types: unions, intersections, negations, singleton atoms and cofinite atom sets, semantic subtyping | Elixir | Decision procedure over BDDs (6–8.5% of compile time on measured codebases); literal types for atoms only; errors print large normalized types |
| Every concrete value its own type; `\|` the join, `&` the meet; never widens | CUE | No static phase; nested disjunctions can be exponential |
| The set of possible cases as a type-level set formula (`Expr[~Var]`, `Expr[(s - Xor) + {Not}]`), partial `choose` | Flix restrictable variants | Research, undocumented in 2026; a construct separate from `match` |
| Absence in variant rows: `case -A as x` binds the rest | Links | Presence variables in inferred types |
| Literal values as type parameters (`Val{x}`); narrowing by dispatch and union splitting | Julia | Each value a new specialization; nothing checked before running |
| Type-level `Symbol`/`Int` literals solved by the compiler (`Append`, `Cons`, `Add`, `ToString`), `Reflectable` to values | PureScript (the same idea as Haskell's `Symbol` row above) | No literal-typed values; a `Symbol` is parsed one character per instance resolution |
| Field names as a kind with no string form | Ur/Web | Labels duplicated as strings for JSON, forms and tables |
| Exhaustiveness as a record equation (a handler per field) | Ur/Web `variant`/`match` | Needs records of functions |
| Non-exhaustive match infers a `Partial` constraint, discharged by `unsafePartial` | PureScript | Coverage tracked, divergence not |
| No checking: a missing method is a run-time `MethodError` | Julia, and Elixir before 1.20 (now redundant-clause warnings) | — |

### 2.6 Dependent types and universes

```lean
inductive Vect (α : Type u) : Nat → Type u where          -- Lean: indexed family
  | nil  : Vect α 0
  | cons : α → Vect α n → Vect α (n + 1)
def LengthList (α : Type u) : Nat → Type u                 -- a type computed by a function
  | 0 => PUnit
  | n + 1 => α × LengthList α n
```

```python
def LE(a: Nat, b: Nat) -> Data:      # Bend 2: types are terms, defs return Type
  match a b:
    case 0n b0:
      Unit
    case 1n+a1 0n:
      Empty
    case 1n+a1 1n+b1:
      LE(a1, b1)
```

```scala
trait Entry { type Key; val key: Key }                     // Scala 3: dependent on paths, not terms
val extractor: (e: Entry) => e.Key = extractKey
```

```ship
module struct Graph {                                      // Ship: a type belongs to a value
  fn add_node(self: t): self.Node = { … };
  type self.Node = new Int;
}
// Graph.is_last(b, first): "expected b.Node, got a.Node"
```

```zig
fn List(comptime T: type) type { return struct { items: []T, len: usize, … }; }   // Zig: types as comptime values
// [n]T needs a comptime n; runtime lengths are []T
```

```python
# Pyrefly (experimental): integer literals and arithmetic in array types
def midpoint_vector[A: IntVar, B: IntVar](a: Int[A], b: Int[B]) -> np.ndarray[[(A + B) // 2]]:
    return np.zeros((a + b) // 2)
```

```rattle
// Rattle: the dependency lives in clauses, not types
    ensures hit { (i : ℕ) → result ≡ Some i → item_at items.now i ≡ Some key }
pub struct Verdict<level l> logic l { … }                  // universe-level generics in program code
```

```ats
// ATS (real, book ch. 9): indices from a separate, simply typed static language; a solver checks them
fun f91 {i:int} .<max(101-i,0)>. (x: int i)
  : [j:int | (i < 101 && j==91) || (i >= 101 && j==i-10)] int (j) =
  if x >= 101 then x-10 else f91 (f91 (x+11))
```

```ats
// ATS (real, book ch. 12): the statics has no recursion, so `fact` becomes a relation returned with the value
dataprop FACT(int, int) =
  | FACTbas(0, 1)
  | {n:nat}{r1,r:int} FACTind(n, r) of (FACT(n-1, r1), MUL(n, r1, r))

fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r) =
  if n = 0 then (FACTbas() | 1)
  else let
    val (pf1 | r1) = ifact (n-1)       // pf1: FACT(n-1, r1)
    val (pfmul | r) = imul2 (n, r1)    // pfmul: MUL(n, r1, r)
  in (FACTind(pf1, pfmul) | r) end
```

ATS's design goal: "With this separation, it is no longer possible for a program to occur in a type", so effects and general recursion in programs can't break type checking; the price is that `Row(schema)`, a type computed by a recursive function of a value, is "not expressible" ([what cannot be said](../languages/ats/type-system.md#what-cannot-be-said)). Its solver is Fourier–Motzkin over linear integer arithmetic, with Z3 as an optional replacement ([constraint solving](../languages/ats/type-system.md#constraint-solving)).

```rust
// Rust (sketch): const generics are the only values in types, and they stop before arithmetic
struct Matrix<const R: usize, const C: usize> { data: [[f64; C]; R] }
fn transpose<const R: usize, const C: usize>(m: &Matrix<R, C>) -> Matrix<C, R> { todo!() }
```

`fn concat<const A: usize, const B: usize>(..) -> [T; A + B]` does not compile on stable: arithmetic on const parameters (`generic_const_exprs`) is nightly, "incomplete" and "not on a stabilization path" ([const generics](../languages/rust/type-system.md#const-generics)).

```swift
// Swift (real, SE-0452): integer generic parameters, deliberately limited
struct Vector<let count: Int, Element> { /*implementation TBD*/ }
struct BadFoo<let x: Float> { } // Error, generic parameters of type Float not supported
```

Hylo's specification allows `where` clauses that are boolean expressions over size parameters and wanted `Buffer<Self.Element, Self.size + a>` (Specified, not implemented; [value parameters](../languages/hylo/type-system.md#value-parameters)). Vale's const generics range over integers, booleans, strings, functions, ownership and type lists, and its 0.2 spread `_ ..T` over a type list stopped working when templates became generics ([Vale generics](../languages/vale/type-system.md#5-generics-concept-functions-and-const-generics)). SPARK's discriminants are the closest Ada gets to a dependent pair: `Log_Data`'s length depends on `Capacity` ([SPARK §6](../languages/spark/type-system.md#6-dependent-and-refinement-types-what-exists-instead)). Effekt's only term dependency is a capture set that mentions a block parameter, `(f : σ) → σ at {f}`, which its paper calls "a limited form of term dependent types" ([Effekt §8](../languages/effekt/type-system.md#8-dependent-and-refinement-types)).

Batch B brings four more full dependent type theories (Idris 2, Agda, Rocq, F*), one deliberate absence (Dafny), and the most-developed language without dependent functions (Haskell). In Idris 2 a type is an ordinary value, so a function that returns `Type` can stand wherever a type is expected; the checker evaluates it, but only if it is total:

```idris
isSingleton : Bool -> Type                    -- Idris 2 (real, tutorial)
isSingleton True = Nat
isSingleton False = List Nat

mkSingle : (x : Bool) -> isSingleton x
mkSingle True = 0
mkSingle False = []
```

`printf`, schema-typed records, typed state machines and protocol types are all this one mechanism ([Idris 2 type-level computation](../languages/idris2/metaprogramming.md#1-type-level-computation-is-ordinary-functions)). Idris 2's own addition is a **quantity** on every binder, and the type of `append` already shows it: implicit indices default to quantity `0`, so they exist for the checker and are gone at run time.

```text
-- Idris 2 (real, "Multiplicities"): the hole for append's body lists what is in scope and how often it may be used
append : Vect n a -> Vect m a -> Vect (n + m) a
Main> :t append_rhs
 0 m : Nat
 0 a : Type
 0 n : Nat
   ys : Vect m a
   xs : Vect n a
-------------------------------------
append_rhs : Vect (plus n m) a
```

The docs put the consequence plainly: "Types can be relevant, values (such as the `n` index to vectors) can be irrelevant." A type argument at quantity ω is a run-time value that code may match on (`notId {a = Integer} x = x + 1`), which is Idris 2's form of runtime type inspection ([relevant types](../languages/idris2/type-system.md#relevant-types-and-parametricity)).

Haskell is the counterpoint: everything except the dependent function. `DataKinds` promotes data to the type level, type families compute on types, and `GADTs` refine indices on a match, but the term-level `n` and the type-level `n` are different things, bridged by singletons written twice or generated:

```haskell
-- Haskell (sketch, metaprogramming page): the singleton workaround for a missing Π-type
data SNat :: Nat -> Type where
  SZe :: SNat Ze
  SSu :: SNat n -> SNat (Su n)

replicateV :: SNat n -> a -> Vec a n     -- the value SNat n carries the type n
replicateV SZe     _ = Nil
replicateV (SSu n) x = Cons x (replicateV n x)
```

```haskell
-- Haskell (real, User's Guide §6.4.19): `forall a ->` makes a type argument visible, still erased
depfun :: forall (b :: Bool) -> F b  -- Allowed
depfun b = ... (f b) ...             -- Not allowed: b does not exist at run time
```

The guide: "The RequiredTypeArguments extension does not add dependent functions, which would be a much bigger step." The accepted Dependent Haskell design adds a retained `foreach` beside the erased `forall`, and its "Predictable Erasure Principle" ("the programmer knows, for sure, which bits of the program will be retained at runtime") is the same requirement Idris 2 meets with quantities; Π-types and dependent Core are "pending", with no estimate ([Dependent Haskell status](../languages/haskell/metaprogramming.md#dependent-haskell-status-as-of-2026-12-20)). Dafny has no dependent types by design: "Dafny does not include types themselves as values", and `type Vec<A>(n)` cannot be written ([what subset types cover](../languages/dafny/type-system.md#what-subset-types-cover-and-what-they-do-not)). Typed Racket has experimental dependent *function* types whose propositions are limited to linear integer arithmetic (§2.7), and Turnstile+ implements a Calculus of Constructions with `Type : Type` as Racket macros, a research prototype in which "the trusted core is whatever modules you imported" ([dependent types as macros](../languages/racket/metaprogramming.md#93-dependent-types-as-macros)). Cedar, P, Quint and TLA+ have none; Quint states facts a dependent type would carry (`stages.keys() == participants`) as invariants, and its Lean path turns them into a structure of propositions after the fact ([Quint](../languages/tla/type-system.md#dependent-and-refinement-types)).

Batch C has no dependent types, and three of its languages say why. Ur/Web's thesis is the split itself: "The earliest implementations combined dependency … with type-level computation … we argue in this paper that it deserves more attention, even when implemented without dependency." Its paper names what that rules out: "to access different database tables based on values read from a configuration file. Perhaps genuine dependent types will even prove crucial in supporting such use cases" ([Ur/Web §7](../languages/urweb/type-system.md#7-dependent-and-refinement-types-absent)). PureScript's type-level `Int` is solved by the compiler on literals only, so a length-indexed vector type-checks for concrete lengths and cannot prove anything for all `n` (side-by-side below). Flix offers type-level Booleans, which "support complete type inference and parametric polymorphism" but are "not as expressive as general refinement types or dependent types" ([Flix type-level Booleans](../languages/flix/type-system.md#7-type-level-computation-boolean-formulas)). Terra and Julia let types depend on values in another sense: Terra's types are Lua values computed while generating code, so a vector width can come from an auto-tuner or a schema read from a file, with nothing proved about the result ([Terra §8](../languages/terra/type-system.md#8-dependent-and-refinement-types)); Julia takes plain-bits values as type parameters (`SVector{3}`, `Val{n}`) and checks them at run time. CUE's only dependency is a constraint on a sibling field (`max?: int & >min`), and its functions design reserves `func(x: int, y: >x)` as an error "to keep 'dependent parameter types' possible later" ([CUE functions](../languages/cue/type-system.md#the-functions-experiment-v018)). Links, Elixir and Nix have none; Nix's `assert sslSupport -> openssl != null` reads, its page notes, like a refinement over two arguments that a dependent signature could state.

#### Side by side: a length-indexed vector

The same small definition in each prover-grade language, plus PureScript's and Julia's non-dependent versions (Batch C). The question each snippet answers differently: who proves the index arithmetic (`n + m`, `(n-1) + 1`), and does the index survive to run time?

```lean
-- Lean (lean4/type-system.md): an indexed family; mismatched arms are impossible, not written
inductive Vect (α : Type u) : Nat → Type u where
  | nil  : Vect α 0
  | cons : α → Vect α n → Vect α (n + 1)

def Vect.zip : Vect α n → Vect β n → Vect (α × β) n
  | .nil, .nil => .nil
  | .cons x xs, .cons y ys => .cons (x, y) (zip xs ys)
```

```idris
-- Idris 2 (real, tutorial): indices erased by default (quantity 0); Fin Z is empty, so `index` needs no Nil case
data Vect : Nat -> Type -> Type where
   Nil  : Vect Z a
   (::) : a -> Vect k a -> Vect (S k) a

index : Fin n -> Vect n a -> a
index FZ     (x :: xs) = x
index (FS k) (x :: xs) = index k xs
```

```agda
-- Agda (real, manual "Run-time irrelevance" and "Coverage checking"): erasure is explicit (`@0`)
data Vec (A : Set a) : @0 Nat → Set a where
  []  : Vec A 0
  _∷_ : ∀ {@0 n} → A → Vec A n → Vec A (suc n)

lookup : ∀ {A} {n} → Vec A n → Fin n → A
lookup (x ∷ xs) zero    = x                    -- the [] case is omitted: Fin 0 is empty
lookup (x ∷ xs) (suc i) = lookup xs i
```

```coq
(* Rocq (real, manual "Matching objects of dependent types"): the motive is spelled out; impossible branches are written *)
Fixpoint concat (n:nat) (l:listn n) (m:nat) (l':listn m) {struct l} :
 listn (n + m) :=
  match l in listn n return listn (n + m) with
  | niln => l'
  | consn n' a y => consn (n' + m) a (concat n' y m l')
  end.

Definition tail n (v: listn (S n)) :=
  match v in listn (S m) return listn m with
  | niln => False_rect unit          (* "In an impossible branch, you can answer anything" *)
  | consn n' a y => y
  end.
```

```fstar
// F* (real, Vec.fst and LList.fst): no cast for (n-1)+1, because provable equality converts types;
// the book's verdict on vectors is "Probably not worth it", and the idiom is a list with a refinement
type vec (a:Type) : nat -> Type =
  | Nil : vec a 0
  | Cons : #n:nat -> hd:a -> tl:vec a n -> vec a (n + 1)

let rec reverse #a #n (v:vec a n) : vec a n =
  match v with
  | Nil -> Nil
  | Cons hd tl -> append (reverse tl) (Cons hd Nil)   // vec a ((n-1)+1) accepted as vec a n: no cast

let rec split_at #a (i:nat) (v:list a { i <= length v })
  : r:(list a & list a){ length (fst r) == i /\ length (snd r) == (length v - i) }
  = …
```

```dafny
// Dafny (real, Reference Manual §5.6.3): no indexed types; the length is a predicate on a sequence
type NonEmptySeq = x: seq<int> | |x| > 0 witness [0]
// a length-n vector is `v: seq<A>` with `requires |v| == n`; `type Vec<A>(n)` does not exist
```

```haskell
-- Liquid Haskell (real, "Writing Specifications"): an ordinary list, a measure lifted into the logic,
-- and a refined data definition whose field types mention each other
{-@ measure llen @-}
llen        :: [a] -> Int
llen []     = 0
llen (x:xs) = 1 + llen xs

{-@ data LL a = BXYZ { size  :: {v: Int | v > 0 }
                     , elems :: {v: [a] | (len v) = size } } @-}

-- GHC alone (real, User's Guide §6.4.11): the index is a promoted type, not a value
data Vec :: Type -> Nat -> Type where
  Nil  :: Vec a Ze
  Cons :: a -> Vec a n -> Vec a (Su n)
```

```ats
// ATS (real, book ch. 10; also in §2.4): the index is a static term; matching assumes n1 + 1 = n
datatype list (a:t@ype+, int) =
  | list_nil (a, 0) of ()
  | {n:nat} list_cons (a, n+1) of (a, list (a, n))
```

```purescript
-- PureScript (sketch, type-system page): the length is a type-level Int; the compiler computes Add on literals only
newtype Vec (n :: Int) a = Vec (Array a)

append :: forall n m nm a. Add n m nm => Vec n a -> Vec m a -> Vec nm a
append (Vec xs) (Vec ys) = Vec (xs <> ys)
-- ok:   append (v :: Vec 2 Int) (w :: Vec 3 Int) :: Vec 5 Int
-- not provable: forall n. Add n 0 n  — the solver only computes on literals
```

| | Index lives in | `(n-1)+1` vs `n`, `n + 0` vs `n` | Index at run time | Impossible cases |
| --- | --- | --- | --- | --- |
| Lean | The type (a term) | Definitional only if it computes; otherwise a cast (`▸`); stdlib prefers `Array` + size proof | Erased (`Prop` and types) | Omitted |
| Idris 2 | The type (a term) | `rewrite` with a lemma ("Theorems in Practice") | Erased when quantity 0 (default for implicits) | Omitted |
| Agda | The type (a term) | `rewrite`, or user `REWRITE` rules that make `m + zero` definitional (outside `--safe`) | Erased only with `@0` (implicits survive otherwise), plus forced indices | Omitted, or absurd pattern `()` |
| Rocq | The type (a term) | Casts by hand; Equations reasons "on the total space `[Σ n : nat, vector A n]`" "to avoid transport hell" | Erased if in `Prop` | Written (`False_rect`) unless Equations |
| F* | The type (a term) | SMT proves `n == m`; equality reflection converts with no cast; checking undecidable | Erased (`erased`, ghost) or extracted as `()` | Proved unreachable by SMT |
| Dafny | A predicate on a sequence | SMT | Not a type, so nothing to erase | — |
| Liquid Haskell | A refinement over a measure | SMT (linear arithmetic only) | Measures are logic-only | Proved unreachable (`error` requires `false`) |
| GHC | A promoted type | Type families evaluate; no algebra (`+` not known commutative) without plugins | Types erased; singletons carry it at run time | GADT coverage checking |
| ATS | A static term of sort `int` | A linear-arithmetic decision procedure; nonlinear facts by hand | Erased (statics) | `case+` checked by the solver |
| PureScript | A type-level `Int` literal | The compiler evaluates `Add` on literals; no facts for all `n` | Erased (a phantom on an `Array`) | — (no GADTs) |
| Julia (`SVector{N}`) | A value type parameter | Nothing checked; dispatch and specialization compute on it | Kept: it selects code | `MethodError` at run time |

The table shows the trade the [index-arithmetic tension](#index-arithmetic-vs-definitional-equality) describes, now with every option on one row (analysis): conversion by evaluation (Lean, Idris 2, Agda, Rocq) needs casts or rewrite rules; conversion by a solver (F*, ATS, Liquid Haskell, Dafny) needs none but makes checking depend on a decision procedure, decidable for ATS's linear integer arithmetic and undecidable for F*'s full reflection.

#### Mapped and literal types written as dependent types

The TypeScript use cases from [design §6.2](../design.md#62-type-level-computation) written in a language where types are values. Idris 2 records are nominal, so the idiom is a **schema** value and a function from schemas to types; `Partial` is `map` on a list:

```idris
-- Idris 2 (sketch, metaprogramming page): structural records over a schema
Schema : Type
Schema = List (String, Type)

data Record : Schema -> Type where
  Nil  : Record []
  (::) : {0 k : String} -> (v : t) -> Record s -> Record ((k, t) :: s)

0 Partial : Schema -> Schema                  -- Partial<T>
Partial = map (\(k, t) => (k, Maybe t))

data HasField : String -> Type -> Schema -> Type where   -- k extends keyof T, with T[k] = t
  Here  : HasField k t ((k, t) :: s)
  There : HasField k t s -> HasField k t (f :: s)

get : (k : String) -> Record s -> {auto 0 p : HasField k t s} -> t   -- r[k], checked statically
```

```idris
-- Idris 2 (sketch, metaprogramming page): a payload type that depends on a tag chosen at run time
data Kind = Bucket | Queue

Props : Kind -> Type
Props Bucket = Record [("versioned", Bool)]
Props Queue  = Record [("fifo", Bool), ("retentionDays", Nat)]

Resource : Type
Resource = (k : Kind ** Props k)
```

Agda's version is the same "universe construction": a datatype of codes and an interpretation function, with a literal type as a code whose meaning is a singleton Σ-type:

```agda
-- Agda (sketch, type-system page §13)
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
```

Both pages name the same costs: field names are `String` values compared at compile time, errors read as failed proof searches, and nothing turns an existing `record` declaration into a `Schema` without reflection ([Idris 2 mapped types](../languages/idris2/metaprogramming.md#mapped-types-as-functions-on-schemas), [Agda codes](../languages/agda/type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types)). Template literal types work the same way, a route string parsed by a function in the type checker, and Idris 2's page marks as unverified whether `split`/`unpack` on a literal reduce far enough during unification ([template literal types](../languages/idris2/metaprogramming.md#template-literal-types)). Lean's "universe pattern" is the same construction ([Lean metaprogramming](../languages/lean4/metaprogramming.md#computing-record-types-the-universe-pattern)). Typed dataframes ([design §11.5](../design.md#115-dataframes-and-other-dsls)) are this pattern with columns for fields (analysis); ATS cannot express it (`Row(schema)`), Haskell needs type families over type-level lists, and Idris 2 and Agda write it as ordinary functions.

Changed with Batch C: the non-dependent routes to the same goals now have their own evidence, lined up in the [side-by-side in §2.4](#side-by-side-partial-pick-omit-and-a-typed-pick). Ur/Web shows how far type-level computation goes without dependency when a few laws are built into definitional equality (map fusion, map over `++`, commutativity and associativity of `++`): generic code with no proof terms and callers that write no types, but no inspection of names and no run-time schema. Its overview asks the question this subsection raises from the other side: "If rows are ordinary data in a dependently typed core …, which of Ur's laws … must definitional equality include so that generic code stays proof-free?" ([Ur/Web questions](../languages/urweb/assessment.md#questions-it-raises)). For an Idris-style `map` over a `List (String, Type)` the same laws are theorems proved by induction (analysis); the Ur paper's Coq comparison shows the cost when such a law is not definitional: generic concatenation of heterogeneous lists needs an explicit `cast (assoc l1 l2 l3) …` and a separately proved lemma ([Ur/Web metaprogramming](../languages/urweb/metaprogramming.md#what-normalisation-the-checker-performs)). PureScript shows that inspectable type-level strings (Payload parses a URL template, Deku an HTML template, both inside the type checker) cost compile time when strings are relations walked one character per instance resolution. Julia's tables carry column names and types in `NamedTuple` row types, checked at run time; `DataFrame` itself is not parameterized by its column types ([dataframes](../languages/julia/arrays-and-dataframes.md#7-tablesjl-and-dataframesjl)).

Universes:

```lean
example : Prop := ∀ (P : Prop) (p1 p2 : P), p1 = p2         -- Lean: impredicative Prop
#check ∀ (α : Type), α → α     -- : Type 1                    -- predicative Type, non-cumulative
```

```python
type R is Type:                       # Bend 2: Type : Type, no positivity check
  Fold{f: R -> Empty}                 # negative datatype: accepted
def app(r: R) -> Empty:
  match r:
    case Fold{f}:
      f(Fold{f})                      # rejected: f consumed more than once
```

```agda
-- Agda (real, manual "Universe levels"): universe polymorphism with a level algebra solved by the checker
data _×_ {n m : Level} (A : Set n) (B : Set m) : Set (n ⊔ m) where
   _,_ : A → B → A × B

_ : {F : (l : Level) → Set l} {l1 l2 : Level} → F (l1 ⊔ l2) → F (l2 ⊔ l1)
_ = λ x → x                                   -- ⊔ is commutative definitionally
-- (n : Level) → Set n lives in Setω, which is deliberately not level-polymorphic
```

```coq
(* Rocq (real, manual "Polymorphic Universes"): cumulative, monomorphic by default, polymorphic on request *)
Definition identity {A : Type} (a : A) := a.
Fail Definition selfid := identity (@identity).          (* identity.u0 < identity.u0 *)
Polymorphic Definition pidentity {A : Type} (a : A) := a.
Polymorphic Definition selfpid := pidentity (@pidentity).  (* instantiated at u and u0, u0 < u *)
(* Universe inconsistency. Cannot enforce u < v because v = u. *)
```

```fstar
// F* (real, Universes.fst): predicative and non-cumulative, with an impredicative `prop` for SMT facts
let ty_poly : Type u#(a + 1) = Type u#a
let _ : prop = forall (t: Type u#999). t == t
[@@expect_failure]
let ty_bad : Type u#0 = Type u#0
// without --print_universes:  Expected expression of type "Type"; got expression "Type" of type "Type"
```

Idris 2 has none of this: "Idris 2 currently implements `Type : Type`. Don't worry, this will not be the case forever!" Its page's verdict: "a programming language that happens to check proofs, not a logic you can trust for theorems" ([universes](../languages/idris2/type-system.md#6-universes-type--type)). Rocq hides levels the other way: users write `Type`, the system invents a level per occurrence in a global acyclic graph, so "from the user point of view we consequently have `Type : Type`", and errors appear far from their cause ([Rocq universes](../languages/rocq/type-system.md#8-universes)). Agda shows the cost of non-cumulativity in its standard library (`⊥` and `⊤` are monomorphic because level-polymorphic versions "lead to unsolved metas"), and makes cumulativity a flag excluded from `--safe` "due to its poor heuristic for solving universe levels" ([cumulativity](../languages/agda/type-system.md#cumulativity-is-a-flag)). Agda's `Prop` is predicative and optional; Rocq's `Prop` is impredicative but *not* definitionally proof-irrelevant (only `SProp` is); Lean's is both; F*'s `prop` is impredicative and holds what the solver proves ([sort system](../languages/agda/type-system.md#the-full-sort-system), [Rocq sorts](../languages/rocq/type-system.md#7-sorts-prop-sprop-set-type)). Haskell has had `Type :: Type` in kinds since GHC 8.0, which is harmless there because types are not a logic (§2.11).

| Option | Who | Trade-off |
| --- | --- | --- |
| Full dependent types, universe ladder, impredicative `Prop` | Lean | `ULift`/`PLift`, `P`-prefixed duplicates; defeq not transitive; no witness from `∃` |
| Full dependent types, `Type : Type`, consistent by affinity | Bend | Conversion undecidable (step budget); no inference; no semantic model yet |
| Dependency in a separate spec logic | Rattle (AnTT), Verus, Dafny (ghost specs in the same syntax, first-order logic) | Twins: spec copies of code |
| Full dependent types, quantities `0`/`1`/ω on binders, `Type : Type` | Idris 2 | Erasure checked in signatures; logic inconsistent; no quantity polymorphism |
| Full dependent types, universe polymorphism with a level algebra, logic chosen per module (K, without-K, Cubical, `Prop`, 2LTT, rewriting) | Agda | `Setω` not level-polymorphic; cumulativity unsafe; flags infective across imports |
| CIC with cumulative universes, impredicative `Prop`, `SProp`, sort polymorphism | Rocq | Monomorphic by default; universe errors far from their cause; variance inference produced kernel bugs |
| Full dependent types with *extensional* equality: provable equalities convert types | F* | No casts on index arithmetic; type checking undecidable, "can time-out and refuse to accept your program" |
| Refinement predicates only; no value-indexed types, no type of types | Dafny | `Vec<A>(n)` not writable; the invariant leaves the type unless wrapped in a subset type |
| Promoted data, type families, GADTs, singletons; visible erased `forall a ->`; no Π | Haskell | Functions written twice (term and family); `foreach` pending with no estimate |
| Dependent types as macros (normalization by expansion) | Turnstile+ (Racket research) | Trusted base is whatever libraries were imported; `Type : Type` |
| Path-dependent types | Scala 3, Ship instance types | No computation in types; `Vec[A, n + 1]` impossible |
| Types as comptime values | Zig | Duck-typed per instantiation; no runtime indices |
| GADT indices over types | Unison, Scala | Values never enter types |
| Literal-keyed overloads | Python, pandas-stubs | Finite cases; `df["agee"]` type-checks |
| Type-level naturals in one checker | Pyrefly `IntVar`, shape DSL | Experimental; per-operator stubs |
| Static parameters computing members | F# type providers (`RegexTyped<"…">`) | A plugin, not the type system |
| Universe-generic code proved once | Rattle `<level l>` | Instantiated per list of levels at link time |
| Sizes only in built-in types (`[T; N]`, `simd<u8, 32>`), no user const generics | Blood (Inferred, high) | One `impl` per length: `std/draw.blood` writes `[T; 1]` … `[T; 32]` |
| Indices from a separate, decidable static language (sorts `int`, `bool`, `addr`, datasorts), discharged by a solver, erased | ATS (DML) | No recursion in the statics; facts about real functions become relational `dataprop`s; nonlinear arithmetic by hand or Z3 |
| Const/integer generics without arithmetic | Rust (ints, `bool`, `char`), Swift (`Int` only), Hylo (`T[n]`) | `[T; A + B]` not writable on stable; Swift's Generics Manifesto files generic value parameters under "Maybe" as "diving into dependent-typing" |
| Const generics over many kinds (strings, functions, ownership, type lists) + spread | Vale | Spread lost in the templates-to-generics rewrite |
| Discriminants that size and select fields | SPARK | Run-time values the prover reasons about; no type-level functions |
| GADTs + equality witnesses + capsule brands | OxCaml/OCaml | As close as OCaml gets; brands are per-capsule existentials |
| Capture sets naming block parameters | Effekt | Only for capabilities |
| Phantom indices and rank-2 encapsulation, no GADTs | Koka (`ref<h,a>`, `run`), Move (`phantom T` in `Coin<USD>`) | Indices carry no values |
| None: invariants or contracts in place of indexed types | Quint, TLA+, P (PVerifier `requires`/`ensures`), Cedar (one check per request environment instead) | Facts proved about the state machine, never carried by a value's type |
| Type-level computation without dependency: rows, names and a type-level `map` whose laws are definitional | Ur/Web | No indexed types, no refinements, no schema chosen at run time |
| Type-level literals solved by the compiler, classes with fundeps as type-level functions | PureScript | Computes on literals only (no `forall n. Add n 0 n`); results only through constraints |
| Type-level Boolean formulas with complete inference | Flix (experimental) | Booleans only |
| Types computed by a dynamic meta-language at compile time | Terra (Lua) | Nothing checked about what a generator produces until it is instantiated |
| Values as type parameters, checked by dispatch at run time | Julia (`Val{n}`, `SVector{N}`, `NamedTuple{names}`) | No static check; misused value types slow code down |
| Constraints between sibling fields of one record | CUE (`max?: int & >min`) | No Π-types; dependent function parameters reserved for later |
| None | Links, Elixir, Nix (`assert` at evaluation) | — |

Changed with Batch B: the row "Dependency in a separate spec logic" used to list F* with Verus and Dafny. F*'s memory page corrects this: in F* "specifications and programs are terms of one dependent type theory: a spec is a type, a lemma is a function, and ghost code is code in the `GTot` effect", and Pulse's assertions are F* terms too, so no spec copy of the code is needed ([F* corrections](../languages/fstar/memory.md#corrections-applied-to-other-pages)). F* now has its own row.

### 2.7 Refinements and subtypes

```lean
def NonEmptyString := { x : String // x ≠ "" }   -- Lean: value + proof, represented as the value
def nine : { n : Nat // n % 3 = 0 } := ⟨9, by rfl⟩
instance : CoeDep (List α) (x :: xs) (NonEmptyList α) where coe := ⟨x :: xs, by simp⟩
```

```blood
// Blood (Real, std/time.blood, std/bytes_ops.blood): a rule over an unsigned base, and a contract
pub type std.time.Month = u8 where self >= 1 && self <= 12;
let month: std.time.Month = std.time.Month((r + 1).to_u8());   // traps if the rule fails; Month.check(x) answers Option
pub fn std.bytes.find(buf: [u8], from: u64, to: u64, needle: [u8]) -> u64
    requires from <= to && to <= buf.len ensures |r| r >= from && r <= to {
```

```ship
type PortRange #{                 // Ship: ensure runs on construction, `with` and decode
  ensure = fn(r: PortRange) { if r.low > r.high { error :inverted(r.low, r.high) } };
} = { low: Int #{ ensure = check_port; }; high: Int #{ ensure = check_port; } };
fn standard_web_ports(): PortRange errors [] = PortRange { low = 80, high = 443 };  // constant: proved
```

```rattle
pub struct Even {                 // Rattle: a ghost field is the type's invariant
    n: u8,
    ghost even: { n % 2 ≡ 0 },
}
```

```ts
const Amount = Schema.Int.check(Schema.isGreaterThan(0))   // effect: the filter leaves Type unchanged
type A = typeof Amount.Type     // number
const x: A = -5                 // ✓ compiles
const Int = Brand.make<Int>((n) => Number.isInteger(n) || `Expected ${n} to be an integer`)  // checks, throws
```

```scala
opaque type Permission <: Permissions & PermissionChoice = Int   // Scala: unboxed abstraction
def turnOn(using erased s: IsOff[S]): Machine[On]                 // evidence checked, then erased
```

```python
UserId = NewType('UserId', int)   # Python: one-way, no isinstance
```

```ada
-- SPARK (real, UG "Type Contracts"): refinements on the type, run-time checks in Ada, proof obligations in SPARK
subtype Percent is Integer range 0 .. 100;
type Prime is new Positive with Dynamic_Predicate => (for all Divisor in 2 .. Prime / 2 => Prime mod Divisor /= 0);
type Stack is record
   Content : Element_Array := (others => 0);
   Size    : My_Length := 0;
   Max     : Element := 0;
end record with
  Type_Invariant => Is_Valid (Stack);
```

SPARK's predicates "cannot depend on variable input", so a refinement is a pure function of the value; a `Type_Invariant` holds only outside the package that owns the type, with checks inserted at its boundary. The static check is stronger than Ada's run-time one: Ada checks dynamic predicates at conversions and declarations, GNATprove at every assignment ([SPARK §6](../languages/spark/type-system.md#6-dependent-and-refinement-types-what-exists-instead)).

```ats
// ATS (real, prelude basics_pre.sats): refinement on the index sort, not on the value type
sortdef nat = {a: int | a >= 0} // for natural numbers
typedef Nat = [a:int | a >= 0] int (a)          // existential: some natural number
```

```rust
// Rust (sketch): the newtype pattern; "a convention, not a refinement"
#[repr(transparent)]
pub struct Email(String);
impl Email {
    pub fn parse(s: String) -> Result<Self, String> {
        if s.contains('@') { Ok(Email(s)) } else { Err(s) }
    }
}
```

```move
// Move (real, Move Prover User Guide): no refinements in types; value facts live in a separate spec block
spec increment {
    aborts_if !exists<Counter>(a);
    ensures global<Counter>(a).value == old(global<Counter>(a)).value + 1;
}
```

Swift, Hylo, Koka, Effekt and Vale have no refinement types; their pages list smart constructors (`init?`), `precondition` and documentation comments (Hylo's `/// - Requires:`) instead ([Swift §10](../languages/swift/type-system.md#10-dependent-and-refinement-types-absent)).

```zig
if (@typeInfo(@TypeOf(args)) != .@"struct")    // Zig: a contract written as a comptime check
    @compileError("expected tuple or struct argument, found " ++ @typeName(@TypeOf(args)));
```

Batch B has three SMT-backed refinement systems built three different ways, and a run-time one:

```fstar
// F* (real, part1_getting_off_the_ground.rst): refinements are the everyday surface; no proof object is stored
let nat  = x:int{x >= 0}
let incr5 (x:int) : y:int{y = x + 1} = x + 1
// let incr (x:int) : nat = x + 1   →
// (Error 19) Subtyping check failed; expected type Prims.nat; got type Prims.int; The SMT solver could not
// prove the query, try to spell your proof in more detail or increase fuel/ifuel
```

```haskell
-- Liquid Haskell (real, "LiquidHaskell is a GHC Plugin"): specs in comments over plain GHC types
{-@ type Pos = {v:Int | 0 < v} @-}
{-@ incr :: Pos -> Pos @-}
incr :: Int -> Int
incr x = x - 1
```

```text
**** LIQUID: UNSAFE ************************************************************
    Liquid Type Mismatch
    The inferred type
      VV : {v : GHC.Types.Int | v == x - 1}
    is not a subtype of the required type
      VV : {VV : GHC.Types.Int | 0 < VV}
    in the context
      x : {v : GHC.Types.Int | 0 < v}
```

```dafny
// Dafny (real, Reference Manual §5.6.3): a base type plus a predicate, with an inhabitation witness
type Pos = i: int | i > 0 witness 1
type Empty = n: nat | n < 0 witness *          // possibly empty, declared so
type Big = n: nat | n > 1000 ghost witness 10000
```

```racket
;; Racket (real, Guide §7.3.6): a dependent contract, the refinement checked at run time with blame
(provide
 (contract-out
  [withdraw (->i ([acc account?]
                  [amt (acc) (and/c amount/c (<=/c (balance acc)))])
                 [result (acc amt)
                         (and/c account?
                                (lambda (res)
                                  (>= (balance res)
                                      (- (balance acc) amt))))])]))
```

F*'s refinements are semantic subtyping: `17` has types `int`, `nat` and `x:int{x = 17}` at once, proofs are irrelevant "since no proof term is constructed", and F* "implicitly trusts its encoding to SMT logic and the correctness of the Z3 solver" ([refinement types](../languages/fstar/type-system.md#2-refinement-types-and-subtyping)). Liquid Haskell infers unknown refinements as the strongest conjunction of *qualifiers* (templates scraped from signatures and measures), requires them at module boundaries (an exported hole becomes `true`), and reports about 2 specification lines per function and 3.5% hint overhead on 11.5 KLOC of libraries ([liquid inference](../languages/haskell/liquid-haskell.md#liquid-type-inference-what-is-inferred-vs-annotated)). Dafny's subset-type membership is "a dynamic-proof obligation, not type-checking": the verifier reports it, and `x is Pos` at run time is supported by no backend ([what subset types cover](../languages/dafny/type-system.md#what-subset-types-cover-and-what-they-do-not)). Typed Racket's experimental `Refine` types use a linear integer arithmetic solver and prove dead branches dead (`(if (< 5 4) (+ "Luke," …) …)` type-checks) ([refinements](../languages/racket/type-system.md#45-refinements-and-dependent-function-types-experimental)).

The dependent provers encode a refinement as a pair of a value and a proof, and differ on what the proof costs. Rocq's `sig` (`{x : A | P x}`, data in `Type` with the proof in `Prop`) and `ex` (`exists x, P x`, a proof in `Prop`) are two families because a `Prop` proof cannot be matched to build data ([elimination restrictions](../languages/rocq/type-system.md#elimination-restrictions-are-the-erasure-rule)). Idris 2 writes `(x : a ** P x)`, or a value plus a quantity-0 proof, and has `Dec`/`So` where Lean has `Decidable`, without an automatic `if h : p` ([Dec and So](../languages/idris2/type-system.md#dec-so-and-proofs-as-programs)). Agda can make the proof *irrelevant*, so two values differing only in it are definitionally equal:

```agda
-- Agda (real, manual "Irrelevance")
data SList (bound : Nat) : Set where
  []    : SList bound
  scons : (head : Nat)
        → .(head ≤ bound)        -- note the dot!
        → (tail : SList head)
        → SList bound

l₁≡l₂ : l₁ ≡ l₂                 -- the two lists differ only in the proof
l₁≡l₂ = refl
```

Batch C has no static refinements, and its two configuration languages make the run-time kind central. In CUE every constraint is a refinement and they compose by `&`, simplifying where the evaluator knows how (`>=3 & <=10 & >=5` is `>=5 & <=10`):

```cue
// CUE (sketch, type-system §13; the validators and bounds are real builtins)
import "strings"
#BucketName: string & =~"^[a-z0-9.-]+$" & strings.MinRunes(3) & strings.MaxRunes(63) & !~"\\.\\."
#Port:       int & >0 & <=65535
```

They are checked by evaluating on concrete data, "never proved for all values" ([CUE refinements](../languages/cue/type-system.md#3-constraints-as-values)). The NixOS module system's option types do the same job as merge rules (`types.port`, `ints.between 1 10`, `addCheck t pred`), and cross-option invariants are `assertions` collected from every module and checked when the system is built ([Nix option types](../languages/nix/modules.md#3-option-types-are-runtime-merge-rules)). Elixir's guards are run-time refinements that its type checker reads as type tests, but the type system has no integer subsets. Julia and PureScript use smart constructors (an inner constructor that throws; a newtype with a hidden constructor); Flix lists refinement types as "in progress"; Ur/Web leaves `CHECK` constraints to the database at run time.

| Option | Who | Trade-off |
| --- | --- | --- |
| Subtype = dependent pair, proof erased | Lean `{x // p x}`, Bend `Exists(A, P)` | Every producer supplies a proof (hand or tactic) |
| `T where p(self)` in the type, with a trapping `T(x)` and a derived `T.check(x)` | Blood (Real, ten refined types in std), the provisional syntax in [§6.1](../design.md#61-refinements-and-dependent-types) | Unsigned integer bases only (no `str`, signed or aggregate bases yet); one refined type is never proved to meet another's rule |
| `requires` / `ensures \|r\|` contracts, each proved, refuted at compile time, or kept as a trap | Blood (Real; ~200 `requires` in std, 180 in apps) | No quantified contracts; whether `ensures` is proved at the definition is unknown |
| The rule as data for generated code (`std.meta.Refined.holds`) | Blood derivers | Parsers check the rule without restating it |
| Invariant checked at run time, at compile time for constants | Ship `ensure` | Error row appears for non-constant inputs |
| Ghost field invariant + chosen model view | Rattle `ghost`, `impl Model` | Spec logic separate from code |
| Guards as "compiler facts" eliding checks | Blood (difference constraints `x - y <= c` from dominating guards, no SMT; Inferred, medium), Ship Facts | Bounds, overflow and integer rules only; reported by `blood profile --prove`, otherwise visible as fewer checks |
| Refinement as runtime value, type unchanged | effect Schema filters | Type says `number` for a positive int |
| Brand by cast or checked constructor that throws | TS, effect `Brand` | The cast is the only "proof" |
| Opaque types with chosen subtyping | Scala 3 | Invariant; needs `Matchable` |
| Erased evidence parameters | Scala `erased`, Lean proofs | Arguments must be pure |
| `Decidable p` bridge from proposition to `Bool` | Lean | `if h : c` puts the proof in scope |
| Dependent coercions that build the proof | Lean `CoeDep` | Coercion insertion order can change meaning (`sub` vs `sub'`) |
| Hand-written comptime contracts | Zig `@compileError` | No declared signature |
| Ranges, `Static_Predicate`, `Dynamic_Predicate`, `Type_Invariant` on the type; proved by GNATprove, executed by Ada with the same text | SPARK | Predicates must be pure in the value; invariants only at package boundaries; SMT trusted |
| Subset sorts and guarded quantifiers over indices (`{a:int \| a >= 0}`) | ATS | Refines indices, not arbitrary values; linear arithmetic only unless Z3 |
| Newtype with a private constructor | Rust, Swift (failable `init?`) | Invariant is a convention the compiler can't use; Rust's pattern types (`u32 is 1..`) are an unstable internal experiment |
| Value facts only in a separate spec language (`spec`, `invariant`, `aborts_if`) | Move | Type checker knows nothing about values; specs proved by the Move Prover |
| `private` types (matchable, not constructible) | OxCaml/OCaml | Smart constructors; no predicate in the type |
| None; `precondition` / doc comments | Swift, Hylo, Koka, Effekt, Vale | Invariants only at run time or in prose |
| Refinements as semantic subtypes proved by Z3, no proof terms; one value, many types | F* | Undecidable checking; instability (§2.11); no kernel re-check |
| Refinements as a plugin over an unchanged host type system, with liquid inference from qualifiers and termination-stratified soundness | Liquid Haskell | The plugin lags GHC releases; type classes are "the largest gap"; logic is linear arithmetic + uninterpreted functions |
| Recursive functions enter the logic as reflected definitions unfolded by guarded evaluation (PLE), not quantified axioms | Liquid Haskell | Proof effort cut 2–5× in the POPL 2018 suite; specs as large as implementations for full correctness |
| Subset types with an inhabitation `witness`; distinct `newtype`s with their own operators | Dafny | Membership is a verifier obligation, not a type fact; no run-time `is` on subset types |
| Measures that refine constructors (`llen`), abstract refinements as predicate parameters (sorted maps) | Liquid Haskell | "the best documentation for these two advanced features is the relevant papers" |
| `sig` (data) vs `ex` (proof) because `Prop` cannot eliminate into data | Rocq | Duplicated families (`sig`/`ex`, `sumbool`/`or`) |
| Irrelevant (`.`) or erased (`@0`) proof fields; `Prop` with definitional irrelevance (`--prop`) | Agda | Three mechanisms with three matching rules (§3) |
| Dependent pairs or quantity-0 proofs; `Dec` with evidence, `So b` for booleans | Idris 2 | No definitional proof irrelevance: two proofs of one equality are not automatically equal |
| Dependent contracts (`->i`) checked at run time with blame; experimental `Refine` types over linear integer arithmetic | Racket / Typed Racket | Checks may run on every call; static refinements experimental |
| Capabilities for optional attributes, singleton booleans; no user refinements | Cedar | Special-purpose |
| `TypeOK` and other invariants checked by search, not by a type checker | TLA+ (and Quint invariants) | A type error is a reachable state found by TLC |
| Every constraint a refinement in one lattice (bounds, regexes, validators, cross-field), composed by `&` and checked on concrete data | CUE | Nothing proved before data arrives; a misspelled required field is only "incomplete" to `cue eval` |
| Refinements as merge-time option types and module assertions | Nix module system | Checked when the option is forced, possibly late in a build |
| Guards (`when is_integer(x)`) as run-time refinements the type checker reads | Elixir | No predicate in the type itself |
| Smart constructors only | Julia (inner constructors), PureScript (hidden newtype constructors, phantom types) | Invariants live in conventions |
| None | Links (subkinds `Base`/`Session` are the nearest), Flix ("in progress"), Ur/Web (SQL `CHECK` at run time), Terra | — |

### 2.8 Ownership, linearity, quantities and modes

```rattle
#[derive(Drop)]                        // Rattle: linear by default; Drop makes it affine, Copy duplicable
struct Pause { is_over: bool }
```

```blood
// Blood (Real, std/tasks.blood, std/box.blood): a linear handle consumed by `move`; a borrow returned with its lender named
pub linear struct Task<T, E> { priv inner: TaskInner<T, E> }
pub fn Task.join<T, E>(move t: Task<T, E>) -> std.Result<T, E> needs { Tasks } { … }
pub fn std.Box.view<T>(b: std.Box<T>) -> view T from { b } { b.slot[0u64] }
// call sites write the mode too: std.tasks.Task.join(move task), thermite_destroy_pool(…, mut run, …)
```

```python
def replicate(-A: Data, n: Nat, +x: A) -> List<A>:   # Bend 2: -erased, affine default, +reusable
```

```vi
fn lots_of[T*](value: T, length: N32) -> List[T] { ... }   // Vine: ≡ [T; Fork[T], Drop[T]]
```

```ship
fn transform_scores(scores: Std.Array(Int) @ unique): Std.Array(Int) effects [] errors [] = …
fn run_once(work: (fn() -> String) @ once): String = work();
fn map('a, 'b, mode 'm, mode 'n)(option: t('a) @ 'n, ~f: fn('a @ 'n) -> 'b @ 'm): t('b) @ 'm
```

```scala
def multiply(a: Matrix, b: Matrix, c: Matrix^): Unit      // Scala: c may not alias a or b
def incr(consume a: Ref^): Ref^ = { a.set(a.get + 1); a }  // `a` unusable after the call
```

```rust
// Rust (real, Book ch. 10.3): a struct holding a borrow is generic over that borrow's lifetime
struct ImportantExcerpt<'a> {
    part: &'a str,
}
```

```swift
// Swift (sketch): ownership as suppressed defaults; `~Copyable` gives typestate
struct Draft: ~Copyable { consuming func submit() -> Submitted { Submitted() } }
struct Submitted: ~Copyable { consuming func approve() -> Approved { Approved() } }
struct Approved {}
let d = Draft(); let s = d.submit(); _ = d.submit()   // error: 'd' consumed more than once
```

```hylo
// Hylo (real, introduction; Specified until strings exist): a projection instead of a returned reference, no lifetimes
subscript longer_of(_ a: inout String, _ b: inout String): String {
  if b.count() > a.count() { yield &b } else { yield &a }
}
```

```move
// Move (real, Sui Move Book, "Hot Potato"): no abilities = linear; only the declaring module can unpack
public struct Request {}                         // no abilities: a "hot potato"
public fun new_request(): Request { Request {} }
public fun confirm_request(request: Request) {
    let Request {} = request;                    // the only way to get rid of it
}
```

```ats
// ATS (real, book ch. 13–15): linearity by sort; each argument says whether it is consumed or given back
fun{a:t@ype} ptr_get1 {l:addr} (pf: !a @ l >> a @ l | p: ptr l): a   // !V >> V': borrow, possibly changing type
fun{a:t@ype} list_vt_free {n:nat} .<n>. (xs: list_vt (a, n)): void     // no ! : consumed
```

```ocaml
(* OxCaml (real, overview; Stable): modes sit beside types and are erased *)
val uses_callback : f:(int Foo.Table.t @ local -> 'a) -> 'a     (* f cannot keep the table *)
val price : t @ contended -> float @@ portable
```

```valen
// Valen (real, valen-group-borrowing): a reference's type records the path it points into; mutation is on the function
func push<T>(self &Vec<T>) mut(self) { ... }
func step(world &World, entity in world.entities[] mut) { ... }
// entity's type: &Entity in world.entities[]
```

```idris
-- Idris 2 (real, "Multiplicities"): a quantity on the binder; the hole shows x's quantity fall to 0 once used
duplicate : (1 x : a) -> (a, a)
duplicate x = (x, x)
-- There are 2 uses of linear name x

-- linear is not unique: uniqueness comes from an API that hands a fresh resource to a linear continuation
newDoor    : (1 p : (1 d : Door Closed) -> IO ()) -> IO ()
openDoor   : (1 d : Door Closed) -> Door Open
```

```haskell
-- Haskell (real, User's Guide §6.4.22, LinearTypes, Experimental): a multiplicity on the arrow
construct :: a %1 -> T1 a
construct x = MkT1 x
f :: (a -> b) %1 -> a -> b      -- g used linearly, x unrestricted
f g x = g x
```

Idris 2 and Haskell are the two shipped answers to Move's question (on the type, the binder or the arrow). Idris 2's one rule (types are checked at quantity 0, so mentioning a variable in a type is not a use) gives erasure, linearity and full dependency together; the paper: "A function which takes an argument with multiplicity 1 promises that it will not share the argument in the future; there is no requirement that it has not been shared in the past" ([linear is not unique](../languages/idris2/type-system.md#linear-is-not-unique)). It has no quantity polymorphism, so with a linear `id` "`map id xs` no longer typechecks", and multiplicity subtyping was removed in v0.3.0 as unsound ([what quantities cannot do](../languages/idris2/type-system.md#what-quantities-cannot-do-yet)). Haskell's multiplicity sits on the function, constructors are linear in their fields by default, so existing data types work in linear code unchanged, and multiplicity polymorphism exists but "Expect it to be really unreliable" ([linear types](../languages/haskell/type-system.md#6-linear-types)). In both, linearity licenses APIs (in-place arrays, typestate) and does not change memory management: Idris erases quantities before code generation and Haskell's GC still collects everything. Agda's core has a linear quantity whose `@1` syntax is commented out (`-- TODO: linearity`); only `@0` erasure is exposed ([quantities and linearity](../languages/agda/type-system.md#what-exists-for-quantities-and-linearity)).

Links puts linearity in the kind of a type variable (Mazurak et al.'s subkinding), so every polymorphic function is reused unchanged and inference defaults to unlimited:

```links
# Links (real, tests/sessions.tests): `a::Any` may be linear; plain `a` must be unlimited; `-@` is a linear arrow
fun (x) {x}
stdout : fun : (a::Any) -> a::Any
fun (x) {(x, x)}
stdout : fun : (a) -> (a, a)
sig h : ((a::Any) -e-@ a::Any, a::Any) -e-> a::Any fun h(f, x) {f(f(x))}
stderr : @..*         # rejected: the linear function is used twice
```

"Our notion of linearity corresponds to usage, not alias freedom. Thus, any unlimited type can be used linearly, but not vice versa"; preferring unlimited types when inferring "preserves the simplicity of the language and of type reconstruction, but at the cost of some completeness" (Lindley & Morris 2017). Linearity there serves session-typed channels, not memory ([Links linearity](../languages/links/type-system.md#9-ownership-and-linearity-in-the-types)). The rest of Batch C has none in the types: Flix's regions confine mutation (`Read[r]`/`Write[r]` vanish when the scope ends) but free nothing; PureScript's `ST` keeps a mutable region from escaping by a rank-2 type; Terra's RAII proposal (an open pull request) describes Rust-like single ownership but lists the checks that would make it sound as "planned"; Elixir isolates mutation in processes; Ur/Web, Julia, Nix and CUE have none.

The verifiers that left ownership out of the type system put it in a logic instead. F* removed affine types in 2015 ("the affine types added a lot of complexity to F*'s metatheory") and expresses ownership in Pulse's separation logic, a proof obligation rather than a type error; the Everest retrospective adds that "one might argue that F★ should have retained support for affine types, allowing it to more easily verify Rust-style code today" ([what F* does not have](../languages/fstar/type-system.md#12-unions-literals-linearity-what-f-does-not-have)). Rocq has ownership only as an embedded logic (Iris, RustBelt, VST). Dafny uses dynamic frames (`reads`/`modifies` over sets of objects), and its Linear Dafny fork with `linear`/`shared` modes was never merged. P had `move` and `swap` annotations in 2.x and now copies every value, with only compiler temporaries moved ([P ownership](../languages/p/type-system.md#ownership-and-linearity-once-present-now-gone)). Quint's only linearity is per step: every state variable is assigned exactly once by each action (`QNT202 Multiple updates of variable x`).

Koka and Effekt put nothing about ownership in their types: Koka decides uniqueness at run time by reference counts and marks borrowing as a parameter annotation `^x` outside the type ([Koka §11](../languages/koka/type-system.md#11-ownership-and-linearity-in-the-types)); Effekt's types track scope only (blocks can't escape; boxes say where a value may be used), which rules out use-after-scope but not double use ([Effekt §10](../languages/effekt/type-system.md#10-ownership-and-linearity-in-the-types)). SPARK decides ownership by the kind of access type (named access-to-variable moves, anonymous `access T` borrows, `access constant T` observes) and uses it so the prover can treat a pointer as "null or a value" ([SPARK §7](../languages/spark/type-system.md#7-ownership-and-linearity-in-the-types)).

What the words mean in each language (they differ):

| Language | Marker | Uses allowed |
| --- | --- | --- |
| Rattle | default / `Drop` / `Copy` | exactly once / at most once / any |
| Blood | `linear` / default / `@derive(Copy)` (older `copy struct`) | must consume exactly once / moves on use, dropped implicitly (`?Discard` lets generics accept linear types) / copies on every read |
| Bend 2 | `-x` / `x` / `+x`; `Type` / `Data` kinds | erased / at most once / reusable at `Data` |
| Vine | `T` / `T?` / `T+` / `T*` | exactly 1 / 0–1 / ≥1 / any |
| Ship | `@ once` / `@ many`; `@ unique` / `@ aliased` | closure runs once / many; sole reference / shared |
| Scala 3 | `consume`, capture sets, `fresh` | parameter unusable after call; no aliasing under separation |
| Rust | default / `Copy`; `&T` / `&mut T` | at most once (moves; `mem::forget` safe, so not linear) / any; many shared or one exclusive |
| Swift | `~Copyable` / `~Escapable` / default; `borrowing` / `consuming` | at most once, `deinit` runs once / may not outlive its source / any |
| Hylo | `let` / `inout` / `sink` / `set`; not `Deinitializable` | read, nobody else writes / exclusive mutation / ownership transfer / initialize; must be consumed explicitly |
| Vale | owning / `&` / `&&` (weak); no `drop` | moves / copyable, aliasable, generation-checked / may dangle, `lock` gives `Opt`; must be destroyed by a named function |
| OxCaml | `local` / `unique` / `once` / `contended` / `portable` (+4 axes) | may not escape its region / sole reference / used at most once / mutable parts off limits / may run on another domain |
| ATS | `viewtype` / `type`; `!T >> U` / `~T` | exactly once / any; preserved (possibly retyped) / consumed |
| Move | no abilities / `drop` / `copy` / `copy`+`drop` | exactly once (linear) / at most once (affine) / at least once (relevant) / any |
| SPARK | named access / anonymous `access T` / `access constant T`; `limited` | move / borrow / observe; never copied |
| Idris 2 | `0` / `1` / unrestricted (default for explicit binders; implicits default to `0`) | erased (types and proofs only) / exactly once at run time, if the result is used once / any |
| Agda | `@0` / `@ω`; `.` (irrelevant) | erased at run time but relevant to checking / any; checked but never compared or matched |
| Haskell | `%1 ->` / `->` (`%Many`) / `%m ->` | consumed exactly once if the result is / any / polymorphic (unreliable) |
| Quint | one `x' = e` per variable per action | exactly once per step (a property of actions, not values) |
| Links | `a::Any` (`Lin`) / `a` (`Unl`); `-@`, `linfun` | may be used linearly / any; a linear function called exactly once |

The cost, shown by Bend: ordinary `map` is rejected because it uses `f` twice.

```python
def map(f: Nat -> Nat, l: List<Nat>) -> List<Nat>:
  match l:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      Con{f(h), map(f, t)}
# - observed : f (consumed more than once)
def twice(~f: U32 -> U32, x: U32) -> U32:   # workaround: a closed template parameter
  f(f(x))
```

| Option | Who | Trade-off |
| --- | --- | --- |
| Linear by default | Rattle, Vine | `derive(Drop)` boilerplate; bad with `await`/`for` (Rattle) |
| Linear as an opt-in kind | Blood `linear` | Generic code needs `?Discard` |
| Quantities on every binder, copyability in kinds | Bend | No reusable closures; Church encodings unusable |
| Flexibility marks on types, params, closures | Vine | Same marks distinguish one-shot `fn?` from `fn*` |
| Mode axes, inferred, mode-polymorphic | Ship (from OxCaml) | Three lattices to learn; unannotated params default to aliased |
| Call-site ownership markers, read borrows by default | Blood `move`/`mut` | Verbose; visible where transfer happens; copies always explicit (~9,000 `.clone()`s in app code) |
| Returned borrows name their lender (`-> view T from { p }`), no lifetime variables | Blood | A view chosen by a conditional has "no legal spelling yet"; no views stored in long-lived structs |
| Capture sets + separation + `consume` | Scala 3 (experimental) | Annotation-light via capture tunneling |
| Borrow checker as untrusted certificate producer | Rattle | Ownership out of the trusted base |
| Stack-only or non-escaping types | C# `ref struct`/`Span<T>` (overview), Swift `~Escapable` (`Span`, `Ref`), OxCaml `local` (regions, `exclave_`) | Can't reach the heap / outlive the source; OxCaml tail calls end the region |
| None | TS (`readonly` aliasing unchecked), Python, Lean (RC + reuse at run time), Unison, Wing (GC; only `Mut*` vs immutable types), Koka (Perceus RC; `^x` borrow annotation and `fip` checks outside types), Racket (GC; custodians at run time), Dafny (dynamic frames in specs), Cedar, TLA+, Ur/Web (a heap per request), PureScript (`ST` rank-2 regions), Elixir (process isolation), Julia (`!` names by convention), Terra (RAII proposal open), Nix, CUE | In-place updates left to the runtime |
| Affine by default, `Copy` opt-in; lifetimes as types with variance; auto traits `Send`/`Sync` | Rust | Not linear (`mem::forget` safe; `#[must_use]` a lint); no mode polymorphism, so APIs duplicate (`iter`/`iter_mut`/`into_iter`); soundness bugs live in variance (#25860) |
| Suppressible default protocols (`~Copyable`, `~Escapable`, SE-0571's `~Deinitable` in review) | Swift | Every generic API must be audited; lifetime annotations still experimental |
| Four parameter conventions + projections, no lifetimes; values affine to the user, linear in the IR | Hylo | No stored references; graphs need indices; unformalized checker |
| Ownership × region on every reference type; region parameters and `pure` (prototype) | Vale | Safety by run-time checks; regions never merged |
| Paths in reference types, mutation sets on functions (`mut(self)`), many mutable aliases | Valen (prototype, no closures) | Unformalized, unbenchmarked; one humanized error message |
| Nine mode axes beside types, inferred in a file, required in interfaces; kinds declare which axes a type crosses | OxCaml | Mode polymorphism Alpha (no syntax); `ppx_template` copies code per mode |
| Linearity by sort, explicit consume/preserve per argument, views as linear proofs about addresses | ATS | Every pointer function threads proofs; libraries fall back to casts |
| Four abilities on the type, linear by default; only the declaring module may unpack; checked again on bytecode | Move | A type that is linear in some contexts needs two types; no drop glue |
| Ownership by access-type kind, `limited` types, `Needs_Reclamation` annotation | SPARK | No cycles or doubly-linked structures without library escape hatches |
| Scope tracking only (second-class blocks, capture sets) | Effekt | No protection against duplicating a resource (multi-shot resumptions) |
| Quantities on every binder, types checked at quantity 0; erasure and linearity from one rule | Idris 2 | Linear, not unique; no quantity polymorphism, so the Prelude avoids linear signatures; quantities dropped before code generation |
| Multiplicity on arrows, constructors linear in their fields, multiplicity polymorphism | Haskell `LinearTypes` | Experimental since 9.0; never inferred; lazy pattern bindings consume with `Many` |
| Erasure exposed, linearity internal only | Agda | `@0` everywhere by hand; implicits not erased by default |
| Ownership as a separation logic over a type system without it | F* (Pulse), Rocq (Iris, RustBelt, VST) | Ownership errors are failed proofs, not type errors; Everest regrets dropping affine types |
| Value semantics by eager copying, removed move/swap annotations | P | Every send and assignment clones |
| Linearity as a subkind (`Lin`/`Unl`) of type variables, inferred with a default to unlimited | Links | Inference incomplete for linearity; multi-shot handlers duplicate linear channels unless control-flow linearity is switched on |
| Regions that type and confine mutation but free nothing (`Read[r]`/`Write[r]`) | Flix | Scoping only; the JVM's GC frees memory |

Our tentative split ([§5.1](../design.md#51-three-kinds-of-runtime-thing), [open question 21](../design.md#open-question-21-linearity)) maps onto these rows: Bend's `Data`/`Type` and Vine's `IO` ("no `Fork`, no `Drop`") are the pages' own comparisons for `data` vs `cap`. Move adds a third distinction the split does not have yet: `store` and `key` say whether a value may be persisted at all, and its storage page reads them as "a type-level 'durable' marker for values that may be stored in state or shipped to a runtime" ([what storage offers](../languages/move/storage.md#what-this-offers-a-language-for-infrastructure)). Its capability, witness and hot-potato idioms turn linearity plus module privacy into access control with no other feature ([Move capabilities](../languages/move/type-system.md#capabilities-witnesses-and-hot-potatoes)).

### 2.9 Effects and capabilities in types

```ts
// TypeScript + effect: success, failure, requirements; union on sequencing, subtraction on handling
const program = Effect.gen(function* () {           // Effect<string, InvalidInput | UserNotFound>
  return yield* loadUser(yield* validate)
})
program.pipe(Effect.provideService(Random, { next: Effect.succeed(7) }))   // Random leaves R
```

```unison
stopIfTrue : (a ->{g} Boolean) -> a ->{g, Abort} a    -- Unison: a row per arrow
List.map : (a ->{e} b) -> [a] ->{e} [b]               -- no map/traverse split
```

```blood
// Blood (Real, std/sys/host.blood)
pub fn std.sys.Stdio.read_all_bytes(cap: u64) -> std.bytes.Bytes needs { std.sys.Stdio } fails { std.sys.IoError } {
```

```ship
fn ws_echo_roundtrip(message: String): String effects [
  Std.Net.Tcp.Service | Std.Reactor.Service | Std.Crypto.Random.Service | Std.Time.Clock.Service
] errors [] = …
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] = (acc * 31 + byte_val) % 65521;
```

```scala
A ->{c, d} B      // Scala 3: may capture c and d
def runOnNewThread[T](body: () ->{any.except[Control]} T): T
```

```vi
pub fn main(&io: &IO) { io.println("Hello, world!"); }   // Vine: one linear handle
```

```zig
const file = try std.Io.Dir.cwd().openFile(io, "data.txt", .{});   // Zig: authority as an argument
```

```unison
unique ability Eff a where                   -- Unison: indexed abilities refine the index
  emitNat  : Nat ->{Eff Nat} ()
  emitBool : Boolean ->{Eff Boolean} ()
```

```wing
// Wing (real): the phase is part of the function type
let f1 = (x: num): num => { return x + 1; };            // (num): num
let f2 = inflight (x: num, s: str) => { /* no-op */ };  // inflight (num, str): void

let my_func1 = (callback: inflight (num): num) => {  };
my_func1((n: num): num => { return n * 2; });
// error: Expected type to be "inflight (num): num", but got "preflight (n: num): num" instead
```

```koka
// Koka (real, book "Effect Typing"): an inferred row on every arrow; a missing effect means `total`
fun sqr    : (int) -> total int       // total: mathematical total function
fun divide : (int,int) -> exn int     // exn: may raise an exception (partial)
fun turing : (tape) -> div int        // div: may not terminate (diverge)
fun print  : (string) -> console ()   // console: may write to the console
```

```effekt
// Effekt (real, tour and docs): an effect set is what the caller must supply; a boxed closure's type lists what it captured
def fib(): Unit / { Yield[Int] } = { … }
def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = <>
// parallel(box { () => println("Hello, ") }, box { () => println("world!") })
//   rejected: both boxes capture {io}, the parameters require {}
def repeater { f: () => Unit }: Int => Unit at { f } {
  return box { n => repeat(n) { f } }
}
```

```swift
// Swift (sketch): every attribute is part of the function type and checked at conversion
typealias Handler = @MainActor @Sendable (sending Request) async throws(HTTPError) -> Response
```

```ada
-- SPARK (real, UG "Subprogram Contracts"): a checked list of the state a subprogram reads and writes, and what flows where
procedure Add_To_Total (Incr : in Integer) with
  Global  => (In_Out => Total),              --  may read and write Total, nothing else
  Depends => (Total =>+ Incr);               --  new Total depends on old Total and Incr
```

```ocaml
(* OxCaml (real, signature quoted on the overview; stdlib API, no maturity flag): a local handler token *)
Effect.Safe.perform : Handler.t @ local -> 'a t -> 'a
```

```ats
// ATS (real, book ch. 12): effect tags on the arrow; `:<>` is pure
fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r)
```

```
// Quint (real, ADR004): modes checked by an inferred effect system over state variables
var x: int
var y: int

pure def P(a) = a + 1 // (Read[r1] & Temporal[t1]) => Read[r1] & Temporal[t1]
def S(a) = y + a      // (Read[r1] & Temporal[t1]) => Read['y', r1] & Temporal[t1]

action A1 = x' = x + 1 // Read['x'] & Update['x']
action A2 = x' = S(1)  // Read['y'] & Update['x']
// def bar(y) = x' = y   →   [QNT200] def operators may only read state variables, but operator `bar`
//                            updates variables 'x'. Use action instead.
```

```fstar
// F* (real, ulib/Prims.fst, after PR #4378, Aug 2026): "an effect is just a name"
total assume effect Tot
total assume effect GTot
assume sub_effect Tot ~> GTot
effect Pure  (a: Type) = Tot a
// val f (bs) : Lemma (requires P) (ensures Q)   desugars to   bs -> #(_ : squash P) -> Tot (squash Q)
```

```dafny
// Dafny (real, Reference Manual §5.6.3.3, "not legal Dafny syntax"): the three arrows are subset types of each other
type -A --> +B = f: A ~> B | forall a :: f.reads(a) == {}      // heap-independent, may be partial
type -A -> +B = f: A --> B | forall a :: f.requires(a)          // total
```

```text
// P (real, DefaultTranslationErrorHandler.cs template): a machine reference's type is the set of events it may send
illegal coerce: permissions of '{oldType}' are not a superset of '{newType}' (e.g., event '{outlierEvent}')
```

Quint's `pure` means "adds no read on top of what the parameters carry", so `+` stays usable on state variables; this is row-polymorphic effects (Koka, Effekt) applied to state access, kept deliberately separate from the type system ("there's no evidence of a need to correlate both systems") ([Quint modes](../languages/tla/type-system.md#quint-modes-are-an-effect-system)). F*'s lattice is `Tot ~> GTot`, `Tot ~> NDET ~> Div ~> STATE ~> ALL`, with no `GTot ~> Div` edge "because it would let a ghost value of informative type flow into extracted code"; since August 2026 a computation type carries no weakest-precondition index, and a `requires` is an implicit `squash` argument ([computation types](../languages/fstar/type-system.md#4-computation-types)). Dafny's whole effect system is the function/method split plus `reads`/`modifies` frames, and every function value carries `f.requires` and `f.reads` as ghost functions ([function kinds](../languages/dafny/type-system.md#10-functions-predicates-methods-lemmas)). P's ModP permissions are a capability discipline enforced by types: a send succeeds only if the event is in the reference's permission set and every reference in the payload carries permissions the event allows ([permissions](../languages/p/type-system.md#machine-references-interfaces-and-permissions)). Haskell's effects are monads; the type-system page records that functional dependencies let an mtl stack hold only one state of each type (`MonadState s m | m -> s`) ([fundeps](../languages/haskell/type-system.md#multi-parameter-classes-and-functional-dependencies)). Idris 2's `IO` is a linear world-passing function, and `Control.App` types the exception list and whether a path may throw, so linear resources are used only where nothing can abort ([Idris 2 overview](../languages/idris2/assessment.md#8-io-is-a-linear-world-passing-function-effects-are-libraries)). Rocq, Agda, Cedar and Racket have no effects in their types (Rocq models them with monads and interaction trees; Cedar is total and effect-free).

For IAM inferred from types ([design §11.2](../design.md#112-iam-from-effect-rows)), Cedar's [policies-as-types](../languages/cedar/policies-as-types.md) page lays out what an effect row must carry to become a policy: per operation an action set that depends on the argument shape (S3 `GetObject` authorizes up to six actions), a resource index known only at deploy time (a template linked with ARNs, like a Cedar template slot), argument refinements as conditions, and "least privilege" as two-sided containment, of which only the upper bound is easy. Its comparison of Wing, Alchemy bindings, Blood's package capabilities, Unison's deploy row, IAM Policy Autopilot and Access Analyzer finds each holding one or two of "inferred, survives abstraction, resource-scoped" and none all three with a check ([how existing systems approximate this](../languages/cedar/policies-as-types.md#8-how-existing-systems-approximate-this)) (the page's analysis). Changed with Flix: Flix supplies the package-level half. Each dependency builds in a security context (`paranoid`, `plain`, `unrestricted`) in which "a package … can only do what its types and effects say it does", and `eff-lock`/`eff-check` record and diff every dependency's public effect signatures; its overview asks whether the same lock could be "the deploy-time IAM diff", refusing a runtime closure whose effect set widened ([Flix supply-chain boundary](../languages/flix/assessment.md#4-effects-as-a-supply-chain-boundary)). Set formulas also give the upper bound that least privilege needs (`{(StdOut + StdErr) - ef}`), which a row with only a tail variable does not state directly (analysis). None of this is resource-scoped: effects name operations, not ARNs.

Koka and Effekt are the two typed-handler designs: Koka puts a polymorphic row on every arrow and finds handlers dynamically; Effekt reads an effect set as required capabilities, binds handlers lexically, and avoids effect variables by making functions second-class, so `def map[A, B](xs: List[A]) { f: A => B }: List[B]` is effect-polymorphic with nothing in its signature ([Effekt §5–7](../languages/effekt/type-system.md#7-effect-sets-and-capture-sets), [Koka §1](../languages/koka/type-system.md#1-functions-carry-their-effect)). Effekt's page compares effect-ts's `R` to an Effekt effect set, with the added guarantee that a service can't be used after its provider's scope ([Effekt vs TS](../languages/effekt/type-system.md#13-comparison-with-typescript)). Rust has no effect system: `async`, `const`, `unsafe` and `try` split APIs as separate colours, and `Send` leaks into every generic async signature ([Rust overview](../languages/rust/assessment.md#what-a-new-language-would-likely-leave-options)). Swift's `throws(E)` with `E = Never` gives error polymorphism through generics, but `async` has no polymorphism ([Swift overview](../languages/swift/assessment.md#4-effects-as-keywords-typed-errors-with-never)). Move's only effect-like annotation, `acquires`, is now inferred; aborts are its whole error model ([Move overview](../languages/move/assessment.md#what-move-leaves-out-and-the-trade-offs)). Hylo has access effects in its conventions only; Vale has `pure`, and Valen moves mutability onto the function (`mut(self)`) as an effect.

Wing's phase is a two-valued colour: calls, `new` and member visibility are checked across it (`Cannot create preflight class "Bucket" in inflight phase`), and a `MutArray` captured from preflight is typed `Array` inflight. It says nothing about what inflight code does. What a closure may do to cloud resources is computed after type checking, from the method names it calls on lifted objects (`[bucket, ["put"]]`), and is lost when a resource flows through a variable, parameter, collection or interface (#7037, #5636, #6673). There is no phase polymorphism: `unphased` is in the grammar and rejected (#435) ([phase in types](../languages/wing/type-system.md#7-phase-is-part-of-the-type), [permissions as an inferred effect](../languages/wing/effects.md#6-permissions-as-an-inferred-effect)).

Batch C adds the two algebras beside Koka's rows. Flix writes effects as set formulas (union `+`, intersection `&`, complement `~`, difference `-`), compares them modulo Boolean equivalence and infers them by Boolean unification, so a type can state exclusions and upper bounds:

```flix
// Flix (real, book effect-polymorphism.md and ICFP 2023 §4.5)
def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2) = x -> g(f(x))
def onClick(listener: KeyEvent -> Unit \ (ef - Block), ...): ...
def hof(f: a -> Unit \ {(StdOut + StdErr) - ef})        // upper bound: stdout and/or stderr, nothing else
def par(x: a, f: a -> b \ ef1, g: a -> b \ {ef2 - ef1})  // disjointness: f and g share no effect
```

The cost is that Boolean unification is NP-hard; the 2020 evaluation measured a 1.4× slowdown of type inference and found formula simplification essential ([Flix set formulas](../languages/flix/effects.md#2-effects-are-set-formulas)). Links puts effects on the same rows as its records, so absence states "this computation no longer performs `Choose`":

```links
# Links (real, tests/handlers.tests): the handler's output row marks Choose absent
sig allChoices : (Comp(a, {Choose:Bool|e})) -> Comp([a], {Choose- |e})
```

Its built-in `wild` label marks code that cannot run inside a database query (general recursion, I/O), so "can become SQL" is a typing fact ([Links effect rows](../languages/links/effects.md#2-effect-rows-on-arrows)). PureScript is the counter-example: it had a phantom effect row (`Eff`) from 2014 and removed it in 2018, because it was a phantom that cost unification errors without handlers to show for them; `purescript-run` brings rows back as a library, with handlers ([PureScript effects](../languages/purescript/assessment.md#5-effects-untracked-effectaff-in-the-platform-row-typed-handlers-as-a-library)). Ur/Web has one effect, `transaction`, and which side (server or browser) code runs on is checked by whole-program compilation, not types ("The type system does not enforce such restrictions"), its users' most cited complaint ([Ur/Web effects in the types](../languages/urweb/type-system.md#9-effects-in-the-types)); Links' `client`/`server` annotations are likewise not in types. Nix tracks one effect in values rather than types: a string's context is the set of store paths it mentions, and a derivation's inputs are collected from it, an untyped form of "this value mentions deploy-time things X and Y" ([string context](../languages/nix/type-system.md#strings-carry-dependencies-string-context)). Elixir, Julia, CUE and Terra have no effects in types; CUE keeps I/O in a separate tooling layer, and Julia's compiler infers effects for optimisation only.

| Option | Who | Trade-off |
| --- | --- | --- |
| Effect as a type with phantom variance channels | effect `Effect<A, E, R>` | String-keyed services; `Reference`s (Clock, Random) invisible in `R` |
| Ability row on every arrow, inferred | Unison | No proofs; handlers are the model |
| `needs` / `fails` rows on signatures | Blood | Explicit lists (13 services in one thermite function); FFI is an `extern service`; `fails E` is polymorphic but there is no row variable over `needs`, so a callback uses its caller's services only by being inlined; packages also grant capabilities per dependency |
| `effects` / `errors` rows + `forbid` | Ship | Allocation itself is an effect |
| Capture sets on values and arrows | Scala 3 | Experimental; tunneling hides captures in containers |
| A single linear handle | Vine, Bend (affine handles) | No row; ordering only |
| Explicit authority arguments | Zig (`Allocator`, `std.Io`) | Not in the type beyond the parameter |
| Monads | Lean, Bend `IO(…)` | `IO` opaque to the logic |
| Errors only, or nothing | Zig error unions, C# `Task<T>`, Python | Exceptions not in types (C#) |
| Phase on every function type; permissions inferred by an analysis, not typed | Wing | Infrastructure at runtime and runtime calls at deploy time are type errors; helpers written once per phase; exceptions are strings |
| Inferred effect row on every arrow, duplicate labels, `total`/`div`/`exn`/`st<h>` built in; generalise only total bindings | Koka | Rows in every polymorphic signature; built-in I/O labels coarse (`net`, `fsys`) |
| Effect sets as required capabilities, lexical handlers, no effect variables; capture sets on boxed closures, inferred | Effekt | Two function syntaxes; capture-set inference not fully algorithmic; `io` coarse; open soundness bug #1176 |
| Keyword effects on function types (`async`, `throws(E)`, isolation, `@Sendable`, `sending`) | Swift | No `async` polymorphism (`reasync` has no proposal); task-locals invisible in types |
| Colours without an effect system (`async`, `const`, `unsafe`, `try`) | Rust | Each colour splits APIs; `Send` bound problem |
| `Global` / `Depends` aspects, generated from bodies when absent, checked when present | SPARK | Not types; coarse when generated from code outside the subset |
| Four fixed effect tags on arrows (`:<>`, `!exn`, `!wrt`, `ntm`) | ATS | No handlers, no user effects |
| Untyped handlers plus a `yielding` mode and a local `Handler.t` token | OxCaml | Effect not in the type; the token only says "inside some handler" |
| Aborts only; `acquires` inferred | Move | The transaction is the unit; no error row beyond abort codes |
| Modes (`pure def`, `def`, `action`, `run`, `temporal`) checked by inferred `Read`/`Update`/`Temporal` effects with entity variables | Quint | Separate from types; "no proven properties"; unions of entity variables approximated by hashed variables |
| A lattice of effect labels (`Tot`, `GTot`, `Nd`, `Div`, `St`, `Ex`, `ML`, `Tac`), specs as `squash` binders and result refinements | F* | No effect polymorphism, no handlers; WP-indexed effects removed in 2026 after "140 hardwired `lident` comparisons" |
| Function vs method; `reads`/`modifies` frames; arrows `~>` ⊇ `-->` ⊇ `->` as subset types | Dafny | No exceptions, no async; the heap is in the logic |
| References typed by the events they may send; widening rejected | P (ModP) | Capabilities on references only; `any` payloads bypass the check |
| Monads and effect libraries; linear world-passing `IO` | Haskell, Idris 2 (`Control.App` adds typed exception lists) | Semantics of scoped operations differ by library (Haskell) |
| None in types | Rocq (monads, interaction trees), Agda (postulated `IO`), Cedar (total), Racket (continuations and custodians at run time), Elixir, Julia (compiler effect analysis for optimisation), CUE (I/O in a tooling layer), Terra | — |
| Effects as set formulas (`+`, `&`, `~`, `-`) with Boolean unification; exclusion, upper bounds, disjointness; three kinds (primitive, algebraic, heap `Read[r]`/`Write[r]`) | Flix | NP-hard unification, formulas in errors; `IO` a catch-all for any Java call |
| Effect signatures as a package security boundary, with a lock file of each dependency's effects | Flix (`paranoid`/`plain`, `eff-lock`) | Holds only for code that cannot reach the host |
| One row for records, variants, effects and protocols; presence, absence and presence variables; `wild` for "cannot become SQL" | Links | `wild` coarse (all I/O, divergence); sugar needed to hide rows |
| A phantom effect row, removed | PureScript (`Eff`, 2014–2018; `Run` as a library) | Unification errors without handlers to show for them |
| One `transaction` monad; server/client side checked by whole-program analysis, not types | Ur/Web (and Links' location annotations) | Errors arrive late and confuse users |
| Dependencies tracked in values (string context), not types | Nix | Untyped; dropped by `unsafeDiscardStringContext` |

### 2.10 Termination and partiality

```lean
def ack : Nat → Nat → Nat               -- Lean: well-founded measure
  | 0,   y   => y+1
  | x+1, 0   => ack x 1
  | x+1, y+1 => ack x (ack (x+1) y)
termination_by x y => (x, y)

def ack : (n m : Nat) → Option Nat     -- non-terminating, still reasoned about
  | 0,   y   => some (y+1)
  | x+1, 0   => ack x 1
  | x+1, y+1 => do ack x (← ack (x+1) y)
partial_fixpoint
```

```python
def sum(xs: List<U32>, acc: U32) -> U32:   # Bend 2: put the shrinking argument first
  match xs:
    case Nil{}:
      acc
    case Con{h, t}:
      sum(t, (acc + h : U32))
@unsafe def serve(sock: Socket) -> IO(Unit):   # recurses freely; checks print SOME PROOFS FAIL
def serve(fuel: Nat, sock: Socket) -> IO(Unit): # the safe idiom: count down fuel
```

```unison
sumUpTo n = if n < 2 then n else n + sumUpTo (n - 1)   -- 0 - 1 == 0 on Nat
```

```blood
// Blood (Real, std/sys.blood, abridged): loop state; `continue(next)` re-enters (older code wrote `recur`)
loop (elapsed: u64 = 0) {
    let us = std.sys.sleep_step_us(ns, elapsed)
    if us == 0 { break }
    // …
    continue(now - start)
}
```

```ats
// ATS (real, book ch. 9): a lexicographic metric of naturals in .< >.; required for proofs, optional for programs
fun acker {m,n:nat} .<m,n>. (x: int m, y: int n): Nat =
  if x > 0 then
    if y > 0 then acker (x-1, acker (x, y-1)) else acker (x-1, 1)
  else y + 1

fun isevn {n:nat} .<2*n>.   (n: int n) : bool = if n = 0 then true else isodd (n-1)
and isodd {n:nat} .<2*n+1>. (n: int n) : bool = not (isevn (n))
```

```koka
// Koka (real, book "Local Mutable Variables"): divergence is an effect the checker adds when it can't see a decreasing argument
fun fib(n : int) : div int
  if n <= 0   then 0
  elif n == 1 then 1
  else fib(n - 1) + fib(n - 2)
```

```coq
(* Rocq (real, manual "The Guard Condition"): termination is a syntactic check in the kernel; turning it off proves False *)
#[bypass_check(guard)]
Fixpoint loop (n : nat) : False := loop n.
Goal False. Proof. exact (loop 0). Qed.
```

```fstar
// F* (real, Part1.Termination.fst): a measure proved to decrease by SMT, like any refinement
let rec ackermann (m n:nat)
  : Tot nat (decreases %[m;n])
  = if m=0 then n + 1
    else if n = 0 then ackermann (m - 1) 1
    else ackermann (m - 1) (ackermann m (n - 1))

// partial correctness is an effect; a top-level Dv definition must prove its type inhabited since Aug 2026
let rec dv_false () : Dv False = dv_false()
```

```haskell
-- Liquid Haskell (real, "LiquidHaskell Caught Telling Lies!", 2013): under laziness a refinement on an
-- unevaluated binder is not a fact, so an inconsistent context made a crashing call look dead
{-@ foo :: n:Int -> {v:Nat | v < n} @-}
foo n | n > 0     = n - 1
      | otherwise = foo n            -- diverges for n <= 0

explode = let z = 0
          in  (\x -> 2013 `divide` z) (foo z)
```

Liquid Haskell's fix (ICFP 2014) is to omit the refinements of possibly diverging binders from verification conditions and to prove most functions terminating, so termination checking is on by default; a `{-@ lazy foo @-}` of type `{ false }` "effectively makes all checks in the rest of the module to pass" ([laziness and soundness](../languages/haskell/liquid-haskell.md#4-termination-totality-and-laziness)). Plain Haskell has ⊥ in every lifted type, so `proof = undefined :: 1 :~: 2` type-checks and evidence counts only once forced ([laziness and bottom](../languages/haskell/type-system.md#laziness-and-bottom-in-every-type)). Idris 2 checks coverage by default and termination only for `total` definitions (size-change, now looking under constructors); its docs warn "Do not rely on it for your proofs yet!", and only total functions reduce in types ([totality](../languages/idris2/type-system.md#totality-covering-by-default-total-on-request)). Agda's size-change checker has `TERMINATING` (trusted, reduces in types) and `NON_TERMINATING` (opaque, Lean's `partial`) as escapes, both outside `--safe`, with well-founded recursion only as a library over `Acc` ([termination](../languages/agda/type-system.md#4-termination-and-positivity)). Rocq keeps termination in the kernel and pays for it: the guard condition is the largest category of its critical bugs (about 21), and re-enabling a disabled check does not re-check earlier definitions ([guard condition](../languages/rocq/type-system.md#6-termination-the-guard-condition)). Quint and Apalache forbid recursion and fold instead, because "a fold over a finite set unrolls into SMT; general recursion does not"; Cedar has no loops at all, so every evaluation terminates.

An ATS program without a metric carries the non-termination effect `ntm`; a failed metric reads "unsolved constraint for termetric being strictly decreasing" ([ATS termination](../languages/ats/type-system.md#termination-metrics)). Koka's checker handles "only termination of inductively defined single recursive functions" and treats mutual recursion as divergent; `pretend-decreasing` overrides it, and the stdlib uses it ([Koka §8](../languages/koka/type-system.md#8-divergence-in-the-types)). SPARK requires functions to terminate (they are used as mathematical functions in verification conditions) and leaves procedures partial-correctness only unless marked `Always_Terminates` ([what SPARK removes](../languages/spark/type-system.md#what-spark-removes-from-ada)). Rust's `!` now participates in exhaustiveness; Swift's partial operations (`!`, `as!`, `try!`, index, overflow) trap.

CUE is the one Batch C language that forbids recursion outright: "Recursion, direct or mutual, does not terminate in finite structure and results in a structural cycle error … CUE remains non-Turing-complete", and recursive *types* must put the recursion under a disjunction (`tail: null | #List`). Termination is argued, not proved, and hangs were fixed in nearly every 2026 release ([CUE recursion](../languages/cue/type-system.md#recursion-is-a-structural-cycle), [hermeticity and termination](../languages/cue/type-system.md#9-hermeticity-and-termination)). Links makes general recursion an effect (`wild`), so code inside a database query must be non-recursive. PureScript tracks coverage partiality as a `Partial` constraint and does not check divergence; Nix reports `infinite recursion encountered` at evaluation, the NixOS module system's typical failure when a module is not lazy enough ([Nix fixed point](../languages/nix/modules.md#2-evaluation-is-a-fixed-point)). At the type level, Ur/Web's type-class search "can lead to compile-time non-termination", PureScript stops instance search after 1000 steps, and Julia's subtyping is undecidable, its symptom a stack overflow (§2.11).

| Option | Who | Trade-off |
| --- | --- | --- |
| Structural recursion, equations by `rfl` | Lean, Bend | Only on descending arguments |
| Lexicographic metrics over static naturals, solver-checked; mutual recursion with per-function metrics | ATS | Metrics optional for programs (then `ntm`); required for proof functions |
| `div` as an inferred effect; `co type`/`div type` make the data declaration sound by construction | Koka | Weak checker puts `div` in ordinary code; `pretend-decreasing` used in the stdlib |
| Functions must terminate; procedures opt in with `Always_Terminates`, `Subprogram_Variant`, `Loop_Variant` | SPARK | Termination of procedures is not checked by default |
| Partial operations trap; no termination checking | Rust (panics), Swift, Hylo, Move (aborts roll back the transaction), Vale, OxCaml, Effekt (holes `<>` panic when reached) | Failures at run time |
| Well-founded measures, lemmas for equations | Lean `termination_by` | Functions irreducible (`div 8 2 = 4` is not `rfl`) |
| Least fixpoint with partial-correctness principle | Lean `partial_fixpoint` | Tail-recursive or order-enriched monads only |
| Opaque `partial` / `unsafe` / `implemented_by` | Lean | Never unfolds in proofs |
| Strict left-to-right descent, no mutual recursion, fuel | Bend | Servers count fuel; codata "planned" |
| `@unsafe` with every dependent def named in checks | Bend | Runs, but verdict says which proofs rely on it |
| `loop (state) { … continue(next) }`; some definitions "held to totality" | Blood | Iteration written as tail recursion; which definitions the totality check covers is unknown |
| Unchecked partiality (`bug`, clamped `Nat`) | Unison | Wrong answers instead of failures |
| Panics abort, `#[never_panics]`, `#[total]` | Rattle | No unwinding |
| Illegal behaviour is a compile error at comptime only | Zig | Runtime checks depend on build mode |
| Size-change termination; covering by default, `total` on request; `assert_total`, `assert_smaller` | Idris 2 | "there may still be cases where it believes a function is total which is not"; partial functions never unfold in types |
| Size-change with `TERMINATING` / `NON_TERMINATING` pragmas; well-founded recursion as a library | Agda | Pragmas outside `--safe`; no middle option like `partial_fixpoint` |
| Syntactic guard condition in the kernel; well-founded recursion via `Program`, `Function`, Equations | Rocq | The largest source of kernel bugs; `Program Fixpoint` definitions unfold only through a generated `fix_eq` lemma, "often painful" |
| Measures proved by SMT (`decreases %[m;n]`, `<<`); `Dv` for partial correctness; `Nd` for terminating nondeterminism | F* | A failed termination proof is Error 19 like any refinement; no coinduction |
| Termination required for sound refinements under laziness; inferred metric (first argument with a size measure) | Liquid Haskell | 96% of 504 recursive library functions proved, 1.7 annotation lines per 100 LOC (ICFP 2014) |
| ⊥ in every lifted type; strictness and unlifted types as opt-outs | Haskell | Types are not a logic |
| No recursion; folds over finite sets and lists | Quint, Apalache | A dependent language needs structural recursion for proofs |
| No loops, no recursion, no user functions | Cedar | Total by construction; expressiveness traded for decidable analysis |
| Recursion is a structural cycle error, even through the 2026 functions; recursive data only under a disjunction | CUE | Non-Turing-complete by design; termination unproved; evaluation can still be exponential |
| General recursion as an effect (`wild`) excluded from query code | Links | One coarse label |
| Coverage partiality as a constraint (`Partial`), divergence unchecked | PureScript | `unsafePartial` discharges it |
| Lazy evaluation; cycles found when forced (`infinite recursion encountered`) | Nix | Errors late, far from the cause; Nix 2.36 shows where the recursion started |
| `decreases` measures guessed or written; `decreases *` marks divergence | Dafny | Lexicographic default with a fictitious top element |
| Budgets instead of termination (type level) | TS, Lean instance search (`maxHeartbeats`), Bend conversion step budget, Swift solver thresholds (`-solver-expression-time-threshold`), Koka implicit resolution ("must decrease within 4 recursive elaborations"; a busy-beaver test encodes a Turing machine), F* (`z3rlimit`, `fuel`/`ifuel`), Idris 2 (`%search_timeout` 1000 ms, `%auto_implicit_depth` 50), Agda (`--instance-search-depth`), Haskell type families (reduction "may unpredictably diverge" under `UndecidableInstances`), PureScript instance search (1000 steps, then `PossiblyInfiniteInstance`), Ur/Web class search (no bound: "can lead to compile-time non-termination") | Can reject correct programs, or loop |

See [open question 3](../design.md#open-question-3-non-termination).

### 2.11 Soundness holes and trust

```ts
const u = { id: 1 } as unknown as { id: string }               // TS: casts
const l: Listener = { on(e: MouseEvent) { e.clientX } }        // method bivariance
const ro: { readonly v: number } = { v: 1 }; const rw: { v: number } = ro; rw.v = 2
```

```python
cast(str, 3)                         # returns 3; "does not check the type"
# int → Any → str: gradual consistency is not transitive
```

```csharp
object[] a = new string[10]; a[0] = 10;   // ArrayTypeMismatchException at run time
notNull = nullable!;                      // `!` silences the warning
```

```lean
axiom Nat.otherZero : Nat
def f : Nat := Nat.otherZero
-- `Nat.otherZero` not supported by code generator; consider marking definition as `noncomputable`
```

```rust
// Rust (real, #25860, open since 2015): implied bounds + variance turn any reference into &'static, in safe code
static UNIT: &'static &'static () = &&();

fn foo<'a, 'b, T>(_: &'a &'b (), v: &'b T, _: &()) -> &'a T { v }

fn bad<'a, T>(x: &'a T) -> &'static T {
    let f: fn(_, &'a T, &()) -> &'static T = foo;
    f(UNIT, x, &())
}
```

```text
// ATS (real, patsopt output quoted in bats-lang PR, Oct 2026): a failed index constraint
error(3): unsolved constraint: C3NSTRprop(C3TKmain(); S2Eeqeq(S2Eintinf(3); S2Eintinf(4)))
```

```text
// Swift (template, DiagnosticsSema.def expression_too_complex): the constraint solver gives up
error: the compiler is unable to type-check this expression in reasonable time; try breaking up the expression into distinct sub-expressions
```

```scheme
;; Idris 2 (real, issue #3367, generated Chez code): a hole solved later by unification was compiled
;; as if its argument were erased, so the program passes 'erased to `+` at run time
(define Main-fun_rhs (lambda (ext-0) (+ ext-0 2)))
(define Main-fun (lambda (arg-0) (Main-fun_rhs 'erased)))
```

```fstar
// F* (real, ProvableEquality.fst): full function extensionality is unsound with refinement subtyping,
// because the SMT solver's equality is untyped
let f (x:nat) : int = 0
let g (x:nat) : int = if x = 0 then 1 else 0
let pos = x:nat{x > 0}
let full_funext_false (ax:funext) : False =
  ax #pos f g;              // f and g agree on pos ...
  assert (f == g);          // ... so the (untyped) SMT equality says f == g
  assert (f 0 == g 0);
  false_elim()
```

```agda
-- Agda (real, manual "Data types"): each unsafe flag is refused under --safe because it proves ⊥
{-# OPTIONS --no-positivity-check #-}
data Bad : Set where
  bad : (Bad → ⊥) → Bad

self-app : Bad → ⊥
self-app (bad f) = f (bad f)

absurd : ⊥
absurd = self-app (bad self-app)
```

The Batch B provers span every trust model the document lists. Rocq is the de Bruijn criterion with a second in-tree checker (`rocqchk`), yet "about 110" critical bugs are recorded since 8.0, the guard condition and the module system lead the list, five are open, and `vm_compute`/`native_compute` are trusted without appearing in `Print Assumptions` ([Rocq soundness](../languages/rocq/type-system.md#14-soundness-and-known-holes)). Agda has no kernel: the whole checker is trusted, `--safe` is a per-module flag that refuses the known-unsafe features (coinfective across imports), there is no per-theorem axiom record, and the `false` label holds about 100 issues over the project's life ([`--safe`](../languages/agda/type-system.md#12-soundness---safe-infective-flags-and-known-holes)). Idris 2 has `Type : Type` and twelve open "proof of false" issues, including #3367 above, the quantity system's own hole ([Idris 2 holes](../languages/idris2/type-system.md#7-soundness-and-known-holes)). F* has no proof objects to re-check: 26 soundness bugs over Everest's life, nine fixed in 2026, and PR #4378 records "We ran Opus 5 to find unsoundnesses in this PR: it found 2 preexisting ones, and 4 new ones" ([F* soundness record](../languages/fstar/type-system.md#13-soundness-record)). Dafny's soundness rests on the Boogie translation and a hand-written prelude, now partly proved ([Dafny soundness](../languages/dafny/type-system.md#13-soundness-and-known-holes)). Cedar is the one system whose type checker has a mechanized soundness theorem that names exactly what can still go wrong:

```lean
-- Cedar (real, Cedar/Thm/Validation.lean): a validated policy on schema-conforming inputs evaluates to a
-- boolean or fails with entityDoesNotExist, extensionError or arithBoundsError
theorem validation_is_sound (policies : Policies) (schema : Schema) (request : Request) (entities : Entities) :
  schema.validateWellFormed = .ok () →
  validate policies schema = .ok () →
  validateRequest schema request = .ok () →
  validateEntities schema entities = .ok () →
  AllEvaluateToBool policies request entities
```

The theorem is conditional on `validateRequest` and `validateEntities`, which the API leaves optional, and four validator bugs (one a non-termination found by Lean's termination checker) were found while doing the proofs ([Cedar soundness](../languages/cedar/type-system.md#13-soundness-and-known-holes)).

Batch C adds a trust story the document had no row for: Elixir's types are erased, insert no checks, and are still sound, because a function type counts the checks the VM already performs. A function is **strong** if, applied outside its domain, it still returns a value in its codomain, fails a VM or guard check, or diverges:

```elixir
# Elixir (real, LMCS 2026 §1.2.2; the `$` signature syntax is the papers', not accepted by any released compiler)
$ {term(), integer(), ..} -> integer()
def second(x), do: elem(x,1)                                  # weak: a non-integer can come back
def second_strong(x) when is_integer(elem(x,1)), do: elem(x,1) # strong: the guard checks it
def inc_second(x), do: elem(x,1) + 1                           # strong: the VM's + checks it
```

Applied to a `dynamic()` argument, `second` returns `dynamic()` and the strong versions return `integer() and dynamic()`. The theorem: "If a closed expression is of type t, then it either diverges, or produces a value of type t, or fails on a dynamic check either of the virtual machine or inserted by the programmer", proved for a core calculus; messages, processes and behaviours are future work ([strong arrows](../languages/elixir/type-system.md#strong-arrows-and-safe-erasure)). Its page notes the dependency on the target: "A JS target would make fewer functions strong". Julia sits at the other end, with no static types and a dynamic subtyping relation proved undecidable in 2024:

```julia
# Julia (real, PLDI 2024 §4, footnotes 6–7): "This valid Julia program causes a StackOverflowError when executed."
const Theta = Pair{Z, <:Neg(Kappa(Z))} where Z
Kappa(T) = Pair{Y, <:Neg(Y)} where Y>:T
```

The paper's fix restricts bounded existentials to method signatures; "Out of more than 2 million type annotations, only 4 do not conform" ([Julia soundness](../languages/julia/type-system.md#11-soundness-and-known-holes)). The others: Ur/Web proves Featherweight Ur sound by elaborating it into Coq's CIC, leaves full Ur unproved, and warns that "not all type-correct programs can be compiled successfully" ([Ur/Web soundness](../languages/urweb/type-system.md#12-soundness-and-known-holes)); PureScript is sound except the FFI, `unsafe*` and record labels such as `__proto__` that run code from "pure" expressions on a JavaScript host ([PureScript holes](../languages/purescript/type-system.md#10-soundness-and-known-holes)); Links' calculi are proved, but values crossing tiers are decoded without type checks and its multi-shot fix is off by default ([Links holes](../languages/links/type-system.md#13-soundness-and-known-holes)); Flix's calculi are proved (System F<:B in Rocq) and its escape hatches (`unchecked_cast`, `unsafe IO`) are refused in dependencies built `plain` or `paranoid`, which makes soundness "a per-package property" ([Flix holes](../languages/flix/type-system.md#12-soundness-and-known-holes)); CUE's holes are semantic (defaults that swallow errors, silent conflicts on optional fields) plus evaluator bugs; Nix has "no language standard", so three implementations negotiate behaviour through shared tests; Terra is C.

| Trust story | Who | What it buys / costs |
| --- | --- | --- |
| Unsound by design, types erased | TS (14 holes, 6 flags), Python (gradual) | Fast adoption; verifier must re-derive everything ([§1.2](../design.md#12-typescripts-types)) |
| Advisory static types over a checked runtime | C#, F# interop | Runtime exceptions where types are wrong |
| Sound core, holes at the edges | Scala 3 (DOT; `<: Singleton`, `ClassTag`, match types) | Holes named and patched one by one |
| Small kernel re-checks everything; axioms tracked | Lean (`#print axioms`; `sorryAx`; `noncomputable`) | Elaborator, tactics, deriving all untrusted |
| Live/dead split; Lean-proved theory; `--verdict` kernel | Bend | `@unsafe` and the 99%-AI compiler outside |
| Untrusted checkers emit certificates; proved backend | Rattle | `--unproved` "even safe code can corrupt memory" |
| Safety checks per build mode | Zig | `fast`/`small` drop them |
| Proved check elision instead of `unsafe`; ownership checked in the front end and again on the IR; `std.Unsafe` a capability `main` is never granted | Blood (rules Real, prover Inferred) | Compiler source private, so the prover's fragment and the IR verifier can't be audited |
| Not discussed | Vine, Ship, Unison (partiality unchecked) | — |
| Checker-only guarantees over JS, erased | Wing (covariant `MutArray`/`MutMap`/`MutSet`, `unsafeCast`, `fromJson(…, unsafe: true)`, `extern` types "assumed", immutability not frozen, lifted permissions not a typing property) | Foreign code can break any of them; permission errors surface at run time (#6673) |
| Safe subset cannot cause UB; `unsafe` scoped; every violation an `I-unsound` bug; a model (λRust, not rustc, not traits) proved in RustBelt | Rust (181 open `I-unsound`, #25860; next-gen trait solver fixes "more than 200 issues") | The aliasing model for `unsafe` is still being specified |
| Memory- and type-safe subset; opt-outs audited only with `-strict-memory-safety`; no formal semantics | Swift (`unsafe`, `@unchecked Sendable`, `@preconcurrency`) | Bidirectional solver times out (`expression_too_complex`) |
| Core calculus proved (Swiftlet); full type system unformalized; incoherent givens | Hylo | Spec "quite outdated"; witness tables unchecked |
| Memory safety by run-time generation checks, not types | Vale | Probabilistic in the shipped 32-bit mode; no formal semantics |
| Each calculus proved on paper, none mechanised; `unsafe-total`, `pretend-no-div`; unscoped named handlers and escaped `resume` fail at run time | Koka | Implicit resolution undecidable, capped heuristically |
| Calculi proved (ICFP 2024 paper; POPL 2025 Rocq/Iris for data-race freedom), not the compiler; documented mode hole for first-class modules | OxCaml | `Obj.magic`, `Marshal.from_string : string -> int -> 'a`, trusted `external`s |
| Core calculi proved (subject reduction, erasure); `praxi`, `$UNSAFE.cast`, `=/=>`, C code trusted with no axiom tracking | ATS | A false axiom is silently trusted; indices don't model machine overflow; errors print internal trees |
| On-chain bytecode verifier re-checks types, abilities and references, so the source compiler is out of the TCB; resource-safety theorem | Move | Verifier unformalized; verifier and VM bugs (Zellic 2023, Hexens 2026); Aptos 2.4 `public struct` makes module authority opt-out |
| "Sound analysis" (DO-333) with a published, numbered list of assumptions (`[SPARK_EXTERNAL]`, `[SPARK_FLOATING_POINT]`, …) | SPARK | Assumption list is prose; SMT and toolchain trusted; generics proved per instance |
| Core (System C) mechanized in Coq; surface-to-Core translation not proved | Effekt | Open effect-safety bug #1176 (`Prompt not found` at run time); externs declare their own captures |
| Small kernel, independent re-checker (`rocqchk`), `Print Assumptions` lists axioms and disabled checks | Rocq | ~110 critical bugs since 8.0 (5 open, a 2026 wave found with AI assistance); native evaluation trusted unlisted |
| Whole checker trusted; `--safe` refuses unsafe features per module; flags infective/coinfective | Agda | No axiom tracking; sized types inconsistent for a decade; `--double-check` and `agda-core` as partial re-checks |
| Whole checker trusted; `Type : Type`; `believe_me`, `assert_total`, `assert_linear` | Idris 2 | 12 open "proof of false" issues; erasure hole #3367 produces bad code |
| No kernel, no proof terms; Core as the only VC generator since Nov 2026; Z3 trusted | F* | Undecidable checking; restricted funext; solver instability |
| Translation to Boogie + prelude + Z3; no type-system soundness proof | Dafny | "false was provable" fixes continue (newtype constraints on collection updates) |
| Mechanized soundness theorem for the validator, naming the three surviving errors | Cedar | Conditional on optional request/entity validation; overflow and missing entities not tracked |
| Typed core (System FC) re-checked by Core Lint after every pass; Safe Haskell confines unsafe features | Haskell | ⊥ in every type; type-checker plugins and rewrite rules trusted (`UnivCo` "trust me") |
| Liquid Haskell + liquid-fixpoint + SMT over GHC Core | Liquid Haskell | `lazy`, `assume` and global `invariant` unchecked and untracked |
| Sound typed/untyped boundaries by contracts (Deep), first-order shape checks (Shallow), none (Optional) | Typed Racket | Base-type environment bugs are soundness holes (9.2 fixed `asin`/`acos`); compile-time code not type-checked |
| Run-time tags and checks only; type errors found by search | TLA+ (TLC), P (casts, nulls), Quint (unproved custom type system) | Every translation boundary (Quint→TLA+, Quint→Lean) has had silent-mismatch bugs |
| Erased, no inserted checks, sound by strong arrows that count VM and guard checks; `dynamic()` as a bounded range | Elixir | Depends on the target checking `+`, `elem`, etc.; concurrency constructs outside the theorem; no user signatures yet |
| Dynamic types; dispatch subtyping formalized (122 of 6,014,476 tests differed) and undecidable; JET as an unsound, incomplete checker | Julia | A static type system for stability is "future work" in the 2021 paper |
| Core calculus proved by elaboration into Coq; full language unproved; type checking may not terminate; compilation may fail after typing | Ur/Web | FFI modules break every guarantee, auditable from `.urp` files |
| Sound except FFI and `unsafe*`; JS-special labels (`__proto__`) | PureScript | A pure expression can run `alert` |
| Calculi proved; tier crossings decoded without checks; linear + multi-shot fix behind a flag | Links | A forged payload is an ill-typed value inside a well-typed program |
| Calculi proved in Rocq; escape hatches refused per dependency by security context | Flix | Soundness becomes a property of a package's build context |
| Value-level soundness (a concrete result satisfies every constraint), no `any`; defaults swallow errors | CUE | `try` and predicates being added to replace `*expr \| fallback` |
| No static types; behaviour defined by the implementation, three implementations | Nix | Divergences negotiated by test suites (Lix's flake `inputs`) |
| C semantics; generated code can contain any hole | Terra | "programs with poorly written exotypes" can crash |

The repo's own counts of TypeScript escape hatches (`as any` 160 in `packages/alchemy/src`, `as unknown as` 153 in `packages/domain/src`) are on [soundness and holes](../languages/typescript-effect/type-system.md#soundness-and-holes).

### 2.12 Equality, quotients and extensionality

Added with Batch B, which is the first batch to bring several answers to the question behind [open question 7](../design.md#open-question-7-quotients-and-canonical-forms): when two values should count as equal (two orders of the same set, `f` and its η-expansion), what does the type theory let you say? §2.1 covers run-time equality; this axis is equality *in the logic*.

```agda
-- Agda (real, manual "Without K"): K (every proof of x ≡ x is refl) is on by default and can be turned off
K : {A : Set} {x : A} (P : x ≡ x → Set) → P refl → (x≡x : x ≡ x) → P x≡x
K P p refl = p                        -- rejected under --without-K
```

```agda
-- Cubical Agda (real, manual "Cubical"): a path is a function out of an interval, so funext is a definition
funExt : ∀ {ℓ} {A : Set ℓ} {B : A → Set ℓ} {f g : (x : A) → B x} →
           ((x : A) → f x ≡ g x) → f ≡ g
funExt p i x = p x i

-- (real, agda/cubical Cubical/HITs/SetQuotients/Base.agda): a quotient is ordinary data with path constructors
data _/_ {ℓ ℓ'} (A : Type ℓ) (R : A → A → Type ℓ') : Type (ℓ-max ℓ ℓ') where
  [_] : (a : A) → A / R
  eq/ : (a b : A) → (r : R a b) → [ a ] ≡ [ b ]
  squash/ : (x y : A / R) → (p q : x ≡ y) → p ≡ q
```

```coq
(* Rocq (sketch, after manual "Generalized rewriting"): no quotients; a setoid, and a Proper proof per function *)
Definition eqmod3 (a b : nat) := a mod 3 = b mod 3.
#[export] Instance eqmod3_equiv : Equivalence eqmod3. Admitted.
#[export] Instance add_proper : Proper (eqmod3 ==> eqmod3 ==> eqmod3) Nat.add. Admitted.
```

Every function out of a higher inductive type owes a case for each path constructor at every dimension; the cubical library's finite sets (`LFSet`, a list with `dup` and `comm` paths) show `_∈_` proving `⊔` idempotent and commutative inside its own definition ([HITs and quotients](../languages/agda/type-system.md#higher-inductive-types-and-quotients)). Rocq users call the setoid alternative "setoid hell" because every function needs a `Proper` instance before `rewrite` can work under it ([setoids](../languages/rocq/type-system.md#11-equality-setoids-and-no-quotients)). F* goes the other way: equality reflection makes any provable equality a conversion, and that is exactly why full function extensionality becomes unsound there (§2.11); the sound version equates only η-expanded functions with an explicit domain ([funext restricted](../languages/fstar/type-system.md#functional-extensionality-is-restricted)). Cubical Agda even defines the integers as a HIT that identifies the two zeros, "the opposite of the canonical-representative choice Lean's manual recommends". Haskell's representational equality is a different notion again: `Coercible a b` holds when representations match, and *roles* forbid coercing under a type constructor whose meaning depends on the exact type (`type role Set nominal` for an `Ord`-based set) ([roles](../languages/haskell/type-system.md#roles-when-is-coercing-under-a-type-constructor-safe)).

| | Lean 4 | Rocq | Agda | Cubical Agda | F* |
| --- | --- | --- | --- | --- | --- |
| Equality | Intensional, K definitional for `Eq` in `Prop` | Intensional; UIP an axiom or `Definitional UIP` flag | Intensional; K by default, `--without-K` optional | Paths `I → A`; univalence a theorem | Extensional (equality reflection) |
| Quotients | `Quot` + one axiom | None (setoids, `Proper`) | None built in; erased quotients (`--erased-quotients`, 2.9) | HITs that compute | None built in (custom equivalences with SMT patterns) |
| Function extensionality | Theorem (from `Quot.sound`) | Axiom | Postulate | Definition | Restricted (`F.on`, `^->`) |
| Checking | Decidable in principle | Decidable in principle | Decidable in principle | Slow normalisation (the Brunerie number) | Undecidable |

| Option | Who | Trade-off |
| --- | --- | --- |
| Canonical representatives instead of quotients | Lean `Int`, Agda/Rocq `Int` | A normal form per type; no respect proofs |
| A quotient primitive plus one axiom | Lean `Quot` | Cheap; rejected under nested inductives |
| Setoids with `Proper` instances and generalized rewriting | Rocq | Every function needs a respect proof |
| Higher inductive types: quotients, finite sets and funext as data that computes | Cubical Agda | Boundary cases in every function; transport on indexed families incomplete; slow normalisation |
| K by default, without-K as an option | Agda (`--without-K` in stdlib 3.0) | Without-K restricts unification; users must understand K and fibrancy |
| Equality reflection | F* | No casts; undecidable checking; funext must be restricted |
| User rewrite rules that add definitional equations (behind a confluence check) | Agda `--rewriting`, Rocq rewrite rules (8.20, experimental) | Leaves `--safe`; Rocq reports their use in `Print Assumptions` |
| Representational equality with roles | Haskell `Coercible`, PureScript (0.14; nominal inferred for constrained parameters, newtype constructor must be in scope) | Libraries whose invariants depend on an instance must annotate `nominal` by hand |

Batch C adds no quotient or extensionality mechanism; its languages have no equality in a logic. PureScript's roles are the one carry-over: without them `coerce` could swap type-class dictionaries, and the reference shows a `Shown String` coerced to `Shown HTML` printing the wrong thing ([roles](../languages/purescript/type-system.md#74-coercible-and-roles)).

---

## 3. Tensions

### Untagged unions vs erasure vs dependent types

```scala
val c = if cond then 1 else "hello"      // Int | String — erased to Object at run time
```

```python
def Method() -> Type:                     # Bend (sketch): a union is a proof term, not a tag
  &s: String -> OneOf(s, ["GET", "POST"])
```

| Pull | Source |
| --- | --- |
| `A \| B` without constructors is the TS/Scala/Python user experience | TS, Scala, Python |
| Erased unions can't be matched soundly; Scala's page: "we cannot erase: untagged unions need the canonical runtime tag" | Scala 3 |
| In a dependent core, a union is either a label enumeration (closed) or a proof of a disjunction | BendTT, Bend surface |
| C# 15 split the idea into `union` (existing types) and `closed` (new cases) with different equality and storage | C# |
| Structural unions were tried and dropped: Hylo's old compiler had `Union<…>` with a subtyping lattice and `Optional` as a union; `hylo-new` uses enums and has no union node (the page records no reason) | Hylo |
| Row-typed tags give inferred open/closed unions without a dependent core, at the cost of tags that are not strings | OxCaml/OCaml polymorphic variants |
| Untagged unions, singletons and occurrence typing can be *sound* without erasure: Typed Racket keeps run-time tags and enforces types at untyped boundaries with contracts | Typed Racket (Deep) |
| A union can be avoided by checking once per concrete case: Cedar typechecks each policy per request environment | Cedar validator |
| An untyped language where every set is a union made types hard to add later: Apalache's record typing stayed unsound until specs moved to explicit variants | TLA+, Apalache, Quint (sum types only) |
| Dependent provers express a literal union as a refinement or a code (`{ s \| s = "GET" }`, `Σ String (λ x → x ≡ s)`), never as a structurally compared type | Rocq, F*, Agda, Idris 2 (`fromString` with a proof) |
| Unions, intersections and negations can be erased *and* sound with no inserted checks, if every function type counts the checks the runtime already makes (strong arrows) | Elixir |
| A union is the join of a lattice in which literals are values; discrimination is by unification, not by a tag, and there is no static phase to erase from | CUE |
| Unions as run-time type sets that dispatch selects from; small unions stored inline with a tag byte | Julia |
| The set of possible cases as a type-level set formula over one nominal enum | Flix restrictable variants |

Changed with Batch A: no current Batch A compiler has TypeScript-style untagged unions of existing types (Hylo's old compiler did, and its rewrite dropped them), and none has string-literal types; the closest are OCaml's polymorphic variants and ATS's singleton types over integers (analysis).

Changed with Batch B: Typed Racket is the first studied language with TypeScript's trio (untagged unions, literal singletons, flow narrowing) under a sound type system, but it gets soundness from run-time tags and boundary contracts, which is the opposite of erasure, and its literal types support no operations (analysis). None of the Batch B dependent provers has untagged unions or string-literal types; the closest is Idris 2's literal accepted by a proof-demanding `fromString`.

Changed with Batch C: Elixir is the second studied language with TypeScript's trio under a sound type system, and the first to get soundness without inserting checks: its unions, intersections, negations and singleton atoms are erased, and soundness comes from the BEAM's own run-time tags and checks, counted by strong arrows. That refines Scala's "we cannot erase: untagged unions need the canonical runtime tag": the tag is still there, in the VM, but no cast is added (analysis). Its literal types cover atoms only, and its page warns that a JavaScript target "would make fewer functions strong". CUE has the most complete literal types in the set (every value, never widened) and unions as lattice joins, but no static phase at all (analysis).

[Open question 6](../design.md#open-question-6-unions-in-a-dependent-language).

### Linearity vs functional style

`map` over a captured closure fails in Bend (§2.8); Rattle reports linear types interact badly with `await` and `for`; Ship needs `@ once` for any closure that consumes a unique capture. On the other side, Ship's `@ unique` pipeline compiles to in-place loops with `heap: 0`, and Bend's parallelism comes from ownership. Lean gets in-place reuse from reference counts without any surface marker ([overview](../languages/lean4/overview.md)). Koka does the same and adds `fip` checks that a function runs in place when its arguments are unique; the check is a warning and says nothing about callers ([Koka overview](../languages/koka/assessment.md#what-to-leave-or-do-differently-options)). Move's question is where the marker goes: "Should linearity live on the type (Move abilities) or on the binder (Idris 2 quantities, Bend 2 marks)? … a type that is linear in some contexts cannot be expressed" ([Move overview](../languages/move/assessment.md#questions-it-raises)). Changed with Batch B: the binder and arrow placements now have their own evidence. Idris 2 shows the binder form composes with ordinary code (an unrestricted value can be passed to a linear parameter) but needs quantity polymorphism to reach higher-order code: without it the Prelude has "almost no linear types", because a linear `id` breaks `map id xs`. Haskell's arrow form reuses every existing data type but makes multiplicity polymorphism the hard part ("Expect it to be really unreliable").

| Placement | Functional style cost |
| --- | --- |
| Everywhere (Bend, Rattle, Vine) | Higher-order code needs templates, fuel, or `Fork` |
| On a kind only (Blood `linear`, over an affine default) | Generic code needs `?Discard`; the affine default still costs explicit `.clone()`s and second-class closure literals |
| On the type, linear by default (Move: no abilities = linear) | Every plain-data struct needs `has copy, drop`; capturing a linear value makes a closure callable once |
| On the sort (ATS `viewtype` vs `type`) | Two worlds per data structure (`list0`/`cloref` vs `list_vt`/`cloptr`) and forced conversions |
| Affine by default with borrows (Rust) | Three closure kinds (`Fn`/`FnMut`/`FnOnce`); API triples (`iter`/`iter_mut`/`into_iter`) with no mode polymorphism |
| Suppressible defaults (Swift `~Copyable`), conventions (Hylo) | Ordinary code unannotated; generic APIs audited one by one (Swift); Hylo lambdas not yet compiled in `hylo-new` |
| As inferred modes (Ship) | Errors mention modes the user never wrote |
| As modes beside types, inferred in a file, written in interfaces (OxCaml) | Mode polymorphism Alpha, so `ppx_template` copies code per mode |
| None, runtime reuse (Lean, Koka) | No static guarantee on resources; one extra reference silently copies a structure (Koka) |
| None, scope only (Effekt) | Multi-shot resumptions silently duplicate captured resources |
| On the binder, with no quantity polymorphism (Idris 2) | Continuation types computed from a `Usage` value; three `pure`s; linear code is a separate library |
| On the arrow, multiplicity-polymorphic (Haskell `LinearTypes`) | Never inferred; lazy pattern bindings consume with `Many`; still Experimental after five years |
| Outside the types, as a separation logic (F* Pulse, Rocq Iris) | Functional code is untouched; ownership errors are failed proofs |
| As a subkind of type variables, inferred with a default to unlimited (Links) | Polymorphic code reused unchanged; inference incomplete for linearity; multi-shot handlers need control-flow linearity, off by default |

### Structural vs nominal identity vs hashing

```unison
structural type Author = Author Text Nat (Set Genre)
structural type Book   = Book   Text Nat (Set Genre)
-- bookFinder : Author -> [(Author, Book)] -> Optional Book   prints back as   ... -> Optional Author
```

| Choice | Who | Consequence for content hashing |
| --- | --- | --- |
| Structural by default | TS, Python `Protocol`/`TypedDict`, Vine tuples, Unison records | Same shape ⇒ same hash; accidental merges |
| Nominal by default, structural on request | Unison `unique` (GUID in hash) | Identity stable across renames, not across re-declaration |
| Nominal only | Lean `structure`, C#, F# (record labels resolve to latest type) | Upcasts explicit |
| Identity by creation site + comptime args | Zig | Memoized generics |
| Origin-deduplicated `include` | Ship | Diamonds merge by CAD origin |
| Nominal, with closures as the one structural case | Wing (a class with an inflight `handle` fits a matching function type) | — (no content hashing) |
| Nominal only, no anonymous records; each definition has a content hash and a separate lineage | Blood | A rename keeps the lineage (derivers see the `born` name); the content hash tracks the body |
| Nominal data, structural tuples and function types | Rust, Swift, Hylo (structural tuples `{Int, Bool}`), Koka, Effekt, Move, Vale, SPARK | — (no content hashing); Rust and Swift tuples are the only anonymous compounds |
| Nominal records and variants, structural polymorphic variants and objects (row-typed) | OxCaml/OCaml | Two systems side by side; objects rare in practice |
| Nominal types identified at run time by defining package + module + name; layouts frozen after publish | Move (types index global storage, so generics can't be erased; Sui types keep the ID of the version that first defined them) | Durable data pins type identity across upgrades ([storage](../languages/move/storage.md#upgrades-and-compatibility)) |
| Structural records with row variables, nominal sum types | Quint | — (no content hashing) |
| Structural named tuples; transparent aliases (`type tLockId = int` is `int`) | P | A spec in P's own repository indexes a `map[tLockId, …]` by a request id and nothing catches it; a nominal newtype would ([aliases](../languages/p/type-system.md#aliases-are-transparent-and-that-hid-a-bug)) |
| Nominal data with zero-cost `newtype` and representational coercion | Haskell | Roles decide when two nominal types may be coerced in bulk |
| Nominal `struct`; `#:prefab` structs identified by shape and readable | Racket | Prefabs are readable and serializable, so their identity is their shape |
| Nominal entity types; entity equality by type + id string | Cedar | Reusing an id string grants access to whatever reuses it |
| Nominal records and inductives | Idris 2, Agda, Rocq, F*, Dafny | Structural records only by computing a type from a schema (§2.6) |
| Structural records equal up to permutation, no subtyping; nominal datatypes, structural `variant` | Ur/Web | Records need an order witness (folder) to iterate; names opaque |
| Structural records over rows, nominal `data` and zero-cost `newtype` | PureScript, Flix (nominal `enum`) | Labels sorted alphabetically by `RowToList` |
| Structural records and variants, no declarations, transparent aliases | Links | No abstract types until the module system is extended |
| Structural map types; structs are maps tagged by a `__struct__` key | Elixir | A struct's identity is a module name inside the value |
| Nominal types with structural `Tuple`, `NamedTuple` and `Union` | Julia | A concrete type has no subtypes |
| Nominal `struct` (each call creates a new type, so generics are memoized), interned structural tuples | Terra | Memoization keys on Lua equality |
| No nominal types: definitions are names for values, interchangeable when equal | CUE | Two teams' identical schemas are one schema |
| Attribute sets with `_type` tags by convention | Nix | Dispatch on strings at run time |

[Open question 8](../design.md#open-question-8-structural-vs-nominal-types), [§13.1](../design.md#131-identity).

### Inference vs dependent types

| Language | Inference | Dependency |
| --- | --- | --- |
| Bend 2 | None: "Nothing is inferred", every operator annotated `(a + b : U32)` | Full |
| Lean | Elaboration, implicit arguments, auto-bound implicits (typos become variables) | Full |
| Unison | Bidirectional higher-rank; GADT scrutinees need a signature | GADT indices |
| F# | Global HM with value restriction | None |
| TS | Contextual, generic, predicate inference | None |
| Python | Left to four checkers that disagree (`list[object]` vs `list[int \| float \| str]`) | None |
| Wing | Local; method signatures required; expected types flow into closure arguments | None |
| ATS | Local; static arguments mostly inferred (`{..}` asks for one); function annotations required; ATS3 drops let-generalization ("in direct conflict with symbol overloading") | DML-style indices |
| Koka | HM + row unification + HMF-style higher-rank; generalise only total bindings | None |
| OxCaml | HM, relaxed value restriction; modes inferred in a file, written in interfaces | GADT indices |
| Swift | Bidirectional constraint solver over overloads and literal protocols; can time out | Integer generics only |
| Effekt | Local; parameters annotated; effect and capture sets inferred; boxing explicit | Capture sets on block parameters |
| Rust | Local; lifetimes inferred in bodies, elided in signatures by three rules | Const generics |
| Hylo | Constraint solving; givens by smallest derivation | Integer value parameters |
| Idris 2 | Unification plus `auto` proof search (interfaces are found by the same search); implicit generalisation of lower-case names (`%unbound_implicits off` to stop it); holes print the context with quantities | Full |
| Agda | Implicits by unification only ("there are no guarantees that implicit arguments will be solved"); `variable` blocks declare generalised names, so a typo is an error; Cubical lambdas are checked, never inferred | Full |
| Rocq | Elaboration with unification, type classes and tactics; a universe level invented per `Type` occurrence; `Unable to infer a match predicate` for dependent matches | Full |
| F* | Unification, then SMT for every refinement; `ensures` participates in unification since 2026 | Full, extensional |
| Dafny | "Best effort" across a method body; signatures, fields and constructors annotated; a second resolver in progress since 2023 | None |
| Haskell | HM, complete for Haskell 98; each extension gives some up (rank-N, GADT matches, linear arrows and representation polymorphism are never inferred; `MonoLocalBinds`) | None (type families) |
| Liquid Haskell | Liquid inference: unknown refinements as the strongest conjunction of qualifiers; exported holes default to `true` | Refinements |
| Typed Racket | Local; user predicates must declare their propositions or narrowing fails | Experimental |
| Quint | Constraint-based HM; annotations mandatory on `var` and `const` ("In retrospect, we find this to be a bad idea" to omit them) | None |
| Cedar | No annotations: the schema supplies every variable's type per environment | None |
| Ur/Web | "Heuristic type inference, with no claims of completeness"; polymorphism declared, instantiation inferred; reverse-engineering unification recovers a row from `map f α`; no higher-order unification | Type-level computation, no dependency |
| Links | HM with value restriction; FreezeML for first-class polymorphism (`~x`, `$(e)`); linearity defaults to unlimited | None |
| PureScript | HM plus rank-N with annotations; row polymorphism inferred; fundep improvement; no impredicative instantiation (`runST do`, not `runST $ do`) | Type-level literals only |
| Elixir | Whole-body inference from patterns and guards with no annotations; other modules of the same project treated as `dynamic()` | None |
| Julia | Inference per specialization, for optimisation only ("type stable" or not) | None |
| Terra | Local; return types inferred unless recursive | None (types computed in Lua) |
| Nix | None (dynamic) | None |
| CUE | No inference: the type of an expression is its value | Sibling-field constraints |
| Flix | HM + Boolean unification for effects; signatures required at top level, nothing annotated inside | Type-level Booleans (experimental) |

### Literal retention vs widening

```ts
const arr = ["a", "b"]
names({ names: arr })                     // string[]: const parameters only see call-site literals
```

```scala
val a = if cond then UserName("Eve") else Password(123)   // a: ID
```

```python
x = (1, "stop"); reveal_type(x[1])        # pyright: Literal["stop"]  mypy: str
```

```racket
;; Typed Racket (sketch of the rule in TR Guide §8.5, as stated on the Racket page): invariant constructors generalise the literal away
(box 0)        ; : (Boxof Integer), not (Boxof Zero)
```

```haskell
-- Haskell (sketch of the rule on the type-system page): an unannotated numeric literal is resolved by a defaulting rule
x = 3          -- 3 :: Num a => a, defaulted by `default (Integer, Double)` (generalised by NamedDefaults in 9.12)
```

Every language that has literals has a widening rule, and each picks differently ([§6.3](../design.md#63-inference)), with one exception since Batch C. Typed Racket widens only where the literal would be stuck inside an invariant container; Cedar's validator never widens `True`/`False` to `Bool` when it can prove the value, and gives `(3 == 4)` type `Bool` because its equality rules only know entity literals.

Changed with CUE: CUE has no widening rule, because a literal is a value in the same lattice as `string`, and "there is nothing to widen to"; TypeScript needs `as const`, `const` type parameters and `satisfies` for what CUE gets by default ([CUE literals](../languages/cue/type-system.md#literal-types-are-just-values)). The cost is the absence of a static phase. Elixir 1.21 moves the other way inside a static checker: pins get singleton types and `case` on literals is precise. PureScript has no value-level literal types to widen (`"a" :: String`), and Julia keeps a literal only when it is lifted into a type explicitly (`Val(x)`).

### Refinements as proofs vs runtime checks

| | Static proof | Runtime check |
| --- | --- | --- |
| Lean | Subtype proof required | — |
| Ship | Constant inputs only | Everything else (`ensure` with typed error) |
| Blood | Refined-type rules and `requires`/`ensures` discharged from dominating guards; a proved violation is a compile error; a failing `const` reported at build time (Inferred, medium) | `T(x)`, unproved `requires`, bounds and overflow trap |
| effect | — | Filters; `Brand.make` throws |
| Python | — | pandera, jaxtyping, Pydantic at boundaries |
| SPARK | Ranges, predicates, invariants, `Pre`/`Post` proved by GNATprove; stronger than the run-time check (every assignment) | The same text executed under `-gnata`; a proved unit may call a tested one |
| ATS | Index constraints solved by Fourier–Motzkin (or Z3); relational `dataprop`s by hand | Machine `int` operations; `$UNSAFE.cast` |
| Move | Spec blocks (`aborts_if`, `ensures`, `invariant`) proved by the Move Prover, outside the type checker | Every operator aborts on overflow; `assert!` |
| Rust, Swift, Hylo, Koka, Effekt, Vale | — | Smart constructors, `precondition`, traps |
| Idris 2, Agda, Rocq | Proof terms checked by the type checker (Rocq's kernel); erased by quantity, `@0`/`Prop`, or the `Prop` elimination rule | — (unless the user writes a decision procedure: `Dec`, `sumbool`) |
| F* | Refinements and termination proved by Z3; nothing stored | `assume` and `admit` add unproved facts; machine-integer preconditions keep overflow out of compiled code |
| Dafny | Subset-type membership and contracts proved by Z3 at every assignment and call | Run-time `is` on subset types unsupported; compiled code relies on the proof |
| Liquid Haskell | Refinements proved over GHC Core; plain GHC ignores the comments | The program compiles and runs without the verifier |
| Racket / Typed Racket | Types in typed modules; experimental `Refine` | Contracts (`->i`) at module boundaries, with blame; Deep, Shallow or no enforcement per module |
| Cedar | Validator (optional) | Every operator checks its operands; an erroring policy is skipped, not fatal |
| P, TLA+ | — | Casts, nulls and `TypeOK` found only on explored schedules or states |
| CUE | — (subsumption can show one schema implies another, with false negatives) | Every constraint, on concrete data; `cue vet` vs `cue eval` decide what counts as an error |
| Nix modules | — | Option types when merged, `assertions` when the system is built |
| Elixir | Guards and VM checks are counted by strong arrows, so the static types rely on them | Guards, pattern matches, VM operations |
| Julia, PureScript, Ur/Web, Flix, Links, Terra | — | Inner constructors (Julia), smart constructors (PureScript), SQL `CHECK` (Ur/Web), none (Terra) |

Racket adds the run-time half that is missing from every static design above: a failed check names who broke the contract, and the `->i` "indy" variant can blame the contract itself ("(assuming the contract is correct)" is in every message) ([blame](../languages/racket/type-system.md#32-blame)). For a refinement a prover could not discharge, that is one option for what the residual run-time check reports (analysis; the Racket page lists it as "dependent contracts as the run-time fallback").

SPARK names the steps between the two columns: its type-system page calls precise types the main tool for its silver level (proved absence of run-time errors), after which a proved program can be compiled without checks (`-gnatp`) ([levels](../languages/spark/levels.md#silver-absence-of-run-time-errors)).

Python's pandera on `LazyFrame` shows the split our verifier also makes: schema-level facts without `collect()`, data-level facts only with it ([dataframe typing](../languages/python/type-system.md#how-dataframe-and-array-libraries-type-columns)).

### Index arithmetic vs definitional equality

```lean
-- Vector α (l₁ + l₂ + l₃) is not definitionally Vector α (l₁ + (l₂ + l₃)); the fix is a cast
Nat.add_assoc _ _ _ ▸ xs
example (n : Nat) : 0 + n = n := rfl       -- fails: needs induction (concepts.md)
```

FPIL's advice is to prefer subtypes plus propositions over indexed families; Lean's `Vector α n` is an `Array` plus a size proof. Pyrefly evaluates `(A + B) // 2` in its own DSL instead. ATS avoids the conversion problem by never comparing index terms by evaluation: equalities become linear-arithmetic constraints for a decision procedure, so `n1 + 1 = n` from a `list_cons` match is just an assumption. The cost is the other side of the trade: nonlinear facts (`n * r1 >= 0` in `fact`) are rejected, and the statics has no user recursion ([constraint solving](../languages/ats/type-system.md#constraint-solving)). Rust, Swift and Hylo stay out of the problem by allowing no arithmetic in types at all.

Changed with Batch B: every remaining option now has a shipped example (the [side-by-side](#side-by-side-a-length-indexed-vector) in §2.6 lines them up).

```idris
-- Idris 2 (real, proofs/definitional): plus recurses on its first argument, so only one side computes
plusReducesL : (n:Nat) -> plus Z n = n
plusReducesL n = Refl
plusReducesR : (n:Nat) -> plus n Z = n
plusReducesR n = Refl
-- Can't solve constraint between:
--         plus n Z
-- and
--         n
```

```agda
-- Agda (real, manual "Rewriting"): turn the lemma into a definitional reduction (outside --safe)
{-# OPTIONS --rewriting #-}
+zero : m + zero ≡ m
+suc  : m + (suc n) ≡ suc (m + n)
{-# REWRITE +zero +suc #-}
```

```fstar
// F* (real, ProvableEquality.fst): with equality reflection a proof of n == m is the cast
let pconv_vec_nm (#a:Type) (#n #m:nat) (_:(n == m)) (v:vec a n) : vec a m = v
```

Idris 2's tutorial calls the small lemmas this forces into ordinary programs "Theorems in Practice": writing the `parity` view needs `rewrite` with `plusSuccRightSucc` ([with and views](../languages/idris2/type-system.md#with-and-views)). Rocq's Equations plugin opens its vector example with "To avoid transport hell, we reason on the total space `[Σ n : nat, vector A n]`", and needs UIP for it ([Equations](../languages/rocq/type-system.md#equations)). Agda's user rewrite rules are safe "if `--confluence-check` is enabled" but leave `--safe`, "because a postulated rule can equate anything" ([rewriting](../languages/agda/type-system.md#rewrite-rules---rewriting)). F* removes casts altogether at the price of undecidable checking, and its own book still advises lists plus refinements over indexed vectors. Haskell's type-level `+` only evaluates: GHC "does not know more general facts about arithmetic, such as the commutativity and associativity of `(+)`", and type-checker plugins fill the gap from outside the trusted checker ([type-level naturals](../languages/haskell/metaprogramming.md#type-level-naturals-and-strings-literal-types)). Liquid Haskell and Dafny keep lengths out of types and let SMT do linear arithmetic over measures.

| Conversion rule | Who | Cost |
| --- | --- | --- |
| Evaluation only; casts or `rewrite` by hand | Lean, Idris 2, Rocq (Equations moves to Σ-types) | Proof terms in programs |
| Evaluation plus user rewrite rules | Agda `--rewriting`, Rocq rewrite rules | Outside the safe fragment; confluence must be checked |
| A decision procedure over a separate index language | ATS | Linear arithmetic only; no recursion in indices |
| Equality reflection discharged by SMT | F* | Undecidable; instability |
| No indices; lengths as SMT facts over measures | Liquid Haskell, Dafny | No length in the type; the fact lives in a refinement |
| Type-family evaluation plus solver plugins | Haskell | Plugin evidence trusted (`UnivCo`) |
| A compiler-solved relation on literals (`Add n m nm`) | PureScript | Nothing for all `n`: `forall n. Add n 0 n` is not provable |

### Type classes vs canonicity

| | Instance selection |
| --- | --- |
| Lean | Tabled resolution, non-canonical, heartbeat-bounded, `outParam`/default instances |
| Scala 3 | Implicit scope; "most general wins" since 3.5 |
| Ship | `canonical` registers the one instance |
| Rattle, Vine | Named impls (`impl Ord for Point as ByX`; `impl equal_list[…]`) |
| C# | Static abstract members, one per type |
| Blood | Traits with `impl`s selected implicitly by trait dispatch; most impls derived; apps write almost none (1 `impl` in 869 files) |
| Unison | None |
| Rust | Coherence: at most one impl per trait/type program-wide; orphan rule; specialization unstable since 2015 (unsound with lifetimes) |
| Swift | Protocol conformances, retroactive (warns since SE-0364); overlapping conformances forbidden |
| Hylo | Givens (implicit parameters) resolved by smallest derivation; no global uniqueness, so generic types can't carry constraints |
| Koka | No instances: locally qualified names resolved by type, plus `?implicit` parameters resolved by name; resolution must be unique; "a program with fully qualified names has an _untyped dynamic semantics_" |
| Effekt | Overloading by flow-based variational type checking plus name-based `?implicit`s; coherence not enforced |
| OxCaml/OCaml | No type classes: functors, first-class modules, modular explicits (5.5); modular implicits not merged |
| ATS | Templates with late, lexically scoped implementations; resolved after type checking, so a missing instance surfaces at C generation |
| Vale | Concept functions (`where func clone(&T)T`), no traits |
| Move | None: generics constrained by abilities only |
| SPARK | Explicit generic instantiation, proved per instance |
| Idris 2 | Interfaces are records; a constraint is an `auto` implicit filled by depth-bounded proof search; overlap only through named implementations passed with `@{name}`; determining parameters |
| Agda | Instance arguments over any record; no `class` keyword, no backtracking by default, overlap per instance (`OVERLAPPABLE`, `INCOHERENT`); constructors as instances double as proof search |
| Rocq | Type classes resolved by an `eauto`-style proof search, plus canonical structures (unification hints keyed on head symbols) for MathComp's hierarchy |
| F* | Classes as records; native resolution since Nov 2026 (was a Meta-F* tactic); coherence not enforced, and the book's diamond example fails with Error 19 |
| Haskell | Global coherence: one instance per type head program-wide; orphans and `OVERLAPPING`/`INCOHERENT` as escapes; dictionaries passed at run time unless specialised; roles keep coercions from breaking instance choice |
| Liquid Haskell | Type classes are "the largest gap"; a `--typeclass` mode in progress |
| Dafny | None: type characteristics `(==)`, `(0)`, `(00)`, `(!new)` as built-in constraints |
| Quint, P, Cedar, Typed Racket | None (Typed Racket "does not support generic interfaces") |
| Ur/Web | Classes as constructors, instances as explicit dictionary values ("'proofs' of membership"); closed classes by hiding the constructor in a module; "Prolog-like" search that can loop; a record of instances is itself an instance |
| PureScript | No orphans (global coherence), no overlap; ordered instance chains with apartness checks; compiler-solved classes; search capped at 1000 steps |
| Flix | One type parameter per trait, no overlap, `sealed` traits, associated types and effects; records cannot have instances |
| Elixir | Protocols dispatched on the data's type at run time, consolidated at build time; behaviours as module-level interfaces |
| Julia | No classes: multiple dispatch on every argument, "most specific" method wins; Holy traits; methods addable from any module (type piracy) |
| Links, CUE, Nix, Terra | None (Nix: protocols by attribute name, `__functor`, `__toString`; Terra: instance selection written in Lua) |

Koka's qualified names and Hylo's givens are two answers to Effect-style service selection: Hylo's overview asks whether incoherence matters "when the 'instances' are infrastructure services rather than `Hashable`" (analysis: Layers are deliberately non-canonical, one per scope), and Koka's rule keeps behaviour independent of types once names are resolved ([Hylo givens](../languages/hylo/type-system.md#traits-are-implicit-parameters-givens), [Koka overloading](../languages/koka/type-system.md#6-overloading-without-type-classes)). Ur/Web's explicit dictionaries are a third: an instance is an ordinary value that can be passed with `@f`, and a class whose constructor is not exported becomes a closed predicate, which is how `Basis` encodes SQL's typing rules ([Ur/Web classes](../languages/urweb/type-system.md#4-type-classes)).

### Mutation vs narrowing and canonical forms

Ship invalidates a narrowing after `set y other` (§2.5); TS narrows only `const`/`readonly`/unmodified parameters for aliased conditions; effect's `Equal` forbids mutation after first comparison. A mutable value can't keep either a narrowed type or a cached hash. Valen applies the same idea to references: a call that mutates a path invalidates every reference *into* what it could destroy, but not references *to* the mutated object ([group borrowing](../languages/vale/successor.md#group-borrowing-in-one-paragraph)). Hylo and Move avoid the question by forbidding stored references, so nothing can observe a value while it is mutated except through the one exclusive access. Typed Racket stops narrowing any variable that is ever `set!` anywhere, a coarser rule than TypeScript's narrow-until-assignment; Cedar sidesteps the question by having no mutation and no `let`, and keys its narrowing (capabilities) on whole expressions instead ([occurrence typing](../languages/racket/type-system.md#42-occurrence-typing), [capabilities](../languages/cedar/type-system.md#capabilities-occurrence-typing-for-optional-attributes)). Elixir narrows by negation across clauses and has no mutation to invalidate a narrowing; the reference documents two false positives instead, a `for` comprehension assumed to run at least once and struct-update syntax on a value not known to be that struct ([documented false positives](../languages/elixir/type-system.md#documented-false-positives)).

### Proof irrelevance vs witness extraction

```lean
def getWitness : (∃ x, p x) → α := fun ⟨x, _⟩ => x
-- error (propRecLargeElim): recursor 'Exists.casesOn' can only eliminate into Prop
```

Erasing every proof (Lean, Scala `erased`, Bend dead code) means data must travel in `Subtype`/`Sigma`, never in `∃`. ATS erases everything left of `|` and makes erasure a theorem that relies on proof functions being total; "types may contain props but props may never contain types", so a program's value never comes out of a proof ([proof functions](../languages/ats/type-system.md#proof-functions-and-erasure)). SPARK has no proof objects at all: a lemma is a ghost procedure with `Pre`/`Post`, and assertion levels plus a link-time check keep ghost code out of the binary.

```coq
(* Rocq (real, manual CIC chapter): the same restriction is Rocq's erasure rule *)
Fail Definition choice (A B: Prop) (x:or A B) :=
  match x with or_introl _ _ a => true | or_intror _ _ b => false end.
```

Batch B separates three things Lean ties together. Rocq has the elimination restriction ("No values of a type that has a sort `Prop` are extractable") *without* definitional proof irrelevance: two proofs of one `Prop` are not convertible, irrelevance is an optional axiom, and only the opt-in `SProp` is definitionally irrelevant ([Rocq sorts](../languages/rocq/type-system.md#prop-is-not-definitionally-proof-irrelevant)). Agda has three separate mechanisms with different matching rules: irrelevance (`.A`, definitionally ignored), `Prop` (`--prop`, predicative, no large elimination even for `≡`), and run-time erasure (`@0`, QTT's 0/ω fragment, still relevant to type checking) ([three kinds of "doesn't matter"](../languages/agda/type-system.md#9-irrelevance-prop-and-erasure)). Idris 2 has no `Prop` sort at all: equality proofs are erased because they sit at quantity 0, and "it is merely a coincidence that, in non-dependently typed languages, types are *irrelevant*". F* erases by an effect (`GTot`) plus a type (`erased`) plus "non-informative" types that no `Tot` code can branch on, and has no proof terms for SMT steps in the first place ([F* erasure](../languages/fstar/type-system.md#6-erasure-gtot-erased-and-non-informative-types)). Liquid Haskell's proofs are `()`-typed Haskell functions that are never forced, "relying upon laziness to not actually evaluate the proof".

| Erasure by | Who | Matching on a proof |
| --- | --- | --- |
| Sort (`Prop`), with definitional irrelevance | Lean | Only into `Prop` (singleton elimination) |
| Sort (`Prop`), without definitional irrelevance; `SProp` opt-in | Rocq | Only into `Prop`, except empty and singleton inductives |
| Quantity `0` on the binder | Idris 2 (default for implicits), Agda `@0` (explicit) | Only if another argument forces the value (Idris), or at most one valid case (Agda's `--erased-matches`) |
| Irrelevance modality `.A` | Agda | Absurd patterns only |
| Effect (`GTot`) and `erased` type | F* | `Tot` code may not depend on it |
| Ghost declarations | Dafny, SPARK | Ghost inference rejects flows into compiled code |
| Proofs as unforced `()` values | Liquid Haskell | Never evaluated |

### `Type : Type` vs translation to other tools

Bend's own pages leave `Type : Type` with the note that "Lean-style universes are what the rest of our kernel and SMT translation assume" ([what we leave](../languages/bend2/type-system.md#what-we-leave)); Rattle runs universe-generic code at every level list instead. Batch B adds two more data points. Idris 2 implements `Type : Type` "for now", and its own page files it under "leave": "Cheap to implement, fatal for a verification story". Agda makes the paradox a flag (`--type-in-type`, `--omega-in-omega`, `NO_UNIVERSE_CHECK`), refused under `--safe` (Girard–Hurkens), and lets each module pick its logic (K, without-K, Cubical, `Prop`, two-level, rewriting) with infective flags so incompatible logics never meet in one import graph; the Agda overview lists "logic as a menu of flags" among what to leave, "powerful for research, a burden for users and libraries" ([`--safe`](../languages/agda/type-system.md#12-soundness---safe-infective-flags-and-known-holes)). Translation to another tool needs one fixed logic on the other side; Quint's translations to TLA+ and Lean both had silent-mismatch bugs from name collisions alone ([Quint soundness](../languages/tla/type-system.md#soundness-and-known-holes)).

### Phase in types vs phase-independent code

```wing
// Wing (real): the compiler has an Independent phase, users cannot write it
let unphasedFn = unphased () => { log("Hello, world!"); };
// error: Unphased functions are not yet supported - see https://github.com/winglang/wing/issues/435
```

Putting the phase in every function type is what makes `new cloud.Bucket()` inflight a type error. Without a third, phase-independent colour that users can write, every helper used in both phases is written twice (#6741). Only builtins (`str`, `Array` methods, `log`, `assert`) inherit their receiver's phase ([phase-independent code](../languages/wing/phases.md#4-phase-independent-code)). Zig (most code runs at either time) and Scala (globals usable at any level) are the comparison points on [Wing's staging table](../languages/wing/phases.md#12-side-by-side-with-staged-programming).

Ur/Web and Links show the cost of the opposite choice. Ur/Web decides which side (server C or browser JavaScript) code runs on by whole-program analysis, and its overview lists "sidedness outside the types" first under what to leave, "the top user complaint"; Links' `client`/`server` annotations are likewise not in types, so misuse is found at run time ([Ur/Web tiering](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets), [Links locations](../languages/links/tiers.md#2-location-annotations)). Ur/Web's overview asks whether "server", "client", "deploy" could be effect labels, with `rpc` a handler that removes `Server` from a client computation. Terra is the opposite extreme: its two stages are two languages (Lua and Terra) sharing one lexical scope ([Terra overview](../languages/terra/assessment.md#1-two-languages-one-lexical-scope)).

Effekt's capture sets are a candidate for the missing check in the other direction: a boxed closure's type lists every capability it holds, and a boundary (Effekt's `spawn`, `at {io, async, global}`) is enforced by comparing capture sets, so "this closure may cross into the runtime stage" could be a capture-set bound rather than a phase colour (analysis; Effekt's overview raises the question, [Effekt overview](../languages/effekt/assessment.md#questions-it-raises)).

### Second-class functions vs functions as terms

Effekt gets effect polymorphism with no effect variables by making blocks second-class: a block argument can't escape, so whatever it uses is handled at the caller, and only a `box` records a capture set ([Effekt §5](../languages/effekt/type-system.md#5-functions-blocks-and-boxed-types)). A dependent language needs functions as ordinary terms inside types and proofs. Effekt's own overview asks whether blocks "can be second-class operationally but first-class in the logic" ([Effekt questions](../languages/effekt/assessment.md#questions-it-raises)). Koka takes the other route: first-class functions with a row variable in every higher-order signature.

| Choice | Who | Cost |
| --- | --- | --- |
| Second-class blocks, boxes with capture sets | Effekt | Two function syntaxes; a stored function must be boxed with a capture set |
| First-class functions, row variables | Koka, Unison | Rows in every polymorphic signature |
| First-class functions, three closure kinds chosen by inference | Rust (`Fn`/`FnMut`/`FnOnce`) | No effects in the kinds; `async` closures a separate trait family |
| Function values with declared abilities (`\|u64\|bool has copy+drop+store`) | Move (Aptos ≥ 2.2) | Abilities intersect with captures; reentrancy needs a runtime module lock |
| First-class in the type system, eliminated by the compiler; a program that keeps functions as data at run time may fail to compile after type checking | Ur/Web | "Well-typed but does not compile" |
| Opaque function values that never unify with anything (2026 experiment), recursion forbidden | CUE | No code reflection; functions only describe or compute finite data |

### Indices separate from programs vs types computed by programs

ATS keeps every program out of its types, so general recursion and effects can't break type checking and equality of indices stays decidable; Lean and Bend let types compute with any total program ([ATS statics and dynamics](../languages/ats/type-system.md#statics-and-dynamics)). Typed dataframes ([design §11.5](../design.md#115-dataframes-and-other-dsls)) need a type computed from a schema value (analysis); ATS's page names exactly that case, `Row(schema)`, as not expressible. ATS3 adds the option of a gradual path: "a program in ATS3 that passes ML-like type-checking can be compiled and executed. So one can skip dependent type-checking", though as of 2026-12 its dependent checker is a placeholder ([ATS3 changes](../languages/ats/type-system.md#ats3-changes-to-the-type-system)).

| Choice | Who | Cost |
| --- | --- | --- |
| Separate simply typed index language, decision procedure | ATS (DML) | Relational encodings for anything recursive; nonlinear facts by hand |
| Programs in types, conversion by evaluation | Lean, Bend, Idris 2, Agda, Rocq | Index arithmetic vs definitional equality (above); termination required (Idris 2 evaluates only `total` functions in types) |
| Programs in types, conversion by provable equality | F* | Undecidable checking; solver-dependent type errors |
| A separate type-level language (families, promoted data) bridged to terms by singletons | Haskell | Functions written twice; no Π; `foreach` pending |
| Value facts in a separate specification language over unbounded math | Move (`num`), SPARK (`Big_Integers`), Rattle (AnTT), Dafny (ghost specs, unbounded `int`), Liquid Haskell (refinements in comments), P (PVerifier over unbounded `integer`) | Types themselves say nothing about values (Liquid Haskell: refinements are types, but a separate layer) |
| Type-level computation over rows with fixed laws, no values in types | Ur/Web | Decidable in practice and proof-free; no run-time schemas, no inspection |
| Classes with fundeps as type-level relations | PureScript | Results only through constraints; literals only |
| Types are values of a dynamic meta-language | Terra (Lua), Julia (ordinary functions on types inside `@generated`) | Nothing checked about the generator; Julia's generators "must be pure", enforced only in part |
| Types are values of the language itself, ordered in one lattice | CUE | No separation between checking and evaluation |

Changed with Batch B: Idris 2 and Agda supply the typed-dataframe case ATS cannot express. Both write a schema value and a function from it to a record type (§2.6 [mapped and literal types](#mapped-and-literal-types-written-as-dependent-types)), which is the shape a dataframe whose column types come from a schema needs (analysis); the cost both pages name is that field names are strings compared during type checking and errors read as failed proof searches.

Changed with Batch C: two further positions. Ur/Web computes types from rows without letting programs into types at all, the opposite trade from ATS (which keeps programs out of *indices*): it gets `Partial`-like types and generic forms and SQL with no proof terms, and gives up exactly the typed-dataframe case where the schema is a run-time value ("to access different database tables based on values read from a configuration file"). Terra and Julia let types depend on any value known while generating code, and check nothing about the result before it runs (analysis).

### Checked by the compiler vs checked on the shipped artefact

Move's bytecode verifier re-checks types, abilities and reference safety on chain, "without adding the source compiler to the trusted computing base" ([Move overview](../languages/move/assessment.md#the-verifier-not-the-compiler-is-the-safety-boundary)); Rattle and Blood re-check ownership on an IR in the same compiler. For closures shipped from deploy time to run time, Move's overview asks whether the receiving end should re-verify the artefact. The cost is a second checker that must stay small and be correct: a verifier CFG bug in 2023 let a value without `drop` be discarded ([Move soundness](../languages/move/type-system.md#soundness-and-known-holes)). Batch B adds the prover-side versions: Rocq re-checks compiled libraries with `rocqchk`, GHC re-checks its typed core after every pass with Core Lint, Agda has an internal `--double-check`, and F* moved to one small VC generator ("Core") with the elaborator, unifier and tactics untrusted; `rocqchk` itself accepted forged module aliases proving `False` twice in 2026 ([Rocq modules](../languages/rocq/type-system.md#10-modules-and-functors)). Batch C has the two ends. Links decodes values crossing between tiers (including serialised server continuations) without type checks, so a forged payload becomes an ill-typed value inside a well-typed program ([Links tiers](../languages/links/tiers.md#42-security-implications)). Elixir's soundness argument rests on checks the shipped code performs anyway, in the VM and in guards, so the static types and the running artefact agree by construction for strong functions.

### Sound typed/untyped boundaries vs their cost

Added with Batch B. Every language that interoperates with JavaScript, an `extern`, or deserialized data has a boundary where static types meet unchecked values (TS erases; Wing assumes `extern` types). Typed Racket is the one studied language that enforces types *at* the boundary, and the only one with measured costs:

| Enforcement | What a lie from untyped code produces | Measured cost |
| --- | --- | --- |
| Deep (`typed/racket`): higher-order contracts on every boundary value | `increment: broke its own contract … blaming: (interface for increment)` | Up to 105× slowdowns in partially typed configurations (POPL 2016, "the cost of enforcing soundness is overwhelming") |
| Shallow (`typed/racket/shallow`): constant-time shape checks at boundaries and uses | `shape-check: value does not match expected type` | With a Deep/Shallow choice per module, median worst-case overhead "down to 3x relative to untyped" (PLDI 2022) |
| Optional (`typed/racket/optional`): none | Nothing; behaves like untyped Racket | None, and no optimisation from types |

Deep types also pay back: the optimiser may rely on them because "the program will not segfault due to an unchecked assumption" ([typed/untyped boundaries](../languages/racket/type-system.md#6-typeduntyped-boundaries-deep-shallow-optional)). Cedar takes the opposite default for its own boundary: validation is optional and evaluation never requires it, so the soundness theorem applies only if the application validated requests and entities ([optional validation](../languages/cedar/type-system.md#optional-validation)). The numbers are from the papers' benchmark suites, not general guarantees. Rhombus adds another point on the same spectrum: an annotation `x :: Posn` is checked at run time like a contract *and* produces static information that macros propagate, so `p.x` compiles to a direct field access, and `use_static` turns any lookup that would need dynamic dispatch into a compile-time error ([Rhombus static information](../languages/racket/rhombus.md#6-static-information)). Changed with Elixir: a fourth enforcement point that is neither Deep nor Optional: no boundary checks at all, with `dynamic()` as a bounded range whose uncertainty propagates into results, and soundness from checks the VM already makes. Disabling that propagation on real code adds warnings (Blockscout 37→50, Ash 33→45, Livebook 4→6), and the type checker costs 6–8.5% of compile time on the measured codebases ([gradual typing](../languages/elixir/type-system.md#7-gradual-typing-dynamic-strong-arrows-safe-erasure)). Nickel, Nix's typed successor language, chooses Typed Racket's side for data: lazy record contracts with blame, "types for functions, contracts for data" ([Nickel](../languages/nix/modules.md#nickel-contracts-plus-merge)).

### Rows vs set-theoretic types vs one lattice

Added with Batch C. Three non-dependent mechanisms type structural records and unions, and each reaches a different subset of what TypeScript's mapped, literal and union types do (analysis, from the pages cited):

```ur
(* rows (Ur/Web, sketch from its type-system page): a record type is $ of a type-level map; disjointness is the one constraint *)
fun getA [rest ::: {Type}] [[A] ~ rest] (r : $([A = int] ++ rest)) : int = r.A
```

```elixir
# sets (Elixir, real): a type is the set of its values; absence is a type, negation narrows
%{..., age: not_set()}          # Map.delete(map, :age)
atom() and not nil
```

```cue
// one lattice (CUE, real): types, constraints and values are points ordered by "is an instance of"
{a: >=1 & <=7} & {a: >=5 & <=9}    // {a: >=5 & <=7}
(int | string) & "foo"             // "foo"
```

| | Rows (Ur/Web, PureScript, Links, Flix) | Set-theoretic types (Elixir) | One lattice (CUE) |
| --- | --- | --- | --- |
| Records | Rows with a tail variable; no subtyping; extension needs absence (`Lacks`, `[r1 ~ r2]`, `l-`) | Map types open or closed, with `if_set`/`not_set` keys; subtyping is set containment | Structs with width subtyping and closedness |
| Unions | Tagged only: open variants over the same rows | Untagged `or`, `and`, `not`; singleton atoms | `\|` over anything, discriminated by unification |
| Literal types | Names as a kind (Ur/Web), type-level `Symbol` (PureScript), none (Links, Flix) | Atoms only | Every value |
| Mapped types | Ur/Web: uniform `map` with built-in laws; PureScript: relations, inspectable, results unnamed | Computed internally for library calls; users cannot write them | Comprehensions over regular fields |
| Inference | Unification with row variables; Ur/Web's is heuristic and incomplete, PureScript's fundep outputs often need annotations | Whole-body inference with no annotations | None: checking is evaluation |
| Effects on the same machinery | Links (one row for everything), PureScript `Run`, Flix (set formulas, not rows) | No | No |
| Cost | Constraint noise (disjointness, `Lacks`), compile time on large rows | An expensive decision procedure over BDDs; large normalized types in errors | No static phase; exponential disjunctions; closedness churn |

Flix sits between the first two: rows for records, set formulas for effects and variant cases. None of the three has value-dependent types, and the Ur/Web, PureScript and CUE pages each name that as the limit: Ur/Web's run-time schemas, PureScript's "only through a constraint", CUE's "Alchemy needs plan-time guarantees before deploy-time values exist; CUE can only say 'incomplete'" ([CUE what to leave](../languages/cue/type-system.md#what-to-leave-options)).

---

## 4. Ideas available to us

Phrased as options; none is chosen.

| Mechanism | Source | Could give us |
| --- | --- | --- |
| Kinds that carry copyability (`Kind(q)`, meet `<&>`) | [Bend 2](../languages/bend2/type-system.md#1-datatypes-and-kinds) | `data` vs `cap` as a kind, computed through generics |
| Quantities on binders (`-x`, `x`, `+x`) | [Bend 2](../languages/bend2/type-system.md#2-definitions-and-quantities) | Erased vs used-once vs reusable in one syntax |
| Live/dead split as the meaning of erasure | [Bend 2](../languages/bend2/type-system.md#9-bendtt-type--type-consistent-by-affinity) | A rule that a match may not take an erased argument |
| Label enumerations with subtractive match | [BendTT core](../languages/bend2/type-system.md#what-the-core-already-has-label-enumerations) | A kernel account of `"GET" \| "POST"` and exhaustive narrowing |
| Residual types `T - C{}` | [Bend 2](../languages/bend2/type-system.md#residuals-subtraction-of-constructors) | `Exclude` inside the checker for fallback arms |
| Flexibility marks `T T? T+ T*`, `fn?` / `fn*` | [Vine](../languages/vine/type-system.md#fork-and-drop-linearity-as-flexibility) | Compact substructural syntax; one-shot vs multi-shot continuations |
| Inverse `~T`, `~~T = T`, `Send = Channel[~T, S]` | [Vine](../languages/vine/type-system.md#4-the-inverse-t) | Outputs and circular bindings; duality for request/response |
| `linear` as a declaration kind, `?Discard` | [Blood](../languages/blood/type-system.md#linear-types-compile-time-must-consume-real) | "Unconsumed fd is a compile error" for capabilities |
| Call-site `move` / `mut` | [Blood](../languages/blood/type-system.md#parameter-modes-move-mut-plain-real) | Ownership visible where it moves |
| Borrows returned with a named lender, `-> view T from { p }` | [Blood](../languages/blood/type-system.md#parameter-modes-move-mut-plain-real) | Returned borrows without lifetime variables |
| `loop (state) { … continue(next) }` | [Blood](../languages/blood/type-system.md#loop-with-state-and-continue-real) | Iteration that is tail recursion |
| `type T = uN where …` with a trapping `T(x)` and a derived `T.check(x)` | [Blood](../languages/blood/type-system.md#refined-types-in-std-real) | One rule, two constructors; derivers read the rule as data |
| `requires` / `ensures \|r\|` discharged by a difference-constraint fragment | [Blood](../languages/blood/type-system.md#how-checks-are-discharged-inferred) | A decidable fast path for bounds and overflow before SMT |
| Mode axes (locality, linearity, uniqueness), inferred, polymorphic | [Ship](../languages/ship/type-system.md#modes) | In-place pipelines with no annotations |
| `sparse { ..T }` keeping `ensure`s; `Project`; `embed` | [Ship](../languages/ship/type-system.md#with-project-sparse) | Derived record types that keep invariants |
| Polymorphic tags with open/closed rows | [Ship](../languages/ship/type-system.md#polymorphic-tags-open-and-closed-rows) | Error rows and DSL grammars as tag rows |
| Instance types `self.Node` | [Ship](../languages/ship/type-system.md#value-dependent-types-instance-types) | Per-value id types (arenas, per-file trees) |
| Subtypes as erased refinements, `Decidable` | [Lean](../languages/lean4/type-system.md#subtypes-are-refinement-types) | Zero-cost refinements with a runtime bridge |
| Canonical representatives over quotients | [Lean](../languages/lean4/type-system.md#quotients) | One form per value ([open question 7](../design.md#open-question-7-quotients-and-canonical-forms)) |
| Termination ladder incl. `partial_fixpoint` | [Lean](../languages/lean4/type-system.md#3-termination) | Partial correctness for servers without opaque `partial` |
| Tracked axioms, `noncomputable` for data axioms | [Lean](../languages/lean4/type-system.md#axioms) | Trust listed per definition |
| Every operator an obligation, `wrapping_*` opt-out | [Rattle](../languages/rattle/type-system.md#operators-are-proof-obligations) | No runtime checks where proved |
| Ghost fields + `impl Model` | [Rattle](../languages/rattle/type-system.md#3-invariants-models-and-twins) | Invariants and an abstract view per type |
| Ownership checker that emits a checked certificate | [Rattle](../languages/rattle/type-system.md#2-ownership-and-borrows) | Ownership out of the trusted base |
| Structural vs `unique` types, cycle hashing | [Unison](../languages/unison/type-system.md#structural-vs-unique) | Content hashes with opt-in nominality |
| Row-polymorphic anonymous records, type-changing update | [Unison](../languages/unison/type-system.md#3-anonymous-records-with-rows-20) | Rows for records |
| Ability row per arrow, `{g}` | [Unison](../languages/unison/type-system.md#ability-rows-on-arrows) | One `map` for pure and effectful code |
| Indexed abilities | [Unison](../languages/unison/type-system.md#indexed-abilities-15) | Handlers that omit impossible operations |
| Literal types, `as const`, `satisfies`, `const` params | [TS](../languages/typescript-effect/type-system.md#unions-and-literal-types) | Literal-heavy APIs (props, routes, IAM actions) |
| Flow narrowing incl. aliased conditions, inferred predicates | [TS](../languages/typescript-effect/type-system.md#control-flow-narrowing) | TS-grade ergonomics, if tags are canonical |
| `Effect<A, E, R>` channel algebra; `R` as upper bound | [effect](../languages/typescript-effect/type-system.md#errors-and-requirements-are-unions) | Union on sequencing, subtraction on handling |
| `Type`/`Encoded` views with directional services | [effect Schema](../languages/typescript-effect/type-system.md#schema-type-encoded-and-directional-services) | Codecs as two views of one declaration |
| Hard vs soft unions, `transparent` | [Scala 3](../languages/scala3/type-system.md#how-unions-are-inferred-and-widened) | Control over what inference widens to |
| Named tuples | [Scala 3](../languages/scala3/type-system.md#named-tuples) | Typed, computed records |
| `erased` evidence | [Scala 3](../languages/scala3/type-system.md#erased-definitions) | Proof irrelevance at small scale |
| Capture sets, `.rd`, separation, `consume`, `fresh` | [Scala 3](../languages/scala3/type-system.md#capture-checking-and-ownership) | Capabilities and aliasing in one type form |
| `Matchable` | [Scala 3](../languages/scala3/type-system.md#null-safety-and-matchable) | Matches that can't see through abstraction |
| `TypeIs` semantics (`A ∧ R`, `A ∧ ¬R`, invariant `R`) | [Python](../languages/python/type-system.md#7-narrowing) | User predicates, if their bodies are checked |
| `TypedDict` closed / `extra_items`, read-only covariance | [Python](../languages/python/type-system.md#typeddict-records-with-literal-keys) | Closed vs open records made explicit |
| Gradual vocabulary (materialization, consistency) | [Python](../languages/python/type-system.md#types-as-sets-any-outside-the-order) | Words for values crossing an `extern` boundary |
| Pyrefly `IntVar` and shape DSL; jaxtyping grammar | [Python](../languages/python/type-system.md#pyrefly-tensor-shapes) | Index terms for dataframes and tensors |
| Exact cross-type numeric hash | [Python](../languages/python/type-system.md#numbers) | Equal numbers hash equal |
| `union` of existing types vs `closed` hierarchies | [C#](../languages/csharp/type-system.md#52-union-declarations-c-15) | A checklist for unions vs sums |
| Units of measure, normalized and erased | [F#](../languages/csharp/type-system.md#71-f-units-of-measure) | A canonical form for dimensions |
| Active patterns | [F#](../languages/csharp/type-system.md#62-f-active-patterns) | Views over a value inside `match` |
| Type-provider static parameters | [F#](../languages/csharp/type-system.md#7-literal-types-absent) | Types computed from a literal |
| Arbitrary-width ints, `comptime_int` coercion only if it fits | [Zig](../languages/zig/type-system.md#integers-floats-comptime_int) | Fixed widths as a family, not a fixed list |
| Exhaustive `switch` breaking on new variants | [Zig](../languages/zig/type-system.md#structs-enums-tagged-unions) | Callers forced to update |
| Phase on every function, method, field and class type | [Wing](../languages/wing/type-system.md#7-phase-is-part-of-the-type) | Deploy-only and runtime-only APIs rejected in the wrong stage |
| Immutable by default, `let var` and `Mut*` to opt out; captured `Mut*` typed immutable in the later stage | [Wing](../languages/wing/type-system.md#5-immutability-by-default) | Mutation costs a word; no silently diverging copies across stages |
| Struct → JSON schema derived by the compiler (`fromJson`, `tryFromJson`, `schema()`) | [Wing](../languages/wing/metaprogramming.md#2-derived-structural-types-struct--json-schema) | A validated decode per record type with no user code |
| Coherent traits with an orphan rule | [Rust](../languages/rust/type-system.md#coherence-and-the-orphan-rule) | Predictable dispatch; cost: newtype boilerplate, the "serde problem" |
| Never type `!` in exhaustiveness (`Result<T, !>`) | [Rust](../languages/rust/type-system.md#the-never-type) | Empty types that make patterns irrefutable; cost: 10 years of fallback changes |
| Editions: per-package front-end versions that link together | [Rust](../languages/rust/type-system.md#editions) | Syntax evolution without breaking dependencies; only front-end changes |
| Opaque `some P` vs explicit existential `any P` | [Swift](../languages/swift/type-system.md#6-opaque-some-and-existential-any) | Hide large generic types (typed JSX trees) without boxing; cost: errors mention `some View` |
| Literal protocols and typed string interpolation | [Swift](../languages/swift/type-system.md#literal-protocols) | Domain types written as literals (paths, URLs, SQL); cost: literal never in the type, solver time |
| Key paths as typed first-class property references | [Swift](../languages/swift/type-system.md#8-key-paths-typed-first-class-property-references) | `keyof T`/`T[K]` for one property; cost: no enumeration, no mapped types |
| `~Copyable` typestate; suppressible defaults (`~Copyable`, `~Escapable`) | [Swift](../languages/swift/type-system.md#10-dependent-and-refinement-types-absent) | Protocol states checked; ordinary code unannotated; cost: auditing generic APIs |
| Four parameter conventions + projections (`subscript … yield`) | [Hylo](../languages/hylo/type-system.md#ownership-and-linearity-in-the-types) | Borrows without lifetime syntax; lenses over records, columns, DOM subtrees; cost: coroutine compilation |
| Must-consume by omitting `Deinitializable` | [Hylo](../languages/hylo/type-system.md#ownership-and-linearity-in-the-types) | Linear capabilities with no new keyword; cost: generic code constrains drops |
| Traits as givens, smallest derivation, local conformances | [Hylo](../languages/hylo/type-system.md#traits-are-implicit-parameters-givens) | A model for scoped service selection (Layers); cost: incoherence, generic types can't carry constraints |
| Method bundles (one name, convention variants chosen per call site) | [Hylo](../languages/hylo/type-system.md#bundles-and-overloading) | One API instead of `get`/`get_mut`/`into_*` triples |
| Ownership as a generic parameter; region parameters; `pure` freezing all pre-existing data | [Vale](../languages/vale/type-system.md#8-regions-as-type-parameters) | One function for `T` and `&T`; cost: prototype only, functions compiled twice |
| Paths in reference types, mutation sets on functions | [Valen](../languages/vale/successor.md#valens-version-paths) | Many mutable aliases checked at compile time; cost: unformalized, no closures |
| Effect rows on every arrow; `total`/`div`/`exn`; generalise only total bindings | [Koka](../languages/koka/type-system.md#1-functions-carry-their-effect) | Purity and partiality visible in every type |
| Qualified names + implicit parameters instead of type classes | [Koka](../languages/koka/type-system.md#6-overloading-without-type-classes) | "Fully qualified program = untyped semantics"; cost: explicit `?show` everywhere, undecidable in general |
| `co type` / `div type` on the declaration | [Koka](../languages/koka/type-system.md#inductive-co-inductive-divergent) | Termination checking sound by construction |
| Typed constructor contexts `cctx<a,b>` | [Koka](../languages/koka/type-system.md#first-class-constructor-contexts) | A purely functional hole; cost: needs RC or linearity to be fast |
| Modes beside types (locality, uniqueness, linearity, portability, contention, …), legacy defaults | [OxCaml](../languages/oxcaml/modes.md#the-axes) | Ownership and data-race freedom without new types; cost: nine axes, Alpha polymorphism |
| Kinds that carry layout and mode crossing (`immutable_data`, `with 'a`) | [OxCaml](../languages/oxcaml/modes.md#kinds) | Unboxed generic code; container kinds follow element kinds; cost: layout polymorphism Alpha |
| Separate decidable index language, singleton types, erased proofs left of `\|` | [ATS](../languages/ats/type-system.md#statics-and-dynamics) | Dependent and linear types in a native, GC-free language; cost: relational encodings, opaque errors |
| Termination metrics `.<m,n>.` checked by the solver | [ATS](../languages/ats/type-system.md#termination-metrics) | Loops turned into type errors ("dependent types for debugging") |
| Two-layer checking: ML types first, dependent checking optional | [ATS3](../languages/ats/type-system.md#ats3-changes-to-the-type-system) | A gradual path from TypeScript-like code to verified code; not implemented yet |
| Four abilities on types (`copy`/`drop`/`store`/`key`), linear by default, module-private pack/unpack | [Move](../languages/move/type-system.md#abilities-the-substructural-core) | Conservation laws per type; capabilities, witnesses, hot potatoes; `store`/`key` as a "durable" marker |
| `phantom` type parameters that don't limit abilities | [Move](../languages/move/type-system.md#phantom-type-parameters) | `Coin<USD>` vs `Coin<EUR>` with no runtime cost |
| Type checking repeated on the shipped bytecode | [Move](../languages/move/assessment.md#the-verifier-not-the-compiler-is-the-safety-boundary) | Compiler out of the TCB; re-verify closures shipped across stages |
| Range, modular, fixed and decimal numeric types; predicates and invariants proved or executed | [SPARK](../languages/spark/type-system.md#2-numbers) | Exact numbers and refinements that degrade to run-time checks with the same text |
| Boundary-scoped type invariants | [SPARK](../languages/spark/type-system.md#6-dependent-and-refinement-types-what-exists-instead) | Aggregates may break an invariant inside their module only |
| LSP checked by proof on class-wide contracts | [SPARK](../languages/spark/type-system.md#tagged-types-and-liskov-substitution) | Layers implementing a service tag could be checked against its contract (analysis) |
| Value vs block types, second-class blocks, boxes with capture sets | [Effekt](../languages/effekt/type-system.md#5-functions-blocks-and-boxed-types) | Effect polymorphism without variables; capture sets as the statement of what a shipped closure holds |
| Capture sets that mention block parameters | [Effekt](../languages/effekt/type-system.md#8-dependent-and-refinement-types) | A small, decidable dependency |
| Quantities `0`/`1`/ω on every binder, types checked at 0 | [Idris 2](../languages/idris2/type-system.md#2-quantities-0-1-and-unrestricted-on-every-binder) | Erasure stated and checked in signatures, linearity from the same rule; cost: no quantity polymorphism, linear is not unique |
| Relevance, not "being a type", decides what exists at run time | [Idris 2](../languages/idris2/type-system.md#relevant-types-and-parametricity) | Runtime type inspection where a type argument is kept at ω, erased indices everywhere else |
| Hole contexts that print quantities | [Idris 2](../languages/idris2/type-system.md#quantity-1-linearity) | A linearity error shown before it is made (`0 x : a` after consumption) |
| Literal types without a literal-type feature: `fromString`/`fromInteger` demanding an `auto` proof | [Idris 2](../languages/idris2/type-system.md#4-literals-and-overloading), [Agda](../languages/agda/type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types) | `"GET"` checked at compile time; cost: errors read as failed proof search |
| Mapped and template-literal types as ordinary functions over a schema value (codes + interpretation) | [Idris 2](../languages/idris2/metaprogramming.md#mapped-types-as-functions-on-schemas), [Agda](../languages/agda/metaprogramming.md#2-generic-programming-with-codes) | `Partial`, `Pick`, typed dataframe rows, provable lemmas about them; cost: a bridge from declarations to schemas needs reflection |
| Modalities on binders under one algebra (relevance, quantity, polarity, cohesion) | [Agda](../languages/agda/type-system.md#10-other-modalities-the-type-theory-as-a-toolbox) | Erasure now, linearity later, on one mechanism; cost: each modality needs its own soundness story |
| Higher inductive types for quotients | [Cubical Agda](../languages/agda/type-system.md#higher-inductive-types-and-quotients) | `Set`/`Map` as quotients that compute; cost: boundary cases in every function, slow normalisation |
| User rewrite rules behind a confluence check | [Agda](../languages/agda/type-system.md#rewrite-rules---rewriting), Rocq rewrite rules | `n + 0 ↦ n` definitional; cost: outside the safe fragment |
| Elimination restriction as the erasure rule (`Prop` vs `Type`) | [Rocq](../languages/rocq/type-system.md#elimination-restrictions-are-the-erasure-rule) | Proofs vanish by a typing rule; cost: `sig`/`ex` duplicated families |
| Sort polymorphism (one definition for `Prop`, `SProp`, `Type`) | [Rocq](../languages/rocq/type-system.md#sort-polymorphism-819) | Fewer `P`-prefixed duplicates; cost: elimination constraints between sort variables |
| Equality reflection | [F*](../languages/fstar/type-system.md#equality-reflection-makes-checking-undecidable) | No casts on index arithmetic; cost: undecidable checking, restricted funext |
| Specifications as plain types: `requires` an implicit `squash` binder, `ensures` a result refinement | [F*](../languages/fstar/type-system.md#specifications-are-a-binder-and-a-refinement) | One representation for specs; F* removed WP indices for it in 2026 |
| Effect labels for erasure (`GTot`), nondeterminism (`Nd`) and partial correctness (`Div`) | [F*](../languages/fstar/type-system.md#4-computation-types) | Termination, erasure and determinism as separate axes; cost: no effect polymorphism |
| Subset types with witnesses; newtypes as machine integers; arrows `~>`/`-->`/`->` as subset types | [Dafny](../languages/dafny/type-system.md#5-subset-types-the-refinement-types) | Readable refinements with emptiness explicit; cost: membership is a verifier fact, not a type fact |
| Type characteristics (`(==)`, `(0)`, `(!new)`) instead of type classes for built-in capabilities | [Dafny](../languages/dafny/type-system.md#9-generics-and-type-characteristics) | Lightweight constraints; cost: one-off sigils |
| Singleton `True`/`False`, capabilities from `has`, one check per environment | [Cedar](../languages/cedar/type-system.md#7-the-validators-type-system) | Precise policy types without unions or refinements; the shape an IAM policy fragment could be checked in |
| A type checker whose soundness theorem names the surviving errors | [Cedar](../languages/cedar/type-system.md#what-validation-guarantees-the-soundness-theorem) | Users know exactly what can still fail; cost: a mechanized semantics |
| Rows indexed by resources compiled to a policy template and linked at deploy | [Cedar policies-as-types](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time) | IAM from types with deploy-time ARNs (the page's analysis); cost: a trusted operation → action table |
| Modes checked by an inferred `Read`/`Update` effect system | [Quint](../languages/tla/type-system.md#quint-modes-are-an-effect-system) | Pure, state-reading, nondeterministic and temporal code kept apart for the verifier; cost: separate from types |
| Structural records with explicit row variables | [Quint](../languages/tla/type-system.md#records-with-rows) | "At least these fields" typing for message sets |
| References typed by the events they may send | [P](../languages/p/type-system.md#machine-references-interfaces-and-permissions) | A capability discipline in the type of a reference; widening rejected at compile time |
| Promoted data, type-level `Symbol`s, type families, `TypeError` messages | [Haskell](../languages/haskell/metaprogramming.md#1-type-level-programming) | Typed routes (Servant) and custom errors; cost: a second language at the type level |
| Zero-cost newtypes with `Coercible` and roles | [Haskell](../languages/haskell/type-system.md#4-newtypes-coercible-and-roles) | Nominal wrappers coerced in bulk safely |
| Multiplicity on arrows so existing data types work in linear code | [Haskell](../languages/haskell/type-system.md#6-linear-types) | Backward compatibility; cost: polymorphism "really unreliable" |
| Refinements as a separable plugin with liquid inference, reflection and PLE | [Liquid Haskell](../languages/haskell/liquid-haskell.md#5-refinement-reflection-and-ple-haskell-as-a-theorem-prover) | SMT refinements without quantified axioms or fuel; cost: the plugin lags the host |
| Occurrence typing with declared and one-sided propositions | [Typed Racket](../languages/racket/type-system.md#42-occurrence-typing) | TS-style narrowing with checked guards |
| Blame at every trust boundary; Deep/Shallow/Optional enforcement per module | [Racket](../languages/racket/type-system.md#6-typeduntyped-boundaries-deep-shallow-optional) | A sound `extern`/FFI/JS boundary with a choice of cost |
| Dependent contracts as the run-time fallback for undischarged refinements | [Racket](../languages/racket/type-system.md#33-dependent-contracts) | Same predicate, checked late, with blame; cost: checks on every call |
| Names as a kind, rows as a kind; `$`, `++`, `map` with fusion and distributivity in definitional equality; disjointness proved automatically | [Ur/Web](../languages/urweb/metaprogramming.md#1-type-level-computation) | `Partial`-like and generic code with no proof terms and no caller annotations; cost: only uniform maps, no name inspection |
| Folders: a field order as an inferred value, separate from unordered records | [Ur/Web](../languages/urweb/metaprogramming.md#3-folders-the-witness-of-field-order) | Sound unordered records with ordered iteration (forms, SQL, JSON); cost: one more argument per generic signature |
| Reverse-engineering unification (`map f α ≡ known` solved for `α`) | [Ur/Web](../languages/urweb/type-system.md#11-inference-what-it-does-and-where-it-stops) | Callers pass values and the row is recovered; cost: heuristic, errors mention `map` and unification variables |
| Closed classes by hiding the constructor; explicit dictionaries as proofs of membership | [Ur/Web](../languages/urweb/type-system.md#4-type-classes) | Typing rules of an embedded language (SQL) as class predicates; cost: unbounded search |
| A small fixed set of compiler-solved row relations (`Cons`, `Lacks`, `Union`, `Nub`, `RowToList`) with fundeps in every useful direction | [PureScript](../languages/purescript/type-system.md#65-compiler-solved-row-constraints) | The relations users need for mapped types, known from use; cost: results only through constraints |
| One row kind for records, open variants, effect sets and component slots | [PureScript](../languages/purescript/type-system.md#64-rows-of-other-kinds-variant-run-slots), [Links](../languages/links/type-system.md#4-rows-records-variants-and-effects-share-one-mechanism) | One inference story for four features; cost: each inherits rows' limits and error messages |
| Inspectable type-level strings (`Symbol.Cons`, `Append`) | [PureScript](../languages/purescript/metaprogramming.md#14-type-level-strings-symbol-and-its-primitives) | Typed routes and templates parsed in the checker; cost: one instance resolution per character |
| Instance chains with apartness instead of overlapping instances | [PureScript](../languages/purescript/type-system.md#72-instance-chains-instead-of-overlapping-instances) | An ordered type-level `match`; cost: "partially overlaps" dead ends on unknown variables |
| Presence and absence of labels in rows (`l:A`, `l-`, `l{p}`) | [Links](../languages/links/type-system.md#4-rows-records-variants-and-effects-share-one-mechanism) | "This callback must not do X" and "this case is already handled" as types |
| Subkinds as lightweight constraints (`Base`, `Session`, `Lin`) | [Links](../languages/links/type-system.md#8-kinds-and-subkinding) | Flat query results, session-only variables and linearity under HM; cost: no user-defined subkinds |
| Set-theoretic types with semantic subtyping, written with the language's own `or`/`and`/`not` | [Elixir](../languages/elixir/type-system.md#8-the-type-language-in-detail) | Exact union and intersection laws, narrowing by negation; cost: an expensive decision procedure |
| Strong arrows: sound erasure with no inserted checks; `dynamic()` as a bounded range | [Elixir](../languages/elixir/type-system.md#strong-arrows-and-safe-erasure) | A gradual path from untyped code with no unsoundness; cost: depends on run-time checks the target makes (fewer on JavaScript) |
| Map types with required, `if_set`, `not_set` keys and domain keys | [Elixir](../languages/elixir/type-system.md#maps-records-and-dictionaries-in-one-type) | Records and dictionaries in one type; `Omit` results as types |
| Types, constraints and values in one lattice with `&` as meet | [CUE](../languages/cue/type-system.md#1-one-lattice-for-types-constraints-and-values) | Literal, refinement, record and union types as one concept; cost: no static phase |
| Regular / required / optional fields ordered `{a: x} ⊑ {a!: x} ⊑ {a?: x}` | [CUE](../languages/cue/type-system.md#regular-optional-and-required-fields) | "Must be supplied by someone" for props filled by bindings (the CUE page's analysis) |
| Recursive data only under a disjunction | [CUE](../languages/cue/type-system.md#structural-cycles-and-recursive-types) | Finite data with no positivity checker; cost: no recursive functions |
| Effects as set formulas with exclusion and upper bounds | [Flix](../languages/flix/effects.md#4-effect-polymorphism-exclusion-and-sub-effecting) | Least-privilege bounds on callbacks (`{(StdOut + StdErr) - ef}`); cost: NP-hard unification |
| Effect signatures as a dependency security boundary, with an effect lock file | [Flix](../languages/flix/assessment.md#4-effects-as-a-supply-chain-boundary) | A model for a deploy-time permission diff (Flix's own question); cost: only for code that cannot reach the host |
| One Boolean algebra for effects, regions, variant cases and phantom flags | [Flix](../languages/flix/type-system.md#7-type-level-computation-boolean-formulas) | Restrictable variants and typestate flags with complete inference; cost: weaker than dependent types |
| Values as type parameters (`Val{x}`, `NamedTuple{names}`) and singleton `Type{T}` | [Julia](../languages/julia/type-system.md#4-unions-singletons-and-literal-types) | Literals and schemas reach dispatch and code generation; cost: checked at run time, one specialization per value |
| Types as values of the meta-language, generics as memoized functions | [Terra](../languages/terra/metaprogramming.md#4-types-are-lua-values) | Types computed from data at compile time; cost: generators unchecked |
| Dependencies carried by string values (string context) | [Nix](../languages/nix/type-system.md#strings-carry-dependencies-string-context) | A value says which deploy-time artefacts it mentions; a typed version would put that in types |
| Option types as merge rules; configuration as the fixed point of typed partial definitions | [Nix modules](../languages/nix/modules.md#3-option-types-are-runtime-merge-rules) | Many modules define one option without glue; cost: checks at evaluation, `mkIf` laziness traps |

---

## Input contradictions and terminology drift

| Where | Note |
| --- | --- |
| "Linear" | Exactly once in Rattle, Vine and [concepts.md §6](../concepts.md#6-affine-and-linear-values); Ship's "linearity" axis is about how often a closure may run (`@ once`); Scala's page calls `consume` "linear" though it reads as "unusable after the call" |
| Rattle "dependently-typed" | The README says so; the page shows its program types are Rust's and dependency lives in AnTT clauses |
| Blood `affine` | The memory page (rule 12) quotes a diagnostic offering an `affine` modifier ("expected modifier `copy`, `linear`, or `affine`", zero uses); the type-system page's keyword list omits it ([blood/memory](../languages/blood/memory.md#the-model-as-best-we-can-reconstruct-it)) |
| Blood check elision | The memory page (§14) still labels check elision Claimed; the type-system page grades refined types and contracts Real and the solver Inferred (medium) ([blood/type-system](../languages/blood/type-system.md#how-checks-are-discharged-inferred)) |
| Lean text, Scala/Ship numbers | Not covered on the type-system pages; cells say so rather than fill in |
| "Phase" | Wing's word for an execution stage (preflight, inflight); Wing's compiler also calls its passes phases (`-- LIFTING PHASE --`), and Lean's `meta` phase and Alchemy's Construction phase use the word for a stage |
| Wing immutability | The 2023 spec's TypeScript equivalents show `Object.freeze`; the emitted code freezes nothing ([immutability](../languages/wing/type-system.md#5-immutability-by-default)) |
| "Linear" (Batch A) | Move's linear (no abilities) also means only the declaring module may destroy the value; Rust's default is affine, not linear; Hylo values are "affine to the user and linear in the IR"; OxCaml's "linearity" axis (`many` < `once`) is about using a value (usually a closure) twice, like Ship's; Swift's SE-0571 `@once` closures are called "linear" |
| "Dependent types" (Batch A) | ATS calls its indexed types dependent; its own page says they are "closer to refinement types … than to Lean's full dependent types". Effekt's paper calls capture sets mentioning a parameter "a limited form of term dependent types". Hylo's generics document calls an associated type of a witness "a dependent type". The matrix uses the narrower reading |
| "`shared`" | OxCaml: a contention mode (read-only access to data others may also only read); Ship: an immutable, cross-domain value placed below `@ global` on the locality axis ([OxCaml vs Ship](../languages/oxcaml/modes.md#where-ship-differs-from-oxcaml)). The §2.8 Ship row's "from OxCaml" holds for the idea, not the lattice |
| Hylo unions | The specification (labelled "quite outdated") still describes union types and a subtyping lattice; `hylo-new` has none ([Hylo unions](../languages/hylo/type-system.md#unions-and-literals)) |
| Vale sealed interfaces | The guide lists `sealed interface` under "Planned Features" while the builtins (`Opt`, `Result`) already use it ([Vale ADTs](../languages/vale/type-system.md#3-algebraic-data-types-interfaces-and-sealed-interfaces)) |
| SPARK exceptions | The SPARK RM's introduction still lists "Raising and handling of exceptions is not currently permitted"; its chapter 11 and the User's Guide allow handlers and `Exceptional_Cases` ([what SPARK removes](../languages/spark/type-system.md#what-spark-removes-from-ada)) |
| SPARK `(sketch)` numerics | The derived, modular, fixed, decimal and enumeration-predicate snippets on SPARK's page are written from general knowledge of the Ada RM, which timed out on 2026-12-20; unverified against the 2022 text (kept as sketches in §2.2) |
| "Linear" (Batch B) | Idris 2's quantity `1` promises future single use, not past uniqueness ("no requirement that it has not been shared in the past"); Haskell's linearity is a property of the function ("if its result is consumed exactly once"), not of the value; Agda's internal `Quantity1` comment reads "Linear use … could be updated destructively", which is uniqueness, not linearity; Quint's "assigned exactly once per step" is about actions |
| "Dependent" (Batch B) | Haskell's `RequiredTypeArguments` is "visible dependent quantification" yet "does not add dependent functions"; Racket's `->i` "dependent contracts" are run-time checks; Typed Racket's "dependent function types" are experimental and limited to linear integer arithmetic; Liquid Haskell's "dependent pair" desugars to an abstract refinement. The matrix's Dependent column keeps the narrower reading (types computed from term values) |
| `Prop` | Lean: impredicative and definitionally proof-irrelevant; Rocq: impredicative, *not* definitionally irrelevant (only `SProp` is); Agda: predicative, optional (`--prop`), definitionally irrelevant; F*: `prop` is an impredicative universe of SMT-provable facts. [concepts.md §5](../concepts.md) is corrected by Rocq's memory page on this point: impredicative `Prop` is safe because of the elimination restriction, not because proofs are irrelevant (that correction is aimed at concepts.md, not here) |
| "Mode" | OxCaml and Ship: an axis beside the type (locality, uniqueness, linearity); Quint: a qualifier on a definition (`pure def`, `action`, `temporal`) checked by an effect system, the refinement of TLA+'s *levels*. Racket's *phases* and Haskell's Template Haskell *levels* are stages, closer to Wing's "phase" |
| "Refinement" vs "subset type" | Dafny calls its refinement types "subset types" and its distinct ones "newtypes"; Lean calls `{x // p x}` a subtype; Rocq's `sig` is written `{x : A \| P x}`; F*'s is `x:t{p}`. Same idea, different proof regimes (§2.7) |
| F* book vs system | The book still describes type-class resolution as a Meta-F* tactic, WP-indexed effects and pre-2026 Pulse; resolution has been native since Nov 2026 and WP indices were removed in Aug 2026 ([F* overview](../languages/fstar/assessment.md#limitations-and-known-holes)). This page follows the system |
| Agda `--exact-split` | The manual's function-definitions page and its option reference disagree on whether exact-split is the default (the 2.7 plan to make it default was withdrawn) ([clauses](../languages/agda/type-system.md#clauses-that-do-not-hold-definitionally)) |
| P `+` error text | The 3.1.0 message says `+` "requires both operands to be int or both float", but the checker also accepts `string + string` ([P numbers](../languages/p/type-system.md#numbers-and-text)) |
| Liquid Haskell vs F*/Dafny on axioms | The PLE paper's claim that quantified axioms are "a bit of a devil's bargain" with matching loops is the authors' position, not a neutral benchmark (the LH page says so); F*'s and Dafny's pages describe fuel, triggers and context pruning as their mitigations |
| Typed Racket as TypeScript's ancestor | "The design TypeScript's narrowing descends from" is the Racket page's claim; the TypeScript page was not checked for a matching citation |
| "Erased" (Batch C) | TypeScript's erasure leaves no run-time information and is unsound; Elixir's "safe erasure" inserts no checks but relies on the BEAM's own run-time tags and checks. Scala's page ("we cannot erase: untagged unions need the canonical runtime tag") and Elixir's are consistent once "erased" means "no inserted casts" (§3) |
| "Row" | Three rules on duplicate labels: PureScript allows them (scoped labels, needed by `purescript-run`); Ur/Web rules them out with disjointness constraints; Links carries "lacks" sets in the kind (Rémy-style). Flix uses rows for records but set formulas, not rows, for effects |
| Row "poisoning" | Flix's purity-reflection paper says row-based effect systems spread one sub-expression's effect onto its siblings; Flix's own page qualifies this as a claim about naive row unification, since Koka instantiates `map`'s effect variable per call ([Flix set formulas](../languages/flix/effects.md#2-effects-are-set-formulas)) |
| "Region" | Flix: a lexical scope that types and confines mutation and frees nothing ("regions are not used for static garbage collection"); Ur/Web: memory freed early for pointer-free sub-computations; [memory-concepts.md §7](../memory-concepts.md) defines a region as freed all at once. Flix's memory page addresses the correction to memory-concepts.md, not here |
| Flix effects, old and new | The 2022 principles paper and older posts use the region itself as the effect (`\ r`) and say reads and writes are not distinguished; since 0.82 (2026-12-17) they are `Read[r]` and `Write[r]` and a region is a type of kind `Region`. Published principles also lag the language (`!` on destructive operations dropped; "no reflection" while `Reflect.*` exists) |
| "Dependent" (Batch C) | Ur/Web's table constraints "may look like dependent typing, but it's just a convenience"; CUE reserves "dependent parameter types" for a future functions design; Nix's page reads `assert` preconditions as refinements; Julia calls value type parameters "value types". The matrix's Dependent column keeps the narrow reading |
| "Linear" (Batch C) | Links: "linearity corresponds to usage, not alias freedom", like Idris 2's quantity `1` |
| PureScript `Int.ToString` | The 0.15 migration guide says there is no type-level `Int`→`Symbol` function; the 0.15.0 changelog and `Environment.hs` list `ToString` (the PureScript page follows the compiler) |
| Elixir's two type notations | Typespecs (checked only by Dialyzer) and set-theoretic types coexist; the typespecs reference says typespecs "may be phased out" and are "not set-theoretic types" |
| Terra papers vs compiler | The 2013/2014 papers describe lazy type checking; since 2016 each function and quote is checked when Lua defines it. This page follows the compiler |
| CUE spec vs implementation | Integer arithmetic rounded beyond 34 digits against the spec until v0.18; `&&`/`\|\|` evaluated both operands against the spec until the `shortcircuit` experiment |

Resolved since, by the 2026-12-20 Blood rewrite:

- **Blood `mut`.** Kit said on 2026-11-09 there was no `mut` keyword; the 0.0.4 guide's first core law is "params borrow; `mut x: T` (not `x: mut T`), `move x: T`".
- **Blood refinements "Claimed".** This page used Kit's `Port` sketch as Blood's only refinement evidence. Std now has ten refined types and ~200 `requires`, so §2.7 uses real code; the sketch's syntax matched what shipped.

Resolved since, by Batch B:

- **F* as "spec layering".** §2.6's options table grouped F* with Verus and Dafny under "Dependency in a separate spec logic … Twins". F*'s memory page names this document and corrects it: specs, programs and lemmas are terms of one dependent type theory. F* now has its own row; Dafny stays (one syntax, but ghost specs in a first-order logic beside compiled code).

Resolved since, by Batch C:

- **CUE's override rule on the Nix page.** [nix/modules.md](../languages/nix/modules.md#comparison)'s comparison table said CUE has "no override: unification is commutative and idempotent (from general knowledge; not checked for this page)". CUE's own pages confirm it: unification is commutative, associative and idempotent, and defaults are the only override-like mechanism, cancelling rather than winning when they conflict ([CUE defaults](../languages/cue/type-system.md#defaults-are-a-second-parallel-value)).

Batch A's `memory.md` pages end with "Corrections to other pages"; none of them is aimed at this document (they correct [memory-concepts.md](../memory-concepts.md), [perspectives/memory.md](memory.md) and [perspectives/overview.md](overview.md)). Of Batch B's, only F*'s is aimed at this document (applied above); Idris 2's is aimed at [perspectives/memory.md](memory.md), Rocq's at [concepts.md](../concepts.md) and [memory-concepts.md](../memory-concepts.md), and the rest at memory-concepts.md or other language pages. None of Batch C's is aimed at this document: Ur/Web's are aimed at memory-concepts.md and [design.md §12](../design.md#12-memory-model), Links' at memory-concepts.md and [perspectives/memory.md](memory.md), PureScript's at the TypeScript memory page, Elixir's and Flix's at memory-concepts.md, Julia's at Terra's staging page, and Terra, Nix and CUE list none.

---

## Sources

Every language page read for this perspective, with the sections used:

- TypeScript + effect: [type-system](../languages/typescript-effect/type-system.md) ([values](../languages/typescript-effect/type-system.md#values-and-data), [numbers](../languages/typescript-effect/type-system.md#numbers-and-text), [literal types](../languages/typescript-effect/type-system.md#literal-types), [narrowing](../languages/typescript-effect/type-system.md#control-flow-narrowing), [dependent](../languages/typescript-effect/type-system.md#dependent-and-refinement-types), [ownership](../languages/typescript-effect/type-system.md#ownership-and-linearity), [soundness](../languages/typescript-effect/type-system.md#soundness-and-holes), [effect layer](../languages/typescript-effect/type-system.md#effects-type-level-layer), [brands](../languages/typescript-effect/type-system.md#brands), [Equal/Hash](../languages/typescript-effect/type-system.md#structural-equality-equal-and-hash)); [overview](../languages/typescript-effect/overview.md)
- Lean 4: [type-system](../languages/lean4/type-system.md) ([inductive types](../languages/lean4/type-system.md#inductive-types), [indexed families](../languages/lean4/type-system.md#indexed-families-vect-and-fin), [subtypes](../languages/lean4/type-system.md#subtypes-are-refinement-types), [universes](../languages/lean4/type-system.md#prop-type-and-universes), [proof irrelevance](../languages/lean4/type-system.md#proof-irrelevance-and-erasure), [quotients](../languages/lean4/type-system.md#quotients), [axioms](../languages/lean4/type-system.md#axioms), [termination](../languages/lean4/type-system.md#3-termination), [coercions](../languages/lean4/type-system.md#coercions), [Decidable](../languages/lean4/type-system.md#decidable)); [overview](../languages/lean4/overview.md)
- Rattle: [type-system](../languages/rattle/type-system.md) ([linear default](../languages/rattle/type-system.md#types-are-linear-unless-they-implement-drop), [obligations](../languages/rattle/type-system.md#operators-are-proof-obligations), [ownership](../languages/rattle/type-system.md#2-ownership-and-borrows), [invariants](../languages/rattle/type-system.md#3-invariants-models-and-twins), [ghost code](../languages/rattle/type-system.md#4-ghost-code), [dependent types](../languages/rattle/type-system.md#5-where-the-dependent-types-are), [constants](../languages/rattle/type-system.md#6-constants-const-generics-and-literal-types)); [overview](../languages/rattle/overview.md)
- Bend 2: [type-system](../languages/bend2/type-system.md) ([kinds](../languages/bend2/type-system.md#1-datatypes-and-kinds), [quantities](../languages/bend2/type-system.md#2-definitions-and-quantities), [affinity](../languages/bend2/type-system.md#4-affinity-closures-templates-what-cannot-be-shared), [literal unions](../languages/bend2/type-system.md#6-literal-unions-and-enumerations), [termination](../languages/bend2/type-system.md#7-termination-and-opt-outs), [numbers](../languages/bend2/type-system.md#8-numbers-and-strings), [BendTT](../languages/bend2/type-system.md#9-bendtt-type--type-consistent-by-affinity)); [overview](../languages/bend2/overview.md)
- Vine: [type-system](../languages/vine/type-system.md) ([primitives](../languages/vine/type-system.md#primitive-types), [composite](../languages/vine/type-system.md#standard-and-composite-types), [Fork and Drop](../languages/vine/type-system.md#fork-and-drop-linearity-as-flexibility), [places](../languages/vine/type-system.md#values-spaces-and-places), [inverse](../languages/vine/type-system.md#4-the-inverse-t), [session types](../languages/vine/type-system.md#session-types-from-inverses-real-example)); [overview](../languages/vine/overview.md)
- Blood (all seven pages read in full after the 2026-12-20 rewrite): [type-system](../languages/blood/type-system.md) ([syntax](../languages/blood/type-system.md#syntax), [keywords](../languages/blood/type-system.md#the-full-keyword-list-verified), [ADTs](../languages/blood/type-system.md#adts-match-is-real), [traits](../languages/blood/type-system.md#methods-declared-as-typename-real), [loop/continue](../languages/blood/type-system.md#loop-with-state-and-continue-real), [generics](../languages/blood/type-system.md#generics-real), [linear](../languages/blood/type-system.md#linear-types-compile-time-must-consume-real), [modes](../languages/blood/type-system.md#parameter-modes-move-mut-plain-real), [refined types](../languages/blood/type-system.md#refined-types-in-std-real), [contracts](../languages/blood/type-system.md#contracts-requires-and-ensures-real), [discharge](../languages/blood/type-system.md#how-checks-are-discharged-inferred)); [memory](../languages/blood/memory.md); [effects](../languages/blood/effects.md) (rows, dispatch, package capabilities); [metaprogramming](../languages/blood/metaprogramming.md) (refinements as data); [tooling](../languages/blood/tooling.md) (lineages); [runtime](../languages/blood/runtime.md); [overview](../languages/blood/overview.md)
- Unison: [type-system](../languages/unison/type-system.md) ([structural vs unique](../languages/unison/type-system.md#structural-vs-unique), [hashing](../languages/unison/type-system.md#what-goes-into-a-hash), [records](../languages/unison/type-system.md#3-anonymous-records-with-rows-20), [GADTs](../languages/unison/type-system.md#4-gadts-15), [abilities](../languages/unison/type-system.md#ability-rows-on-arrows), [missing](../languages/unison/type-system.md#6-what-is-missing)); [overview](../languages/unison/overview.md)
- Ship: [type-system](../languages/ship/type-system.md) ([records](../languages/ship/type-system.md#with-project-sparse), [tags](../languages/ship/type-system.md#polymorphic-tags-open-and-closed-rows), [narrowing](../languages/ship/type-system.md#flow-sensitive-narrowing), [no literal types](../languages/ship/type-system.md#no-string-or-number-literal-types), [mutability](../languages/ship/type-system.md#mutability), [behaviors](../languages/ship/type-system.md#behaviors), [modes](../languages/ship/type-system.md#modes), [ensure](../languages/ship/type-system.md#ensure-invariants), [instance types](../languages/ship/type-system.md#value-dependent-types-instance-types)); [overview](../languages/ship/overview.md)
- Zig: [type-system](../languages/zig/type-system.md) ([integers](../languages/zig/type-system.md#integers-floats-comptime_int), [tagged unions](../languages/zig/type-system.md#structs-enums-tagged-unions), [pointers](../languages/zig/type-system.md#pointers-and-slices), [generics](../languages/zig/type-system.md#generic-data-structures-are-functions-returning-types), [anytype](../languages/zig/type-system.md#anytype-and-its-trade-offs), [safety](../languages/zig/type-system.md#soundness-and-safety-checks)); [overview](../languages/zig/overview.md)
- Scala 3: [type-system](../languages/scala3/type-system.md) ([enums](../languages/scala3/type-system.md#values-and-data-enums-adts-gadts), [literals](../languages/scala3/type-system.md#numbers-text-and-literal-types), [unions](../languages/scala3/type-system.md#unions-and-intersections), [opaque](../languages/scala3/type-system.md#opaque-types), [dependent](../languages/scala3/type-system.md#dependent-and-refinement-types), [erased](../languages/scala3/type-system.md#erased-definitions), [capture checking](../languages/scala3/type-system.md#capture-checking-and-ownership), [soundness](../languages/scala3/type-system.md#soundness)); [overview](../languages/scala3/overview.md)
- Python: [type-system](../languages/python/type-system.md) ([identity](../languages/python/type-system.md#objects-identity-type-value), [numbers](../languages/python/type-system.md#numbers), [text](../languages/python/type-system.md#text-and-bytes), [gradual](../languages/python/type-system.md#types-as-sets-any-outside-the-order), [checkers](../languages/python/type-system.md#four-checkers-one-spec), [Literal](../languages/python/type-system.md#literal), [LiteralString](../languages/python/type-system.md#literalstring), [TypedDict](../languages/python/type-system.md#typeddict-records-with-literal-keys), [narrowing](../languages/python/type-system.md#7-narrowing), [shapes](../languages/python/type-system.md#pyrefly-tensor-shapes), [soundness](../languages/python/type-system.md#9-soundness-holes)); [overview](../languages/python/overview.md)
- C# / F#: [type-system](../languages/csharp/type-system.md) ([values](../languages/csharp/type-system.md#11-value-types-and-reference-types), [records](../languages/csharp/type-system.md#14-records), [numbers](../languages/csharp/type-system.md#21-fixed-width-numbers-unchecked-by-default), [text](../languages/csharp/type-system.md#23-text-is-utf-16), [F# inference](../languages/csharp/type-system.md#34-f-inference-generalization-srtp), [closed](../languages/csharp/type-system.md#51-closed-record-hierarchies-c-15), [union](../languages/csharp/type-system.md#52-union-declarations-c-15), [F# DUs](../languages/csharp/type-system.md#53-f-discriminated-unions), [literals](../languages/csharp/type-system.md#7-literal-types-absent), [units](../languages/csharp/type-system.md#71-f-units-of-measure), [soundness](../languages/csharp/type-system.md#8-soundness-holes)); [overview](../languages/csharp/overview.md)
- Wing: [type-system](../languages/wing/type-system.md) ([primitives](../languages/wing/type-system.md#1-primitives), [containers](../languages/wing/type-system.md#2-containers), [Json](../languages/wing/type-system.md#3-json-and-mutjson), [structs](../languages/wing/type-system.md#4-structs-classes-interfaces-enums), [immutability](../languages/wing/type-system.md#5-immutability-by-default), [optionality](../languages/wing/type-system.md#6-optionality), [phase](../languages/wing/type-system.md#7-phase-is-part-of-the-type), [generics](../languages/wing/type-system.md#8-generics-builtins-only), [inference](../languages/wing/type-system.md#9-inference), [lacks](../languages/wing/type-system.md#11-what-the-type-system-lacks), [soundness](../languages/wing/type-system.md#12-soundness-summary)); [phases](../languages/wing/phases.md) ([phase-independent code](../languages/wing/phases.md#4-phase-independent-code)); [metaprogramming](../languages/wing/metaprogramming.md#2-derived-structural-types-struct--json-schema); [effects](../languages/wing/effects.md#6-permissions-as-an-inferred-effect); [overview](../languages/wing/overview.md)
- Rust: [type-system](../languages/rust/type-system.md) (read in full: [values](../languages/rust/type-system.md#values-and-data), [numbers](../languages/rust/type-system.md#numbers-and-text), [coherence](../languages/rust/type-system.md#coherence-and-the-orphan-rule), [const generics](../languages/rust/type-system.md#const-generics), [never type](../languages/rust/type-system.md#the-never-type), [lifetimes](../languages/rust/type-system.md#lifetimes-as-part-of-types), [what Rust lacks](../languages/rust/type-system.md#what-rust-does-not-have), [ownership](../languages/rust/type-system.md#ownership-and-linearity-in-the-types), [soundness](../languages/rust/type-system.md#soundness-and-known-holes), [editions](../languages/rust/type-system.md#editions)); [overview](../languages/rust/overview.md); memory (corrections section)
- Swift: [type-system](../languages/swift/type-system.md) (read in full: [values](../languages/swift/type-system.md#1-values-and-data), [numbers](../languages/swift/type-system.md#2-numbers-and-text), [literal protocols](../languages/swift/type-system.md#literal-protocols), [`some`/`any`](../languages/swift/type-system.md#6-opaque-some-and-existential-any), [integer generics](../languages/swift/type-system.md#7-value-integer-generic-parameters), [key paths](../languages/swift/type-system.md#8-key-paths-typed-first-class-property-references), [refinements absent](../languages/swift/type-system.md#10-dependent-and-refinement-types-absent), [function types](../languages/swift/type-system.md#11-ownership-and-isolation-in-the-types), [soundness](../languages/swift/type-system.md#12-soundness-and-known-holes)); [overview](../languages/swift/overview.md); memory (corrections section)
- Hylo: [type-system](../languages/hylo/type-system.md) (read in full: [values](../languages/hylo/type-system.md#values-and-data), [unions](../languages/hylo/type-system.md#unions-and-literals), [givens](../languages/hylo/type-system.md#traits-are-implicit-parameters-givens), [value parameters](../languages/hylo/type-system.md#value-parameters), [bundles](../languages/hylo/type-system.md#bundles-and-overloading), [ownership](../languages/hylo/type-system.md#ownership-and-linearity-in-the-types), [soundness](../languages/hylo/type-system.md#soundness-and-known-holes)); [overview](../languages/hylo/overview.md) (status labels); memory (corrections section)
- Vale: [type-system](../languages/vale/type-system.md) (read in full: [ADTs](../languages/vale/type-system.md#3-algebraic-data-types-interfaces-and-sealed-interfaces), [generics](../languages/vale/type-system.md#5-generics-concept-functions-and-const-generics), [ownership](../languages/vale/type-system.md#7-ownership-kinds-in-types), [regions](../languages/vale/type-system.md#8-regions-as-type-parameters), [Valen paths](../languages/vale/type-system.md#10-valen-paths-in-reference-types)); [successor](../languages/vale/successor.md) (read in full); [overview](../languages/vale/overview.md); memory (corrections section)
- Koka: [type-system](../languages/koka/type-system.md) (read in full: [effects in arrows](../languages/koka/type-system.md#1-functions-carry-their-effect), [data](../languages/koka/type-system.md#2-values-and-data), [numbers](../languages/koka/type-system.md#3-numbers-and-text), [inference](../languages/koka/type-system.md#4-inference), [overloading](../languages/koka/type-system.md#6-overloading-without-type-classes), [divergence](../languages/koka/type-system.md#8-divergence-in-the-types), [soundness](../languages/koka/type-system.md#12-soundness-and-known-holes)); [overview](../languages/koka/overview.md); memory (corrections section)
- OxCaml: [type-system](../languages/oxcaml/type-system.md) (read in full: [polymorphic variants](../languages/oxcaml/type-system.md#unions-and-literals-polymorphic-variants-ocaml-5), [modules](../languages/oxcaml/type-system.md#modules-functors-first-class-modules-ocaml-5), [kinds](../languages/oxcaml/type-system.md#kinds-and-layouts-oxcaml), [soundness](../languages/oxcaml/type-system.md#soundness-and-known-holes)); [modes](../languages/oxcaml/modes.md) (read in full); [overview](../languages/oxcaml/overview.md) (stability classification); memory (corrections section)
- ATS: [type-system](../languages/ats/type-system.md) (read in full: [statics](../languages/ats/type-system.md#statics-and-dynamics), [sorts](../languages/ats/type-system.md#sorts), [constraint solving](../languages/ats/type-system.md#constraint-solving), [dependent](../languages/ats/type-system.md#dependent-and-refinement-types), [erasure](../languages/ats/type-system.md#proof-functions-and-erasure), [termination](../languages/ats/type-system.md#termination-metrics), [linearity](../languages/ats/type-system.md#ownership-and-linearity-in-the-types), [soundness](../languages/ats/type-system.md#soundness-and-known-holes), [errors](../languages/ats/type-system.md#error-messages), [ATS3](../languages/ats/type-system.md#ats3-changes-to-the-type-system)); [overview](../languages/ats/overview.md); memory (corrections section)
- Move: [type-system](../languages/move/type-system.md) (read in full: [abilities](../languages/move/type-system.md#abilities-the-substructural-core), [references](../languages/move/type-system.md#values-vs-references), [modules](../languages/move/type-system.md#modules-as-the-authority-over-their-types), [capabilities](../languages/move/type-system.md#capabilities-witnesses-and-hot-potatoes), [function values](../languages/move/type-system.md#function-values-and-dynamic-dispatch), [soundness](../languages/move/type-system.md#soundness-and-known-holes)); [storage](../languages/move/storage.md) (upgrades, what it offers); [overview](../languages/move/overview.md); memory (corrections section)
- SPARK: [type-system](../languages/spark/type-system.md) (read in full: [values](../languages/spark/type-system.md#1-values-and-data), [numbers](../languages/spark/type-system.md#2-numbers), [variant records](../languages/spark/type-system.md#3-algebraic-data-enumerations-variant-records-arrays), [generics and LSP](../languages/spark/type-system.md#5-generics-tagged-types-and-contracts-on-dispatch), [refinements](../languages/spark/type-system.md#6-dependent-and-refinement-types-what-exists-instead), [what SPARK removes](../languages/spark/type-system.md#what-spark-removes-from-ada), [soundness](../languages/spark/type-system.md#soundness-and-known-holes)); [levels](../languages/spark/levels.md) (ladder); [overview](../languages/spark/overview.md); memory (corrections section)
- Effekt: [type-system](../languages/effekt/type-system.md) (read in full: [numbers](../languages/effekt/type-system.md#2-numbers-and-text), [blocks and boxes](../languages/effekt/type-system.md#5-functions-blocks-and-boxed-types), [implicits](../languages/effekt/type-system.md#6-generics-higher-rank-and-no-type-classes), [effect and capture sets](../languages/effekt/type-system.md#7-effect-sets-and-capture-sets), [dependency](../languages/effekt/type-system.md#8-dependent-and-refinement-types), [soundness](../languages/effekt/type-system.md#12-soundness-and-known-holes), [vs TypeScript](../languages/effekt/type-system.md#13-comparison-with-typescript)); [overview](../languages/effekt/overview.md); memory (corrections section)
- Idris 2: [type-system](../languages/idris2/type-system.md) (read in full: [quantities](../languages/idris2/type-system.md#2-quantities-0-1-and-unrestricted-on-every-binder), [erasure](../languages/idris2/type-system.md#quantity-0-erasure), [linearity](../languages/idris2/type-system.md#quantity-1-linearity), [types computed by functions](../languages/idris2/type-system.md#types-computed-by-functions), [`with` and views](../languages/idris2/type-system.md#with-and-views), [totality](../languages/idris2/type-system.md#totality-covering-by-default-total-on-request), [literals](../languages/idris2/type-system.md#4-literals-and-overloading), [interfaces](../languages/idris2/type-system.md#5-interfaces-auto-implicits-and-named-implementations), [universes](../languages/idris2/type-system.md#6-universes-type--type), [soundness](../languages/idris2/type-system.md#7-soundness-and-known-holes)); [metaprogramming §2](../languages/idris2/metaprogramming.md#2-the-typescript-use-cases-written-in-idris-2) (mapped, literal, template-literal, tag-dependent and derived types); [overview](../languages/idris2/overview.md); memory (corrections section)
- Agda: [type-system](../languages/agda/type-system.md) (read in full: [data](../languages/agda/type-system.md#1-values-and-data), [universes](../languages/agda/type-system.md#2-universes-and-sorts), [pattern matching](../languages/agda/type-system.md#3-dependent-pattern-matching), [termination](../languages/agda/type-system.md#4-termination-and-positivity), [instances](../languages/agda/type-system.md#instance-arguments-are-agdas-type-classes), [K](../languages/agda/type-system.md#7-equality-k-and---without-k), [Cubical](../languages/agda/type-system.md#8-cubical-agda), [irrelevance and erasure](../languages/agda/type-system.md#9-irrelevance-prop-and-erasure), [modalities](../languages/agda/type-system.md#10-other-modalities-the-type-theory-as-a-toolbox), [rewriting](../languages/agda/type-system.md#11-rewriting-abstract-and-opaque), [`--safe`](../languages/agda/type-system.md#12-soundness---safe-infective-flags-and-known-holes), [codes](../languages/agda/type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types)); [overview](../languages/agda/overview.md); memory (corrections section)
- Rocq: [type-system](../languages/rocq/type-system.md) (read in full: [inductives](../languages/rocq/type-system.md#2-inductive-and-coinductive-types), [numbers](../languages/rocq/type-system.md#3-numbers-and-text), [dependent matching](../languages/rocq/type-system.md#5-dependent-pattern-matching), [guard condition](../languages/rocq/type-system.md#6-termination-the-guard-condition), [sorts](../languages/rocq/type-system.md#7-sorts-prop-sprop-set-type), [universes](../languages/rocq/type-system.md#8-universes), [classes and canonical structures](../languages/rocq/type-system.md#9-records-type-classes-canonical-structures-coercions), [setoids](../languages/rocq/type-system.md#11-equality-setoids-and-no-quotients), [axioms](../languages/rocq/type-system.md#12-axioms), [soundness](../languages/rocq/type-system.md#14-soundness-and-known-holes)); [overview](../languages/rocq/overview.md); memory (corrections section)
- F*: [type-system](../languages/fstar/type-system.md) (read in full: [refinements](../languages/fstar/type-system.md#2-refinement-types-and-subtyping), [equality reflection](../languages/fstar/type-system.md#equality-reflection-makes-checking-undecidable), [computation types](../languages/fstar/type-system.md#4-computation-types), [termination](../languages/fstar/type-system.md#5-termination), [erasure](../languages/fstar/type-system.md#6-erasure-gtot-erased-and-non-informative-types), [universes](../languages/fstar/type-system.md#universes), [type classes](../languages/fstar/type-system.md#8-type-classes-overloading-and-coercions), [proof instability](../languages/fstar/type-system.md#11-proof-instability), [absences](../languages/fstar/type-system.md#12-unions-literals-linearity-what-f-does-not-have), [soundness record](../languages/fstar/type-system.md#13-soundness-record)); [overview](../languages/fstar/overview.md); memory (corrections section, one aimed at this page)
- Dafny: [type-system](../languages/dafny/type-system.md) (read in full: [values vs references](../languages/dafny/type-system.md#1-values-versus-references), [numbers](../languages/dafny/type-system.md#2-numbers-and-text), [subset types](../languages/dafny/type-system.md#5-subset-types-the-refinement-types), [newtypes](../languages/dafny/type-system.md#6-newtypes), [type characteristics](../languages/dafny/type-system.md#9-generics-and-type-characteristics), [soundness](../languages/dafny/type-system.md#13-soundness-and-known-holes)); [overview](../languages/dafny/overview.md); memory (corrections section)
- Cedar: [type-system](../languages/cedar/type-system.md) (read in full: [values](../languages/cedar/type-system.md#1-values), [validator](../languages/cedar/type-system.md#7-the-validators-type-system), [soundness theorem](../languages/cedar/type-system.md#what-validation-guarantees-the-soundness-theorem), [templates](../languages/cedar/type-system.md#9-templates-and-links)); [policies-as-types](../languages/cedar/policies-as-types.md) (read in full); [overview](../languages/cedar/overview.md); memory (corrections section)
- TLA+ / Quint: [type-system](../languages/tla/type-system.md) (read in full: [values](../languages/tla/type-system.md#values-in-tla-everything-is-a-set), [Snowcat](../languages/tla/type-system.md#apalaches-snowcat-types-in-comments), [Quint types](../languages/tla/type-system.md#quints-types), [modes](../languages/tla/type-system.md#quint-modes-are-an-effect-system), [soundness](../languages/tla/type-system.md#soundness-and-known-holes)); [overview](../languages/tla/overview.md); memory (corrections section)
- P: [type-system](../languages/p/type-system.md) (read in full: [values](../languages/p/type-system.md#values-and-data), [`any`/`data`](../languages/p/type-system.md#the-universal-supertypes-any-and-data), [permissions](../languages/p/type-system.md#machine-references-interfaces-and-permissions), [ownership history](../languages/p/type-system.md#ownership-and-linearity-once-present-now-gone), [soundness](../languages/p/type-system.md#soundness-and-known-holes)); [overview](../languages/p/overview.md); memory (corrections section)
- Haskell: [type-system](../languages/haskell/type-system.md) (read in full: [laziness and ⊥](../languages/haskell/type-system.md#laziness-and-bottom-in-every-type), [type classes](../languages/haskell/type-system.md#2-type-classes), [roles](../languages/haskell/type-system.md#4-newtypes-coercible-and-roles), [inference](../languages/haskell/type-system.md#5-inference-with-extensions), [linear types](../languages/haskell/type-system.md#6-linear-types), [soundness](../languages/haskell/type-system.md#8-soundness-and-known-holes)); [liquid-haskell](../languages/haskell/liquid-haskell.md) (read in full); [metaprogramming §1–3](../languages/haskell/metaprogramming.md#1-type-level-programming) (type-level programming, Dependent Haskell status, records and `Partial`); [overview](../languages/haskell/overview.md); memory (corrections section)
- Racket: [type-system](../languages/racket/type-system.md) (read in full: [contracts](../languages/racket/type-system.md#3-contracts), [occurrence typing](../languages/racket/type-system.md#42-occurrence-typing), [singletons](../languages/racket/type-system.md#44-literal-and-singleton-types), [refinements](../languages/racket/type-system.md#45-refinements-and-dependent-function-types-experimental), [boundaries](../languages/racket/type-system.md#6-typeduntyped-boundaries-deep-shallow-optional), [soundness](../languages/racket/type-system.md#7-soundness-and-known-holes)); [rhombus §6](../languages/racket/rhombus.md#6-static-information); [metaprogramming §9.3](../languages/racket/metaprogramming.md#93-dependent-types-as-macros) (Turnstile+); [overview](../languages/racket/overview.md); memory (corrections section)
- Ur/Web: [type-system](../languages/urweb/type-system.md) (read in full: [kinds](../languages/urweb/type-system.md#1-kinds-constructors-values), [records](../languages/urweb/type-system.md#records-are-structural-and-unordered), [unions and literals](../languages/urweb/type-system.md#6-unions-literals-and-singleton-types), [no dependency](../languages/urweb/type-system.md#7-dependent-and-refinement-types-absent), [effects](../languages/urweb/type-system.md#9-effects-in-the-types), [inference](../languages/urweb/type-system.md#11-inference-what-it-does-and-where-it-stops), [soundness](../languages/urweb/type-system.md#12-soundness-and-known-holes)); [metaprogramming](../languages/urweb/metaprogramming.md) (read in full: laws, disjointness, folders, TypeScript mapped types translated, errors); [typed-web §10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets); [overview](../languages/urweb/overview.md); memory (corrections section)
- Links: [type-system](../languages/links/type-system.md) (read in full: [records](../languages/links/type-system.md#3-records-structural-extensible-undeclared), [rows](../languages/links/type-system.md#4-rows-records-variants-and-effects-share-one-mechanism), [variants](../languages/links/type-system.md#5-polymorphic-variants-and-extensible-cases), [subkinding](../languages/links/type-system.md#8-kinds-and-subkinding), [linearity](../languages/links/type-system.md#9-ownership-and-linearity-in-the-types), [soundness](../languages/links/type-system.md#13-soundness-and-known-holes)); [effects §2–3](../languages/links/effects.md#2-effect-rows-on-arrows); [tiers §2, §4.2](../languages/links/tiers.md#2-location-annotations); [overview](../languages/links/overview.md); memory (corrections section)
- PureScript: [type-system](../languages/purescript/type-system.md) (read in full: [values](../languages/purescript/type-system.md#1-values-and-data), [literals](../languages/purescript/type-system.md#4-unions-and-literals), [rows](../languages/purescript/type-system.md#6-rows), [row constraints](../languages/purescript/type-system.md#65-compiler-solved-row-constraints), [instance chains](../languages/purescript/type-system.md#72-instance-chains-instead-of-overlapping-instances), [roles](../languages/purescript/type-system.md#74-coercible-and-roles), [soundness](../languages/purescript/type-system.md#10-soundness-and-known-holes)); [metaprogramming](../languages/purescript/metaprogramming.md) (read in full: type-level computation, mapped types, costs); [overview](../languages/purescript/overview.md); memory (corrections section)
- Elixir: [type-system](../languages/elixir/type-system.md) (read in full: [gradual typing](../languages/elixir/type-system.md#7-gradual-typing-dynamic-strong-arrows-safe-erasure), [type language](../languages/elixir/type-system.md#8-the-type-language-in-detail), [inference](../languages/elixir/type-system.md#9-inference-and-narrowing-release-by-release), [precision](../languages/elixir/type-system.md#12-precision-evidence), [soundness](../languages/elixir/type-system.md#15-soundness-and-known-holes)); [overview](../languages/elixir/overview.md); memory (corrections section)
- Julia: [type-system](../languages/julia/type-system.md) (read in full: [values](../languages/julia/type-system.md#1-values-and-data), [literals](../languages/julia/type-system.md#4-unions-singletons-and-literal-types), [`UnionAll`](../languages/julia/type-system.md#5-generics-parametric-types-unionall-invariance), [soundness](../languages/julia/type-system.md#11-soundness-and-known-holes)); [metaprogramming](../languages/julia/metaprogramming.md) (generated functions, `NamedTuple` merge); [arrays-and-dataframes §5, §7](../languages/julia/arrays-and-dataframes.md#7-tablesjl-and-dataframesjl); [overview](../languages/julia/overview.md); memory (corrections section)
- Terra: [type-system](../languages/terra/type-system.md) (read in full: [conversions](../languages/terra/type-system.md#implicit-conversions-are-wide), [sums absent](../languages/terra/type-system.md#5-unions-sums-and-literals-absent), [generics in Lua](../languages/terra/type-system.md#7-generics-traits-type-classes-in-lua), [soundness](../languages/terra/type-system.md#10-soundness-and-known-holes)); [metaprogramming §4](../languages/terra/metaprogramming.md#4-types-are-lua-values); [overview](../languages/terra/overview.md); memory (corrections section)
- Nix: [type-system](../languages/nix/type-system.md) (read in full: [string context](../languages/nix/type-system.md#strings-carry-dependencies-string-context), [attribute sets](../languages/nix/type-system.md#3-attribute-sets-records-modules-objects), [equality](../languages/nix/type-system.md#equality-is-partly-by-identity), [typing efforts](../languages/nix/type-system.md#9-typing-efforts)); [modules](../languages/nix/modules.md) (read in full: option types, fixed point, Nickel); [overview](../languages/nix/overview.md); memory (corrections section)
- CUE: [type-system](../languages/cue/type-system.md) (read in full: [lattice](../languages/cue/type-system.md#1-one-lattice-for-types-constraints-and-values), [constraints](../languages/cue/type-system.md#3-constraints-as-values), [literals and defaults](../languages/cue/type-system.md#4-unions-literals-and-defaults), [closedness](../languages/cue/type-system.md#5-structs-fields-closedness-definitions), [functions](../languages/cue/type-system.md#8-no-functions-until-2026-what-replaces-them), [soundness](../languages/cue/type-system.md#12-soundness-and-known-holes), [our goals](../languages/cue/type-system.md#13-our-goals-in-cue)); [metaprogramming](../languages/cue/metaprogramming.md) (comprehensions, `reflect`, scorecard); [overview](../languages/cue/overview.md); memory (corrections section)
- Flix: [type-system](../languages/flix/type-system.md) (read in full: [records](../languages/flix/type-system.md#3-records-and-row-polymorphism), [restrictable variants](../languages/flix/type-system.md#4-unions-literals-and-restrictable-variants), [traits](../languages/flix/type-system.md#5-traits), [Boolean formulas](../languages/flix/type-system.md#7-type-level-computation-boolean-formulas), [soundness](../languages/flix/type-system.md#12-soundness-and-known-holes)); [effects §2–4](../languages/flix/effects.md#2-effects-are-set-formulas); [overview](../languages/flix/overview.md); memory (corrections section)
- Framing: [README](../README.md), [concepts](../concepts.md), [design §1](../design.md#1-requirements)
