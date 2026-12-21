# OxCaml: metaprogramming

Back to [overview](overview.md). OCaml's metaprogramming is mostly **ppx**: preprocessors that rewrite the untyped syntax tree before type checking, used for deriving (`[@@deriving sexp, compare]`), embedded syntax (`[%sql …]`), and, in OxCaml, **`ppx_template`**, which simulates mode and kind polymorphism by generating one copy of a definition per mode or layout. There is no type-level computation beyond GADTs and functors, no runtime type reflection (types are erased; `Obj` sees only words and tags; `typerep` is a derived value), and no macro system in upstream OCaml. OxCaml adds one thing no other ML has shipped: **runtime metaprogramming** **[OxCaml · Beta]**, typed quotations `<[ e ]>` of type `<[t]> expr` with splices `$e`, which can be printed, inspected, and compiled and run in-process with the OxCaml compiler as a library (`Eval.eval`). Its static cousins are research: BER MetaOCaml (runtime staging, N153 for OCaml 5.3) and MacoCaml (compile-time macros, ICFP 2023).

## 1. Type-level computation

There is none in the Lean/TypeScript sense: no type-level functions, no conditional or mapped types. What exists **[OCaml 5]**:

| Mechanism | What it computes | Example |
| --- | --- | --- |
| Functors | Modules (types + values) from modules | `Comparable.Make (T)` produces `Map`, `Set`, comparison functions |
| `with type` / destructive substitution | Signature refinement | `S with type t := int` |
| GADTs | Type equalities by matching | `eval : type a. a expr -> a` |
| Polymorphic variant rows | Union / inclusion of tag sets | `` [ read_only \| `Post ] `` |
| Module strengthening `S with M` | Type identity propagation | [OxCaml · Stable] |
| Kind with-bounds | Mode crossing of containers from elements | `'a list : immutable_data with 'a` [OxCaml] |
| Static evaluation ("slambda") | Specialise layout-polymorphic code at compile time | `let poly_ id x = x` [OxCaml · Alpha] |

## 2. Derived structural types

Deriving is by ppx, from the declaration's syntax **(sketch, `ppx_sexp_conv`/`ppx_compare`/`ppx_fields_conv` style)**:

```ocaml
type bucket = { name : string; versioning : bool }
[@@deriving sexp, compare, fields]
(* generates: sexp_of_bucket, bucket_of_sexp, compare_bucket,
   Fields.names, Fields.fold, name, versioning, ... *)
```

| Need | Tool | Gives |
| --- | --- | --- |
| Serialisation | `ppx_sexp_conv`, `ppx_yojson_conv`, `ppx_bin_prot` | Functions per type |
| Equality / order / hash | `ppx_compare`, `ppx_hash` | Functions, replacing polymorphic compare |
| Field accessors / first-class fields | `ppx_fields_conv`, `ppx_typed_fields` | `'a field` GADT indexed by field type (the polymorphic-parameters page's example) |
| Variant metadata | `ppx_variants_conv` | Constructor lists, folds |
| Runtime type witness | `ppx_typerep_conv` | A `'a Typerep.t` value describing the type's structure |

Derivers see syntax only, not types: a ppx cannot ask "what is the type of this field's alias?" OxCaml's unboxed types page warns: "using `deriving` with types that involve unboxed numbers will lead to inscrutable type errors". A *new type* derived from an old one (TypeScript's `Partial<T>`) needs a ppx that emits a second declaration; there is no in-language way.

## 3. Templates: `ppx_template` **[OxCaml ecosystem]**

### Templates (ppx_template)

OxCaml's answer to missing mode and kind polymorphism: "Much like templates in C++, this allows us to define the function once, polymorphic over some mode variable, while the compiler will instantiate the template for each value of the variable" **(real, templates intro)**:

```ocaml
let%template[@mode m = (global, local)] id
  : 'a. 'a @ m -> 'a @ m
  =
  fun x -> x
;;
(* yields:
let id : 'a. 'a @ global -> 'a @ global = fun x -> x
and id__local : 'a. 'a @ local -> 'a @ local = fun x -> x *)

let%template[@kind k = (value, value & value)] id
  : ('a : k). 'a -> 'a
  = fun x -> x

module%template.portable F (_ : I) : O            (* nonportable and portable functor copies *)
```

| Axis | Attribute | Instantiated by |
| --- | --- | --- |
| Mode | `[@mode m = (global, local)]` | `id [@mode local]` |
| Kind | `[@kind k = (bits32, bits64, value)]` | `id [@kind bits64]` |
| Modality | `[@modality p = (nonportable, portable)]` | — |
| Alloc | `[@alloc a = (heap, stack)]`, with `[@exclave_if_stack a]` | Ad-hoc behaviour per allocation mode |

