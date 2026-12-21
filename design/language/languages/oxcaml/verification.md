# OxCaml: verification

Back to [overview](overview.md). OCaml has no prover inside the language. Verification happens around it: **specification languages** read by external tools (Gospel, checked at run time by Ortac or proved by Cameleer through Why3), **program logics** in proof assistants (CFML, Iris-based logics), and the reverse route, **extraction**, where code proved in Rocq (formerly Coq) or Why3 is emitted as OCaml and compiled normally (CompCert is the best-known case). For OxCaml specifically, what is proved is the **type system**: the mode calculus (ICFP 2024, on paper) and data-race freedom (POPL 2025, mechanised in Rocq/Iris). OxCaml's Alpha `law_?` syntax is the first hint of properties written in the language itself; it currently only parses. Claims below not marked "read" come from the projects' public descriptions and are not re-verified.

## Specifications next to the code: Gospel

Gospel puts contracts in special comments in `.mli` files **(sketch, Gospel style)**:

```ocaml
val push : 'a -> 'a t -> unit
(*@ push x s
    modifies s
    ensures s.view = x :: old s.view *)
```

| Tool | Does | Status (2026) |
| --- | --- | --- |
| Ortac / QCheck-STM | Generates model-based random tests from Gospel specs; 0.8 adds tests "in parallel contexts" with domains | 0.8.0 released March 2026 (search results); TACAS 2025 Best Tool Paper |
| Ortac / Wrapper | Runtime assertion checking | "still early stage" (Oct 2025) |
| Cameleer | Translates Gospel-annotated OCaml to Why3 for SMT/interactive proof | Research tool |
| Gospel language | A breaking major revision was "in preparation" (Oct 2025) | Not confirmed shipped |

None of these understand OxCaml modes or layouts (not mentioned anywhere read).

## Proofs about OCaml programs

| Approach | What | Notes |
| --- | --- | --- |
| CFML (characteristic formulae, Rocq) | Separation-logic proofs of imperative OCaml programs | Charguéraud; used for verified data structures |
| Iris-based logics: Hazel (effect handlers, de Vilhena & Pottier), Osiris (a semantics and logic for a fragment of OCaml) | Proofs about programs with effects, references | Research |
| Monolith, QCheck, `ppx_expect`, `ppx_quickcheck` | Testing as evidence; Jane Street relies on expect tests | — |
| `[@zero_alloc]` | A compiler-checked non-allocation property | [OxCaml · Stable] ([memory.md](memory.md#3-who-frees-and-when)) |

## Verified code runs as OCaml: extraction

Rocq's extraction turns Gallina definitions into OCaml; proofs and types in `Prop` are erased, and the result is compiled by the ordinary OCaml compiler. Why3 has a similar OCaml extraction. The trust chain then includes the extractor, the OCaml compiler and runtime, and any axioms realised by hand-written OCaml (`Extract Constant`). A designer's takeaway: OCaml served as the *target* of verified code for two decades because it is a small, strict, GC'd functional language whose semantics match the prover's closely enough.

## What OxCaml's modes are proved to guarantee

| Property | Paper | Proof | Gap to the compiler |
| --- | --- | --- | --- |
| Stack allocation is safe: local values never outlive their region; in-place reuse of unique values is unobservable; borrowing is safe | Lorenzen et al., "Oxidizing OCaml with Modal Memory Management", ICFP 2024 (read) | "We prove soundness of our calculus against a usage-aware store semantics" (pen and paper) and relate it to a graded modal calculus | The calculus omits much of OCaml (modules partly, GADTs); reuse is not implemented in the compiler |
| Data-race freedom with portability, contention, capsules and reader-writer locks | Georges et al., "Data Race Freedom à la Mode", POPL 2025, Distinguished Paper (read) | "All results in this paper have been mechanized in Rocq"; Theorem 3.1 "No Crash Implies No Race" plus semantic soundness via an Iris logical relation | DRFCaml is a model; the real compiler has a documented hole with exceptions in first-class modules ([modes reference](https://oxcaml.org/documentation/modes/reference/)) |
| Local DRF: race-free parts of programs are sequentially consistent, even when other parts race | Dolan et al., PLDI 2018 (read) | Operational + axiomatic model, compilation to x86/ARMv8 proved sound (Theorem 20) | This is OCaml 5's memory model, upstream |
| Regions + one-shot/multi-shot effect handlers | Yarrow, arXiv 2607.15876 (2026) (read abstract and intro) | Rocq/Iris | A separate model language |

## Laws in OxCaml

**[OxCaml · Alpha]** The parser accepts law declarations in structures and signatures; the extension is `laws`, maturity Alpha; data is serialised into `.cmx`/`.cmo` and extracted with a new `ocamllaws` tool **(real, `testsuite/tests/parsing/laws.ml`)**:

```ocaml
law_? length_nonneg (xs : 'a list) : length xs >= 0

law_? unzip_zip (xs : int list) (ys : int list) :
  length xs = length ys implies_
  let xs', ys' = List.split (List.combine xs ys) in
  xs' = xs && ys' = ys
```

```
Error: Laws are not supported yet.
```

```
Usage: ocamllaws extract -format <format> [-o <file>] <unit>.cmo|<unit>.cmx
Extract the laws of a compiled unit.
```

`typing/translspec.ml` (2026) translates a law body into a small specification language and lists what it refuses: arrays, mutation, records, pattern matching, loops, quotations, stack allocation and more; "Laws allow only builtin primitives (whose names start with [%])". The `?` in `law_?` suggests laws are conjectures for an external checker (testing or proving), not theorems; no documentation states the intended consumer (**unverified**).

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| Specs in interface comments, tools outside (Gospel) | No language change; tests and proofs from one spec | Specs drift from the type checker; new features (modes) unsupported |
| Prove the type system, not the compiler (OxCaml) | Strong guarantees for a production compiler | Gap between calculus and implementation, found by documented holes |
| Target a GC'd strict functional language from a prover (Rocq → OCaml) | Verified algorithms at native speed | Extractor and runtime in the trust base |
| Laws as first-class declarations compiled into artefacts (`law_?` + `ocamllaws`) | Properties travel with the code for testing or proof | Alpha; tiny supported fragment |

## Sources

- OxCaml source at `87bed6c`: `parsing/parser.mly` and `parsing/parsetree.mli` (law grammar), `typing/translspec.ml`, `driver/laws_gen.mli`, `parsing/language_extension.ml` (Laws Alpha), tests `testsuite/tests/parsing/laws.ml`, `testsuite/tests/tool-ocamllaws/`.
- ICFP 2024 ([PDF](https://homepages.inf.ed.ac.uk/slindley/papers/mode-inference.pdf)), POPL 2025 ([PDF](https://iris-project.org/pdfs/2025-popl-drfcaml.pdf)), PLDI 2018 ([PDF](https://kcsrk.info/papers/pldi18-memory.pdf)), [Yarrow](https://arxiv.org/abs/2607.15876): abstracts, theorem statements, implementation sections.
- Ortac/Gospel status: [Ortac 0.8 announcement](https://discuss.ocaml.org/t/ann-ortac-0-8-specification-driven-testing-with-domains/17927), [Tarides blog](https://tarides.com/blog/2026-09-16-ortac-0-8-0-testing-with-domains/), [OCaml Backstage on Gospel](https://ocaml.org/backstage/2025-10-15-gospel-language-evolving) (search summaries).
- CFML, Cameleer, Hazel, Osiris, Rocq/Why3 extraction: general knowledge of the projects, not re-read.
