# F*: metaprogramming

F* has three metaprogramming layers. The **normalizer** evaluates F* terms at compile time. It computes types, proves facts "by computation", and partially evaluates generic code into first-order code before extraction. **Meta-F\*** writes tactics and code generators as ordinary F* programs in the `Tac` effect, with quotation, term inspection and **splices** that add top-level definitions. **Language extensions** (`#lang-pulse`) plug a whole surface language into the compiler, and their elaborated output can carry a typing derivation. There is almost no *runtime* reflection: types and proofs are erased, and a running program sees neither its source nor its types. This page covers all three, plus derivation, DSLs and a scorecard against the six goals. Back to [overview](overview.md). Type-level rules are on [type-system](type-system.md); trust in tactics is on [verification](verification.md#4-meta-f-tactics-when-smt-is-not-enough).

Snippets are **(real)** when copied or lightly abridged from a cited file (paths relative to the F* repository at tag `v2026.12.20` unless stated), **(sketch)** when written for this page.

---

## 1. Type-level computation

### Types are values computed by ordinary functions

There is no separate type-level language: a total function can return a `Type`, and the normalizer runs it while type checking. **(real, `doc/book/code/Part2.HOAS.fst`; `doc/book/code/ProvableEquality.fst`)**

```fstar
let rec denote_typ (t:typ) : Type =
  match t with
  | Bool -> bool
  | Int -> int
  | Arrow t1 t2 -> (denote_typ t1 -> denote_typ t2)

let conv_int (x : (fun b -> if b then int else bool) true) : int = x + 1   // the type reduces to int
let conv_vec_6 (#a:Type) (v:vec a (factorial 3)) : vec a 6 = v             // factorial runs in the checker
```

With equality reflection ([type system](type-system.md#equality-reflection-makes-checking-undecidable)), a type that is only *provably* equal to another (`vec a n` under `n == m`) also converts, so type-level arithmetic need not reduce syntactically.

### Mapped and derived structural types

F* has no row types and no structural records, so "map over the fields of a record type" is not a language operation. The two available patterns are the ones Lean also uses ([Lean metaprogramming](../lean4/metaprogramming.md#mapped-types-two-ways)). The first describes the schema as data and computes the type (`denote_typ` above). The second generates a new nominal type with a splice (section 3). The `TypeRepr` splice is an example of the second: it derives a sum-of-products **representation type** for an inductive type, plus conversion functions. **(real, `tests/tactics/Test.TypeRepr.fst`)**

```fstar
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

The round-trip law in one direction holds by SMT; the other direction fails on fuel, as the test file notes.

### Literal types

There are no literal types. A singleton is a refinement (`x:string{x = "GET"}`), and the solver decides membership (see [type-system](type-system.md#12-unions-literals-linearity-what-f-does-not-have)).

---

## 2. Compile-time evaluation: the normalizer

The **normalizer** is the evaluator inside the type checker. It applies functions (β), unfolds definitions (δ), matches patterns (ι) and unrolls recursion (ζ). In the editor you can ask it to evaluate an expression. **(real, `doc/book/PoP-in-FStar/book/part1/part1_execution.rst`)**

```
sort ( <= ) [4;3;2;1]  ↓βδιζ  [1; 2; 3; 4] <: Prims.Tot (list int)
```

It is exposed as library markers that the checker interprets. **(real, `ulib/FStar.Pervasives.fsti`)**

```fstar
noextract val normalize_term (#a: Type) (x: a) : Tot a
noextract val norm (s: list norm_step) (#a: Type) (x: a) : Tot a
val assert_norm (p: prop) : Pure unit (requires (normalize p)) (ensures (fun _ -> p))
val norm_spec (s: list norm_step) (#a: Type) (x: a) : Lemma (norm s #a x == x)
let reveal_opaque (s: string) = norm_spec [delta_once [s]]
```

The book uses `assert_norm` as compile-time testing ("`let test = assert_norm (eval_expr ex1 == 1337)`", `Part3.DataTypesALaCarte.fst`) and to model-check a tiny concurrent program by evaluating its interleavings (`Part2.Par.fst`). In November 2026 the normalizer gained native bit-vector normalization (#4743). F* has two normalization engines, a reduction machine and **NBE** (normalization by evaluation, which compiles terms to the host language and reads values back); the book's planned chapter on them is not written yet.

---

## 3. Meta-F\*: tactics and metaprograms in F\*

### The `Tac` effect

Tactics are F* functions in the `Tac` effect: state over an abstract **proof state** (the goals), plus exceptions and divergence. The effect makes them impossible to run from pure code. **(real, part5_meta.rst)**

```
Tactics and metaprograms in F* are really just F* terms, but *in a particular effect*,
namely ``Tac``. ... Internally, ``Tac`` is implemented via a combination of 1) a state monad,
over a ``proofstate``, 2) exceptions and 3) divergence or non-termination.
... Metaprograms cannot be run directly. This is needed to retain the soundness of pure
computations
```

`TAC` is declared as an ordinary `reflectable` user effect over `tac_repr` (`ulib/FStar.Tactics.Effect.fsti`). Since September 2026 the lattice has `NDET ~> TAC`, so total nondeterministic code (for example `FStar.Sealed.unseal`) can run inside tactics.

### Using a tactic on one goal

`assert p by tau` sends one obligation to a tactic and leaves the rest of the verification condition to SMT. This is Meta-F*'s design center: "we will use the SMT for the things it can do well, and mostly write tactics to "preprocess" obligations and make them easier for the solver". **(real, `doc/book/code/Part5.Pow2.fst`)**

```fstar
let pow2_bound_19'' (x:nat{x <= 19}) : Lemma (pow2 x < 1000000) =
  FStar.Math.Lemmas.pow2_le_compat 19 x;
  assert (pow2 19 == 524288) by compute ();    // normalize instead of asking Z3 to unroll pow2 19 times
  assert (pow2 x < 1000000);
  ()
```

The same file records a real failure caused by context pollution: "importing the tactics module bring FStar.Pprint into scope, which depends on FStar.Char, which depends on FStar.UInt. We therefore get some facts about pow2 … that break this example … What we would really want though is a way to scope SMT patterns."

### Quotation, antiquotation, inspection

`` `e `` is a **static quotation**: the syntax of `e` as a value of the abstract type `term`. `` `#t `` splices a term into a quotation (an **antiquotation**). `inspect` peels one layer into a view type, and `pack` builds one. **(real, `doc/book/code/Part5.IsConj.fst`)**

```fstar
let isconj_t0 (t:term) : Tac bool =
  match inspect (maybe_unsquash_term t) with
  | Tv_App l a2 ->
    begin match inspect l with
    | Tv_App h a1 ->
      begin match inspect h with
      | Tv_FVar fv -> term_eq h (`(/\))
      | _ -> false
      end
    | _ -> false
    end
  | _ -> false

let isconj_t (t:term) : Tac bool =
  match term_as_formula t with
  | And _ _ -> true
  | _ -> false
let _ = assert (True /\ True)  by (checkeq (isconj ()) true)     // a unit test for a tactic
```

Static quotes are deliberately limited. "If a function was allowed to inspect the syntax of its argument, it could behave differently on `1+2` and `3`, which is bad, since `1+2 == 3` in F*, and functions are expected to map equal arguments to the same result. So … quotations are *static*" (part5_meta.rst). Dynamic quotation (`quote x` on a run-time value) exists only in `Tac`. `inspect` "*opens* variables when it traverses a binder … This is why `inspect` is effectful", and `inspect_ln` stays locally nameless and pure. Metadata that must not affect logic, such as the base an integer literal was written in, is **sealed**: readable only in `Tac` or `Nd` (CHANGES.md, integer literals, 2026).

### Synthesizing terms and rewriting definitions

| Hook | What it does |
| --- | --- |
| `_ by tau` / `synth_by_tactic tau` | Fill a hole of the expected type with whatever term the tactic builds |
| `assert p by tau` / `with_tactic tau p` | Prove `p` with `tau`; Core records the guard |
| `[@@preprocess_with tau]` | Rewrite a definition's syntax before type checking |
| `[@@postprocess_with tau]` | Replace a checked definition by a provably equal one (goal `E == ?u`) |
| `[@@normalize_for_extraction steps]` | Normalize just before extraction, erasing `@@@erasable` arguments |
| `%splice[names] tau` | Run `tau : Tac decls` and add its declarations to the module |
| `%splice_t[names] tau` | Same, but the tactic also returns typing derivations, so F* does not re-check |

**(real, `ulib/FStar.Tactics.Effect.fsti`)**

```fstar
(* This will run the tactic in order to (try to) produce a term of type
 * t. Note that the type looks dangerous from a logical perspective. It
 * should not lead to any inconsistency, however, as any time this term
 * appears during typechecking, it is forced to be fully applied and the
 * tactic is run. A failure of the tactic is a typechecking failure. *)
val synth_by_tactic : (#t:Type) -> (unit -> Tac unit) -> Tot t
```

Since November 2026 the Core checker rejects "a `synth_by_tactic` left unrun at such a type ("This synthesis by a tactic was not run")", because the declaration above "would otherwise give a value of any type with no obligation" (`doc/ref/core_typechecking.md` §6.9).

### Splices generate declarations

A **splice** runs a metaprogram at compile time and inserts the declarations it returns. **(real, `examples/tactics/MkList.fst`)**

```fstar
let constant_list (name: string) (l: list UInt8.t): Tac decls =
  let len = FStar.List.length l in
  let t = `(FStar.List.llist UInt8.t (`@len)) in
  let fv = pack_fv (cur_module () @ [ name ]) in
  let lb = ({lb_fv=fv; lb_us=[]; lb_typ=t; lb_def = quote l}) in
  let se = pack_sigelt (Sg_Let {isrec=false;lbs=[lb]}) in
  [se]

%splice[] (constant_list "l1" [ 1uy ])
%splice[] (constant_list "l2" [ 1uy; 2uy; 3uy; 99uy ])
```

### Plugins: compiling tactics

An interpreted tactic is slow, so a module of tactics can be extracted (`--codegen Plugin`) and dynamically loaded into the compiler (`--load`). Since December 2026 the default compiler is itself compiled to C by Cherry, and plugins are C shared objects linked "against the compiler's unit" (PRs #4973, #4979, #4988). The book warns that a stale plugin silently keeps old behaviour: "editing its source file may not have any effect … use the F* option `--no_plugins` to run it via the interpreter temporarily" (part5_meta.rst).

### Type classes were a Meta-F\* program

Type-class resolution was "defined mostly by a "user-space" metaprogram", "entirely user-customizable, simply by revising the metaprogram in use" (book, part 3). In November 2026 it moved into the compiler (`FStarC.TypeChecker.TcResolve`, PR #4883) with caching, to fix exponential search through diamonds. `FStar.Tactics.Typeclasses.tcresolve` is kept as a wrapper around the native primitive. The method-generation metaprogram is still a plugin.

---

## 4. Partial evaluation for extraction

F*'s main use of compile-time evaluation is turning generic, higher-order, verified code into first-order code that compiles to C. The Everest retrospective calls this "Higher-order programming with compile-time reduction": "we programmed in a generic higher-order style and relied on the compiler to specialize the code to a closure-free form, enabling it to be compiled to efficient C code by KaRaMeL" (Everest perspectives §2.1.7).

### `inline_for_extraction` and `noextract`

`inline_for_extraction` marks a definition to be inlined and reduced at its use sites before extraction. `noextract` marks one that must never reach the output (proof-only or compile-time-only code). The HKDF example from HACL* shows a specialization combinator. **(real, Everest perspectives, Fig. 3, abridged)**

```fstar
#push-options "--z3rlimit 300"
inline_for_extraction noextract
let mk_expand
  (a:fixed_len_alg)
  (hmac:Hacl.HMAC.compute_st a)        // the HMAC implementation is a parameter
  : expand_st a = λ okm prk prklen info infolen len →
  ...
  push_frame ();
  let text = B.create (tlen +! infolen +! 1ul) (u8 0) in ...
```

Each instantiation, `mk_expand SHA2_256 Hacl.HMAC.compute_sha2_256` and so on, is reduced to a separate first-order C function. The retrospective reports the scale. Noise* proved "all 59 protocol variants in the family, in about 40,000 lines of generic, higher-order Low★ and F★ code. These variants could be specialized further to several hundred implementations, yielding more than 3 million lines of C code, if one were to generate them all." EverParse used partial evaluation "to turn an interpreter for a DSL of parsers into a compiler, a technique known as a Futamura projection".

### Custard: monomorphization as the extractor's job (2026)

Custard, the whole-program extractor that has been F*'s only extraction pipeline since October 2026, moves specialization out of user code. "The main goal is to support type-class monomorphization, so that we can use type classes (e.g. for sorting algorithms) in Pulse while generating performant code" (`doc/ref/custard.md`). Its PR claims it can replace "the ad-hoc specialization in HACL*" and the hand-written per-format top-level definitions of EverParse 3D (PR #4395). Template indices are marked `[@@@monomorphize]` (required since PR #4974). Details of the pipeline are on [runtime](runtime.md#2-custard-one-whole-program-extractor).

| Mechanism | Where specialization is decided | Burden |
| --- | --- | --- |
| `inline_for_extraction` + normalizer (Low*, HACL*) | User marks every combinator; reduction happens in F* | High: code must reduce to KaRaMeL's closure-free subset; failures surface as extraction errors |
| `postprocess_with` / `normalize_for_extraction` | User-written tactic or step list per definition | Medium |
| Custard monomorphization | Extractor, from type-class and `monomorphize` annotations | Low; whole-program, no separate compilation of specialized code |

---

## 5. Derivation

There is no `deriving` keyword. Instances are generated by splices whose metaprograms read the type's definition with `lookup_typ` and `inspect_sigelt`. **(real, `examples/typeclasses/Deriving.fst`, abridged)**

```fstar
let derive_printable (dom : term) : Tac decls =
  let printer, printer_f = mk_printer dom in     // builds `let rec` + match over the constructors
  let inst = mk_printable_instance dom printer_f in
  printer @ inst

noeq
type t1 =
    | A : int -> string -> t1
    | B : t1 -> int -> t1
    | C : t1

%splice[] (derive_printable (`t1))

let _ = assert_norm (to_string (A 5 "hey") == "(Deriving.A 5 \"hey\")")
```

The file's comment explains why names must be supplied by hand in other uses: "desugaring this module occurs entirely before running the metaprograms." The same pattern generates parametricity theorems (`%splice[nat_param; Z_param; S_param] (paramd (`%nat))`, `examples/param/Param.fst`). For OCaml output, the extraction attributes `PpxDerivingShow` and `PpxDerivingYoJson` ask the *OCaml* side to derive printers and JSON codecs (`ulib/FStar.Attributes.fsti`). There is no built-in derivation of decidable equality beyond the automatic `eqtype` check, and no derived codecs with round-trip proofs.

---

## 6. Runtime reflection

| Kind | Status |
| --- | --- |
| Runtime type information | None. Types and proofs are erased; refinements vanish ("the OCaml compiler will not complain if you pass in some function that is not a total order where the F* code expects a total order", part1_execution.rst) |
| Dynamic typing | `FStar.Dyn`: `mkdyn : a -> d:dyn{dyn_has_ty d a}`, `undyn : d:dyn{dyn_has_ty d a} -> Dv a`. Checked by proof, not by a runtime tag in the logic; Cherry represents `dyn` as a fat pointer with run-time type info (PR #4667) |
| Runtime code reflection | None. A compiled program cannot get the `term` of a function; quotation is a compile-time (or `Tac`) operation |
| The compiler as a library | Plugins and `--with_fstarc` extensions link against the compiler's own modules (`FStarC.*`), at compile time only |

**(real, `ulib/FStar.Dyn.fsti`)**

```fstar
val dyn : Type0
val dyn_has_ty (d: dyn) (a: Type u#a) : prop
val mkdyn (#a: Type u#a) (x: a) : d:dyn { dyn_has_ty d a }
val undyn (#a: Type u#a) (d: dyn { dyn_has_ty d a }) : Dv a
```

A 2026 paper, *Misquoted No More* (ICFP 2026), addresses the gap between a shallowly embedded F* program and a deep embedding of its syntax. In its framework SEIO★, a metaprogram generates a typing derivation for the quoted program ("relational quotation"), and a verified syntax generator does the rest, giving a secure-compilation guarantee for extracted IO programs. Details are on [verification](verification.md#7-what-is-not-verified-extraction-and-the-runtime).

---

## 7. DSLs and language extensions

### Shallow embeddings

Most F* DSLs are libraries that elaborate into F* terms: Low* (a C subset), Vale (assembly), EverParse (parser combinators), Steel, and the monadic DSLs in the book. Their effects, indices and preconditions are ordinary F* types, and metaprogramming specializes them before extraction.

### Language extensions with their own parser and checker

`#lang-<name>` hands the rest of a file to a parser registered by a plugin. Pulse is the main user (`#lang-pulse`). The test suite contains a toy language. **(real, `tests/extension-lang/TinyPlugin.fst`)**

```fstar
(* This is a tiny toy language extension for F*.
  It's deliberately different from F* syntax ...
    DECL ::=
      | "module:" QID
      | "let:" ID ":" EXPR
  It is extracted with --codegen Plugin, so it is a plugin of whichever kind
  the compiler loads: OCaml, or Cherry C. *)
let parse_let (contents: string) (r: Range.t) : ML (either FPAU.error_message (list FPA.decl)) = ...
```

### Typed splices: a DSL checker that proves its own output well-typed

`ulib/experimental/FStar.Reflection.Typing.fsti` (1,252 lines) specifies part of F*'s typing judgment inside F*. A DSL checker can then return elaborated F* declarations *together with* a typing derivation, and F* adds them without re-checking. **(real, `ulib/experimental/FStar.Reflection.Typing.fsti`; `examples/dsls/README.txt`)**

```fstar
// If checked is true, this sigelt is properly typed for the environment
// If not, we don't know and let F* re-typecheck the sigelt.
let sigelt_for (g:env) (t:option R.typ) =
  tup:(bool & sigelt & option blob) {
    let (checked, se, _) = tup in
    checked ==> (nonempty (sigelt_typing g se) /\ sigelt_has_type se t)
  }
type dsl_tac_t =
  gt:(fstar_top_env & option R.typ) ->
  Tac (dsl_tac_result_t (fst gt) (snd gt))
```

```
The typecheckers implement custom typing rules and elaborate the programs and typing
derivations in the DSL to F* syntax and an F* typing judgment, establishing well-typedness
of the elaborated programs in the F* type system. ... These definitions are not
re-typechecked, since they are accompanied with a typing proof.
```

Pulse uses this route: its checker is a plugin of type `dsl_tac_t`. Core trusts splices that claim `checked = true`, and "This rests on the type of the splice tactic, `dsl_tac_t`, which Core checks" (`core_typechecking.md` §5). The examples (`examples/dsls/stlc`, `bool_refinement`) show small typed languages checked this way, and the README notes the specification "only covers parts of Tot fragments of F*".

---

## 8. Limits, soundness and cost

| Concern | Situation |
| --- | --- |
| Tactic soundness | "Core trusts nothing a tactic produces": proof goals are recorded as `with_tactic tau p` guards, and other synthesized terms are re-checked (`core_typechecking.md` §6.9). The `--compat_pre_core` escape that let tactics skip this was removed in 2026 as "unsound" |
| Proof-state visibility | "Meta-F* does not yet allow a fully interactive style of proof, and hence we need to re-check the entire proof after every edit" (part5_meta.rst) |
| Maturity | The book's Meta-F* part is "still heavily under construction"; the intro says F*'s "tactic and metaprogramming engines are less mature than other systems where tactics are the primary way of conducting proofs" |
| Context pollution | Opening a tactics module can bring SMT patterns into scope that change unrelated proofs (Pow2 example) |
| Reflection API churn | 2026 changed `vconst` (machine integers, sealed bases), `comp_view` and binder qualifiers (`Q_TcArg`); V1 reflection was removed in the fstar2 merge |
| Extraction coupling | Specialization succeeds or fails at extraction time; Custard reports lost representations as numbered errors (for example error 368) |

---

## 9. Scorecard against the six goals

| Goal | F* | Why |
| --- | --- | --- |
| Dependent types | **Strong** | Full dependent types, types computed by total functions, extensional conversion through SMT ([type-system](type-system.md#3-dependent-types-and-equality-reflection)) |
| Mapped types | **Weak** | No rows or structural records; data-encoded schemas or splices that generate nominal types (`TypeRepr`) |
| Runtime type reflection | **None** | Types erased; `FStar.Dyn` has a proof-level tag only |
| Runtime code reflection | **None** (compile time: **Strong**) | `term`, `inspect`/`pack`, splices and typed splices at compile time; nothing at run time |
| Literal types | **Weak** | Singleton refinements (`x:string{x = "GET"}`) decided by SMT; no literal type syntax or inference |
| Derived structural types | **Partial** | Instances and representation types via splices; no `deriving`; no laws generated automatically except where a splice proves them |

## 10. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Tactics as a user effect (`Tac`) in the same language | One language for programs, proofs and generators; tactics can be verified, extracted, and compiled to native plugins | An interpreter or plugin pipeline in the compiler; stale-plugin hazards |
| SMT by default, tactics for the brittle obligations | Most code needs no proof script; tactics target hard spots | Two proof styles to learn; interaction is "re-check the whole proof" |
| Typed splices returning derivations (`dsl_tac_t`) | A DSL with its own checker can emit trusted-by-proof F* terms (Pulse) | Requires a typing judgment specified inside the language; partial coverage |
| Language extensions via `#lang-` plugins | Whole surface languages (Pulse) live in the same project and build | Plugin ABI tied to compiler internals |
| Partial evaluation for extraction (`inline_for_extraction`, normalizer) | Generic verified code becomes first-order C with zero abstraction cost | Users manage what must reduce; error-prone at scale |
| Whole-program monomorphization in the extractor (Custard) | Type classes and generics in low-level code at C speed | No separate compilation of specialized code; whole-program builds |
| Static-only quotation | Keeps functions extensional (`1+2` and `3` indistinguishable) | No runtime code reflection; closures cannot carry their syntax |

## Sources

- F* repository, tag `v2026.12.20` (https://github.com/FStarLang/FStar):
  - `ulib/FStar.Pervasives.fsti` (norm API, `normalize_for_extraction`), `ulib/FStar.Tactics.Effect.fsti` (`TAC`, `synth_by_tactic`, pre/postprocess), `ulib/FStar.Tactics.TypeRepr.fsti`, `ulib/FStar.Dyn.fsti`, `ulib/FStar.Attributes.fsti`, `ulib/FStar.Tactics.Typeclasses.fsti`, `ulib/experimental/FStar.Reflection.Typing.fsti` (`dsl_tac_t`, lines 1160–1203)
  - `examples/tactics/MkList.fst`, `examples/typeclasses/Deriving.fst`, `examples/param/Param.fst`, `examples/native_tactics/Splice.fst`, `examples/dsls/README.txt` and `examples/dsls/stlc/STLC.Core.fst`, `tests/tactics/Test.TypeRepr.fst`, `tests/extension-lang/TinyPlugin.fst`
  - `doc/ref/core_typechecking.md` §5, §6.9; `doc/ref/custard.md` (intro); `CHANGES.md` (Tactics & Reflection, Custard)
- *Proof-Oriented Programming in F\**: part 5 (`part5.rst`, `part5_meta.rst`) and code `Part5.Pow2.fst`, `Part5.IsConj.fst`, `Part5.Mapply.fst`; part 3 (type classes); part 1 (execution); part 2 (`Part2.HOAS.fst`, `ProvableEquality.fst`): https://fstar-lang.org/tutorial/
- GitHub PRs: #4395 (Custard), #4667 (Cherry, `dyn` RTTI), #4743 (native BV normalization), #4883 (native type-class resolution), #4973/#4979/#4988 (Cherry plugins, Cherry-built compiler), #4974 (`[@@@monomorphize]`)
- Ahman et al., *Project Everest: Perspectives…*, TOPLAS 2026 (https://project-everest.github.io/assets/everest-perspectives-2025.pdf), §2.1.7 (metaprogramming, Noise*, Futamura projection) and Fig. 3
- Martínez et al., *Meta-F\*: Proof Automation with SMT, Tactics, and Metaprograms*, ESOP 2019: https://arxiv.org/abs/1803.06547 (abstract)
- Andrici et al., *Misquoted No More: Securely Extracting F\* Programs with IO*, ICFP 2026: https://arxiv.org/abs/2602.19973 (abstract and summary via search)
