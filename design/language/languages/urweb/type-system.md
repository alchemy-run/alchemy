# Ur/Web: type system

Ur is System Fω (the polymorphic lambda calculus with type-level functions) plus three additions: a kind `Name` of field names, a kind `{K}` of type-level records (finite maps from names to things of kind `K`), and disjointness constraints `[r1 ~ r2]` that a built-in prover discharges. Value-level records are structural and order-insensitive, there is no subtyping, no dependent types (types never mention values), no refinement types, no literal types beyond field names, and no linearity. Type classes are Haskell-style but resolved by a Prolog-like search that can loop. Type inference is explicitly heuristic and incomplete; the manual says so, and gives the rules it uses. This page covers the core; type-level computation over records and its use for generic programming is on [metaprogramming.md](metaprogramming.md), and the web-specific types (HTML, SQL, links, RPC) on [typed-web.md](typed-web.md).

Back to [overview](overview.md).

Snippets are labelled **(real)** when copied or lightly abridged from the Ur/Web reference manual (`doc/manual.tex`, manual dated 2020-02-09), the tutorial (`doc/intro.ur`, `doc/tlc.ur`), the standard library (`lib/ur/basis.urs`, `lib/ur/top.urs`), the demos (`demo/*.ur`), the compiler source, or the papers; and **(sketch)** when written for this page and never compiled. Nothing was compiled or run for this page.

---

## 1. Kinds, constructors, values

Ur calls every compile-time thing a **constructor**; types are the constructors of kind `Type`. A **kind** classifies constructors the way a type classifies values. The full kind grammar is short **(real, manual §"Core Syntax")**:

```
κ ::= Type           proper types
    | Unit           the trivial constructor ()
    | Name           field names, written #A
    | κ → κ          type-level functions
    | {κ}            type-level records
    | (κ × κ ...)    type-level tuples
    | X | X ⟶ κ      kind variables, kind polymorphism
```

Two binding forms choose whether a type argument is written by the caller. `::` is explicit, `:::` is implicit (inferred) **(real, tutorial ch. 2)**:

```ur
fun project [nm :: Name] [t ::: Type] [ts ::: {Type}] [[nm] ~ ts] (r : $([nm = t] ++ ts)) : t = r.nm

project [#B] r          (* only the explicit name is passed; t, ts and the disjointness proof are inferred *)
```

Polymorphism is never inferred at definitions; it must be declared with `[a]` binders, though instantiation is inferred at uses **(real, tutorial ch. 1)**: "Unlike in ML and Haskell, polymorphic functions in Ur/Web often require full type annotations. That is because more advanced features ... make Ur type inference undecidable."

```ur
fun id [a] (x : a) : a = x
fun compose [a] [b] [c] (f : b -> c) (g : a -> b) (x : a) : c = f (g x)
```

## 2. Values and data

### Primitive types

`Basis` declares the primitives abstractly **(real, `basis.urs`)**:

```ur
type int
type float
type string
type char
type time
type blob

type unit = {}
datatype bool = False | True
datatype option t = None | Some of t
datatype list t = Nil | Cons of t * list t
```

