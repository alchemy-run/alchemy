# OxCaml: type system

Back to [overview](overview.md). OCaml's type system is **Hindley–Milner** inference (types are inferred without annotations, generalised at `let`) extended with algebraic data types, structural **polymorphic variants** and **objects** (both typed by **row polymorphism**, where a type variable stands for "the other tags or methods"), **GADTs** (variants whose constructors refine the type parameter), an ML **module system** with functors and first-class modules, and, since 5.5, **module-dependent functions** ("modular explicits"). It has no dependent types, no type classes, and no refinement types. OxCaml adds a second classification layer, **kinds** with **layouts** (representation) and mode-crossing bounds, the **modes** that sit beside types ([modes.md](modes.md)), unboxed and small numeric types, and several features that later went upstream (labelled tuples, immutable arrays, polymorphic parameters). Tags: **[OCaml 5]**, **[OxCaml · Stable/Beta/Alpha]**.

## Values and data

### Records, variants, tuples **[OCaml 5]**

**(sketch)**

```ocaml
type bucket = { name : string; versioning : bool; mutable tags : (string * string) list }

type policy_effect = Allow | Deny
type statement =
  | Statement of { effect : policy_effect; actions : string list; resource : string }

let rename b n = { b with name = n }                  (* functional update *)
let is_allow = function Statement { effect = Allow; _ } -> true | _ -> false
```

Records and variants are **nominal** (two record types with the same fields are different types), exhaustiveness and redundancy of `match` are checked, and records allow type-directed disambiguation of field and constructor names.

### Labelled tuples **[OCaml 5.4; OxCaml first]**

**(real, OxCaml labelled tuples page)**

```ocaml
let sum_and_product ints =
  let init = ~sum:0, ~product:1 in
  List.fold_left ints ~init ~f:(fun (~sum, ~product) elem ->
    let sum = elem + sum in
    let product = elem * product in
    ~sum, ~product)
(* (sum:int * product:int) -> int -> sum:int * product:int *)

val pipe : ?close_on_exec:bool -> unit -> read:File_descr.t * write:File_descr.t
```

A partial pattern (`let ~y, .. = t`) needs the type known from context: *"Error: Could not determine the type of this partial tuple pattern."*

### Unboxed and mixed data **[OxCaml · Stable]**

