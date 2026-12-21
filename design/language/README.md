# Language design

Research for a new language for Alchemy: infrastructure, domain models, and frontends in one program that can be executed, searched, proved, and deployed.

**Status: research complete; the design is in progress.** [spec.md](./spec.md) is the current draft (draft 2). Each of its sections is marked decided or proposed, and nothing in it has been compiled.

## Process

The research is a map → reduce → synthesize pipeline:

1. **Map: one folder per language** under [languages/](./languages/). Every folder has the same page types, so languages can be compared page by page.
2. **Reduce: one document per page type** under [perspectives/](./perspectives/), comparing every language from that perspective.
3. **Synthesize: [spec.md](./spec.md)**, written from the perspectives plus Sam's vision: the design as it stands, with each section marked decided or proposed. [design.md](./design.md) holds the earlier inputs: requirements, floated ideas and open questions.

Adding a perspective later means adding that page to each language folder and one new document under `perspectives/`.

## Page types

| Page | Covers | In every folder |
| --- | --- | --- |
| `overview.md` | The code-first tour: the pitch in one program, the primary features each as a claim with a snippet, the value proposition, where it falls short | Yes |
| `syntax.md` | The complete surface syntax, in the same 19 sections for every language, checked against the official grammar or parser | Yes |
| `assessment.md` | The research assessment: status, core ideas, what to take and leave (as options), open questions, sources | Yes |
| `type-system.md` | Values and data, numbers and text, ADTs, unions and literals, dependent and refinement types, ownership, soundness | Yes |
| `metaprogramming.md` | Type-level computation, derived structural types, compile-time execution, runtime type and code reflection, DSLs | Yes |
| `effects.md` | Effects, errors, concurrency | When there's material |
| `runtime.md` | Memory model, compilation, targets, interop | When there's material |
| `verification.md` | Proofs, laws, kernels, trust | When there's material |
| `tooling.md` | Codebase store, build, editor, AI workflow | When there's material |
| `memory.md` | Where values live, who frees them and when, what is checked at compile time vs run time, linearity and ownership, closures, resources, the same six small tasks in every language | Yes |

A few folders have an extra page for material unique to that language (for example Ship `domain.md`, Wing `phases.md`, Cedar `aws-iam.md` and `policies-as-types.md`, Terra `staging-compared.md`, Racket `rosette.md`, Nix `store.md`).

## Languages