"Unlike C++, we have no SFINAE; all instances of a given polymorphic declaration or definition are generated eagerly." Each axis is "designed around some future compiler feature that will enable first-class support", i.e. a stopgap. It is code duplication by syntax rewriting, so a template error is reported on the generated copy.

## 4. Runtime metaprogramming: quotes and splices

**[OxCaml · Beta]** Enabled with `-extension runtime_metaprogramming` (maturity Beta in `language_extension.ml`) and `#syntax quotations on`. A quotation is typed code, a splice inserts code into code, and `Eval.eval` compiles and runs it **(real, `testsuite/tests/quotation/eval/eval_test.ml`)**:

```ocaml
#syntax quotations on

let test_complex_return_type =
  let compiled : int -> int list =
    Eval.eval <[ fun x -> [ x ; x + 1 ] ]>
  in
  let output = compiled 42 in
  ...
```

Staged `power` **(real, Jane Street blog, 2026-11-06)**:

```ocaml
# let rec power_expr n xq =
    if n = 0 then <[1]>
    else <[$xq * $(power_expr (n - 1) xq)]>;;
val power_expr : int -> <[int]> expr -> <[int]> expr @ once = <fun>

# <[ fun x -> $(power_expr 5 <[x]>) ]>;;
- : <[int -> int]> expr =
<[fun x -> Base.( * ) x (Base.( * ) x (Base.( * ) x (Base.( * ) x (Base.( * ) x 1))))]>
```

Types are quoted too, and quote/splice cancel in the type checker **(real, `typing/quotes_splices/cancellation.ml`)**:

```ocaml
let _ : <[$unit]> = ()                                   (* <[$A]> = A *)
let _ : <[ <[$('a)]> -> $(<['a]>) ]> expr = <[ fun (x : 'a) -> (x : 'a) ]>
(* - : <[$('a) -> $('a)]> expr = <[fun (x : 'a) -> (x : 'a)]> *)
```

| Property | Evidence |
| --- | --- |
| Typed: a quote's type is checked when the metaprogram is compiled | Tests; the blog's `<[int]> expr` |
| Modes apply to quotes: a quote of a computation is `once` | *"Error: This value is "once" because it is the quote of a computation."* (`typing/moding.ml`) |
| Hygiene and global references are resolved: printed quotes show `Stdlib.Format.printf`, `Base.( * )` | `inspection/miscs.reference` |
| Code is data you can print | `<[2 + 3]>` prints as `<[Base.( + ) 2 3]>` |
| Compilation at run time, native only, through the compiler as a library | Tests are `native;`; blog: "generate, compile, and evaluate OxCaml code at runtime by using the OxCaml compiler as a library" |
| A quote can type-check and still fail to compile at eval time | `test_late_compilation_error` |
| Pattern-matching on quoted code (analysis) | Not documented; `typing/inspection` tests print and evaluate, they do not destructure (**unverified** whether an inspection API exists) |
| Maturity | Beta; "only very recently added to the language"; first real internal user summer 2026, who "discovered some bugs" |

Performance: the SPMD DSL that emits OxCaml through quotes reached "within 1.4x of C for every kernel" with vectorisation (preliminary), and "did not allocate on the heap".

### Relatives

| System | Stage | Status |
| --- | --- | --- |
| BER MetaOCaml (`.< e >.`, `.~e`, `'a code`, `Runcode.run`) | Run-time staging via bytecode/native compile | N153 for OCaml 5.3 (May 2025); "Fail Faster" (OOPSLA 2026) notes MetaOCaml "cannot be used with Jane Street's compiler branch" |
| MacoCaml (Xie, White, et al., ICFP 2023): `<< >>` quotes, `$` splices, phase-separated macros | Compile time | Research prototype; follow-ups on functors (ICFP 2024) and scope checks (2026) |
| OxCaml runtime metaprogramming: `<[ ]>`, `$` | Run time | Beta, in the compiler |

OxCaml's splice operator matches MacoCaml's; Leo White co-authored MacoCaml. Whether OxCaml will gain compile-time macros is not stated in anything read.

## 5. Compile-time execution

There is none in the language: no `comptime`, no constant evaluation exposed to users. Flambda 2 performs aggressive inlining and specialisation, and `[@zero_alloc]` checks after it, but neither is programmable. The closest are ppx (arbitrary OCaml run at build time over syntax), the Alpha `static` mode for layout polymorphism, and runtime metaprogramming run at program start (the Flex Model blog post: compile "an entire plan into a single straight-line function compiled at startup").

## 6. Runtime type and code reflection