Unboxed tuples `#( … )`, unboxed records `#{ … }` and implicit `t#` versions of every boxed record, `'a or_null` (allocation-free option), block indices (`(line, int) idx_imm`). Details in [memory.md](memory.md#2-where-values-live).

### Immutable arrays **[OCaml 5.4; OxCaml stable]**

`[: "zero"; "one" :] : string iarray`; covariant (`sub iarray :> super iarray`), stack-allocatable in OxCaml, and crucial for parallelism because immutable elements cross contention.

### Comprehensions **[OxCaml · Beta]**

**(real, comprehensions page)**

```ocaml
[ a, b, c for a = 1 to 10 for b = a to 10 for c = b to 10 when a * a + b * b = c * c ]
(* - : (int * int * int) list = [(3, 4, 5); (6, 8, 10)] *)
```

## Numbers and text

| Type | Representation | Status |
| --- | --- | --- |
| `int` | 63-bit tagged on 64-bit native (31 on 32-bit, 32 on js_of_ocaml) | [OCaml 5] |
| `int32`, `int64`, `nativeint`, `float` | Boxed (custom block / double block), unboxed locally by the optimiser | [OCaml 5] |
| `float#`, `int32_u`, `int64_u`, `nativeint_u`, `float32_u`, `int8#`, `int16#` | Unboxed, in registers and flat in blocks | [OxCaml · Stable] |
| `float32`, `int8`, `int16` boxed/tagged | Small numbers extension | [OxCaml · Stable], some Beta |
| `uint8_u` … `uint64_u` | Unsigned unboxed, literals via type-directed disambiguation | [OxCaml] (ox9) |
| SIMD `int8x16#` … `float64x4#`, AVX-512 types | Unboxed vectors; intrinsics through libraries | [OxCaml · Stable], 512-bit Beta |
| `string` | Immutable bytes, no encoding; `bytes` mutable | [OCaml 5] |
| `char` | 8-bit; `Uchar.t` for code points | [OCaml 5] |

Literals: `#3.14 : float#`, `#123l : int32_u`, `1.0s : float32`. Type-directed disambiguation **[OxCaml · Stable]** lets a bare `2` be an `int32` when the type is known; the docs warn of the non-principal pitfall (*"Error: The value two has type int but an expression was expected of type int32"*). Arithmetic on `int` wraps silently; there is no overflow checking and no arbitrary-precision integer in the stdlib (Zarith is a library).

## Unions and literals: polymorphic variants **[OCaml 5]**

Polymorphic variants are tags that need no declaration; their types are rows, open (`[> …]`, "at least") or closed (`[< …]`, "at most"). This is the closest OCaml comes to TypeScript's string-literal unions **(sketch)**:

```ocaml
let verb_of = function `Get -> "GET" | `Post -> "POST"
(* val verb_of : [< `Get | `Post ] -> string *)

let parse = function "GET" -> `Get | "POST" -> `Post | s -> `Other s
(* val parse : string -> [> `Get | `Other of string | `Post ] *)

type read_only = [ `Get | `Head ]
type method_ = [ read_only | `Post | `Put ]              (* union by inclusion *)
let is_safe : method_ -> bool = function #read_only -> true | _ -> false
```

| TypeScript | OCaml | Note |
| --- | --- | --- |
| `"GET" \| "POST"` | `` [ `Get \| `Post ] `` | Tags, not strings; `[%string]` ppx or a function maps to text |
| Union widening | Row variable in `[> …]` | Inferred |
| `Exclude<T, U>` | Pattern `#read_only` plus closed rows | No type-level subtraction |
| Number literal types | None | Use GADT indices or abstract types |
| Template literal types | None | — |
| Structural object types | Objects: `< name : string; .. >` | Row-polymorphic methods; rarely used |

Objects **[OCaml 5]** have structural, row-polymorphic types (`let get_name o = o#name` infers `< name : 'a; .. > -> 'a`), classes, and subtyping by coercion `(x :> t)`; they cannot be stack-allocated in OxCaml and are uncommon in Jane Street code.

## Generics, modules, and the absence of type classes

### Parametric polymorphism and the value restriction **[OCaml 5]**

Type variables are generalised at `let` only for syntactic values (the **relaxed value restriction**: covariant positions may be generalised even for applications), so `let r = ref []` gets the weakly polymorphic `'_weak1 list ref`. OxCaml capsule brands show the same thing: a top-level `Capsule.Data.create` has brand `'_weak1`.

### GADTs **[OCaml 5]**

**(sketch)** A typed expression language whose evaluator is total and tag-free:

```ocaml
type _ expr =
  | Int : int -> int expr
  | Bool : bool -> bool expr
  | If : bool expr * 'a expr * 'a expr -> 'a expr
  | Eq : int expr * int expr -> bool expr

let rec eval : type a. a expr -> a = function
  | Int n -> n | Bool b -> b
  | If (c, t, e) -> if eval c then eval t else eval e
  | Eq (a, b) -> eval a = eval b
```

GADTs plus type-level naturals/lists encoded as types give limited indexed types; equality witnesses (`type (_, _) eq = Refl : ('a, 'a) eq`) give casts. This is as close to dependent types as OCaml gets.

### Modules, functors, first-class modules **[OCaml 5]**

**(sketch)**

```ocaml
module type STORE = sig
  type t
  type key
  val get : t -> key -> string option
end

module Cached (S : STORE) : STORE with type key = S.key = struct ... end  (* functor *)

let pick (module S : STORE with type key = string) = ...                  (* first-class module *)
```

Functors are compile-time-checked functions from modules to modules; they are the main abstraction mechanism and the substitute for type classes. Upstream adds:

| Feature | Status |
| --- | --- |
| Module-dependent functions / modular explicits: `val mapM: (module M : Monad) (f : 'a -> 'b M.t) : 'a list -> 'b list M.t` | [OCaml 5.5] (June 2026) |
| Modular implicits (instance resolution for module arguments) | Not merged; long-standing proposal. Modular explicits are its first half |
| Polymorphic parameters `let create (f : 'a. 'a field -> 'a) = …` | [OxCaml · Stable], then [OCaml 5.5] |
| `include functor F` | [OxCaml · Stable] |
| Module strengthening `S with M` | [OxCaml · Stable], for compiler performance |
| `let type t = … in`, `let type Effect.t += Yield in …` | [OCaml 5.5] |
| Instances / parameterised libraries (`-extension instances`) | [OxCaml · Stable], used for library parameterisation (not studied further) |

Type classes are absent; ad-hoc polymorphism is done by passing modules (`Comparable.Make`), by ppx-derived functions (`compare_t`, `sexp_of_t`), or by first-class modules. Jane Street's `Base` relies on functors plus `ppx_deriving`-style generators.

## Kinds and layouts **[OxCaml]**

OxCaml adds kinds to OCaml: `('a : float64)`, `type t : immutable_data`, `type ('a : any) array`. A function polymorphic in `'a : value` cannot be called at `float#`; code generation needs a concrete layout **(real, unboxed types intro)**:

```ocaml
let f (type a : any) (x : a) = x (* rejected by the compiler *)
```

```
Error: This pattern matches values of type a
      but a pattern was expected which matches values of type
        ('a : '_representable_layout_1)
      The layout of a is any, because
        of the annotation on the abstract type declaration for a.
      But the layout of a must be representable, because
        it's the type of a function argument.
```

So **layout polymorphism** is the main gap: workarounds are `any`-kinded module types with `with type` instantiation, `[@layout_poly]` primitives, `ppx_template`, and the Alpha `let poly_` compiled by static evaluation. Full catalogue in [modes.md](modes.md#kinds).

## Dependent and refinement types: none

OCaml has no dependent types (types cannot mention runtime values), no refinement types, no termination checking, and no proof language. The approximations: GADT indices, phantom types, abstract types with smart constructors (`private` types: matchable but not constructible), and capsule **brands** (an existential type variable unique per runtime capsule, the same trick as Ship's path-indexed `self.Node`). Verification lives outside the compiler ([verification.md](verification.md)); OxCaml's Alpha `law_?` declarations are the first in-language property syntax.

## Ownership and linearity in the types

Not in types: in **modes**, a separate layer beside types (`x : t @ unique`). That gives one `string` type usable at every mode, at the price of mode polymorphism. Summary in [memory.md §6](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## Soundness and known holes

| Hole | Layer |
| --- | --- |
| `Obj.magic`, `Obj.repr`/`Obj.obj` | [OCaml 5] escape hatch |
| `Marshal.from_string : string -> int -> 'a` returns any type | [OCaml 5] |
| Polymorphic comparison/hash raise on functional values (and on mixed blocks in OxCaml) at run time | [OCaml 5] / [OxCaml] |
| `external` declarations are trusted (types, `[@@noalloc]`, `[@local_opt]`) | Both |
| Relaxed value restriction + GADTs + variance: OCaml has had soundness bugs in GADT/variance interaction historically; none known open (not audited) | [OCaml 5] |
| First-class modules don't account for portability/contention of extension constructors defined inside them: documented soundness problem | [OxCaml · Stable] mode system |
| Pattern-match-then-free on unique values with aliased fields unsound without Alpha barriers | [OxCaml] uniqueness |
| Calculi proved sound: ICFP 2024 (locality/uniqueness/affinity, paper proof), POPL 2025 (DRF, Rocq/Iris) | Theory, not the compiler |

## Scorecard

| Feature | OCaml 5 | OxCaml adds | Notes |
| --- | --- | --- | --- |
| ADTs, records | Strong | Unboxed records/tuples, `or_null` | Nominal |
| Structural unions | Strong (polymorphic variants) | — | Row-typed tags, no string literals |
| Literal types | None | — | Tags instead |
| Structural records | Objects only | Labelled tuples (now upstream) | No row-typed records |
| Generics | HM + rank-1; rank-n via records/polymorphic params | Polymorphic params | No type classes |
| Modules | Strongest in this set | `include functor`, strengthening | Modular explicits in 5.5 |
| Dependent types | None | — | GADTs only |
| Representation control | Minimal (`[@unboxed]`, `[@@immediate]`) | Layouts, mixed blocks, SIMD | Polymorphism over layouts is Alpha |
| Ownership | None | Modes | — |

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| Row-typed polymorphic variants | Inferred open/closed unions with no declarations | No string/number literal types; error messages with large rows |
| Kinds that carry representation | Generic code knows calling convention | Layout polymorphism is hard (OxCaml still Alpha) |
| Modes beside types | Ownership without new types | Two inference problems; interface annotations |
| Modules as the abstraction unit (functors, modular explicits) | Strong encapsulation, separate compilation | Verbose compared with type classes; implicits still missing |
| Labelled tuples | Records without declarations | Partial patterns need known types |

## Sources

- OxCaml docs (from `jane/doc/extensions/` at `87bed6c`): [labelled tuples](https://oxcaml.org/documentation/miscellaneous-extensions/labeled-tuples/), immutable arrays, comprehensions, polymorphic parameters, include functor, module strengthening, small numbers, type-directed literal disambiguation, SIMD, [unboxed types](https://oxcaml.org/documentation/unboxed-types/intro/), [kinds](https://oxcaml.org/documentation/kinds/intro/), [modes reference](https://oxcaml.org/documentation/modes/reference/) (soundness note).
- `parsing/language_extension.ml` (maturities: comprehensions Beta; include functor, polymorphic parameters, immutable arrays, module strengthening, instances, let mutable Stable).
- OCaml release notes [5.4.0](https://ocaml.org/releases/5.4.0) (labelled tuples, iarray, atomic fields) and [5.5.0](https://ocaml.org/releases/5.5.0) (module-dependent functions, polymorphic parameters, local type definitions).
- OCaml base-language claims (HM, relaxed value restriction, polymorphic variants, objects, GADTs, functors) are from the OCaml manual's language chapters, not re-read in full for this page; examples are sketches.