`int` is a C 64-bit integer on the server and a JavaScript number in the browser (the manual does not state overflow semantics; on the client an `int` above 2^53 loses precision, **unverified** whether the compiler guards this). `string` is UTF-8 text; the 2019 release added UTF-8-aware string functions after a long issue thread (#145, #146) on byte-indexed functions. There are no arrays, no mutable references and no maps in `Basis` for server code; collections are lists, records and SQL tables.

### Records are structural and unordered

A record type `{A : int, B : string}` is sugar for `$[A = int, B = string]`: the `$` operator turns a type-level record (kind `{Type}`) into a type. Two record types are equal up to permutation of fields. Tuples are records with fields `1`, `2`, … **(real, manual §"Shorthands")**:

```ur
val x = { A = 0, B = 1.2, C = "hi", D = True }
x.A
getA (x -- #A ++ {A = 4})     (* -- removes a field, ++ concatenates *)
```

There is no subtyping between records. The PLDI paper explains why **(real, PLDI'10 §3.2)**: "Like other languages with symmetric concatenation of records, Ur lacks subtyping, since this could lead to ambiguous situations where it is not clear which of two records being concatenated to drop a field from. However, many of subtyping's common usage patterns can be encoded with polymorphism over type-level records."

The encoding is row polymorphism: a function that needs a field `A` and accepts anything else takes the rest as a variable **(sketch)**:

```ur
fun getA [rest ::: {Type}] [[A] ~ rest] (r : $([A = int] ++ rest)) : int = r.A
```

### Algebraic datatypes

ML datatypes, with Haskell-style parameter order (`option int`, not `int option`). There are no GADTs or indexed families: a constructor's result type is always the datatype applied to its parameters (manual §"Declaration Typing"). Pattern matching must be exhaustive; non-exhaustive `case` is an error (`Inexhaustive 'case'` with `Missed case`, from `elab_err.sml`).

```ur
datatype tree a = Leaf of a | Node of tree a * tree a       (* real, tutorial ch. 1 *)
```

### Polymorphic variants

Variants are the dual of records: `variant r` has one constructor per field of `r` **(real, `basis.urs`)**:

```ur
con variant :: {Type} -> Type
val make : nm :: Name -> t ::: Type -> ts ::: {Type} -> [[nm] ~ ts] => t -> variant ([nm = t] ++ ts)
val match : ts ::: {Type} -> t ::: Type -> variant ts -> $(map (fn t' => t' -> t) ts) -> t
```

`match` takes a *record of handlers*, one per case, so exhaustiveness is a record-type equation, checked by the same unifier as everything else.

## 3. Numbers and text

| Type | Server (C) | Client (JS) | Notes |
| --- | --- | --- | --- |
| `int` | `uw_Basis_int` (64-bit) | JS number | No bignum, no `nat`, no fixed precision |
| `float` | C `double` | JS number | |
| `string` | NUL-terminated `char*` in the request heap | JS string | UTF-8 since 20190217; `strlen` vs `strlenUtf8` both exist |
| `char` | C `char`/code point | JS string | |
| `time` | C struct | JS number | `show` follows the `timeFormat` directive |
| `blob` | byte buffer | not available | `textBlob`, `textOfBlob` |

Literals are typed by a fixed function from literal to type; there are no polymorphic numeric literals and no literal (singleton) types ([§6](#6-unions-literals-and-singleton-types)). Arithmetic is overloaded through the `num` class (`+` is `plus`).

## 4. Type classes

Classes are ordinary constructors marked `class`; instances are ordinary values whose type has the class at its head; a function argument of class type is implicit and filled from the instance database **(real, tutorial ch. 1)**:

```ur
fun max [a] (_ : ord a) (x : a) (y : a) : a =
    if x < y then y else x

signature DOUBLE = sig
    class double
    val double : a ::: Type -> double a -> a -> a
    val mkDouble : a ::: Type -> (a -> a) -> double a
    val double_int : double int
    val double_string : double string
end
```

Two consequences differ from Haskell:

- **The dictionary is explicit.** "Constructor class instances are just properly typed values, and they can also be considered as 'proofs' of membership in the class" (manual §"Constructor Classes"). Writing `_` where a dictionary is expected asks the compiler to fill it; `@f` makes all instance arguments of `f` explicit.
- **Closed classes come from the module system.** Export the class abstractly and omit the constructor function, and no client can add an instance. `Basis` uses this for `sql_injectable_prim`, `sql_summable`, `linkable` and `nullify`, which encode SQL's typing rules ([typed-web.md](typed-web.md#3-typed-sql)).

The search is unrestricted: "The current version is experimental, with very general Prolog-like facilities that can lead to compile-time non-termination" (manual). A record of instances is itself inferred when every field is an instance type, which is what makes `$(map show ts)` arguments disappear at call sites ([metaprogramming.md](metaprogramming.md#4-type-classes-over-records)).

## 5. Polymorphism, impredicativity, kind polymorphism

Ur's polymorphism is first-class (**impredicative**: a type variable may be instantiated with a polymorphic type, and polymorphic values can be passed and stored). The tutorial's Church numerals **(real, tutorial ch. 2)**:

```ur
type nat = t :: Type -> t -> (t -> t) -> t
val zero : nat = fn [t :: Type] (z : t) (s : t -> t) => z
fun succ (n : nat) : nat = fn [t :: Type] (z : t) (s : t -> t) => s (n [t] z s)
```

This matters because `folder r` ([metaprogramming.md](metaprogramming.md#3-folders-the-witness-of-field-order)) is itself a polymorphic function type passed as a value.

Kinds can be polymorphic (`K --> …` binds a kind variable) **(real, `top.urs`)**:

```ur
con folder :: K --> {K} -> Type
con fst = K1 ==> K2 ==> fn t :: (K1 * K2) => t.1
con ex :: K --> (K -> Type) -> Type           (* existentials, encoded *)
```

Kind applications are inferred only; they cannot be written in source (manual).

Existential types are not built in. `Top` encodes them with first-class polymorphism (`ex_intro`, `ex_elim`). Abstract types come from ML signatures and functors (§8).

## 6. Unions, literals and singleton types

| TypeScript feature | Ur | Notes |
| --- | --- | --- |
| Untagged union `A \| B` | None | Only tagged: datatypes and `variant` |
| Discriminated union | `datatype` or `variant r` | `variant` is structural (row-typed) |
| String literal type `"GET"` | None | A finite set of tags is a `variant` of `unit`s or a datatype |
| Literal field names | **`Name` kind** | `#A` is a type-level constant; names have no string form at run time |
| Numeric literal types | None | Tuple field names `1`, `2` are names, not numbers |
| Template literal types | None | No operations on names except equality and disjointness |

Field names are the only literals in the type language. A name can be passed, concatenated into a record, mapped over, and compared for disjointness, but never converted to a string or inspected: "allowing the syntactic analysis of type-level data would break the celebrated property of parametricity" (tutorial ch. 2). **Parametricity** here means a polymorphic function cannot behave differently depending on which name or type it is instantiated at; it is what forces the `names : $(map (fn _ => string) ts)` argument in every generic renderer ([metaprogramming.md](metaprogramming.md#2-generic-programming-in-practice)).

## 7. Dependent and refinement types (absent)

Ur has **type-level computation without dependency**. The PLDI paper's thesis is exactly this split **(real, PLDI'10 abstract)**: "The earliest implementations combined dependency, which allows types to mention program variables; with type-level computation ... While many recent applications of dependent types omit the latter facility, we argue in this paper that it deserves more attention, even when implemented without dependency."

What that rules out:

| Want | Ur answer |
| --- | --- |
| `Vec n a` indexed by a value | Not expressible |
| `{ x : int | x >= 0 }` | Not expressible; SQL `CHECK` constraints are run-time database checks ([typed-web.md](typed-web.md#table-constraints)) |
| A table schema chosen at run time | Not expressible; every query's types are fixed at compile time. The paper's conclusion names this gap: "This policy limits opportunities for constructing syntax of dynamically-varying type; for instance, to access different database tables based on values read from a configuration file. Perhaps genuine dependent types will even prove crucial in supporting such use cases." |
| A proof that an invariant holds | No proof terms anywhere; disjointness is proved by the compiler only |

Table constraints in signatures look dependent but are not: "This may look like dependent typing, but it's just a convenience. The constraints are type-checked to determine a constructor u ... and then the expressions are thrown away" (manual §"Table Declarations").

## 8. Modules, signatures, functors

Ur keeps the full ML module system: signatures, structures, functors (functions from modules to modules), `where con`, and `.urs` interface files. Two extensions matter for metaprogramming:

- **Signatures carry constructors and constraints.** A signature item can be `con cols :: {(Type * Type)}` and `constraint [Id] ~ cols`, so a functor's argument may be a type-level record plus a disjointness fact ([metaprogramming.md](metaprogramming.md#5-functors-as-generic-components)).
- **Omitted members are inferred.** "Constructor, constraint, and constructor class witness members of structures may be omitted, when those structures are used in contexts where their assigned signatures imply how to fill in those missing members" (manual §"Implicit Arguments in Functor Applications").

Modules also **own** web entities. A `table`, `sequence`, `cookie` or `style` declared inside a structure or functor gets a name derived from its module path, and nothing outside can reach it except through the module's exports ([typed-web.md](typed-web.md#8-names-from-module-paths-and-encapsulated-resources)).

## 9. Effects in the types

There is one effect type, the `transaction` monad, plus `signal` for pure reactive computations ([effects.md](effects.md)). Which *side* (server or browser) a transaction may run on is **not** in its type: "Some operations are only allowed in server-side code or only in client-side code. The type system does not enforce such restrictions, but the compiler enforces them in the process of whole-program compilation" (manual §"The Ur/Web Standard Library"). This is the most cited pain point ([tooling.md](tooling.md#4-what-users-reported)).

## 10. Ownership and linearity

None. All values are immutable and freely duplicable; mutable state exists only as client-side `source` cells, SQL tables, cookies and channels, all reached through `transaction`. Memory safety without a GC comes from purity plus "all server state lives in the database", not from types ([memory.md](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

## 11. Inference: what it does and where it stops

The manual's section "Type Inference" opens: "The Ur/Web compiler uses heuristic type inference, with no claims of completeness with respect to the declarative specification of the last section." Its stages:

| Stage | What it does |
| --- | --- |
| Hindley–Milner core | Ordinary unification variables for types |
| Head-normal reduction | Reduce constructors only as far as needed to expose top-level structure, compare heads, recurse |
| Record unification | Normalise both sides, cancel matching pieces (singleton fields, unification variables, other atoms), report the remainders on failure |
| Reverse engineering | Solve `map f α ≡ [c1 = c2] ++ c3` by guessing `α = [c1 = α'] ++ α''` and unifying `f α'` with `c2`, repeatedly |
| Disjointness prover | Decompose both rows into atoms, check every cross pair is a known fact or two distinct literal names |
| Delayed constraints | Unsolved equalities and disjointness goals wait until other unifications determine variables |
| Folder generation | After inference, build each missing `folder` using source field order as the permutation |

The source of incompleteness, stated directly **(real, manual)**: "Type-checking can require evaluating recursive functional programs, thanks to the type-level map operator. When a unification variable appears in such a type, the next step of computation can be undetermined. The value of that variable might be determined later, but this would be 'too late' for the unification problems generated at the first occurrence."

Higher-order unification is not attempted. The PLDI paper gives a program inference cannot type **(real, PLDI'10 §4)**:

```ur
fun id [f :: Type -> Type] [t] (x : f t) : f t = x
val x = id 0                     (* rejected: f and t are not guessed from int *)
```

`-dumpTypes`, `-dumpTypesOnError` and `-unifyMore` exist for debugging inference; undetermined variables print as `<UNIF:...>` ([metaprogramming.md](metaprogramming.md#7-error-messages-when-inference-fails)).

## 12. Soundness and known holes

| Claim or hole | Status |
| --- | --- |
| Featherweight Ur is type-sound | By construction: its semantics is an elaboration into Coq's CIC, implemented in Coq (`src/coq`, "only been tested with Coq version 8.3pl2") ([verification.md](verification.md#3-featherweight-ur-in-coq)) |
| Full Ur is sound | Not proved. Full Ur adds general recursion, type classes, modules, polymorphic variants, which the formalization omits |
| Type checking terminates | No: type-class search "can lead to compile-time non-termination" (manual); Featherweight Ur is strongly normalising, full Ur is not |
| Well-typed programs compile | No: "not all type-correct programs can be compiled successfully, especially when using functions as data not known until runtime" (manual §"A Word of Warning on Heuristic Compilation"); see [runtime.md](runtime.md#3-heuristic-compilation-well-typed-but-not-compilable) |
| FFI | Any `ffi` module can break every guarantee; the warranty is auditable from `.urp` files (manual §"Security Model"), except under `lessSafeFfi` |
| `naughtyDebug : string -> int` | A side-effecting debug print outside `transaction`, in `Basis` |
| `unsafeSerializedFromString` | Forges a `serialized t` from any string |
| Client-side `int` | JavaScript numbers; behaviour above 2^53 not documented (**unverified**) |

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Records as `$` of a type-level finite map, equal up to permutation | Mapped types and row polymorphism fall out of one kind | Field order needs a separate witness (folders) |
| Symmetric concatenation with disjointness instead of subtyping | Commutative, associative `++`, simple unification | Every generic function carries `[r1 ~ r2]` binders |
| Type-level computation without value dependency | Decidable-in-practice inference for a narrow domain, no proof terms | No refinements, no indexed types, no run-time-chosen schemas |
| Names as opaque type-level constants | Parametricity, free theorems for generic code | Labels must be passed again as strings |
| Explicit dictionaries, closed classes via modules | Classes double as predicates that encode SQL rules | Unbounded search can loop |
| Sidedness outside the types | Lighter types | Errors arrive late and confuse users |

## Sources

- Ur/Web reference manual, `doc/manual.tex` in https://github.com/urweb/urweb (commit `55a881f`, 2024-03-08; manual dated 2020-02-09; same text as http://www.impredicative.com/ur/manual.pdf), read in full: kinds, constructors, static semantics, inference, standard library.
- Tutorial chapters 1 and 2, `doc/intro.ur` and `doc/tlc.ur` (rendered at http://www.impredicative.com/ur/tutorial/), read in full: syntax, classes, impredicativity, parametricity quote.
- `lib/ur/basis.urs` and `lib/ur/top.urs`, read in full: primitive types, variants, classes, folder, `ex`.
- A. Chlipala, "Ur: Statically-Typed Metaprogramming with Type-Level Record Computation", PLDI 2010, http://adam.chlipala.net/papers/UrPLDI10/UrPLDI10.pdf, read in full: thesis, no-subtyping rationale, failing `id` example, conclusion on dynamically varying schemas.
- Compiler source `src/elab_err.sml`, `src/coq/README`: error strings, Coq version.
- GitHub issues #145 and #146 (UTF-8 string functions), via the GitHub API.