| Question | Answer |
| --- | --- |
| Are types available at run time? | No. Types and modes are erased; layouts drive code generation then vanish |
| What does the runtime know? | Block tag and size (`Obj.tag`, `Obj.size`); whether a word is an immediate; mixed-block scannable prefix |
| Derived runtime types | `Typerep.t` (from `ppx_typerep_conv`), sexp grammars (`ppx_sexp_conv` with grammar support), first-class field GADTs |
| Code reflection | Upstream: none (closures are opaque code pointers). OxCaml: quotes are inspectable, printable code values, but only code written inside `<[ ]>` |
| Closure serialisation | `Marshal` with `Closures`: code position + captured values, same binary only ([runtime.md](runtime.md#marshalling-values-and-closures)) |

## 7. DSL support

| Technique | Example |
| --- | --- |
| GADT-typed embedded languages | `_ expr` with a tag-free `eval`; the SPMD DSL's front end is "GADT DAG" |
| ppx syntax extensions | `[%sql …]`, `let%bind`, `[%message …]`, `match%optional` |
| Binding operators (`let*`, `let+`) | Monadic DSLs (Lwt, Async) without ppx |
| Functors | Generate whole APIs (`Comparable.Make`) |
| Runtime metaprogramming | Emit OxCaml from a DSL and JIT it (Jane Street SPMD) |
| js_of_ocaml `Js` / Brr, Melange JSX (`reason-react`) | Typed DOM bindings |

## 8. What crosses to JavaScript

js_of_ocaml compiles bytecode, so everything the bytecode compiler accepts crosses, including GADTs, functors, effects (via CPS) and OxCaml modes (erased); `Marshal` output with floats differs from native. Melange compiles from the Lambda IR to readable JS modules, has its own `[@mel.*]` attributes, and disabled effect handlers ("Turn off Effect Handlers for the time being", per its v2 docs; 2026 status unverified). OxCaml-specific patched js_of_ocaml/wasm_of_ocaml packages exist in its opam repository. ppx output crosses everywhere; runtime metaprogramming (needs the native compiler at run time) does not.

## Scorecard

| Goal | OCaml 5 | OxCaml | Why |
| --- | --- | --- | --- |
| Dependent types | **None** | **None** | GADTs and brands only |
| Mapped types | **None** | **None** | ppx can emit a second declaration from syntax; no type-level map |
| Runtime type reflection | **None to Partial** | same | `typerep` / sexp grammars are derived values; `Obj` sees tags only |
| Runtime code reflection | **None** | **Partial** | Typed quotations are printable, compilable code values (Beta); closures stay opaque |
| Literal types | **Partial** | same | Polymorphic variant tags; no string/number literal types |
| Derived structural types | **Partial** | same | ppx derivers (functions, sometimes types) from syntax; templates duplicate per mode/kind |

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| Typed quotes with splices, evaluated by the compiler-as-library (OxCaml) | Code as data with types; JIT specialisation from runtime data; deploy-time code generation | Needs the compiler at run time; native only; late compile errors possible |
| Templates as a polymorphism stopgap | Ships mode/kind polymorphism years before the type system has it | Code size, mangled names, errors on generated code |
| Syntax-only derivers (ppx) | Simple, fast, any build tool | No type information; fragile with new layouts |
| Brands for value identity (capsules) | Path-dependent-like safety with plain polymorphism | Existential packing, weak types at top level |

## Sources

- OxCaml docs: [templates](https://oxcaml.org/documentation/templates/intro/) intro, reference (axes, mangling), example; unboxed types intro (deriving caveat); [polymorphic parameters](https://oxcaml.org/documentation/miscellaneous-extensions/polymorphic-parameters/) (`ppx_typed_fields`).
- OxCaml source at `87bed6c`: `parsing/language_extension.ml` (`Runtime_metaprogramming` Beta, `Layout_poly`), `typing/typecore.ml` (`Pexp_quote` gating), tests `testsuite/tests/quotation/{eval,typing}/` (quotes, splices, cancellation, moding errors, printed output).
- Jane Street blog, ["Writing a DSL for high performance parallel programming in OxCaml"](https://blog.janestreet.com/writing-a-dsl-for-high-performance-parallel-programming-in-oxcaml/) (2026-11-06) and ["Flex Model"](https://blog.janestreet.com/flex-model-an-event-driven-feature-engineering-system/) (search snippet only).
- [BER MetaOCaml](https://okmij.org/ftp/ML/MetaOCaml.html) (N153, OCaml 5.3); [MacoCaml paper](https://www.cl.cam.ac.uk/~jdy22/papers/macocaml-staging-composable-and-compilable-macros.pdf); ["Staged Compilation with Module Functors"](https://dl.acm.org/doi/10.1145/3674649); ["Handling Scope Checks"](https://arxiv.org/abs/2601.18793); ["Fail Faster"](https://arxiv.org/abs/2503.19797) (MetaOCaml incompatibility with Jane Street's branch). Search-result summaries; papers not read in full.
- js_of_ocaml `README.md` and `manual/effects.mld` (2026-12-19); Melange docs via search (effects disabled in v2).
- ppx deriver behaviour from the libraries' public documentation (not re-read; examples are sketches).
