# OxCaml (with OCaml 5): assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | Jane Street's extended OCaml: OCaml 5 plus modes (stack allocation, uniqueness, data-race freedom, effects tracking), kinds and unboxed layouts, SIMD, templates, runtime metaprogramming, and the Flambda 2 optimiser |
| Version read | Repository `oxcaml/oxcaml` `main` at `87bed6c` (2026-12-19, `VERSION` = `5.4.0+ox`); latest release `5.4.0-ox9` (November 2026); website install still says `5.2.0+ox`. Upstream OCaml 5.5.2 (2026-10-23) |
| Who | Jane Street's OCaml Language team (Leo White, Stephen Dolan, Richard Eisenberg, Chris Casinghino and others), with Edinburgh (Lindley, Lorenzen), MPI-SWS (Dreyer's group), Inria (Pottier), Tarides; OCaml 5 itself from OCaml Labs/Tarides, IIT Madras (Sivaramakrishnan), Inria |
| Licence | LGPL-2.1 with linking exception (inherited); new files MIT |
| Related | [design](../../design.md), [memory-concepts §10](../../memory-concepts.md#10-modes-on-a-gc-oxcaml), [Ship](../ship/overview.md) (whose modes derive from OxCaml) |

OxCaml calls itself "a fast-moving set of extensions to the OCaml programming language… both Jane Street's production compiler, as well as a laboratory for experiments". It keeps everything OCaml 5 has (a tracing GC, effect handlers, domains for parallelism) and adds a second layer of static information beside types, **modes**, that lets the same garbage-collected language stack-allocate, reject data races, track sole ownership, and prove functions allocation-free, all opt-in and inferred inside a file. It is the most production-tested answer in this research set to "how much can a GC language avoid its GC".

Every page tags facts **[OCaml 5]** (upstream) or **[OxCaml · Stable / Beta / Alpha]**, and labels snippets **(real)** or **(sketch)**. Nothing was compiled or run.

## Status as of 2026-12-20

| Item | State | Evidence |
| --- | --- | --- |
| Open source | Since June 2025 (Lobsters thread 2025-06-13) | Search results |
| Base | OCaml 5.4 "plus some patches from later upstream revisions, mainly in the runtime" | Repository README |
| Releases | `5.2.0+ox` (website), `5.4.0-ox9` (around 2026-11-05), `ocaml-variants.5.4.0+ox` merged into the opam repository 2026-12-08 | get-oxcaml page; ox9 notes; opam repository |
| Platforms | x86-64 and ARM64 Linux, ARM64 macOS; glibc only; no Windows; SIMD x86 only | README, get-oxcaml |
| Stability promise | "OxCaml makes no promises of stability or backwards compatibility for its extensions", but "all valid OCaml programs are also valid OxCaml programs" | oxcaml.org |
| Upstreaming | "Our hope is that these extensions can over time be contributed to upstream OCaml"; already upstream: labelled tuples, immutable arrays (5.4), polymorphic parameters (5.5) | oxcaml.org; OCaml release notes |
| Upstream OCaml | 5.5.0 (2026-06-19) added module-dependent functions (modular explicits), polymorphic parameters, relocatable compiler; no typed effects, no modes | OCaml release notes |

### Stability classification

OxCaml's compiler assigns each extension a maturity: **Stable**, **Beta** or **Alpha** (Alpha is what other projects call experimental); `-extension-universe {no_extensions,upstream_compatible,stable,beta,alpha}` caps what a library may use, and all Stable extensions are on by default. The website itself does not classify features. From `parsing/language_extension.ml` at `87bed6c`:

| Feature | Maturity | Upstream? |
| --- | --- | --- |
| Modes: locality, uniqueness (analysis), linearity, portability, contention, forkable, yielding, statefulness, visibility | Stable | No |
| Stack allocation (`stack_`, `exclave_`, `@ local`) | Stable | No |
| Uniqueness for destruction (barriers making free-after-match sound) | Alpha | No |
| Overwriting (`overwrite_`, in-place reuse) | Alpha; type-checks, **not compiled** ("Overwrite not implemented") | No |
| `borrow_` | Not gated on `main` (not in ox9 notes) | No |
| Mode polymorphism (variables) | Alpha | No |
| Layouts (unboxed numbers, products, mixed blocks, `or_null`, block indices) | Stable (layout variables Alpha) | No |
| Layout polymorphism (`let poly_`, `static` mode) | Alpha | No |
| SIMD 128/256 | Stable; AVX-512 types Beta | No |
| Small numbers (`float32`, `int8`, `int16`) | Stable, some Beta | No |
| Comprehensions | Beta | No |
| Runtime metaprogramming (quotes `<[ ]>`, splices, `Eval`) | Beta | No |
| Laws (`law_?`) | Alpha; "Laws are not supported yet" | No |
| Include functor, module strengthening, let mutable, instances, type-directed literals | Stable | No |
| Polymorphic parameters | Stable | Yes (5.5) |
| Immutable arrays, labelled tuples | Stable (no flag needed) | Yes (5.4) |
| `[@zero_alloc]` check | Attribute, on by default | No |
| `Effect.Safe` / `Handler.t`, preemption, `Dynamic` | Stdlib APIs (no maturity flag); preemption described as experimental | No |
| Experimental LLVM backend (`-llvm-backend`) | "experimental", needs a custom clang | No |

## One representative program

Data-parallel averaging over a tree with fork/join, from the parallelism tutorial **(real, abridged)**:

```ocaml
module Tree = struct
  type 'a t =
    | Leaf of 'a
    | Node of 'a t * 'a t
end

let average_par (par : Parallel.t) tree =
  let rec total par tree : total:float * count:int =
    match tree with
    | Tree.Leaf x -> ~total:(Thing.price x), ~count:1
    | Tree.Node (l, r) ->
      let #( (~total:total_l, ~count:count_l),
             (~total:total_r, ~count:count_r) ) =
        Parallel.fork_join2 par
          (fun par -> total par l)            (* tasks must be portable *)
          (fun par -> total par r)
      in
      ( ~total:(total_l +. total_r),
        ~count:(count_l + count_r) )
  in
  let ~total, ~count = total par tree in
  total /. (count |> Float.of_int)

(* thing.mli: the price accessor must promise it is race-free *)
val price : t @ contended -> float @@ portable
```

Labelled tuples (`~total:`), an unboxed tuple of results (`#( … )`), and two modes: `portable` (the function may run on another domain) and `contended` (the argument may be shared, so its mutable fields are off limits). Leave the `.mli` annotation out and the compiler says *"The value Thing.price is nonportable, so cannot be used inside a function that is portable."*

## Core ideas

### 1. Modes: a second layer beside types

Types say what a value is; modes say how it may be used: may it escape (locality), is it the only reference (uniqueness), may it run twice (linearity), may it cross threads (portability), may others write it (contention), may it yield to an outer handler (yielding). Inferred inside a file, written in interfaces, erased at run time. → [modes.md](modes.md), [memory.md](memory.md#6-linearity-affinity-uniqueness-in-the-types)

```ocaml
val uses_callback : f:(int Foo.Table.t @ local -> 'a) -> 'a     (* f cannot keep the table *)
```

### 2. Stack allocation through regions

Local values live on a per-fiber stack and die when their region ends; `exclave_` returns them into the caller's region. → [memory.md](memory.md#regions-oxcaml--stable)

```ocaml
let make () = exclave_ ref 0
```

### 3. Data-race freedom by typing

Portability + contention + capsules (branded mutable state reachable through unique keys or mutexes), proved sound in Rocq/Iris (POPL 2025). → [memory.md](memory.md#11-concurrency)

### 4. Kinds carry representation

`float#`, `#( … )`, mixed blocks, `or_null`, packed arrays; kinds also say which modes a type ignores (`immutable_data`). → [type-system.md](type-system.md#kinds-and-layouts-oxcaml)

### 5. A checked "no GC here"

`[@zero_alloc]` proves after optimisation that a function never allocates on the heap. → [memory.md](memory.md#zero_alloc-a-checked-never-touches-the-gc-oxcaml--stable)

### 6. One-shot effect handlers on fibers, now with capability tokens

OCaml 5's untyped handlers (fibers start at 16 words, ns-scale switches); OxCaml's `Effect.Safe.perform : Handler.t @ local -> 'a t -> 'a`. → [effects.md](effects.md)

### 7. Typed runtime code generation

`<[ fun x -> $(power_expr 5 <[x]>) ]> : <[int -> int]> expr`, compiled in-process by the compiler as a library. → [metaprogramming.md](metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices)

### 8. Native and JavaScript from one compiler front end

Bytecode feeds js_of_ocaml (CPS or double translation for effects) and wasm_of_ocaml (JSPI, CPS, or Wasm stack switching). → [runtime.md](runtime.md#javascript-and-wasm)

## What to take, what to leave (options)

| Idea | Could be taken because | Cost / reason to leave |
| --- | --- | --- |
| Modes on uses, legacy defaults, inference within a unit | Ownership-like guarantees with zero burden on code that doesn't need them | Mode polymorphism still Alpha after years; interfaces must annotate; code duplicated via `ppx_template` |
| Past/future axes (uniqueness vs linearity; contention vs portability) | A principled account of closures capturing unique or mutable state | Nine axes, diamond lattices, implications: a lot to learn |
| Regions + `exclave_` | Stack allocation of results without copying | Tail-call restrictions; a second stack per fiber |
| Static DRF with capsules | Shared mutable state stays possible, unlike Ship's immutable-only sharing | Branded types and an annotated stdlib (`Base`/`Core` made portable) |
| `[@zero_alloc]` | A cheap, compiler-checked allocation property per function | Optimisation-dependent; indirect calls count as allocating |
| Uniqueness for in-place reuse | The motivating feature of ICFP 2024 | Still unimplemented in codegen (Dec 2026): a cautionary data point on how hard it is over a GC |
| Representation in kinds | Unboxed generic code without monomorphisation everywhere | Layout polymorphism unsolved (Alpha static evaluation) |
| One-shot continuations | Cheap, compatible with regions | No backtracking/multi-shot search handlers |
| Typed quotations + JIT | Deploy-time or run-time specialisation with types | Needs the compiler at run time; native only |
| Bytecode as the JS bridge | Every feature reaches JS | Non-idiomatic output; 32-bit ints |
| No dependent types, untyped effects | — | Leave: the new language's core goals are elsewhere |

## Questions it raises

- If the new language keeps a GC on JS but not on native, could OxCaml-style modes be the *only* memory mechanism on native (local + unique + `once`, with no GC fallback), and what would be lost: OxCaml always falls back to the heap when an allocation escapes.
- Uniqueness in OxCaml took the "type system first, reuse later" route and reuse is still missing; Koka/Lean took "RC first, uniqueness invisible". Which order is safer for a verified language?
- The `Handler.t @ local` token tracks "inside some handler" with zero runtime cost. Would a token per *effect* (or per Layer service) give capability-safe effects that also drive selective CPS on JS?
- Capsule brands are path-dependent identity without dependent types. With real dependent types, are brands still needed?
- OxCaml's quotations JIT through the compiler-as-library. For three stages (compile / deploy / run), could typed quotes be the representation of "code shipped to deploy time", with `Marshal`-style closures avoided?
- OxCaml proves its calculi, not its compiler, and documents the gaps. Is that acceptable for a language whose selling point is verification?

## Pages

- [assessment.md](assessment.md): this page
- [modes.md](modes.md): every mode axis, implications, modalities, kinds, polymorphism status, error messages, and the precise differences from Ship (extra page)
- [memory.md](memory.md): GC, value representation, layouts, regions, uniqueness, closures, concurrency, `[@zero_alloc]`, six Rosetta tasks
- [type-system.md](type-system.md): ML core, polymorphic variants and objects, GADTs, modules, kinds and layouts, labelled tuples, soundness
- [effects.md](effects.md): OCaml 5 handlers and fibers, OxCaml's safe handlers, `yielding`, preemption, typed-effects research, exceptions, Lwt/Async/Eio
- [metaprogramming.md](metaprogramming.md): ppx, deriving, `ppx_template`, runtime metaprogramming, MetaOCaml/MacoCaml, reflection, scorecard
- [runtime.md](runtime.md): pipeline, Flambda 2, LLVM backend, bytecode, js_of_ocaml/wasm_of_ocaml/Melange, FFI, marshalling, performance
- [verification.md](verification.md): Gospel/Ortac/Cameleer, CFML, Iris, extraction, proofs of the mode system, `law_?`
- [tooling.md](tooling.md): opam, dune, merlin/LSP, the OxCaml opam repository, extension universes, AGENTS.md

## Sources

Read in full (OxCaml documentation is the `jane/doc/extensions/` directory of the compiler repository, "the source code for the OxCaml website"), from a shallow sparse clone of [oxcaml/oxcaml](https://github.com/oxcaml/oxcaml) at `87bed6c` (2026-12-19):

- Tutorials: parallelism parts 1 and 2. Stack allocation: intro, reference, pitfalls. Unboxed types: intro, or_null, block indices, C ABI. Parallelism: intro, capsules. Modes: intro, reference, syntax. Kinds: intro, syntax (first ~330 lines in full, headings of the rest), non-modal bounds, kinds of types and declarations (headings). Uniqueness: intro, reference, pitfalls, borrowing. Comprehensions intro, SIMD intro, templates intro and reference (axes, mangling), templates example (headings), and all miscellaneous pages (custom error messages, immutable arrays, include functor, labelled tuples, let mutable, module strengthening, polymorphic parameters, probes, small numbers, type-directed literals, zero_alloc).
- Skimmed, not read in full: `jane/doc/proposals/` (unboxed types RFC, kind inference, data-race-freedom proposal), comprehensions details.
- Compiler source and tests consulted: `parsing/language_extension.ml`, `utils/language_extension_kernel.ml`, `typing/{typemode,typecore,jkind,uniqueness_analysis,translspec}.ml`, `lambda/translcore.ml`, `parsing/{parser.mly,parsetree.mli}`, `runtime/caml/{mlvalues,fiber,gc}.h`, `stdlib/{effect,marshal}.mli`, `driver/main_args.ml`, `backend/llvm/llvmize.mli`, `AGENTS.md`, tests under `testsuite/tests/{typing-unique,typing-modes,effects-safe,quotation,parsing,tool-ocamllaws}`.
- Websites: [oxcaml.org](https://oxcaml.org/), [get-oxcaml](https://oxcaml.org/get-oxcaml/); [OCaml releases](https://ocaml.org/releases), [5.4.0](https://ocaml.org/releases/5.4.0), [5.5.0](https://ocaml.org/releases/5.5.0); OCaml manual [effects](https://ocaml.org/manual/5.5/effects.html).
- Papers (text extracted from PDFs; abstracts, contributions, key sections and evaluation read): [Oxidizing OCaml with Modal Memory Management, ICFP 2024](https://homepages.inf.ed.ac.uk/slindley/papers/mode-inference.pdf); [Data Race Freedom à la Mode, POPL 2025](https://iris-project.org/pdfs/2025-popl-drfcaml.pdf); [Retrofitting Effect Handlers onto OCaml, PLDI 2021](https://arxiv.org/abs/2104.00250); [Retrofitting Parallelism onto OCaml, ICFP 2020](https://arxiv.org/abs/2004.11663); [Bounding Data Races in Space and Time, PLDI 2018](https://kcsrk.info/papers/pldi18-memory.pdf); [Modal Effect Types, OOPSLA 2025](https://arxiv.org/abs/2407.11816); [Yarrow, 2026](https://arxiv.org/abs/2607.15876).
- Posts: Madhavapeddy, ["Checking out the latest features in OxCaml 5.4.0+ox9"](https://anil.recoil.org/notes/oxcaml-ox9-improvements) (2026-11-06); Jane Street blog, ["Writing a DSL for high performance parallel programming in OxCaml"](https://blog.janestreet.com/writing-a-dsl-for-high-performance-parallel-programming-in-oxcaml/) (2026-11-06).
- Other repositories: `oxcaml/opam-repository` (2026-12-08), `ocsigen/js_of_ocaml` (2026-12-19).

Not read: the Unboxed Types papers/talks beyond the RFC skim and docs (no peer-reviewed unboxed-types paper was found; Jane Street tech talks "Unboxed Types for OCaml" and "Making OCaml Safe for Performance Engineering" exist but were not watched); MacoCaml and MetaOCaml papers in full; Eio/Miou/Picos/Domainslib documentation; the full kinds syntax reference; Jane Street's `portable`, `parallel` and `basement` sources (APIs quoted from the docs only).