| Folder | Why it's here |
| --- | --- |
| [typescript-effect/](./languages/typescript-effect/) | What Alchemy is written in today; the source of every requirement |
| [lean4/](./languages/lean4/) | Dependent type theory with a small kernel, FBIP reference counting, syntax extension |
| [rattle/](./languages/rattle/) | Anthropic's verified systems language: contracts proved down to x86, AnTT proof assistant |
| [bend2/](./languages/bend2/) | Affine dependent types, laws as theorems, CPU/GPU/JS targets, the move off HVM |
| [vine/](./languages/vine/) | Interaction nets, Ivy/IVM, inverse types |
| [blood/](./languages/blood/) | Effects as capabilities, linear types, refinements (Anomaly's; compiler unreleased, so the pages infer from public Blood source, style guides and binaries) |
| [unison/](./languages/unison/) | Content-addressed code, abilities, closures shipped by hash |
| [ship/](./languages/ship/) | Codebase as a database, hash ladder, diff gates, modes |
| [zig/](./languages/zig/) | `comptime`: one language at compile time, types as values |
| [scala3/](./languages/scala3/) | Quotes and splices, staging, match types, derivation, capture checking |
| [python/](./languages/python/) | Slicing, dataframes, expression trees, runtime reflection |
| [csharp/](./languages/csharp/) | LINQ and expression trees, source generators, F# quotations and type providers |
| [wing/](./languages/wing/) | Infrastructure and runtime code as two phases (preflight and inflight); cloud permissions inferred from the calls inflight code makes |
| [rust/](./languages/rust/) | Ownership and borrowing, traits, macros; the best-studied case of ownership making proofs tractable (Verus, Creusot, Aeneas) |
| [swift/](./languages/swift/) | ARC, ownership added by opting out of defaults, typed view trees (SwiftUI), sandboxed macros |
| [hylo/](./languages/hylo/) | Mutable value semantics: no references, four parameter conventions, projections |
| [vale/](./languages/vale/) | Generational references, "higher RAII"; its successor Valen and group borrowing |
| [koka/](./languages/koka/) | Row-typed algebraic effects and Perceus reference counting with in-place reuse |
| [oxcaml/](./languages/oxcaml/) | Modes on a GC (locality, uniqueness, data-race freedom); OCaml 5 effect handlers; native plus JS |
| [ats/](./languages/ats/) | Dependent types, linear types and proofs of pointer ownership, native without a GC |
| [move/](./languages/move/) | Linear resource types checked on bytecode, an SMT prover in daily use, durable versioned state |
| [spark/](./languages/spark/) | Industrial contract verification, assurance levels, flow contracts, ownership to simplify proofs |
| [effekt/](./languages/effekt/) | Lexical effect handlers, capabilities and capture sets; JS and LLVM backends |
| [idris2/](./languages/idris2/) | Dependent types with quantities (erased, linear, unrestricted) on every binder |
| [agda/](./languages/agda/) | Dependent types with the theory most exposed: universes, cubical, erasure, generic programming by codes |
| [rocq/](./languages/rocq/) | The tactic-proof tradition, a kernel with a public bug record, Iris, verified compilers |
| [fstar/](./languages/fstar/) | Dependent and refinement types discharged by SMT, an effect system, separation logic for GC-free code |
| [dafny/](./languages/dafny/) | Contracts proved by SMT in ordinary code, compiled to JS and others; the evidence on proof instability |
| [cedar/](./languages/cedar/) | A policy language proved in Lean with decidable analysis; AWS IAM and "policies as types" |
| [tla/](./languages/tla/) | TLA+ and Quint: specification, model checking, one spec through several engines with recorded trust |
| [p/](./languages/p/) | State-machine models checked by schedule exploration, with specs run over production logs |
| [haskell/](./languages/haskell/) | Type-level programming, effect libraries, Template Haskell, static pointers, Liquid Haskell |
| [racket/](./languages/racket/) | Hygienic macros and phases, languages as libraries, Rosette (solver-aided), Rhombus |
| [urweb/](./languages/urweb/) | Type-level record computation, typed HTML and SQL, server and browser from one program, no GC |
| [links/](./languages/links/) | One program across client, server and database; row-typed effects and handlers |
| [purescript/](./languages/purescript/) | Row polymorphism and type-level programming on a JavaScript target |
| [elixir/](./languages/elixir/) | Macros over a quoted AST, the BEAM (isolation, supervision, shipping closures), set-theoretic types |
| [julia/](./languages/julia/) | Multiple dispatch, generated functions, world age, typed array and dataframe DSLs |
| [terra/](./languages/terra/) | Multi-stage programming with a separate meta-language; a staging comparison across the set |
| [nix/](./languages/nix/) | A purely functional language for infrastructure, a content-addressed store, the module system |
| [cue/](./languages/cue/) | Types, constraints and values in one lattice, combined by unification |
| [flix/](./languages/flix/) | Effects as set formulas, effects as a supply-chain permission boundary, first-class Datalog |

## Other documents

- [spec.md](./spec.md): the current design draft (draft 2), as a spec: goals, then the language section by section in code, then Alchemy built in it as library code, open questions and a decision log. Start here.
- [goals.md](./goals.md): what the language is for, in Sam's words: the six goals, least privilege stated as two containments, and the ten claims the design has to validate.
- [tour.md](./tour.md): an earlier walkthrough, superseded by spec.md where they differ: the base syntax, then a Worker, a Durable Object and a bucket built in it. Each part is marked decided or assumed.
- [memory-concepts.md](./memory-concepts.md): memory-management techniques from first principles, using the languages outside our set where each is best documented (Rust ownership, Koka's Perceus, Vale's generational references, Hylo and Swift value semantics, Idris 2 quantities, regions, OxCaml modes). Read it before any `memory.md` page.
- [concepts.md](./concepts.md): type-theory terms used throughout (witness, `rfl`, universes, impredicativity, affine/linear values, dependent vs refinement types, theorems vs functions vs types).

## Where the requirements came from

The verifier in `crates/symbolic` (shipped as `@alchemy.run/symbolic`, driven from `packages/domain/src/Native.ts`) evaluates and proves user TypeScript models that call effect. An earlier version of `crates/symbolic` and `Native.ts` is on `main`; the hand ports (`crates/symbolic/ports/`) and `packages/domain/src/internal/Wire.ts` live on branch `symbolic-compat` ([PR #4673](https://github.com/alchemy-run/alchemy/pull/4673)). Making the verifier reason through effect required ~700 hand ports, Rust reimplementations of Schema and optics, and refusals for most of JavaScript's value model. [design.md § Requirements](./design.md#1-requirements) lists every problem we hit.
