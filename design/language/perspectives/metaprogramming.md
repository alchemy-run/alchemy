# Perspective: metaprogramming

Reduce step over the `metaprogramming.md` pages: the original thirteen, Batch A's ten ownership-and-effects languages (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt) and Batch B's ten provers, specification and language-oriented languages (Idris 2, Agda, Rocq, F\*, Dafny, Cedar, TLA+/PlusCal/Quint, P, Haskell, Racket) and Batch C's nine web, staging, infrastructure and data languages (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix): all forty-two folders under [languages/](../languages/). **Nothing here is a design decision.** It lays the languages side by side, axis by axis, against Sam's goal: *"the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types."* Requirements are in [design.md §1](../design.md#1-requirements); the floated ideas this page keeps referring to are [§6.2](../design.md#62-type-level-computation) (type-level computation), [§6.4](../design.md#64-derivation) (derivation), [§8](../design.md#8-stages) (stages, closures, reflection) and [open question 2](../design.md#open-question-2-reflection).

Code is copied from the language pages and keeps their labels: **(sketch)** or *ours* means written for that page and not compiled, **Claimed** means a vendor statement nobody could check (for Blood, Kit Langton's two November sketch images, none of whose type-returning functions shipped), everything else is quoted there from real sources. Blood's pages were rebuilt from the public Blood 0.0.4 compiler, its full standard library source and ~1,400 public `.blood` files, so Blood code here is **Real** unless marked, with **Verified** for what was observed in the artifacts and **Inferred** (with a confidence) for conclusions drawn from them. Batch A pages label snippets **(real)** / **(sketch)** and add their own status labels, kept here: Hylo's **Implemented** / **Implemented (old)** / **Specified** / **Planned**, OxCaml's **[OCaml 5]** / **[OxCaml · Stable / Beta / Alpha]**, and Rust's stable-versus-nightly. No Batch A compiler was run by its page's author. Batch B pages use the same **(real)** / **(sketch)** labels; Racket's **(real)** snippets include the documentation's own recorded output, F\*'s are cited from the repository at tag `v2026.12.20`, Haskell's from the GHC 9.14.2 User's Guide, and no Batch B compiler, prover or checker was run either. Batch C pages use the same **(real)** / **(sketch)** labels; none of their languages was installed or run, and Ur/Web's and Links's real error messages come from mailing lists, issue trackers and compiler source strings, PureScript's from the compiler's golden test outputs.

---

## 1. Framing and matrix

Every language trades the same six things against each other. Languages that compute types well (Lean, Bend, TypeScript, Zig) erase them before run time. Languages that reflect at run time (Python, C#) compute almost nothing about types statically. The ones that reflect code (Unison, F#, Scala staging; with Batch A, OxCaml quotes and Swift's `#Predicate`) do it for closures as data, not for types. Nobody has all six; the cells below are each page's own scorecard.

**The framing after all forty-two.** Still nobody has all six, and no language scores Strong in more than four columns. The two rows with the most Strong grades come from Batch C and get them by giving up a static check: Terra scores Strong in four columns, all "at the meta level", in an untyped Lua generator whose output is checked only per input; CUE scores Strong in three because it has no static phase at all (types are values, never erased). The rows that come closest on each goal, by page grade (analysis):

| Goal | Closest | What it costs them |
| --- | --- | --- |
| Dependent types | Lean, Bend, AnTT; Idris 2, Agda, Rocq, F\* | Types erased (no run-time reflection); mapped types only over codes; derived declarations by elaborator reflection with no law back to the source |
| Mapped types | TypeScript, Zig; Ur/Web (uniform maps, laws built in), PureScript (via classes), Terra (unchecked, at the meta level) | A second type-level language (TypeScript, PureScript), duck-typed comptime (Zig), no key inspection (Ur/Web), results only through constraints (PureScript), no checking (Terra) |
| Runtime type reflection | Python, C#/F#; Haskell (types, with equality proofs); Julia, CUE, Elixir (dynamic) | Little or no static type computation; Haskell's needs `Typeable` and gives no fields |
| Runtime code reflection | Unison (closures), Python, F#; Julia (every stage of the pipeline) | Untyped trees (Python, Julia `Expr`), quoted code only (F#), syntax only as decompiled text (Unison) |
| Literal types | TypeScript, Scala; CUE (every concrete value is a type) | Separate type language (TypeScript, Scala); no static phase (CUE) |
| Derived structural types | TypeScript, Zig, Scala, Vine, Ship; Racket (declarations); PureScript, Terra, CUE (narrow and extend) | The same costs as each row's mapped types |

Batch C also adds a third position to the trade in the first paragraph: languages with **no separate static phase**, where a type is a value of the same evaluation (CUE, Nix, and dynamically Julia and Elixir), so run-time type reflection is free and nothing is checked before evaluation (changed with Batch C: the trade is three-cornered, not two). Blood, which an earlier version of this page grouped with Zig on two sketch images, turned out to compute no types at all: its shipped metaprogramming is derivation, ordinary functions that read a declaration at check time and write code for it, so it now sits at the bottom of every column and contributes to §2.4 and §2.5 instead.

Batch A (the ownership-and-effects languages) leaves the framing intact and sharpens it: none of its ten scores better than Partial in any column, and the ones with something to offer bring it in one column each. OxCaml adds typed, inspectable code values at run time (Beta); Move keeps full type identity at run time and resolves functions by name with a type check (Aptos); Swift turns closures into `Codable` expression trees by macro; Rust derives the most code from types and checks SQL against a live database at build time. Koka, Effekt, Hylo, Vale and SPARK have almost no metaprogramming by design, and record what a language does instead (handlers, editor code actions, compiler-fixed derivations, aspects). ATS has the only dependent types in the batch, and computes nothing with them.

Batch B (provers, specification languages, language-oriented languages) brings the document's primary sources for three of the six columns and changes one sentence of the framing. Idris 2, Agda, Rocq and F\* answer mapped, literal and derived structural types the dependent-types way: a type is the result of an ordinary total function, usually over a *code* (a value describing a schema), and the step from a declared record to its code is elaborator reflection (§2.3, §2.10). Haskell is the other half of the framing: it computes types in a separate type-level language (type families, promoted data, type-level `Symbol`s) **and** reflects types at run time with a `TypeRep a` whose comparison yields an equality proof, so "languages that reflect at run time compute almost nothing about types statically" no longer holds as stated (changed with Haskell; Idris 2 is a second exception, since a type kept at quantity ω can be matched at run time; Batch C adds no third). Racket is the reference for the machinery under all of this (hygiene by sets of scopes, a phase tower with separate instances, `#lang`), and for code with its bindings as a run-time value. Dafny, Cedar, TLA+/Quint and P join Koka and SPARK in having almost no metaprogramming, Cedar for a stated reason: each feature "would enlarge the term language the symbolic compiler must handle".

Batch C (web, staging, infrastructure and data languages) brings the document's primary sources for staging and for the non-dependent route to mapped types. Ur/Web and PureScript compute record types with **rows as a kind**, the first with a type-level `map` whose laws the checker applies so generic code needs no proofs, the second with type-class relations that can also inspect names and strings; between them they translate most of TypeScript's mapped types without conditional-type unsoundness (§2.3). Terra is staging with a separate, dynamically typed meta-language, and its [staging comparison](../languages/terra/staging-compared.md) puts nine systems on six axes (§2.5, §2.9). Julia stages by specialising every function per concrete type tuple, and reflects its whole compiler at run time (§2.5–§2.7). Elixir is the mainstream macro language over a quoted tuple AST, with compile-time-checked web DSLs (§2.8). Links stages database code by an effect instead of a quote (§2.7). Nix and Guix are the build-system answer to a deploy stage: dependencies carried by strings, or by quotes with tracked splices (§2.9). CUE makes types, literals and data one lattice (§2.2, §2.3). Flix replaces macros with a built-in, row-typed Datalog and a compile-time case on effects (§2.4, §2.8). None of the nine has dependent types.

The matrix is split by family; all four tables have the same six columns.

**Original thirteen**

| Language | Dependent types | Mapped types | Runtime type reflection | Runtime code/syntax reflection | Literal types | Derived structural types |
| --- | --- | --- | --- | --- | --- | --- |
| [TypeScript + effect](../languages/typescript-effect/metaprogramming.md#9-scorecard) | None | **Strong** | Partial | Partial | **Strong** | **Strong** |
| [Lean 4](../languages/lean4/metaprogramming.md#8-scorecard) | **Strong** | Partial | None to Partial | Partial | Partial | **Strong** (instances), Partial (types) |
| [Rattle](../languages/rattle/metaprogramming.md#17-scorecard-vs-sams-goals) (source / AnTT) | None / **Strong** | None / Partial | Partial / n/a | None / Partial (static) | None / None | Partial / Partial |
| [Bend 2](../languages/bend2/metaprogramming.md#scorecard-vs-sams-goals) | **Strong** | Partial | None | None | Partial | Partial |
| [Vine](../languages/vine/metaprogramming.md#9-scorecard-vs-sams-goals) | None | Partial | Partial | None | None | **Strong** |
| [Blood](../languages/blood/metaprogramming.md#9-scorecard-vs-sams-goals) | Minimal | None | None | None (check time only) | None | Weak |
| [Unison](../languages/unison/metaprogramming.md#scorecard-vs-sams-goals) | None | None | Partial | **Strong** (code), Partial (syntax) | None | Partial |
| [Ship](../languages/ship/metaprogramming.md#scorecard) | Partial | Partial | None | None (Strong at tooling time) | Partial | **Strong** |
| [Zig](../languages/zig/metaprogramming.md#7-scorecard-vs-sams-goals) | Partial | **Strong** | Partial | None | Partial | **Strong** |
| [Scala 3](../languages/scala3/metaprogramming.md#82-against-sams-goals) | Partial | Partial | Partial | Partial | **Strong** | **Strong** |
| [Python](../languages/python/metaprogramming.md#7-scorecard) | None | None | **Strong** | **Strong** | Partial | Partial |
| [C# / F#](../languages/csharp/metaprogramming.md#8-scorecard-against-sams-goals) | None / None | None / Partial | **Strong** / **Strong** | Partial / **Strong** | None / Partial | Partial / Partial |
| [Wing](../languages/wing/metaprogramming.md#scorecard) | None | None | Partial (preflight only) | None (Wing) / source text (TS front end) | None | Minimal |

**Batch A: ownership and effects** (grades and one-line reasons from each page's scorecard)

| Language | Dependent types | Mapped types | Runtime type reflection | Runtime code/syntax reflection | Literal types | Derived structural types |
| --- | --- | --- | --- | --- | --- | --- |
| [Rust](../languages/rust/metaprogramming.md#scorecard) | Weak: const generics (integers, `bool`, `char`) with no expressions or propositions on stable; `const { assert!() }` per instance | Weak: no type-to-type functions; derives emit new named structs, `frunk` reshapes via HLists | Minimal: `TypeId`, `Any`, `type_name`; `facet`/`bevy_reflect` by derive; `type_info` nightly | None: closures opaque; proc macros see only their item's tokens | None: enums and `Foo<true>` instead | Partial: strong for code from types (serde, sqlx), weak for types from types |
| [Swift](../languages/swift/metaprogramming.md#9-scorecard) | None: integer generic parameters only | None in types; Partial by macro (member/peer macro emits a struct from syntax) | Partial: `Mirror` reads fields and cases; no methods, no construction | Partial (by macro): `#Predicate`/`#Expression` capture a whitelisted subset as `Codable` trees | None: `ExpressibleBy…Literal` types literals by context only | Partial: fixed synthesized conformances (`Codable`, `Hashable`); attached macros, syntax-only |
| [Hylo](../languages/hylo/metaprogramming.md#8-scorecard) | None: integer value parameters (`T[n]`), arithmetic Specified | None: no field iteration or type functions | Minimal: size/alignment from type witnesses (Implemented) | None: no quotation, no code values | None | None (types), Partial (behaviour): copy/move/deinit/equality synthesized |
| [Vale](../languages/vale/metaprogramming.md#9-scorecard) | No (Valen: No) | No | No: vtables only | No | No: const generics take literal values, no singleton types | Partly: `..T` spread over a type list (0.2 only, disabled on main); Valen's `comptime` "might cover it" |
| [Koka](../languages/koka/metaprogramming.md#8-scorecard) | None: phantom indices and rank-2 only | None: record update is a generated copy function | None: types erased; handler tag strings only | None: no quotation, Core unavailable at run time | None | Weak: accessors, testers, copy derived; `show`/`==`/`cmp`/`map` written as source by editor actions |
| [OxCaml](../languages/oxcaml/metaprogramming.md#scorecard) (OCaml 5 / OxCaml) | None / None: GADTs and brands | None / None: ppx can emit a second declaration from syntax | None to Partial / same: `typerep`, sexp grammars as derived values | None / **Partial**: typed quotations are printable, compilable code values (Beta); closures stay opaque | Partial / same: polymorphic variant tags only | Partial / same: ppx derivers from syntax; templates duplicate per mode/kind |
| [ATS](../languages/ats/metaprogramming.md#scorecard) | Partial: indexed types over a fixed decidable domain; no types computed by user functions | None: `#codegen2` generates functions as text | None: full erasure to C | None | Partial: singleton types for int, bool, char, addr | None (types), Weak (functions): `#codegen2` emits printers and tags as text |
| [Move](../languages/move/metaprogramming.md#scorecard-against-the-six-goals) | No: value properties are spec-only | No | Partial: `type_of<T>()` / `type_name<T>()`, identity and name, no structure | Partial (Aptos) / No (Sui): `std::reflect::resolve` by name with a type check; closures stored by name | No | No: a new version of a type is a new declaration |
| [SPARK](../languages/spark/metaprogramming.md#scorecard) | None: discriminants and bounds give value-indexed shapes, no types from values | None | None to Partial: `'Image`, `'Tag`, bounds, sizes; streams excluded | None | None: enumerations and static predicates instead | None: derived types are nominal copies |
| [Effekt](../languages/effekt/metaprogramming.md#scorecard-against-the-six-goals) | Absent: only capture sets mentioning block parameters | Absent | Absent: `genericShow` on JS/Chez only | Absent | Absent | Absent as types; compiler-derived `repr` is a structural *value* description |

**Batch B: provers, specification and language-oriented languages** (grades and one-line reasons from each page's scorecard)

| Language | Dependent types | Mapped types | Runtime type reflection | Runtime code/syntax reflection | Literal types | Derived structural types |
| --- | --- | --- | --- | --- | --- | --- |
| [Idris 2](../languages/idris2/metaprogramming.md#scorecard-the-six-goals) | **Yes, full**: first-class types, indexed families, Π/Σ; but `Type : Type` and open soundness bugs | By encoding: functions over a schema value; no structural records; elaborator scripts can generate the schema | Partial: types passed at quantity ω can be matched at run time; no `typeOf`, no field metadata | No: `TTImp` exists only at compile time unless quoted and stored, or the compiler API is linked | By encoding: `Singleton x`, restricted `fromInteger`/`fromString` with an `auto` proof, enums | Via elaborator reflection: `%runElab` + `declare`; `derive` for a handful of interfaces in `base` |
| [Agda](../languages/agda/metaprogramming.md#9-scorecard) | **Strong**: inductive families, induction-recursion, universes, several equality theories | Partial: total functions over codes (provable), or reflection over records (unprovable); no row types | None: types erased | None (compile time: **Strong**): `Term`, `quoteTerm`, `TC` at check time only | Partial: singletons as Σ-types with `≡`; literal overloading with instance-checked constraints; no string literal types | Partial: library deriving via `unquoteDecl` (agda-prelude); output checked, no deriving framework in core |
| [Rocq](../languages/rocq/metaprogramming.md#15-scorecard) | **Strong**: full CIC, cumulative universes, sort polymorphism | Partial: over codes in Gallina; over declared types only by metaprograms (MetaRocq, Elpi) that generate declarations | None: extraction erases types | None (Partial at compile time): MetaRocq quotes terms into a Gallina datatype | Weak: no literal types; number/string notations are parsing sugar; singletons by `sig` | Partial: `Scheme`, Equations `Derive`, Elpi `derive`, Hierarchy Builder; no `deriving` for user classes |
| [F\*](../languages/fstar/metaprogramming.md#9-scorecard-against-the-six-goals) | **Strong**: types computed by total functions; extensional conversion through SMT | Weak: no rows; data-encoded schemas or splices that generate nominal types (`TypeRepr`) | None: `FStar.Dyn` has a proof-level tag only | None (compile time: **Strong**): `term`, `inspect`/`pack`, splices and typed splices | Weak: singleton refinements (`x:string{x = "GET"}`) decided by SMT | Partial: instances and representation types via splices; no `deriving` |
| [Dafny](../languages/dafny/metaprogramming.md#scorecard-against-the-six-goals) | No: subset types and newtypes refine a fixed base type | No: no type-level functions; smithy-dafny generates types externally | No: internal type descriptors only | No: AST only via C# plugins at build time | No: simulated by subset types `x: int \| x == 3` | No: datatype members derived by the compiler; nothing user-defined |
| [Cedar](../languages/cedar/metaprogramming.md#7-scorecard-against-the-six-goals) | n/a: no functions or type parameters; per-environment typing | n/a: no type-level computation | Partial: `is` tests an entity's type at run time | Outside the language: policies are data to the host (JSON, syntax tree) | Partial: `True`/`False` singletons inside the validator; enumerated entity types | n/a: records are declared |
| [TLA+ / Quint](../languages/tla/metaprogramming.md#scorecard-against-the-six-goals) | No / No: properties are invariants; dependent types appear only on Quint's Lean path | No / No: rows describe "at least these fields" | Partial / Partial: `DOMAIN r`, `fieldNames`; values are self-describing, no types to reflect | No / No: TLC reflects its own search state (`TLCGet`); Quint's JSON IR is external | No / No: enums are nullary constructors | No / No: one serialization (ITF) per kind |
| [P](../languages/p/metaprogramming.md#scorecard) | None: no type mentions a value | None: named tuples only | None: `as` casts check but cannot be queried | None in programs; strong in tooling (traces, coverage) | Minimal: enums only | Only across backends: Java/C# classes per P type, with generated names |
| [Haskell (GHC)](../languages/haskell/metaprogramming.md#10-scorecard) | Partial: GADTs, type families, promoted data, `forall a ->`, singletons; no Π-types over run-time values | Partial / weak: no rows; HKD, `Generic`-based families, row libraries each give part; TH can generate a record | **Strong for types**, weak for structure: `TypeRep a` gives equality proofs; `Data` gives constructor and field names | None: compiled code opaque; TH trees compile-time only; closures opaque except as `StaticPtr` keys | Partial: `Symbol`, `Natural`, `Char` at the type level with `KnownSymbol`; no union of literals | **Strong for instances**, partial for types: `Generic`, `default` methods, `DerivingVia` |
| [Racket](../languages/racket/metaprogramming.md#15-scorecard-against-the-six-goals) | None (Racket) / Partial (Typed Racket, experimental) / Strong but research-only (Turnstile+, Cur) | None (types), Partial (declarations): macros read struct info and emit new declarations | Partial: run-time tags; struct descriptors behind inspectors; contracts as named values | Partial: syntax objects with bindings are run-time values; `eval` and namespaces; compiled closures opaque | Partial: Typed Racket singletons for booleans, symbols, keywords, and on request numbers and strings; no computation over them | **Strong** (declarations), Partial (types): `struct` and user macros derive constructors, codecs, match patterns, contracts |

**Batch C: web, staging, infrastructure and data languages** (grades and one-line reasons from each page's scorecard)

| Language | Dependent types | Mapped types | Runtime type reflection | Runtime code/syntax reflection | Literal types | Derived structural types |
| --- | --- | --- | --- | --- | --- | --- |
| [Ur/Web](../languages/urweb/metaprogramming.md#11-scorecard) | None: type-level computation without dependency, by design | **Strong** for uniform maps and row reshaping, None for inspecting: `$`, `++`, `--`, `map`, folders, automatic disjointness and map laws; no conditional types, no key remapping | None: types erased by monomorphisation; only `serialize` survives | None: client code ships as an interpreted AST, opaque to programs | Partial: field names (`#A`) are type-level literals of kind `Name`; no string, number or template literal types | Partial: types derived by type-level functions (`map colMeta cols` → form, table and handler types); no `deriving` |
| [Links](../languages/links/metaprogramming.md#9-scorecard-against-the-six-goals) | ✗: types never mention values | ✗: rows give "at least these fields" and absence; no type-level map | ✗: erased; REPL only | ◐ (internal): the query compiler opens closures' IR at run time; users cannot | ✗: nullary variant tags instead | ◐ (built-in): table read/write/insert rows, lens rows; not user-definable |
| [PureScript](../languages/purescript/metaprogramming.md#9-scorecard-against-the-six-goals) | None: type-level `Symbol`/`Int` separate from values; no Π types, no GADTs | **Strong** (computed via classes): `RowToList` + fundeps + instance chains express `Partial`, `Pick`, `Omit`, remapping, filtering; results only as constraint outputs; cost grows with row size | Minimal: reflected literals, field-name lists, `Generic` representations | None: closures are opaque JS functions; Free/`Run` as the workaround | Type level only: `Symbol`, `Int`, `Boolean`, `Ordering` kinds with compiler-solved operations; no literal-typed values | **Strong**: `Generic` and `RowToList` derive codecs, routes, `Show`, `Eq`; Payload derives server and client from one type-level spec |
| [Elixir](../languages/elixir/metaprogramming.md#15-scorecard-against-the-six-goals) | None: guards are run-time checks the type system reads as narrowing | None (macro emulation only): macros generate code from a struct's fields with no type relation to the input | **Strong (dynamic)**: every term tagged; `__struct__`, `__info__`, `fun_info`; no reified static types | Partial: module AST via debug info, `@on_definition`, `Code.eval_quoted`; closures opaque | Partial: singleton atom types with negation; no string or number literal types | None in types / Partial in code: the checker computes map types internally (`Map.delete`); `@derive` derives code |
| [Julia](../languages/julia/metaprogramming.md#12-scorecard) | None: values in type parameters (`SVector{3}`, `Val{n}`) give indices with no checking | Partial (run time): `NamedTuple` types computed in `@generated` (`merge`, `structdiff`); nothing static | **Strong**: types are first-class values; `fieldnames`, `fieldtypes`, `methods`, `<:` at run time | **Strong**: `Expr` for macros and `eval`; lowered, typed, LLVM and native code of any method on request | Partial: bits values and symbols as type parameters, `Val`; no singleton strings | Partial: `NamedTuple`/`Tuple` types derived by functions; structs nominal, generated by macros |
| [Terra](../languages/terra/metaprogramming.md#13-scorecard-against-the-six-goals) | None in the type system; simulated by staging: a Lua function computes a type from any compile-time value, unchecked | **Strong, at the meta level**: `__getentries` and Lua loops build any record from any other; nothing checks the mapping | **Strong in Lua, none in compiled Terra**: Lua sees every type; a saved binary has none unless generated | **Strong in Lua (pre-compilation), none after**: `printpretty`, typed quotes, `disas` | None: no singleton or union types; enums are Lua tables of constants | **Strong**: exotypes, memoized type constructors, macros that create structs, generated serializers |
| [Nix](../languages/nix/metaprogramming.md#8-scorecard) | None: `assert` and module assertions checked during evaluation | None statically; strong at run time: `mapAttrs`, `functionArgs`, overlays; option types are computed values | Partial: `typeOf`, `attrNames`, `functionArgs`, `getContext` during evaluation; nothing after | None in the language: functions opaque; strong for the build plan (every `.drv` by hash); Guix gexps inspectable, lossily | None: `types.enum` is a run-time check | Partial, dynamic: option types from formats, docs from options, `callPackage` from parameter lists |
| [CUE](../languages/cue/metaprogramming.md#9-scorecard-against-the-six-goals) | None to Minimal: constraints may reference sibling fields (`max?: int & >min`) | Partial: comprehensions over regular fields and pattern constraints; optional and required fields invisible to `for` until the master `reflect` package | **Strong**: types are values and never erased; the Go API iterates fields, kinds, patterns, attributes | Partial (host only): `Value.Expr`, `Syntax` and `cue/ast` in Go; nothing inside CUE | **Strong**: every concrete value is its own type; disjunctions of literals are enums | **Strong** (narrow, extend), Partial (omit, map): `&` narrows, spread extends, templates fill |
| [Flix](../languages/flix/metaprogramming.md#scorecard) | None: Hindley–Milner with type classes; refinement types "in progress" | None: no computation over record rows | None to Partial: `reflectValue`/`reflectType` give erased JVM shapes only | None: no quoting, no run-time ASTs; Datalog programs are run-time data, only for Datalog | None: restrictable variants give sets of enum tags (undocumented) | Partial: row-polymorphic records and Datalog rows; effect sets derived by inference; no transformation to a new record type |

The TypeScript page adds three rows for effect alone: reified types as data **Strong**, derivation from one declaration **Good**, do-notation **Good**.

Wing scores Partial on one of the six (type reflection that exists only at compile time) and None or Minimal on the rest. Its scorecard adds "Compile-time execution: Strong but unhygienic" (preflight is a whole program run during `wing compile`) and "Output transformation: Yes, untyped" (platforms over synthesized JSON). It is in this study for staging: [§2.9](#29-deploy-time-as-a-stage-wings-preflight-and-inflight).

Blood's row was re-graded from the 0.0.4 compiler and std; the old row rested on two sketch images ([Blood §9](../languages/blood/metaprogramming.md#9-scorecard-vs-sams-goals)):

| Goal | Was | Now | Why |
| --- | --- | --- | --- |
| Dependent types | Partial (Claimed) | **Minimal** (Real) | Refined unsigned integers (`type Month = u8 where …`) and `requires`/`ensures`; no function returns a type, no value-indexed types, no user const generics |
| Mapped types | Partial (Claimed) | **None** (Verified absence) | `partial(User)` was a sketch; a deriver can map field types into functions, never into a new struct type |
| Runtime type reflection | Unknown | **None** (Verified absence) | `std.meta` is built only for a `@derive` site and never appears in app code; generated codecs (`std.Json`, `bind.Pack`) instead |
| Runtime code/syntax reflection | Unknown | **None** at run time, check time only (Real) | Derivers read declarations as `std.meta.Schema` data and build code with untyped `quote` |
| Literal types | None shown | **None** | No `"GET" \| "POST"` types and no check-time function over a string literal; enums instead |
| Derived structural types | Strong (Claimed) | **Weak** (Real) | Derivation writes impls, sibling functions, layers and a sibling enum per service; no anonymous records, no new struct types |

### Where the scorecards use different standards

| Column | Disagreement |
| --- | --- |
| Dependent types | Zig gets **Partial** for types computed from compile-time values (`comptimePrint`). TypeScript gets **None** for types computed from literal *types* passed through `const` parameters, which is close to the same thing. Scala and Ship get **Partial** for path-dependent types; Unison gets **None** despite GADT index refinement. Blood gets **Minimal** (outside Wing, the only use of that grade) for refined integer types and contracts with no type computed from a value; it was **Partial** while its sketched `route("…")` was taken at face value. |
| Mapped types | Zig is **Strong** although its `@Struct` results carry no methods; TypeScript is **Strong** with methods. Ship is **Partial** with built-in `sparse`/`Project` and no user functions; Vine is **Partial** on a sketch that was not compiled. Blood is **None**: its derivers compute over fields but can declare no new struct type. |
| Runtime code/syntax reflection | Lean and Rattle (AnTT) score **Partial** for syntax that exists only at compile or proof time. Ship scores the same situation **None** and notes "Strong at tooling time" separately, and Blood does the same ("None at run time; check time only" for derivers reading `std.meta`). |
| Runtime type reflection | Rattle's **Partial** counts witness tables users can't read; Vine's **Partial** counts names reached through a trait bound; Lean's "None to Partial" counts a `Name` tag. Wing's "Partial, preflight only" counts `@type(T)`, which the checker types as a preflight value, so it exists only while `wing compile` runs; inflight values carry no Wing type. |
| Literal types | Ship's **Partial** counts polymorphic `:tag` rows with no string or number literals; Bend's **Partial** counts `{x == v : T}` singletons. Blood's **None** is now consistent: the sketched check-time functions over string literals (`route`, `sql`, `fmt`, `regex`) did not ship. |
| Derived structural types | Blood's **Weak** counts derivers that write impls, functions, layers and sibling enums but no new record types (it was **Strong** on two sketch images). Lean splits instances (Strong) from types (Partial); nobody else splits that way. Wing's "Minimal", a grade only Wing and Blood (for dependent types) use, is one compiler-generated JSON schema per struct. Batch A splits types from behaviour the way Lean does: Hylo "None (types), Partial (behaviour)", ATS "None (types), Weak (functions)". Rust's **Partial** (lots of code from types, almost no types from types) is close to what Blood got **Weak** for, and Koka's **Weak** counts derived accessors plus editor-generated source. |
| Grade vocabulary (added with Batch A) | Batch A pages bring their own scales: Rust uses **Weak** and **Minimal**; Vale writes **No** / **Partly**; Move **No** / **Partial**; Effekt **Absent**. Read here: No and Absent as None, Partly as Partial, Weak as between Minimal and Partial (analysis). **Minimal**, which the Wing note above calls a Wing-and-Blood grade, now has seven users (Wing, Blood, Rust, Hylo; with Batch B, P for enums-only literal types; with Batch C, PureScript for reflected labels and CUE's "None to Minimal" for sibling-field constraints) and means "one fixed fact", not a scale point between None and Partial. |
| Runtime type reflection, Batch A | Move gets **Partial** for a type's address, module and name as a value; Rust gets **Minimal** for `TypeId` and `type_name`, which carry about as much (Rust's is "not stable across compiler versions", Move's is a storage key). Hylo's **Minimal** is size and alignment; SPARK's "None to Partial" is `'Image`, `'Tag` and bounds. Swift's **Partial** is the only one in the batch that enumerates fields. |
| Runtime code reflection, Batch A | Move's **Partial (Aptos)** counts lookup of a function by name with a type check, which reads no code; Swift's and OxCaml's **Partial** count expression trees users can print and translate. The same grade covers "find code" and "read code". |
| Dependent / literal types, Batch A | ATS's **Partial** dependent types (indices from a decidable domain checked by a solver) are stronger than Zig's **Partial** in what they state about values, weaker in what they compute: no user function produces a type. ATS's and OxCaml's **Partial** literal types (singleton ints; polymorphic variant tags) are the same standard as Ship's and Bend's. |
| Grade vocabulary, Batch B | Idris 2 writes **Yes, full**, **By encoding**, **Via elaborator reflection** and **No**; Dafny and TLA+/Quint **No**; Cedar **n/a** and "Outside the language"; P "Only across backends"; Haskell and Racket split grades inside a cell ("Strong for types, weak for structure"; "Strong (declarations), Partial (types)"). Read here: **Yes, full** as Strong, **By encoding** and **Via elaborator reflection** as Partial, **n/a** as None (analysis). |
| Dependent types, Batch B | Idris 2, Agda, Rocq and F\* get Lean's **Strong** on the same evidence (types are terms computed by total functions). Haskell's **Partial** (type families, GADTs, singletons, no Π-types) is a stronger Partial than Zig's or Scala's, and its page says why it stops there: "The RequiredTypeArguments extension does not add dependent functions". |
| Mapped types, Batch B | The same mechanism (functions over a schema code, or a metaprogram emitting a new declaration) is **Partial** for Agda, Rocq and Lean, **By encoding** for Idris 2, and **Weak** for F\*. |
| Runtime code reflection, Batch B | Agda and F\* write "**None** (compile time: **Strong**)" and Rocq "**None** (Partial at compile time)" for check-time quotation, Ship's standard; Lean and Rattle (AnTT) score the same situation **Partial**. Racket's **Partial** is different in kind: syntax objects with their bindings are values a running program holds. |
| Runtime type reflection, Batch B | Haskell's "**Strong** for types" (`TypeRep a` with equality evidence, no fields without `Data`) is not C#'s **Strong** (fields, construction, generics). TLA+/Quint's **Partial** reflects values (`DOMAIN r`) in an untyped or erased setting, with no type to reflect; Cedar's **Partial** is the `is` entity-type test. Idris 2's **Partial** is a type constructor matched at run time. |
| Literal types, Batch B | Haskell's **Partial** has real type-level strings (`Symbol`, with `UnconsSymbol` for parsing), which TypeScript and Scala grade **Strong**; the difference is no union of literals and no literal narrowing of ordinary values. Agda's **Partial**, Rocq's **Weak**, F\*'s **Weak** and Idris 2's "By encoding" are the same Σ-type or refinement singleton, graded four ways. |
| Grade vocabulary, Batch C | Links writes ✗ and ◐; PureScript "Type level only"; Terra splits every cell by stage ("Strong in Lua, none in compiled Terra"); Nix "None statically; strong at run time"; Elixir "Strong (dynamic)". Read here: ✗ as None, ◐ as Partial, "Type level only" as Partial (Haskell's standard), and a stage-split cell at its weaker half when the column asks about the running program (analysis). |
| Mapped types, Batch C | Ur/Web's **Strong** cannot remap or filter a key (no operations on names, no type-level case); PureScript's **Strong** can, one instance per character; TypeScript's **Strong** can, directly. Terra's "Strong, at the meta level" and Nix's "strong at run time" are Zig's mechanism (compute a record from reflected data) with no checker over the result. |
| Runtime type reflection, Batch C | CUE's and Julia's **Strong** need no reification step because nothing was erased: a type is a value of the running evaluation, and neither language computes types before it runs. Elixir's "Strong (dynamic)" is tags on values, closer to TLA+'s **Partial** than to C#'s **Strong**. |
| Runtime code reflection, Batch C | Julia's **Strong** is Python's standard (untyped trees, every stage); Links's ◐ is reflection the implementation does and programs cannot, the same situation Ship and Nix grade "None in the language, strong at tooling/build time". |
| Literal types, Batch C | CUE's **Strong** has unions of literals, bounds and regexes but no template-literal parsing or arithmetic over literal types; TypeScript's **Strong** has both. Ur/Web's **Partial** counts field names only. |

---

## 2. Axes

### 2.1 Type-level computation

**Same task: a typed route from a path string.**

```ts
// TypeScript (sketch): a parser that runs in the checker
type ParamNames<S extends string> =
  S extends `${string}:${infer P}/${infer Rest}` ? P | ParamNames<`/${Rest}`>
  : S extends `${string}:${infer P}` ? P
  : never
type Params<S extends string> = { [K in ParamNames<S>]: string }
declare function route<const S extends string>(path: S, handler: (params: Params<S>) => Response): void
route("/users/:id/posts/:postId", (p) => new Response(p.postId))   // p: { id: string; postId: string }
```

```zig
// Zig (sketch): ordinary code at comptime, result built with @Struct
fn Params(comptime pattern: []const u8) type {         // "/users/{id:u64}/posts/{slug}"
    var names: [8][]const u8 = undefined;
    var types: [8]type = undefined;
    var n = 0;
    var i = 0;
    while (std.mem.indexOfScalarPos(u8, pattern, i, '{')) |open| : (n += 1) {
        const close = std.mem.indexOfScalarPos(u8, pattern, open, '}') orelse @compileError("unclosed { in " ++ pattern);
        const spec = pattern[open + 1 .. close];
        const colon = std.mem.indexOfScalar(u8, spec, ':');
        names[n] = if (colon) |c| spec[0..c] else spec;
        types[n] = if (colon) |c| parseTy(spec[c + 1 ..]) else []const u8;
        i = close + 1;
    }
    const N = names[0..n].*;
    const T = types[0..n].*;
    return @Struct(.auto, null, &N, &T, &@splat(.{}));
}
```

```blood
// Blood (Real, toolchain pkg/http/routes_tests.blood): no type is computed; a deriver on the
// handler writes `Route_for_post_api_tasks`, method and path taken from the function's name
@derive(Route)
pub fn post_api_tasks(mut todos: Todos, @Route(body: true, status: 201) new: NewTask) -> Task fails { Malformed } {
    let text: str = new.text.trim()
    if text.len == 0 {
        fail Malformed { at: 0 }
    }
    // …
}
```

Blood's November sketch of a `fn route(path: str) -> Type` did not ship: 0.0.4 has no function returning a type and no `comptime` (Verified absence, [Blood §1](../languages/blood/metaprogramming.md#1-the-sketched-primitive-that-did-not-ship-a-function-that-returns-a-type)). The route is typed from the handler's signature instead of from a path string, so the parameters are declared by hand and the path is spelled in the function's name.

```
// design.md §6.2 / TypeScript page: the same computation as an ordinary total function
fn params(path: Text) -> Row = path.split("/").filter(startsWith(":")).map(drop(1)).toRow(Text)
fn route<const p: Text>(path: p, handler: Record(params(p)) -> Response)
```

Scala's `compiletime.ops.string` has `+`, `Length`, `Substring`, `Matches`, `CharAt` but no `Split` or case change, so the route parser and `` `get${Capitalize<K>}` `` can't be written there ([Scala §1.1](../languages/scala3/metaprogramming.md#11-singleton-types-and-compiletimeops)). Wing can't express it: no user generics (#104), no type operators, no literal types ([Wing §1](../languages/wing/metaprogramming.md#1-type-level-computation)). No Batch A language can express it either: none has string types. In Rust a string becomes types only through a proc macro that parses it as tokens and emits code (`sqlx::query!`, [§2.8](#28-dsl-embedding)); Swift's equivalent is an expression macro over the literal's syntax. Effekt's nearest is an interpolator whose splice types are checked while its literal text is not ([§2.8](#28-dsl-embedding)).

Batch B has the two dependent-types answers. In Idris 2 the route string is a value and the parameter record is a function of it, run by the type checker; this is design.md §6.2's line written in an existing language:

```idris
-- Idris 2 (sketch, Idris page §2): Record and Schema are the page's schema-indexed records (§2.3 here)
0 Params : List String -> Schema
Params [] = []
Params (seg :: rest) =
  case unpack seg of
    (':' :: name) => (pack name, String) :: Params rest
    _             => Params rest

handler : (route : String) -> (Record (Params (split '/' route)) -> IO ()) -> IO ()
```

Its page marks the practical risk as unverified: "Idris gives no guarantee about how far `String` primitives normalise" during unification ([Idris 2 §2](../languages/idris2/metaprogramming.md#template-literal-types)). Haskell inverts the task: the route is not parsed from a string but written as a type built from type-level strings, and the handler's type is computed from it by an associated type family; the same type is read again as a client and as documentation.

```haskell
-- Haskell, Servant (real, tutorial "A web API as a type" and "Querying an API", abridged to two endpoints)
type API = "position" :> Capture "x" Int :> Capture "y" Int :> Get '[JSON] Position
      :<|> "hello" :> QueryParam "name" String :> Get '[JSON] HelloMessage

position :<|> hello = client api
-- position :: Int -> Int -> ClientM Position
-- hello    :: Maybe String -> ClientM HelloMessage
```

GHC can also parse a `Symbol` character by character with `UnconsSymbol` (9.2), but has no type-level split, regex or case conversion; libraries build them ([Haskell §1](../languages/haskell/metaprogramming.md#type-level-naturals-and-strings-literal-types)). Agda, Rocq and F\* would write Idris's shape over codes and none of their pages shows the route; Dafny, Cedar, TLA+/Quint and P cannot express it.

PureScript is the one Batch C language that parses the route string itself, and shows the relational encoding the TypeScript sketch avoids: the parser is a state machine of instances, one `Symbol.Cons` per character, with the mode (`"start"`, `"key"`) itself a `Symbol` used as an enum.

```purescript
-- PureScript, Payload (real, src/Payload/Internal/UrlParsing.purs, excerpt)
class ParseUrl (string :: Symbol) (parts :: UrlList) | string -> parts
instance aNilParse ::
  ( ParseError "" "" "Paths must start with /" doc
  ) => ParseUrl "" UrlParseFail
else instance bConsParse ::
  ( Symbol.Cons h t string
  , Match string h t "" "start" fl
  ) => ParseUrl string fl

else instance startKey ::
  ( Symbol.Cons y ys xs
  , Match u y ys "" "key" rest
  ) => Match u "<" xs "" "any" rest
```

The user side is `GET "/users/<id>/messages?limit=<limit>" { params :: { id :: Int }, … }`, and a mismatch between `<id>` and `params` is a compile error. The cost is a parser written as instances and compile time per character; the page's option is "type-level text as a first-class value (a dependent `String` index) instead of a `Cons`-at-a-time relation" ([PureScript §1.4](../languages/purescript/metaprogramming.md#14-type-level-strings-symbol-and-its-primitives)). Elixir checks the same thing by a different route: `~p"/posts/#{post}"` records the literal path at compile time and matches it against the router in an `@after_verify` hook, a warning rather than a type, and only for paths with a static segment between interpolations ([Elixir §9](../languages/elixir/metaprogramming.md#9-dsl-phoenix-verified-routes); §2.8 here). Ur/Web cannot express the route: names have no string form and there are no operations on them; its routes are function calls instead (§2.8). Links, Julia, Nix, CUE and Flix cannot either (Julia's `@generated` sees only types; CUE's interpolated labels compute field names but no types from a path). Terra could write the parser in Lua and build the parameter struct from the result, unchecked.

**Same task: a type computed from a value.**

```lean
-- Lean: types are ordinary functions
def Arity : Nat → Type
  | 0     => Nat
  | n + 1 => Nat → Arity n
def sum3 : Arity 3 := fun a b c => a + b + c
```

```python
# Bend 2 (base.bend): a field type calls a type-level def over an earlier parameter
def Word(n: Nat) -> Data:
  match n:
    case 0n:
      Word.Nil
    case 1n+p:
      Word.Con<p>
```

```scala
// Scala: match types reduce by subtyping, case by case
type Concat[Xs <: Tuple, +Ys <: Tuple] <: Tuple = Xs match
  case EmptyTuple => Ys
  case x *: xs    => x *: Concat[xs, Ys]
```

```ts
// TypeScript: no type-level +; arithmetic by tuple length (type-fest, abridged)
type SumPositives<A extends number, B extends number> =
  [...TupleOf<A>, ...TupleOf<B>]['length'] extends infer Result extends number ? Result : never
```

Wing can't express it: types are not values and take no parameters. Blood can't either: the nearest is a refined type over an unsigned integer (`pub type std.time.Month = u8 where self >= 1 && self <= 12;`), a value set, not a type computed from a value ([Blood type-system](../languages/blood/type-system.md#refined-types-in-std-real)).

Rocq's `Arity` is Lean's, line for line ([Rocq §1](../languages/rocq/metaprogramming.md#types-are-functions-reduction-decides-what-they-mean)); Agda's `Vec A (suc n) = A × Vec A n` is the same idea, and F\* runs `factorial 3` in the checker to convert `vec a (factorial 3)` to `vec a 6`, with SMT-provable equalities converting too ([F\* §1](../languages/fstar/metaprogramming.md#types-are-values-computed-by-ordinary-functions)). Idris 2 adds a use the others do not show: a type computed from a *run-time result*, so a caller cannot continue a protocol without branching on the answer.

```idris
-- Idris 2 (real, libs/network/Control/Linear/Network.idr, abridged)
Next : (action : Action st) -> (success : Bool) -> Type
Next Bind    True  = Socket Bound
Next Listen  True  = Socket Listening
Next Close   True  = Socket Closed
Next _       False = Socket Closed

bind : LinearIO io =>
       (1 sock : Socket Ready) -> (addr : Maybe SocketAddress) -> (port : Port) ->
       L1 io (Res (Maybe SocketError) (\res => Next Bind (isNothing res)))
```

Haskell computes types with a separate language and says where that language stops:

```haskell
-- Haskell (real, GHC User's Guide §6.4.10 and §6.4.19)
type family F a where          -- closed: tried top to bottom
  F Int  = Double
  F Bool = Char
  F a    = String

depfun :: forall (b :: Bool) -> F b  -- Allowed
depfun b = ... (f b) ...             -- Not allowed: b does not exist at run time
```

`F a` with an unknown `a` is *stuck*: it does not reduce until GHC is sure `a` can never become `Int` or `Bool`. Every value-level function needed in a type is written twice (a family and a function) or generated as singletons by Template Haskell; Dependent Haskell's retained `foreach` quantifier, the fix, is "a design sketch" with no implementation ([Haskell §1](../languages/haskell/metaprogramming.md#dependent-haskell-status-as-of-2026-12-20)). Dafny ("Dafny does not include types themselves as values"), Cedar, TLA+/Quint and P cannot express the task.

Batch A's value-indexed types stop at substitution. Rust's const generics are the clearest rejection: a parameter may appear only on its own.

```rust
// Rust (real, Rust Reference "Generic parameters"): stable rejects arithmetic in a type
fn bad_function<const N: usize>() -> [u8; {N + 1}] {
    [1; {N + 1}]
}
```

`generic_const_exprs` is an incomplete nightly feature; the Reference also shows that `impl Bar for Foo<true>` plus `impl Bar for Foo<false>` does not give `Foo<B>: Bar` for a generic `B` ([Rust §5](../languages/rust/metaprogramming.md#5-const-generics-values-in-types)). Swift goes the other way for literals only: SE-0531 (accepted, experimental flag) folds integer arithmetic in generic arguments (`InlineArray<(2 * schemaRowSize), UInt8>`) and rejects any user-defined operator "to keep the fold consistent with runtime execution" ([Swift §3](../languages/swift/metaprogramming.md#3-compile-time-execution)). Hylo (`T[n]`, Specified predicates over sizes) and Vale (`struct Vec<N Int, T> { elements [#N]T; }`) are at Rust's stable level.

```ats
// ATS (real, book ch. 11): the statics computes only with built-in operators and datasort constructors
datasort tree = E of () | B of (tree, tree)      // static data
stadef nl = n / 2                                  // static abbreviation
sortdef nat3 = {a: nat | a < 3}                    // subset sort
```

ATS is the batch's one dependently typed language, and it shows the cost of a separate index language: "There is no way to write `Row : Schema -> type` by recursion"; a type-level function becomes a relation (`dataprop`) proved case by case ([ATS](../languages/ats/metaprogramming.md#type-level-computation)). Koka, Move, SPARK and Effekt have no value-indexed types (SPARK's discriminants fix a record's shape per object, not per type).

Batch C has no dependent types, and its pages show three ways round the task. Julia puts the value in a type parameter (`Val{3}`, `SVector{3}`) and lets per-type specialisation fold it, with nothing checked (§2.5). Terra computes the type in Lua from any compile-time value (`Vec(double, 3)`, a struct read from a CSV file), unchecked. CUE has no type/value boundary to cross: `list.Repeat([uint8], 4)` evaluates to the type `[uint8, uint8, uint8, uint8]` ([CUE §3](../languages/cue/metaprogramming.md#3-type-level-computation-is-value-level-computation)). PureScript's type-level `Int` (0.15) adds and multiplies literals, with subtraction by running `Add` backwards ([PureScript §1.5](../languages/purescript/metaprogramming.md#15-type-level-integers)). Ur/Web, Links, Elixir, Nix and Flix have nothing (Flix computes only Boolean formulas over effects and tags).

| Option | Who | Gains | Costs |
| --- | --- | --- | --- |
| Separate type sub-language | TypeScript (conditional, mapped, template), Scala (match types, `ops`); Haskell (open, closed, associated and injective type families over promoted data, bridged to terms by singletons) | Inference, editor speed today; Haskell: one API type, many interpreters (Servant) | Second language with no values, no tests; written twice (ArkType; Haskell family + function, or TH-generated singletons); errors as instantiation traces (Servant: "hundreds of lines"); stuck families; non-injectivity leaks into ordinary code ("NB: ‘F’ is a non-injective type family") |
| Types are terms of a dependent kernel | Lean, Bend, AnTT; Rocq (CIC, several user-visible reduction engines) | One language; properties are theorems (`partial_length`) | Only over data codes unless reflection exists; transparency (`abbrev` vs `def`) changes results in Lean |
| Types are terms checked by the whole elaborator, no small kernel | Idris 2 (`Type : Type`, total functions unfold), Agda (case trees in the core, unfolds unless `abstract`/`opaque`) | One language, the same functions usable at run time | Idris 2: open proof-of-false issues, type case on large parameters unsound (#1326); reduction across modules only for `public export`; Agda: ~100 `false`-labelled issues historically |
| Types are terms, conversion extended by SMT-provable equalities | F\* (equality reflection) | Index arithmetic without casts | Type checking undecidable: it "can time-out and refuse to accept your program" |
| Comptime over types-as-values | Zig | Ordinary code, parsers as libraries | Duck typed (`fn (comptime T: type) type` accepts anything); errors from inside the library |
| Type classes with fundeps as functions, instance chains as `if`/`match`, compiler-solved row, `Symbol` and `Int` relations | PureScript (added with Batch C) | Mapped types, routes and template parsers without macros or conditional-type unsoundness | A result is reachable only through a constraint (no computed type synonym); one instance resolution per character; 1,000-step search limit; "partially overlaps" dead ends in chains |
| Types as values of an untyped meta-language | Terra (Lua builds Terra types, memoized as templates) | Any computation, including file I/O, makes a type | Nothing checks the generator; errors per input |
| No type/value boundary: types are values of one evaluation | CUE (lattice), Nix (option types as values) | One evaluator; a "type computation" is an expression | No static phase; nothing is checked, or known to terminate cheaply, before evaluation |
| No type-level computation; derivers write code for declared types | Blood (Real; its type-returning sketch did not ship) | One mechanism, ordinary functions | Every type is declared by hand; routes, SQL and regex captures can't be typed from a string |
| Logic-programming instance search | Vine (impls with outputs), Lean (`outParam`); Rust (traits with associated types: `typenum` arithmetic, `frunk` HLists); Hylo (implicit resolution as documented backward chaining, "smallest term wins"); Haskell (classes with fundeps, `HasField` keyed by `Symbol`); Agda (instance arguments, non-backtracking, constructors as instances); Rocq (type classes with modes, canonical structures as unification hints) | Output types inferred at the call | No negation or priority; 2,000-step cap (Vine), heartbeats (Lean); errors read "cannot find impl" (`typenum`: "error messages aren't great", a filter tool exists); Hylo computes witnesses, never new types; Agda has no output parameters, "arguably the right weakness"; Rocq: "failures far from their cause" |
| Decidable propositions as types that reduce to `⊤` or `⊥` | Agda (`isTrue (nonZero m)`, `True (m ≤? n)`), Idris 2 (`{auto 0 ok : IsJust (parseMethod s)}`) | The checker discharges side conditions by evaluation, no tactics | The test must reduce at compile time; failures read as unsolved constraints or failed searches |
| Accidental Turing completeness in resolution | Koka implicit parameters (a busy beaver in the test suite) | — | "general type checking undecidable"; capped so implicit types "decrease within 4 recursive elaborations"; nobody programs with it ([Koka §1](../languages/koka/metaprogramming.md#1-type-level-computation)) |
| Decidable index language beside the types | ATS statics (`int`, `bool`, `addr`, user `datasort`s; Fourier–Motzkin solver) | Indices checked automatically, erased before C | No recursion in statics: no `Row : Schema -> type`; type functions written as relations and proved by hand |
| Values in types by substitution only | Rust const generics, Swift integer generics, Hylo `T[n]`, Vale `<N Int>` | Sizes in types with no new machinery | No arithmetic in types (Rust stable; Swift only for literal expressions under SE-0531); no propositions about the value |
| Template monomorphization only | Bend `~`; ATS templates and OxCaml `ppx_template` (per instance or per mode/kind) | Instances can't fail where the definition checked (Bend) | Can't inspect or branch on argument shape; ATS reports a missing instance only at C generation |
| Type-checker plugins that solve constraints with evidence | Haskell (`ghc-typelits-natnormalise`, Liquid Haskell) | Arithmetic facts (`n + 0 ~ n`) and SMT inside the checker | Evidence is "trust me" (`UnivCo`); a wrong plugin "seg-faults"; plugins don't work with `-fexternal-interpreter` |
| None | Unison, Python, C#, Wing; Swift, Koka, Move, SPARK, Effekt, OxCaml (GADTs and functors only); Dafny, Cedar (by design, for decidable analysis), TLA+/Quint (rows only), P; Links (rows only), Elixir, Julia (values in type parameters, no type-level functions), Flix (Boolean formulas over effects only) | — | Mapped types by codegen, plugins or run time; Wing has no substitute (`Json`, `unsafeCast`); Koka and Effekt replace it with handlers and overloading; Dafny with an external IDL generator (smithy-dafny) |

| Termination / cost control | Who |
| --- | --- |
| Instantiation depth 100, tail steps 1,000, tuple 10,000, union 100,000 | TypeScript checker |
| 32 nested inlines; match types by stack-overflow detection | Scala |
| 1,000 backward branches, raised by `@setEvalBranchQuota` (std computes it: `n log n` for a sort) | Zig |
| 2,000 search steps | Vine finder |
| `@budget(max_steps = N)` on each deriver (std uses 100,000–500,000), derive expansion capped at 8 rounds | Blood (derivers, not type-level code) |
| Heartbeats | Lean |
| Implicit-parameter types must shrink within 4 recursive elaborations | Koka |
| `#![recursion_limit]` on macro expansion; none on proc macros ("Endless loops are not caught by the compiler which hangs the compiler") | Rust |
| Type-level code is "dead": may loop; conversion on a step budget | Bend (`Type : Type`) |
| Only total functions unfold, by a call-by-name evaluator in the kernel (also the REPL's, a FAQ entry) | Idris 2 |
| Termination checker on every definition (Norell's generic `fold` fails it because the recursive call is passed to `map`) | Agda |
| `AllocLimit` / `alloc_limit` on allocation during execution (9.3), "the analogue of Lean's heartbeats" | Rocq |
| SMT `rlimit` and fuel; type checking undecidable by design | F\* |
| Syntactic size restrictions on type families, switched off by `UndecidableInstances`; then "type-checking may unpredictably diverge" | Haskell |
| None: "a looping macro hangs the compiler" | Racket |
| Instance search stops after 1,000 steps with `PossiblyInfiniteInstance` | PureScript |
| `map` is the only type-level recursion; no general recursion at the type level, so type-level evaluation always ends (type-class search can still loop) | Ur/Web |
| Exotype property lookup: terminates if each property terminates and the set of queries is finite (proved), plus a depth cap for unbounded method families | Terra |
| No recursion in the language (even 2026 functions reject it); no bound on exponential disjunction growth | CUE |
| Totality (floated) | [design.md §6.2](../design.md#62-type-level-computation) |

### 2.2 Literal and union types

**Same task: the literal union `"GET" | "POST"` and a function over it.**

```ts
// TypeScript
const regions = ["us-east-1", "eu-west-1"] as const
type Region = (typeof regions)[number]                    // "us-east-1" | "eu-west-1"
type QueueArn = `arn:${Partition}:sqs:${RegionID}:${AccountID}:${QueueName}`  // packages/aws/src/SQS/Queue.ts
type Port<S> = S extends `${string}:${infer P extends number}` ? P : never
type P = Port<"localhost:8080">                                           // 8080
```

```scala
// Scala: every literal is a type, with arithmetic and regex match
val seven: 1 + 2 * 3 = 7
type Arn[B <: String] = "arn:aws:s3:::" ++ B ++ "/*"          // (sketch)
type ValidBucket[B <: String] = Matches[B, "[a-z0-9.-]{3,63}"]  // (sketch)
```

```lean
-- Lean: no "GET" type; a subtype, an inductive, or a numeric index
abbrev Method := { s : String // s ∈ ["GET", "POST"] }
def m : Method := ⟨"POST", by decide⟩
inductive Method' where | GET | POST
  deriving Repr, DecidableEq, Lean.ToJson
#check (3 : Fin 5)          -- OfNat (Fin 5) 3: numeric literals reach instances as type-level Nat
```

```zig
// Zig (sketch): a string becomes a type only by wrapping it
fn Literal(comptime s: []const u8) type {
    return struct { pub const value = s; };            // one type per distinct string
}
fn Arn(comptime bucket: []const u8) type { return Literal("arn:aws:s3:::" ++ bucket ++ "/*"); }
const Method = enum { GET, POST, DELETE };              // literal unions are enums
```

```scala
// Scala, Iron: refinement checked on the literal at compile time
val b: String :| BucketName = "photos"            // checked at compile time
val y: Int :| Greater[5] = 3                       // -- Constraint Error -- Should be greater than 5
```

```blood
// Blood (Real, std/text.blood, std/time.blood): refined unsigned integers, no literal union type
pub type std.text.Ascii = u8 where self < 128;
pub type std.time.Month = u8 where self >= 1 && self <= 12;
let month: std.time.Month = std.time.Month((r + 1).to_u8());   // traps if the rule fails; Month.check(x) returns Option
```

Wing can't express a literal union: no literal types, no unions (#977 open); the nearest is a C-style `enum Method { GET, POST }` ([Wing type-system §4](../languages/wing/type-system.md#4-structs-classes-interfaces-enums)).

```ats
// ATS (real, book ch. 9, quoted on the ATS overview): an integer's value is a static index, with arithmetic
fun g1int_add {i,j:int} (int i, int j): int (i+j)
```

ATS's singleton types cover `int`, `bool`, `char` and `addr`, and its solver does the arithmetic Scala's `ops` does; there are no string or record literal types ([ATS scorecard](../languages/ats/metaprogramming.md#scorecard)). The rest of Batch A has no literal union: Rust and Vale use enums and const generic values (`Foo<true>`); Swift's `ExpressibleBy…Literal` protocols type a literal by context but never put its value in a type; OxCaml has polymorphic variant tags (Ship's standard); SPARK has enumerations and static predicates; Hylo, Koka, Move and Effekt have nothing.

Haskell is the one Batch B language with literal *types* for strings: a `Symbol` is inhabited only at the type level, and a class brings its value down to run time.

```haskell
-- Haskell (real, GHC User's Guide §6.4.16)
data Label (l :: Symbol) = Get
class Has a l b | a l -> b where
  from :: a -> Label l -> b
data Point = Point Int Int deriving Show
instance Has Point "x" Int where from (Point x _) _ = x
instance Has Point "y" Int where from (Point _ y) _ = y
example = from (Point 1 2) (Get :: Label "x")

-- GHC.TypeLits> natVal (Proxy :: Proxy (2 + 3))
-- 5
```

The operator set is closed and small (`+ * ^ - Div Mod Log2`, comparisons, `AppendSymbol`, `ConsSymbol`, `UnconsSymbol`), and there is no union of literals: a run-time `"GET"` has type `String` ([Haskell §1](../languages/haskell/metaprogramming.md#type-level-naturals-and-strings-literal-types)). The provers reach "`"GET"` accepted, `"PUT"` rejected at compile time" by a different route: the literal goes through a restricted conversion whose side condition the checker must discharge.

```idris
-- Idris 2 (sketch, Idris page §2; the error text is modelled on the real Fin one)
data Method = GET | POST

parseMethod : String -> Maybe Method

fromString : (s : String) -> {auto 0 ok : IsJust (parseMethod s)} -> Method
fromString s {ok} = fromJust (parseMethod s)

m : Method
m = "GET"        -- accepted; "PUT" fails with "Can't find an implementation for IsJust (parseMethod "PUT")"
```

Agda does the same with `FROMSTRING`/`FROMNAT` and an instance-provided constraint (`3 : Fin 5` checks `3 ≤ 4`), and encodes a literal type as a Σ-type `Σ String (λ x → x ≡ s)` over codes ([Agda type-system §13](../languages/agda/type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types)); Rocq uses `sig` and number/string notations that only parse; F\* writes `x:string{x = "GET"}` and Z3 decides membership. Typed Racket gives booleans, symbols and keywords singleton types by default and numbers and strings on request (`"GET"`), with no computation over them ([Racket scorecard](../languages/racket/metaprogramming.md#15-scorecard-against-the-six-goals)). Cedar's validator types `true`-sure expressions `True` and `false`-sure ones `False`, internally only. Dafny (`x: int | x == 3` with an obligation), TLA+/Quint and P (enums) have no literal types.

CUE is the one language in the study where a literal, a bound, a regex, an enum and a record type are the same kind of thing: values in one lattice, combined by unification (`&`, the greatest lower bound), so a literal union and a narrowing are ordinary expressions.

```cue
// CUE (real, spec "Bounds", via the CUE overview)
>=0 & <=7 & >=3 & <=10  // >=3 & <=7
2.5 & int & >1 & <5     // _|_

// CUE (real, "How CUE works with OpenAPI")
#Kind: "cat" | "dog" | "goldfish"
```

The page's cost: there is no separate static phase, so "the type of" an expression is the value itself and a field that can never be satisfied is found only by evaluating ([CUE overview](../languages/cue/assessment.md#1-types-are-values-one-lattice-orders-everything)); there is no template-literal parsing and no arithmetic over literal types. PureScript has Haskell's position (type-level `Symbol`, `Int`, `Boolean`, `Ordering` with compiler-solved `Append`, `Cons`, `Compare`, `Add`, `Mul`; no literal-typed values). Elixir's set-theoretic types give singleton atoms with negation and cofinite sets, and no string or number literal types ([Elixir §15](../languages/elixir/metaprogramming.md#15-scorecard-against-the-six-goals)). Ur/Web's only literals are field names, of their own kind `Name`, which can be compared and checked for disjointness but never turned into strings. Julia puts bits values and symbols in type parameters (`Val{3}`, `NamedTuple{(:a, :b)}`), "a performance trap" when misused. Links (nullary variant tags), Nix (`types.enum` checked at evaluation), Terra (enums as Lua tables of constants) and Flix (restrictable variants as sets of enum tags, undocumented) have no literal types.

| Option | Who | Notes |
| --- | --- | --- |
| Every literal is a type; unions of them | TypeScript, Scala | TS has template literals and `infer` parsing; Scala has `ops` arithmetic and `Matches`, no `Capitalize` |
| Singleton as refinement / subtype | Lean `{ s // s = "GET" }`, Bend `{x == v : T}`, Iron `:\|`; Agda Σ-types with `≡`, Rocq `sig`, F\* `x:string{x = "GET"}` (SMT), Idris 2 `Singleton x`; Dafny subset types `x: int \| x == 3` | Proof erased at run time; a union is a membership proof |
| Type-level string, number and char literals with reflection to values | Haskell `Symbol`/`Natural`/`Char`, `KnownSymbol`, `SSymbol`; PureScript `Symbol`/`Int`/`Boolean`/`Ordering`, `IsSymbol`, `Reflectable` | No unions of literals; closed operator set; arithmetic is evaluation only (no commutativity); PureScript has no subtraction class (run `Add` backwards) |
| Every concrete value is its own type, in one lattice with bounds, regexes and records; unions of literals are disjunctions | CUE | No static phase; no template-literal parsing; defaults are a second, parallel lattice |
| Singleton atoms with negation and cofinite sets in set-theoretic types | Elixir | Atoms only; no string or number literals |
| Field names as a kind of their own (`#A :: Name`), compared and proved disjoint but opaque | Ur/Web | Labels written twice (as names and as strings) for JSON, forms and tables |
| Literal accepted through a restricted conversion with a compile-time side condition | Idris 2 `fromString` with `{auto 0 ok : …}`, Agda `FROMSTRING`/`FROMNAT` with instance `Constraint` | Relies on the parser reducing at compile time (Idris: "believed true … not verified") |
| Singletons for chosen literal kinds, no computation | Typed Racket (booleans, symbols, keywords; numbers and strings on request); Cedar validator `True`/`False` | No template literals, no arithmetic |
| Refinement over an unsigned integer only, with a trapping and an `Option` constructor | Blood `type T = uN where …` | Checks proved away or kept as traps; no `str` or signed bases yet |
| Literal union as nominal enum | Lean `inductive`, Zig `enum`, Rattle, C# `enum`, Blood `enum`; Rust, Swift, Vale, Koka, SPARK enumerations | Exhaustive matches; no computation on the text |
| Polymorphic tags (open/closed rows) | Ship `:tag`, OCaml/OxCaml polymorphic variants | No string or number literals |
| Value index in a type | Lean `OfNat`, Zig `[n]T`, `comptime_int`, string *length*; ATS `int(n)` with solver arithmetic; Rust/Swift/Hylo/Vale const or integer generics; Julia `Val{3}`, `SVector{3}`, symbols in `NamedTuple` names | Zig: bytes are not in the type; ATS: no strings; Julia: unchecked, a specialisation per value |
| Literal typed by context, value never in the type | Swift `ExpressibleByStringLiteral` etc. | Literal syntax for user types; no `"GET"` type |
| Range or predicate on a scalar subtype | SPARK `range`, `Static_Predicate` | Nominal; checked by proof or at run time |
| Absent | Unison, Vine (internal `Key(Ident)` only), Rattle, Wing; Hylo, Koka, Move, Effekt; TLA+/Quint, P (enums only); Links, Nix, Terra, Flix | Wing has C-style enums but no pattern matching (#977); `Json.values()` returns `Json` "because at the moment we cannot represent heterogenous arrays" |

Two traps the pages record: TypeScript conditionals distribute over unions implicitly (`IsString<string | number>` is `boolean`), and Scala match types never distribute ([TS](../languages/typescript-effect/metaprogramming.md#conditional-types-if-match-infer-and-accidental-map), [Scala §1.2](../languages/scala3/metaprogramming.md#12-match-types-as-type-functions)).

### 2.3 Mapped and derived structural types

**Same task: `Partial<User>` (and `Pick`).**

```ts
// TypeScript
type Getters<T>  = { [K in keyof T as `get${Capitalize<K & string>}`]: () => T[K] }
type DeepPartial<T> =                                         // (sketch)
  T extends (...a: any[]) => any ? T :
  T extends readonly (infer E)[] ? readonly DeepPartial<E>[] :
  T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T
```

```zig
// Zig: an ordinary function from reflected data to @Struct
fn Partial(comptime T: type) type {
    const info = @typeInfo(T).@"struct";
    const types = blk: {
        var t: [info.field_names.len]type = undefined;
        for (info.field_types, 0..) |F, i| t[i] = ?F;
        break :blk t;
    };
    return @Struct(.auto, null, info.field_names, &types, &@splat(.{}));
}
const UserKey = Pick(User, &.{ .id, .email });       // (sketch) keys typed by std.meta.FieldEnum(T)
```

```scala
// Scala: named tuples from a case class; values map, keys barely
type UserRow     = NamedTuple.From[User]               // (id: Long, email: String, age: Int)
type PartialUser = NamedTuple.Map[UserRow, Option]
type WithTeam    = NamedTuple.Concat[UserRow, (team: String)]
```

```lean
-- Lean, route B (sketch): an elaborator reads the structure and emits a new one
elab "#derive_partial " id:ident : command => do
  let env ← getEnv
  let n := id.getId
  let fields := getStructureFieldsFlattened env n (includeSubobjectFields := false)
  let binders ← fields.mapM fun f => do
    let ty ← liftTermElabM do
      let some proj := env.find? (n ++ f) | throwError "no projection {f}"
      Meta.forallTelescope proj.type fun _ body => PrettyPrinter.delab body
    `(Lean.Parser.Command.structSimpleBinder| $(mkIdent f):ident : Option $ty)
  elabCommand (← `(structure $(mkIdent (n.appendAfter "Partial")) where $[$binders]*))
```

```python
# Bend 2 (sketch): only over a schema value; Rec interprets it
def partial(fs: List<&2, Field>) -> List<&2, Field>:
  List.map(~Field, ~Field, ~opt, fs)

def empty_order() -> Rec(partial(Order())):
  (None{}, (None{}, Unit{}))

law partial_length:                            # its property is a theorem
  for fs: List<&2, Field>
  {List.length(&2, Field, partial(fs)) == List.length(&2, Field, fs) : Nat}
```

```vi
// Vine (sketch): impl search builds the output record P
pub impl object[O, K, I, R, P, PR; Object[O, K, I, R], Partial[R, PR], Object[P, K, Option[I], PR]]: Partial[O, P] {
  fn partial(value: O) -> P {
    let (init, rest) = value as (I, R);
    (Some(init), Partial::partial(rest)) as P
  }
}
```

```python
# Python (sketch): run time only; the checker sees type[BaseModel]
def partial_of(model: type[BaseModel]) -> type[BaseModel]:
    return create_model(
        f"Partial{model.__name__}",
        **{name: (f.annotation | None, None) for name, f in model.model_fields.items()},
    )
```

```csharp
// C# (sketch): a generator writes a nominal type
[GeneratePatch(typeof(Order), nameof(Order.Qty), nameof(Order.Region))]
public partial record OrderPatch;            // generated: int? Qty; string? Region; Apply(Order)
```

Ship has it built in: `sparse { ..T }` (three states, `ensure`s kept) and `Project(T, .a, .b)` ([Ship](../languages/ship/metaprogramming.md#structural-derivations)). Unison rows can't be iterated at all ([Unison](../languages/unison/metaprogramming.md#what-rows-cannot-express)). `Pick` is the separator: TS, Zig and Bend write it (with Batch B, so do Agda's codes, and Haskell's row libraries write `Omit`, below; with Batch C, Ur/Web and PureScript, from the result type); Vine can't (no negation in impl search); Scala can't rename keys. Wing can't express `Partial` or `Pick`: no user generics, and `@type(T)` returns preflight data, not a type it can rebuild ([Wing §4](../languages/wing/metaprogramming.md#4-runtime-type-reflection)). Blood can't either. Its `type UserPatch = partial(User)` was a November sketch that did not ship; a deriver can compute "the fields of `T`, each wrapped" (`std.meta.instantiated_shape`) and write functions over them, but cannot declare a struct for others to name ([Blood §4](../languages/blood/metaprogramming.md#4-functions-on-types-partial)).

No Batch A language has `Partial` as a type function. Rust, Swift and OxCaml get a *named copy* by a derive, attached macro or ppx that reads the declaration's syntax and emits a second declaration (`#[derive(Builder)]` → `FooBuilder`, `struct-patch` → `FooPatch`), "unrelated to the original in the type system (no subtyping, no mapped-type identity)" ([Rust §9](../languages/rust/metaprogramming.md#derived-structural-types-do-not-exist-as-types)). Rust's nearest to a mapped type is a reshaping searched by the trait solver:

```rust
// Rust (real, frunk README): a derive turns each struct into a labelled HList; traits search for a reshape
#[derive(LabelledGeneric)]
struct DeletedUser<'a> {
    last_name: &'a str,
    first_name: &'a str,
    age: usize,
}

//  This would fail at compile time :)
let d_user: DeletedUser = frunk::labelled_convert_from(s_user);

// This will, however, work, because we make use of the Sculptor type-class
// to type-safely reshape the representations to align/match each other.
let d_user: DeletedUser = frunk::transform_from(s_user);
```

Vale's one structural derivation turns a type list into fields; it worked in 0.2 and broke when templates became generics:

```vale
// Vale (real, const-generics-spread post, works in 0.2; commented out on main)
struct Tup<T RefList> {
  _ ..T;
}
// (int, bool, str) is sugar for Tup<RefList[int, bool, str]>, which expands to
// struct Tup { 0 int; 1 bool; 2 str; }
```

Hylo, Koka, ATS, Move, SPARK and Effekt cannot express `Partial` or `Pick` at all. Move's practice shows what that costs for durable data: "a versioned copy of a struct" is a new struct (`ConfigV2`), a new enum variant at the end, or dynamic fields; "a patch" is hand-written setters ([Move](../languages/move/metaprogramming.md#derived-structural-types)). Koka's copy function with optional parameters (`hello/@copy(@this, i : ? int)`) is record update, not a type.

The dependently typed Batch B languages all give the answer Lean's route A and Bend give: describe the record as a *code*, compute types from codes with ordinary functions, and prove things about those functions. Agda's page writes the whole TypeScript set this way, `Pick` included:

```agda
-- Agda (sketch, Agda metaprogramming §2)
data Ty : Set where
  str nat : Ty
  opt : Ty → Ty
  enum : List String → Ty                  -- a literal union

El : Ty → Set
El str        = String
El nat        = Nat
El (opt t)    = Maybe (El t)
El (enum ks)  = Σ String (λ k → k ∈ ks)   -- a string together with a membership proof

Schema = List (String × Ty)
Row : Schema → Set
Row []            = ⊤
Row ((_ , t) ∷ s) = El t × Row s

Partial  : Schema → Schema                 -- mapped type
Partial  = map (λ (k , t) → k , opt t)

Pick : (ks : List String) → Schema → Schema   -- derived structural type
Pick ks = filter (λ (k , _) → k ∈? ks)

partial-length : ∀ s → length (Partial s) ≡ length s   -- provable by induction on s
```

The page names the two gaps: `Row s` is a nested tuple, not a record with field names (dot access needs an indexed family like Lean's `HasCol`), and "there is no in-language path from a user's `record Bucket` to its `Schema`"; that step needs reflection ([Agda §2](../languages/agda/metaprogramming.md#mapped-types-literal-types-derived-structural-types)). Its comparison is the clearest statement of the trade in this document:

| | Codes | Reflection |
| --- | --- | --- |
| Works on user `record`s | no | yes |
| Result is nominal, dot-accessible | no | yes (generated `data`/`record`) |
| Provable properties | yes | no: generated once |
| Runs at | type-checking time, in the logic | type-checking time, in `TC` |

Idris 2 does the same with `Schema = List (String, Type)`, a `Record : Schema -> Type` and a `HasField` proof found by `auto` search, so `get "age" r` is checked statically; "errors read as failed proof searches" ([Idris 2 §2](../languages/idris2/metaprogramming.md#mapped-types-as-functions-on-schemas)). Rocq's `partial` folds over a code list ([Rocq §1](../languages/rocq/metaprogramming.md#computing-record-types-the-universe-pattern)), and F\*'s page lists the same two routes as Lean ([F\* §1](../languages/fstar/metaprogramming.md#mapped-and-derived-structural-types)).

Haskell has no row types and no structural records, so it has three partial answers, none over a plain `data` declaration in one line:

```haskell
-- Haskell (sketch, Haskell metaprogramming §3): higher-kinded data
data User f = User { name :: f String, age :: f Int }
type FullUser    = User Identity
type PartialUser = User Maybe          -- Partial<User>

-- row types (row-types library): Omit as a type family over a row
type UserR    = "name" .== String .+ "age" .== Int
type NameOnly = Rec (UserR .- "age")    -- Omit<User, "age">
```

| Approach | Works on a plain `data` type | Result is a named type | Error quality | Compile cost |
| --- | --- | --- | --- | --- |
| HKD | No: the type must be written with `f` | Yes | Good | Low |
| `Generic` + families (`higgledy`) | Yes | No (`HKD User Maybe`) | Long expanded `Rep` types | Medium-high |
| Row types (`row-types`, `vinyl`) | No: rows are separate types | No | Long type-level maps | High on large rows |
| Template Haskell | Yes | Yes (generates a new `data`) | Errors point at generated code | Low run time, staging cost |

(Table from [Haskell §3](../languages/haskell/metaprogramming.md#partial-pick-omit-attempts-and-their-cost); polymorphic update of a field by name is still not available without a library, because the `HasField` redesign is accepted but unimplemented.) Racket reaches `Partial` only at the level of declarations: a macro reads a struct's static info and emits a new `struct`, but the info lists accessor identifiers, not field names, so the sketch on its page loses them ([Racket §10](../languages/racket/metaprogramming.md#101-static-bindings-are-compile-time-reflection)). Dafny, Cedar, TLA+/Quint and P cannot express `Partial` or `Pick`.

**Rows as a kind: the non-dependent route (added with Batch C).** Ur/Web and PureScript get most of TypeScript's mapped types with no dependent types and no conditional-type unsoundness, by making a record's fields a *row*, a type-level map from labels to types, and computing over rows. Ur/Web has three operators (`$` makes a record type from a row, `++` joins disjoint rows, `map` applies a type-level function to every field) and builds their laws into type equality, so generic code needs no proof terms:

```ur
(* Ur/Web (real, tutorial ch. 2) *)
con r = [A = int, B = float, C = string]
con optionify = map option
val x : $(optionify r) = {A = Some 1, B = None, C = Some "hi"}

fun concat [f :: Type -> Type] [r1 :: {Type}] [r2 :: {Type}] [r1 ~ r2]
           (r1 : $(map f r1)) (r2 : $(map f r2)) : $(map f (r1 ++ r2)) = r1 ++ r2
```

`concat` type-checks only because the checker knows `map f (c1 ++ c2) ≡ map f c1 ++ map f c2`; `[r1 ~ r2]` is a disjointness fact the checker always proves itself ("There is no syntax for writing manual proofs"). The PLDI paper counts what that saved in one case study: 580 disjointness proofs, 13 uses of map distributivity and 5 of map fusion, none written by hand. Iteration in a chosen order is a separate inferred value, a *folder* ([Ur/Web §3](../languages/urweb/metaprogramming.md#3-folders-the-witness-of-field-order)). PureScript gets the same coverage from compiler-solved row relations (`Union`, `Cons`, `Lacks`, `Nub`, `RowToList`) driven by type classes; idiomatic `Partial` is "a subset of the fields may be given", with absent fields absent rather than `Nothing`:

```purescript
-- PureScript (real, purescript-react-basic-dom React/Basic/DOM/Generated.purs, abridged)
div
  :: forall attrs attrs_
   . Union attrs attrs_ Props_div
  => Record attrs
  -> JSX
```

Which TypeScript cases translate, from the two pages' tables ([Ur/Web §6](../languages/urweb/metaprogramming.md#6-typescript-mapped-types-translated), [PureScript §2](../languages/purescript/metaprogramming.md#2-derived-structural-types-typescripts-mapped-types-in-purescript)):

| TypeScript | Ur/Web | PureScript |
| --- | --- | --- |
| `Partial<T>` | `$(map option r)`: natural, but fields stay present as `None` | `Union given missing All`: natural, absent fields absent; or a mapping class for `Maybe` fields |
| `Pick<T, K>` / `Omit<T, K>` | `r --- drop`, `x -- #A`: natural, keys by type annotation | `Record.Extra.pick`, `Record.delete` with `Lacks`: natural, keys from the result type |
| `{[K in keyof T]: F<T[K]>}` | `$(map f r)`: natural | `heterogeneous` `hmap` with a `Mapping` instance: natural |
| `keyof T` as a type | `variant (map (fn _ => unit) r)`: names have no string form | `Variant` over the row; labels as strings via `IsSymbol` |
| Key remapping `` `get${Capitalize<K>}` `` | **Impossible**: no operations on names | Possible with `Symbol.Append`; `Capitalize` by hand per character |
| Filter keys by value type | **Impossible**: no type-level case | Possible with an instance chain |
| Deep partial | **Impossible**: `map` is one level | Possible, verbose |
| `pick(obj, keys)` with run-time keys | **Impossible** | **Impossible** |
| Naming the result (`type Patch = …`) | Yes: `con optionify = map option` | No: "There is no `type Patch r = …` that a user can name"; only a constraint's output |

The trade between them is the one the table shows: Ur/Web keeps parametricity and predictable inference by refusing to inspect names or types ("Ur deliberately has none"), and its errors print the encoding (`map colMeta`, `{(Type * Type)}`, hidden constraints); PureScript can inspect, but each "function" is a relation of instances, and compile time and errors grow with row size (a trivial class over a 200-field row took "about 800 ms" against a 25 ms baseline; React bindings with 100+ props "nearly 2 minutes"; a 120 kLOC codebase reported errors "around 152Kb"; all as reported on Discourse, not re-measured). PureScript's own option is the synthesis: keep the row kind and solver relations, and "in a dependent language make the relations ordinary total functions on rows so results can be *named*" (`type Patch r = map Maybe r`). Ur/Web's question is which of its laws (map fusion, map over `++`, associativity and commutativity of `++`) a dependently typed core's definitional equality must include for generic code over rows to stay proof-free ([Ur/Web overview](../languages/urweb/assessment.md#questions-it-raises)).

The rest of Batch C computes records at run time or at the meta level. Julia's `Base.merge` on named tuples computes the merged field names and types from the two input *types* inside a `@generated` branch, "the closest Julia comes to TypeScript's `A & B` / `Omit<A, K>`", evaluated per type at run time ([Julia §6](../languages/julia/metaprogramming.md#6-generated-functions-code-from-types)). Terra's `__getentries` returns any field list a Lua function computes, including one read from a CSV file at compile time (§2.5). CUE writes `Partial` as a comprehension (`for k, v in #S {(k)?: v}`), but optional and required fields are invisible to `for`, so a mapped type over a schema whose fields are already constraints needs the 2026 `reflect` package on master ([CUE §1](../languages/cue/metaprogramming.md#what-a-comprehension-can-see)). Nix computes sets freely with `mapAttrs` and overlays during evaluation; Links derives a table's writable and insertable rows by a built-in rule (§2.3 table below); Elixir and Flix cannot express `Partial` or `Pick` (Elixir's checker computes map types for `Map.delete` internally, users cannot name them).

**Same task: derive a structural type from a value or declaration.**

```ts
// TypeScript: write once, check without widening, derive
const Routes = {
  getUser:    { method: "GET",  path: "/users/:id" },
  createUser: { method: "POST", path: "/users" },
} as const satisfies Record<string, { method: "GET" | "POST"; path: string }>
type User    = typeof users.$inferSelect   // Drizzle: { id: number; email: string; bio: string | null }
type NewUser = typeof users.$inferInsert   // { email: string; id?: number; bio?: string | null }
```

```csharp
// C#: a projection derives an unnameable structural type; F# anonymous records can widen
var row = new { c.Name, o.Total, Year = o.Date.Year };
```

```fsharp
let d2 = {| d with Z = 3 |}          // copy-and-update can ADD a field
```

```zig
// Zig: struct-of-arrays from a struct; the return type depends on the column named
const ages: []u8 = people.items(.age);                   // `.agee` is a compile error
```

```blood
// Blood (Real, std/meta.blood, abridged): what a deriver may return; the only new type it can
// declare is an enum beside a derived service
pub enum std.meta.DerivePlan {
    Emit { types, pats, exprs, fns: std.Vec<std.meta.ImplFn> },     // one impl of the trait
    Refuse { field: str, reason: str },
    Define { types, pats, exprs, params, return_type, overflow, body },   // `T_for_f` beside a derived fn
    Items { types, pats, exprs, items: std.Vec<std.meta.Item> },   // Layer, Fn, or Type (an enum)
}
```

Blood's sketched `regex("…")` whose named groups became fields did not ship; thermite's regex package compiles patterns at run time (Verified absence, [Blood §3](../languages/blood/metaprogramming.md#3-regexes-whose-captures-are-fields)).

```rust
// Rust (real, sqlx README): the macro prepares the query against a live database during compilation
let countries = sqlx::query!(
        "
SELECT country, COUNT(*) as count
FROM users
GROUP BY country
WHERE organization = ?
        ",
        organization
    )
    .fetch_all(&pool) // -> Vec<{ country: String, count: i64 }>
    .await?;
```

The Rust page calls this "the strongest example in any mainstream language of a type derived from an external system at build time" (F# type providers, §2.5, are the other case in this study; analysis; Batch B adds file-reading routes in Idris 2, Agda and Template Haskell, and Batch C Terra's exotype layouts read from files, see §6). It needs `DATABASE_URL` at build time, or "offline mode" files written by `sqlx prepare`; the result type "cannot be named (due to Rust not officially supporting anonymous records)", so `query_as!` maps into a declared struct ([Rust §10](../languages/rust/metaprogramming.md#sql-checked-against-a-live-database-sqlx)). ATS derives types in one fixed case: each datatype constructor `foo` gets C-facing `foo_pstruct` and `foo_unfold` viewtypes for in-place construction ([ATS](../languages/ats/metaprogramming.md#derived-structural-types-and-derivation)).

```wing
// Wing (tests/valid/struct_from_json.test.w, abridged): the one derivation, struct → JSON Schema, fixed by the compiler
struct Foo { f: str; }
struct Bar extends Foo { b: num; }
let jBar = { f: "bar", b: 10};
let b = Bar.fromJson(jBar);                    // validated against the schema; throws on a mismatch
// generated preflight: Struct._createJsonSchema({$id:"/Bar",type:"object",properties:{b:{type:"number"},f:{type:"string"},},required:["b","f",],description:""})
```

Batch C adds four derivations of this kind. Terra computes a struct's layout lazily, when the checker first needs it, from whatever a Lua function returns, here a CSV header read during compilation: F#'s type-provider idea at the level of raw memory, unchecked and untracked ([Terra §5](../languages/terra/metaprogramming.md#5-exotypes-types-whose-layout-and-behaviour-are-computed)).

```lua
-- Terra (real, PLDI 2014 §3): an exotype's layout read from a file at compile time
Student2.metamethods.__getentries = function()
    local file = io.open("data.csv","r") --e.g. name,year
    local titles = split(",",file:read("*line"))
    local data = split(",",file:read("*line"))
    local entries = {}
    for i,field in ipairs(titles) do --loop over entries in titles
        --is the data a string or an integer?
        local type = tonumber(data[i]) and int or rawstring
        entries[i] = { field = field, type = type}
    end
    return entries
end
```

Ur/Web derives a form handler's parameter type from the fields the form binds: `<textbox{#A}/>` binds `[A = string]`, siblings join their bindings, and `<submit action={handler}/>` requires `handler : $use -> transaction page` for the fields above it ([Ur/Web typed web §2](../languages/urweb/typed-web.md#form-fields-and-handlers); the HTML side is in §2.8 here). Links derives a table's writable and insertable rows from its readable row and constraints, by a built-in rule users cannot extend:

```links
# Links (real, quick-help "Table constraints")
links>
  var t = table "people" with (id:Int, name:String, nationality:String)
                         where id readonly, nationality default from db;
t = (table people) :
  TableHandle((id:Int,name:String,nationality:String),
              (name:String,nationality:String),
              (name:String))
```

CUE derives in both directions between its own definitions and other schema languages: `cue get go k8s.io/api/apps/v1` turns Go API types into definitions, `cue import` reads JSON Schema, OpenAPI and Protobuf (promoting constraints written in Protobuf options into real constraints), and `cue def --out jsonschema` or `openapi+yaml` writes them back, "losing precision only where the other format is weaker". Toward Go it promises an over-approximation: "The generated Go types are guaranteed to accept any value accepted by the CUE definitions, but may be more general" (`string | int` becomes `any`) ([CUE §6](../languages/cue/metaprogramming.md#6-code-generation-to-and-from-other-schema-languages)). Elixir's Ecto is the counter-example: fields are not checked against a schema at compile time even when one exists, "because the schema is another module and checking it would make every query a compile-time dependency on its schema" (§2.5).

The provers derive new declarations with elaborator reflection (§2.10). F\*'s `TypeRepr` splice is the one Batch B example that states the reflect/reify law the floated design asks for ([design.md §6.4](../design.md#64-derivation)) and proves half of it:

```fstar
// F* (real, tests/tactics/Test.TypeRepr.fst)
type test1 (a:Type0) : Type u#123 =
  | A of a
  | B : bool -> int -> test1 a
  | C : int -> string -> list bool -> test1 a
  | D : int -> (int & bool) -> test1 a

%splice[test1_repr; test1_down; test1_up] (TypeRepr.entry (`%test1))

let _ = assert (forall a (x:test1 a). test1_up (test1_down x) == x)
[@@expect_failure] // fuel limitation
let _ = assert (forall a (x:test1_repr a). test1_down (test1_up x) == x)
```

The splice derives a sum-of-products representation type and both conversions; one direction of the round trip holds by SMT, the other fails on fuel, as the test file records ([F\* §1](../languages/fstar/metaprogramming.md#mapped-and-derived-structural-types)). MetaRocq does the declaration-to-declaration step in Gallina over quoted syntax:

```coq
(* Rocq, MetaRocq (real, examples/add_constructor.v, abridged) *)
Polymorphic Definition add_constructor (tm : Ast.term)
            (idc : ident) (type : Ast.term) : TemplateMonad unit
  := match tm with
     | tInd ind0 _ =>
       decl <- tmQuoteInductive (inductive_mind ind0) ;;
       let ind' := add_ctor decl ind0 idc type in
       tmMkInductive' ind'
     | _ => tmPrint tm ;; tmFail " is not an inductive"
     end.

Inductive tm := var : nat -> tm | lam : tm -> tm | app : tm -> tm -> tm.
MetaRocq Run (add_constructor <%tm%> "letin" <% (fun tm' => tm' -> tm' -> tm') %>).
```

As with Lean's route B, "nothing connects `tm'` back to `tm` logically unless the program also generates the proof" ([Rocq §2](../languages/rocq/metaprogramming.md#deriving-a-new-inductive-from-an-old-one-with-metarocq)). Idris 2's compiler test builds `Point1D`…`Point4D` records as `Decl` values and `declare`s them ([Idris 2 §2](../languages/idris2/metaprogramming.md#derived-structural-types)). Three Batch B languages derive types only across a boundary: P generates a Java or C# class per P type, named from abbreviated field names (`PTuple_stts_clnt_lock_lckst_rId`, with `_1` for a collision), so the type alias is lost ([P](../languages/p/metaprogramming.md#derived-structural-types-only-across-the-language-boundary)); Dafny's smithy-dafny generates Dafny skeletons and per-language glue from a Smithy IDL model ([Dafny §5](../languages/dafny/metaprogramming.md#5-code-generation-around-dafny-smithy-dafny)); Cedar's schema-to-host-type generators live outside its repositories (not verified).

| Option | Who | Trade-off |
| --- | --- | --- |
| Key-level mapped types (`keyof`, `as` remap, homomorphic modifiers) | TypeScript | Richest; a second language; `?` can't vary per key in one mapped type (Drizzle intersects two) |
| Rows as a kind with `$`, `++`, `map` and their laws in definitional equality; disjointness proved automatically; order by an inferred folder | Ur/Web | Generic code without proof terms, callers write no types, results nameable; no key remapping, filtering or deep maps; errors print the encoding |
| Compiler-solved row relations (`Union`, `Cons`, `Lacks`, `Nub`, `RowToList`) driven by type classes | PureScript | Covers remapping and filtering too; results only as constraint outputs; cost grows with row size |
| Comprehensions and pattern constraints over a schema value; `&` narrows, spread extends | CUE | One evaluator; `for` cannot see optional or required fields (master `reflect` adds `reflect.Field`) |
| Record types computed from field-name tuples in a type-specialised generator | Julia `@generated` `merge`, `structdiff` over `NamedTuple` | Run time per type; nothing checked |
| Layouts and methods computed lazily by meta-level property functions (exotypes) | Terra `__getentries`, `__methodmissing` | Any shape, recursive types compose; unchecked, termination by convention plus a depth cap |
| Built-in derived rows for one domain (table read/write/insert rows, lens rows) | Links | Not user-definable |
| Over-approximating generation into a weaker host type system | CUE `cue exp gengotypes` | Documented as sound but lossy (`string \| int` → `any`) |
| Reflect to data, compute, reify with builtins | Zig (`@typeInfo` / `@Struct`, same SoA shape both ways) | Short functions; no declarations or error sets in reified types; no law `reify(reflect T) = T` |
| Named tuples + computed members | Scala (`NamedTuple.From`, `Selectable.Fields`) | No macro needed; `selectDynamic` result is a cast |
| Intersection-of-singletons records | Kyo `"name" ~ String & "age" ~ Int` | Order-free, width subtyping; implicit `widen` |
| Universe of codes + meaning function | Lean route A, Bend, Rattle `Fields`/`Variants`; Agda (`El`, `Row`, `Partial`, `Pick`), Idris 2 (`Schema`, `Record`, `HasField` by `auto`), Rocq (`denote`, `Row`), F\* (`denote_typ`) | Provable; every record written twice (type and schema); results are nested tuples, not named records (Agda) |
| Elaborator emits a new declaration | Lean route B; Idris 2 (`Elab` + `declare`), Agda (`unquoteDecl data`), MetaRocq (`tmMkInductive`), Rocq-Elpi, F\* splices, Haskell Template Haskell | Nominal result with dot access; no law linking it to the source type, unless the generator also emits one (F\* `TypeRepr`: one direction proved) |
| Higher-kinded data: the record takes a functor parameter | Haskell (`User Maybe`; `barbies`, `higgledy`) | Only for types written with `f`; every field access unwraps `Identity` |
| Type families over a compile-time shape representation | Haskell `GHC.Generics` (`higgledy`'s `HKD User Maybe`) | Works on plain `data`; result not a named type; long `Rep` errors; super-linear compile cost on large records (`large-records`) |
| Row types as a library (type-level maps, `.+`, `.-`) | Haskell `row-types`, `vinyl` | Anonymous records only, separate from declared types |
| Macro reads a declaration's static info and emits new declarations | Racket (`struct` info via `syntax-local-value`) | Untyped protocol; struct info lists accessors, not field names (`prop:struct-field-info` needed) |
| Types generated per target from one declaration, across a language boundary | P (`PTypes.PTuple_…` in Java/C#), Dafny smithy-dafny (from a Smithy model) | Names generated (P) or a second language (Smithy); nothing derived inside the language |
| Impl search over structural views | Vine | Output inferred at the call; no `Pick`/`Omit` |
| Built-in type formers | Ship (`sparse`, `Project`, `.New`) | Common cases only; no user row functions |
| Generators / type providers | C#, F# | Nominal or erased types; F# providers: no generics |
| Syntax-only derive or macro emits a second named declaration | Rust (`#[derive(Builder)]`, `struct-patch`), Swift (member/peer macros), OCaml/OxCaml (ppx) | Unrelated to the source type; derivers see tokens, not types, so they cannot ask whether a field's type is `Codable`/`Serialize`; OxCaml warns deriving over unboxed types gives "inscrutable type errors" |
| Type-level HList reshaping by trait search | Rust `frunk` (`LabelledGeneric`, `transform_from`) | No new type; compile time and trait-resolution errors instead of field-level messages |
| Proc macro deriving a record from an external system at build time | Rust `sqlx::query!` | Network I/O in the compiler; anonymous result unnameable; offline cache for CI |
| Spread a type list into fields | Vale `..T` (0.2; broken since generics) | Tuples only; no field inspection, pick or omit |
| None; new versions are new declarations | Move, SPARK (nominal `type T2 is new T1`), Hylo, Koka, ATS, Effekt; Cedar (records declared in the schema), TLA+/Quint; Elixir (map types computed only inside the checker), Flix | Hand-written patches and versioned structs |
| Derivers write members and sibling definitions, never record types | Blood (`DerivePlan`: impl, `T_for_f`, service layers and one enum) | Every record declared by hand; derived items are stored and printable (`blood show --expanded`) |
| Run time only | Python (`create_model`, `make_dataclass`); Nix (`mapAttrs`, overlays, option types as values) | Checker learns via plugins, stubs or casts; Nix has no checker |
| One compiler-fixed derivation | Wing (struct → JSON Schema: `fromJson`, `tryFromJson`, `schema()`) | No user codecs, refinements or other interpreters; no new types |

`Option<Option<T>>` matters for PATCH bodies: Ship's `sparse` keeps "absent" distinct from "set to none" (so did Blood's unshipped `partial` sketch); TypeScript's `Partial` collapses them. In Batch C, PureScript's `Union` style keeps "absent" as absence, while its `simple-json` codec "will decode `undefined` and `null` as `Nothing`", a documented trap; Ur/Web's `map option` has no absent fields at all, and its JSON library keeps optional fields as a separate row (`json_record_withOptional`).

### 2.4 Derivation

**Same task: a generic `Show` / encoder for any record or sum.**

```zig
// Zig: walk @typeInfo; inline else turns a runtime tag into a comptime one
.@"struct" => |S| {
    try w.writeAll("{");
    inline for (S.field_names, S.field_types, 0..) |name, F, i| {
        if (F == void) continue;
        if (i != 0) try w.writeAll(",");
        try w.print("\"{s}\":", .{name});
        try encode(w, @field(v, name));
    }
    try w.writeAll("}");
},
.@"union" => |U| switch (v) {
    inline else => |payload, tag| { /* {"tag": payload} */ },
},
```

```scala
// Scala (ours, on the reference's Eq pattern): Mirror + inline; the value side casts
inline def derived[A](using m: Mirror.Of[A]): Show[A] =
  inline m match
    case p: Mirror.ProductOf[A] =>
      lazy val fields = summonAll[m.MirroredElemTypes]
      val labels = constValueTuple[m.MirroredElemLabels].toList.map(_.toString)
      (a: A) =>
        val vs = a.asInstanceOf[Product].productIterator.toList
        labels.lazyZip(vs).lazyZip(fields).map((l, v, s) => s"$l = ${s.asInstanceOf[Show[Any]].show(v)}").mkString(", ")
```

```vi
// Vine (root/debug/Show.vi): recursion over a builtin structural trait, no derive macro
pub impl object[O, K, I, R; Object_[O, K, I, R], Show[I], ShowObject[R]]: ShowObject[O] {
  fn show_object(&object: &O) -> List_[(Show, Show)] {
    let &(init, rest) = &object as &(I, R);
    [(Show::Literal(Object_::key), init.show())] ++ rest.show_object()
  }
}
```

```antt
-- Rattle (library/core/specs/Derive.antt): one generic derive over a reflected Shape, law proved once
abbrev pub derive-Ord :
    (Self : Type 0) (shape : Shape Has-Ord) → (Self → Variants shape) → Derived-Ord Self
derive-Ord Self shape view = record {
  cmp = λ x y. compare orders (λ A (has : Has-Ord A). has.cmp) shape (view x) (view y);
  total =
      on_shape total_order (λ A (has : Has-Ord A). has.cmp) (λ A (has : Has-Ord A). has.cmp)
        (λ A (has : Has-Ord A). has.total) Self shape view;
  …
}
```

```lean
-- Lean (manual, abbreviated): a handler emits syntax whose proofs the kernel checks
elabCommand (← `(instance : IsEnum $(mkIdent declNames[0]) where
                    size := $(quote ind.ctors.length)
                    toIdx $tos:matchAlt*
                    fromIdx $froms:matchAlt*
                    to_from_id := by decide
                    from_to_id := by decide))
```

```lisp
;; Ship: a deriver is a hermetic function Std.Meta.Type -> Std.Meta.Derived; opt-out propagates
(type Secret (meta (Std.derive (Std.Derive.except Std.Wire.Encode)))
  (record (.pin Int)))
(type Vault (record (.owner String) (.secret Secret)))
;> `Std.Json.encode(vault)` needs Vault to have `Std.Wire.Encode`, but `Vault` has none: … it is declared without `Std.Wire.Encode` via `derive` metadata
```

```blood
// Blood (Real, toolchain pkg/http/http.blood): the trait names its deriver, an ordinary function
// from std.meta.Schema to DerivePlan that the compiler interprets under a step budget
@deriver(http.derive_method_cases)
pub trait MethodCases {
    fn count() -> u64
    fn at(i: u64, fallback: Self) -> Self
}

@budget(max_steps = 100000)
pub fn derive_method_cases(s: std.meta.Schema) -> std.meta.DerivePlan {
    let b = std.meta.builder(s)
    let variants = s.variants()
    let target = s.target
    let i = std.meta.param(mut b, 0)
    let at = std.meta.param(mut b, 1)
    let n = variants.len()
    for step: u64 in 0..n {
        let k = n - 1 - step
        let name = variants[k].name
        at = quote { if $i == $k { $target.$name {} } else { $at } }
    }
    let count = quote { $n }
    std.meta.emit(b, [
        std.meta.ImplFn { name: "at", overflow: std.meta.OverflowMode.Default, body: at },
        std.meta.ImplFn { name: "count", overflow: std.meta.OverflowMode.Default, body: count },
    ])
}
```

```blood
// Blood (Real, std/json.blood, anomalyco/thermite tmcli/cli.blood): typed attributes and the
// definitions derived code may name, declared on the trait
@deriver(std.meta.derive_json, attrs: std.json.Attrs, uses: [std.json.lex, std.json.skip_ws, …, std.Default, std.Option])
pub trait std.Json { fn to_json(x: Self, mut out: [u8], mut at: u64); /* … */ }

@derive(cli.Command)
struct tmcli.Args {
    @cli.Command(positional: true) command: Vec<str>
    @cli.Command(last_wins: true) stage: Option<str>
    json: bool
}
```

```ts
// effect: one schema value, many interpreters
const Username = Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(20), Schema.isPattern(/^[a-z0-9_]+$/u))
Schema.toJsonSchemaDocument(Username).schema
await Effect.runPromise(Arbitrary.sampleEffect(Arbitrary.schema(Username), { count: 20, seed: 1 }))
```

```unison
-- Unison: no deriving; universal builtins walk the representation (and are sometimes wrong)
Set.fromList [0, 1, 2, 3] === Set.fromList [3, 1, 2, 0]      -- false: different trees
murmurHash (Some 1)        -- 1217198852676103838
murmurHash (Right 1)       -- 1217198852676103838
```

```rust
// Rust (real, serde.rs "Attributes"): a derive per trait, steered by helper attributes; the format is chosen separately
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]  // <-- this is a container attribute
struct S {
    #[serde(default)]  // <-- this is a field attribute
    f: i32,
}
```

```scala
// Effekt (real, compiler DeriveRepr.scala doc comment): the compiler writes a `repr` for every type, as source
// def default::Pair::repr[A, B](value: Pair[A, B]) { ?A::repr: A => Unit / repr } { ?B::repr: B => Unit / repr }: Unit / repr =
//   value match {
//     case Pair(fst, snd) => repr::constructor("Pair") { repr::field("fst") { repr(fst) }; repr::field("snd") { repr(snd) } }
//   }
```

```effekt
// Effekt (real, stdlib effekt.effekt, abridged): `repr` is an effect, a streamed rose tree a handler interprets
effect repr = repr::tree[repr::Leaf, repr::Kind, Unit]
```

Rust's `serde` splits **data structures** (`Serialize`/`Deserialize`, derived) from **data formats** (`Serializer`/`Deserializer`), joined by a fixed 29-type data model: one derive serves every format, with no run-time reflection. Its costs are one derive per trait ecosystem (`serde`, `borsh`, `schemars`), the orphan rule (a third crate cannot add the derive to a type it does not own) and compile time ([Rust §9](../languages/rust/metaprogramming.md#serde-the-canonical-derived-mapping)). The proc macro sees syntax only, so it adds `T: Trait` to every type parameter, including `PhantomData<T>` fields ("over-strict bounds"). Effekt reaches the same split differently: the compiler derives one structural description per type, and every encoder is a handler of the `repr` effect; field and constructor names only, no types, boxes and existentials opaque, and users cannot write derivers ([Effekt](../languages/effekt/metaprogramming.md#derivation-show-and-repr)). Its stdlib labels this section "Compile-time reflection".

Koka moves derivation into the editor: language-server code actions ("Generate show function", "Generate (==) function", `cmp`, `map`) write ordinary source the user owns, which overloading picks up at every call site and which goes stale when the type changes ([Koka §2](../languages/koka/metaprogramming.md#derivation-as-an-editor-action)). ATS's `#codegen2("fprint", expr, …)` makes `patsopt --codegen-2` print printer source the programmer saves and includes, built from templates so each piece can be overridden ([ATS](../languages/ats/metaprogramming.md#derived-structural-types-and-derivation)). Swift, Hylo and Vale have fixed compiler-synthesized sets: Swift `Codable`/`Hashable`/`CaseIterable` (decode errors print paths, `[0].address.city`); Hylo copy/move/deinit/equality, which follow from whole/part structure; Vale constructors and `drop`, which users can only switch off (`#!DeriveStructDrop`, which is how a struct becomes linear). Move has no deriving but builds in equality, ordering (Aptos 2.2) and BCS encoding for every type, a universal structural codec like Unison's builtins. SPARK has predefined equality, `'Image` and stream attributes, and nothing else.

Bend's only derivation is inside the compiler: `main_pure` reflects the result type, emits Bend source text, parses it back and re-checks it ([Bend §4](../languages/bend2/metaprogramming.md#one-derivation-inside-the-compiler)). Rattle's built-in `Debug` derive proves the exact bytes it prints ([Rattle §3](../languages/rattle/metaprogramming.md#3-built-in-derives-come-with-proofs)). Blood's derivers target **functions** and services as well as types (C# generators also attach to methods, e.g. `[GeneratedRegex]`, as do Rust attribute macros such as `bon`'s `#[builder]` and Swift body and peer macros; none of their pages shows one reading an effect row): `@derive(http.Route)` writes a handler's wire adapter from its signature, `fails` row included ([§2.1](#21-type-level-computation)); a service derive may emit a layer, functions and an enum; and a refined field reaches the deriver with its rule and a derived predicate `holds`, so every derived parser checks it without restating it ([Blood §6](../languages/blood/metaprogramming.md#6-what-real-code-shows-of-the-metaprogramming-surface)). Twenty traits carry derivers (`Eq`, `Show`, `Json`, `Draw`, `cli.Command`, `http.Route`, `verify.Statechart`, `abi.C`, `abi.Metal`, …), with `@derive` used 2,036 times in the public corpus (Verified census). Wing has no user derivation: the compiler's struct → JSON Schema ([§2.3](#23-mapped-and-derived-structural-types)) is the only derived interpreter, and a generic encoder can only be a hand-written walk over `@type(T)` that runs at compile time ([§2.6](#26-runtime-type-reflection)).

Haskell is Batch B's main source for derivation. `deriving Generic` gives each type an associated type `Rep a`, its sum-of-products shape with constructor and field names as type-level `Symbol`s, plus `from`/`to` converting in and out: a compile-time reflect/reify pair. A generic function is a class with one instance per representation constructor, and a `default` method connects it to user types; `DerivingVia` then packages an encoding as a named, reusable strategy that applies only when the two types have the same run-time representation.

```haskell
-- Haskell (real, GHC User's Guide §6.19.3 and §6.6.8, abridged)
class GSerialize f where gput :: f a -> [Bin]
instance (GSerialize a, GSerialize b) => GSerialize (a :*: b) where
  gput (x :*: y) = gput x ++ gput y
instance (GSerialize a, GSerialize b) => GSerialize (a :+: b) where
  gput (L1 x) = O : gput x
  gput (R1 x) = I : gput x

class Serialize a where
  put :: a -> [Bin]
  default put :: (Generic a, GSerialize (Rep a)) => a -> [Bin]
  put = gput . from

newtype Unicode = U Int
  deriving Num  via Int
  deriving Show via (Hex Int)       -- euroSign = 0x20ac shows as "0x20ac"
```

`aeson` is the real-world use (`instance FromJSON Person` with an empty body); its encoding policy (`Options`: renaming, sum tagging) is a run-time record, not a type. The guide warns that the nesting of `:+:` and `:*:` "may not be reliable across different versions of GHC", so a binary encoding derived this way is not stable across compilers ([Haskell §4](../languages/haskell/metaprogramming.md#4-derived-structural-code)).

The provers derive by elaborator reflection, with no `deriving` keyword in any of them, and their derivers can emit proofs the checker verifies like hand-written code. Agda's `deriveEq` (agda-prelude) reads a datatype with `getDefinition` and emits a decidable equality whose type is `Dec (p ≡ q)`, so "a buggy deriver produces a type error, not unsoundness" ([Agda §3](../languages/agda/metaprogramming.md#deriving-via-reflection)). Idris 2's `base` ships elaboration-script derivers for `Show`, `Functor`, `Foldable` and `Traversable` (`treeShow = %runElab derive`); Rocq has `Scheme Equality`, Equations' `Derive NoConfusion`/`EqDec`, Rocq-Elpi's `derive` (equality tests *with* their proofs, parametricity, lenses) and Hierarchy Builder, all kernel-checked; F\* generates printers and parametricity theorems with splices (``%splice[] (derive_printable (`t1))``), and names must be supplied by hand because "desugaring this module occurs entirely before running the metaprograms" ([F\* §5](../languages/fstar/metaprogramming.md#5-derivation)). Racket derives by macro: `struct` yields constructor, predicate, accessors, static info for `match`, printer and equality from one declaration, and `serializable-struct` adds a `deserialize-info` binding ([Racket §11](../languages/racket/metaprogramming.md#11-derivation-in-practice)). Dafny's derivations are fixed in the compiler (discriminators, functional update, structural equality, printing with "no mechanism to override") and `{:autocontracts}` is its one boilerplate generator. TLA+/Quint has one serialization per kind (ITF), Cedar none, and P derives only host-language classes (§2.3).

Batch C has no `deriving` framework that a user can extend except by macro (Elixir) or meta-level code (Terra), and two new shapes. Ur/Web derives codecs *as values over rows*: a record of field codecs and a folder build the record codec, and the JSON key strings are passed by hand because names cannot become strings.

```ur
(* Ur/Web (real, lib/ur/json.urs) *)
val json_record : ts ::: {Type} -> folder ts -> $(map json ts) -> $(map (fn _ => string) ts) -> json $ts
```

PureScript splits derivation in two mechanisms, `Generic` (a sum-of-products with constructor names as `Symbol`s, Haskell's design) for ADTs and `RowToList` recursion for records, "two mechanisms for one job"; and its codec libraries are the two ends of a choice this table does not otherwise show: type-directed (`simple-json`, one codec per type, coherent because orphans are banned) or value-directed (`codec-argonaut`, codecs built from primitives "guaranteed to roundtrip successfully", several per type). Its page's option: derive from the type and prove the round trip as a lemma, "which neither library can do" ([PureScript §2.8](../languages/purescript/metaprogramming.md#28-json-codecs-derived-from-record-types)). Terra derives by ordinary Lua recursion over `getentries()`, emitting Terra quotes; the serializer in the exotypes paper is under 200 lines for both directions and reported "11 times faster than Kryo" ([Terra §9](../languages/terra/metaprogramming.md#9-deriving-code-from-types-a-serializer)). Elixir's `@derive {Jason.Encoder, only: [:name]}` asks a protocol to generate an implementation, but "there is no generic representation of a type (no `Generic`, no `Mirror`), so each deriver reimplements field traversal" ([Elixir §6](../languages/elixir/metaprogramming.md#6-protocols-and-derivation)). Flix derives exactly five traits in the compiler (`Eq`, `Order`, `ToString`, `Coerce`, `Hash`) and nothing else, which its page calls the "No Blessed Library" principle's failure mode in miniature: derivation works only because the compiler knows those traits ([Flix](../languages/flix/metaprogramming.md#derivation)). Julia's nearest is a `@generated` function over a type, or a struct macro (`@kwdef`); Links, Nix and CUE derive no code (CUE's `@go(…)`, `@protobuf(…)` attributes carry codec metadata that tools read and evaluation ignores, §2.8).

| Option | Who | Laws? | Casts / holes | Opt-out |
| --- | --- | --- | --- | --- |
| Reflection loop in the library | Zig `std.json` | Not stated | Duck-typed override (`jsonStringify` found by name) | Override by decl |
| Mirror + `inline` / macros | Scala, Magnolia, Shapeless 3 | No | `fromProduct`/`ordinal` untyped; every deriver casts | — |
| Builtin structural trait views | Vine `Tuple`/`Object`/`Struct`/`Enum` | No | `as` casts between views | Opt in with `#[impl(..)]` picking `#[basic]` impls |
| Handler emits syntax, kernel checks | Lean; Rocq (`Scheme`, Equations `Derive`, Elpi `derive`, Hierarchy Builder) | Yes, checked like user proofs | Handler untrusted; bug → error, not unsoundness | — |
| Elaborator-reflection deriver checked by the same elaborator (no separate kernel) | Agda (`deriveEq` → `Dec (p ≡ q)`), Idris 2 (`%runElab derive`), F\* splices (`derive_printable`, `paramd`) | Agda: proof-carrying output; F\*: only where the splice proves them | Untyped `Term`/`TTImp`; F\*: names supplied by hand | Don't call it |
| Shape as a type (`Rep a`) + `default` methods; encodings as named strategies via representation-equal types | Haskell `GHC.Generics`, `DeriveAnyClass`, `DerivingVia`, `aeson` | No | Representation nesting unspecified across GHC versions; inferred instance contexts surprise | `deriving stock`/`newtype`/`anyclass`/`via` picks the strategy; hand-written instance |
| Declaration macro derives a family of definitions and static info | Racket (`struct`, `serializable-struct`, `define-generics`) | No | Untyped syntax; derivation is whatever the macro author writes | Don't use the form |
| Compiler-fixed members, plus one boilerplate attribute | Dafny (`C?`, `d.(f := v)`, equality, printing; `{:autocontracts}`) | Termination order only | — | None for printing ("no mechanism to override") |
| Generic over a reflected `Shape`, proved once | Rattle | Yes, generically (`on_shape`) | Users can't produce a `Shape` | Says nothing when it can't prove |
| Hermetic deriver function with `Declined(reason)` | Ship | No | Decline reason chained to use site | `Std.Derive.except`, propagates to containers |
| Ordinary function `Schema -> DerivePlan` named by `@deriver(f, attrs:, uses:)`, interpreted in the compiler under `@budget(max_steps)`; output re-type-checked, keyed by deriver/target/trait hashes | Blood | No | Untyped `quote` (`std.meta.Expr`), unhygienic names; `Refuse { field, reason }`; can name only what `uses` lists | Don't write `@derive`; `linear` types refuse every derive |
| Schema value + interpreters | effect `Schema`, ZIO Schema, Pydantic, msgspec | Round trip "not guaranteed" (effect) | Opaque declarations need one annotation per interpreter | — |
| Universal builtins on representation | Unison; Move (BCS, `==`, ordering for every type) | No | Wrong for quotient types (`Set`) | Hand-written `Set.==`; Move: none |
| Source generators | C# (`[JsonSerializable]`, `[GeneratedRegex]`) | No | Additive only; `partial` stubs | Don't add the attribute |
| Prototype: deriver over `dataDeclShape`, instance pinned in caller's hash | Unison PR #6251 / #6238 | No | Untyped `meta.Term` | — |
| One compiler-generated schema per struct; no user derivers | Wing (`fromJson`, `schema()`) | No | `fromJson(j, unsafe: true)` skips validation | — |
| Proc-macro derive over tokens (`syn` parse, `quote!` quasi-quote, spans kept with `quote_spanned!`) | Rust (`serde`, `Debug`, `HeapSize`) | No | Unhygienic, unsandboxed, uncached; over-strict generic bounds; every type shape a hand-written case | Don't derive; orphan rule blocks third parties |
| Syntax-only derivers run as a build step | OCaml/OxCaml ppx (`[@@deriving sexp, compare, fields]`, `ppx_typerep_conv`) | No | Untyped AST; fails on unboxed layouts | Don't attach the attribute |
| Compiler-fixed synthesized conformances | Swift (`Codable`, `Hashable`, …), Hylo (`Movable`, `Copyable`, `Deinitializable`, `Equatable`), Vale (constructor, `drop`, `imm` `==`/`hash`) | No | — | Swift: hand-written `CodingKeys`; Vale: `#!DeriveStructDrop` |
| One compiler-derived structural description, encoders as its handlers | Effekt `repr` (an effect), `show` | No | Names only, no types; boxes opaque; not user-extensible | A user instance takes priority over `default::` |
| Editor code action writes source | Koka LSP ("Generate show/==/cmp/map") | No | Generated code drifts from the type | It is ordinary code |
| External generator prints source to save by hand | ATS `#codegen2` (datcon, datcontag, fprint) | No | Text output, not part of the type system | Override pieces through templates |
| Host-language types generated per backend | P (Java/C# `PTypes`), TLA+/Quint (one ITF serialization per kind; serde derives on the Rust side via `itf-rs`) | No | Generated names (P) | — |
| Codecs as values over rows: a record of field codecs plus an inferred folder | Ur/Web (`json_record`), PureScript `codec-argonaut` (round trip by construction from primitives) | Ur/Web: no; codec-argonaut: round trip claimed by construction, not proved | Ur/Web: key strings passed by hand | Write another codec value |
| `Generic` for ADTs and `RowToList` for records, `derive newtype`; type-directed codecs | PureScript (`genericShow`, `simple-json`) | No | Two mechanisms; point-free `show = genericShow` overflows the stack on recursive types | No orphans: newtype wrappers |
| Meta-level recursion over a type's entries, emitting object-language code | Terra (serializer, AD tapes, RTTI recipe) | No | Unchecked Lua generator | Don't call it |
| Protocol `@derive` implemented by macro code walking struct fields | Elixir (`@derive {Jason.Encoder, only: [:name]}`, `__deriving__/2` from 1.22) | No | No generic representation; each deriver walks fields by hand | `only:` / `except:` options |
| A closed, compiler-known set of derivable traits | Flix (`Eq`, `Order`, `ToString`, `Coerce`, `Hash`) | No | — | Hand-written instance |
| None | Move, SPARK (predefined `=` and `'Image` only); Cedar; Links, Nix, CUE (attributes for external codec tools only) | — | — | — |

### 2.5 Compile-time execution

**Same task: specialize `power` for a known exponent.**

```scala
// Scala: a macro unrolls when n is a constant, else emits a call
inline def powerMacro(x: Double, inline n: Int): Double = ${ powerCode('x, 'n) }
def powerCode(x: Expr[Double], n: Expr[Int])(using Quotes): Expr[Double] =
  n match
    case Expr(m) => unrolledPowerCode(x, m)
    case _       => '{ power($x, $n) }
def unrolledPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  if n == 0 then '{ 1.0 } else '{ $x * ${ unrolledPowerCode(x, n - 1) } }
```

```zig
// Zig (reference, abridged): partial evaluation by the programmer; comptime half runs in the compiler
fn performFn(comptime prefix_char: u8, start_value: i32) i32 {
    var result: i32 = start_value;
    comptime var i = 0;
    inline while (i < cmd_fns.len) : (i += 1) {
        if (cmd_fns[i].name[0] == prefix_char) result = cmd_fns[i].func(result);
    }
    return result;
}
```

```unison
-- Unison (trunk, unreleased): runtime partial evaluation, no quotes
power n x = if n == 0 then 1 else x * power (n - 1) x
-- runtime.ir (specialize power 3):
--   power.specialized#013qo80bla n x = lit = 1; v1 = x Nat.* lit; v2 = x Nat.* v1; x Nat.* v2
```

Wing can't express it. Preflight can compute `n`, and an inflight closure that captures it gets `n` as a JavaScript literal in its bundle, but no code is generated from a value: no quotes, no macros, no partial evaluation.

```ocaml
(* OxCaml [Beta] (real, Jane Street blog 2026-11-06): typed quotes and splices, built and compiled at run time *)
# let rec power_expr n xq =
    if n = 0 then <[1]>
    else <[$xq * $(power_expr (n - 1) xq)]>;;
val power_expr : int -> <[int]> expr -> <[int]> expr @ once = <fun>

# <[ fun x -> $(power_expr 5 <[x]>) ]>;;
- : <[int -> int]> expr =
<[fun x -> Base.( * ) x (Base.( * ) x (Base.( * ) x (Base.( * ) x (Base.( * ) x 1))))]>
```

OxCaml is Scala's staging moved to run time: `Eval.eval` compiles the quote with the compiler as a library, native only, and "a quote can type-check and still fail to compile at eval time" ([OxCaml §4](../languages/oxcaml/metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices)). The `@ once` in the type is a mode: a quote of a computation may be spliced once. Rust can only do the compile-time half of the task when `n` is a `const` (a `const fn` folded by the MIR interpreter); Swift, Hylo, Vale, Koka, ATS, Move, SPARK and Effekt cannot generate code from a value at all. Vale's author names the gap: his 2025 essay reports a regex matcher specialised at compile time in Mojo "10x faster than the normal recursive version", and Valen plans Zig-style `comptime` for it (design only, [Vale §5](../languages/vale/metaprogramming.md#5-compile-time-execution)).

F\* does this task at industrial scale, by partial evaluation before extraction rather than by quotes: `inline_for_extraction` marks combinators that the normalizer inlines and reduces at each use, `noextract` marks code that must never reach the output, and each instantiation becomes a separate first-order C function.

```fstar
// F* (real, Everest perspectives Fig. 3, abridged)
inline_for_extraction noextract
let mk_expand
  (a:fixed_len_alg)
  (hmac:Hacl.HMAC.compute_st a)        // the HMAC implementation is a parameter
  : expand_st a = λ okm prk prklen info infolen len →
  ...
```

The Everest retrospective reports Noise\* as "all 59 protocol variants in the family, in about 40,000 lines of generic, higher-order Low★ and F★ code", specialisable to "more than 3 million lines of C code", and EverParse turning "an interpreter for a DSL of parsers into a compiler, a technique known as a Futamura projection". The cost is that users manage what must reduce, and failures surface at extraction; since 2026 the Custard extractor monomorphises type classes itself ([F\* §4](../languages/fstar/metaprogramming.md#4-partial-evaluation-for-extraction)). Haskell's typed Template Haskell (`[|| e ||] :: Code m a`, spliced with `$$c`) is Scala's typed staging at compile time: well-typed generators produce well-typed code, but `Code` cannot be inspected and cannot build declarations ([Haskell §5](../languages/haskell/metaprogramming.md#typed-template-haskell)). Idris 2's `%transform` swaps a proof-friendly definition for a fast one at code generation, unchecked: the pragma page's own example had a typo ([Idris 2 §5](../languages/idris2/metaprogramming.md#transform-spec-inline)). Dafny folds only constant expressions, Cedar specialises *policies* by typed partial evaluation (§2.9), and TLA+/Quint and P compute nothing at compile time beyond constants and P's test-parameter expansion.

**Staging with a separate meta-language (added with Batch C).** Terra is Scala's task with the generator written in a different, dynamically typed language: `emit` is Lua, `` `a*[…] `` is a Terra quote with a splice, and nothing tells Lua that `emit` returns Terra code of type `double`.

```lua
-- Terra (real, docs/index.md)
function makePowN(N)
    local function emit(a,N)
        if N == 0 then return 1
      else return `a*[emit(a,N-1)]
      end
    end
    return terra(a : double)
        return [emit(a,N)]
    end
end

local mymath = {}
for n = 1,10 do
    mymath["pow"..n] = makePowN(n)
end
print(mymath.pow3(2)) -- 8
```

Three of Terra's choices matter beyond Terra ([Terra §3, §7, §12](../languages/terra/metaprogramming.md#3-the-phase-rule-precisely)). **Eager checking of generated code**: since 2016 every quote and function is type-checked when Lua defines it, so a generator can ask `quote:gettype()` and an error is reported at the generator call that built the bad code; the 2013 and 2014 papers describe the earlier lazy checking, abandoned because errors "tended to get reported very far from the creation of the statement that caused them". **Baked-in cross-stage values**: a Lua value used in Terra is copied in when the Terra code is *defined*, so mutating it afterwards is silently ignored ("`powN` still computes the 4th power"), and a Lua-allocated aggregate becomes a raw pointer constant, which `saveobj` writes into an object file with nothing rejecting it. **Separate evaluation**: "Terra code can execute independently of Lua's runtime", in threads, on GPUs and in saved binaries with no Lua inside, which is the property a shipped runtime closure needs.

Julia does the same task with no quotes at all. Every generic function is compiled once per concrete tuple of argument types, so a value lifted into a type (`Val{3}`, a tuple's length) becomes a constant of that specialisation, and recursion over a tuple type unrolls; `@generated` adds a generator that sees argument *types*, never values, and returns an untyped `Expr` that becomes the method body for those types, cached per specialisation.

```julia
# Julia (real, manual "Generated functions"): the generator runs once per argument type tuple
julia> @generated function sub2ind_gen(dims::NTuple{N}, I::Integer...) where N
           ex = :(I[$N] - 1)
           for i = (N - 1):-1:1
               ex = :(I[$i] - 1 + dims[$i] * $ex)
           end
           return :($ex + 1)
       end;

julia> sub2ind_gen_impl(Tuple{Int,Int}, Int, Int)   # the generator, called on types
:(((I[1] - 1) + dims[1] * (I[2] - 1)) + 1)
```

Generators must be pure and may call only functions defined before them; enforcement is partial ("the runtime system can currently only detect a subset"), and the `if @generated … else … end` form gives a fallback the two branches must agree with, unchecked. Ordinary calls also run at compile time when inference proves them `:foldable`, and users may assert what it cannot prove (`Base.@assume_effects :terminates_locally` folds `fact(12)` to `479001600`), with "undefined behavior" if the claim is false: compile-time execution with no `comptime` keyword, decided by an effect analysis ([Julia §4–6](../languages/julia/metaprogramming.md#4-staging-by-dispatch-and-specialization)). Its page asks whether a dependently typed language could replace both with "a function from types (or type codes) to well-typed terms, total, checked once, with the fallback as its specification".

Terra's [staging comparison](../languages/terra/staging-compared.md) places nine systems on six questions; its conclusions, condensed (its table also covers Zig, Scala 3, Racket, Lean and Wing, compared in §2.9 here):

| | Terra / Lua | MetaOCaml | LMS (Scala) | Julia `@generated` |
| --- | --- | --- | --- | --- |
| Meta-language = object language? | No: dynamic Lua builds static Terra | Yes | Yes (heterogeneous targets) | Yes |
| Quotes typed? | A type once built (`q:gettype()`); no `Code<T>` in Lua | `'a code` | No quotes: stages are types (`Rep[T]`) | No: untyped `Expr` |
| Generated code checked when | Each fragment as it is built (since 2016) | The generator is checked | The generator is checked | When the body is inferred for that type tuple |
| Well-typed generator ⇒ well-typed code | No | Yes | Yes | No |
| Scope extrusion | Detected when the receiving function is checked | "detected already during code generation" | By construction | n/a |
| Later stage shipped? | `.o`/executable with no Lua; pointers baked as addresses | Closed code printed and compiled offline | Generated C/CUDA | No |

Its reading: only MetaOCaml, Scala 3 and LMS check the generator once for all inputs; Terra and Lean check each piece of generated code as it is built; Julia and pre-2016 Terra check only when the code is compiled, "errors can surface far from their cause". The LMS row carries the Terra authors' objection to stages-as-types: "this type-directed staging makes it difficult to know when code will execute" ([staging-compared §3](../languages/terra/staging-compared.md#3-axis-by-axis)). Julia's own page adds a nuance to "only types cross": plain-bits *values* reach a generator when lifted into types (`Val{3}`, `NTuple{N}`).

The other Batch C languages run user code at compile time in three ways. Elixir evaluates every module body at compile time, with full I/O: `@service URI.parse("https://example.com")` runs during compilation and its result is snapshotted into each function that reads it; 1.21 stopped folding `URI.parse/1` because its result "depend[s] on the default ports configured at runtime", which its page calls "a recurring source of bugs" at the phase boundary ([Elixir §4](../languages/elixir/metaprogramming.md#4-compile-time-execution-the-module-body-runs)). Nix has one phase, evaluation, which is the compile time of the build plan; reading a build's output during evaluation (import from derivation) pauses evaluation to build, and is forbidden in Nixpkgs CI. CUE's evaluation is hermetic; files and command-line tags enter only through loader attributes (`@embed(file=…)`, `@tag(name)`). Ur/Web, PureScript, Links and Flix run no user code at compile time; Ur/Web's whole-program compiler specialises functors and closures away ("effectively staging done by the optimiser"), PureScript's optional `purs-backend-es` partially evaluates type-directed code into object spreads, and Flix states the rule as "no code should be executed before main".

**Same task: a macro that duplicates an expression.**

```ship
// Ship: a macro is a function marked `expands`; macro output is unit-tested as syntax
fn twice_code(code: Std.Syntax.Expr): Std.Syntax.Expr = #($(code) + $(code));
fn expands double_expr(expr: Std.Syntax.Expr): Std.Syntax.Expr = twice_code(expr);
#expect.expand(comptime { twice_code(#(5)) }, #(5 + 5))
```

```lean
-- Lean: hygienic quotation; MacroM is pure and can't see types
macro "const" e:term : term => `(fun x => $e)
def x : Nat := 42
#eval (const x) 10           -- 42: the user's x, not the macro's binder
-- `notation "dup!" t => (t, t)` evaluates t twice (limits section)
```

```rattle
// Rattle: macro_rules! may write contracts; $limit is let-bound in the logic, not spliced as text
macro_rules! counters {
    ($($name:ident: $integer:ty, $limit:literal;)*) => {$(
        pub fn $name(count: $integer) -> $integer
            requires { count < $limit }
            ensures { result ≡ count + 1 }
        { count + 1 }
    )*};
}
```

Wing can't express it: no macros, no custom syntax ([Wing §9](../languages/wing/metaprogramming.md#9-dsl-embedding)).

```rust
// Rust (real, Rust Reference "Macros by example"): mixed-site hygiene
let x = 1;
fn func() {
    unreachable!("this is never called")
}

macro_rules! check {
    () => {
        assert_eq!(x, 1); // Uses `x` from the definition site.
        func();           // Uses `func` from the invocation site.
    };
}

{
    let x = 2;
    fn func() { /* does not panic */ }
    check!();
}
```

```move
// Move, Sui (real, Sui Move Reference "Macro Functions"): typed signature, hygienic, arguments substituted unevaluated
macro fun map<$T, $U>($v: vector<$T>, $f: |$T| -> $U): vector<$U> {
    let mut v = $v;
    v.reverse();
    let mut i = 0;
    let mut result = vector[];
    while (!v.is_empty()) {
        result.push_back($f(v.pop_back()));
        i = i + 1;
    };
    result
}

let doubled: vector<u64> = map!(v, |x| 2 * x);
```

Rust's `macro_rules!` resolves locals and labels at the definition site and items at the call site, so exported macros name their own crate through `$crate`; proc macros are unhygienic ("as if the output token stream was simply written inline"). Sui's `macro fun` states the duplication trap Lean's `dup!` shows: arguments are substituted by expression, so `dup!(|x, y| x + y, foo())` calls `foo()` twice unless the macro binds it first. Its signature is typed at the definition and its body "not type checked until the macro is expanded", which gives ad hoc polymorphism generics lack (`>` on any `$T`); lambdas may appear only as macro arguments and never exist at run time ([Move](../languages/move/metaprogramming.md#sui-macro-fun)). Aptos `inline fun` does the same with ordinary syntax and borrow-checks after inlining, so it accepts programs a function cannot. Swift's freestanding expression macro and ATS's `macdef` cover the same task (Swift sandboxed, ATS textual); Hylo, Vale, Koka, SPARK and Effekt have no user macros.

**Hygiene by sets of scopes (added with Racket).** Racket is the reference for how hygiene works, not only that it does. The textbook case is a `swap` used on a variable that has the template's own name:

```racket
;; Racket (real, Racket Guide §16.1.1–16.1.2)
(define-syntax-rule (swap x y)
  (let ([tmp x])
    (set! x y)
    (set! y tmp)))

(let ([tmp 5] [other 6])
  (swap tmp other)
  (list tmp other))
;; expands as if it were
(let ([tmp 5] [other 6])
  (let ([tmp_1 tmp])
    (set! tmp other)
    (set! other tmp_1))
  (list tmp other))          ; => '(6 5)
```

Every binding form and every macro use creates a fresh *scope*; every identifier carries a set of scopes; a reference resolves to the binding with the same symbol whose scope set is the *largest subset* of the reference's own, and two incomparable candidates are an ambiguity error. Before calling a transformer the expander adds a fresh introduction scope to its input and flips it on the output, so syntax the macro introduced carries a scope the user's syntax lacks; a second, unflipped use-site scope, removed again in definition contexts, makes `(m x)` that expands to `(define x 5)` bind the user's `x` ([Racket §5](../languages/racket/metaprogramming.md#5-hygiene-from-first-principles-sets-of-scopes)). Phases and Rhombus's binding spaces are more scopes in the same table (§2.9, §2.8). The switch from "marks and renames" in Racket 6.3 broke 43 of 7,501 test modules and needed changes to 15 of about 200 packages; in return, an unbound-identifier error can list the identifier's scopes and the bindings connected to them. Hygiene is broken on purpose by giving a generated name the context of the identifier the user wrote (`struct` defining `posn-x`).

`syntax-parse` adds the error half: each pattern variable can carry a named syntax class, and the matcher reports the failure that made the most progress, so none of these messages is written by hand.

```text
;; Racket (real, syntax/parse §1.1, recorded output)
> (mylet (a 1) (+ a 2))
mylet: expected binding pair
  at: a
  in: (mylet (a 1) (+ a 2))
  parsing context:
   while parsing sequence of distinct binding pairs
    term: (a 1)
```

The rest of Batch B sits between Lean and Rust. Haskell's TH quotes resolve names at quote time (`'f`, `''T`), but `[| x |]` silently lifts a local by serialisation (`tardy x = [| x |]` elaborates to `[| $(lift x) |]`). Agda's macros "are not hygienic in Lean's sense": they build de Bruijn terms against the current context, so capture is a shifting problem the author must get right ([Agda §3](../languages/agda/metaprogramming.md#macros)). Idris 2's quotations are typed only as `TTImp` ([Idris 2 §3](../languages/idris2/metaprogramming.md#quotation)). Rocq's notations substitute variables with no macro scopes but print as well as parse; F\*'s static quotes build terms, not text, and are deliberately unable to inspect a function argument's syntax (§2.7). TLA+ operators are macros by definition ("Every application of `F` is replaced with its body", Apalache). Dafny, Cedar and P have no macros.

Batch C adds the most-used macro system in the study and two cheaper hygiene schemes. Elixir code is three-element tuples (`quote do: sum(1, 2, 3)` is `{:sum, [], [1, 2, 3]}`), and hygiene tags each variable with the module context it was written in, with `var!` as the explicit opt-out:

```elixir
# Elixir (real, "Macros" guide)
defmodule Hygiene do
  defmacro no_interference, do: quote(do: a = 1)
  defmacro interference,    do: quote(do: var!(a) = 1)
end

defmodule HygieneTest do
  def go do
    require Hygiene
    a = 13
    Hygiene.no_interference()
    a                      # => 13
  end
end
```

The guide states three guarantees: macros are hygienic, lexical ("impossible to inject code or macros globally … you need to explicitly `require` or `import`") and explicit (no parse transforms); and its own advice comes first: "`data > functions > macros`" ([Elixir §3](../languages/elixir/metaprogramming.md#3-macros-and-hygiene)). Julia renames locals assigned in the result, resolves free names in the macro's module, and leaves `esc(…)` to the call site; "Getting the hygiene rules correct can be a formidable challenge", and the current resolver has "known design bugs" being replaced by JuliaLowering.jl (not yet default) ([Julia §2](../languages/julia/metaprogramming.md#2-macros-and-hygiene)). Terra quotes are hygienic by renaming at specialisation, with `symbol(type)` to make one quote's variable visible to another, and a Terra macro receives its arguments as *typed* quotes, so it can branch on `num:gettype()` but duplicates an effectful argument (`times2(up())` runs `up()` twice). Elixir's and Julia's macros see syntax, never types (Elixir: "Ecto cannot check a field's type at compile time"). Ur/Web, Links, PureScript, Nix, CUE and Flix have no user macros; Flix's principles say a macro system may come "some day, but so far there has been little need".

**Hermeticity.**

```lisp
;; Ship: comptime has a closed row of four read-only services; reads go into closure_hash
;> a `comptime` may perform Std.Asset.Build.Service, Std.Build.Service, Std.Codebase.Read.Service and Std.Files.Read.Service, but `Std.Console.Service.print("hi")` performs Std.Console.Service
(let greeting (comptime (Std.Console.Service.print "hi")))
```

```text
// Blood (Real, compiler diagnostics): check-time code may use no services at all
a `const` initializer must be a constant expression: literals, other `const`s, and calls the eval stage can run with no `needs` and no allocation
`provide { ... }` wires services at run time, so it cannot appear inside a `const`: move the wiring into `main` or the function that needs the service
derive expansion did not settle within 8 rounds
```

```lean
-- Lean (sketch): command elaborators have full IO; Lake doesn't see the read
elab "#resource_from_json " path:str : command => do
  let raw ← IO.FS.readFile path.getString                  -- compile-time IO
```

```ts
// TypeScript, Bun macro: runs in the bundler with IO; node_modules can't invoke macros
import { commit } from "./git.ts" with { type: "macro" }
console.log(`built from ${commit()}`)      // → console.log(`built from 3ee3259…`)
```

```wing
// Wing (sketch, documented features): preflight is a Node program run by `wing compile`; I/O is allowed
bring cloud;
bring fs;
let names = fs.readJson("./queues.json");       // file I/O at compile time
for name in Array<str>.fromJson(names) {         // (Array.fromJson is on the roadmap, #1796)
  let q = new cloud.Queue() as name;             // one resource per entry
  q.setConsumer(inflight (m: str) => { log(m); });
}
```

```text
// Swift (real, TSPL "Macros"): macro implementations are separate programs run without file or network access
- The AST passed to a macro implementation contains only the AST elements that represent the macro,
  not any of the code that comes before or after it.
- The macro implementation runs in a sandboxed environment
  that prevents it from accessing the file system or the network.
```

```text
// Rust (real, Rust Reference "Procedural macros"): the opposite choice
Procedural macros run during compilation, and thus have the same resources that the compiler has. […]
Because of this, procedural macros have the same security concerns that Cargo's build scripts have.
```

Swift and Rust are the two ends of hermeticity with the same mechanism (a compiled program that rewrites syntax). Swift isolates each macro in a sandboxed plugin process and requires peer and member macros to declare the `names:` they introduce, so name lookup needs no expansion; SE-0382 adds that the expansion context "provides a mechanism for the compiler to track what information the macro actually queried" ([Swift §4](../languages/swift/metaprogramming.md#4-macros)). Rust's proc macros and `build.rs` run unsandboxed, are also run by rust-analyzer when a project is opened, are trusted by Verus, and their derive output "is not currently cached"; `sqlx` is the payoff (a live database queried at build time) and `watt` (proc macros as sandboxed WebAssembly) the community's answer ([Rust §2](../languages/rust/metaprogramming.md#running-arbitrary-code-at-build-time)). Rust's `const fn` is the hermetic layer: no I/O, no traits on stable, and a panic is a compile error, so `const { assert!(N.is_power_of_two()) }` is a per-instance static assertion. Move constants, SPARK static expressions and Swift's literal expressions fold only arithmetic.

Batch B adds a third position between "pure" and "anything": Racket lets compile-time code do anything but isolates the part the runtime can undo. A module used at compile time is instantiated afresh for each module expansion, and "Any effects of the instantiation of the module's phase 1 due to compilation on the Racket runtime system are discarded" (Reference §1.1.9.2), so "no module can detect whether a module it requires is already compiled". The guarantee covers internal effects only: "If these modules were changed to store the value of `b` in a file on the filesystem, then the program would only display 2" ([Racket §6.5](../languages/racket/metaprogramming.md#65-the-separate-compilation-guarantee)). The provers split the other way: Rocq's Gallina computation is pure and total and needs no sandbox, while tactics and OCaml plugins can do anything; F\*'s tactics are an effect (`Tac`) that "cannot be run directly", to keep pure computation sound. Their I/O doors differ in how they are guarded:

```agda
-- Agda (real, manual "Reflection", abridged): an allow-listed executable at type-checking time; needs --allow-exec, forbidden by --safe
macro
  echo : List String → Term → TC ⊤
  echo args hole = do
    (exitCode , (stdOut , stdErr)) ← execTC "echo" args ""
    unify hole (lit (string stdOut))
```

Idris 2's `ReadFile`/`WriteFile` primitives (v0.7.0, "allowing the support for type providers and similar stuff") are unguarded, and its page found no dependency tracking for them; Template Haskell's compile-time I/O "is unchecked and untracked unless the splice calls `addDependentFile`" ([Haskell §5](../languages/haskell/metaprogramming.md#what-th-costs)). Agda is the only language in the study that gates compile-time execution with an allow-list of programs (analysis); its page notes the build does not track the calls either (unverified beyond the absence of a documented mechanism).

Batch C puts the two ends side by side again. Terra's Lua has full I/O at compile time (`io.open`, `io.popen("uname")`), "unrestricted, uncached, unrecorded". Elixir's module bodies and macros also do anything, but Mix tracks what a file depends on and classifies each edge as **compile**, **export** or **runtime**, so it knows what to recompile:

```elixir
# Elixir (real, mix xref docs)
defmodule A do
  @hello B.hello()          # compile-time dependency on B (and transitively on C)
  def hello, do: @hello
end
defmodule B do
  def hello, do: "hello"
  def world, do: C.world()  # runtime dependency on C
end
```

"If `C.world/0` changes, `B` is marked as stale … but anything that depends on `B` at compile-time has to recompile, and that includes `A`." Every macro use is a compile-time dependency, which is why its DSLs move checks into a later hook (§2.8) and why `Macro.expand_literals` exists ([Elixir §12](../languages/elixir/metaprogramming.md#12-compile-time-tracers-and-dependency-tracking)). Julia's generators "can only read global constants, and cannot have any side effects", by contract. CUE's evaluation is hermetic by design, and Nix's is pure except for a few documented impurities and import from derivation; Flix, PureScript, Ur/Web and Links run no user code at compile time.

| Mechanism | Who | Sees types? | IO | Cached / invalidated by |
| --- | --- | --- | --- | --- |
| `comptime` over ordinary code | Zig, Ship | Yes (types are values) | Zig: none (`@embedFile`/`@import` only; IO in `build.zig`); Ship: four read services | Zig: memoized on argument values; Ship: reads recorded in `closure_hash` |
| Derivers as ordinary functions interpreted in the compiler (no `comptime`, no `macro`) | Blood | Yes, as `std.meta.Schema` data | None: "attribute function needs services" is an error; `@budget(max_steps = N)` per deriver | Derived rows keyed by target and trait hashes (Real); reuse on (deriver, target, trait) hash Inferred, medium; fixed point capped at 8 rounds |
| `const` evaluation | Blood | No | None: "no `needs` and no allocation"; `provide` refused inside a `const` | Not described |
| Quotes + splices | Scala, Ship, Blood, Lean, Unison PR #6251 | Scala macros yes; Lean `MacroM` no; Blood's `quote` yields an untyped `std.meta.Expr` handle | Scala macros: unrestricted JVM; Blood: none | Scala: compilation rounds, no content cache |
| Elaborators / tactics | Lean (`TermElabM`, `CommandElabM`) | Yes | `CommandElabM` full IO, invisible to Lake | `meta import` tracks compiled-code dependencies |
| Elaborator reflection in one monad (§2.10) | Idris 2 `Elab` (`%runElab`, `%macro`), Agda `TC` (macros, `unquoteDecl`, tactic arguments) | Yes (`Check`, `GetType`; `inferType`, `normalise`) | Idris: `ReadFile`/`WriteFile`, untracked; Agda: `execTC` of allow-listed executables, outside `--safe` | Not described; metaprograms interpreted ("large reflective proofs are slow", Agda) |
| Tactics as a user effect in the same language; splices; compiled plugins | F\* `Tac` (`assert … by`, `%splice`, `--codegen Plugin`) | Yes (`inspect`, `lookup_typ`) | `Tac` only; plugins are compiled code | A stale plugin "silently keeps old behaviour" |
| Several tactic and metaprogramming languages beside a pure core | Rocq (Ltac, Ltac2, SSReflect; MetaRocq, Rocq-Elpi, OCaml plugins); `Compute`/`vm_compute`/`native_compute` for pure evaluation | Yes | Gallina none; Ltac2 printing and state; OCaml plugins anything | `AllocLimit` (9.3); unstable OCaml API |
| Template Haskell quotes and splices, with explicit level imports (9.14) | Haskell | Yes (`reify ''T`) | Arbitrary in the `Q` monad; tracked only via `addDependentFile` | Splices run in GHC's bytecode interpreter; cross-compilers run them on the target |
| Macros at phase 1 with per-expansion module instances | Racket (`define-syntax`, `begin-for-syntax`, `syntax-parse`) | Syntax with bindings; types only inside Typed Racket's own checker | Arbitrary; internal effects discarded per expansion, file and network I/O not tracked | `raco make` tracks module file dependencies |
| Partial evaluation of marked combinators before extraction | F\* (`inline_for_extraction`, `noextract`, `normalize_for_extraction`, Custard monomorphisation) | Yes | No | Failures at extraction time |
| Constant folding / test-parameter expansion only | Dafny (compile-time constants), P (cross product of `param` values, n-wise reduction), TLA+/Quint (constant definitions, `ASSUME`) | — | No | — |
| `inline` + `compiletime` | Scala | Yes | No | Retyped at each use |
| Templates checked once | Bend `~` | Opaque parameters | No | Instance keyed by argument syntax tree |
| `macro_rules!` | Rattle | No (tokens) | No | `--max-macro-depth` |
| Source generators, interceptors | C# | Semantic model | Additional files | Incremental pipeline, value equality |
| Type providers | F# | Static parameters | Yes (files, URLs) | IDE reruns on invalidation |
| Build-tool transformers and macros | TS (ts-patch, ttsc, Bun, Babel) | ts-patch: checker | Yes | Per tool |
| Unproved const interpreter | Rattle | — | No | Results trusted, not proved |
| Build-time net normalization | Vine backend | — | No | Interaction limit |
| Preflight: a whole program whose result is a construct tree, synthesized to infrastructure and bundles | Wing | Yes; `@type` is preflight-only | Full Node (`fs`, `util.exec`, `util.env`) | Caching not described; no termination or reproducibility guarantee |
| `macro_rules!` (mixed-site hygiene); declarative attribute/derive forms nightly | Rust | No (tokens) | No | `#![recursion_limit]` |
| Proc macros (`syn` + `quote`) | Rust | No (tokens of the annotated item only) | Unrestricted, unsandboxed; run by the IDE too | Not cached ("expansion of derive proc macros is not currently cached") |
| `build.rs` | Rust | No (generates text into `OUT_DIR`) | Unrestricted; "should not modify any files outside of that directory", unenforced | `cargo::rerun-if-changed` |
| `const fn` on the MIR interpreter (shared with Miri), evaluated for the target | Rust | Yes (`TypeId`, `size_of`; `type_info` nightly) | None | Per constant / per monomorphized instance |
| Sandboxed out-of-process macro plugins over swift-syntax; roles declare introduced names | Swift | No (syntax; arguments type-checked against the signature) | None (no files, no network) | Expansion context can record what a macro queried (SE-0382) |
| Literal expressions, `@section` constants | Swift (SE-0531 experimental, SE-0492) | — | No | — |
| Call-site macros with typed signatures, body checked per expansion | Move (Sui `macro fun`, Aptos `inline fun`) | Signature yes, body after expansion | No | — |
| Constant folding over primitives | Move, SPARK (static expressions), Hylo (`Folding` pass, an optimization) | — | No | — |
| ppx (untyped AST rewriters), `ppx_template` (one copy per mode/kind/alloc) | OCaml / OxCaml | No | Arbitrary OCaml at build time | Per build tool (dune) |
| Static evaluation of layout-polymorphic code (`static` mode, "slambda") | OxCaml [Alpha] | Layouts | No | — |
| Templates resolved first-fit by lexical scope; `#define`, `macdef` | ATS | Templates yes; macros no | No | Instance compiled per use; missing instance found at C generation |
| Compiler-fixed derivations and editor code actions only | Koka, Effekt, Vale, Hylo, SPARK | — | — | Koka: `--buildcfg` conditional imports; Effekt: `?sourcePosition`/`?callId` filled by the compiler |
| A separate dynamic meta-language sharing lexical scope; escapes at definition, macros with typed quotes at type checking | Terra (Lua) | Yes, of each quote once built (`gettype`); the generator itself is never checked | Unrestricted Lua I/O | Not cached; values baked at definition; LLVM compilation lazy |
| Specialisation per concrete type tuple; `@generated` over types; constant folding of calls proved (or asserted) `:foldable` | Julia | Types only (`@generated`); typed IR for compiler plugins | Generators: none, by contract, partly checked | Per method instance; invalidated by new methods (world age, §2.9) |
| Macros over a quoted tuple AST; module bodies evaluated at compile time; life-cycle hooks (`@before_compile`, `@on_definition`, `@after_compile`, `@after_verify`) | Elixir | No (syntax only) | Arbitrary | Mix's compile/export/runtime dependency graph; tracer events; `mix xref explain` |
| Evaluation is the build plan's compile time; import from derivation suspends it to build | Nix | Values only (no static types) | Pure except documented impurities; IFD builds | Store paths by hash; IFD forbidden in Nixpkgs CI |
| Hermetic evaluation; values injected by loader attributes | CUE (`@embed`, `@tag`, `@if`) | Types are values | None in evaluation; tasks run outside, in `cue cmd` | Not described |
| No user code at compile time; whole-program specialisation or an optimising backend | Ur/Web, PureScript (`purs-backend-es` inline directives), Links, Flix | — | — | Ur/Web: a well-typed program can still fail to compile when a closure cannot be eliminated |

Phase separation is explicit in two places among the original thirteen (Batch A adds three markers, Batch B two phase systems and Batch C three more markers, below): Lean's `meta` declarations may call only `meta` code and a function used in both phases is imported twice ([Lean](../languages/lean4/metaprogramming.md#the-meta-phase)); Scala suspends a file that calls a not-yet-compiled macro to a later round ([Scala §3.3](../languages/scala3/metaprogramming.md#33-macros-anatomy-and-compilation-rounds)). Wing makes the phase part of every function type, but its second phase runs after deployment, not in the compiler: [§2.9](#29-deploy-time-as-a-stage-wings-preflight-and-inflight). Batch A adds three markers. Swift and Rust compile macro implementations for the host, not the target, as separate programs (Rust's `const fn`, by contrast, evaluates "in the environment of the compilation target", so `usize` is 32 bits for a 32-bit target). Rust's nightly reflection marks functions callable only during const evaluation `#[rustc_comptime]`, a stage annotation on a function ([§2.6](#26-runtime-type-reflection)). Move's Sui compilation modes are a formal include set over declarations (`#[mode(test)]`, `#[mode(spec)]`), and "Enabling any mode (including test) mean the build is not publishable", so test-only and spec-only code cannot reach the chain ([Move](../languages/move/metaprogramming.md#attributes-and-compilation-modes)).

Batch B adds the two most developed phase systems. Racket's phase tower (§2.9; Flatt, ICFP 2002) is the fullest: each binding lives at an integer phase, imports shift phases (`for-syntax`, `for-template`, `for-meta n`, `for-label`), and a reference at the wrong phase is an unbound-identifier error. Template Haskell has the same problem one level at a time: a function used in a top-level splice must come from another module ("the stage restriction"), and a declaration splice cuts a module into groups that see only earlier groups, which the guide shows changing run-time behaviour through instance visibility. GHC 9.14 replaced implicit cross-stage persistence with explicit levels on imports, which is Lean's `meta import` and Racket's `for-syntax` in Haskell syntax:

```haskell
-- Haskell (real, GHC User's Guide §6.13.4)
{-# LANGUAGE TemplateHaskell, ExplicitLevelImports #-}
import splice A (makeFunction)   -- level -1: only in splices; compiled to object code first
import B (normalFunction)        -- level 0: ordinary code; only needs type checking first
import quote C (runtimeValue)    -- level 1: only inside quotes

$(makeFunction "generatedFunction")
y = $(bar 42)                    -- Error: bar imported at level 0 but used at level -1
```

The proposal's motivation is cost: implicit persistence forced every import to be compiled to object code before any TH module, linked compile-time-only libraries into the binary, and in cross-compilation "all splices are executed on the target even though compilation takes place on a separate host" ([Haskell §5](../languages/haskell/metaprogramming.md#explicit-level-imports-ghc-914)). F\* separates by effect and by attribute instead (`Tac` code cannot run from pure code; `noextract` keeps compile-time-only code out of the output), and Dafny's ghost code is erased by a checked flow rule, the specification-language version of a phase.

Batch C adds three more markers. Terra's phase rule is formal (PLDI 2013's *Terra Core*, with separate judgments for evaluating Lua, specialising Terra and running Terra) and one lexical scope spans both stages: a bare name in Terra code is an escape, so Lua tables are Terra namespaces and a Lua `if` is conditional compilation, at the price of "mutation after definition is silently ignored; order of definition matters". Elixir's `@after_verify` is a stage *after* all modules compile, re-run when runtime dependencies change, so a check that needs another module's definitions (a router, a component's attributes) does not turn that module into a compile-time dependency (§2.8). Julia's world age is a stage rule *inside* run time: code defined by `eval` is invisible to already-running code until a defined point (§2.9).

### 2.6 Runtime type reflection

**Same task: list a record's fields and their types while the program runs.**

```csharp
// C#: reified generics; build types at run time
Type t = typeof(Dictionary<string, List<int>>);
t.GetGenericArguments()[1];            // List`1[Int32]
typeof(List<>).MakeGenericType(typeof(Guid));
foreach (var p in typeof(Order).GetProperties())
    Console.WriteLine($"{p.Name}: {p.PropertyType}");
```

```python
# Python: annotations are live objects
get_type_hints(f, include_extras=True)   # {'x': Annotated[int, 'metadata'], ...}
get_origin(dict[str, int]) is dict;  get_args(dict[str, int]) == (str, int)
Order.model_fields["qty"]          # FieldInfo(annotation=int, metadata=[Gt(gt=0)], ...)
```

```zig
// Zig (sketch): no runtime Type; a library generates a rodata table per described type
fn describe(comptime T: type) *const TypeDesc {
    return comptime blk: {
        /* for each field: name, @offsetOf, @sizeOf, kind, describe(F) */
        const final = fs;
        break :blk &TypeDesc{ .name = @typeName(T), .size = @sizeOf(T), .fields = &final };
    };
}
```

```ts
// TypeScript: erased; Deepkit emits types as bytecode, effect keeps a schema AST
typeOf<{ id: number }>()          // { kind: ReflectionKind.objectLiteral, types: [ … ] }
const back = SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(json), { revivers: [] })
const Person = Schema.make<Schema.Codec<{ readonly name: string }>>(back.ast)   // static type re-asserted by hand
```

```scala
// Scala: erasure; TypeTest replaces ClassTag; names via Product
def f[T: Typeable]: Boolean = "abc" match
  case x: T => true
  case _    => false
```

```lean
-- Lean: a monomorphic Name tag is the whole of it
structure Order where (id : Nat) (qty : Nat)
  deriving TypeName
def d : Dynamic := Dynamic.mk (Order.mk 1 2)
#eval (d.get? Order).map (·.qty)   -- some 2
```

```vi
// Vine: only through a bound in the signature, only where the content is visible
pub impl opaque[O; Opaque[O]]: Show[O] {
  fn show(&_opaque: &O) -> Show { Show::Literal("<{Opaque::name[O]}>") }
}
```

```unison
-- Unison: constructors carry type refs; Any and Value carry no type
type Failure = Failure Link.Type Text Any
(unsafeExtract (Any "nay!")) Nat.+ 42   -- 41: wrong type, no error, garbage result
```

```wing
// Wing (docs/by-example/36-reflection.md, abridged): @type(T) is typed as a preflight value, so it runs at compile time
let generateJsonSchema = (structType: std.reflect.Type): str => {
  if let st = structType.asStruct() {
    for name in st.fields.keys() { let var field = st.fields[name].child; /* … */ }
  }
  throw "input must be a struct type";
};
struct User { name: str; age: num; email: str?; }
log(generateJsonSchema(@type(User)));      // printed by `wing compile`; inflight values are plain JS with no Wing type
```

```swift
// Swift (real, Apple docs "Mirror"): metadata for every type; Mirror reads a value's children
struct Point {
    let x: Int, y: Int
}
let p = Point(x: 21, y: 30)
print(String(reflecting: p))
// Prints "▿ Point
//           - x: 21
//           - y: 30"
```

```rust
// Rust nightly (real, core::mem::type_info doc tests): reflection that runs only in const evaluation
#![feature(type_info)]
use std::any::TypeId;

struct Point {
    x: u32,
    y: u32,
}
assert_eq!(const { TypeId::of::<Point>().field(0, 0).type_id() }, TypeId::of::<u32>());
assert_eq!(
    const { TypeId::of::<Point>().field(0, 0).name() },
    "x",
);
```

```move
// Move, Aptos (real, aptos-stdlib type_info.move): the VM keeps types because generics index storage
struct TypeInfo has copy, drop, store {
    account_address: address,
    module_name: vector<u8>,
    struct_name: vector<u8>,
}
public native fun type_of<T>(): TypeInfo;
/// Example: 0x1::coin::CoinStore<0x1::aptos_coin::AptosCoin>
public native fun type_name<T>(): String;
```

Swift is the batch's only language with field enumeration at run time, read-only: no methods, no conformance listing, no construction from metadata. Opt-in reflection metadata (SE-0379, SE-0385) was returned for revision, and Embedded Swift drops `Mirror` ("intentionally unsupported long-term"), the .NET trimming tension again (analysis; [Swift §6](../languages/swift/metaprogramming.md#type-reflection)). Rust's 2026 goal puts reflection at compile time as procedural const code over opaque ids ("We picked const fn in general evaluation over associated const based designs that are equally expressive but are essentially a DSL"), privacy-respecting, and read-only: it can walk `Point`'s fields to produce a serializer but "cannot produce `Partial<Point>` as a new type". It can emit run-time tables (`variant_getter`), Zig's `describe(T)` pattern. Its motivation is the orphan problem behind derives: a serialization crate today works only on types whose authors added its derive ([Rust §8](../languages/rust/metaprogramming.md#8-compile-time-reflection-the-2026-work)). On stable Rust, run-time reflection is `TypeId`, `Any` and `type_name`, plus derived descriptors (`facet`'s `SHAPE` constant drives a dozen formats from one derive). Move keeps full type identity at run time because generic types key storage; Sui's `with_defining_ids` / `with_original_ids` distinguish the package that defined a type from the upgrade that introduced it. Hylo's type witness is a run-time object holding only size and alignment today, which its page notes "could support reflection with no new machinery" if extended (Implemented). Koka keeps only handler tag strings, Effekt only a JS/Chez-only `genericShow`; Vale (vtables), ATS (erased to C) and SPARK (`'Image`, `'Tag`, bounds; streams excluded from SPARK) have no structure at run time. OCaml/OxCaml has a derived `Typerep.t` value and `Obj` tags.

Batch B brings two designs not seen before. Haskell's `TypeRep a` is *type-indexed*: comparing two representations returns a proof of equality that the type checker uses in that branch, so a dynamic check produces a static fact and `Data.Dynamic` needs no `unsafeCoerce` in user code.

```haskell
-- Haskell (real signatures from Type.Reflection; fromDyn is a sketch from the Haskell page)
typeRep    :: forall {k} (a :: k). Typeable a => TypeRep a
eqTypeRep  :: forall k1 k2 (a :: k1) (b :: k2). TypeRep a -> TypeRep b -> Maybe (a :~~: b)

fromDyn :: forall a. Typeable a => Dynamic -> Maybe a
fromDyn (Dynamic rep x) = case eqTypeRep rep (typeRep @a) of
  Just HRefl -> Just x          -- here GHC knows x :: a
  Nothing    -> Nothing
```

A `TypeRep` describes constructors and applications, not fields; field names at run time need `deriving Data` (constructor and field names, generic traversal), and equality across binaries is by package, module and name ([Haskell §7](../languages/haskell/metaprogramming.md#typeable-and-typereflection)). Idris 2 gets run-time type inspection from quantities instead of a class: a type argument passed at quantity ω survives compilation as a constructor tag and can be matched, so parametricity is lost exactly where a signature asks for it.

```idris
-- Idris 2 (real, docs "Multiplicities")
showType : Type -> String
showType Int = "Int"
showType (List a) = "List of " ++ showType a
showType _ = "something else"
```

```
Main> showType (List Int)
"List of Int"
```

There is no `typeOf` and no field metadata; on the JS backend a type constructor's `h` field is a string naming it ([Idris 2 §4](../languages/idris2/metaprogramming.md#types-at-quantity-ω-are-runtime-values)). Racket makes struct reflection a capability: `struct-info` returns a descriptor only if the current *inspector* controls the type, so opacity is the default and `#:transparent` or prefab structs opt out ([Racket §4.3](../languages/racket/metaprogramming.md#43-reflecting-on-structs-inspectors)). Agda, Rocq and F\* erase types (F\*'s `FStar.Dyn` checks `dyn_has_ty` by proof, and its Cherry backend represents `dyn` as a fat pointer with run-time type info); Dafny passes internal type descriptors to generic code but exposes none. In the specification languages values describe themselves: TLA+'s `DOMAIN r` and Quint's `fieldNames()` give a record's fields, with string-keyed normal forms "especially convenient for programs"; Cedar's `is` tests an entity's type; P has `as` casts that check but cannot be queried.

Batch C's strongest grades in this column belong to languages that never erase because they have no static phase to erase from. Julia's types are first-class values in the running process (`fieldnames(Point)`, `fieldtypes(Point{Float64})`, `T.parameters`, `methods(+)`, `<:`), and its method tables and lowered source stay queryable, except in a `--trim`med executable ([Julia §8](../languages/julia/metaprogramming.md#8-reflection-on-every-stage)). CUE values carry their constraints until made concrete (`cue eval` prints `port: int & >0 & <=65535`); the Go API walks fields, kinds, patterns and attributes, and a 2026 `reflect` package on master (release not verified) defines in-language reflection by the core operation itself:

```cue
// CUE (real, pkg/reflect/testdata/field.txtar, master, abridged)
import "reflect"
s: {
	present:  42
	opt?:     123
	req!:     string
	[=~"^x"]: int
}
t2: reflect.Field(s, "opt")    // its constraint
t6: reflect.Field(s, "xz")     // pattern constraint unified in
```

`reflect.Field(s, name)` "is defined as the value of name in the unification `s & {(name): _}`", the first way inside CUE to read an optional field's constraint ([CUE §5](../languages/cue/metaprogramming.md#5-reflection)). Elixir tags every term (`is_struct(x, User)`, `x.__struct__`, `Mod.__info__(:functions)`), but its set-theoretic types are erased. Nix reflects everything during evaluation (`typeOf`, `attrNames`, `functionArgs`, `getContext`) and nothing survives it. Terra's Lua sees every Terra type (`getentries`, `terralib.typeof`), and a saved binary has none: its C++ guide's RTTI recipe generates a type-id field and a `dynamic_cast` per type in Lua, Zig's `describe(T)` pattern. PureScript reflects only what a constraint asks for (`IsSymbol`, `Reflectable`, field-name lists via `RowToList`), and its book's parametricity argument depends on that ("a polymorphic function in PureScript *cannot* inspect the runtime representation of its arguments"). Flix's `reflectType` returns only an erased JVM shape (`JvmInt32`, `JvmObject`); Ur/Web and Links erase everything (Ur/Web keeps only `serialize`, Links shows types in its REPL).

| Option | Who | Cost / caveat |
| --- | --- | --- |
| Reified generics + attributes | C#/.NET | Fights trimming and Native AOT; ecosystem moving to source generation |
| Annotations as objects, lazy formats (VALUE/FORWARDREF/STRING) | Python 3.14 `annotationlib` | Evaluation can run arbitrary code; generics erased on instances |
| Schema as value (reflected type as closed union) | effect `SchemaAST`, ZIO Schema `MetaSchema`, Pydantic core schema, msgspec | Reify returns shape, not static type (`Schema.make<…>` is a cast) |
| Transformer reifies types at build time | typia, Deepkit | Needs patched compiler / per-tool toolchain |
| Type argument passed on request | Deepkit `ReceiveType<T>` | Visible in the signature |
| Per-type table generated at compile time | Zig `describe(T)` (library), Rattle witness tables (not user-facing) | Pay only for described types; no standard format |
| Reflection as a bound | Vine `Struct`/`Enum`/`Opaque` | Respects visibility; parametric code stays parametric |
| Name tags | Lean `TypeName`, Unison `typeLink`, Zig `@typeName`, Rust `TypeId` + `Any` + `type_name` | Monomorphic only (Lean); unchecked casts (Unison); `'static` only and the name "not stable across compiler versions" (Rust) |
| Erased, nothing | Bend, Ship (`Std.Wire.Value` is data, not types), Blood (Verified absence: `std.meta` exists only at `@derive` sites, 0 uses in app code; binaries and wasm modules carry no type tables); Koka (handler tag strings only), Effekt (`genericShow` on JS/Chez only), Vale (vtables), ATS (erased to C) | Blood gets structure at run time only through generated codecs (`std.Json`, `bind.Pack`, `std.Show`) |
| Reflection only in the deploy stage | Wing `@type(T)` → `std.reflect.Type`, `nodeof(x)` over the construct tree | Nothing at run time; whether a `@type` value can be lifted into inflight code is unverified |
| Metadata for every type, read-only value mirror | Swift `Mirror`, `type(of:)`, `as?` conformance lookup | No methods, conformances or construction; Embedded Swift drops it |
| Compile-time-only reflection over opaque ids, procedural const code (`#[rustc_comptime]`) | Rust `core::mem::type_info` (nightly, 2026 goal) | Reads types, never creates them; privacy-respecting subset |
| Derived descriptor constant per type | Rust `facet` (`SHAPE`), `bevy_reflect`; OCaml `ppx_typerep_conv`; Haskell `deriving Data` (`toConstr`, `dataTypeOf`, `gfoldl`) | Only for types whose authors derive it; Haskell `Data` "slower and less type-precise than `Generic`" |
| Full type identity kept because generics key storage | Move `type_info::type_of<T>()`, Sui `type_name::with_defining_ids<T>()` | Identity and name only; no field enumeration, no construction (module-private anyway) |
| Layout facts from a run-time witness | Hylo `Metatype<T>.size()`/`.alignment()`; Rust `size_of`; SPARK `'Size`, `'First`, `'Last`, `'Tag` | No structure |
| Type-indexed representation whose comparison yields an equality proof | Haskell `TypeRep a`, `eqTypeRep`, `Data.Dynamic` | `Typeable` evidence passed around; no fields without `Data` |
| Types kept at run time where a binder's quantity says so; matched like data | Idris 2 (quantity ω) | No `typeOf`; type case on large parameters has an open soundness issue (#1326) |
| Reflection as a capability (inspectors) over opaque-by-default structs | Racket `struct-info`, `make-inspector` | Code must hold the right inspector; prefab structs are the global, shape-named opposite |
| Self-describing values, no types | TLA+ `DOMAIN r`, Quint `fieldNames`, `field(r, "fld")`; Cedar `is` | Nothing to reflect but the value's shape |
| Erased; proof-level dynamic type only | F\* `FStar.Dyn`; Agda, Rocq (extraction erases); Dafny (internal descriptors) | `undyn` needs a proof of `dyn_has_ty` |
| Types are values of the running evaluation, never erased | Julia (whole method tables too), CUE (constraints kept until concrete; Go API; master `reflect.Field` defined as unification), Nix (during evaluation only) | No static phase to check them before running; Julia's `--trim` strips IR |
| Tags on every value, static types erased | Elixir (`__struct__`, `__info__`, `fun_info`) | Reflects values, not the inferred set-theoretic types |
| Reflection in the meta-language only; the object binary gets what the generator emits | Terra (Lua sees every type; RTTI recipe) | Each run-time fact generated by hand |
| Only what a constraint asks the compiler to pass | PureScript (`IsSymbol`, `Reflectable`, `Keys`, `Generic`) | Keeps parametricity; dictionaries at run time unless an optimiser inlines them |
| Erased shape of the host VM, resolved at monomorphisation | Flix `reflectType`/`reflectValue` (JVM shapes) | Nothing about labels or cases |
| Erased; nothing | Ur/Web (monomorphised; only `serialize`), Links (REPL only) | — |

### 2.7 Runtime code and syntax reflection

**Same task: which members or operations does a closure touch?** (the IAM-inference shape)

```csharp
// C# (sketch): Expression<…> is target-typed; a visitor collects member reads
Func<int, bool>             f = num => num < 5;   // IL
Expression<Func<int, bool>> e = num => num < 5;   // a LambdaExpression object
sealed class ReadSet : ExpressionVisitor
{
    public readonly HashSet<string> Members = new();
    protected override Expression VisitMember(MemberExpression m)
    {
        if (m.Expression is ParameterExpression) Members.Add(m.Member.Name);
        return base.VisitMember(m);
    }
}
```

```fsharp
// F#: quotes the whole language; ExprShape gives a three-case view
let pred : Expr<Order -> bool> = <@ fun o -> o.Total > %threshold && o.Region = "EU" @>
let rec reads = function
    | Patterns.PropertyGet(Some (Patterns.Var v), p, []) -> [p.Name]
    | ExprShape.ShapeVar _ -> []
    | ExprShape.ShapeLambda(_, body) -> reads body
    | ExprShape.ShapeCombination(_, args) -> List.collect reads args
```

```scala
// Scala (ours): quoted patterns over a closure body at compile time
def ops(body: Expr[Any])(using Quotes): List[String] = body match
  case '{ S3.get($b, $k) }    => List("s3:GetObject")
  case '{ S3.put($b, $k, $v) } => List("s3:PutObject")
  case _                       => Nil
// (sketch) offline, over compiled .tasty files: TastyInspector + TreeTraverser matching fun.symbol.fullName.startsWith("S3.")
```

```unison
-- Unison: every closure is a value with a dependency graph; sandboxing walks it
fDeps = Value.dependencies (Value.value f)
example = do
  v = value do printLine "hi"
  validateSandboxed [termLink putBytes.impl, termLink std] v   -- Right [] : allowed
```

```python
# Python: capture set and syntax recovered after the fact
inspect.getclosurevars(f)                 # ClosureVars(nonlocals, globals, builtins, unbound)
ast.dump(ast.parse("1 <= a < 10", mode="eval"))
# Compare(left=Constant(1), ops=[LtE(), Lt()], comparators=[Name('a'), Constant(10)])
```

```ts
// TypeScript: source text only, no captures, post-minification
let prefix = "a/"
const f = (k: string) => prefix + k
f.toString()                // "(k) => prefix + k"   — `prefix` is a free name, not a value
```

```lisp
;; Ship: an expander reads a lambda's body at compile time (typed bodies only for pure fns)
;> `SignalsSuite.SearchScope.t` has no field `.nope`: in expansion of `Std.Datastar.Select.at(…, fn(s) { s.nope })`
(Std.Datastar.Select.at (SignalsSuite.SearchScope.signals) (fn (s) (.nope s)))
```

```wing
// Wing (tests/valid/hello.test.w): users never see code as data; the compiler records the method names
let bucket = new cloud.Bucket();
queue.setConsumer(inflight (message: str) => {
  bucket.put("wing.txt", "Hello, {message}");
});
```

```js
// generated preflight (hello.test.w snapshot): per method, each lifted object and the ops called on it
get _liftMap() {
  return ({
    "handle": [ [bucket, ["put"]] ],
    "$inflight_init": [ [bucket, []] ],
  });
}
// at synthesis, bucket.onLift(host, ["put"]) adds s3:PutObject* and BUCKET_NAME_… to the Lambda
```

Wing is the only language in this study that turns the answer into resource-level permissions without the programmer writing any capability (re-checked with Batch A: still true; Effekt infers what a closure holds but derives no policy, see below; re-checked with Batch B: still true; Racket's page sketches the same inference as a `#lang`, not run, and Cedar's checks policies but infers none; re-checked with Batch C: still true; Links infers by an effect whether a closure can become SQL, LiveView infers which assigns each template part reads, Nix records which store paths a string mentions, and Flix locks each dependency's effect signature, but none derives a permission), and it answers from the syntactic receiver at each call site, not from data flow: `let b = this.bucket; b.put(…)` is an error ("references an unknown preflight object, can't qualify its capabilities"), and a call through an inflight interface records nothing and fails at run time (#6673). Details in [§2.9](#29-deploy-time-as-a-stage-wings-preflight-and-inflight) and [Wing phases §6.3](../languages/wing/phases.md#63-lift-qualification).

```swift
// Swift (real, Apple docs "Predicate"): a library macro turns a closure into a Codable expression tree at compile time
let messagePredicate = #Predicate<Message> { message in
    message.length < 100 && message.sender == "Jeremy"
}
// expansion (swift-foundation tests): build_Conjunction(lhs: …, rhs: …) over build_Arg / build_KeyPath(root:keyPath: \.foo)
```

```effekt
// Effekt (real, examples/neg/global_caps_captures.effekt, from effects §9): the checker computes what a boxed closure holds
def globalCapabilities { console: Console } { time: Time }: Unit = {
  def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = ()
  parallel(
      box { () => () },
      box { () => time.now(); console.myprintln("world!")  } // ERROR Not allowed {time, console}
  )
}
```

Swift's `#Predicate` is C#'s expression trees done as a library macro over syntax: "The code in the closure isn't run as part of your program"; the result is `Sendable` and `Codable`, evaluable in memory and translated to SQL by SwiftData. The macro sees syntax only, so the supported forms are its whitelist ("Global functions are not supported in this predicate", "Predicate body may only contain one expression"), and member access becomes key paths ([Swift §6](../languages/swift/metaprogramming.md#code-reflection-closures-as-data)). Effekt answers a different half of the question with no reflection at all: a boxed closure's type lists the capabilities it captured (`() => Unit at {time, console}`), inferred, and a signature can demand an empty or bounded set. Its page notes the limit: built-in `io` covers every system call, so per-resource authority needs capabilities passed as handler instances ([Effekt effects §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)). OxCaml quotes are printable code values, but whether they can be destructured (pattern-matched) by user code is **unverified** on its page; only code written inside `<[ ]>` is covered and closures stay opaque. Aptos Move goes the other way, from a name to code: `std::reflect::resolve<FuncType>(addr, module, name)` returns a function value of the expected type or a typed `ReflectionError`, and only `public` functions resolve: "This prevents reflection to work around the languages modular encapsulation guarantees" ([Move](../languages/move/metaprogramming.md#late-binding-by-name-aptos-aip-133)). Rust, Hylo, Vale, Koka, ATS and SPARK have no code reflection; in Rust closures have unnameable types and proc macros see only their own item.

Batch B gives the principle behind the first tension in §3. F\* allows quotation only statically, and says why: "If a function was allowed to inspect the syntax of its argument, it could behave differently on `1+2` and `3`, which is bad, since `1+2 == 3` in F\*, and functions are expected to map equal arguments to the same result. So … quotations are *static*" ([F\* §3](../languages/fstar/metaprogramming.md#quotation-antiquotation-inspection)). Dynamic quotation of a value exists only inside the `Tac` effect, and metadata that must not affect logic (the base an integer literal was written in) is *sealed*, readable only in `Tac` or `Nd`. Idris 2, Agda and Rocq quote only at check time as well (`TTImp`, `Term`, MetaRocq's `Ast.term`); a program can carry its own syntax only by quoting it and keeping the data. Racket is the exception: a syntax object, code plus the binding of every identifier in it, is an ordinary run-time value.

```racket
;; Racket (sketch, Racket metaprogramming §4.1)
#lang racket/base
(define code #'(+ 1 2))          ; run-time value; remembers racket/base's +
(syntax->datum code)             ; '(+ 1 2) — bindings gone
(syntax-source code)             ; the file this module was read from
```

What a running Racket program cannot do is look inside a compiled closure: "a compiled form is almost entirely opaque" ([Racket §4](../languages/racket/metaprogramming.md#4-code-as-data-at-run-time-quote-quote-syntax-eval)). Racket's page also writes the IAM shape directly as a `#lang` (sketch): a `resource` form binds compile-time info, `get`/`put` check the operation against the resource type and record it, and `#%module-begin` expands the whole module and emits the policy as data. Its limits are Wing's: the recording is syntactic, "a resource passed as an argument defeats it", and a helper in another module contributes nothing unless it exports its uses ([Racket §8](../languages/racket/metaprogramming.md#88-what-this-shows-and-its-limits)). Cedar's page frames the requirement this task serves as two-sided containment, and finds that no existing system (Wing, Alchemy bindings, Blood package caps, Unison's deploy row, IAM Policy Autopilot, Access Analyzer) holds all of "inferred", "survives abstraction" and "resource-scoped" with a check ([Cedar policies-as-types §8](../languages/cedar/policies-as-types.md#8-how-existing-systems-approximate-this)). TLA+ and P reflect on runs, not code: TLC exposes its search state to the spec (`TLCGet("level")`), and PVerifier invariants quantify over messages in flight (`e is eVoteReq && e targets coordinator()`), only for the prover. Haskell and Dafny have no code reflection (the GHC API and Dafny's C# plugins see code only at build time).

**Staging by an effect instead of a quote (added with Links).** Links answers the C#/F# half of this task, "turn a closure into a query", without quotation. Code that cannot run in the database carries the `wild` effect; a query body must be *tame* and return a flat relation, and the server then reads the IR of the query and of every closure it captured at run time, normalises it and prints one SQL query. The user writes an ordinary higher-order function:

```links
# Links (real, quick-help "Database abstraction")
fun selectedShops(pred) {
  for (p <-- parlors) where (pred(p)) e
}
```

```
-- Links (real, Lindley & Cheney, TLDI 2012 §1.3; formal syntax)
filterEmployees(λe. (e.salary < 20000))          -- one SQL query
filterEmployees(λe. primes(e.salary) > 2000)     -- type error: primes is wild
```

A caller that passes a wild predicate gets a compile-time error, "usually at the call site". Cheney, Lindley, Radanne and Wadler (PEPM 2014) proved this effect-based approach and F#'s quotation-based approach equally expressive, and a flat result type guarantees normalisation to "a single SQL query" (the subformula property). The cost the Links page records: the target is decided at run time from IR, so closures must keep their code available, and recursion and most primitives are banned inside the staged code ([Links §4](../languages/links/metaprogramming.md#4-language-integrated-query-quotation-by-types)). Its option generalises the shape: "this closure may run on Lambda" iff its row is a subset of Lambda's capabilities ([Links tiers §13](../languages/links/tiers.md#13-options-this-suggests)). The reflection itself is confined to the query compiler; Links programs can inspect neither types nor code.

The rest of Batch C: Julia reflects every stage of any method on request (`@code_lowered`, `@code_typed`, `@code_llvm`, `@code_native`, `Base.infer_effects`) but keeps no surface syntax of a function body, only lowered code with line numbers. Elixir's `@on_definition` hands a library each function body as AST at compile time, for modules that opt in; at run time a closure is a code index plus its environment, with no AST attached, and its page asks whether closures carrying their quoted body could make `@on_definition`-style capture "a runtime feature for IAM inference over shipped closures" ([Elixir §13](../languages/elixir/metaprogramming.md#13-runtime-reflection)). Terra's Lua inspects Terra functions at every level until they are compiled (`printpretty`, typed quotes, `disas`), and nothing after. Nix functions are opaque, but the build plan is reflectable forever by hash (every output's `.drv` and reference graph), and Guix's gexps can be inspected as S-expressions with lowered objects replaced by `(*approximate*)`. CUE reflects expressions only through its Go API (`Value.Expr`, `Syntax`). Ur/Web ships client closures as an interpreted expression AST that no program can inspect; PureScript and Flix have no code reflection (PureScript's workaround is effects as free-monad data, `Run`).

**Same task: captured values.**

```csharp
// C#: a captured local is a field read on a closure object held in a ConstantExpression
int min = 1000;
Expression<Func<Order, bool>> pred = o => o.Total > min;
// Body.Right is MemberExpression(Expression: ConstantExpression(<>c__DisplayClass0_0 instance), Member: field "min")
```

```unison
-- Unison: closure = code hash + captured values; the receiver asks for missing links
roundtrip x = load (Value.deserialize (Value.serialize 5 (value x)))
```

```scala
// Scala: a captured local must be lifted by value across levels
def okPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  '{ power($x, ${ Expr(n) }) }         // lift by value through ToExpr[Int]
```

```js
// Wing (generated preflight, capture_resource_and_data snapshot): captures become JS source at synthesis
static _toInflightType() {
  return `
    require("${$helpers.normalPath(__dirname)}/inflight.$Closure1-1.cjs")({
      $data: ${$stdlib.core.liftObject(data)},
      $queue: ${$stdlib.core.liftObject(queue)},
      $res: ${$stdlib.core.liftObject(res)},
    })
  `;
}
// liftObject(data) → a JS literal copied into the bundle; liftObject(queue) → a client built from env vars
```

Wing lifts after all preflight code has run, so a `MutArray` pushed to after the closure was written ships with its final contents, typed as an immutable `Array` inflight ([Wing phases §6.2](../languages/wing/phases.md#62-what-can-be-captured)).

Two Batch A runtimes serialize closures as code identity plus captured values, without reflecting the code. Aptos Move function values store module + function name + BCS of the captures; only closures over `#[persistent]` functions with storable captures can be stored ([Move runtime](../languages/move/runtime.md#serialization-of-values-and-closures)). OCaml's `Marshal` with `Closures` writes a code position and the captured values, readable only by the same binary ([OxCaml runtime](../languages/oxcaml/runtime.md#marshalling-values-and-closures)). Both are Unison's shape with a name or an address in place of a hash (analysis).

Batch B has the two older precedents for that shape. Haskell's `static e` makes a key into a table of closed expressions compiled into the binary; a closure is that key plus a serialisable environment, and the programmer says which is which.

```haskell
-- Haskell (real, GHC User's Guide §6.15.3 and the distributed-closure README)
ref2 = static inc                    -- accepted
ref7 y = let x = y in static x       -- rejected: x is not closed
static id                            -- rejected: no Typeable instance for (a -> a)

spawn :: NodeId -> Closure (IO ()) -> IO ()
main = do
  name <- getLine
  spawn "someAddress" (static hello `cap` name)     -- code by key, name serialised
```

The key is valid only between "processes launched from the same program binary". GHC 10.0 (proposal #732) narrowed `static` to closed top-level free variables because allowing "morally top-level" locals "never worked": a monomorphic local binding silently used a dictionary from its enclosing function, a type-class dictionary being a hidden capture ([Haskell §8](../languages/haskell/metaprogramming.md#ghc-100-simplifies-static)). Racket's web server makes closures, and whole continuations, serializable by a compiler pass: `serial-lambda` and `define-closure` turn a closure into a struct of its free variables plus a module-level name for its code, and `#lang web-server` defunctionalizes every `lambda` so a continuation fits in a URL. Its documented limits are the ones a shipped-closure design meets: identity by syntactic position ("if you change your program in a trivial way, for example, changing a constant, then all serialized continuations will be obsolete"), no `parameterize`, no mutable store, and only code compiled by the pass ([Racket runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations)).

Batch C has three more shipped-closure formats, each naming code differently. Elixir puts a closure on the wire as `{module, function index, MD5 of the module's code, captured values}`, so any node with the same module version can run it and an unrelated edit to the module invalidates it ([Elixir runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is)). Links ships the *server's continuation* to the browser when server code calls a client function: each frame is defunctionalised to an IR variable id plus its locals, encoded with OCaml's `Marshal`, and resolved against the running program's tables when it comes back. Its tiers page found no authentication on the payload and no version in it, so a redeploy that renumbers IR ids makes in-flight continuations "either fail to load or, worse, resolve to different code" (analysis on that page), and contrasts Next.js's per-build encryption keys and Unison's hashes ([Links tiers §4](../languages/links/tiers.md#4-a-call-from-server-to-client-resumption-passing)). Ur/Web serialises a link's arguments and a local function's free variables into the URL, and refuses at compile time any link that would need to serialise a function, XML or a blob. Terra's rule is Wing's lift with no check: Lua values are converted by value at definition, and pointers into the generator's heap are baked into saved binaries ([staging-compared §3](../languages/terra/staging-compared.md#can-stages-share-variables)).

| Option | Who | Coverage | Gate / limit |
| --- | --- | --- | --- |
| Target-typed implicit quoting | C# `Expression<…>` | Single expressions; node set frozen ~C# 3 | Same lambda silently changes meaning by overload |
| Explicit typed quotes of the whole language | F# `<@ @>`, `[<ReflectedDefinition>]` | Statements, `let rec`, `match`; definitions stored | Evaluation needs a library |
| Quotes + runtime staging | Scala `staging.run`; OxCaml `<[ ]>` / `$` + `Eval.eval` [Beta] | Typed trees at run time (Scala: JVM only; OxCaml: native only, compiler as a library) | Only code written as a quote; ordinary closures opaque; OxCaml: late compile errors possible, destructuring unverified, does not reach JS |
| Closure-to-tree by library macro over syntax | Swift `#Predicate`, `#Expression` | A whitelisted expression subset, `Codable` and translatable | Not the language's semantics: whitelist diagnostics; member access via key paths |
| Capture set of a boxed closure, inferred in its type | Effekt `box … at {…}` (System C, mechanized in Coq) | Which capabilities the closure holds, no code read | Built-in `io` is one coarse capability; open effect-safety bug #1176 |
| Late binding by name, typed result | Aptos Move `std::reflect::resolve` (AIP-133, merged 2025-11-25) | Public functions by address/module/name | No access to code structure; call graph becomes open |
| Code identity + captured values, no body access | Aptos Move stored closures (name + BCS), OCaml `Marshal` with `Closures` (code position, same binary only); Haskell `StaticPtr` + serialised environment (`distributed-closure`), Racket `serial-lambda`/`define-closure` and defunctionalized `#lang web-server` continuations | Persistent functions with storable captures (Move); closed top-level code only (Haskell since 10.0); code compiled by the pass (Racket) | Name, address or binary-local key, not hash; Racket: "obsolete" on any edit, no parameters or store |
| Module hash + function index + captured values | Elixir (BEAM external term format; FLAME ships a closure to a freshly booted copy) | Any closure of a loaded module | Both ends need the exact module version; whole-module hash, not per function |
| Defunctionalised server continuations shipped to the client | Links (IR id + locals, `Marshal`, base64) | Any server frame | Unauthenticated, unversioned; breaks on redeploy |
| Staging decided by an effect, closure IR read at run time by one compiler | Links `wild` / tame queries → SQL | Tame closures with flat result types | Recursion banned in queries; code kept available at run time; users cannot reflect |
| Typed bodies captured at compile time by an opt-in hook | Elixir `@on_definition` | Functions of modules that opt in | Compile time only; untyped AST |
| Every compiler stage of any method on request | Julia (`@code_lowered`/`typed`/`llvm`/`native`, `infer_effects`) | Methods, not surface syntax | Untyped; internals change every release |
| Syntax objects with bindings as run-time values | Racket `quote-syntax`, `eval` in namespaces | Code the programmer quoted; modules via `module->namespace` | Compiled closures opaque; `eval` sees no locals |
| Static-only quotation, dynamic quotation confined to a tactic effect | F\* (`` `e `` static, `quote x` only in `Tac`; sealed metadata) | Compile time only | Keeps functions extensional; no run-time code reflection by design |
| Reflection over runs, not code | TLA+ (`TLCGet` search state), P (PVerifier `is`/`targets`/`inflight`; checker traces and coverage) | The checker's or prover's view of a run | Not available to models (P) or only to the checker (TLC) |
| Offline whole-program typed reflection | Scala TASTy Inspector | All compiled code | Tooling, compiler on classpath |
| Content-addressed closures as values | Unison `Value`/`Code` | Any closure: hash, deps, serialize, sandbox check | Syntax only as decompiled text; `Value` untyped |
| Typed AST builtins under `{IO}` | Unison PR #6251 (unmerged) | `Meta.decompile` any value | Reflection is an effect; untyped mirror AST |
| Bytecode / AST / frames | Python `inspect`, `ast`, `dis`, PEP 523 | Total | Version-pinned, untyped |
| Tracing with stand-ins | JAX, `torch.fx` | Graph of primitives | Breaks on branching over traced values |
| Expression objects via overloading | Polars, SQLAlchemy, TS Proxy DSLs | Only what the operators record | `and`/`or`/`if` executed, not recorded |
| Compile-time, pure bodies only | Ship `describe_module` | Typed bodies of `effects []` fns | Purity is the gate; none at run time |
| Proof-time only | Rattle (MIR as AnTT `data`), Lean (`Expr`, `Syntax`); Idris 2 (`TTImp`), Agda (`Term`), Rocq (MetaRocq `Ast.term`), F\* (`term`) | Everything, for the prover | Compiled program sees nothing; Idris 2 and Rocq programs may keep quoted data they extract themselves |
| Compiler-only lift analysis, emitted as data for the deploy stage | Wing `_liftMap` | Method names per lifted preflight object, transitively per class | Lost through variables, parameters, collections, interfaces (#7037, #5636, #6673); `lift {obj: [ops]} { … }` escape |
| Source text plus declared captures | Wing TS front end (`lift({ bucket }).grant(…)`, `fn.toString()`) | The function's text | "must not reference any variables outside of its scope" is a comment, not a check |
| Ruled out | Bend (live closures affine; reading copies), Zig (re-parse text with `std.zig.Ast`), Vine (debug frames only), Blood (closure literals are inlined into their callee; `fn` values carry no services; `quote` builds check-time code only); Rust (closures opaque, unnameable types), Hylo, Vale, Koka (Core unavailable at run time), ATS, SPARK, Sui Move ("no function values at runtime"); Haskell (code opaque, the GHC API only by shipping the compiler), Dafny, Cedar (policies are data to the host, not to policies); Ur/Web (client code an opaque interpreted AST), PureScript (Free/`Run` as the workaround), Flix, Nix (functions opaque; the build plan reflectable by hash), CUE (Go host API only), Terra after compilation | | Vine: reading a net is an interaction |

Unison's `specialize` result "can compare unequal to `f x` and hash differently" ([Unison](../languages/unison/metaprogramming.md#partial-evaluation-specialize-trunk-unreleased)), the concrete case of design.md §8.3's conflict.

### 2.8 DSL embedding

**Same task: filter a table by `age >= 18`.**

```python
# pandas: eager mask; operator precedence trap; no `and`
df[(df.age > 30) & df.active]       # ✓ but parentheses are mandatory: & binds tighter than >
df[df.age > 30 and df.active]       # ✗ ValueError: truth value of a Series is ambiguous
# Polars: expressions are data, resolved against the schema in a context
df.filter(pl.col("height") > 1.7, pl.col("birthdate").is_between(a, b))
# PonyORM: reads the generator's code, so `and` works
Person.select(lambda p: p.age > 20 and p.name == "John")
```

```csharp
// C# LINQ: same text, delegate for IEnumerable, tree for IQueryable → SQL
var city = "London";
var q = db.Customers.Where(c => c.City == city).Select(c => new { c.Name, c.Phone });
// SELECT [c].[Name], [c].[Phone] FROM [Customers] AS [c] WHERE [c].[City] = @city
```

```scala
// Scala Quill: inline quoted query; SQL fixed at compile time
inline def adults = quote { query[Person].filter(p => p.age >= 18) }
inline def onlyJoes(p: Person) = p.firstName == "Joe"          // shared with ordinary Scala:
run(query[Person].filter(p => onlyJoes(p)))                    // SQL here
people.filter(p => onlyJoes(p))                                // a List filter there
// Scala (sketch): typed columns from a case class via Selectable.Fields
val q: Pred = cities.population > 1_000_000L      // `cities.populaton` is a compile error
```

```ts
// TypeScript (sketch): Proxy records the lambda; typed builder accumulates the row type
where<{ age: number }>((r) => r.age.gt(18))     // { op: ">", col: "age", v: 18 } — typed, and data
db.selectFrom("person").innerJoin("pet", "pet.owner_id", "person.id").select(["person.first_name", "pet.name as pet"])
```

```zig
// Zig: typed column access; no row count in the type
const ages: []u8 = people.items(.age);
```

```
// design.md §11.5 (provisional syntax)
let adults = df[df.age >= 18]        // Frame<m, {name, age}> with m <= n
df["agee"]                           // ✗ no such column
```

Wing can't express it: no operator overloading, no quoted lambdas, no macros; a filter is an ordinary loop over `Json` or an array.

Batch A adds two filters already shown and one new failure. Swift's `#Predicate` (§2.7) is the C#/Quill shape: SwiftData turns the tree into SQL. Rust Polars builds the same expression tree as Python Polars, with the same hole: `col("sepal_length")` is a string, "so a misspelled column is a run-time error at `collect()`", and "Rust has no way to derive a row type from a CSV header at compile time without a build script or a database-style macro" ([Rust §10](../languages/rust/metaprogramming.md#dataframe-expressions-polars)). Koka and Effekt build DSLs from handlers instead of syntax (a parser is one effect plus non-determinism, [Koka §5](../languages/koka/metaprogramming.md#5-dsl-support)); none of their pages shows a dataframe.

Julia is Batch C's dataframe and array source, and it shows Polars's expression tree built from ordinary operator syntax with no quoting. `f.(x)` and dotted operators lower to nested `Broadcast.broadcasted` calls, a lazy tree materialised in one loop, which the manual calls "a *syntactic guarantee*", not an optimisation; any array type can intercept a node or the whole tree by dispatch (a GPU package compiles `x .+ y .* z` to one kernel). Columns are another matter: DataFramesMeta's macros rewrite `:a + :b` into DataFrames' `source => fun => target` pairs, and `:agee` is an `ArgumentError` when the code runs.

```julia
# Julia, DataFramesMeta (real, docs, abridged)
# With DataFrames
transform(df, [:a, :b] => ((x, y) -> x + y) => :c)

# With DataFramesMeta
@transform(df, :c = :a + :b)
```

Its arrays page lists what a static version would need, feature by feature: rank already a type parameter, sizes as indices "with obligations for `A[i]` and `A[1:k]`", column names as literal field names with projection "typed by key lookup", a row type parameter on the frame (design.md §11.5's `Frame<n, {…}>`), units checked by dimension arithmetic at the type level, broadcast shapes unified at compile time with "singleton expansion as a typing rule", and "a typed lazy expression tree whose type records the fused shape". Julia "carries most of the information a static checker would need" (sizes in `SVector{3}`, units in `Quantity{T,D,U}`, row names in `NamedTuple` types) and checks none of it before running ([Julia arrays §8](../languages/julia/arrays-and-dataframes.md#8-what-static-typing-of-these-dsls-would-need)). DataFrames.jl stores columns without their types in the frame's type, so code passes columns into a function (a "function barrier") to get a specialisation. Elixir's Explorer (on Nx and Polars) was not read for its page; Nx's `defn` stages a subset of Elixir into a tensor graph by tracing, compiled per input shape and type ([Elixir §11](../languages/elixir/metaprogramming.md#11-dsl-nx-defn-a-different-language-inside-elixir)). No other Batch C page shows a dataframe.

**Same task: a SQL string checked at compile time.**

```ts
// TypeScript, Kysely: the string parsed at type level against the DB type
db.selectFrom("person as p").select(["p.id", "p.first_name as name"])   // → { id: number; name: string }
```

```zig
// zig-sqlite: comptime query string; bind markers counted and typed; no schema check
var stmt = try db.prepare("SELECT id FROM user WHERE age > ? AND age < ? AND weight > ?{usize}");
```

Blood's sketched `sql<Shop>("…")` did not ship: `pkg/sqlite` binds SQLite through an `extern service`, and no query is checked against a schema at compile time (Verified absence, [Blood §2](../languages/blood/metaprogramming.md#typed-sql-against-a-schema-type)).

```python
# Python t-strings (3.14): static parts + typed holes with source text; no implicit str
sql(t"SELECT * FROM users WHERE age >= {min_age}")   # (sketch) ("... age >= ?", [18])
```

Wing can't express it: strings are plain `str` and there is no compile-time code over them.

Rust's `sqlx::query!` (§2.3) is the strongest answer in the study: the query is prepared by a real database during compilation and the result row is derived from its reply.

```effekt
// Effekt (real, stdlib effekt.effekt): an interpolated string is a stream of operations a handler interprets
// "foo ${42} bar ${43}"  ⇒  do write("foo "); do splice(42); do write(" bar "); do splice(43)
// wrapped in the handler named by the prefix (default `s`, or `custom"..."`)
effect write(s: String): Unit

effect splice[A](x: A): Unit
```

Effekt makes the template's meaning a handler: `pretty"${e}"` accepts only `splice[Expr]`, so an `Int` splice is a type error, and the page notes that a `sql"…${id}"` handler could turn `splice[Int]` into a bound parameter. What it cannot check is the literal text, which reaches `write` as a raw string ([Effekt](../languages/effekt/metaprogramming.md#string-interpolation-as-effects)). Python t-strings keep the holes' source text; Effekt keeps their types. Swift's `ExpressibleByStringInterpolation` gives typed templates in the same spirit (SQL with bound parameters, logging with privacy levels) ([Swift §7](../languages/swift/metaprogramming.md#7-other-dsl-hooks)).

Haskell embeds SQL, HTML, regexes and JSON with quasi-quoters: `[name| any text |]` hands the raw string to a user parser that returns an expression, pattern, type or declarations at compile time.

```haskell
-- Haskell (real, GHC User's Guide §6.13.10)
data QuasiQuoter = QuasiQuoter { quoteExp  :: String -> Q Exp,
                                 quotePat  :: String -> Q Pat,
                                 quoteType :: String -> Q Type,
                                 quoteDec  :: String -> Q [Dec] }

main = do { print $ eval [expr|1 + 2|]
          ; case IntExpr 1 of { [expr|'int:n|] -> print n ; _ -> return () } }
```

No escaping is performed ("the quoted string finishes at the first occurrence of `|]`"), and the embedded language's errors are whatever the quoter reports, positioned by hand; a quoter that checks a query against a schema would have to read the schema with untracked compile-time I/O (§2.5; analysis). Idris 2's reflection literals go the other way: with `%TTImpLit fromTTImp` and a `%macro`, a quotation such as `` `(1 + 2 + x) `` elaborates straight into a user DSL type at compile time ([Idris 2 §3](../languages/idris2/metaprogramming.md#running-scripts-runelab-macro-declaration-generation)). Cedar's answer to the injection problem this task guards against is to forbid string building altogether: its docs show a concatenated `input` turning a scoped policy into `permit (principal,action,resource);`, and generation goes through templates, the JSON form or the public syntax tree ([Cedar §3](../languages/cedar/metaprogramming.md#3-policies-as-data-json-pst-protobuf)).

Ur/Web types SQL against the program's declared schema with no macro and no compile-time database: tables are values of type `sql_table cols keys`, SQL syntax is built into the parser and desugars to library combinators, and SQL's scoping rules are written as disjointness facts over rows. An expression's type records the tables in scope, the columns usable only inside aggregates, and its result type; the row a query returns is computed from its `SELECT` list, and an outer join makes the other side's columns `option`.

```ur
(* Ur/Web (real, lib/ur/basis.urs) *)
con sql_exp :: {{Type}} -> {{Type}} -> {Type} -> Type -> Type
(*            tables      agg-only    named exps  result *)

(* Ur/Web (real, demo/outer.ur) *)
xml <- queryX (SELECT t.Id, t.B, u.Id, u.C, u.D
               FROM t LEFT JOIN u ON t.Id = u.Link)
              (fn r => <xml><tr>
                <td>{[r.T.Id]}</td> <td>{[r.T.B]}</td>
                <td>{[r.U.Id]}</td> <td>{[r.U.C]}</td> <td>{[r.U.D]}</td>   (* r.U.Id : option int *)
              </tr></xml>);
```

Values enter SQL only through `sql_inject` and a closed class, so no string is spliced into SQL text; the application checks at start-up that the database's schema equals the declared one; migrations, `CHECK` violations and run-time-chosen columns are not covered, and an aggregate in `ORDER BY` after `GROUP BY`, which PostgreSQL accepts, is rejected with `Need: []` ([Ur/Web typed web §3](../languages/urweb/typed-web.md#3-typed-sql)). Links reaches typed SQL from the other side, by the `wild` effect of §2.7: a query is a comprehension whose result type must be flat. Elixir's Ecto checks a query's *vocabulary* and bindings when the macro expands (`Ecto.Query.CompileError`: "… is not a valid query expression"), casts pinned values (`^age`) and checks fields against the schema only when the query is planned at run time, with a "did you mean" hint; static queries become mostly literal structs in the bytecode ([Elixir §8](../languages/elixir/metaprogramming.md#8-dsl-ecto-queries)). Julia's string macros (`r"…"`, `sql"…"` sketched on its page) parse an embedded language once at compile time and see only the string, never the types of interpolated values.

**Same task: HTML/JSX.**

```tsx
// TypeScript: every JSX expression is JSX.Element; the tree is invisible
const card = <ul className="list"><li>{name}</li></ul>     // card: JSX.Element
const wrong = <ul><div /></ul>                              // ✓ compiles
```

```lean
-- Lean: core HTML grammar + views; ProofWidgets types component props, not content model
#eval html%{Hello, <b>world</b>!}
#html jsx%{<MarkdownDisplay contents={"## Hello\n$3 × 19$"} />}
```

```lisp
;; Ship: css holes checked by exhaustiveness over a closed tag row
;> the arms of `match` take [< :color ], but `Std.Css.Value.kind_of(Std.Option.Some(b))` is [ :length ]: in expansion of `css { color: ${len}; }`
(fn hole_wrong_kind ((len Std.Css.Length)) (css (decl color (hole len))))
```

Wing can't express it: no HTML or JSX syntax.

```swift
// Swift (sketch from the Swift page, with SwiftUI's real ViewBuilder declarations): the body's type is the exact tree
struct Card: View {
  var showBadge: Bool
  var body: some View {
    VStack {
      Text("Title")
      if showBadge { Image(systemName: "star") } else { Text("-") }
      Text("Footer").bold()
    }
  }
}
// Card.Body is (roughly):
// VStack<TupleView<(Text, _ConditionalContent<Image, Text>, Text)>>
```

Result builders rewrite a closure's statements into `buildBlock` / `buildEither` calls, so each statement's static type flows into the result. SwiftUI's tree shape and leaf types are in the type; literal values, attribute names and the tree as a run-time value are not. `some View` hides the type from readers; erasing it (`AnyView`) costs identity ("the old hierarchy is destroyed and a new hierarchy is created"), and deep bodies are a known source of "unable to type-check this expression in reasonable time" ([Swift §5](../languages/swift/metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees)). Rust's Leptos `view!` (a proc macro over an HTML-like token stream) reaches the same statically typed tree since 0.7, with the same costs: branches need `.into_any()`, deep trees overflow the trait solver's depth limit, and an `erase_components` flag exists for development builds ([Rust §10](../languages/rust/metaprogramming.md#typed-view-trees-yew-leptos-dioxus)). Neither checks a content model (`<ul><div/></ul>`) (analysis: the pages do not mention one). OCaml reaches the DOM through js_of_ocaml/Brr bindings and Melange JSX; the other Batch A languages have no HTML syntax.

No Batch B language has typed HTML literals, but two of them show the grammar mechanisms such literals would need. Rocq's custom entries add a grammar nonterminal with its own levels that parses and prints from the same rules, and work in patterns:

```coq
(* Rocq (real, manual "Custom entries", abridged) *)
Declare Custom Entry expr.
Notation "[ e ]" := e (e custom expr at level 3).
Notation "1" := One (in custom expr at level 0).
Notation "x y" := (Mul x y) (in custom expr at level 1, left associativity).
Notation "x + y" := (Add x y) (in custom expr at level 2, left associativity).
Notation "{ x }" := x (in custom expr, x constr).          (* escape back into ordinary terms *)

Check fun x y z => [1 + y z + {f x}].
```

Notations are declarative, so they cannot compute while parsing; the only hooks that run user code at parse time are `Number Notation` and `String Notation` ([Rocq §4](../languages/rocq/metaprogramming.md#custom-entries-embedding-a-dsl-grammar)). Racket's reader can parse anything, and Rhombus shows the full macro system over conventional infix syntax: a *shrubbery* reader fixes only grouping (blocks, brackets, `:` and `|`), and *enforestation*, a Pratt parser run during expansion, consults precedence declared on each operator's binding; a macro can consume only the rest of its own group, so "programmers do not need to know every macro before making some sense of unfamiliar code" ([Rhombus §3](../languages/racket/rhombus.md#3-shrubbery-notation)).

```rhombus
// Rhombus (real, Rhombus Guide §6.2)
macro '$left no_fail':
  ~weaker_than: /
  'try:
     $left
     ~catch _: #false'
> 1/0 no_fail
#false
```

Agda's grammar is fixed: "there is no way to add `<li>` tokens", and an HTML tree is constructor applications or mixfix operators; Norell's tutorial nevertheless types XML documents by a schema code (`XML : Schema → Set`), the exact-tree DOM of [design.md §11.4](../design.md#114-typed-dom) in 2008 form ([Agda §2](../languages/agda/metaprogramming.md#overloading-by-codes)). Haskell's HTML DSLs reinterpret `do` with `QualifiedDo` (sketch on its page) or use a quasi-quoter; Idris 2 rebinds `>>=` in a block and adds binder-shaped operators (`typebind`, `autobind`) instead of macros. None of these checks a content model either (analysis).

Ur/Web is the study's one statically typed HTML that ties a form to its handler. A fragment has type `xml ctx use bind`: `ctx` is a set of flags naming where it may appear (`Body`, `Form`, `Table`, `Tr`, …), `use` the form fields it expects bound before it, `bind` the fields it defines with their types; `join` turns fields bound by earlier siblings into `use` for later ones, so a `<submit>` placed after the inputs requires a handler of exactly that record type.

```ur
(* Ur/Web (real, lib/ur/basis.urs) *)
con xml :: {Unit} -> {Type} -> {Type} -> Type

(* Ur/Web (real, demo/form.ur, abridged) *)
fun main () = return <xml><body>
  <form>
    <textbox{#A}/> <textbox{#B}/> <checkbox{#C}/>
    <submit action={handler}/>
  </form>
</body></xml>
(* the page: handler gets the inferred type {A : string, B : string, C : bool} -> transaction page *)
```

What it does not check, by its own types: `<xml><ul><div/></ul></xml>` and an orphan `<li>` are accepted ("a very loose version of XHTML"), because contexts are about ten coarse flags, not a content model; its page places it between JSX's opaque `JSX.Element` and design.md §11.4's exact tree types, with constant-size types where exact trees grow with the document ([Ur/Web typed web §2](../languages/urweb/typed-web.md#what-urwebs-html-typing-captures-compared-with-typescript-jsx)). Injection is ruled out separately: strings reach HTML only through escaping `cdata`, and URLs only through `bless`/`checkUrl` against the project's URL policy, evaluated at compile time for literals. PureScript's Halogen types each element by a closed row of legal properties, react-basic-dom checks a props record with `Union`, and Deku parses an HTML template written as a type-level string, checking tag balance with a type-level stack, then parses it again at run time; none has a content model or a result type finer than an opaque `HTML` ([PureScript overview](../languages/purescript/assessment.md#typed-html)). Elixir's `~H` (HEEx) validates HTML structure and, for function components that declare `attr`, warns at the caller about missing, unknown or literal-mistyped attributes; "LiveView does not perform any validation at runtime". Its compiler also splits each template into static strings and dynamic expressions and records which assigns each expression reads, so at run time only the parts whose assigns changed are re-rendered and resent, a compile-time dependency analysis that "has to disable change tracking whenever variables are used in the template" ([Elixir §10](../languages/elixir/metaprogramming.md#10-dsl-heex-and-liveview)). Links writes XML literals with `{…}` antiquotation, all of type `Xml` (regular-expression types for XML were planned in 2006 and never added), and checks only the scope of `l:name` bindings; its formlets give typed, composable forms whose field names are generated.

**Same task: format strings.**

```zig
// Zig: parsed by std at comptime; errors are @compileError from std
pub inline fn comptimePrint(comptime fmt: []const u8, args: anytype) *const [count(fmt, args):0]u8 { … }
```

```blood
// Blood (Real): fixed interpolation; the sketched fmt("{name} has {n: u64} items") did not ship
"${r.name} (${r.rule})"          // `$a` / `${e}` holes, `$$` a literal `$`; no typed format holes
```

```csharp
// C#: the poor man's quotation
public static void Require(bool condition, [CallerArgumentExpression(nameof(condition))] string? expr = null)
Require(order.Qty > 0 && order.Total <= limit);   // ArgumentException: Failed: order.Qty > 0 && order.Total <= limit
```

```wing
// Wing (hello.test.w and its snapshot): fixed interpolation, no typed holes, no user formatters
bucket.put("wing.txt", "Hello, {message}");
// emitted inflight: (await $bucket.put("wing.txt", String.raw({ raw: ["Hello, ", ""] }, message)));
```

Batch A's format strings: Effekt's interpolation is the handled effect above; Swift has `ExpressibleByStringInterpolation`, and its `#fourCharacterCode("ABCD")` expression macro shows a literal checked and folded at compile time (`1145258561 as UInt32`); Vale has fixed interpolation (`"Fuel was {fuel}."`); Koka has no string interpolation. Effekt's `?sourcePosition` and `?callId` implicit parameters, filled by the compiler, play the part of `CallerArgumentExpression` for locations (no source text); `?callId` gives each call site a distinct identity, which its page calls "a small piece of what stable call-site identities for deploy-time resources would need" ([Effekt](../languages/effekt/metaprogramming.md#name-based-implicits-as-compile-time-information)).

`printf` is the dependent-types answer to this task, and Idris 2's ECOOP paper opens with it: the format is a value, and the function's type is an ordinary function of that value.

```idris
-- Idris 2 (real, Brady 2021 §2.3.1, Listing 1, abridged)
PrintfType : Format -> Type
PrintfType (Num f) = (i : Int) -> PrintfType f
PrintfType (Str f) = (str : String) -> PrintfType f
PrintfType (Lit str f) = PrintfType f
PrintfType End = String

printf : (fmt : Format) -> PrintfType fmt
```

```
Main> :t printf (Num (Lit " " (Str End)))
printf (Num (Lit " " (Str End))) : Int -> String -> String
```

The format is a `Format` constructor tree, not a string; parsing a string literal into it is the route-task risk of §2.1 again. Haskell's first TH example is the same task done by staging instead of types (`$(pr "Hello")`, with the generator in another module), and Idris 2 routes string interpolation through an `Interpolation` interface. PureScript's page sketches `printf @"x = %d!"` as a `Symbol` parsed by an instance chain into a function type, with the §2.1 costs (one resolution per character, "partially overlaps" errors) ([PureScript §2.9](../languages/purescript/metaprogramming.md#29-a-typed-printf)); Julia's `@assert` puts the condition's source text in the error, `CallerArgumentExpression` done by macro; Elixir's sigils (`~r`, `~H`, `~p`) and Julia's string macros (`r"…"`, `u"m/s"`) hand a prefixed literal to a library at compile time.

**Same task: a language as a library (added with Racket).** Racket's `#lang` line chooses a module's reader and its initial bindings, and the expander inserts implicit identifiers (`#%module-begin` around the module, `#%app` for applications, `#%datum` for literals, `#%top` for unbound names) that a language may redefine. Four renamings restrict Racket to the lambda calculus:

```racket
;; Racket (real, Racket Guide §17.1.1, recorded output, abridged)
> (module lambda-calculus racket
    (provide (rename-out [1-arg-lambda lambda]
                         [1-arg-app #%app]
                         [1-form-module-begin #%module-begin]
                         [no-literals #%datum]
                         [unbound-as-quoted #%top]))
    (define-syntax-rule (1-arg-lambda (x) expr) (lambda (x) expr))
    (define-syntax-rule (1-arg-app e1 e2) (#%app e1 e2))
    (define-syntax-rule (1-form-module-begin e) (#%module-begin e))
    (define-syntax (no-literals stx) (raise-syntax-error #f "no" stx))
    (define-syntax-rule (unbound-as-quoted . id) 'id))
> (module not-ok 'lambda-calculus
    (lambda (x) (x x x)))
eval:6:0: #%app: use does not match pattern: (#%app e1 e2)
  in: (#%app x x x)
```

`#%module-begin` sees the whole module first, so a language can fully expand it and analyse the core forms; Typed Racket is a type checker and optimizer installed this way, and the `#lang` protocol itself stays fixed so every language still expands to the same ~20 core forms and links with the others ([Racket §7](../languages/racket/metaprogramming.md#7-languages-lang-readers-and-interposition-points)). Turnstile goes further and writes the typing rules themselves as macros (§2.10). Rosette is a `#lang` whose forms are lifted to symbolic values, so a DSL's interpreter run on symbolic inputs is its verifier: "write an interpreter, get a verifier" ([Rosette §3](../languages/racket/rosette.md#3-a-solver-aided-dsl-write-an-interpreter-get-a-verifier)). F\* has the nearest equivalent among the provers: `#lang-<name>` hands the rest of a file to a parser registered by a plugin, which is how Pulse lives in F\* files ([F\* §7](../languages/fstar/metaprogramming.md#language-extensions-with-their-own-parser-and-checker)). PlusCal is the older form of the idea: a surface language inside a comment, translated into TLA+ between markers in the same file, which users then edit until source and translation drift ([TLA+](../languages/tla/metaprogramming.md#pluscal-a-translated-surface-language)).

Terra embeds whole languages through parser extensions keyed by entry keywords: a Lua table names the keywords, its function receives a lexer, and `import` activates it lexically; Regent, a task-parallel language still shipped with Legion in December 2026, overloads `task` this way beside Lua and Terra in one file. Its DSLs are staged interpreters, Taha's "A staged interpreter is a translator": an interpreter over an IR whose result is code ([Terra §10](../languages/terra/metaprogramming.md#10-staging-a-dsl-compiler-end-to-end)).

**A built-in DSL in place of macros (added with Flix).** Flix has no macros, so its one large DSL, Datalog, is part of the compiler, and its design paper lists what a library version would lose: the syntax, well-formedness checks, the row type system, the range-restriction and stratification checks, and IDE autocompletion of predicates ([Flix Datalog §10](../languages/flix/datalog.md#10-why-built-in-not-a-library)). A Datalog program is an expression whose type is a row of its predicates; programs compose with `<+>` and are solved at run time.

```flix
// Flix (real, book fixpoints.md)
def getParents(): #{ ParentOf(String, String) | r } = #{
    ParentOf("Pompey", "Strabo").
    ParentOf("Gnaeus", "Pompey").
}

def withAncestors(): #{ ParentOf(String, String),
                        AncestorOf(String, String) | r } = #{
        AncestorOf(x, y) :- ParentOf(x, y).
        AncestorOf(x, z) :- AncestorOf(x, y), AncestorOf(y, z).
}
```

Because programs are assembled at run time, stratified negation (no recursion through `not`) is checked by a whole-program over-approximation that can reject programs which would be stratified; `#(Edge, Cyclic) -> e` hides every other predicate, a module system for the sublanguage. Its page sketches IAM evaluation in it (`Allowed(p, a, res) :- Can(p, a, res), not Deny(p, a, res).`) and states the limit: the answer is computed, not proved, with no quantifiers over infinite domains and no string patterns beyond guard functions ([Flix Datalog §12](../languages/flix/datalog.md#12-relevance-to-infrastructure-and-policy)). Flix's other compile-time mechanism is **purity reflection**: `Reflect.reflectEff` asks whether an effect type is empty and the monomorphiser replaces it with a constant per specialisation, so `Set.count` picks a parallel implementation for a pure argument with no run-time check; a type case restricted to two questions (pure or not; which JVM primitive) "so that it does not break parametricity in ways users can observe" ([Flix](../languages/flix/metaprogramming.md#purity-reflection-a-compile-time-type-case-on-effects)).

Nix and CUE embed no syntax. Nix generates other languages as strings with dependencies tracked in the string's context (§2.9); "Three languages meet in that string" (Nix, Bash, systemd escaping), and nothing checks the Bash. CUE's DSLs are schemas over data; its attributes (`@go(Name)`, `@protobuf(1,string)`, `@jsonschema(…)`) "do not influence the evaluation of CUE", accumulate under unification, and mean whatever the reading tool decides ([CUE §4](../languages/cue/metaprogramming.md#4-attributes-metadata-for-tools)).

| Option | Who | Trade-off |
| --- | --- | --- |
| Subscript protocol + operator overloading | Python (NumPy, pandas, xarray) | Meaning by run-time key type; `&` precedence trap |
| Expression objects resolved against a schema | Polars (Python and Rust), `pd.col`, SQLAlchemy | Pushdown and planning; schema errors at `collect()` |
| Quoted lambdas translated by a provider | C# `IQueryable`, F# `query { }`, Quill, PonyORM | Translatable subset fails at run time (EF, F#) or compile time (Quill static) |
| Monad comprehension by method shape | C# `from … select`, F# computation expressions (`Bind`, `MergeSources`, `Quote`) | C#: no `and!`, no custom keywords |
| Text → type parser as a library | Zig (`fmt`, clap, sqlite), TS (Hono, Kysely, ArkType) | Strings because syntax isn't visible; TS writes the parser twice (ArkType) |
| Derive the adapter from a declaration instead of parsing a string | Blood (`@derive(http.Route)` on a handler, `@derive(cli.Command)` on a struct) | No string DSLs; the path lives in the function's name ("a parameterless route can only use its name until functions carry attributes") |
| Grammar extension (syntax categories + elaborators) | Lean (`declare_syntax_cat`, `html%`, `jsx%`, extensible `do`) | Library DSLs reach built-in quality; global category names |
| Declarative grammar entries that parse and print from one rule | Rocq (`Declare Custom Entry`, notations with scopes; `Number Notation`/`String Notation` hooks) | Cannot compute while parsing; overloading by scope, not type |
| Fixed grammar with mixfix names, binding `syntax`, pattern synonyms | Agda (`if_then_else_`, `≡-Reasoning`, `DISPLAY`) | Predictable parser, readable maths; no custom literal syntax; `DISPLAY` not type-checked ("can make Agda crash") |
| Rebindable `do`, idiom brackets, binder-shaped operators | Idris 2 (`let (>>=) = bindL`, `[\| … \|]`, `typebind`/`autobind`), Haskell (`QualifiedDo`, `RebindableSyntax`, `OverloadedLabels`), Agda (qualified `M.do`) | No macros needed for linear or indexed monads; no new tokens |
| Raw-string quasi-quoters returning code | Haskell `[name\| … \|]` | Any syntax; no escaping; errors positioned by hand; stage restriction |
| Quotation elaborated into a user DSL type | Idris 2 `%TTImpLit` + `%macro` | Expressions only; Idris's grammar |
| `#lang`: reader + module language + interposition points (`#%module-begin`, `#%app`, `#%datum`, `#%top`) | Racket (Typed Racket, Scribble, Datalog, teaching languages) | Readers can make code unreadable to others; tools must query the language (`get-info`) |
| Readable grouping layer + macro-extensible precedence parsing; binding spaces | Rhombus (shrubbery, enforestation, `space.enforest`) | Macros limited to their own group; parsed terms opaque to macros |
| Interface as a type read by several interpreters | Haskell Servant (server, client, docs, OpenAPI from one API type) | Instance-resolution errors print the expanded `ServerT` type; compile time grows with the API |
| Interpreter lifted to symbolic values as the DSL's verifier | Racket Rosette, Serval | Unlifted constructs silently escape to concrete evaluation |
| Surface language plugged into the compiler by `#lang-` | F\* (Pulse) | Plugin ABI tied to compiler internals |
| Surface language translated in place into the host spec | TLA+ PlusCal | Users edit generated text; drift warnings |
| Templates with slots fixed to scope positions; policies built only through an AST | Cedar (`?principal`, `?resource`; JSON, `pst`) | Little abstraction; no injection |
| Well-typed interpreter: the object language's type system as an index | Idris 2 (`Expr : Vect n Ty -> Ty -> Type`), Agda (intrinsically typed checker) | Only well-typed object programs can be built; the standard dependently typed DSL shape |
| Expanders selected by instance | Ship (`op (expands)` on a behavior) | Type-directed syntax |
| Plug-in syntax delimiters | AnTT `⟦◌⟧`, `quote { … }` | Host plug-in in Rust; unused by Rattle |
| Templates with typed holes | Python t-strings | Static parts are a cache key; holes keep source text |
| Deep embedding with proved rewrites | Bend `proof_typed_eval` (`opt_sound`) | Only languages you define |
| Tagged templates | TypeScript | Literal parts untyped (`TemplateStringsArray`) |
| Result builders: statements rewritten into typed builder calls | Swift (`@ViewBuilder`, `RegexBuilder`) | Exact static trees (SwiftUI); huge types, slow type checking, opaque errors |
| Proc-macro syntax over tokens, building a typed tree | Rust (Leptos `view!`, Dioxus `rsx!`, `sqlx::query!`) | Any syntax; unsandboxed; trait-solver depth limits on deep trees |
| Templates as effects: interpolation desugars to `write`/`splice[A]`, a handler gives the meaning | Effekt | Splice types checked; literal text not |
| Handlers and blocks as the DSL mechanism (parsers, generators, search, probabilistic programs) | Koka, Effekt | No new syntax; DSL performance depends on handler compilation |
| Control structures as library functions over blocks (`while`, `with finally`) | Koka (`with` captures the rest of the block), Effekt (trailing blocks) | Every block a closure the optimizer must remove |
| Typed member forwarding (`@dynamicMemberLookup` over `KeyPath<T, V>`) | Swift | Wrappers expose the wrapped type's fields, typed |
| Typed call-site macros taking lambdas that never exist at run time | Sui Move (`vector::map!`, `fold!`) | Call-by-expression evaluation |
| Specification language built into the compiler | Move (MSL `spec` blocks, schemas applied by name pattern), SPARK (aspects) | Fixed vocabulary; the only rich DSL in each language |
| Unhygienic splicing of target-language text | Effekt `extern` templates, ATS `%{ … %}` and `$extfcall` | Unchecked; the declared capture set (Effekt) is the only safety statement |
| None beyond operators, UFCS, interpolation | Hylo, Vale, SPARK (RecordFlux generates SPARK from outside); Dafny (datatypes + interpreters with proofs, `Std.Parsers`); P (is itself a DSL; generation from outside by PeasyAI); Quint (library "spells", Choreo) | — |
| Syntactic broadcast building a lazy, dispatch-interceptable expression tree; fusion guaranteed | Julia (`f.(x)`, `.+`, `@.`, `Broadcasted` styles) | No column or shape checking before run time; users learn where fusion stops |
| Column symbols rewritten by macros into source → function → target pairs | Julia DataFramesMeta | Column names checked at run time |
| Typed HTML by context flags plus form-field rows; the handler's type derived from the form | Ur/Web (`xml ctx use bind`, `join`) | Loose content model; contexts "ad hoc"; errors print the encoding |
| Typed SQL as library combinators with row-typed scopes (tables, aggregate-only columns, results) | Ur/Web (`sql_exp`, `sql_query1`) | Large signatures; no migrations; some valid SQL rejected |
| Language-integrated query staged by an effect (`wild`) with a normalisation theorem | Links | Recursion banned in queries; translation at run time from IR |
| Macro DSLs escaping expressions into data; vocabulary checked at expansion, schema at run time | Elixir Ecto | Errors split between compile time and run time; schema checks avoided to keep dependencies runtime |
| Checks that need another module run after all modules compile (`@after_verify`) | Elixir Phoenix verified routes, LiveView component calls | Warnings, not errors; literal segments only |
| Compile-time change tracking derived from templates | Elixir LiveView (HEEx) | Disabled when templates use variables; syntactic |
| Element-specific property rows; type-level template parsers | PureScript (Halogen, react-basic-dom, Deku `pursx`) | No content model; compile time with large rows or long templates |
| Parser extensions keyed by entry keywords; staged interpreters | Terra (Regent, Orion, Darkroom, Opt) | Global keywords per scope; DSL types invisible to the host checker |
| A built-in, row-typed logic sublanguage with static stratification, in place of macros | Flix Datalog | Every DSL needs compiler work; a second evaluator (8–13× slower than Soufflé's interpreter, as reported) |
| Uninterpreted attributes that accumulate under unification, read by tools | CUE (`@go`, `@protobuf`, `@jsonschema`, `@tag`, `@embed`) | Meaning per tool; typos silent |
| Code for later stages as interpolated strings with tracked dependencies | Nix (`''…''` scripts, `pkgs.formats`) | Several languages and escaping schemes in one literal; nothing checks the generated code |
| Fixed syntax sugar only (struct expansion for named arguments, `Json` literals, duration literals, interpolation, `test "…" { }`) | Wing | Nothing for users to extend; policies over the output go in platforms' untyped `postSynth`/`validate` hooks instead ([Wing §5](../languages/wing/metaprogramming.md#5-platforms-programs-over-the-synthesized-output)) |

### 2.9 Deploy-time as a stage: Wing's preflight and inflight

§2.5 compares code that runs inside the compiler. Wing has a stage between compile time and run time. **Preflight** runs once, in Node, during `wing compile`, and builds infrastructure. **Inflight** is compiled to separate files, bundled per compute host, and runs after deployment. design.md calls the same stage `deploy` ([§8.1](../design.md#81-three-stages)). Full treatment: [Wing phases](../languages/wing/phases.md).

```wing
// Wing (real), tests/valid/hello.test.w
bring cloud;

let bucket = new cloud.Bucket();
let queue = new cloud.Queue();

queue.setConsumer(inflight (message: str) => {
  bucket.put("wing.txt", "Hello, {message}");
});
```

The phase is part of the type. `inflight (num): num` and `preflight (n: num): num` are different function types, and crossing the boundary is an ordinary type error: `Cannot create preflight class "Bucket" in inflight phase`, `Cannot call into inflight phase while preflight` ([Wing phases §3](../languages/wing/phases.md#3-what-the-compiler-rejects)).

The compiler turns each inflight closure into a class with two halves. The runtime half is its own file, a factory over the captures:

```js
// inflight.$Closure1-1.cjs (real, generated)
module.exports = function({ $bucket }) {
  class $Closure1 {
    constructor($args) {
      const {  } = $args;
      const $obj = (...args) => this.handle(...args);
      Object.setPrototypeOf($obj, this);
      return $obj;
    }
    async handle(message) {
      (await $bucket.put("wing.txt", String.raw({ raw: ["Hello, ", ""] }, message)));
    }
  }
  return $Closure1;
}
```

The preflight half is a hidden construct that says how to build the runtime half (`_toInflightType`) and what it uses (`_liftMap`):

```js
// preflight.cjs, inside class $Root (real, generated)
class $Closure1 extends $stdlib.std.AutoIdResource {
  _id = $stdlib.core.closureId();
  constructor($scope, $id, ) { super($scope, $id); $helpers.nodeof(this).hidden = true; }
  static _toInflightType() {
    return `
      require("${$helpers.normalPath(__dirname)}/inflight.$Closure1-1.cjs")({
        $bucket: ${$stdlib.core.liftObject(bucket)},
      })
    `;
  }
  get _liftMap() {
    return ({
      "handle": [ [bucket, ["put"]] ],
      "$inflight_init": [ [bucket, []] ],
    });
  }
}
```

`liftObject` runs at synthesis, after all preflight code. Data (strings, numbers, collections, structs, `Json`) becomes a JavaScript literal in the host's bundle. A resource becomes a client built from environment variables its `onLift` hook adds to the host. A deploy-time token becomes `JSON.parse(process.env["WING_TOKEN_…"])`. Each host is then bundled with esbuild, and preflight code never enters the bundle ([Wing phases §6.2](../languages/wing/phases.md#62-what-can-be-captured), [§7](../languages/wing/phases.md#7-bundling-tree-shaking-and-cold-start)).

| | Wing | Zig `comptime` | Scala 3 quotes/splices | Lean elaboration (`meta`) | Unison shipping | TS + effect / Alchemy | Racket phases (Batch B) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Stages | Preflight (compile + synth) → inflight (deployed) | Compile time → run time | Level 0 → level 1 | `meta` (elaboration) → run time | None in types; any closure can be shipped | Construction (deploy) → runtime; the same program runs in both | Phase 0 (run time), 1 (compile time of 0), 2, …; −1 is a template's point of view; one module instance per phase per expansion |
| Marker | `inflight` on closures, members, classes; preflight is the default | `comptime` on values, parameters, blocks; run time is the default | `'{…}`, `${…}` | `meta def`, `meta import` | `Remote.fork`, `Cloud.deploy` | Inner Effect requires `RuntimeContext`; `__ALCHEMY_RUNTIME__` bundler define | `define-syntax`, `begin-for-syntax`; imports shifted by `for-syntax`, `for-template`, `for-meta n`, `for-label` |
| Phase in the type | Every function, method, field, class | `comptime` parameters | `Expr[T]` under `Quotes` | `meta` declarations | None | Only effects that list `RuntimeContext` in `R`; declaring a resource has no phase | None (untyped); each binding lives at a phase |
| Cross-stage rule | Preflight → inflight only if liftable, read-only; inflight → preflight never | Comptime values usable at run time if representable | Locals only at their own level; lift by value (`ToExpr`); extrusion caught at run time | `meta` calls only `meta`; import twice to use in both | Values carry their dependencies by hash | Checked only for `RuntimeContext`; creating infrastructure at runtime is not a type error | A reference to a binding at the wrong phase is an unbound-identifier error |
| How a value crosses | Copied as a JS literal into the bundle, or a client from env vars | Constant folded into the binary | Pickled tree with numbered holes | Compiled code imported per phase | `Value.serialize` + code by hash | Construction re-runs at each cold start; deploy-time values arrive as env vars (Outputs) | Syntax objects with bindings; a value only by being quoted into syntax (`` #`#,p ``) |
| Phase-polymorphic code | No (`unphased` rejected, #435) | Yes (most code runs at either time) | Globals usable at any level | No (import twice) | n/a | Implicit: anything not requiring `RuntimeContext` | Yes, explicitly: require a module twice (`require` + `for-syntax`) and get two separate instances |
| Earlier stage's effects | Arbitrary Node I/O | No I/O except reading files with `@embedFile`/`@import` | Anything the compiler permits | Arbitrary `IO` | n/a | Arbitrary Effect code | Arbitrary; internal effects discarded per module expansion (separate compilation guarantee), I/O not tracked |
| What the earlier stage learns about the later | Method names called on each lifted object (`_liftMap`) | Nothing | The quoted tree | Everything (syntax is data) | Dependency hashes (`validateSandboxed`) | The bindings yielded (`host.bind` → IAM), not the calls made | Everything, as syntax: `#%module-begin` can fully expand the module and analyse its core forms |

Sources for the columns: [Wing phases §11](../languages/wing/phases.md#11-side-by-side-with-alchemy) and [§12](../languages/wing/phases.md#12-side-by-side-with-staged-programming), [Zig §3](../languages/zig/metaprogramming.md#3-compile-time-code-execution), [Scala §5.3](../languages/scala3/metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle), [Lean](../languages/lean4/metaprogramming.md#the-meta-phase), [Unison §4](../languages/unison/metaprogramming.md#4-shipping-closures), [TS + effect: a Binding.Service](../languages/typescript-effect/effects.md#a-bindingservice), [Racket §6](../languages/racket/metaprogramming.md#6-the-phase-tower) (whose own comparison table, [§6.7](../languages/racket/metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing), was written against this one).

Wing's lift rule is Scala's level consistency at one level, with `ToExpr` replaced by `liftObject`, which fails at synthesis rather than in the type checker (`Cannot lift object of type 'Node' into an inflight scope.`). Unlike Scala, the later stage is not a tree the earlier one can inspect; preflight learns only `_liftMap`. Unlike Unison, shipped code is named by a counter, not a hash.

Where the model breaks, from the Wing pages:

| Break | Evidence |
| --- | --- |
| No phase-polymorphic code | `unphased` parses and every use is rejected (#435, open since 2022-11); helpers are written once per phase (#6741) |
| Lift qualification is syntactic | `let b = this.bucket; b.put(…)` → `references an unknown preflight object, can't qualify its capabilities`; same for a bucket passed as a parameter (#7037), `if let` on an optional resource (#5636), a collection of resources |
| Interfaces hide calls | A call through an inflight interface compiles, records no op, and fails at run time with a permission error (#6673) |
| The escape hatch is unchecked inside | `lift { b: [put] } { … }` checks the op names; a missing grant in the body fails at run time |
| Capture is a copy at the end of preflight | A `MutArray` mutated after capture ships its final contents, typed `Array` inflight, frozen by nothing at run time; closures have no value identity |
| The deploy stage is unhygienic | Full Node I/O, no termination or reproducibility guarantee |

No Batch A language has a deploy stage between compile and run time, so the comparison table kept its columns through Batch A (the Racket column is Batch B's). Four pages supply pieces of one. Move's deploy step is publishing a package: the on-chain bytecode verifier re-checks the shipped artefact, so safety does not depend on the compiler, and Sui's modes guarantee that a build with test or spec code enabled "is not publishable" ([Move overview](../languages/move/assessment.md#the-verifier-not-the-compiler-is-the-safety-boundary)). OxCaml's page asks whether typed quotes could represent "code shipped to deploy time" and lists deploy-time code generation among their gains, at the cost of the compiler at run time and no JS target ([OxCaml](../languages/oxcaml/metaprogramming.md#options-for-a-new-language)). Effekt checks a stage-like boundary by capture set: `spawn` accepts only `() => T at {io, async, global}`, so no local handler or region crosses ([Effekt effects §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)). Rust's `sqlx` offline mode (query metadata cached as files for builds without a database) is the page's suggested pattern "for deploy-time facts (cloud schemas, account limits) that must be reproducible without network" ([Rust options](../languages/rust/metaprogramming.md#options-worth-taking)).

**Racket's phases beside the deploy stage (added with Batch B).** Racket's phase tower is the most worked-out staging discipline in the study (analysis), and its page compares it with the columns above. Its requirement, from the 2002 paper, is the one a deploy stage also needs: code "should execute the same if it is compiled all in advance, if it is compiled with interleaved execution, or if half the code is compiled today and the rest is compiled on a different machine tomorrow", and the compiler must be able to "strip all compile-time code from the final deliverable". The mechanism is separate instances: a module required for syntax is instantiated afresh for each module expansion and separately from its run-time instance.

```racket
;; Racket (real, Racket Guide §16.3.2, recorded output)
> (module number-p racket/base
    (provide p)
    (define p (random 10))
    (printf "picked ~a\n" p))
> (module use-p-at-compile-time racket/base
    (require (for-syntax racket/base 'number-p))
    (define-syntax (pm stx) #`#,p)
    (printf "was ~a at compile time\n" (pm)))
picked 1
> (module use-p-again-at-compile-time racket/base
    (require (for-syntax racket/base 'number-p))
    (define-syntax (pm stx) #`#,p)
    (printf "was ~a at second compile time\n" (pm)))
picked 3
> (require 'number-p)
picked 5
```

Three instances, three numbers. Read against the table: Racket answers "same code in two stages" neither with Wing's "never" nor Zig's "always, implicitly", but "explicitly, by importing again, and you get a separate instance", which its page names as "the property that lets one helper library serve the compiler, the deploy step and the runtime without sharing state". Scala crosses a stage with lifted values and quoted trees, Racket with syntax objects that keep their bindings; Lean imports a module twice to use it in both phases, Racket shifts the import's phase. Its page also draws the limit: Racket's phases are about when code runs *inside one build*, so a deploy stage like Wing's preflight "is not a Racket phase; it is phase 0 of a different program" (a `main` submodule, or a `#lang` whose module body builds data) ([Racket §6.7](../languages/racket/metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing)). Whether a deploy stage should be a phase the compiler isolates or a program the build emits is its first question for us, and [open question 13](../design.md#open-question-13-implicit-or-explicit-stages)'s.

Three other Batch B pages supply pieces. Cedar's typed partial evaluation splits a request into a known and an unknown stage and returns *residual policies* with a soundness theorem, "the nearest thing Cedar has to compile-time evaluation" ([Cedar §5](../languages/cedar/metaprogramming.md#5-partial-evaluation-as-staging)); its policies-as-types page proposes compiling each closure's row to a policy *template* at compile time and linking resource ARNs at deploy, so analysis happens once and linking is a substitution (analysis on that page, [policies-as-types §3](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time)). F\*'s partial evaluation for extraction is a compile-to-artefact stage in which generic code must reduce to a closure-free subset before code generation (§2.5). Haskell's static pointers ship code between processes of the same binary (§2.7), the run-time half of a deploy story without the deploy stage.

**Build systems, tiers and separate meta-languages beside the deploy stage (added with Batch C).** Batch C has no language with a typed deploy stage either, but five of its pages are about the stage boundary itself, and Nix and Guix are the only languages in the study whose whole purpose is an earlier stage that produces a plan for later ones. The same rows as the table above:

| | Terra / Lua | Nix strings; Guix G-expressions | Links tiers | Ur/Web tiers | Julia world age |
| --- | --- | --- | --- | --- | --- |
| Stages | Lua (definition) → Terra (JIT or saved binary) | Evaluation → build (sandbox) → activation / run time | Client, server, database, all at run time ("where", not "when") | Server, browser, database | One world per task; `eval` makes a newer world |
| Marker | `terra`, quotes `` ` `` and `quote … end`, escapes `[…]` | Nix: none (strings); Guix: `#~` quotes build code, `#$` splices a host value, `#+` the native build when cross-compiling | `client` / `server` on functions; `query { … }` or `<--` for the database | None: decided by whole-program reachability (`Rpcify`) | `invokelatest` to cross into the newest world |
| Phase in the type | Quotes get a Terra type once built; Lua has no `Code<T>` | None | Database tier only (`wild` effect); locations are run-time hints | None; a separate analysis (`Sidecheck`) after type checking | None |
| Cross-stage rule | Lua values copied in at definition; Terra variables are symbols in Lua | A splice of a package becomes its output path **and** a build input | Unannotated functions run wherever their caller runs | Server-only and client-only primitives; embeddable types only | Code sees only methods that existed when its world began |
| How a value crosses | As a constant; Lua aggregates as raw pointers, also into saved binaries | As text with string context (Nix); as a store path in a quoted S-expression (Guix) | JSON or `Marshal`; server continuations shipped to the client | Serialised into the page or the URL; functions refused | n/a (one process) |
| Earlier stage's effects | Unrestricted Lua I/O | Pure evaluation (Nix, except IFD); host Scheme (Guix) | — | — | — |
| What the earlier stage learns about the later | Types and code of every quote it built (`gettype`, `printpretty`) | Every store path the later stage's code mentions | The IR of closures passed to queries | The whole program's entry points (every URL) | — |

Sources: [Terra staging-compared](../languages/terra/staging-compared.md), [Nix metaprogramming §5](../languages/nix/metaprogramming.md#5-macros-quoting-staging), [Links tiers](../languages/links/tiers.md), [Ur/Web typed web §10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets), [Julia §9](../languages/julia/metaprogramming.md#9-eval-and-world-age).

Nix's string context is dependency tracking with no types: interpolating a package into a script prints its path *and* records it as an input of whatever derivation the string ends up in, so "Nobody lists runtime inputs by hand". The cost is that the later stage's code is text: "Three languages meet in that string" (Nix, Bash, systemd's escaping), and nothing checks that the generated Bash parses ([Nix §5](../languages/nix/metaprogramming.md#5-macros-quoting-staging)). Guix keeps the tracking and replaces the text with a quote:

```scheme
;; Guix (real, Guix manual 8.12 "G-Expressions")
(define build-exp
  #~(begin
      (mkdir #$output)
      (chdir #$output)
      (symlink (string-append #$coreutils "/bin/ls")
               "list-files")))

(gexp->derivation "the-thing" build-exp)
```

"Gexps carry information about the packages or derivations they refer to, and these dependencies are automatically added as inputs to the build processes that use them." The Nix page reads a gexp as "a quote whose splices are tracked", the closest prior art in the study for collecting a shipped closure's inputs, and permissions, from its splices (analysis on that page). `file-append` makes the staging decision visible: `#$(file-append coreutils "/bin/uname")` puts the absolute path into the script as a string at host time, while `(string-append #$coreutils "/bin/uname")` emits code that builds it at run time; `with-imported-modules` ships host modules into the build stratum, closure conversion by hand. Gexps are untyped and their bodies are checked only when the build runs them. For values that exist only after a later stage, the Nix store writes *deriving paths* (`/nix/store/…-firefox-98.0.2.drv^out`, "output `out` of that `.drv`") and dynamic derivations' `builtins.outputOf`, typed placeholders for a later-stage value carried as data, the store's counterpart of Alchemy's `Output<T>` ([Nix store §4](../languages/nix/store.md#4-derivations-and-deriving-paths)); the earlier escape, import from derivation (evaluation pauses to build), is forbidden in Nixpkgs CI because builds then serialise.

The NixOS module system is the deploy stage's configuration layer, and it reflects on declarations: every option is declared once with a type, defined by any number of modules, merged by its type (`listOf` concatenates, `bool` must agree, priorities via `mkForce`/`mkDefault`), and the documentation manual is generated from the declarations. The whole configuration is a fixed point every module reads, which works only because the set of keys a module defines must be computable before any value is: a conditional on the whole `config` block is `infinite recursion encountered`, and `mkIf` "pushes the conditional down" into each definition ([Nix modules §2](../languages/nix/modules.md#2-evaluation-is-a-fixed-point)). Overlays (`final: prev: { … }`) give late binding through the same kind of fixed point, and `callPackage` injects dependencies by reading a function's parameter names with `builtins.functionArgs`, "the untyped cousin of Effect's `R` + Layers" ([Nix §3](../languages/nix/metaprogramming.md#3-late-binding-fix-overlays-overrides)).

Terra's staging comparison draws two conclusions for a three-stage language ([staging-compared §5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language)). Cross-stage persistence should split, as MetaOCaml's analysis does, into values that cross **by name** (a global the later stage also has), values that cross **by value** (lifted data), and a kind for values that **cannot cross** (a mutable reference, an open channel, a pointer into the generator's heap): Terra converts by value and silently bakes pointers, which is correct in its JIT and wrong in a saved binary. And "only Wing and Unison treat 'ship the later stage to another machine' as the main use" (analysis on that page); Terra's rule was designed for the JIT case. Terra's "compartmentalized runtimes" (Terra code "can run in another thread … without worrying about interaction with Lua's runtime or garbage collector") are the property a deploy stage needs of what it ships.

Julia's world age is a worked answer to "code defined by a later stage must not change the meaning of already-compiled code": each task runs against a snapshot of the method table, a method defined by `eval` is visible only from the next top-level statement or through `invokelatest`, and "Julia may assume that the world age does not change within the execution of an ordinary function". Since 1.12 the rule also covers bindings, so a redefined `struct` coexists with old instances. Its page asks whether deploy-stage definitions should reach runtime closures only through such a snapshot ([Julia §9](../languages/julia/metaprogramming.md#9-eval-and-world-age)).

Links and Ur/Web separate *where* code runs, at one time, where Wing and Alchemy separate *when*; Links's tiers page asks whether the two should be one concept. Ur/Web decides sides by whole-program analysis, and its POPL 2015 paper reports this as the top complaint from production users: the analysis "leads to error messages that confuse even experienced Ur/Web programmers", after the designers had feared that "tagging monadic computation types with sidedness information" would be "too complex" ([Ur/Web typed web §10](../languages/urweb/typed-web.md#how-the-compiler-decides-where-code-runs)). Links leaves locations as run-time hints, so "the checker cannot reject a DOM call on the server or a database call shipped to the browser", while the typed and polymorphic RPC calculi that put locations in function types exist with proofs and are not implemented in Links. Ur/Web also names every table, sequence and handler from its module path, private to the module that declares it, "the closest thing in Ur/Web to infrastructure declared in a program", with no deploy step: the schema script is run by hand and the binary checks it at start-up.

Three smaller pieces. Elixir's `@after_verify` is a check stage after compilation, re-run when runtime dependencies change (§2.5, §2.8). CUE's evaluation is hermetic and its effects are dataflow tasks in `_tool.cue` files that `cue cmd` schedules by data dependency, its page's candidate shape for deploy-stage effects ([CUE overview](../languages/cue/assessment.md#6-effects-live-outside-in-a-dataflow-tooling-layer)). Flix records each dependency's public effect signature in a lock file and refuses silently widened effects; its page asks whether a deploy gate could hash each runtime closure's effect set the same way ([Flix overview](../languages/flix/assessment.md#questions-it-raises)).

### 2.10 Metaprograms inside the type checker: elaborator reflection, tactics, typing rules as macros (added with Batch B)

§2.5 lists Lean's elaborators and tactics as one mechanism among many. Batch B's provers show the design space around it: a metaprogram that runs inside the type checker, sees types, may ask the checker to unify, normalise or infer, and returns terms, declarations or proofs. This is the machinery the dependent-types answers in §2.1–§2.4 lean on whenever a *declared* type has to become a code or a new declaration.

**Same task: let the checker fill an argument the caller left out.** Agda turns any implicit argument into "solved by a program":

```agda
-- Agda (real, manual "Implicit arguments", tactic arguments)
defaultTo : {A : Set} (x : A) → Term → TC ⊤
defaultTo x hole = bindTC (quoteTC x) (unify hole)

g : (x : Nat) {@(tactic defaultTo x) y : Nat} → Nat
g x {y} = x + y

test-g : g 4 ≡ 8
test-g = refl
```

F\* hands one obligation to a tactic and leaves the rest of the verification condition to the SMT solver, its stated design centre ("use the SMT for the things it can do well, and mostly write tactics to 'preprocess' obligations"):

```fstar
// F* (real, doc/book/code/Part5.Pow2.fst)
let pow2_bound_19'' (x:nat{x <= 19}) : Lemma (pow2 x < 1000000) =
  FStar.Math.Lemmas.pow2_le_compat 19 x;
  assert (pow2 19 == 524288) by compute ();    // normalize instead of asking Z3 to unroll pow2 19 times
  assert (pow2 x < 1000000);
  ()
```

Idris 2 exposes the elaborator as a data type of requests (`Check`, `Quote`, `Goal`, `GetType`, `GetCons`, `Declare`, `ReadFile`, …) that the elaborator interprets, so a script pattern-matches and builds `TTImp` and `Decl` like any data ([Idris 2 §3](../languages/idris2/metaprogramming.md#the-elab-monad)). Rocq has no single answer: Ltac (whose manual calls it "the Achilles' heel"), Ltac2 (a typed ML whose backtracking primitives come with equations, but "there is no way to statically guarantee that a Rocq term resulting from an Ltac2 computation will be well-typed"), SSReflect, Rocq-Elpi (λProlog with higher-order abstract syntax, on which Hierarchy Builder is built) and MetaRocq, all over a kernel that re-checks their output ([Rocq §5](../languages/rocq/metaprogramming.md#5-tactic-languages)).

| | Lean 4 | Idris 2 | Agda | Rocq | F\* | Racket (Turnstile) |
| --- | --- | --- | --- | --- | --- | --- |
| Metalanguage | Lean | Idris (`Elab`) | Agda (`TC`) | Ltac, Ltac2, SSReflect, λProlog (Elpi), Gallina (MetaRocq), OCaml | F\* in the `Tac` effect | Racket macros |
| Levels | `MacroM`, `MetaM`, `TermElabM`, `TacticM`, `CommandElabM` | One monad | One monad | One per system | One effect; splices, pre/postprocess hooks | Expansion itself |
| Object terms | `Expr`, `Syntax`; hygienic macros | `TTImp` (typed only as `TTImp`) | `Term`, de Bruijn, not hygienic | Several representations, little sharing | `term`; static quotes; `inspect` effectful | Syntax objects with bindings, types as properties |
| Entry points | `macro`, `elab`, `by`, deriving handlers | `%runElab`, `%macro`, `%TTImpLit` | `macro`, `unquoteDecl`/`unquoteDef`, `@(tactic t)` | Tactics, `MetaRocq Run`, `Elpi`, plugins | `by`, `synth_by_tactic`, `%splice`, `%splice_t`, `#lang-` | `define-typed-syntax`, `#lang` |
| Who checks the output | Small kernel | The same elaborator (no kernel) | The same checker (no kernel) | Kernel, and `rocqchk` again | Core re-checks, except typed splices that return a derivation | The imported rules themselves |
| Compile-time I/O | Full `IO` in commands, untracked | `ReadFile`/`WriteFile`, untracked | `execTC` of allow-listed programs, outside `--safe` | Gallina none; plugins anything | None in `Tac`; plugins compiled | Arbitrary; internal effects discarded |
| Speed | Compiled meta code (`meta import`) | Not described | Interpreted ("large reflective proofs are slow") | `vm_compute`/`native_compute` for reflective proofs | Interpreted, or compiled plugins (stale-plugin hazard) | Compiled macros |

The table's columns are from [Lean](../languages/lean4/metaprogramming.md#3-macros-elaborators-syntax-and-the-meta-phase), [Idris 2 §3](../languages/idris2/metaprogramming.md#3-elaborator-reflection), [Agda §3](../languages/agda/metaprogramming.md#3-reflection), [Rocq §5–9](../languages/rocq/metaprogramming.md#5-tactic-languages), [F\* §3](../languages/fstar/metaprogramming.md#3-meta-f-tactics-and-metaprograms-in-f) and [Racket §9](../languages/racket/metaprogramming.md#9-turnstile-type-checking-as-macro-expansion); the Agda page summarises Lean's levels the same way.

**Proving the metaprogram itself.** Two Batch B designs go past "the kernel re-checks the output". MetaRocq quotes terms and declarations into an inductive `Ast.term` that mirrors the kernel and formalises the calculus around it (PCUIC: confluence, subject reduction, a verified type checker and verified erasure, ~300k lines), so a metaprogram can be proved correct against a formal typing relation; "Lean's `Expr` is also data, but there is no formal typing relation for it inside Lean" ([Rocq §7](../languages/rocq/metaprogramming.md#7-metarocq-gallina-over-its-own-syntax)). F\* specifies part of its own typing judgment in F\* (`FStar.Reflection.Typing`, 1,252 lines), so a DSL checker can return elaborated declarations *with* a typing derivation and F\* adds them without re-checking; Pulse's checker is such a plugin, and the specification "only covers parts of Tot fragments of F\*" ([F\* §7](../languages/fstar/metaprogramming.md#typed-splices-a-dsl-checker-that-proves-its-own-output-well-typed)).

**Typing rules as macros.** Turnstile writes a type checker as macros: each typed form is a `define-typed-syntax` written like a bidirectional rule, and Racket's lexical scope is the type environment.

```racket
;; Racket, Turnstile (real, Turnstile Guide §1.6)
(define-typed-syntax (#%app e_fn e_arg ...) ≫
  [⊢ e_fn ≫ e_fn- ⇒ (~→ τ_in ... τ_out)]
  #:fail-unless (stx-length=? #'[τ_in ...] #'[e_arg ...])
                (format "arity mismatch, expected ~a args, given ~a"
                        (stx-length #'[τ_in ...]) #'[e_arg ...])
  [⊢ e_arg ≫ e_arg- ⇐ τ_in] ...
  --------
  [⊢ (#%app- e_fn- e_arg- ...) ⇒ τ_out])
```

Turnstile+ adds normalisation by macro expansion and builds a dependently typed calculus and Cur, "a prototype proof assistant", as libraries. Because any library may add rules, the trusted core is whatever modules were imported: the POPL 2020 paper shows a library proving `(= false true)`, then three mitigations, all macros (`define-axiom`, `print-assumptions` like Lean's `#print axioms`, a `require/report` that warns on imports outside the trusted core language) ([Racket §9.3](../languages/racket/metaprogramming.md#93-dependent-types-as-macros)). Rhombus keeps the binding protocol as *static information* "without forcing an expansion order", and Shplait's ML-style type checker runs in it.

**Proof by reflection** (already an idea in §4 from Lean and AnTT) has its flagship users here: Rocq's `ring` (an untrusted ML reifier, a Gallina normaliser, one soundness lemma) and Micromega's `lia` (an untrusted oracle finds a Positivstellensatz certificate, a reflective checker verifies it), Agda's standard-library ring solver (`solve-∀`), with `primEraseEquality` to shrink generated proof terms. Rocq trusts `vm_compute` and `native_compute` inside the kernel without listing them in `Print Assumptions`, where Lean adds a named axiom per `native_decide` ([Rocq §10](../languages/rocq/metaprogramming.md#10-proof-by-reflection-compile-time-computation-that-is-trusted)). Quint's Lean elaborator shows the division of labour from the other side: `quint_module "spec.qnt"` reads a Quint file during Lean elaboration and generates Lean definitions, a Veil module and SMT proof obligations, so a small spec language for engineers borrows a host with full metaprogramming and a kernel ([TLA+](../languages/tla/metaprogramming.md#quints-lean-elaborator-compile-time-code-generation-in-the-other-direction)). Haskell's equivalent hook is the type-checker plugin (§2.1), whose evidence is an unchecked axiom. Dafny, Cedar, TLA+ and P have no metaprograms inside the checker; Dafny's C# plugins see the AST but are "an experimental aspect" over an AST "constantly evolving".

Batch C has no user metaprograms inside a type checker; it has two fixed decision procedures and one open compiler. Ur/Web's checker proves disjointness and applies its record laws itself, "no syntax for writing manual proofs", the fixed-procedure end of the spectrum that Rocq's `ring` and Lean's tactics occupy with user code; PureScript's solver decides `Union`, `Cons`, `Lacks`, `Nub`, `RowToList` and the `Symbol`/`Int` relations. Julia's compiler is written in Julia and parameterised by an `AbstractInterpreter` that packages subclass (custom inference, overlay method tables that GPU compilers use to swap CPU-only methods), with "Compiler internals change every release" as the stated cost and nothing typed in the result ([Julia §7](../languages/julia/metaprogramming.md#7-compiler-plugins-abstract-interpreters-and-overlay-method-tables)). Terra's macros and exotype properties run during Terra type checking, as Lua.

---

## 3. Tensions

| Tension | Evidence | Positions taken |
| --- | --- | --- |
| **Runtime code reflection vs parametricity and proof rewriting** | design.md §8.3: `reflect(fn x => x + 0) != reflect(fn x => x)`; Unison `specialize` hashes differently from `f x`; Vine: reading a net mid-reduction is an interaction | Ship: bodies only for pure fns, only at compile time. Vine: reflection only through a bound. Unison PR: `Meta.*` in `{IO}`. Bend: forbidden by affinity. Rattle: proof time only. Python: unrestricted. Batch A: only code written as a quote is inspectable (OxCaml `<[ ]>`, Swift `#Predicate`); Move resolves code by name and never reads it; Effekt reads no code and types the captures instead. Batch B: F\* states the principle as a design rule (quotes are static because "`1+2 == 3` in F\*, and functions are expected to map equal arguments to the same result"; dynamic `quote` only in `Tac`; sealed metadata); Idris 2, Agda and Rocq quote only at check time; Racket keeps syntax objects at run time but closures opaque (changed with F\*: the tension now has a precedent that resolves it by rule rather than by omission). Batch C: Ur/Web keeps names opaque so record code stays parametric ("free theorems"), at the cost of labels written twice; Flix's purity reflection asks only "pure or not" so it "does not break parametricity in ways users can observe"; Links reads closures' IR only inside its query compiler, never in user code |
| **Hermetic compile time vs I/O** | Zig: none (`build.zig` configure step, cache-poisoning check); Ship: four read services recorded in `closure_hash`; Lean: full IO "invisible to Lake"; Scala macros "may read files, the clock, the network"; F# type providers read URLs; Bun macros spawn `git`; Wing preflight is a Node process with `fs` and `util.exec`, and its output is a deploy plan; Blood: a `const` may use "no `needs` and no allocation", and a deriver no services; Swift macros run in a sandbox with no file or network access; Rust proc macros and `build.rs` have the compiler's privileges, are run by the IDE, and `sqlx` queries a live database at build time; Batch B: Racket discards compile-time internal effects per module expansion but cannot undo I/O; Idris 2 `ReadFile`/`WriteFile` untracked; Agda `execTC` allow-listed and outside `--safe`; Template Haskell I/O tracked only by `addDependentFile`; Rocq's Gallina is pure and total, its tactics and plugins are not; F\* tactics are an effect | Pure + separate build stage (Zig, Rust `const fn` + `build.rs`), no services at all (Blood), sandboxed plugin process (Swift), effect row + recorded reads (Ship), anything (Lean, Scala, F#, Bun, Wing, Rust proc macros), anything with internal effects discarded per instance (Racket), an allow-list of executables gated by a safety flag (Agda), a pure total core beside effectful tactics (Rocq, F\* `Tac`). Batch C: anything, "unrestricted, uncached, unrecorded" (Terra's Lua); anything, with a build graph classifying each edge compile, export or runtime (Elixir/Mix); pure by contract, partly checked (Julia generators); hermetic evaluation with declared injection points (CUE `@embed`, `@tag`); pure evaluation suspended only by import from derivation, forbidden in CI (Nix) |
| **Type-level power vs termination and error messages** | TS: 100 / 1,000 / 10,000 / 100,000 budgets, "excessively deep"; Scala: 32 inlines, stuck match types; Zig: 1,000 branches, errors from std; Vine: 2,000 steps, "cannot find impl"; Lean: heartbeats, `whnf` per transparency; Blood sidesteps it by computing no types, and bounds its derivers instead (`@budget(max_steps)`, 8 expansion rounds); Koka's implicit search is Turing-complete by accident and capped at 4 shrinking elaborations; Rust `typenum`/`frunk` errors need a filter tool, Leptos trees hit "queries overflow the depth limit!"; ATS reports a missing template instance only at C generation; Swift result-builder bodies "unable to type-check this expression in reasonable time"; Batch B: Haskell type families "may unpredictably diverge" past `UndecidableInstances`, get stuck, and Servant mistakes print the expanded `ServerT` type; Idris 2 and Agda report failed proof searches and unsolved constraints; Agda's termination checker rejects the obvious generic `fold`; F\* type checking is undecidable and SMT-bounded | Fuel computed from input (Zig std), a declared step budget per generator (Blood), errors as values (ArkType `ErrorMessage`), user errors (`@compileError`, `compiletime.error`, `Std.Comptime.fail`, Blood `DerivePlan.Refuse { field, reason }`; Haskell `TypeError`, `Unsatisfiable`; Idris 2 `failing` blocks as negative tests of types), errors generated from grammars by progress (Racket `syntax-parse`), totality (floated; Idris 2 and Agda unfold only total definitions). Batch C: a fixed decision procedure with built-in laws and no user type-level recursion beyond `map` (Ur/Web; errors still "use advanced concepts explicitly" and print `map colMeta`); a 1,000-step instance search with custom `Fail` errors, at a reported ~800 ms per trivial class over a 200-field row and errors "around 152Kb" (PureScript); a termination theorem for lazy property queries plus a depth cap (Terra exotypes) |
| **Reflection vs tree-shaking / AOT** | .NET: `[DynamicallyAccessedMembers]` "a contract, not a hint", `[RequiresUnreferencedCode]` bubbling, `Reflection.Emit` unavailable under Native AOT; effect Schema JIT uses `new Function` (blocked by CSP); Zig `@errorName` table emitted only if some call has a runtime error | Move to compile-time generation (.NET guidance), per-type rodata (Zig), reflection visible in signatures (Vine, Deepkit). Batch A: Embedded Swift drops `Mirror` and `Codable` ("intentionally unsupported long-term" for `Mirror`); Rust puts reflection in const evaluation and emits only the tables asked for; OxCaml's run-time quotes need the native compiler at run time and do not reach js_of_ocaml (analysis: the same constraint for any JS target). Batch B: Racket's phases exist so "the compiler must be able to strip all compile-time code from the final deliverable"; GHC's implicit cross-stage persistence linked compile-time-only libraries into the binary until explicit level imports (9.14); Haskell's run-time `TypeRep` needs `Typeable` evidence, not a global table. Batch C: Julia's `--trim` strips IR and its manual recommends the optionally generated form because purely `@generated` functions "might be impossible to statically compile"; Terra's saved binaries carry no type information unless the generator emits it; PureScript leaves type-class dictionaries at run time unless an optimiser inlines them |
| **Reflect/reify symmetry vs untyped value sides** | effect `Schema.make<…>(ast)` is a cast; ZIO `ast.toSchema` gives shape not type; Lean `Quote` doesn't round-trip; Zig can read but not write decls and error sets; Unison `Value` untyped, `load` picks any `a`; Scala `fromProduct`/`selectDynamic` cast; Blood reflects (`std.meta.Schema`) but reifies nothing: `quote` yields an untyped `Expr` and output is type-checked only after expansion; Rust's `type_info` and Swift's `Mirror` read and never create; Effekt's `repr` describes values, not types; Batch B: Agda's codes are provable but don't reach declared records, its reflection reaches them but proves nothing; MetaRocq and Idris 2 generate declarations with no link to the source | Floated law `reify(reflect(T)) == T` ([§6.4](../design.md#64-derivation)); Rattle's `view : Self → Variants shape` is typed; OxCaml makes quote and splice cancel in the type checker (`<[$A]> = A`, [OxCaml §4](../languages/oxcaml/metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices)), a symmetry law for code, not for record types. Changed with Batch B: F\*'s `TypeRepr` splice generates a representation type with `down`/`up` and states the round trip, proved by SMT in one direction and failing on fuel in the other; Haskell's `Generic` is a reflect/reify pair (`from`/`to` with `Rep a`) at compile time; Haskell's `eqTypeRep` makes a run-time check yield a static equality. Batch C: PureScript's `codec-argonaut` builds codecs from primitives "guaranteed to roundtrip" by construction, unproved; Julia's `if @generated … else …` must keep two branches equal, unchecked; CUE's Go generation is a stated over-approximation, sound in one direction only |
| **Implicit vs explicit quoting** | C#: `var` picks the delegate, an overload picks a tree; F# explicit and complete; Scala levels visible, extrusion caught only at run time; Wing: the `inflight` keyword marks the closure, captures are lifted implicitly, `lift {obj: [ops]} { … }` is explicit only about operations; Swift and OxCaml are explicit (`#Predicate { … }`, `<[ … ]>`); Effekt's `box` is explicit and the capture set implicit; Batch B: Template Haskell `[\| x \|]` lifts a local implicitly by serialisation (`$(lift x)`), and GHC 9.14 made the *level* of every import explicit; Haskell's `static e` is explicit about code and `cap` about data; Racket quotes explicitly (`#'`, `quasisyntax`); Batch C: Links needs no quote at all (the `wild` effect marks what cannot be staged, equal in power to F#'s quotes by PEPM 2014); Guix quotes explicitly (`#~`, `#$`) and tracks every splice as an input; Terra quotes explicitly but every bare name in Terra code is an implicit escape; Ecto marks external values with `^`; Ur/Web leaves sidedness wholly implicit and its users name that as the top pain point | [Open question 13](../design.md#open-question-13-implicit-or-explicit-stages) |
| **Generated declarations vs modular typing** | Scala macro annotations: "new definitions are not visible to user code"; Zig `@Struct` takes no declarations; C# generators additive only; Rust and Swift macros run before type checking, so a derive sees only its own item (Rust's reflection goal: a future where proc macros see the current crate's types "seems to be more than 5 years away"); Swift peer and member macros must declare the `names:` they introduce; Batch B: a Template Haskell declaration splice cuts a module into groups that see only earlier groups, which can change instance visibility and run-time behaviour; F\* splices run after desugaring, so names are supplied by hand (`%splice[test1_repr; …]`); Agda (2.9) checks that `unquoteDecl` defines every listed name | Generated source files (Zig `build.zig`, C#, Rust `build.rs`), declared introduced names (Swift), transparent refinements (Scala), declarations in store by hash (Blood, whose derived items are each "published under its own hash and binding" but are limited to impls, functions, layers and enums; Unison), names listed at the splice and checked (F\*, Agda `unquoteDecl x y = …`). Batch C: Elixir module bodies are order-dependent (`@before_compile` must live in another module; an attribute read before it is set warns); a Lua statement between two mutually recursive Terra definitions splits their declaration group |
| **Macro power vs editor speed and cache soundness** | Lean `MacroM` pure and type-blind on purpose; Scala macros see types; C# cookbook: models must be value-equatable, `ForAttributeWithMetadataName` ~99x cheaper; Rust derive output "is not currently cached" and every proc macro links `syn`; Swift macros are syntax-only "the deliberate trade-off that allows caching and parallel expansion", and SwiftPM ships prebuilt swift-syntax; Batch B: Agda's `TC` metaprograms are interpreted and "large reflective proofs are slow"; F\* compiles tactics to plugins, and "editing its source file may not have any effect" until `--no_plugins`; Racket expands in the background in DrRacket (9.3 disabled errortrace there "for faster syntax checking"); Template Haskell splices run in GHC's bytecode interpreter, on the target when cross-compiling | Two levels (Lean), incremental value-keyed pipelines (C#), syntax-only sandboxed plugins (Swift), WebAssembly-sandboxed proc macros (`watt`, Rust community), compiled tactic plugins (F\*), explicit levels so splice-only imports alone are compiled first (Haskell 9.14). Batch C: every Elixir macro use is a compile-time dependency, so DSLs move cross-module checks into `@after_verify` and expand literals to keep edges "runtime"; Julia pays compile latency per specialisation and invalidates code when new methods appear |
| **Derived-instance coherence vs evolution** | Unison PR #6238 pins the resolved instance in the caller's hash; fixing a deriver then changes every dependent hash. Blood keys each derived row by the target's and the trait's hashes ("target or trait hash differs from seal") and gives derivers each field's `born` name, so a rename need not change a derived JSON key | Open in [Unison Q6](../languages/unison/metaprogramming.md#questions-for-us); Blood re-derives from the store, whether keyed on the deriver's own hash is Inferred (medium). Koka asks the inverse question: editor-generated derivations are visible and editable but drift; could a content-addressed store keep them in sync by hashing the type they came from ([Koka Q1](../languages/koka/metaprogramming.md#11-questions-it-raises))? Rust's orphan rule stops a third crate from adding a derive at all. Batch B: Haskell's `Generic` representation nesting "may not be reliable across different versions of GHC", so a derived binary encoding can change with the compiler; `DerivingVia` names the strategy at the type, so changing it is a visible edit. Batch C: PureScript bans orphan instances, so a third party wraps a type in a newtype to give it a codec |
| **Universal derived equality vs quotient semantics** | Unison `===` false for equal sets; `murmurHash (Some 1) == murmurHash (Right 1)`; Move builds in structural equality and BCS for every type with `drop`; Dafny derives structural equality for every datatype whose fields support it, and printing with "no mechanism to override"; TLA+/Quint values have one serialization per kind | Per-type derived equality (Ship, Rattle with laws, Rust/Swift/Hylo derives; Agda `deriveEq` with a `Dec` proof; Rocq Elpi `derive` with proofs); universal structural equality (Unison, Move, Dafny); quotients as data with path constructors (Agda Cubical HITs, on its [type-system](../languages/agda/type-system.md#higher-inductive-types-and-quotients) page) |
| **Derivers that see invariants** | Rattle strips ghost fields before a derive runs; Blood hands a refined field to the deriver with its rule text and a derived predicate `holds` (`std.meta.refine_guard`) | Derived code sees the carrier, gets the refinement back as obligation (Rattle); derived code re-checks the rule at every read, without restating it (Blood); derived code that is itself a proof (Agda `deriveEq` returns `Dec (p ≡ q)`; F\* `TypeRepr` states its round-trip law) |
| **Phase in every type vs code shared across phases** (added with Wing) | Wing: every function has a phase, `unphased` rejected (#435), helpers duplicated (#6741); Lean imports a module twice; Zig code runs at either time; Rust `const fn` runs at either time, but traits in `const` are nightly, so `for` and `?` are not available at compile time; OxCaml `ppx_template` duplicates code per mode because mode polymorphism is Alpha; Batch B: Racket requires a module once per phase and gets separate instances; Haskell 9.14 marks each import `splice`, ordinary or `quote` | Phase-typed without polymorphism (Wing), import twice (Lean), implicit polymorphism (Zig; Alchemy's `RuntimeContext` colours only runtime-only effects), explicit re-import with fresh instances (Racket), levels on imports (Haskell); Batch C: both sides by default, with locations as run-time hints (Links), sides inferred by whole-program analysis (Ur/Web), two languages sharing one lexical scope (Terra). [Open question 13](../design.md#open-question-13-implicit-or-explicit-stages) |
| **Inferring what shipped code touches vs abstraction** (added with Wing) | Wing's `_liftMap` is computed from syntactic receivers and loses track through a variable, parameter, collection or interface (#7037, #5636, #6673); C# and F# see only quoted code; Unison follows hashes through any indirection; Effekt's capture set is a type, so it survives variables and parameters, but names capabilities (handler instances, coarse `io`), not operations; Batch B: Racket's `#lang infra` sketch records operations during expansion and loses them through arguments and other modules, like Wing; Cedar's policies-as-types table finds no system holding "inferred", "survives abstraction" and "resource-scoped" with a check | Call-site syntax + scoped escape (Wing), reachability over hashes (Unison), quoted trees (C#, F#, Scala, Swift `#Predicate`), capture sets in types (Effekt; changed with Effekt: a non-syntactic, inferred answer now has a precedent, though it derives no policy), operations in types ([design.md §11.2](../design.md#112-iam-from-effect-rows)); Batch C: dependencies carried on the values themselves (Nix string context, Guix gexp splices), which survive variables, functions and modules because the value carries them; suitability for a target as an effect (Links `wild`, checked through higher-order abstraction); syntactic read sets that disable themselves on indirection (LiveView change tracking) |
| **Late capture vs closure identity** (added with Wing) | Wing lifts after preflight ends, so tokens and late values are included, but "comparing inflight closures for value equality … isn't possible" until then; Unison names a closure by hash when it is captured; Aptos Move stores a closure as function name + BCS of captures, OCaml `Marshal` as code position + captures; Batch B: Haskell's `static` key is valid only in "processes launched from the same program binary", and GHC 10.0 forbids local captures in `static` because a type-class dictionary was a hidden one; Racket's defunctionalized closures name code by module and definition, so "changing a constant" makes every serialized continuation "obsolete" | Counter identity, settled at synthesis (Wing); hash + captures (Unison, [design.md §8.2](../design.md#82-closure-serialization)); name + captures (Aptos Move); code address + captures, same binary only (OCaml); binary-local key + explicitly serialised environment, captures top-level only (Haskell); module/definition name + captured struct fields (Racket web server); Batch C: module MD5 + function index + captures (Elixir); IR id + locals, unauthenticated and invalidated by any redeploy (Links); values captured at *definition*, before later mutation, pointers included (Terra, the opposite of Wing's late lift) |
| **Generated code vs what the prover sees** (added with Batch A) | SPARK: no macros or reflection, "everything the prover sees is written by the user", and generics are proved per instance only; Verus: "Rust proc-macros can make arbitrary changes to Rust source code before Verus sees the code"; Move's spec language is compiled and type-checked with the code but erased from bytecode; Batch B: Idris 2 and Agda re-check generated code with the same elaborator that has open soundness issues; Rocq's kernel re-checks it, but trusts `vm_compute`/`native_compute` without listing them; F\* typed splices skip re-checking when a derivation comes with them; Haskell's `RULES` are unchecked ("absolutely no attempt to verify"), type-checker plugin evidence is "trust me", and Liquid Haskell verifies GHC Core after the plugin pipeline; Idris 2's `%transform` and TLC's Java module overrides replace a definition with unchecked code | Prove only hand-written code (SPARK), trust the expander (Verus over Rust), keep specs beside code and erase them (Move, SPARK aspects), kernel-check generated proofs (Lean, Rattle, Rocq), check a derivation the generator returns (F\* `dsl_tac_t`), prove the metaprogram against a formal model of the checker (MetaRocq). [SPARK question](../languages/spark/metaprogramming.md#questions-it-raises) |
| **Derivation as compiler output vs editor output** (added with Koka) | Koka's LSP code actions write `show`/`==`/`cmp`/`map` as source the user owns; they drift when the type changes. Compiler-derived instances (Swift `Codable`, Effekt `repr`, Blood derivers) stay in sync but are invisible unless printed (`blood show --expanded`) | Editor output (Koka), compiler output (most), stored and printable (Blood); keyed by type hash (open, [Koka Q1](../languages/koka/metaprogramming.md#11-questions-it-raises)) |
| **No metaprogramming vs the goals** (added with Batch A) | Hylo, Koka, Effekt, Vale and SPARK show productive languages with almost none: control structures as functions over blocks, DSLs as handlers, derivation fixed in the compiler or done by the editor. Koka's page: "Anything generated (codecs, IAM policies, typed DOM) must be written by hand or by an external tool". Batch B adds Dafny (modules, attributes and compiler plugins only), P (module expressions, test expansion, generation by an LLM outside the compiler), TLA+/Quint (operators as macros, instantiation by substitution) and Cedar, which gives up every feature because each "would enlarge the term language the symbolic compiler must handle" | Handlers + overloading as the substitute (Koka, Effekt); a fixed compiler-derived description (Effekt `repr`); external generators (ATS `#codegen2`, SPARK's RecordFlux; Dafny's smithy-dafny); a decidable sublanguage kept free of them for analysis (Cedar); generation from prose by an LLM checked by the tools (P's PeasyAI, Quint's LLM workflows). Koka's question: which goals "genuinely require runtime reflection rather than compile-time elaboration?" Batch C: Flix refuses macros, reflection and annotations on principle and builds its one large DSL (Datalog) into the compiler; PureScript has no macros and pays with type-level parsers and external generators; Ur/Web's and Links's HTML and SQL syntaxes are fixed in the parser ("no way for the programmer to add his own tags") |
| **Lexically resolved compile-time injection vs visibility** (added with ATS) | ATS `fun{}` templates take their implementation from the lexical scope of the use site, so a local `implement` overrides a default for one block, with no run-time dispatch; which implementation applies is invisible at the call, and resolution is first-fit | Compile-time "Layers" by scope (ATS), documented proof search with "smallest term wins" (Hylo givens), names resolved by type at each call (Koka implicits), run-time Layers (effect); Batch B: build-time by file inclusion (Dafny `replaceable module` / `replaces`), per-`new` machine substitution in a module expression (P `{ AbstractBankServer -> BankServer }`, which its page compares to `Layer.succeed`), substitution at instantiation (TLA+ `INSTANCE M WITH p <- e`, and TLC's `.cfg` replacing definitions, where "the checked model is not the spec"); Batch C: dependency injection by parameter name, reflected with `functionArgs` (Nix `callPackage`, a misspelled parameter is a run-time abort), late binding through an explicit fixed point (Nix overlays, `final`/`prev`), numeric override priorities on definitions (NixOS modules `mkForce`/`mkDefault`) |
| **Codes you can prove vs declarations you can use** (added with Batch B) | Agda: codes "work on user records: no", reflection "provable properties: no"; Idris 2, Rocq and F\* face the same split; Lean has both routes (A and B); Haskell's HKD needs the functor written into the declaration, `Generic` families give no named type, TH gives a named type with errors in generated code | Write the schema and derive the record (codes), write the record and generate the schema by reflection (Agda's question: "Could our `Reflect` produce *codes* (a `Schema` value) for a declared record, getting both?"), generate a declaration plus its law (F\* `TypeRepr`) |
| **One language for types and terms vs a separate type-level language** (added with Batch B) | Haskell: type families duplicate term functions and singletons duplicate data, and "every goal above that scores 'partial' traces back to this" (its page); Dependent Haskell's `foreach` is unimplemented. Idris 2 and Agda run ordinary functions in types, at the cost of a checker that is the trusted base (`Type : Type` and open proof-of-false issues in Idris 2; ~100 historical `false` issues in Agda), termination checking of type-level code, and transparency rules (`public export`) | Two languages with fast inference (TypeScript, Haskell, Scala); one dependently typed language with a small kernel (Lean, Rocq) or without one (Idris 2, Agda); erasure stated per binder so retained and erased type arguments are visible (Idris 2 quantities, Dependent Haskell's `forall`/`foreach` table: "the programmer knows, for sure, which bits of the program will be retained at runtime"); Batch C: a separate constructor level with fixed laws (Ur/Web), relations whose results exist only as constraint outputs (PureScript), no type/value boundary and no static phase (CUE), two languages with one lexical scope (Terra) |
| **One metaprogramming system vs several** (added with Batch B) | Rocq has Ltac, Ltac2, SSReflect, Rocq-Elpi, MetaRocq and OCaml plugins, "each [with] their own term representation and API", and an OCaml API that "is not stable"; Lean has one elaborator in Lean; Agda one `TC` monad; Idris 2 one `Elab`; F\* tactics are F\* in an effect | One metaprogramming language that is the object language (Lean, Agda, Idris 2, F\*); a typed tactic language with stated laws (Ltac2); λProlog with HOAS for binders (Elpi); a verified model of the checker for provable metaprograms (MetaRocq) |
| **Checking inside the macro expander vs a kernel that re-checks** (added with Racket) | Turnstile and Turnstile+ check types, dependent ones included, during macro expansion, so the trusted core is every imported rule library (a library proves `(= false true)`); Typed Racket's checker is a `#%module-begin`; Lean, Rocq and (since 2026) F\*'s Core re-check elaborated terms | Mark and list axioms, police imports (Turnstile+ `print-assumptions`, `require/report`); re-check by a small kernel (Lean, Rocq `rocqchk`); [Racket question 2](../languages/racket/metaprogramming.md#questions-this-raises) asks whether the two can coexist |
| **Separate meta-language vs one language at every stage** (added with Terra) | Terra: Lua generators are easy to write and the object language stays tiny ("Terra itself is only around 15k lines"), but "it is still not possible to guarantee that they will work for all intended inputs"; its scorecard is high on everything done before the object program exists and low on everything inside it. MetaOCaml, Scala 3 and LMS check the generator once; Julia's `@generated` and Elixir's macros are one language but untyped quotes | Separate dynamic meta-language (Terra), one language with typed quotes so a well-typed generator gives well-typed code (MetaOCaml, Scala 3), stages as types (LMS: "difficult to know when code will execute"), one language with eager checking of each generated fragment (Terra since 2016, Lean) ([staging-compared §5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language)) |
| **A static phase vs types as values of evaluation** (added with CUE) | CUE: one lattice for literals, refinements, records and data, so `"GET" \| "POST"`, bounds and partial records are one concept, but "no static separation of schema checking from evaluation" and errors appear only when values flow; Nix option types and Julia types are values too, checked only at evaluation; Nickel (on the Nix modules page) says types are "for functions" and contracts "for data" because "a configuration is a terminating program run once on fixed inputs" | No static phase (CUE, Nix, Julia), contracts for data plus types for functions (Nickel), a static phase with types erased (most of the study); the TypeScript-style middle (literal and record types checked statically, data validated by a schema value) |
| **Built-in embedded languages vs user extension** (added with Batch C) | Flix built Datalog into the compiler because a library would lose syntax, well-formedness, row typing, stratification checks and IDE support; Ur/Web's XML and SQL and Links's XML, formlets and queries are fixed in the parser; Elixir, Racket, Lean and Terra let libraries add whole languages, and their DSLs check what macros can see (syntax, or Terra's typed quotes) | One blessed DSL per need, checked precisely (Flix, Ur/Web, Links); macros over syntax with checks in later hooks (Elixir); grammar extension with typed elaborators (Lean); parser extensions with an untyped generator (Terra); "No Blessed Library" abandoned by Flix itself because "it simply became 'too convenient' for the compiler to know about the standard library" |
| **Checking a DSL against another module vs incremental builds** (added with Elixir) | Ecto checks fields against a schema only at run time, "because the schema is another module and checking it would make every query a compile-time dependency on its schema"; Phoenix verifies routes in `@after_verify` so the router stays a runtime dependency, and gets warnings, not errors; Ur/Web checks every query and link against the whole program, and compiles the whole program every time | A verify stage after compilation with dependencies classified compile/export/runtime (Elixir); whole-program checking (Ur/Web, Flix); content-addressed checking keyed by the hashes of what was read (Ship's `closure_hash`, design.md §8) |

---

## 4. Ideas available to us

Phrased as options. Each points at the page that describes it.

| Candidate mechanism | From | Link |
| --- | --- | --- |
| Type-level functions as ordinary total functions over `Row` and `Text` | design.md §6.2; Zig, Bend show the shape (Blood sketched it and shipped derivation instead) | [Zig](../languages/zig/metaprogramming.md#mapped-types-partial-pick-omit-renaming), [Bend](../languages/bend2/metaprogramming.md#partial-is-a-list-map) |
| Reflection returns plain data; reification builtins take the same shape | Zig `@typeInfo` / `@Struct` (SoA both ways) | [Zig](../languages/zig/metaprogramming.md#reflection-data-stdlangtype) |
| `keyof` as a field enum; column access typed by it | Zig `FieldEnum`, `MultiArrayList.items` | [Zig](../languages/zig/metaprogramming.md#from-another-struct-stdmultiarraylist-struct-of-arrays) |
| `inline else`: finite runtime domain lifted to comptime, exhaustive | Zig | [Zig](../languages/zig/metaprogramming.md#runtime-value--comptime-value-inline-prongs) |
| Fuel computed from input size | Zig std quotas | [Zig](../languages/zig/metaprogramming.md#branch-quota) |
| Key remapping, filter-by-value, template-literal parsing | TypeScript | [TS](../languages/typescript-effect/metaprogramming.md#1-type-level-computation) |
| Literal parsing with a round-trip rule (`infer U extends number`) | TypeScript 4.8 | [TS](../languages/typescript-effect/metaprogramming.md#infer--extends-parses-literals-back-to-numbers-48) |
| Single-source `as const satisfies` + `typeof` derivation | TypeScript | [TS](../languages/typescript-effect/metaprogramming.md#from-a-value-as-const--satisfies--typeof) |
| Types across a process boundary with no codegen | tRPC | [TS](../languages/typescript-effect/metaprogramming.md#across-a-process-boundary-trpc) |
| Errors as values in type-level code | ArkType `ErrorMessage` | [TS](../languages/typescript-effect/metaprogramming.md#a-parser-written-twice-arktype) |
| One reflected type, many interpreters; annotations extend them | effect `Schema`, ZIO Schema, Pydantic core schema | [TS §7](../languages/typescript-effect/metaprogramming.md#one-declaration-many-interpreters), [Scala §6.4](../languages/scala3/metaprogramming.md#64-zio-schema-the-structure-as-a-value) |
| Constructive constraints for generators (`arbitraryConstraint`) | effect | [TS](../languages/typescript-effect/metaprogramming.md#what-we-take) |
| Type argument requested as a parameter (`ReceiveType<T>`) | Deepkit | [TS](../languages/typescript-effect/metaprogramming.md#reified-types-as-run-time-data-deepkit) |
| Literal singletons with arithmetic and `Matches` | Scala `compiletime.ops` | [Scala §1.1](../languages/scala3/metaprogramming.md#11-singleton-types-and-compiletimeops) |
| Records derived from data types; computed members | Scala `NamedTuple.From`, `Selectable.Fields` | [Scala §2.3](../languages/scala3/metaprogramming.md#23-computed-fields-selectablefields) |
| Intersection-of-singletons records | Kyo `Record` | [Scala §2.4](../languages/scala3/metaprogramming.md#24-records-as-intersections-kyos-record) |
| Hygienic typed quotes; level consistency | Scala | [Scala §5.3](../languages/scala3/metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle) |
| Quoted patterns with HOAS and type variables; `ExprMap` with expected types | Scala | [Scala §3.5](../languages/scala3/metaprogramming.md#35-quoted-patterns-analysis-without-the-tree-api) |
| Quote = pickled typed tree + numbered holes | Scala | [Scala §5.4](../languages/scala3/metaprogramming.md#54-how-quotes-are-compiled) |
| One typed tree for compiler, macros, IDE, offline tools | Scala TASTy | [Scala §5.1](../languages/scala3/metaprogramming.md#51-tasty-inspector-reflection-over-compiled-programs) |
| `transparent`: a compile-time computation may refine the caller's type | Scala | [Scala §2.5](../languages/scala3/metaprogramming.md#25-transparent-inline-returning-a-refined-type) |
| Same definition run natively or translated to SQL | Quill | [Scala §6.1](../languages/scala3/metaprogramming.md#61-quill-protoquill-sql-compiled-from-quoted-scala) |
| Compile-time check on constants, run-time refine at boundaries, implications | Iron | [Scala §6.2](../languages/scala3/metaprogramming.md#62-iron-refinement-types-from-inline) |
| Syntax kinds linking parser, macro and elaborator | Lean | [Lean](../languages/lean4/metaprogramming.md#the-tower-notation--macro--syntax--macro_rules--elab) |
| Two power levels: pure type-blind macros, typed elaborators | Lean `MacroM` vs `TermElabM` | [Lean](../languages/lean4/metaprogramming.md#macrom-is-weak-on-purpose) |
| Untrusted derivation, kernel-checked proofs | Lean deriving handlers | [Lean](../languages/lean4/metaprogramming.md#writing-a-deriving-handler) |
| `meta` phase tracking compiled-code dependencies separately | Lean modules | [Lean](../languages/lean4/metaprogramming.md#the-meta-phase) |
| Proof by reflection: `denote` + decision + soundness + untrusted reifier | Lean; AnTT `reify` + proved solvers | [Lean §5](../languages/lean4/metaprogramming.md#5-proof-by-reflection), [Rattle §12](../languages/rattle/metaprogramming.md#12-proof-by-reflection-reify-and-verified-solvers) |
| Delaborators/unexpanders so types and errors print in DSL syntax | Lean | [Lean](../languages/lean4/metaprogramming.md#output-unexpanders-delaborators-format) |
| Extensible `do` with pluggable `pure`/`bind` builders | Lean 4.29 | [Lean](../languages/lean4/metaprogramming.md#extensible-do-lean-429) |
| One HTML grammar + views, several typed elaborators | Lean `html%`, `jsx%` | [Lean](../languages/lean4/metaprogramming.md#core-html-literals-html) |
| Derive = generic function over a reflected `Shape`, laws proved once | Rattle | [Rattle §4](../languages/rattle/metaprogramming.md#4-the-derive-library-generic-programming-over-a-types-shape) |
| Proof-carrying derives that say nothing rather than something wrong | Rattle | [Rattle §3](../languages/rattle/metaprogramming.md#3-built-in-derives-come-with-proofs) |
| Derives can't see invariants | Rattle | [Rattle §2](../languages/rattle/metaprogramming.md#2-declarative-derive-macros) |
| Macros splice values into the logic, not text; hygiene reaches goal names | Rattle | [Rattle §1](../languages/rattle/metaprogramming.md#1-macro_rules-which-may-write-contracts) |
| IR as an inductive type in the logic | Rattle MIR | [Rattle §9](../languages/rattle/metaprogramming.md#9-mir-is-an-antt-data-type) |
| Plug-in syntax delimiters for foreign text | AnTT | [Rattle §14](../languages/rattle/metaprogramming.md#14-imported-syntax-another-language-inside-antt) |
| Templates checked once against opaque parameters; instances keyed by syntax tree | Bend `~` | [Bend](../languages/bend2/metaprogramming.md#a-template-is-a-theorem-not-a-macro) |
| Mapped-type properties as laws | Bend `partial_length` | [Bend](../languages/bend2/metaprogramming.md#what-a-proof-about-it-looks-like) |
| First-order form for hashing/reflection, higher-order for evaluation; hash the tree, not the share DAG | Bend `LTerm`/`HTerm` | [Bend §6](../languages/bend2/metaprogramming.md#6-how-the-checker-represents-code) |
| Deep embedding with proved rewrites | Bend `proof_typed_eval` | [Bend](../languages/bend2/metaprogramming.md#code-and-syntax-at-runtime-none) |
| Structural views (`Tuple`, `Object`, `Struct`, `Enum`) answered both directions | Vine | [Vine §3](../languages/vine/metaprogramming.md#3-structural-reflection-through-builtin-traits) |
| Reflection as a bound in the signature; respects visibility | Vine | [Vine](../languages/vine/metaprogramming.md#reflection-is-visible-in-the-signature) |
| Opt-in derive by picking the generic (`#[basic]`) impl | Vine `#[impl(..)]` | [Vine](../languages/vine/metaprogramming.md#deriving-impltrait-picks-the-structural-impl-source-only) |
| Compiled artifact as a canonical named graph (build-time normalization, hot grafting) | Vine / Ivy | [Vine §8](../languages/vine/metaprogramming.md#8-interaction-nets-as-code-as-data) |
| Derivers as ordinary functions `Schema -> DerivePlan`, named on the trait with `@deriver(f, attrs:, uses:)` and run in the compiler under a step budget | Blood | [Blood §6](../languages/blood/metaprogramming.md#derivers-a-trait-names-a-function-real), [a whole deriver](../languages/blood/metaprogramming.md#a-whole-deriver-real) |
| Derive on functions and services, not only types: a handler's wire adapter from its signature and `fails` row | Blood `@derive(http.Route)` | [Blood §2](../languages/blood/metaprogramming.md#a-typed-router) |
| Typed derive attributes: field and parameter options checked against the trait's `attrs` struct, values may name functions | Blood (`@std.Json(..)`, `@cli.Command(..)`) | [Blood](../languages/blood/metaprogramming.md#attributes) |
| `uses: [..]` on the deriver lists what generated code may reference | Blood | [Blood §6](../languages/blood/metaprogramming.md#derivers-a-trait-names-a-function-real) |
| Refinement rule and predicate handed to derivers as data | Blood `std.meta.Refined`, `refine_guard` | [Blood §7](../languages/blood/metaprogramming.md#7-comptime-and-the-content-addressed-store) |
| Derived rows keyed in the store by target and trait hash, expanded to a fixed point with a round limit | Blood (Real), Ship `closure_hash` | [Blood §7](../languages/blood/metaprogramming.md#7-comptime-and-the-content-addressed-store) |
| `show --expanded` prints every generated definition | Blood | [Blood](../languages/blood/metaprogramming.md#methods-as-store-entries) |
| Hash-qualified names (`module.fn#<12 hex>`) printed by the toolchain; whether source can name a definition by hash is unknown | Blood (Verified), Unison `termLink` | [Blood](../languages/blood/metaprogramming.md#hash-literals), [Unison](../languages/unison/metaprogramming.md#links-hashes-as-values) |
| Text → type libraries with diagnostics at spans inside the literal | Zig clap `findLineColumn` (Blood sketched it; shipped derivers report `Refuse { field, reason }`, not spans) | [Zig](../languages/zig/metaprogramming.md#from-comptime-data-a-schema-string-becomes-a-type), [Blood §2](../languages/blood/metaprogramming.md#errors-point-into-the-string) |
| Closure = hash + captures; missing-links receive loop; `validateLinks` | Unison | [Unison §3](../languages/unison/metaprogramming.md#the-receive-loop) |
| Capability set by walking a closure's hash graph | Unison `validateSandboxed` | [Unison](../languages/unison/metaprogramming.md#sandboxing-by-reflecting-dependencies) |
| Reflection builtins in an effect (`{IO}`) | Unison PR #6251 | [Unison §6](../languages/unison/metaprogramming.md#every-bridge-is-in-io) |
| Instance resolution pinned into the caller's hash | Unison PR #6238 | [Unison](../languages/unison/metaprogramming.md#implicits-and-derivers-prototypes-only) |
| Typed rewrite rules matched by hash | Unison `@rewrite` | [Unison](../languages/unison/metaprogramming.md#rewrite-rules-are-typed-values) |
| `Doc` as data with live term leaves | Unison | [Unison §5](../languages/unison/metaprogramming.md#doc-is-an-ordinary-data-type) |
| Comptime as a closed effect row with recorded reads | Ship | [Ship](../languages/ship/metaprogramming.md#what-a-comptime-may-perform) |
| Deriver `Meta.Type -> Derived` with `Declined(reason)`; propagating `except` | Ship | [Ship](../languages/ship/metaprogramming.md#deriving-is-a-function-over-stdmetatype) |
| Typed bodies reflected only for pure functions | Ship `describe_module` | [Ship](../languages/ship/metaprogramming.md#describe_modulem) |
| `Comptime.fail(target, msg)` anchored on a symbol | Ship | [Ship](../languages/ship/metaprogramming.md#stdcomptimefail-policy-anchored-on-a-symbol) |
| `#expect.expand`: macros tested by comparing quoted trees | Ship | [Ship](../languages/ship/metaprogramming.md#fn-expands-a-macro-is-a-function-marked-as-expanding) |
| A DSL grammar as a closed tag row checked by exhaustiveness | Ship CSS | [Ship](../languages/ship/metaprogramming.md#scoped-css) |
| Context as an effect for content-model rules (`InForm`, `Interactive`) | Ship | [Ship](../languages/ship/metaprogramming.md#components-emit-into-a-sink-context-is-an-effect) |
| Subscript key type picks the meaning (statically) | Python protocol, reread | [Python §1](../languages/python/metaprogramming.md#1-slicing-protocol-and-dataframe-dsls) |
| Expressions as data resolved against a schema | Polars | [Python §2](../languages/python/metaprogramming.md#polars-expressions-are-data-contexts-run-them) |
| Annotation formats VALUE / FORWARDREF / STRING | Python `annotationlib` | [Python §3](../languages/python/metaprogramming.md#annotations-are-values-314-makes-them-lazy) |
| `TypeForm[T]`: a type passed as a value is typed by what it denotes | Python 3.15 | [Python](../languages/python/metaprogramming.md#typeform-pep-747-315) |
| `Annotated` metadata namespaced by its own type | Python | [Python](../languages/python/metaprogramming.md#annotated-typed-metadata-namespaces) |
| Guards as a specialization record; `static_argnums` as a stage marker | TorchDynamo, JAX | [Python §4](../languages/python/metaprogramming.md#three-ways-to-turn-a-python-function-into-something-else) |
| t-strings: static parts + typed holes with source text | Python 3.14 | [Python](../languages/python/metaprogramming.md#t-strings-pep-750-314-structured-input-without-reflection) |
| Lambda converted to a tree by target type | C# `Expression<…>` | [C# §5.1](../languages/csharp/metaprogramming.md#51-expression-trees-code-as-data) |
| Captures separated as parameters (plan cache key) | EF Core | [C# §6.4](../languages/csharp/metaprogramming.md#64-how-a-linq-provider-becomes-sql) |
| Query syntax as a pattern by method shape; builder table incl. `MergeSources`, `Quote` | C# LINQ, F# CEs | [C# §6.2](../languages/csharp/metaprogramming.md#62-it-is-a-monad-comprehension), [§6.5](../languages/csharp/metaprogramming.md#65-f-computation-expressions) |
| Definitions stored as quotations (`[<ReflectedDefinition>]`) | F# | [C# §5.3](../languages/csharp/metaprogramming.md#53-f-quotations) |
| Shape view (`Var`/`Lambda`/`Combination`) so new nodes don't break consumers | F# `ExprShape` | [C# §5.3](../languages/csharp/metaprogramming.md#53-f-quotations) |
| Per-call-site specialization replacing a reflective API | C# interceptors | [C# §3.3](../languages/csharp/metaprogramming.md#33-interceptors) |
| Incremental compile-time steps keyed by value equality | Roslyn incremental generators | [C# §3.1](../languages/csharp/metaprogramming.md#31-source-generators-incremental) |
| Source text of an argument as provenance | `CallerArgumentExpression` | [C# §3.4](../languages/csharp/metaprogramming.md#34-nameof-and-callerargumentexpression) |
| Types from external data at compile time (erased to representation + refinement) | F# type providers | [C# §1.3](../languages/csharp/metaprogramming.md#13-f-type-providers-types-derived-from-external-schemas) |
| Dataflow tracking of reflected `Type` values | .NET trimming annotations | [C# §4.5](../languages/csharp/metaprogramming.md#45-why-reflection-fights-trimming-and-aot) |
| Phase as part of every function, method, field and class type; deploy-only and runtime-only APIs become type errors in the wrong phase | Wing | [Wing phases §2](../languages/wing/phases.md#2-phase-modifiers) |
| A shipped closure compiled into two halves: a deploy-stage object (`_toInflightType`, `_liftMap`) and a separately bundled runtime file taking captures as arguments | Wing | [Wing phases §6.1](../languages/wing/phases.md#61-closures-become-classes), [§6.8](../languages/wing/phases.md#68-the-generated-javascript-for-one-program) |
| Operations used per captured object, recorded by the compiler and followed transitively through classes | Wing `_liftMap`, `collectLifts` | [Wing phases §6.4](../languages/wing/phases.md#64-transitive-lifts) |
| A resource-owned hook from operations to host configuration (`onLift(host, ops)`) | Wing | [Wing phases §6.5](../languages/wing/phases.md#65-onlift-from-operations-to-iam-and-environment) |
| Captured data lifted by value at the end of the deploy stage, typed immutable on the runtime side | Wing | [Wing phases §6.2](../languages/wing/phases.md#62-what-can-be-captured) |
| Deploy stage as an ordinary program whose result is data; typed hooks over the planned graph instead of Wing's untyped `postSynth(config)` | Wing preflight, platforms | [Wing §3](../languages/wing/metaprogramming.md#3-compile-time-execution-preflight-as-the-first-stage), [§5](../languages/wing/metaprogramming.md#5-platforms-programs-over-the-synthesized-output) |

Added with Batch A (precedent and cost in each row):

| Candidate mechanism | From | Cost | Link |
| --- | --- | --- | --- |
| Derivation split into data structures and data formats, joined by one small fixed data model | Rust `serde` | One derive per trait ecosystem; orphan rule | [Rust §9](../languages/rust/metaprogramming.md#serde-the-canonical-derived-mapping) |
| Compile-time reflection as procedural const code over opaque ids, privacy-respecting; a "comptime-only function" marker as a stage annotation | Rust `type_info`, `#[rustc_comptime]` (nightly) | Reads types, never creates them | [Rust §8](../languages/rust/metaprogramming.md#8-compile-time-reflection-the-2026-work) |
| Compile-time panics as static assertions, per constant or per instance | Rust `const { assert!(…) }` | Checked at monomorphization, not for all inputs | [Rust §4](../languages/rust/metaprogramming.md#compile-time-panics-are-assertions) |
| External facts fetched at build time and cached as files for reproducible offline builds | Rust `sqlx` offline mode (`sqlx prepare`) | Cache must be refreshed when the schema changes | [Rust §10](../languages/rust/metaprogramming.md#sql-checked-against-a-live-database-sqlx) |
| Spans carried through generated code so errors land on the user's source | Rust `quote_spanned!` | Per-generator discipline | [Rust §2](../languages/rust/metaprogramming.md#syn-and-quote-parse-then-quasi-quote) |
| Macros as sandboxed out-of-process plugins that must declare the names they introduce; the expansion context records what was queried | Swift (SE-0382, SE-0389) | Syntax only; no semantic queries; build cost of the syntax library | [Swift §4](../languages/swift/metaprogramming.md#4-macros) |
| Closures turned into `Codable` expression trees by a library macro | Swift `#Predicate`, `#Expression` | Whitelisted syntax; semantics differ from ordinary closures | [Swift §6](../languages/swift/metaprogramming.md#code-reflection-closures-as-data) |
| Result builders: a statement list rewritten into typed builder calls, so the static type is the tree | SwiftUI `ViewBuilder` | Huge types, slow checking, opaque errors; erasure costs identity | [Swift §5](../languages/swift/metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees) |
| Typed member forwarding through key paths | Swift `@dynamicMemberLookup` with `KeyPath<T, V>` | One field at a time; no enumeration | [Swift §7](../languages/swift/metaprogramming.md#7-other-dsl-hooks) |
| Literal-expression folding restricted to standard operators so the fold matches run time | Swift SE-0531 | Integers only; experimental | [Swift §3](../languages/swift/metaprogramming.md#3-compile-time-execution) |
| Typed quotes and splices compiled and run in-process by the compiler as a library; quote/splice cancel in types; modes on quotes (`@ once`) | OxCaml [Beta] | Compiler needed at run time; native only; late compile errors | [OxCaml §4](../languages/oxcaml/metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices) |
| Templates as a polymorphism stopgap (one copy per mode, kind or allocation) | OxCaml `ppx_template` | Code size, mangled names, errors on generated copies | [OxCaml §3](../languages/oxcaml/metaprogramming.md#3-templates-ppx_template-oxcaml-ecosystem) |
| Templates resolved by lexical scope at the use site: closure-free higher-order code and compile-time dependency injection by local `implement` | ATS | First-fit surprises, errors at instantiation, code bloat | [ATS](../languages/ats/metaprogramming.md#templates-as-late-binding) |
| Implicit resolution as a small, documented proof search ("smallest term wins"), usable for service/Layer injection | Hylo givens | Incoherence must be managed | [Hylo §1](../languages/hylo/metaprogramming.md#1-type-level-computation) |
| Run-time type witnesses as the carrier for reflection data | Hylo (size/alignment today) | Unbuilt beyond layout | [Hylo §5](../languages/hylo/metaprogramming.md#5-runtime-type-and-code-reflection) |
| Typed, hygienic call-site macros whose lambdas never exist at run time; body type-checked per expansion | Sui Move `macro fun`, Aptos `inline fun` (borrow-checked after inlining) | Errors at expansion sites; call-by-expression | [Move](../languages/move/metaprogramming.md#macros-and-inlining) |
| Late binding by name with a statically expected type, a typed failure, and visibility enforced | Aptos Move `std::reflect::resolve` | Open call graph; verification needs behavioural predicates | [Move](../languages/move/metaprogramming.md#late-binding-by-name-aptos-aip-133) |
| Compilation modes as a formal include set; any mode makes a build unpublishable | Sui Move `#[mode(…)]` | One more axis for build tools | [Move](../languages/move/metaprogramming.md#attributes-and-compilation-modes) |
| Full type identity kept at run time (types as storage keys, defining vs original package ids) | Move | No erasure; more instantiations | [Move](../languages/move/metaprogramming.md#runtime-type-reflection) |
| A specification layer compiled and type-checked with the code, erased from the artefact | Move MSL, SPARK aspects | Two languages in one file | [Move](../languages/move/metaprogramming.md#the-specification-language-as-a-meta-layer), [SPARK §4](../languages/spark/metaprogramming.md#4-aspects-and-attributes) |
| Aspects as the single place for contracts, with a tool-namespaced escape (`Annotate => (GNATprove, …)`) | SPARK | Fixed vocabulary; new aspects need compiler changes | [SPARK §4](../languages/spark/metaprogramming.md#4-aspects-and-attributes) |
| Ghost generic formals: parameterize a library by the models used to specify it | SPARK | Proved per instance only | [SPARK §3](../languages/spark/metaprogramming.md#3-generics) |
| Per-call re-analysis of a higher-order function for proof | SPARK `Higher_Order_Specialization` | A fallback, not a polymorphic spec | [SPARK](../languages/spark/metaprogramming.md#higher-order-code) |
| Templates as effects: interpolation desugars to `write`/`splice[A]` and a user handler interprets it | Effekt | Literal text unchecked | [Effekt](../languages/effekt/metaprogramming.md#string-interpolation-as-effects) |
| A compiler-derived, effect-streamed structural description of every type as the base for codecs | Effekt `repr` | Names only, no types; not user-extensible | [Effekt](../languages/effekt/metaprogramming.md#derivation-show-and-repr) |
| Compiler-filled implicit parameters for source position and call-site identity | Effekt `?sourcePosition`, `?callId`; Koka `?kk-file`, `?kk-line` | Magic names; only two | [Effekt](../languages/effekt/metaprogramming.md#name-based-implicits-as-compile-time-information) |
| Typed holes that carry code and prose, published to editors with expected type and scope | Effekt `<>`, `<{ … }>`, `<" … ">` | Custom LSP notification | [Effekt](../languages/effekt/metaprogramming.md#holes) |
| Capture sets on boxed closures as an inferred statement of what a closure may touch | Effekt (System C) | Capability granularity, not operations; coarse `io` | [Effekt effects §9](../languages/effekt/effects.md#9-boxes-and-capture-sets) |
| Derivation as an editor code action writing reviewable source | Koka LSP | Drifts from the type unless keyed by its hash | [Koka §2](../languages/koka/metaprogramming.md#derivation-as-an-editor-action) |
| Control structures and DSLs as ordinary functions over blocks and handlers instead of macros | Koka, Effekt | Every block a closure; DSL speed depends on handler compilation | [Koka §4](../languages/koka/metaprogramming.md#4-macros-quoting-and-staging) |
| Must-call linear values by withholding a compiler-derived `drop` | Vale `#!DeriveStructDrop` | Viral through containers and generics | [Vale §4](../languages/vale/metaprogramming.md#4-compiler-derived-members-macros) |

Added with Batch B (precedent and cost in each row):

| Candidate mechanism | From | Cost | Link |
| --- | --- | --- | --- |
| Route, format and protocol types as ordinary total functions of a value (`Params (split '/' route)`, `PrintfType fmt`) | Idris 2 | Depends on how far string primitives normalise during unification (unverified); `public export` to reduce across modules | [Idris 2 §1–2](../languages/idris2/metaprogramming.md#1-type-level-computation-is-ordinary-functions) |
| A type computed from a run-time result (`Res a (\res => Next Bind …)`), so a protocol cannot continue without branching on the answer | Idris 2 `Control.Linear.Network`, ATM, session types | Linear handles; library-level protocols | [Idris 2 §1](../languages/idris2/metaprogramming.md#state-machines-whose-next-state-is-computed-from-a-result) |
| Mapped, literal and derived types over a universe of codes, with laws provable by induction (`partial-length`) | Agda, Idris 2, Rocq, F\* | Results are tuples, not named records; no path from a declared record to its code without reflection | [Agda §2](../languages/agda/metaprogramming.md#2-generic-programming-with-codes) |
| Reflection that produces a *code* from a declared record, so both routes meet | Agda's question to us | Unbuilt anywhere in the study (analysis) | [Agda questions](../languages/agda/metaprogramming.md#questions-for-us) |
| Literal accepted by a restricted `fromString`/`fromInteger` with an erased compile-time side condition | Idris 2, Agda `FROMSTRING` | Errors read as failed searches | [Idris 2 §2](../languages/idris2/metaprogramming.md#literal-types) |
| `failing` blocks: compiled negative tests asserting that code does not type-check | Idris 2 | One block per falsehood | [Idris 2 §5](../languages/idris2/metaprogramming.md#failing-blocks) |
| Run-time type inspection decided by the binder's quantity (types kept at ω, erased at 0) | Idris 2 | Parametricity lost where asked; open soundness issue on type case | [Idris 2 §4](../languages/idris2/metaprogramming.md#types-at-quantity-ω-are-runtime-values) |
| Tactic-solved implicit arguments (`@(tactic t)`): obligations discharged at call sites | Agda; Lean auto-params | Hidden cost at every call | [Agda §3](../languages/agda/metaprogramming.md#tactic-arguments) |
| Compile-time execution of allow-listed executables only, gated by a safety flag | Agda `execTC`, `--allow-exec`, `--safe` | Not reproducible unless the build tracks the calls | [Agda §3](../languages/agda/metaprogramming.md#system-calls-at-type-checking-time) |
| Quotation into a datatype the language defines, with a formal typing relation, so metaprograms can be proved | MetaRocq | A second formalisation of the calculus that must track the kernel (no η, no template polymorphism) | [Rocq §7](../languages/rocq/metaprogramming.md#7-metarocq-gallina-over-its-own-syntax) |
| Declarative grammar entries that parse and print from the same rule | Rocq custom entries | No computation while parsing | [Rocq §4](../languages/rocq/metaprogramming.md#custom-entries-embedding-a-dsl-grammar) |
| A typed tactic language with algebraic laws for its backtracking | Rocq Ltac2 | Does not type the object terms it builds | [Rocq §5](../languages/rocq/metaprogramming.md#ltac2-a-typed-ml-with-first-class-backtracking) |
| Proof by reflection with an untrusted oracle and a verified certificate checker | Rocq Micromega (`lia`), `ring`; Agda ring solver | Reifier and oracle untrusted (a wrong guess fails, not unsound); the evaluator's trust must be recorded | [Rocq §10](../languages/rocq/metaprogramming.md#10-proof-by-reflection-compile-time-computation-that-is-trusted) |
| Tactics as an effect of the object language, compiled to native plugins | F\* `Tac` | Interpreter or plugin pipeline; stale plugins | [F\* §3](../languages/fstar/metaprogramming.md#the-tac-effect) |
| Static-only quotation so functions stay extensional; dynamic quotation and sealed metadata only in a tactic effect | F\* | No run-time code reflection | [F\* §3](../languages/fstar/metaprogramming.md#quotation-antiquotation-inspection) |
| Typed splices: a DSL checker returns declarations with a typing derivation, trusted without re-checking | F\* `dsl_tac_t` (Pulse) | Needs the typing judgment specified inside the language; partial coverage | [F\* §7](../languages/fstar/metaprogramming.md#typed-splices-a-dsl-checker-that-proves-its-own-output-well-typed) |
| A derived representation type with conversions and a stated round-trip law | F\* `TypeRepr` | One direction proved; the other fails on fuel | [F\* §1](../languages/fstar/metaprogramming.md#mapped-and-derived-structural-types) |
| Partial evaluation of marked generic code into first-order code (Futamura projection for DSL interpreters) | F\* `inline_for_extraction`, EverParse, Noise\* | Users manage what must reduce; errors at extraction | [F\* §4](../languages/fstar/metaprogramming.md#4-partial-evaluation-for-extraction) |
| Whole-program monomorphisation of type classes by the extractor | F\* Custard | No separate compilation of specialised code | [F\* §4](../languages/fstar/metaprogramming.md#custard-monomorphization-as-the-extractors-job-2026) |
| Typed attributes declared as a datatype (`@Fuel(low: int, high: int := low + 1)`) | Dafny | Users cannot define attributes with behaviour | [Dafny §4](../languages/dafny/metaprogramming.md#4-attributes) |
| Target-specific implementations behind one verified interface, chosen at build time | Dafny `replaceable module` | Build-time only | [Dafny §3](../languages/dafny/metaprogramming.md#3-modules-refinement-and-replaceable-modules) |
| An IDL that generates the language's types and idiomatic glue for several target languages | Dafny smithy-dafny | Two languages; generated code on both sides | [Dafny §5](../languages/dafny/metaprogramming.md#5-code-generation-around-dafny-smithy-dafny) |
| Templates with slots restricted to scope positions, typechecked once and linked later; policies built only through an AST | Cedar | Little abstraction | [Cedar §1](../languages/cedar/metaprogramming.md#1-templates-the-only-abstraction) |
| Typed partial evaluation to residual programs as the staging mechanism of a policy fragment | Cedar TPE | Unknowns limited to whole request components | [Cedar §5](../languages/cedar/metaprogramming.md#5-partial-evaluation-as-staging) |
| A small spec language whose files a prover's elaborator reads and turns into definitions and obligations | Quint `quint_module` in Lean | Every translation boundary has had silent mismatch bugs | [TLA+](../languages/tla/metaprogramming.md#quints-lean-elaborator-compile-time-code-generation-in-the-other-direction) |
| Module expressions that compose, hide, rename and substitute components, checked for closure | P (`union`, `compose`, `hidee`, `{ A -> B }`) | Substitution per `new` everywhere in the module | [P](../languages/p/metaprogramming.md#module-expressions-composing-systems) |
| Parameterised tests expanded at compile time with constraint filters and n-wise reduction | P `test param (…) assume (…) (2 wise)` | Literal parameter values only | [P](../languages/p/metaprogramming.md#compile-time-execution-test-expansion-only) |
| An API described once as a type, read by server, client and documentation interpreters | Haskell Servant | Instance-resolution errors print the expanded type; compile time grows with the API | [Haskell §2](../languages/haskell/metaprogramming.md#2-typed-routes-servant) |
| Shape of a type as a type (`Rep a`, names as `Symbol`s) with `from`/`to`, generic functions by `default` methods | Haskell `GHC.Generics` | Unspecified nesting; optimiser-dependent speed | [Haskell §4](../languages/haskell/metaprogramming.md#ghcgenerics-the-shape-of-a-type-as-a-type) |
| Encodings as named strategies reused through representation-equal types | Haskell `DerivingVia` | Only between types with the same run-time representation | [Haskell §4](../languages/haskell/metaprogramming.md#derivingvia-reuse-an-instance-through-a-representation-equal-type) |
| A type-indexed run-time type representation whose comparison yields an equality proof | Haskell `TypeRep a`, `eqTypeRep` | `Typeable` evidence; no fields | [Haskell §7](../languages/haskell/metaprogramming.md#typeable-and-typereflection) |
| Custom type errors as a family or constraint that reports when reached | Haskell `TypeError`, `Unsatisfiable` | A family may or may not get stuck where expected (hence `Unsatisfiable`) | [Haskell §1](../languages/haskell/metaprogramming.md#custom-type-errors) |
| Explicit levels on imports (`import splice`, `import quote`): separate compile-time and run-time dependency graphs, a path to cross-compilation | Haskell 9.14; Lean `meta import`; Racket `for-syntax` | Users annotate imports | [Haskell §5](../languages/haskell/metaprogramming.md#explicit-level-imports-ghc-914) |
| Closures as a static code key plus an explicitly serialised environment, captures restricted to top level | Haskell `StaticPointers`, `distributed-closure` (GHC 10.0's lesson) | Binary-local keys; `Static (Serializable a)` dictionaries shipped too | [Haskell §8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers) |
| Type-checker plugins that solve constraints with evidence, as the integration point for SMT and arithmetic | Haskell (`ghc-typelits-natnormalise`, Liquid Haskell) | Plugin evidence is trusted | [Haskell §6](../languages/haskell/metaprogramming.md#type-checker-plugins) |
| Hygiene by sets of scopes; binding spaces as interned scopes | Racket, Rhombus | Scope-based error messages to learn | [Racket §5](../languages/racket/metaprogramming.md#5-hygiene-from-first-principles-sets-of-scopes) |
| Separate module instances per stage, internal compile-time effects discarded (the separate compilation guarantee) | Racket | Explicit import per stage; a helper used in two stages is instantiated twice | [Racket §6](../languages/racket/metaprogramming.md#6-the-phase-tower) |
| A fixed `#lang` protocol with interposition points (`#%module-begin`, `#%app`, `#%datum`), and whole-module passes by full local expansion | Racket (Typed Racket) | Analyses see core forms only; tools must query the language | [Racket §7](../languages/racket/metaprogramming.md#7-languages-lang-readers-and-interposition-points) |
| Syntax classes with descriptions; errors chosen by parsing progress | Racket `syntax-parse` | Authors must name grammar categories | [Racket §2.6](../languages/racket/metaprogramming.md#26-syntax-parse-syntax-classes-and-generated-error-messages) |
| Static bindings as the compile-time reflection API on declarations | Racket (`syntax-local-value`, struct info) | Untyped protocol; field names not guaranteed | [Racket §10](../languages/racket/metaprogramming.md#10-compile-time-reflection-on-declarations) |
| Typing rules written as macros, with axioms marked, listed and imports policed | Racket Turnstile, Turnstile+ | Trusted base grows with every imported rule library | [Racket §9](../languages/racket/metaprogramming.md#9-turnstile-type-checking-as-macro-expansion) |
| Struct reflection as a capability (inspectors), opaque by default | Racket | Code must hold the inspector | [Racket §4.3](../languages/racket/metaprogramming.md#43-reflecting-on-structs-inspectors) |
| A readable grouping layer plus macro-extensible precedence parsing; annotations as predicate + static information | Rhombus | Macros limited to their own group; static mode opt-in | [Rhombus](../languages/racket/rhombus.md#options-this-suggests) |
| An interpreter run on symbolic values as a DSL's verifier | Racket Rosette, Serval | Unlifted constructs escape silently to concrete evaluation | [Rosette §3](../languages/racket/rosette.md#3-a-solver-aided-dsl-write-an-interpreter-get-a-verifier) |

Added with Batch C (precedent and cost in each row):

| Candidate mechanism | From | Cost | Link |
| --- | --- | --- | --- |
| Rows as a kind with `$`, `++` and `map`, their laws (map fusion, map over `++`, associativity and commutativity) in definitional equality, disjointness proved automatically | Ur/Web | Uniform maps only; laws hard-coded; errors print the encoding | [Ur/Web §1](../languages/urweb/metaprogramming.md#1-type-level-computation) |
| A value-level order witness (folder) inferred from source order, so unordered records can be iterated | Ur/Web | One more argument in every generic signature | [Ur/Web §3](../languages/urweb/metaprogramming.md#3-folders-the-witness-of-field-order) |
| Reverse-engineering unification: solve `map f α ≡ known` for `α`, so callers pass values and the row is recovered | Ur/Web | Heuristic; failures mention `map` and unification variables | [Ur/Web §2](../languages/urweb/metaprogramming.md#a-table-for-any-record-of-showable-fields) |
| Row relations (`Union`, `Cons`, `Lacks`, `Nub`, `RowToList`) as ordinary total functions in a dependent core, so mapped types can be named | PureScript's option | Unbuilt (analysis); the relational version costs compile time with row size | [PureScript options](../languages/purescript/metaprogramming.md#options-this-suggests) |
| Type-level text as a first-class value with a normaliser instead of one instance per character | PureScript's option (Payload, Deku show the demand) | Normalisation of string primitives during unification (the Idris 2 risk of §2.1) | [PureScript §1.4](../languages/purescript/metaprogramming.md#14-type-level-strings-symbol-and-its-primitives) |
| Typed HTML by context flags and form-field rows; a form's handler type derived from the fields it binds | Ur/Web | Loose content model; `useMore` weakening in generic code | [Ur/Web typed web §2](../languages/urweb/typed-web.md#2-typed-html) |
| SQL scoping rules as disjointness facts over row-indexed expression types; typed aggregates and outer joins; injection only through a closed class | Ur/Web | Large signatures; schema checked at start-up only; no migrations | [Ur/Web typed web §3](../languages/urweb/typed-web.md#3-typed-sql) |
| Resources declared inside modules, named by module path, private to the declaring module | Ur/Web | No deploy or reconcile story | [Ur/Web typed web §8](../languages/urweb/typed-web.md#8-names-from-module-paths-and-encapsulated-resources) |
| Staging to a target decided by an effect (`wild`), with a normalisation theorem guaranteeing one query per flat result | Links (PEPM 2014: as expressive as quotation) | Closures keep their code at run time; recursion banned in staged code | [Links §4](../languages/links/metaprogramming.md#4-language-integrated-query-quotation-by-types) |
| "This closure may run on target T" iff its effect row is a subset of T's capabilities | Links's option, generalising `wild` | Every primitive's location in its effect | [Links tiers §13](../languages/links/tiers.md#13-options-this-suggests) |
| Eager checking of each generated fragment, so generators can read the types of the code they built | Terra (since 2016) | Declarations need types up front | [Terra §7](../languages/terra/metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here) |
| Lazily queried, memoized type properties (exotypes) for types whose shape comes from a schema, with a termination theorem | Terra | Property functions must be functional by convention; depth cap for unbounded families | [Terra §5](../languages/terra/metaprogramming.md#5-exotypes-types-whose-layout-and-behaviour-are-computed) |
| Cross-stage values split into by-name, by-value and a kind for values that cannot cross | MetaOCaml analysis, via Terra's comparison | A kind or effect for non-liftable values | [staging-compared §5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language) |
| Compartmentalized runtimes: generated code needs none of the generator's runtime | Terra | Cross-stage references must be data | [Terra overview](../languages/terra/assessment.md#4-separate-evaluation-generated-code-does-not-need-the-generator) |
| Stage polymorphism: one evaluator that computes or generates code, e.g. a verifier's interpreter turned into a per-model checker | Amin and Rompf (POPL 2018), via Terra | Every operation needs a `lift` path | [Terra §10](../languages/terra/metaprogramming.md#10-staging-a-dsl-compiler-end-to-end) |
| Specialisation per concrete type tuple as the staging mechanism | Julia | Latency, code size, invalidation | [Julia §4](../languages/julia/metaprogramming.md#4-staging-by-dispatch-and-specialization) |
| A typed `@generated`: a total function from types or type codes to well-typed terms, with the fallback as its specification | Julia's question | Unbuilt anywhere in the study (analysis) | [Julia questions](../languages/julia/metaprogramming.md#questions-it-raises) |
| World age: code runs against a snapshot of definitions; newer definitions visible at defined points | Julia | "Method too new" errors; an explicit escape (`invokelatest`) | [Julia §9](../languages/julia/metaprogramming.md#9-eval-and-world-age) |
| One effect analysis serving both the optimiser (`:foldable`, `:effect_free`) and the type system | Julia's question | Julia's user assertions are unchecked and UB when false | [Julia §5](../languages/julia/metaprogramming.md#5-values-in-types-val-and-constant-propagation) |
| Broadcast as a lazy expression tree with fusion as a syntactic guarantee, intercepted by type | Julia | No static shape or column checks today | [Julia arrays §4](../languages/julia/arrays-and-dataframes.md#4-broadcasting-a-dsl-built-into-the-syntax) |
| A verify stage after compilation, with build dependencies classified compile, export or runtime | Elixir (`@after_verify`, Mix xref) | Warnings, not errors; a classification in the build tool | [Elixir §5](../languages/elixir/metaprogramming.md#5-use-and-module-life-cycle-hooks) |
| Change tracking derived at compile time from templates | Elixir LiveView | Syntactic; disabled by indirection | [Elixir §10](../languages/elixir/metaprogramming.md#change-tracking-derived-at-compile-time) |
| Hygiene by context-tagged variables; macros lexical and explicit (no global rewrites) | Elixir | Does not cover hygiene of types | [Elixir §3](../languages/elixir/metaprogramming.md#3-macros-and-hygiene) |
| Quotes for later-stage code whose splices are tracked as inputs; explicit "compute now or emit code" splices | Guix G-expressions (`#~`, `#$`, `#+`, `file-append`) | Hygiene and typing across stages to design | [Nix §5](../languages/nix/metaprogramming.md#guix-g-expressions-quoted-build-code) |
| Typed placeholders for values of a later stage (deriving paths, `outputOf`) | Nix store | Resolution order; dynamic graphs may not terminate | [Nix store §4](../languages/nix/store.md#4-derivations-and-deriving-paths) |
| Type-directed merge with priorities for configuration; keys known before values | NixOS module system | Every type needs a merge law; a two-phase evaluation | [Nix modules §8](../languages/nix/modules.md#8-toward-a-statically-typed-version) |
| Dependency injection by parameter name, made typed | Nix `callPackage` | Needs a typed record of available services (Effect's `R`) | [Nix §3](../languages/nix/metaprogramming.md#callpackage-reflection-on-function-arguments) |
| In-language reflection defined by the core operation (`reflect.Field(s, n)` = `(s & {(n): _}).n`) | CUE (master) | Distinguishing "absent" from "top" | [CUE §5](../languages/cue/metaprogramming.md#5-reflection) |
| Attributes that accumulate under unification and that the core never interprets | CUE | Meaning per tool; typos silent | [CUE §4](../languages/cue/metaprogramming.md#4-attributes-metadata-for-tools) |
| Bidirectional schema import and export, with over-approximating generation to weaker hosts | CUE | Lossy corners per format | [CUE §6](../languages/cue/metaprogramming.md#6-code-generation-to-and-from-other-schema-languages) |
| A compile-time type case on effects, resolved per specialisation | Flix purity reflection | Whole-program monomorphisation; questions restricted | [Flix](../languages/flix/metaprogramming.md#purity-reflection-a-compile-time-type-case-on-effects) |
| A row-typed logic sublanguage with static stratification and private predicates, as a policy and graph-query core | Flix Datalog | A second evaluator; computed, not proved; lattice laws unchecked | [Flix Datalog §13](../languages/flix/datalog.md#13-options) |
| Each dependency's effect signature hashed into a lock file; silently widened effects refused | Flix effect locks | Holds only for code that cannot reach the host | [Flix overview](../languages/flix/assessment.md#4-effects-as-a-supply-chain-boundary) |

---

## 5. Sources

Every page below was read in full for this reduce step; overview headers were read for context.

| Language | Page | Sections leaned on |
| --- | --- | --- |
| TypeScript + effect | [metaprogramming](../languages/typescript-effect/metaprogramming.md) | [§1](../languages/typescript-effect/metaprogramming.md#1-type-level-computation), [§2](../languages/typescript-effect/metaprogramming.md#2-derived-structural-types), [§3](../languages/typescript-effect/metaprogramming.md#3-compile-time-code-execution), [§4](../languages/typescript-effect/metaprogramming.md#4-runtime-type-reflection), [§5](../languages/typescript-effect/metaprogramming.md#5-runtime-code-and-syntax-reflection), [§6](../languages/typescript-effect/metaprogramming.md#6-dsl-embedding), [§7](../languages/typescript-effect/metaprogramming.md#7-effects-metaprogramming), [§8](../languages/typescript-effect/metaprogramming.md#8-limits), [scorecard](../languages/typescript-effect/metaprogramming.md#9-scorecard) |
| Lean 4 | [metaprogramming](../languages/lean4/metaprogramming.md) | [§1](../languages/lean4/metaprogramming.md#1-type-level-computation), [§2](../languages/lean4/metaprogramming.md#2-derived-structural-types), [§3](../languages/lean4/metaprogramming.md#3-macros-elaborators-syntax-and-the-meta-phase), [§4](../languages/lean4/metaprogramming.md#4-runtime-reflection), [§5](../languages/lean4/metaprogramming.md#5-proof-by-reflection), [§6](../languages/lean4/metaprogramming.md#6-dsl-embedding), [§7](../languages/lean4/metaprogramming.md#7-limits-soundness-and-cost), [scorecard](../languages/lean4/metaprogramming.md#8-scorecard) |
| Rattle | [metaprogramming](../languages/rattle/metaprogramming.md) | [Part A](../languages/rattle/metaprogramming.md#part-a-rattle-source), [Part B](../languages/rattle/metaprogramming.md#part-b-the-bridge-code-as-data-for-the-prover), [Part C](../languages/rattle/metaprogramming.md#part-c-antt), [scorecard](../languages/rattle/metaprogramming.md#17-scorecard-vs-sams-goals) |
| Bend 2 | [metaprogramming](../languages/bend2/metaprogramming.md) | [§1](../languages/bend2/metaprogramming.md#1-types-are-terms), [§2](../languages/bend2/metaprogramming.md#2-mapped-types-through-codes), [§3](../languages/bend2/metaprogramming.md#3-compile-time-mechanisms), [§4](../languages/bend2/metaprogramming.md#4-deriving), [§5](../languages/bend2/metaprogramming.md#5-reflection), [§6](../languages/bend2/metaprogramming.md#6-how-the-checker-represents-code), [scorecard](../languages/bend2/metaprogramming.md#scorecard-vs-sams-goals) |
| Vine | [metaprogramming](../languages/vine/metaprogramming.md) | [§2](../languages/vine/metaprogramming.md#2-how-implementations-are-found), [§3](../languages/vine/metaprogramming.md#3-structural-reflection-through-builtin-traits), [§4](../languages/vine/metaprogramming.md#4-generic-programs-written-over-the-traits), [§5](../languages/vine/metaprogramming.md#5-mapped-types-as-impl-search), [§6](../languages/vine/metaprogramming.md#6-compile-time-mechanisms), [§7](../languages/vine/metaprogramming.md#7-reflection-at-run-time), [§8](../languages/vine/metaprogramming.md#8-interaction-nets-as-code-as-data), [scorecard](../languages/vine/metaprogramming.md#9-scorecard-vs-sams-goals) |
| Blood | [metaprogramming](../languages/blood/metaprogramming.md) (rewritten from the 0.0.4 compiler, std source and public corpus); also [type-system](../languages/blood/type-system.md), [overview](../languages/blood/overview.md) | [sketch evidence](../languages/blood/metaprogramming.md#evidence-two-sketch-images), [§1](../languages/blood/metaprogramming.md#1-the-sketched-primitive-that-did-not-ship-a-function-that-returns-a-type), [§2](../languages/blood/metaprogramming.md#2-same-primitive-different-libraries), [§3](../languages/blood/metaprogramming.md#3-regexes-whose-captures-are-fields), [§4](../languages/blood/metaprogramming.md#4-functions-on-types-partial), [§5](../languages/blood/metaprogramming.md#5-no-comptime-or-macro-keyword-derive-is-an-attribute), [§6](../languages/blood/metaprogramming.md#6-what-real-code-shows-of-the-metaprogramming-surface), [§7](../languages/blood/metaprogramming.md#7-comptime-and-the-content-addressed-store), [§8](../languages/blood/metaprogramming.md#8-runtime-reflection-no-evidence), [scorecard](../languages/blood/metaprogramming.md#9-scorecard-vs-sams-goals) |
| Unison | [metaprogramming](../languages/unison/metaprogramming.md) | [§1](../languages/unison/metaprogramming.md#1-type-level), [§2](../languages/unison/metaprogramming.md#2-derived-behavior-universal-builtins-instead-of-deriving), [§3](../languages/unison/metaprogramming.md#3-code-as-data-at-runtime), [§5](../languages/unison/metaprogramming.md#5-docs-as-structured-syntax), [§6](../languages/unison/metaprogramming.md#6-structured-metaprogramming-the-pr-6251-prototype), [§7](../languages/unison/metaprogramming.md#7-the-codebase-as-the-metaprogram), [scorecard](../languages/unison/metaprogramming.md#scorecard-vs-sams-goals) |
| Ship | [metaprogramming](../languages/ship/metaprogramming.md) | [comptime](../languages/ship/metaprogramming.md#comptime-and-hermeticity), [quotes](../languages/ship/metaprogramming.md#quotes-and-expanding-functions), [reflection](../languages/ship/metaprogramming.md#reflection-describe_module-and-stdmeta), [derivation](../languages/ship/metaprogramming.md#behaviors-and-derivation), [structural](../languages/ship/metaprogramming.md#structural-derivations), [DSLs](../languages/ship/metaprogramming.md#dsls-built-on-expanders), [run time](../languages/ship/metaprogramming.md#at-run-time), [scorecard](../languages/ship/metaprogramming.md#scorecard) |
| Zig | [metaprogramming](../languages/zig/metaprogramming.md) | [§1](../languages/zig/metaprogramming.md#1-type-level-computation-via-comptime), [§2](../languages/zig/metaprogramming.md#2-derived-structural-types), [§3](../languages/zig/metaprogramming.md#3-compile-time-code-execution), [§4](../languages/zig/metaprogramming.md#4-runtime-reflection), [§5](../languages/zig/metaprogramming.md#5-dsl-embedding), [§6](../languages/zig/metaprogramming.md#6-limits), [scorecard](../languages/zig/metaprogramming.md#7-scorecard-vs-sams-goals) |
| Scala 3 | [metaprogramming](../languages/scala3/metaprogramming.md) | [§1](../languages/scala3/metaprogramming.md#1-type-level-computation), [§2](../languages/scala3/metaprogramming.md#2-derived-structural-types), [§3](../languages/scala3/metaprogramming.md#3-compile-time-execution), [§4](../languages/scala3/metaprogramming.md#4-runtime-type-reflection), [§5](../languages/scala3/metaprogramming.md#5-runtime-code-and-syntax-reflection), [§6](../languages/scala3/metaprogramming.md#6-dsl-embedding-in-the-ecosystem), [§7](../languages/scala3/metaprogramming.md#7-limits), [scorecard](../languages/scala3/metaprogramming.md#82-against-sams-goals) |
| Python | [metaprogramming](../languages/python/metaprogramming.md) | [§1](../languages/python/metaprogramming.md#1-slicing-protocol-and-dataframe-dsls), [§2](../languages/python/metaprogramming.md#2-expression-trees), [§3](../languages/python/metaprogramming.md#3-runtime-type-reflection), [§4](../languages/python/metaprogramming.md#4-runtime-code-and-syntax-reflection), [§5](../languages/python/metaprogramming.md#5-metaclasses-class-hooks-descriptors), [§6](../languages/python/metaprogramming.md#6-derived-structural-types), [scorecard](../languages/python/metaprogramming.md#7-scorecard) |
| C# / F# | [metaprogramming](../languages/csharp/metaprogramming.md) | [§1](../languages/csharp/metaprogramming.md#1-type-level-computation), [§2](../languages/csharp/metaprogramming.md#2-derived-structural-types), [§3](../languages/csharp/metaprogramming.md#3-compile-time-execution), [§4](../languages/csharp/metaprogramming.md#4-runtime-type-reflection), [§5](../languages/csharp/metaprogramming.md#5-runtime-code-and-syntax-reflection), [§6](../languages/csharp/metaprogramming.md#6-dsl-embedding), [§7](../languages/csharp/metaprogramming.md#7-limits-at-a-glance), [scorecard](../languages/csharp/metaprogramming.md#8-scorecard-against-sams-goals) |
| Wing | [metaprogramming](../languages/wing/metaprogramming.md), [phases](../languages/wing/phases.md); also overview, type-system, effects, runtime, tooling, memory | [§1](../languages/wing/metaprogramming.md#1-type-level-computation), [§2](../languages/wing/metaprogramming.md#2-derived-structural-types-struct--json-schema), [§3](../languages/wing/metaprogramming.md#3-compile-time-execution-preflight-as-the-first-stage), [§4](../languages/wing/metaprogramming.md#4-runtime-type-reflection), [§5](../languages/wing/metaprogramming.md#5-platforms-programs-over-the-synthesized-output), [§8](../languages/wing/metaprogramming.md#8-runtime-code-and-syntax-reflection), [§9](../languages/wing/metaprogramming.md#9-dsl-embedding), [scorecard](../languages/wing/metaprogramming.md#scorecard); phases [§3](../languages/wing/phases.md#3-what-the-compiler-rejects), [§6](../languages/wing/phases.md#6-lifting), [§12](../languages/wing/phases.md#12-side-by-side-with-staged-programming), [§13](../languages/wing/phases.md#13-pain-points-reported-by-users-and-maintainers) |
| Rust | [metaprogramming](../languages/rust/metaprogramming.md); also [overview](../languages/rust/overview.md) | [§1](../languages/rust/metaprogramming.md#1-declarative-macros-macro_rules), [§2](../languages/rust/metaprogramming.md#2-procedural-macros), [§3](../languages/rust/metaprogramming.md#3-build-scripts-buildrs), [§4](../languages/rust/metaprogramming.md#4-compile-time-evaluation-const-fn), [§5](../languages/rust/metaprogramming.md#5-const-generics-values-in-types), [§6](../languages/rust/metaprogramming.md#6-trait-level-computation), [§7](../languages/rust/metaprogramming.md#7-runtime-reflection-what-exists), [§8](../languages/rust/metaprogramming.md#8-compile-time-reflection-the-2026-work), [§9](../languages/rust/metaprogramming.md#9-derivation), [§10](../languages/rust/metaprogramming.md#10-typed-dsls-built-on-macros), [§12](../languages/rust/metaprogramming.md#12-limits-soundness-and-cost), [scorecard](../languages/rust/metaprogramming.md#scorecard) |
| Swift | [metaprogramming](../languages/swift/metaprogramming.md); also [overview](../languages/swift/overview.md) | [§1](../languages/swift/metaprogramming.md#1-type-level-computation), [§2](../languages/swift/metaprogramming.md#2-derived-structural-types-compiler-synthesized-conformances), [§3](../languages/swift/metaprogramming.md#3-compile-time-execution), [§4](../languages/swift/metaprogramming.md#4-macros), [§5](../languages/swift/metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees), [§6](../languages/swift/metaprogramming.md#6-runtime-type-and-code-reflection), [§7](../languages/swift/metaprogramming.md#7-other-dsl-hooks), [§8](../languages/swift/metaprogramming.md#8-limits), [scorecard](../languages/swift/metaprogramming.md#9-scorecard) |
| Hylo | [metaprogramming](../languages/hylo/metaprogramming.md); also [overview](../languages/hylo/overview.md) (status labels) | [§1](../languages/hylo/metaprogramming.md#1-type-level-computation), [§3](../languages/hylo/metaprogramming.md#3-compile-time-execution), [§5](../languages/hylo/metaprogramming.md#5-runtime-type-and-code-reflection), [§6](../languages/hylo/metaprogramming.md#6-derivation), [scorecard](../languages/hylo/metaprogramming.md#8-scorecard) |
| Vale | [metaprogramming](../languages/vale/metaprogramming.md); also [overview](../languages/vale/overview.md), [successor](../languages/vale/successor.md) (Valen `comptime` row) | [§1](../languages/vale/metaprogramming.md#1-type-level-computation), [§2](../languages/vale/metaprogramming.md#2-derived-structural-types), [§4](../languages/vale/metaprogramming.md#4-compiler-derived-members-macros), [§5](../languages/vale/metaprogramming.md#5-compile-time-execution), [scorecard](../languages/vale/metaprogramming.md#9-scorecard) |
| Koka | [metaprogramming](../languages/koka/metaprogramming.md); also [overview](../languages/koka/overview.md) | [§1](../languages/koka/metaprogramming.md#1-type-level-computation), [§2](../languages/koka/metaprogramming.md#2-derived-structural-types), [§4](../languages/koka/metaprogramming.md#4-macros-quoting-and-staging), [§5](../languages/koka/metaprogramming.md#5-dsl-support), [§6](../languages/koka/metaprogramming.md#6-overloading-as-a-metaprogramming-substitute), [scorecard](../languages/koka/metaprogramming.md#8-scorecard), [questions](../languages/koka/metaprogramming.md#11-questions-it-raises) |
| OxCaml | [metaprogramming](../languages/oxcaml/metaprogramming.md); also [overview](../languages/oxcaml/overview.md), [modes](../languages/oxcaml/modes.md) (`ppx_template` row), [runtime](../languages/oxcaml/runtime.md#marshalling-values-and-closures) | [§1](../languages/oxcaml/metaprogramming.md#1-type-level-computation), [§2](../languages/oxcaml/metaprogramming.md#2-derived-structural-types), [§3](../languages/oxcaml/metaprogramming.md#3-templates-ppx_template-oxcaml-ecosystem), [§4](../languages/oxcaml/metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices), [§6](../languages/oxcaml/metaprogramming.md#6-runtime-type-and-code-reflection), [§8](../languages/oxcaml/metaprogramming.md#8-what-crosses-to-javascript), [scorecard](../languages/oxcaml/metaprogramming.md#scorecard) |
| ATS | [metaprogramming](../languages/ats/metaprogramming.md); also [overview](../languages/ats/overview.md) | [type-level](../languages/ats/metaprogramming.md#type-level-computation), [templates](../languages/ats/metaprogramming.md#templates-generics-with-late-binding), [derivation](../languages/ats/metaprogramming.md#derived-structural-types-and-derivation), [macros](../languages/ats/metaprogramming.md#macros), [scorecard](../languages/ats/metaprogramming.md#scorecard) |
| Move | [metaprogramming](../languages/move/metaprogramming.md); also [overview](../languages/move/overview.md), [runtime](../languages/move/runtime.md#serialization-of-values-and-closures) | [macros](../languages/move/metaprogramming.md#macros-and-inlining), [modes](../languages/move/metaprogramming.md#attributes-and-compilation-modes), [spec layer](../languages/move/metaprogramming.md#the-specification-language-as-a-meta-layer), [type reflection](../languages/move/metaprogramming.md#runtime-type-reflection), [code reflection](../languages/move/metaprogramming.md#runtime-code-reflection), [scorecard](../languages/move/metaprogramming.md#scorecard-against-the-six-goals) |
| SPARK | [metaprogramming](../languages/spark/metaprogramming.md); also [overview](../languages/spark/overview.md) | [§3](../languages/spark/metaprogramming.md#3-generics), [§4](../languages/spark/metaprogramming.md#4-aspects-and-attributes), [§7](../languages/spark/metaprogramming.md#7-runtime-type-and-code-reflection), [higher-order](../languages/spark/metaprogramming.md#higher-order-code), [scorecard](../languages/spark/metaprogramming.md#scorecard), [questions](../languages/spark/metaprogramming.md#questions-it-raises) |
| Effekt | [metaprogramming](../languages/effekt/metaprogramming.md); also [overview](../languages/effekt/overview.md), [effects §9, §11](../languages/effekt/effects.md#9-boxes-and-capture-sets) | [interpolation](../languages/effekt/metaprogramming.md#string-interpolation-as-effects), [derivation](../languages/effekt/metaprogramming.md#derivation-show-and-repr), [implicits](../languages/effekt/metaprogramming.md#name-based-implicits-as-compile-time-information), [externs](../languages/effekt/metaprogramming.md#extern-templates-splicing-target-code), [scorecard](../languages/effekt/metaprogramming.md#scorecard-against-the-six-goals) |
| Idris 2 | [metaprogramming](../languages/idris2/metaprogramming.md); also [overview](../languages/idris2/overview.md) | [§1](../languages/idris2/metaprogramming.md#1-type-level-computation-is-ordinary-functions), [§2](../languages/idris2/metaprogramming.md#2-the-typescript-use-cases-written-in-idris-2), [§3](../languages/idris2/metaprogramming.md#3-elaborator-reflection), [§4](../languages/idris2/metaprogramming.md#4-runtime-reflection), [§5](../languages/idris2/metaprogramming.md#5-dsl-support), [scorecard](../languages/idris2/metaprogramming.md#scorecard-the-six-goals) |
| Agda | [metaprogramming](../languages/agda/metaprogramming.md); also [overview](../languages/agda/overview.md), [type-system §13](../languages/agda/type-system.md#13-mapped-literal-and-derived-structural-types-as-dependent-types) | [§1](../languages/agda/metaprogramming.md#1-type-level-computation), [§2](../languages/agda/metaprogramming.md#2-generic-programming-with-codes), [§3](../languages/agda/metaprogramming.md#3-reflection), [§4](../languages/agda/metaprogramming.md#4-syntax-as-a-dsl-tool), [§7](../languages/agda/metaprogramming.md#7-runtime-type-and-code-reflection), [§8](../languages/agda/metaprogramming.md#8-limits), [scorecard](../languages/agda/metaprogramming.md#9-scorecard) |
| Rocq | [metaprogramming](../languages/rocq/metaprogramming.md); also [overview](../languages/rocq/overview.md) | [§1](../languages/rocq/metaprogramming.md#1-type-level-computation), [§2](../languages/rocq/metaprogramming.md#2-derived-structural-types), [§4](../languages/rocq/metaprogramming.md#4-notations-custom-entries-and-literals), [§5](../languages/rocq/metaprogramming.md#5-tactic-languages), [§7](../languages/rocq/metaprogramming.md#7-metarocq-gallina-over-its-own-syntax), [§8](../languages/rocq/metaprogramming.md#8-rocq-elpi-λprolog-for-commands-and-tactics), [§10](../languages/rocq/metaprogramming.md#10-proof-by-reflection-compile-time-computation-that-is-trusted), [§12](../languages/rocq/metaprogramming.md#12-runtime-type-and-code-reflection), [scorecard](../languages/rocq/metaprogramming.md#15-scorecard) |
| F\* | [metaprogramming](../languages/fstar/metaprogramming.md); also [overview](../languages/fstar/overview.md) | [§1](../languages/fstar/metaprogramming.md#1-type-level-computation), [§2](../languages/fstar/metaprogramming.md#2-compile-time-evaluation-the-normalizer), [§3](../languages/fstar/metaprogramming.md#3-meta-f-tactics-and-metaprograms-in-f), [§4](../languages/fstar/metaprogramming.md#4-partial-evaluation-for-extraction), [§5](../languages/fstar/metaprogramming.md#5-derivation), [§6](../languages/fstar/metaprogramming.md#6-runtime-reflection), [§7](../languages/fstar/metaprogramming.md#7-dsls-and-language-extensions), [scorecard](../languages/fstar/metaprogramming.md#9-scorecard-against-the-six-goals) |
| Dafny | [metaprogramming](../languages/dafny/metaprogramming.md); also [overview](../languages/dafny/overview.md) | [§1](../languages/dafny/metaprogramming.md#1-type-level-computation-none), [§3](../languages/dafny/metaprogramming.md#3-modules-refinement-and-replaceable-modules), [§4](../languages/dafny/metaprogramming.md#4-attributes), [§5](../languages/dafny/metaprogramming.md#5-code-generation-around-dafny-smithy-dafny), [§6](../languages/dafny/metaprogramming.md#6-derivation), [scorecard](../languages/dafny/metaprogramming.md#scorecard-against-the-six-goals) |
| Cedar | [metaprogramming](../languages/cedar/metaprogramming.md), [policies-as-types](../languages/cedar/policies-as-types.md); also [overview](../languages/cedar/overview.md) | [§1](../languages/cedar/metaprogramming.md#1-templates-the-only-abstraction), [§3](../languages/cedar/metaprogramming.md#3-policies-as-data-json-pst-protobuf), [§5](../languages/cedar/metaprogramming.md#5-partial-evaluation-as-staging), [scorecard](../languages/cedar/metaprogramming.md#7-scorecard-against-the-six-goals); policies-as-types [§3](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time), [§8](../languages/cedar/policies-as-types.md#8-how-existing-systems-approximate-this) |
| TLA+ / PlusCal / Quint | [metaprogramming](../languages/tla/metaprogramming.md); also [overview](../languages/tla/overview.md), [practice](../languages/tla/practice.md) (LLM-written specs) | [operators](../languages/tla/metaprogramming.md#operators-behave-like-macros), [instances](../languages/tla/metaprogramming.md#instantiation-with-substitution), [PlusCal](../languages/tla/metaprogramming.md#pluscal-a-translated-surface-language), [Quint in Lean](../languages/tla/metaprogramming.md#quints-lean-elaborator-compile-time-code-generation-in-the-other-direction), [reflection](../languages/tla/metaprogramming.md#runtime-reflection), [scorecard](../languages/tla/metaprogramming.md#scorecard-against-the-six-goals) |
| P | [metaprogramming](../languages/p/metaprogramming.md); also [overview](../languages/p/overview.md) | [derived types](../languages/p/metaprogramming.md#derived-structural-types-only-across-the-language-boundary), [tests](../languages/p/metaprogramming.md#compile-time-execution-test-expansion-only), [modules](../languages/p/metaprogramming.md#module-expressions-composing-systems), [reflection](../languages/p/metaprogramming.md#runtime-type-and-code-reflection-none-in-the-language), [scorecard](../languages/p/metaprogramming.md#scorecard) |
| Haskell | [metaprogramming](../languages/haskell/metaprogramming.md), [liquid-haskell](../languages/haskell/liquid-haskell.md) (plugin pipeline, reflection of functions into the logic); also [overview](../languages/haskell/overview.md) | [§1](../languages/haskell/metaprogramming.md#1-type-level-programming), [§2](../languages/haskell/metaprogramming.md#2-typed-routes-servant), [§3](../languages/haskell/metaprogramming.md#3-records-rows-and-the-mapped-type-question), [§4](../languages/haskell/metaprogramming.md#4-derived-structural-code), [§5](../languages/haskell/metaprogramming.md#5-template-haskell-compile-time-code-generation), [§6](../languages/haskell/metaprogramming.md#6-compiler-plugins-and-user-programmable-optimisation), [§7](../languages/haskell/metaprogramming.md#7-runtime-reflection), [§8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers), [scorecard](../languages/haskell/metaprogramming.md#10-scorecard) |
| Racket | [metaprogramming](../languages/racket/metaprogramming.md), [rhombus](../languages/racket/rhombus.md); also [overview](../languages/racket/overview.md), [runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations), [rosette §3](../languages/racket/rosette.md#3-a-solver-aided-dsl-write-an-interpreter-get-a-verifier) | [§2](../languages/racket/metaprogramming.md#2-macros-from-rewrite-rules-to-compile-time-programs), [§4](../languages/racket/metaprogramming.md#4-code-as-data-at-run-time-quote-quote-syntax-eval), [§5](../languages/racket/metaprogramming.md#5-hygiene-from-first-principles-sets-of-scopes), [§6](../languages/racket/metaprogramming.md#6-the-phase-tower), [§7](../languages/racket/metaprogramming.md#7-languages-lang-readers-and-interposition-points), [§8](../languages/racket/metaprogramming.md#8-a-small-typed-lang-end-to-end-sketch), [§9](../languages/racket/metaprogramming.md#9-turnstile-type-checking-as-macro-expansion), [§10](../languages/racket/metaprogramming.md#10-compile-time-reflection-on-declarations), [scorecard](../languages/racket/metaprogramming.md#15-scorecard-against-the-six-goals); rhombus [§3–6](../languages/racket/rhombus.md#3-shrubbery-notation) |
| Ur/Web | [metaprogramming](../languages/urweb/metaprogramming.md), [typed-web](../languages/urweb/typed-web.md); also [overview](../languages/urweb/overview.md) | [§1](../languages/urweb/metaprogramming.md#1-type-level-computation), [§2](../languages/urweb/metaprogramming.md#2-generic-programming-in-practice), [§3](../languages/urweb/metaprogramming.md#3-folders-the-witness-of-field-order), [§6](../languages/urweb/metaprogramming.md#6-typescript-mapped-types-translated), [§7](../languages/urweb/metaprogramming.md#7-error-messages-when-inference-fails), [§8](../languages/urweb/metaprogramming.md#8-compile-time-execution-macros-staging), [§9](../languages/urweb/metaprogramming.md#9-run-time-reflection), [scorecard](../languages/urweb/metaprogramming.md#11-scorecard); typed-web [§2](../languages/urweb/typed-web.md#2-typed-html), [§3](../languages/urweb/typed-web.md#3-typed-sql), [§4](../languages/urweb/typed-web.md#4-links-a-link-is-a-function-call), [§8](../languages/urweb/typed-web.md#8-names-from-module-paths-and-encapsulated-resources), [§10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets) |
| Links | [metaprogramming](../languages/links/metaprogramming.md), [tiers](../languages/links/tiers.md); also [overview](../languages/links/overview.md) | [§1](../languages/links/metaprogramming.md#1-what-is-absent), [§3](../languages/links/metaprogramming.md#3-derived-structural-types), [§4](../languages/links/metaprogramming.md#4-language-integrated-query-quotation-by-types), [§5](../languages/links/metaprogramming.md#5-xml-literals-typed-embedded-syntax), [scorecard](../languages/links/metaprogramming.md#9-scorecard-against-the-six-goals); tiers [§2](../languages/links/tiers.md#2-location-annotations), [§4](../languages/links/tiers.md#4-a-call-from-server-to-client-resumption-passing), [§8](../languages/links/tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect), [§12](../languages/links/tiers.md#12-comparisons), [§13](../languages/links/tiers.md#13-options-this-suggests) |
| PureScript | [metaprogramming](../languages/purescript/metaprogramming.md); also [overview](../languages/purescript/overview.md) (typed HTML) | [§1](../languages/purescript/metaprogramming.md#1-type-level-computation), [§2](../languages/purescript/metaprogramming.md#2-derived-structural-types-typescripts-mapped-types-in-purescript), [§3](../languages/purescript/metaprogramming.md#3-compile-time-execution-macros-staging), [§4](../languages/purescript/metaprogramming.md#4-generics-and-deriving), [§6](../languages/purescript/metaprogramming.md#6-what-is-pleasant-what-is-painful), [§7](../languages/purescript/metaprogramming.md#7-runtime-type-reflection), [scorecard](../languages/purescript/metaprogramming.md#9-scorecard-against-the-six-goals) |
| Elixir | [metaprogramming](../languages/elixir/metaprogramming.md); also [overview](../languages/elixir/overview.md), [runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is) | [§3](../languages/elixir/metaprogramming.md#3-macros-and-hygiene), [§4](../languages/elixir/metaprogramming.md#4-compile-time-execution-the-module-body-runs), [§5](../languages/elixir/metaprogramming.md#5-use-and-module-life-cycle-hooks), [§6](../languages/elixir/metaprogramming.md#6-protocols-and-derivation), [§8](../languages/elixir/metaprogramming.md#8-dsl-ecto-queries), [§9](../languages/elixir/metaprogramming.md#9-dsl-phoenix-verified-routes), [§10](../languages/elixir/metaprogramming.md#10-dsl-heex-and-liveview), [§12](../languages/elixir/metaprogramming.md#12-compile-time-tracers-and-dependency-tracking), [§13](../languages/elixir/metaprogramming.md#13-runtime-reflection), [scorecard](../languages/elixir/metaprogramming.md#15-scorecard-against-the-six-goals) |
| Julia | [metaprogramming](../languages/julia/metaprogramming.md), [arrays-and-dataframes](../languages/julia/arrays-and-dataframes.md); also [overview](../languages/julia/overview.md) | [§2](../languages/julia/metaprogramming.md#2-macros-and-hygiene), [§4](../languages/julia/metaprogramming.md#4-staging-by-dispatch-and-specialization), [§5](../languages/julia/metaprogramming.md#5-values-in-types-val-and-constant-propagation), [§6](../languages/julia/metaprogramming.md#6-generated-functions-code-from-types), [§7](../languages/julia/metaprogramming.md#7-compiler-plugins-abstract-interpreters-and-overlay-method-tables), [§8](../languages/julia/metaprogramming.md#8-reflection-on-every-stage), [§9](../languages/julia/metaprogramming.md#9-eval-and-world-age), [§10](../languages/julia/metaprogramming.md#10-dsl-case-studies), [scorecard](../languages/julia/metaprogramming.md#12-scorecard); arrays [§4](../languages/julia/arrays-and-dataframes.md#4-broadcasting-a-dsl-built-into-the-syntax), [§7](../languages/julia/arrays-and-dataframes.md#7-tablesjl-and-dataframesjl), [§8](../languages/julia/arrays-and-dataframes.md#8-what-static-typing-of-these-dsls-would-need) |
| Terra | [metaprogramming](../languages/terra/metaprogramming.md), [staging-compared](../languages/terra/staging-compared.md); also [overview](../languages/terra/overview.md) | [§3](../languages/terra/metaprogramming.md#3-the-phase-rule-precisely), [§5](../languages/terra/metaprogramming.md#5-exotypes-types-whose-layout-and-behaviour-are-computed), [§6](../languages/terra/metaprogramming.md#6-macros-receive-typed-quotes), [§7](../languages/terra/metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here), [§8](../languages/terra/metaprogramming.md#8-reflection-on-functions-and-code), [§9](../languages/terra/metaprogramming.md#9-deriving-code-from-types-a-serializer), [§10](../languages/terra/metaprogramming.md#10-staging-a-dsl-compiler-end-to-end), [§12](../languages/terra/metaprogramming.md#12-cross-stage-values-that-do-not-travel), [scorecard](../languages/terra/metaprogramming.md#13-scorecard-against-the-six-goals); staging-compared [§1](../languages/terra/staging-compared.md#1-the-one-table), [§3](../languages/terra/staging-compared.md#3-axis-by-axis), [§5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language) |
| Nix (and Guix) | [metaprogramming](../languages/nix/metaprogramming.md), [modules](../languages/nix/modules.md), [store](../languages/nix/store.md); also [overview](../languages/nix/overview.md) | [§3](../languages/nix/metaprogramming.md#3-late-binding-fix-overlays-overrides), [§4](../languages/nix/metaprogramming.md#4-compile-time-execution), [§5](../languages/nix/metaprogramming.md#5-macros-quoting-staging), [§6](../languages/nix/metaprogramming.md#6-runtime-type-and-code-reflection), [scorecard](../languages/nix/metaprogramming.md#8-scorecard); modules [§2](../languages/nix/modules.md#2-evaluation-is-a-fixed-point), [§3](../languages/nix/modules.md#3-option-types-are-runtime-merge-rules), [§8](../languages/nix/modules.md#8-toward-a-statically-typed-version); store [§4](../languages/nix/store.md#4-derivations-and-deriving-paths), [§9](../languages/nix/store.md#9-what-the-store-cannot-express) |
| CUE | [metaprogramming](../languages/cue/metaprogramming.md), [contrast](../languages/cue/contrast.md); also [overview](../languages/cue/overview.md) | [§1](../languages/cue/metaprogramming.md#1-comprehensions), [§2](../languages/cue/metaprogramming.md#2-templates-by-unification), [§3](../languages/cue/metaprogramming.md#3-type-level-computation-is-value-level-computation), [§4](../languages/cue/metaprogramming.md#4-attributes-metadata-for-tools), [§5](../languages/cue/metaprogramming.md#5-reflection), [§6](../languages/cue/metaprogramming.md#6-code-generation-to-and-from-other-schema-languages), [scorecard](../languages/cue/metaprogramming.md#9-scorecard-against-the-six-goals); contrast [Dhall, Jsonnet, Pkl, KCL](../languages/cue/contrast.md#what-each-chose-differently) |
| Flix | [metaprogramming](../languages/flix/metaprogramming.md), [datalog](../languages/flix/datalog.md); also [overview](../languages/flix/overview.md) | [position](../languages/flix/metaprogramming.md#the-stated-position), [derivation](../languages/flix/metaprogramming.md#derivation), [purity reflection](../languages/flix/metaprogramming.md#purity-reflection-a-compile-time-type-case-on-effects), [scorecard](../languages/flix/metaprogramming.md#scorecard); datalog [§2](../languages/flix/datalog.md#2-programs-are-values-with-row-types), [§7](../languages/flix/datalog.md#7-stratified-negation), [§10](../languages/flix/datalog.md#10-why-built-in-not-a-library), [§12](../languages/flix/datalog.md#12-relevance-to-infrastructure-and-policy) |

Context: all forty-two `overview.md` pages under [languages/](../languages/) (the thirteen original, then Batch A's ten, Batch B's ten and Batch C's nine), each Batch A, B and C `memory.md` corrections list (none is aimed at this document; Batch C's are aimed at `memory-concepts.md`, the TypeScript memory page, Terra's staging comparison and `perspectives/memory.md`), [README](../README.md), [concepts](../concepts.md), [design.md §1](../design.md#1-requirements), [§6](../design.md#6-types), [§8](../design.md#8-stages), [§11.2](../design.md#112-iam-from-effect-rows), [§11.4](../design.md#114-typed-dom), [§11.5](../design.md#115-dataframes-and-other-dsls).

---

## 6. Contradictions

Disagreements found while integrating Batches A, B and C, between their pages and this document or among their pages. None is resolved here; each says what would settle it.

| Claim | Where | Conflict | What would settle it |
| --- | --- | --- | --- |
| `sqlx::query!` is "the strongest example in any mainstream language of a type derived from an external system at build time" | [Rust §10](../languages/rust/metaprogramming.md#sql-checked-against-a-live-database-sqlx) | F# type providers ([C# §1.3](../languages/csharp/metaprogramming.md#13-f-type-providers-types-derived-from-external-schemas)) also derive types from external files and URLs at compile time, and this document lists both ([§2.5](#25-compile-time-execution)) | Whether "mainstream" excludes F#; the two differ in kind (sqlx asks the real database to prepare the query; providers read a schema) |
| Hylo has "no reflection" | [Hylo overview](../languages/hylo/assessment.md#what-to-leave-options) ("No metaprogramming, no reflection, no literal or dependent types") | Hylo's metaprogramming page grades runtime type reflection **Minimal**: `Metatype<T>.size()`/`.alignment()` from the run-time type witness (Implemented), and `type(of:)` in the tour | Wording only; the matrix here uses the metaprogramming page's grade |
| Vale's derived structural types are "Partly" | [Vale §9](../languages/vale/metaprogramming.md#9-scorecard) | The only mechanism, `..T` spread, works in the 0.2 release and is commented out on main ("See TAVWG for what it would take to re-enable variadic tuples"); Vale itself is archived | Whether a scorecard grades the last release or the current source; this document keeps the page's grade with the caveat |
| Effekt's stdlib labels `repr` "Compile-time reflection" | [Effekt](../languages/effekt/metaprogramming.md#derivation-show-and-repr) | The same page grades runtime type reflection and derived structural types **Absent**; `repr` is a value description, filled per type by the compiler, with names but no types | Vocabulary: this document files `repr` under derivation (§2.4), not reflection |
| Move type identity is **Partial** runtime type reflection; Rust `TypeId` + `type_name` is **Minimal** | [Move scorecard](../languages/move/metaprogramming.md#scorecard-against-the-six-goals), [Rust scorecard](../languages/rust/metaprogramming.md#scorecard) | Both give identity and a name with no structure (see §1 "Where the scorecards use different standards") | A common scale across pages |
| OxCaml quotes give "code as data you can print" and **Partial** runtime code reflection | [OxCaml §4](../languages/oxcaml/metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices) | Whether user code can pattern-match on a quote is **unverified** on the same page; printing and evaluating are shown, destructuring is not. For the IAM-inference task (§2.7) the grade matters | An inspection API in OxCaml's sources or tests |
| ATS "meta-programming" | ATS book, quoted on [ATS](../languages/ats/metaprogramming.md#compile-time-execution-and-staging) | The book's claim refers to typeful code representations in a 2005 paper, not a shipped feature; ATS3's `xatsmtp` README states only an intention | Nothing to settle; recorded so the book's word is not read as a feature |
| Agda's derived code is "kernel-checked" (Batch B) | [Agda scorecard](../languages/agda/metaprogramming.md#9-scorecard), derived structural types row | Agda's overview: "The checker is the trusted base; there is no kernel", and its §3 says the deriver's output is verified "like hand-written code" by the checker | Wording: "checked by the type checker"; this document uses that reading (§1, §2.4) |
| "Languages that reflect at run time (Python, C#) compute almost nothing about types statically" (§1 framing, Batch B) | This document | Haskell computes types with type families and promoted data **and** has a type-indexed run-time `TypeRep`; Idris 2 computes types with total functions and matches types kept at quantity ω at run time | Not a page conflict: the framing sentence was written over the original thirteen; §1 now says so ("changed with Haskell") |
| sqlx as "the strongest example … of a type derived from an external system at build time" (Batch B addition to the entry above) | [Rust §10](../languages/rust/metaprogramming.md#sql-checked-against-a-live-database-sqlx) | Idris 2's `ReadFile` was added "allowing the support for type providers" (Idris 1 had `%provide`); Agda's `execTC` is how "a 'type provider' (reading a spec file to declare types) would be written"; Template Haskell splices read files; none of their pages shows a live-database example | Same as above: whether the claim means a live system queried at build time (still only sqlx) or any external schema |
| Lean's runtime code reflection graded **Partial** for compile-time `Expr`/`Syntax` | [Lean scorecard](../languages/lean4/metaprogramming.md#8-scorecard), restated in the [Rocq scorecard](../languages/rocq/metaprogramming.md#15-scorecard)'s Lean column | Rocq, Agda and F\* grade the same compile-time quotation **None** for run time (with "Partial/Strong at compile time" beside it), Ship's standard | A common scale (§1, "Runtime code reflection, Batch B") |
| Haskell page: "Idris 2 quantities are another [answer] (see `languages/idris2/` when written)" | [Haskell questions](../languages/haskell/metaprogramming.md#questions-it-raises) | The Idris 2 folder now exists and answers it ([Idris 2 §4](../languages/idris2/metaprogramming.md#types-at-quantity-ω-are-runtime-values)) | Stale cross-reference on the Haskell page; not edited here |
| Idris 2 type-level route parsing "relies on `parseMethod` reducing at compile time … believed true … not verified", and whether `split`/`unpack` reduce "Unverified" | [Idris 2 §2](../languages/idris2/metaprogramming.md#template-literal-types) | §2.1 here shows the route as the dependent-types answer; its feasibility in Idris 2 today is the page's own open question | Compiling the sketch against Idris 2 v0.8.0 |
| Links: location annotations are checked by "Types" (Batch C) | [Ur/Web typed web §10](../languages/urweb/typed-web.md#comparison), comparison table ("Checked by" row) | [Links tiers §2](../languages/links/tiers.md#2-location-annotations) reads the source: the location lives in the IR, not the function's type, mistakes fail at run time (`ForbiddenClientCall`), and the Polymorphic RPC Calculus paper says "in Links, location attributes are hints that are used at run-time rather than part of the type"; only the database tier is typed (`wild`) | The Links page (it cites source and the Links authors); this document follows it in §2.9 |
| Racket: "Compiled modules strip compile-time code; no closure shipping" (Batch C) | [Terra staging-compared §1](../languages/terra/staging-compared.md#1-the-one-table), Racket row | [Racket runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations), used in §2.7 here, describes `serial-lambda`, `define-closure` and `#lang web-server` continuations shipped in URLs | Scope: the phase system ships no closures; the web-server library and its compiler pass do. The cell is true of phases only |
| Julia `@generated`: "Only types cross" into the generator (Batch C) | [Terra staging-compared §3](../languages/terra/staging-compared.md#can-stages-share-variables) | The Julia memory page's correction: plain-bits values reach the generator when lifted into types (`Val{3}`, `NTuple{N}`), which Terra's table already notes in its own cell | Wording; §2.5 here states both |
| Terra type checking is lazy, at first call or `:compile()`; "An escape is evaluated when a Terra function is _compiled_" (Batch C) | The PLDI 2013/2014 papers; Terra's website front page (`docs/index.md`) | `CHANGES.md` (2016-03-25): checking is eager, "immediately when a function or quotation is defined"; `api.md` says escapes run when the code is *defined* ([Terra §7](../languages/terra/metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here)) | Settled by the release notes and source; this document uses the eager rule |
| "Flix does not support reflection" (Batch C) | Flix website principles and Onward! 2022 principle 41 | `Reflect.reflectEff`, `reflectType`, `reflectValue` exist, resolved at monomorphisation or limited to erased JVM shapes ([Flix overview](../languages/flix/assessment.md#the-design-values-and-principles-quoted)) | Read the principle as "no run-time reflection on program structure"; the Flix page records the drift |
| Well-typed Ur/Web programs cannot "Return invalid HTML" (Batch C) | Ur/Web manual's first page, quoted on [typed web §1](../languages/urweb/typed-web.md#1-the-guarantees-as-claimed) | The same manual: the library "encodes a very loose version of XHTML, where it is very easy to produce documents which are invalid XHTML"; `<ul><div/></ul>` and an orphan `<li>` type-check | Wording: the guarantee is about injection and abstraction, not validity; §2.8 here follows the looser reading |
| sqlx as "the strongest example … of a type derived from an external system at build time" (Batch C addition to the two entries above) | [Rust §10](../languages/rust/metaprogramming.md#sql-checked-against-a-live-database-sqlx) | Terra's exotype `__getentries` reads a CSV header during compilation and makes it a struct layout; CUE's `cue get go` and `cue import` derive definitions from Go packages, JSON Schema, OpenAPI and Protobuf | Same as above; neither queries a live system |

### Resolved since

| Earlier statement in this document | Now |
| --- | --- |
| Wing's "Minimal" is "a grade only Wing and Blood (for dependent types) use" (§1) | Rust and Hylo also use it (runtime type reflection); the §1 table now says what the grade means |
| Blood's derivers on functions compared only with C# generators (§2.4) | Rust attribute macros and Swift body/peer macros also attach to functions; the comparison now lists them, and the Blood-specific point (reading the `fails` row) stands |
