# Perspective: overview

The one-page entry point to the language research. It replaces the earlier `survey.md`, now removed.

**Status: gathering material. Nothing is designed yet** ([README](../README.md)). This page summarizes and compares; it decides nothing. Where a language page says "we take" or "recommended position", that is one input, not a decision.

---

## 1. Framing

**What was studied.** Forty-two languages, one folder each under [languages/](../languages/) (counting TypeScript + effect as one, and C# with F#). This page compares all forty-two, added in four groups: the original thirteen; the ten of the ownership-and-effects batch (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt); the ten of the provers, specification and language-oriented batch (Idris 2, Agda, Rocq, F\*, Dafny, Cedar, TLA+/Quint, P, Haskell, Racket); and the nine of the web, staging, infrastructure and data batch (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix). Each one solves part of what Alchemy needs: infrastructure, domain models and frontends in one program that can be executed, searched, proved and deployed. Per-batch notes ("Added with …", "Changed with …") are kept inline so the reader can see which evidence moved which conclusion; §5 opens with the gaps as they stand after all three batches.

**Why.** Making today's verifier (`crates/symbolic`, driven from `packages/domain/src/Native.ts`) reason through effect took ~700 hand ports, Rust reimplementations of Schema and optics, and refusals for most of JavaScript's value model. [design.md §1](../design.md#1-requirements) lists every problem; those requirements are what each page is read against.

**How to read the folder.**

```
languages/<lang>/   map     one folder per language, same page types in each
                            overview · type-system · metaprogramming · effects · runtime · verification · tooling · memory
                            plus a few extra pages (oxcaml/modes, move/storage, spark/levels, vale/successor,
                            cedar/aws-iam, cedar/policies-as-types, tla/practice, haskell/liquid-haskell,
                            racket/rosette, racket/rhombus, urweb/typed-web, links/tiers,
                            terra/staging-compared, nix/store, nix/modules, cue/contrast,
                            flix/datalog, julia/arrays-and-dataframes, wing/phases, …)
perspectives/       reduce  one document per page type, every language side by side
  overview.md               this page: the entry point
design.md           later   synthesized from the perspectives plus Sam's vision; today only
                            requirements, floated ideas and open questions
concepts.md                 type-theory terms (witness, rfl, universes, affine/linear, refinement vs dependent)
```

Code labels are kept from the source pages: **Real** (quoted from the language's own source; Wing writes it **(real)**), **(sketch)** (written by the page, never compiled), **Claimed** (a vendor statement we can't check, mostly Blood's), **Verified** and **Inferred** (Blood only: observed by us in a released artifact; our conclusion, with a confidence), *(source only)* (Vine feature missing from its docs), **ours** (provisional syntax from design.md). The ownership-and-effects batch writes **(real)** / **(sketch)** throughout and adds its own status tags: Hylo's **Implemented** / **Implemented (old)** / **Specified** / **Planned** (mid-rewrite compiler), OxCaml's **[OCaml 5]** / **[OxCaml · Stable / Beta / Alpha]**, Vale's **Prototype** / **Design only**. None of the batch's code was compiled or run. The provers, specification and language-oriented batch also writes **(real)** / **(sketch)** throughout; its pages add *vendor claim* and *unverified* notes (TLA+ checker benchmarks, the AWS 2025 article read only through excerpts) and mark unreleased features (Dafny master, P's Fest, GHC 10.0 rc1). None of its code was compiled or run either. The web, staging, infrastructure and data batch also writes **(real)** / **(sketch)** throughout (REPL transcripts and compiler error strings count as real), marks its own conclusions **(analysis)** (most of Terra's staging comparison), and keeps *unverified* notes (whether Nectry uses UrFlow, Flix's OOPSLA 2026 "48 of 51 attacks" figure, why Grafana archived its CUE frameworks). Ur/Web, Links and Nix pages read unreleased or unmerged branches (Links `eio` and `wasm`); CUE and Flix pages cover 2026 experiments (CUE functions, Flix `Read[r]`/`Write[r]`). None of its code was compiled or run either.

---

## 2. At a glance

| Language | What it is | Strongest contribution to our inputs | Biggest caveat |
| --- | --- | --- | --- |
| [TypeScript + effect](../languages/typescript-effect/overview.md) | Structural, unsound, erased types over JS, plus effect v4's `Effect<A, E, R>`, Layers, fibers, Schema | The source of every requirement: literal/union types with narrowing, the three-channel effect algebra, Schema as a reflected type with many interpreters | Unsound and erased; string-keyed runtime; `Wire.ts` and `crates/symbolic/ports/` live on branch `symbolic-compat`, not this checkout |
| [Lean 4](../languages/lean4/overview.md) | Dependent type theory and proof assistant, written in itself, compiled to C | Small kernel + untrusted elaborator; `grind` emits kernel terms; one named axiom per external decision; FBIP reference counting | Proof-assistant UX; no JS target; a few metaprogramming internals sketched from general knowledge |
| [Rattle](../languages/rattle/overview.md) | Anthropic's Rust-like language with AnTT contracts, proved backend MIR → x86-64 bytes | Untrusted search + proved check everywhere; generated goal records; every clause one `spec` predicate; an honest soundness record | "Research preview. Not maintained"; AnTT three months old; front end trusted; x86 model tested, not proved; x86-64 Linux only |
| [Bend 2](../languages/bend2/overview.md) | Pure, affine, dependently typed; Python syntax; CPU/GPU/JS targets | `law` = theorem, proof = `def`; LAWS (human) / PROOF (agent) split; quantities on binders; evidence on why it left interaction nets | Compiler "99% AI-written, not yet fully audited"; papers AI-written; benchmarks self-reported on one machine; no inference |
| [Vine](../languages/vine/overview.md) | Rust-like language compiled to interaction nets (Ivy → IVM) | Inverse type `~T` as a model for Outputs and circular bindings; deterministic interaction counts; main evidence on [open question 1](../design.md#open-question-1-interaction-nets) | Docs partly out of date since the Hedera rewrite; many features *(source only)*; net diagrams illustrative; Vine was not built |
| [Blood](../languages/blood/overview.md) | Safe systems language, self-hosted: capability rows implemented by layers, single owners with `linear` types, no GC, refined unsigned integers and contracts, derivation, a definition store | `needs`/`fails` rows; FFI as `extern service`; `provide` blocks of layers; capabilities granted per dependency in the package manifest; derivers as ordinary functions over a reflected schema; a store whose definitions keep a lineage across renames | **No compiler source or language reference**: evidence is a prebuilt 0.0.4 compiler (read, never run), the full std source and ~1,400 public `.blood` files; dispatch and the prover's fragment are **Inferred**; the November `-> Type` sketches did not ship; benchmarks vendor-run, some contradicted (issue #25) |
| [Unison](../languages/unison/overview.md) | Content-addressed functional language; abilities; Unison Cloud | Hash identity for definitions; multi-shot abilities with `{e}` rows; closures shipped by hash; deploy as a function call | No refinements, laws or proofs; hash-only identity needed stable names added later; durable data typed by hash has no migration story |
| [Ship](../languages/ship/overview.md) | ML-family language with GC and modes; codebase is a daemon-owned SQLite store | Stable `@id` + hash ladder with `def_sig_hash` early cutoff; diff gates; verified squash merges; `forbid` rows; `Std.Domain` vocabulary | No public source or license ("DO NOT USE THIS FOR ANYTHING REAL"); `Domain.Prove` mechanism undocumented; proofs are compiler-internal |
| [Zig](../languages/zig/overview.md) | Pre-1.0 systems language whose only metaprogramming is `comptime` | One language at two times; types as values; `@typeInfo`/`@Struct` reflect and reify the same data; hermetic comptime with IO in `build.zig` | Pre-1.0 churn (0.16–0.17 broke `@Type`, I/O, `@typeInfo`); lazy analysis leaves unreferenced code unchecked |
| [Scala 3](../languages/scala3/overview.md) | DOT-based language with a typed tree (TASTy) for every definition; JVM, JS/Wasm, LLVM | Quotes/splices with level consistency line up with deploy/runtime stages; TASTy as one typed tree; capture checking | Capture checking, safe mode and macro annotations experimental; JVM erasure; stage extrusion caught only at run time |
| [Python](../languages/python/overview.md) | Dynamic language with optional gradual types; host of the dataframe ecosystem | The best study of a typed dataframe DSL: subscript protocol, Polars expression trees, runtime type reflection, `TypeForm`, t-strings | Types unsound and optional, four checkers disagree; no effects page; no Python was run |
| [C# / F#](../languages/csharp/overview.md) | Nominal OO language (C#) and ML-family language (F#) on the CLR | "A lambda the library can read" (`Expression<…>`), LINQ, source generators; F# quotations, computation expressions, type providers | Type system partly sound (advisory nulls, covariant arrays); its DI row is general knowledge, not from pages read |
| [Wing](../languages/wing/overview.md) | Statically typed OO language "for the cloud": **preflight** runs at compile time and synthesizes Terraform/CloudFormation, **inflight** compiles to JS for Lambda or a local simulator | Phase as part of every function type; "lifting" captured preflight values into runtime clients; least-privilege IAM inferred per closure from the methods it calls (`[bucket, ["put"]]` → `s3:PutObject*`) | Company shut down 2025-04, dormant since apart from bug-fix sprints; the permission analysis is syntactic and breaks under parameters, collections and interfaces; no user generics, no unions, string exceptions |

Ownership and effects (added 2026-12-20):

| Language | What it is | Strongest contribution to our inputs | Biggest caveat |
| --- | --- | --- | --- |
| [Rust](../languages/rust/overview.md) | Systems language: single owners, borrows checked at compile time, no GC; traits, monomorphized generics, `Result`, stackless `async`, `unsafe`; stable 1.100.1 | The reference for "native without a GC, memory-safe by default"; ownership is the reason seven external verifiers (Verus, Creusot, Aeneas, Kani, …) can treat `&T` as a value and `&mut T` as (current, final); Aeneas + Lean checked 16.7 KLOC of SymCrypt with agent-written proofs | No effect system (`async`, `const`, `try`, `unsafe` are separate colours); no dependent or refinement types; verification lives outside the language in seven spec dialects; proc macros are unsandboxed and see tokens only |
| [Swift](../languages/swift/overview.md) | Compiled, memory-safe language: value types over compiler-inserted RC (ARC) and copy-on-write, opt-in ownership (`~Copyable`, `~Escapable`, `Span`), `throws(E)`/`async` effects, actors and region-based data-race safety; 6.4 | Suppressible-default ownership; an ownership-checked IR (OSSA); SwiftUI's result builders give a typed view tree; `#Predicate` turns a closure into a `Codable` expression tree by macro; sandboxed out-of-process macros | No dependent, refinement or literal types, no prover; `async` has no polymorphism; dependencies (task-locals) invisible in types; ownership retrofitted since 2023 and still incomplete (lifetimes, linear values in review) |
| [Hylo](../languages/hylo/overview.md) | Mutable value semantics: no stored references, four parameter conventions (`let`/`inout`/`sink`/`set`), projections instead of returned references, type classes as implicit parameters, LLVM, no GC | The cleanest "the programmer never sees a reference" design: borrow checking without lifetime annotations; a type without `Deinitializable` must be consumed; MVS programs map to pure functions | **Pre-release, mid-rewrite**: `hylo-new` v0.0.11 has no strings, collections, closures (parsed only), errors or concurrency; most of the model is **Specified** or **Implemented (old)**; no metaprogramming, reflection or effects |
| [Vale](../languages/vale/overview.md) | Native language: single ownership plus run-time-checked **generational references**, `pure` region borrowing, linear structs ("Higher RAII"); successor Valen with compile-time group borrowing | Must-call linear values by withholding `drop` (destroyers with arguments and results); `pure` as one keyword that freezes pre-existing data; a cautionary record of memory-model research | **Archived** by its author (last release 0.2, 2022); the cost-removing layers took years or failed (hybrid-generational memory abandoned after 30+ attempts); benchmarks compare only Vale's own modes; Valen is a pre-0.1 prototype |
| [Koka](../languages/koka/overview.md) | Strict functional language with inferred **effect rows** and algebraic handlers as the only control primitive; **Perceus** RC with in-place reuse; C, Wasm, JS | The reference for row-typed handlers (`fun`/`ctl`/`final ctl` price control flow); evidence passing compiles handlers to plain code on every target; `fip`/`fbip` check functional-but-in-place code; scoped/named effects index a label by an instance | "Research language… not quite ready for production"; no dependent, literal or structural types, no reflection or metaprogramming, no packages, no serialization; JS backend keeps semantics but loses reuse; multi-shot `ctl` re-runs `finally` per strand |
| [OxCaml](../languages/oxcaml/overview.md) | Jane Street's OCaml 5 plus **modes** (locality, uniqueness, linearity, portability, contention, yielding, …), unboxed layouts in kinds, `[@zero_alloc]`, typed runtime quotations, Flambda 2 | The most production-tested "how much can a GC language avoid its GC": stack allocation, static data-race freedom (proved in Rocq/Iris), modes inferred inside a file; one-shot handlers with a `Handler.t @ local` token; native plus JS/WasmGC from one front end | "No promises of stability" for extensions; mode polymorphism Alpha; uniqueness-based in-place reuse type-checks but is **not compiled**; untyped effects; no dependent types; Linux/macOS only |
| [ATS](../languages/ats/overview.md) | Call-by-value ML whose types are indexed by a separate decidable static language, with linear proofs of memory ("views"); compiles to C with no runtime | The existence proof for "dependently indexed, linear, native, no GC" in one shipping language; proofs are erased values; pointer ownership as separation logic in linear types | Steep learning curve and error messages printed as internal constraint trees; proofs by hand, Fourier–Motzkin only; unrecorded `praxi` axioms; library leans on unsafe casts; ATS2 frozen since 2020, ATS3 pre-release |
| [Move](../languages/move/overview.md) | Small bytecode language for assets in durable storage: a type with no abilities is **linear**; `copy`/`drop`/`store`/`key` switch restrictions off; on-chain bytecode verifier; Move Prover (SMT) in CI; Aptos and Sui dialects | Linearity checked on the shipped artefact, not trusted from the compiler; `store`/`key` as a type-level "durable" marker; typed upgrade-compatibility rules for stored data; storable closures as function identity + BCS of captures; prover with MCP/agent integration | No heap, no traits, no dependent or refinement types, no effect system (aborts only); two dialects diverging (Aptos added dynamic dispatch, Sui did not); Aptos license is not OSI |
| [SPARK](../languages/spark/overview.md) | A provable subset of Ada: ranges and predicates on types, executable `Pre`/`Post`, `Global`/`Depends` flow contracts, Rust-style pointer ownership; GNATprove via Why3 to SMT | An assurance ladder (stone → bronze → silver → gold → platinum); `Global` with modes as a generated, checked per-resource read/write list; ownership so the prover never models a heap; a numbered assumptions list and auditable proof report | Imperative core; no dependent types, closures, effect polymorphism or metaprogramming; SMT trusted without proof reconstruction; Ravenscar-only concurrency |
| [Effekt](../languages/effekt/overview.md) | Research language with **lexical** handlers compiled to capability passing; functions second-class by default; boxed functions carry a **capture set**; JS, LLVM, Chez | The main alternative to Koka's rows: effect polymorphism with no effect variables; capture sets computed with no annotation say what a first-class closure may touch (`spawn` accepts only `at {io, async, global}`); System C mechanized in Coq; multi-shot on native via segmented RC'd stacks | Weekly 0.x research releases; open effect-safety bug #1176; built-in `io` too coarse for least privilege; no finalization, no serialization, single-threaded; no dependent, literal, union or structural types, no reflection |

Provers, specification and language-oriented (added 2026-12-20):

| Language | What it is | Strongest contribution to our inputs | Biggest caveat |
| --- | --- | --- | --- |
| [Idris 2](../languages/idris2/overview.md) | Strict, dependently typed language on Quantitative Type Theory: every binder carries `0` (erased), `1` (linear) or unrestricted; Chez Scheme (default), Racket, Gambit, Node, browser JS, RefC (C with RC); v0.8.0 | The only shipped design where dependency, erasure and linearity are one rule (types checked at quantity 0); erasure stated and checked in signatures; type-level programming as ordinary total functions; linear protocols (`Res`, `Control.App`'s "may this throw?") as libraries; hole-driven editing over a machine protocol | `Type : Type`, no kernel, no axiom tracking, 12 open "proof of false" issues; quantities dropped before code generation, so linearity never pays for memory; no quantity polymorphism; `Int` width and concurrency differ by backend; "primarily a research project" |
| [Agda](../languages/agda/overview.md) | Dependently typed language and proof assistant with the type theory exposed: case trees, universe levels, modalities, a logic chosen per module (K, without-K, Cubical, `Prop`, 2LTT, sized types); GHC and JS backends; 2.9.0 | Erasure, irrelevance, polarity and cohesion as one modality mechanism; quotients as ordinary data (Cubical HITs); generic programming by codes as the provable route to mapped types; `@0` plus automatic erasure of forced indices; a route to verified extraction (agda2lambox → λ□ → Peregrine) | The whole checker is trusted: no kernel, no per-theorem axiom list, `--safe` per module, ~100 historical `false` issues (seven open ones are sized types); logic as a menu of flags; runs on GHC's or JS's GC; JS backend low-usage with quadratic lists |
| [Rocq](../languages/rocq/overview.md) | Proof assistant (formerly Coq) whose core Gallina is the Calculus of Inductive Constructions; programs run by extraction to OCaml/Haskell/Scheme or by CertiRocq to C/Wasm; 9.3.1 | The textbook de Bruijn criterion: small kernel plus `rocqchk`, `Print Assumptions` naming axioms and switched-off checks; the language in which other languages are proved (CompCert, Iris, RustBelt, VST, Fiat-Crypto); interaction trees as an executable semantics of effects with handlers; reverse-dependency CI over ~80 projects | Not a programming language with a runtime: no IO, effects only modelled, `Extract Inductive nat => int` unchecked; ~110 critical bugs since 8.0, ~21 from the kernel's guard condition, a 2026 wave found by AI-assisted review; `vm_compute`/`native_compute` trusted but not reported; four tactic languages and three metaprogramming systems |
| [F\*](../languages/fstar/overview.md) | Dependently typed, effectful language whose refinements and VCs go to Z3; Meta-F\* tactics; Pulse (concurrent separation logic); extraction to OCaml, F#, C, C-with-RC (Cherry), Rust and CUDA; weekly releases, `v2026.12.20` | The only system combining full dependent types, SMT-discharged refinements, an effect lattice (`Tot`/`GTot`/`Nd`/`Div`/…) and verified extraction to C/Rust with no GC, deployed in Firefox, Linux, Python and Hyper-V; the 2026 simplification of effect specs to plain types; a smaller VC checker (Core) with untrusted elaborator and tactics; agents as first-class users | Undecidable type checking (equality reflection); proof instability (Z3 4.8.5 pinned 2019–2025); no kernel or proof terms, nine soundness bugs fixed in 2026; extraction tested, not proved; no handlers, no effect polymorphism, no unions, literal types or rows; heavy churn (HACL\* frozen on an older F\*) |
| [Dafny](../languages/dafny/overview.md) | Imperative/functional language with contracts and ghost code verified through Boogie and Z3; compiled to C#, Java, JS, Go, Python, Rust and (limited) C++; 4.11.0 | The reference for "ordinary code with contracts, SMT proves it": modular verification, function-by-method, subset types with witnesses, hiding (`opaque`, `reveal`, opaque blocks); the best measured record of proof brittleness and its tooling (`measure-complexity`, resource-count variance gates, `dafny audit`); the easiest surface for LLMs (82% vs Lean's 27% on the 2025 vericoding benchmark) | "Z3 said unsat" is the verdict: no proof object, a hand-axiomatized prelude, a trickle of "false was provable" fixes; brittleness delayed AWS deployments by up to 14 days; dynamic frames as the only aliasing discipline; unverified source-to-source compilers (JS sets with linear search); no metaprogramming, literal, union or dependent types; no release in 2026 |
| [Cedar](../languages/cedar/overview.md) | A small, total, effect-free authorization-policy language (`permit`/`forbid` over principal, action, resource, context) with a schema, a validator and a symbolic compiler to SMT; specified as an executable Lean model; 4.7 | Proof that a language can be cut to fit its analysis: equivalence, "no new access" (`implies?`), always-allows and never-errors decided with counterexamples, the encoding proved sound and complete in Lean; validator with singleton booleans and occurrence typing; templates typed before their slots are filled; plus the two extra pages, the best material in the set on AWS IAM (Zelkova, Access Analyzer, the Service Authorization Reference, IAM Policy Autopilot) and on "policies as types" | Not a general language: no functions, loops or quantifiers (RFC 21 rejected for analysability); application-side, not AWS IAM; cvc5's `unsat` is trusted (no proof reconstruction); the Rust implementation is differentially tested, not proved; validation optional; entity ids are strings fixed when the policy is written |
| [TLA+ / Quint](../languages/tla/overview.md) | Specification languages for state machines: TLA+ (untyped set theory + temporal logic), PlusCal (imperative surface), Quint (typed, with modes); checked by TLC, Apalache, simulators, TLAPS and (since Quint v0.35.0) Lean via Veil | One spec through four engines with different guarantees (simulation, bounded SMT, exhaustive explicit-state, Lean proof "on Lean's standard axioms alone", with `--trust-smt` explicit); `nondet` as one construct each engine handles its own way; Quint's mode lattice as an effect system for verification code; the longest industrial record of what engineers specify (safety invariants on small instances) | Nothing runs: specs are separate from code and "every source that measured it reports drift"; TLC's exhaustiveness is probabilistic (fingerprints); checkers had incorrect verdicts (FuzzTLA, 2026); Quint is 0.x, no recursion; the Lean path is weeks old; in TLA+-Bench's best setting, LLM specs pass TLC 69% of the time but match the gold behaviour 41% |
| [P](../languages/p/overview.md) | Actor-style state-machine language whose programs are checked, not deployed: models, `spec` monitors, test drivers; PChecker, PEx, PVerifier (UCLID5/Z3), PObserve (logs); maintained at AWS; 3.1.0 | Specifications as observer programs with `hot` states for liveness; nondeterminism (`$`, `choose`) owned by the checker; "every event handled, deferred or ignored" as a default property; component abstraction by module binding; the same monitors run over production logs; interleaving only at sends, creates and receives | Gave up executable output (2013: C in a Windows driver) so model and code drift; the PVerifier model is a different program; no sum types, generics or recursive types, `any` with casts; no certificate from any engine; bounded checks reported as "correct up to step N" |
| [Haskell](../languages/haskell/overview.md) | Lazy, pure language with type classes; in practice GHC with 132 extensions (type families, `DataKinds`, GADTs, linear arrows, Template Haskell, static pointers); plus Liquid Haskell (SMT refinements as a GHC plugin); GHC 9.14.2 LTS, 10.0 rc1 | Interfaces as types with many interpreters (Servant: one route type → server, client, docs); `Generic`/`DerivingVia` derivation from shape; `TypeRep a` that yields equality evidence; explicit level imports for Template Haskell; the effect-library "semantics zoo" for scoped operations; STM; Liquid Haskell's liquid inference and reflection + PLE (no quantified axioms, no fuel) | Types and terms are two languages bridged by singletons; no Π-types after fifteen years; ⊥ in every type and laziness (space leaks; refinements need termination to be sound); static pointers valid only within one binary; JS and wasm backends still previews; Liquid Haskell lags GHC and struggles with type classes |
| [Racket](../languages/racket/overview.md) | A language-oriented Scheme descendant: hygienic macros by sets of scopes, phases with separate module instances, `#lang` so a language is a library; Typed Racket, Rosette, Rhombus built on it; Chez Scheme backend; 9.3 | The reference for metaprogramming and for staging with isolation (the separate compilation guarantee); occurrence typing (TypeScript narrowing's ancestor) with sound gradual boundaries and blame; Rosette's "write an interpreter, get a verifier and synthesizer" by symbolic evaluation; multi-shot delimited continuations and custodians in production; Rhombus shows the macros work without parentheses | Untyped core; compile-time code may do arbitrary IO (only internal effects are discarded); no kernel, solver trusted; Typed Racket boundary costs up to 105× (2016), ~3× median worst case with Deep/Shallow (2022); tracing GC; no maintained JS target; serialized closures keyed by syntactic position |

Web, staging, infrastructure and data (added 2026-12-20):

| Language | What it is | Strongest contribution to our inputs | Biggest caveat |
| --- | --- | --- | --- |
| [Ur/Web](../languages/urweb/overview.md) | Ur (System Fω plus type-level records and names) and a web compiler: one pure program becomes a native C server with no GC and browser JavaScript; release `20200209` | Mapped types by rows whose `map`/`++` laws the checker applies, so generic code needs no proof terms; typed HTML whose fragment types track context and form fields, so a form's handler type is derived from the form; typed SQL with aggregates and outer joins; links and RPC as typed calls; every server effect a database transaction; a request heap reset per request plus regions placed by type, so no GC; UrFlow checks code against access policies written as SQL ([typed-web](../languages/urweb/typed-web.md)) | Frozen upstream (last release 2020, mailing list silent since 2021, outside PRs unmerged); which side code runs on is a whole-program analysis, not a type, and was users' top complaint; some well-typed programs do not compile ("too higher order"); names have no string form, so no key remapping; no deploy stage or migrations |
| [Links](../languages/links/overview.md) | Edinburgh research language: one program across browser (CPS JavaScript), server (interpreted) and database (normalised SQL); row-typed effects, multi-shot handlers, session types; 0.9.8 | "Can become one SQL query" as an effect (`wild` absent), so higher-order query abstraction is checked at the call site; one row mechanism for records, variants, effects and session choices, with absence (`l-`); server→client calls by shipping the server's continuation ([tiers](../languages/links/tiers.md)); control-flow linearity, the proved fix for linear channels under multi-shot handlers | Locations are run-time hints, not types; shipped continuations and closure environments are unauthenticated `Marshal` output naming code by IR id, so any redeploy breaks them and a client can forge them; the linearity fix is behind a flag, off by default; no release since 2023 |
| [PureScript](../languages/purescript/overview.md) | Strict, pure Haskell-family language compiling to readable JavaScript; rows for records, variants, effect sets and UI slots; type-level programming by class resolution; 0.15.17 | The closest existing answer to "TypeScript's mapped types in a principled type system on a JS target": solver-built row relations (`Union`, `Nub`, `RowToList`), type-level `Symbol`/`Int` (Payload parses a URL template type, Deku an HTML template); Halogen types each element's attribute row; a versioned core IR (CoreFn) behind five backends | Its row-typed `Eff` effect system was **removed** in 2018: a phantom row with no handlers was judged not worth its unification errors; mapped types are relations reachable only through constraints, slow per character; JS's value model is the semantics; no dependent types, macros, reflection or closure serialisation |
| [Elixir](../languages/elixir/overview.md) | Dynamically typed functional language on the BEAM (isolated green processes, supervisors, distribution, hot code loading), macros over a quoted AST, and since 1.17 a gradual set-theoretic type checker; 1.20.5 | Share-nothing isolation (per-process heaps and GCs, copy on send, crash frees a heap); supervision trees as the lifecycle structure (ordered start, reverse shutdown, restart), untyped, the counterpart of Layers; closures on the wire as (module MD5, index, captures) and FLAME shipping a closure to a fresh copy of the app; sound, erased set-theoretic types with singleton atoms and negation inferred with no annotations | No effect system and untyped mailboxes; users cannot yet write type signatures; a shipped closure needs the exact module version and a fully trusted cluster; tracing GC per process; macros that build modules by side effect make recompilation coarse |
| [Julia](../languages/julia/overview.md) | Dynamically typed, JIT-compiled (LLVM) language whose only abstraction is multiple dispatch; generic code specialised per concrete argument types; 1.13.5 | Specialisation as staging; hooks at every stage (macros over `Expr`, `@generated` code from types, compiler plugins, `eval`); **world age**, a precise rule for code defined at a later stage not changing already-compiled code; broadcast fusion as a lazy, interceptable tree; sizes and units as type parameters and dataframes as libraries ([arrays-and-dataframes](../languages/julia/arrays-and-dataframes.md)); an inferred effect lattice (`:consistent`, `:nothrow`, …) used to fold and delete calls | Nothing is checked before running (column names, shapes and units fail at run time); undecidable subtyping; `@assume_effects` and generator purity are unchecked assertions whose violation is UB; tracing GC; no JS target and experimental static binaries (`--trim`) |
| [Terra](../languages/terra/overview.md) | A C-like systems language that exists only as code built by Lua: Lua is the compile-time language, Terra compiles via LLVM to native code and GPU kernels, saved binaries contain no Lua; 1.2.2 | The cleanest separate-meta-language staging design, compared with MetaOCaml, LMS, Zig, Scala 3, Racket, Julia, Lean and Wing on one table ([staging-compared](../languages/terra/staging-compared.md)); shared lexical scope across stages with values copied in at definition; compartmentalised runtimes (generated code never needs the generator's GC); exotypes (layouts and methods computed lazily); eager checking of each generated fragment since 2016 | Generators are untyped Lua: no "well-typed generator ⇒ well-typed code"; Lua aggregates crossing into Terra become raw pointers baked into saved binaries; unrestricted compile-time I/O; C semantics (manual memory, implicit narrowing, UB); no sums, literals or dependent types |
| [Nix](../languages/nix/overview.md) | A lazy, pure, dynamically typed language that computes build plans; a content-addressed store of immutable results with closures, GC by reachability and atomic rollback ([store](../languages/nix/store.md)); the NixOS module system ([modules](../languages/nix/modules.md)); Nix 2.36 | The most successful deployed "infrastructure as a pure language": evaluation, build and activation kept apart; strings that carry their dependencies (string context) so inputs are collected automatically; deriving paths (`drv^out`) as typed placeholders for later-stage values; configuration as the fixed point of typed partial definitions with type-directed merge and priorities; Guix gexps as quoted build code with tracked splices | No model for mutable state, secrets or external resources with identity, the half Alchemy's engine handles; dynamic typing with errors late in lazy evaluation; references found by scanning bytes; flakes experimental for six years; no language specification |
| [CUE](../languages/cue/overview.md) | A configuration and constraint language in which types, constraints, defaults and data are values of one lattice, combined by unification (`&`); no override; v0.18.1 | Literal types, bounds, regex constraints, enums, untagged unions and record types as one concept; order-independent composition across files and teams; subsumption ("is A at least as strict as B?") as a first-class query for compatibility and policy containment; a pure core with effects in a dataflow task layer; compared with Dhall, Jsonnet, Pkl and KCL ([contrast](../languages/cue/contrast.md)) | Checking is evaluation: no static phase sees a schema before data; no recursion (2026 functions are non-recursive and experimental); subsumption allows false negatives and compares regexes textually; closedness semantics changed for eight years; evaluation can be exponential; one Go evaluator |
| [Flix](../languages/flix/overview.md) | A functional, imperative and logic language on the JVM: Hindley–Milner with effects as Boolean set formulas inferred completely, algebraic handlers, regions with `Read[r]`/`Write[r]`, first-class Datalog ([datalog](../languages/flix/datalog.md)); 0.82.2 | Effect sets with union, intersection, complement and difference (`ef - Net`); library effects with stackable "middleware" handlers (`withRetry`, `withAllowList`), the shape of Layers; effects as a supply-chain boundary (security contexts per dependency, an `effects.lock` that fails the build when a dependency's effects widen); purity reflection resolved by monomorphisation; Datalog programs as row-typed values with static stratification | JVM only, "no plans to target LLVM", no JS or Wasm; no dependent, refinement, literal or union types, no macros or code reflection; no `finally`, scopes or cancellation; `IO` is a catch-all and `FileRead` says nothing about which files; regions scope mutation but free nothing; pre-1.0 with breaking minor releases |

---

## 3. One snippet per language

One short sample from each overview, labels kept.

**TypeScript + effect**: three checked channels, failures inferred from `yield*`.

```ts
const checkout = Effect.fn("checkout")(function* (id: string) {
  const user = yield* getUser(id)
  if (user.frozen) return yield* new Frozen()
  return yield* charge(user)
})
```

**Lean 4**: a refinement is a value plus an erased proof; automation emits kernel terms.

```lean
def nine : { n : Nat // n % 3 = 0 } := ⟨9, by rfl⟩
example (a b c : Nat) (h₁ : a = b) (h₂ : b = c) : a = c := by grind
```

**Rattle**: Rust syntax, an AnTT contract; operators are proof obligations.

```rattle
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }

if items[i] == key { return Some(i); }   // in-bounds goal
i += 1;                                    // no-overflow goal
```

**Bend 2**: a human-owned law; an agent proves the same-named `def`.

```python
law comm:
  for +a: Nat
  for +b: Nat
  {add(a, b) == add(b, a) : Nat}
```

**Vine**: an inverse value is written after it is used; `IO` is one linear handle.

```vi
fn foo(~n: ~N32) { n = 123; }
pub fn main(&io: &IO) { io.println("Hello, world!"); }
```

**Blood** (Real, std 0.0.4): capabilities and errors are rows; a C symbol is an operation of a capability.

```blood
pub fn std.sys.Stdio.read_all_bytes(cap: u64) -> std.bytes.Bytes needs { std.sys.Stdio } fails { std.sys.IoError } { … }

@target(os = "linux", os = "macos", os = "wasm")
pub shareable extern service std.sys.SleepSys {
    fn usleep(us: i32) -> i32 = "usleep";
}
```

**Unison**: one `map` for pure and effectful code; deploying is calling a function.

```unison
List.map : (a ->{e} b) -> [a] ->{e} [b]

deploy = Cloud.main do
  h = deployHttp Environment.default() helloWorld
```

**Ship**: error rows and a transitive deny row.

```ship
fn task_complete(t: TaskState): TaskState errors [:already_done] =
  if t.done { error :already_done } else { { t with done = true } };

fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] =
  (acc * 31 + byte_val) % 65521;
```

**Zig**: a generic is a function returning a type; `@compileError` is a user-defined type error.

```zig
fn Matrix(comptime rows: usize, comptime cols: usize) type {
    if (rows == 0 or cols == 0) @compileError("Matrix dimensions must be non-zero");
    return [rows][cols]f32;
}
```

**Scala 3**: `${ … }` runs now, `'{ … }` is code for the next stage; capabilities in types.

```scala
inline def powerMacro(x: Double, inline n: Int): Double = ${ powerCode('x, 'n) }
def runOnNewThread[T](body: () ->{any.except[Control]} T): T
```

**Python**: a Polars expression computes nothing; it is a tree a context runs.

```python
bmi = pl.col("weight") / (pl.col("height") ** 2)
print(bmi)        # [(col("weight")) / (col("height").pow([dyn int: 2]))]
```

**C# / F#**: the target type decides whether a lambda is code or data.

```csharp
Func<int, bool>             f = num => num < 5;   // IL
Expression<Func<int, bool>> e = num => num < 5;   // a LambdaExpression object
```

```fsharp
let pred : Expr<Order -> bool> = <@ fun o -> o.Total > %threshold && o.Region = "EU" @>
```

**Wing** (real): the top level is preflight; the `inflight` closure is runtime code. Because it calls only `put`, its Lambda gets `s3:PutObject*` on the bucket and nothing more.

```wing
let bucket = new cloud.Bucket();
let queue = new cloud.Queue();

queue.setConsumer(inflight (message: str) => {
  bucket.put("wing.txt", "Hello, {message}");
});
```

Ownership and effects batch:

**Rust** (sketch, [overview](../languages/rust/assessment.md#one-representative-program)): a mutable borrow in, a shared borrow out; nothing is counted or collected.

```rust
fn complete(tasks: &mut HashMap<u32, Task>, id: u32, who: &str) -> Result<&Task, Error> {
    let task = tasks.get_mut(&id).ok_or(Error::NotFound(id))?;   // `?` returns early on Err
    task.status = Status::Done { by: who.to_owned() };
    Ok(task)                                                     // a borrow tied to `tasks`
}
```

**Swift** (real, Foundation docs): a macro turns a closure into a `Codable`, translatable expression tree; the closure body never runs.

```swift
let messagePredicate = #Predicate<Message> { message in
    message.length < 100 && message.sender == "Jeremy"
}
```

**Hylo** (real, introduction, abridged; Specified until strings exist in `hylo-new`): a subscript *projects* one of its arguments; no lifetimes, no stored reference.

```hylo
subscript longer_of(_ a: inout String, _ b: inout String): String {
  if b.count() > a.count() { yield &b } else { yield &a }
}
emphasize(&longer_of[&x, &y])
```

**Vale** (real, guide "Higher RAII", abridged to three lines): withholding `drop` makes a struct linear; it must reach a destroyer, which may take arguments and return values.

```vale
#!DeriveStructDrop
struct Spaceship { name str; fuel int; }
fuel = (ship).destroyShip(true);     // must be called: no automatic drop exists
```

**Koka** (real, book; `samples/learn/fip.kk`): a handler that resumes twice, and a pure function checked to run in place on a unique list.

```koka
fun choice-all(action : () -> <choice|e> a) : e list<a>
  with handler
    return(x)    [x]
    ctl choice() resume(False) ++ resume(True)
  action()

fip fun rev-acc( xs : list<a>, acc : list<a> ) : list<a>
  match xs
    Cons(x,xx) -> rev-acc(xx, Cons(x,acc))
    Nil        -> acc
```

**OxCaml** (real, parallelism tutorial; OxCaml · Stable): modes beside types. A `portable` function may run on another domain; a `contended` argument may be shared, so its mutable fields are off limits.

```ocaml
val price : t @ contended -> float @@ portable
```

**ATS** (real, book ch. 9 and 12): types indexed by a separate static language; a proof (`FACT(n, r)`) travels left of `|` and is erased before C.

```ats
fun g1int_add {i,j:int} (int i, int j): int (i+j)
fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r)
```

**Move** (real, Sui Move Book): a type with no abilities can't be copied or dropped; only its module can destroy it.

```move
public struct Request {}                         // no abilities: a "hot potato"
public fun confirm_request(request: Request) {
    let Request {} = request;                    // the only way to get rid of it
}
```

**SPARK** (real, User's Guide): a range, executable-and-provable contracts, and a checked list of the state the procedure touches.

```ada
procedure Add_To_Total (Incr : in Integer) with
  Pre     => Incr >= 0 and then Total in 0 .. Integer'Last - Incr,
  Post    => Total = Total'Old + Incr,
  Global  => (In_Out => Total),              --  may read and write Total, nothing else
  Depends => (Total =>+ Incr);
```

**Effekt** (real, tour "Captures"): a boxed function's type lists what it captured; a scheduler demands none.

```effekt
def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = <>
// parallel(box { () => println("Hello, ") }, box { () => println("world!") })
//   rejected: both boxes capture {io}, the parameters require {}
```

Provers, specification and language-oriented batch:

**Idris 2** (real, Brady 2021 §3.1): a quantity on every binder. The `0`s are erased and checked; the `1` makes `duplicate x = (x, x)` a type error ("There are 2 uses of linear name x").

```idris
append : {0 n : Nat} -> {0 m : Nat} -> {0 a : Type} ->
         Vect n a -> Vect m a -> Vect (n + m) a
duplicate : (1 x : a) -> (a, a)
```

**Agda** (from the [overview](../languages/agda/assessment.md#2-the-logic-is-chosen-per-module), Cubical Agda): with `--cubical`, function extensionality is a one-line definition, not an axiom; the logic is chosen per module.

```agda
funExt : ∀ {ℓ} {A : Set ℓ} {B : A → Set ℓ} {f g : (x : A) → B x} →
           ((x : A) → f x ≡ g x) → f ≡ g
funExt p i x = p x i
```

**Rocq** (sketch, overview): a specification as a type, an audit of what the proof rests on, and extraction that deletes the proof.

```coq
Definition double_spec (n : nat) : spec n := exist _ (double n) (double_ok n).
Print Assumptions double_spec.        (* "Closed under the global context": no axioms *)
Extraction double_spec.               (* let double_spec n = double n  — the proof is gone *)
```

**F\*** (the refinement from the [overview](../languages/fstar/assessment.md#1-refinement-types-proved-by-smt-with-no-proof-terms); the Pulse function real, `PulseTutorial.Ref.fst`, body joined onto one line): a refinement Z3 proves, and a GC-free Pulse function whose specification says which memory it owns.

```fstar
let incr5 (x:int) : y:int{y = x + 1} = x + 1
```

```pulse
fn swap u#a (#a: Type u#a) (r0 r1:ref a)
requires pts_to r0 'v0
requires pts_to r1 'v1
ensures pts_to r0 'v1
ensures pts_to r1 'v0
{ let v0 = !r0; let v1 = !r1; r0 := v1; r1 := v0; }
```

**Dafny** (real, Reference Manual §6.4.3 and §12.5.2, abridged): the exponential definition is the spec, only the loop is compiled, and the lemma needs no proof text.

```dafny
function Fib(n: nat): nat {
  if n < 2 then n else Fib(n - 2) + Fib(n - 1)
} by method { /* loop with invariant x == Fib(i) && y == Fib(i + 1) */ }

lemma FibProperty(n: nat)
  ensures Fib(n) % 2 == 0 <==> n % 3 == 0
{ }   // automatic induction + Z3
```

**Cedar** (real, `tinytodo/policies.cedar` and `Cedar/SymCC.lean`, abridged): a policy over a typed request, and a decision procedure that answers "does this set grant anything the other does not?" with a concrete counterexample.

```cedar
permit (principal, action == Action::"GetList", resource)
when { principal in resource.readers || principal in resource.editors };
```

```lean
/-- Returns `none` iff every input allowed by `ps₁` is allowed by `ps₂` … Otherwise returns
an input `some env` that is allowed by `ps₁` but denied by `ps₂`. -/
def implies? (ps₁ ps₂ : Policies) (εnv : SymEnv) : SolverM (Option Env)
```

**TLA+ / Quint** (real, `two_phase_commit.qnt`, abridged; commands sketched from the CLI manual, not run): an action is a guarded relation between two states; the same spec goes to a simulator, an SMT bounded checker, an explicit-state checker and Lean.

```quint
action decidesOnCommit = all {
  coordinatorStage == Working,
  votes == participants,
  coordinatorStage' = Committed,
  messages' = messages.union(Set(CoordinatorCommit))
}
invariant consistency = tuples(participants, participants).forall(((p1, p2)) =>
  not(stages.get(p1) == Committed and stages.get(p2) == Aborted))
```

```sh
quint run    two_phase_commit.qnt --main two_phase_commit_3                # random simulation
quint verify two_phase_commit.qnt --main two_phase_commit_3                # Apalache, SMT, 10 steps
quint verify --backend tlc  two_phase_commit.qnt --main two_phase_commit_3 # exhaustive explicit-state
quint verify --backend veil two_phase_commit.qnt --main two_phase_commit \
  --proofs two_phase_commit_proofs.lean --invariants consistency           # Lean, every set of participants
```

**P** (real, `PSpec/BankBalanceCorrect.p`, abridged): a specification is an observer machine; a `hot` state must eventually be left, which is liveness without temporal logic.

```p
spec GuaranteedWithDrawProgress observes eWithDrawReq, eWithDrawResp {
  var pendingWDReqs: set[int];
  start state NopendingRequests {
    on eWithDrawReq goto PendingReqs with (req: tWithDrawReq) { pendingWDReqs += (req.rId); }
  }
  hot state PendingReqs { /* on eWithDrawResp: remove; goto NopendingRequests when empty */ }
}
```

**Haskell** (real, Servant tutorial): an HTTP API is a type; a type family computes the handler types, and `client` reads the same type the other way.

```haskell
type API = "position" :> Capture "x" Int :> Capture "y" Int :> Get '[JSON] Position
      :<|> "hello" :> QueryParam "name" String :> Get '[JSON] HelloMessage

position :<|> hello = client api
-- position :: Int -> Int -> ClientM Position
```

**Racket / Rosette** (real, Rosette Guide §2.3, abridged): the program runs on symbolic 32-bit values, and `verify` returns the classic midpoint-overflow counterexample as a first-class model.

```racket
(define (bvmid lo hi) (bvsdiv (bvadd lo hi) (int32 2)))
(define-symbolic l h int32?)
> (verify (check-mid bvmid l h))
(model [l (bv #x394f0402 32)] [h (bv #x529e7c00 32)])
```

Web, staging, infrastructure and data batch:

**Ur/Web** (real, `demo/form.ur`, abridged; type from [typed-web §2](../languages/urweb/typed-web.md#form-fields-and-handlers)): the form's field rows decide the handler's type; a missing, extra or mistyped input is a compile error.

```ur
fun main () = return <xml><body><form>
  <textbox{#A}/> <textbox{#B}/> <checkbox{#C}/>
  <submit action={handler}/>
</form></body></xml>
(* handler : {A : string, B : string, C : bool} -> transaction page *)
```

**Links** (real, REPL output and Lindley & Cheney 2012 §1.3): "can become one SQL query" is an effect; a predicate that calls a recursive function is rejected at the call site.

```links
links> fun (e) {query {e}};
fun : ([(|a::Base)]) -> [(|a::Base)]
```

```
filterEmployees(λe. (e.salary < 20000))          -- one SQL query
filterEmployees(λe. primes(e.salary) > 2000)     -- type error: primes is wild
```

**PureScript** (real, `purescript-payload` README, abridged): a URL template is a type-level string parsed by instance resolution; the handler's record type must match it, and server and client come from the one spec.

```purescript
spec :: Spec {
  getMessages :: GET "/users/<id>/messages?limit=<limit>" {
    params :: { id :: Int }, query :: { limit :: Int }, response :: Array Message }
}
getMessages :: { params :: { id :: Int }, query :: { limit :: Int } } -> Aff (Array Message)
```

**Elixir** (real, `FLAME` moduledoc, abridged): a closure, with what it captured, runs on a freshly booted copy of the application; on the wire it is the defining module's MD5, a function index and the captured terms.

```elixir
FLAME.call(MyApp.FFMpegRunner, fn ->
  System.cmd("ffmpeg", ~w(-i #{vid.url} -s 720x480 -c:a copy #{path}))
  VideoStore.put_file!("videos/#{path}", path)
end)
```

**Julia** (real, manual "World age", the two `@show` lines dropped): a method defined at run time is invisible to code already running in an older world, until a top-level boundary or `invokelatest`.

```julia
julia> begin
           Core.eval(@__MODULE__, :(f() = 1))
           f()
       end
ERROR: MethodError: no method matching f()
The applicable method may be too new: running in current world age 38452, while global world is 38453.
```

**Terra** (real, `docs/index.md`, line breaks joined): Lua runs first and builds a specialised Terra function from quotes (`` ` ``) and escapes (`[…]`); the compiled function runs with no Lua.

```lua
function makePowN(N)
    local function emit(a,N)
        if N == 0 then return 1 else return `a*[emit(a,N-1)] end
    end
    return terra(a : double) return [emit(a,N)] end
end
```

**Nix** (sketch, condensed from the NixOS manual's `locate` module in the [overview](../languages/nix/assessment.md#one-representative-program)): a module declares a typed option and defines options other modules declared; `${pkgs.findutils}` records a build input in the string's context; `mkIf` keeps the module's shape known before `config` is.

```nix
{ config, lib, pkgs, ... }: {
  options.services.locate.enable = lib.mkOption { type = lib.types.bool; default = false; };
  config.systemd.services.update-locatedb.script = "exec ${pkgs.findutils}/bin/updatedb";
  config.systemd.timers.update-locatedb = lib.mkIf config.services.locate.enable { wantedBy = [ "timers.target" ]; };
}
```

**CUE** (real, spec "Bounds", and the policy file from the [overview](../languages/cue/assessment.md#one-representative-program) joined onto one line): bounds, types and data are values of one lattice; `&` is their meet, and a conflict anywhere is bottom with both positions.

```cue
>=0 & <=7 & >=3 & <=10  // >=3 & <=7
2.5 & int & >1 & <5     // _|_
App: { memory: >=1024 & <10240, replicas: >=2, replicaMem: memory/replicas & >=1024 }
```

**Flix** (real, book `effect-polymorphism.md` and `filesystem.md`; the `run` line abridged): effects are set formulas with union and difference; a middleware handler narrows a capability at run time.

```flix
def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2) = x -> g(f(x))
def onClick(listener: KeyEvent -> Unit \ (ef - Block), ...): ...

run { FileSystem.read("/tmp/safe/data.txt") } with FileSystem.withAllowList(Nel.singleton("/tmp/safe"))
```

---

## 4. Cross-cutting themes

Sixteen ideas that recur across languages and perspectives (the eleventh added with the ownership-and-effects batch, the twelfth and thirteenth with the provers, specification and language-oriented batch, the fourteenth to sixteenth with the web, staging, infrastructure and data batch). Each lists who shows it and where the comparison lives; a language absent from a theme has nothing notable on it (the per-perspective documents hold the full matrices).

### 4.1 Effects as capabilities in the signature

```
effect   Effect<A, E, R>                    R = set of service keys
Unison   a ->{g, Abort} b                   ability row on every arrow
Koka     (list<a>, a -> e b) -> e list<b>   inferred row, polymorphic tail; handlers found dynamically
Effekt   Unit / { Yield[Int] }              required capabilities; handlers bound lexically
         () => Unit at { io }               capture set on a boxed (first-class) function
Blood    needs { … } fails { … }            rows (Real); layers answer them, no resume
Ship     effects [...] errors [...] forbid [...]
Scala    () ->{any.except[Control]} T       capture sets
OxCaml   Handler.t @ local -> 'a t -> 'a    a zero-cost "inside some handler" token; effects untyped
Swift    async throws(DeployError)          two fixed keywords; one thrown type
ATS      :<!exnwrt>                         four fixed effects (ntm, exn, ref, wrt) as tags, no handlers
SPARK    Global => (In_Out => Total)        checked per-object read/write list, generated if absent
Move     acquires Counter / aborts_if …     storage access (now optional) and abort conditions
Rust     async / const / unsafe / Result    separate colours, no effect polymorphism
Zig      fn f(io: std.Io, a: Allocator)     authority passed by hand
Vine     &IO with no Fork, no Drop          one linear world token
Wing     inflight (str): void               phase only; permissions inferred outside the type
F*       Tot / GTot / Nd / Div / ST / Ex / Tac  a lattice of labels, binds and lifts inserted; no handlers
Quint    pure def / def / nondet / action / temporal   modes, inferred and checked
Dafny    reads r  modifies m  decreases *   frames as "what it touches"; divergence declared, contagious
Idris 2  App es a, (1 _ : ATM s) -> L …      exception list as a library; linear handles indexed by state
Haskell  IO, STM a, mtl classes, libraries   eight effect libraries disagree on scoped operations; STM a = TVars only
Cedar    —                                  total and effect-free by design
Flix     a -> c \ (ef1 + ef2), \ (ef - Block)  effect sets as Boolean formulas (+ & ~ -), inferred completely; handlers
Links    {Choose:Bool, wild, hear:M | e}     Rémy rows with absence (Op-); `wild` = "cannot become SQL"; handlers
PureScript Effect a, Aff a; Run (r) a       the `Eff` row was removed in 2018; rows with handlers return as a library
Ur/Web   transaction a                      one monad; on the server it is a database transaction
Julia    — (inferred :consistent, :nothrow, …)  effect bits inferred for the optimiser, never in signatures
Elixir   —                                  processes, links, monitors, supervisors: effects as runtime structure
Nix, CUE — (evaluation pure)                effects in later stages (Nix build/activation) or a task layer (CUE `_tool.cue`)
Terra    —                                  C control flow; policy, if any, lives in the Lua generator
```

Lean uses monads; Rattle has no effect system, only marks desugared to one `spec`; Bend has a fixed IO monad. Blood's package manifest also bounds authority: `package.blood` grants each dependency its capabilities (`caps: []` and no FFI unless the depending package says otherwise), and `std.Unsafe` cannot be granted at all ([blood/effects](../languages/blood/effects.md#capabilities-in-the-package-manifest-real)). *Changed with Flix:* Blood is no longer the only input whose package system bounds what a dependency may do; Flix's security contexts do it from the effect types themselves (see below). Unison's Cloud uses the deployment's row as its capability set, but one coarse row. Wing has a two-valued colour (preflight/inflight) on every function type, and computes each closure's permission set (`{ bucket: ["put"] }`) by a syntactic analysis after type checking, so the set never appears in a signature and is lost through parameters and interfaces ([wing/effects §6](../languages/wing/effects.md#6-permissions-as-an-inferred-effect)).

*Added with the ownership-and-effects batch.* Koka and Effekt are the two reference designs for typed handlers and disagree on what an effect type means: Koka's row says what a function *does* and handlers are found dynamically; Effekt's set says which capabilities the caller must *provide*, handlers are lexical, and blocks are second-class so higher-order signatures need no effect variables ([effekt/effects §20](../languages/effekt/effects.md#20-comparison-with-koka-and-scala-3)). Two batch inputs bear on IAM. Effekt computes, with no annotation, the capture set of a boxed closure (`spawn` accepts only `at {io, async, global}`), but its built-in `io` covers every system call ([effekt/effects §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)). SPARK's `Global` is a per-object list with a mode (`Input`/`Output`/`In_Out`/`Proof_In`), generated from bodies and checked where written, with abstract state naming a group of private resources ([spark/effects](../languages/spark/effects.md#global-data-effects-as-a-checked-list)). Koka's scoped and named effects (`file<s>`, `ev<h>`) show a label indexed by an instance, the shape a per-resource grant needs ([koka/overview](../languages/koka/assessment.md#questions-it-raises)). Rust and Swift show the cost of colours without polymorphism (`async` without `reasync`; `async`/`const`/`try`/`unsafe` each splitting APIs).

*Added with the provers, specification and language-oriented batch.* Several findings bear on effects with handlers and Layers. Haskell is where typed effects were tried at scale: higher-order operations (`catch`, `local`, `listen`) give different answers in different libraries, and the 2022–2025 winners (effectful, Bluefin) are typed wrappers over `ReaderT IO` that give up multi-shot continuations for predictable semantics, the same shape as effect's `Effect<A, E, R>` ([haskell/effects](../languages/haskell/effects.md)). F\* carried weakest-precondition transformers in every effect type for ten years and removed them in August 2026 ("140 hardwired `lident` comparisons"); specifications became an implicit `squash` binder plus a result refinement ([fstar/effects](../languages/fstar/effects.md#the-2026-simplification)). Quint's modes split pure, state-reading, nondeterministic, state-updating and temporal code, and each checker exploits the split ([tla/type-system](../languages/tla/type-system.md#what-a-mode-system-buys-a-verifier)). Dafny's `reads`/`modifies` frames are SPARK's `Global` idea checked by SMT, with `{:concurrent}` meaning "empty frames" ([dafny/effects](../languages/dafny/effects.md#what-a-new-language-could-take-options)). Idris 2 separates "may this throw?" (`Path`) from "what may it throw?" (`es`), because linear resources may be held only on paths that cannot abort ([idris2/effects](../languages/idris2/effects.md#options-to-take)). Agda and Rocq have no effects in the language: `IO` is a postulate (Agda) or effects are only modelled, for instance as interaction trees (Rocq). → [effects §2.1](./effects.md#21-where-the-effect-shows-in-a-signature), [§2.14](./effects.md#214-bounding-what-code-may-do), [type-systems §2.9](./type-systems.md#29-effects-and-capabilities-in-types)

*Added with the web, staging, infrastructure and data batch.* Flix brings three things the set did not have. Its effect types are formulas over a set of effect names, so exclusion (`ef - Net`), upper bounds and disjointness are expressible and inferred, a third algebra beside Koka's rows and Effekt's capability sets ([flix/effects §2](../languages/flix/effects.md#2-effects-are-set-formulas)). Its standard library models files, HTTP, clock and processes as effects with stackable **middleware** handlers that intercept and re-raise (`withRetry`, `withCircuitBreaker`, `withAllowList`), which is the shape of a Layer that wraps a service; but handler order is semantic and untyped, there is no acquire/release or shared construction, and an allow-list narrows paths at run time while the type still says `FileSystem` ([§8](../languages/flix/effects.md#8-library-effects-and-middleware-handlers)). And it makes effect types a **supply-chain boundary**: each dependency compiles in a security context (`paranoid`, `plain`, `unrestricted`) that closes Java interop and unchecked casts, so "a package … can only do what its types and effects say it does", and `effects.lock` hashes each dependency's public effect signatures so a widened effect fails the build ([§11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)); its page calls this the closest existing design to IAM inferred from types, missing resource granularity (`FileRead` says nothing about which files). PureScript is the counter-evidence on effect rows: its `Eff` row (2014–2018) was a phantom over one runtime representation with no handlers, and was removed as "getting the effect rows to line up was sometimes quite tricky, without providing a great deal of benefit"; rows came back only as a library with handlers (`Run`) ([purescript/effects §2](../languages/purescript/effects.md#2-the-eff-row-and-why-it-was-removed)). (analysis) A row worth its inference cost needs an operational meaning: handlers (Koka, Flix, Links), compiled code, or, for Alchemy, the IAM grant each label produces. Links uses an effect label for a target test: code without `wild` may be normalised into one SQL query ([links/tiers §8](../languages/links/tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect)), the shape of "this closure may run on Lambda iff its row is inside Lambda's capabilities". Julia infers an effect lattice for every call (`:consistent`, `:effect_free`, `:nothrow`, `:terminates`, `:noub`, …) and uses it to fold and delete calls, but no signature can require it and `@assume_effects` overrides it unchecked ([julia/effects §5](../languages/julia/effects.md#5-the-compilers-effect-analysis)). Ur/Web has one effect, `transaction`, which on the server is a database transaction: it retries on serialisation failure, and messages and FFI actions are released only at commit ([urweb/effects](../languages/urweb/effects.md#2-server-transactions-are-database-transactions)). Elixir has no effect types and puts effects in runtime structure instead: supervisors start children in order, stop them in reverse and restart them, which its page sets beside effect's `Layer` + `Scope` ("supervisors restart but do not type dependencies; Layers type dependencies but do not restart", [elixir/effects §4](../languages/elixir/effects.md#compared-with-effect-ts-layer-and-scope)). Nix and CUE keep evaluation pure and push effects to later stages (§4.16) or a dataflow task layer whose readiness rule is "inputs are concrete" ([cue/effects](../languages/cue/effects.md)); Terra's object language has no effects. → [effects §2.1](./effects.md#21-where-the-effect-shows-in-a-signature), [§2.14](./effects.md#214-bounding-what-code-may-do)

### 4.2 Foreign code as a capability or a named axiom

| Who | How the trust boundary shows |
| --- | --- |
| Blood | A C symbol is an `extern service` operation, so it sits in `needs`; `shareable` declares it thread-safe; a manifest's `ffi.symbols` lists the symbols a package may bind, and the `std.Unsafe` capability is never granted to `main` |
| C# 15 | `unsafe` becomes an obligation that propagates to callers |
| Lean | `native_decide`, `bv_decide`: one axiom per call, visible to `#print axioms` |
| Rattle | Foreign contracts are axioms; no theorem covers the executable |
| Bend 2 | A proof that depends on foreign code fails the gate |
| Wing | `extern` signatures are "assumed"; extern code cannot use lifted resources, so it never requires a permission |
| Rust | `unsafe` blocks are scoped proof obligations behind safe APIs; only two rows of its verification trust ledger end in a small kernel ([rust/verification §16](../languages/rust/verification.md#16-the-trust-ledger)) |
| Swift | `unsafe expr` under strict memory safety marks each trust site as an audit trail |
| SPARK | `SPARK_Mode => Off` hides a body from proof; the User's Guide publishes a numbered list of assumptions (`[SPARK_EXTERNAL]`, `[SPARK_FLOATING_POINT]`, …) the proofs rest on, in prose ([spark/verification §14](../languages/spark/verification.md#14-the-trusted-base-and-the-assumptions-list)) |
| ATS | `praxi`/`extern prfun` axioms and `$UNSAFE.cast*` are silently trusted; no axiom tracking |
| Effekt | An `extern` declares its captures (default `io`); the annotation is trusted, and a release had to "fix dishonest captures" in the stdlib |
| Move | The other direction: code arriving from anyone is re-checked by the on-chain bytecode verifier, so the source compiler is outside the trusted base |
| Rocq | `Print Assumptions` lists axioms and switched-off checks (guard, positivity, universes); `vm_compute`/`native_compute` are trusted by the kernel but not listed; `Extract Constant`/`Extract Inductive` mappings are unchecked ("theoretically possible to build nat values larger than max_int") |
| Quint → Lean (Veil) | A proof is accepted "on Lean's standard axioms alone"; `--trust-smt` must be passed to count SMT answers the kernel did not check; a `sorry` never counts |
| Idris 2 | `believe_me`, `assert_total`, `assert_linear` are marked `%unsafe` for editor highlighting, not tracked; one foreign declaration carries one specifier per backend |
| Agda | `--safe` per module forbids known-unsafe features; no per-theorem list; SMT results (Schmitty) become anonymous postulates |
| F\* | `--report_assumes error` stops silent admits; no per-theorem axiom list; Z3's answers are trusted |
| Dafny | `{:axiom}`, `{:verify false}` and extern contracts compile without the verdict carrying them; `expect` assumes for the verifier and checks at run time; `dafny audit` lists them |
| Liquid Haskell | `lazy`, `assume` and global `invariant` are unchecked; a `lazy` definition of type `{ false }` "effectively makes all checks in the rest of the module to pass" |
| Racket | Contracts with blame at every typed/untyped boundary; Rosette's unlifted constructs escape to the concrete interpreter and "may silently give wrong answers"; Turnstile marks axioms |
| P | Foreign functions are black boxes to every engine and must stay deterministic |
| Cedar | The cvc5 answer and the SMT-LIB printer are trusted; the Rust implementation is differentially tested against the Lean model |
| Flix | Security contexts per dependency: `plain` and `paranoid` forbid Java interop and unchecked casts (`paranoid` also `IO`), transitively, most restrictive wins; `unsafe IO { … }` erases `IO` and "breaks the type and effect system" if misused |
| Nix | Fixed-output derivations, the "carefully controlled impurity": a fetcher gets the network, but only bytes matching a hash written in advance flow downstream |
| Ur/Web | FFI functions declared `serverOnly`/`clientOnly` in the project file, and transactional ones registered to run at commit; the FFI is the only path to raw HTML |
| Julia | `@assume_effects`, `@inbounds` and generator purity are trusted claims: "Improper use of this macro causes undefined behavior" |
| CUE | Host functions declare purity by naming (`NewPureFunc`); the 2026 design treats foreign functions as impure unless marked pure |
| PureScript, Links | A sibling `.js` file per module checked only for "the export exists" (PureScript); `unsafe sig` lets `map` be used inside queries, trusting that recursion terminates (Links) |
| Elixir, Terra | NIFs run native code in the VM's address space ("one bug crashes the node"); Terra imports C headers through an embedded Clang, with C's semantics and no checks |

The provers batch adds two points (analysis). Quint's Veil backend is the first input that makes trusting a solver an explicit flag on the check rather than a property of the tool; Lean's per-call axioms were the only precedent. Rocq shows a gap in the best-known trust report: what the kernel itself runs (its VM and native compiler) is not on the list. The web batch adds a third (analysis): Flix moves the trust boundary from the call site to the package, so whether a dependency's effect type can be believed is decided by its security context, and Nix's fixed-output derivations show the same move for data, where an impure step is allowed because its result is pinned by a hash chosen beforehand. → [runtime §8](./runtime.md#8-ffi-interop-and-trust), [verification §3.5](./verification.md#35-recording-trust-axioms-verdicts-soundness-logs)

### 4.3 Content addressing, and stable ids on top of hashes

```
Unison  definition = SHA3-512 of name-free AST; names are pointers
        → later added unique GUIDs, ServiceName, OrderedTable.named "users-v2"
Ship    stable @id + hash ladder (content_hash, def_sig_hash, check_key, closure_hash)
Blood   own "K2" store (no SQLite): content hash + a lineage that survives renames and moves;
        derived code keyed by target and trait hashes; signed bundles between stores
Rattle  ItemId = FNV hash of the path
Bend    packages published as 0x<hash>
Nix     store path = hash of the recipe (input-addressed) or of the bytes (content-addressed);
        closures, GC roots, atomic profile switch; build artefacts only, source stays in files
Dhall   import pinned by the hash of its normal form (via cue/contrast): refactors keep the hash
Elixir  a shipped closure names its module by MD5 of the whole .beam
Flix    packages.lock of SHA-256 digests; effects.lock of hashes of each dependency's effect signatures
```

Hashes make caches sound and versions exact; every store that has them also needed identities that survive edits. Unison and Ship added them later; Blood ships both parts from the start, a content hash and a lineage per definition. Durable data typed by a hash can't be read after the type changes (Unison). None of the ownership-and-effects batch has a content-addressed store. Move identifies code by address + module + name and stores closures as that identity plus the BCS of their captures, so an upgrade may change a persistent function's body under the same identity ([move/runtime](../languages/move/runtime.md#serialization-of-values-and-closures)); Hylo's module archives are a cache keyed by interface hash; a third-party ATS tool (bats) caches checker output keyed by the content of every file reached. None of the provers, specification and language-oriented batch has one either, and three of its inputs show what identity without content addressing costs. Racket's serializable closures name code by module and definition, so "if you change your program in a trivial way … all serialized continuations will be obsolete" ([racket/runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations)); a GHC static pointer is a key valid "only [for] processes launched from the same program binary" ([haskell/metaprogramming](../languages/haskell/metaprogramming.md#static-pointers)); Rocq's `.vo` digests detect inconsistency but give no early cutoff or shared cache ([rocq/tooling](../languages/rocq/tooling.md#options-and-questions)). Dafny's CLI keeps no verification cache at all, so every large project built its own ([dafny/tooling](../languages/dafny/tooling.md#what-to-leave-options)).

*Added with the web, staging, infrastructure and data batch.* Nix's store is the most widely deployed content-addressed store in the set (NixOS, Nixpkgs, Hydra), but it holds build *results*, not definitions: code lives in files and Git, and its tooling page names "content-address definitions, not just build outputs" as what Nix lacks ([nix/tooling](../languages/nix/tooling.md#options-this-suggests)). Its store shows both identity schemes side by side and their trust consequences: an input-addressed path is known before building (so caches can be asked for it) but only a signature says the bytes really came from the recipe; a content-addressed path can be checked by anyone but cannot say how it was made ([nix/store §6](../languages/nix/store.md#trust-is-a-policy-not-a-proof)). Dhall, read through CUE's contrast page, hashes the *normal form* of an import, so a refactor that preserves meaning keeps the hash: content addressing by meaning ([cue/contrast](../languages/cue/contrast.md#what-each-chose-differently)). Two more inputs show identity without per-definition hashes and its cost: an Elixir closure names its module by an MD5 of the whole `.beam`, so editing any function in the module invalidates every closure the old version created ([elixir/runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is)); Links names code in shipped continuations by IR variable id, so any redeploy that renumbers them makes in-flight continuations fail or resolve to different code ([links/tiers §4.3](../languages/links/tiers.md#43-versions-and-redeploys)). Ur/Web shows the stable-name half alone: tables, handlers and cookies get external names from their module path, a logical-ID scheme ([urweb/typed-web §8](../languages/urweb/typed-web.md#8-names-from-module-paths-and-encapsulated-resources)). PureScript (registry tarballs with SRI hashes), Julia (manifest pinned by git tree hash), Flix (digest lock files) and CUE (modules as OCI blobs) hash packages, not definitions. → [tooling §2.2](./tooling.md#22-identity-and-hashing), [§2.3](./tooling.md#23-incremental-checking-and-early-cutoff), [type-systems: structural vs nominal](./type-systems.md#structural-vs-nominal-identity-vs-hashing)

### 4.4 Pure semantics, in-place execution

| Mechanism | Who |
| --- | --- |
| Exact RC, reuse when the count is 1 (FBIP) | Lean |
| Perceus: precise RC inserted by the compiler, drop-guided reuse, `fip`/`fbip` checks (warnings) that a function runs in place given unique inputs; constructor contexts | Koka |
| Static modes (`@ unique` → in-place loop, `heap: 0` testable) | Ship |
| Modes over a GC: local values on a stack region, `[@zero_alloc]` checked after optimisation; uniqueness for in-place overwrite type-checks but is **not compiled** (Alpha) | OxCaml |
| Affine values + RC only on "hot" shared `Data` | Bend 2 |
| Ownership + borrows, linear by default | Rattle |
| Ownership + borrows, affine by default, lifetimes checked at compile time | Rust |
| Mutable value semantics: no stored references, `let`/`inout`/`sink`/`set` conventions, projections, destruction at last use | Hylo (mostly Specified / Implemented (old)) |
| Value types over ARC + copy-on-write; opt-in `~Copyable`/`~Escapable` | Swift |
| Single owners + run-time generation checks on every other reference; `pure` freezes pre-existing data | Vale (archived); Valen: compile-time group borrowing |
| Linear proofs of memory (`T @ L` views) erased before C | ATS |
| Single-writer/multiple-reader pointer ownership so the prover models a pointer as a value | SPARK |
| No heap: values are trees, references second-class | Move |
| Single owners, read-borrow / `mut` / `move` parameters, borrows returned as `-> view T from { p }`, `linear`, arenas as a provided service, narrow RC (Real) | Blood |
| Mutation is rewiring a net | Vine |
| `Span<T>` / `ref struct` with checked lifetimes | C# |
| RC'd segmented stacks on native, host GC on JS | Effekt |
| Separation logic per program: `pts_to` with fractional permissions, frames inferred, ownership exact at every exit; extracted to C or Rust with no runtime | F\* (Pulse) |
| Lean-style RC for the functional fragment (Cherry); builds the F\* compiler | F\* |
| RC with eager frees and reuse when a run-time count is 1; quantity `1` not used | Idris 2 (RefC, experimental) |
| Linear arrows (`%1 ->`) license in-place arrays and off-heap pools; the GC still frees the heap | Haskell |
| Linear types for unaliased data, verified aliasing for the rest | Dafny (Linear Dafny; never adopted upstream) |
| Persistent arrays with rerooting: O(1) on the newest version, no uniqueness analysis | Rocq (kernel) |
| Eager deep copy on every assignment and send; no data references | P |
| A bump heap per request, reset at the end (or on abort and retry); nested regions around sub-expressions whose *type* has no pointers; no GC, no RC; long-lived state only in SQL | Ur/Web (server; the browser side uses JS's GC) |
| Per-process heaps, each with its own copying GC (no write barrier, since terms are immutable); copy on send; a process's whole heap freed when it exits; RC only for large binaries | Elixir (BEAM) |
| `isbits` inline layout for immutable pointer-free values, escape analysis and specialisation to avoid boxing, under a tracing GC | Julia |
| Regions that type and confine mutation (`Read[r]`/`Write[r]` vanish at scope end) but free nothing | Flix (JVM GC); PureScript's `ST` is the same idea on JS |
| Manual `malloc`/`free` plus `defer`; a GC'd generator (Lua) that is absent from saved binaries | Terra |
| Host GC, no annotations (Links, PureScript, CUE's Go evaluator); Boehm GC for the evaluator, and the store as a second "heap" of files collected from roots | Links, PureScript, CUE; Nix |

Six GC-free answers in the original thirteen. The ownership-and-effects batch deepens two of them (static ownership: Rust, Hylo, SPARK; RC: Koka with reuse, Swift with copy-on-write), adds three further mechanisms (run-time-checked references: Vale; erased proofs of ownership: ATS; no heap: Move), and gives the strongest evidence for GC-avoidance inside a GC language (OxCaml). Still no input runs RC-with-reuse on a JS target: Koka's JS backend keeps the semantics but every reused cell allocates ([koka/memory §15](../languages/koka/memory.md#15-other-targets)). Two batch results bear on the order of work (analysis): OxCaml took "uniqueness types first, reuse later" and reuse is still not compiled; Koka took "RC first, uniqueness invisible" and reuse works but one extra reference silently copies a structure.

*Added with the provers, specification and language-oriented batch.* One further GC-free mechanism: F\*'s Pulse proves ownership per program in a separation logic (leaks allowed, nothing checked at run time), and F\* offers it beside GC and RC tiers that meet only at extraction ([fstar/memory](../languages/fstar/memory.md#19-takeaways-as-options)). The dependently typed provers otherwise leave memory to a host: Agda (GHC or JS GC), Rocq (OCaml's GC after extraction; CertiRocq's GC is a hypothesis of its correctness theorem), Idris 2 (Chez's GC by default). Idris 2 is the clearest evidence that linearity in the types does not by itself pay for memory: quantities are dropped before code generation, and RefC's reuse comes from run-time counts, not from quantity `1` ([idris2/memory](../languages/idris2/memory.md#19-takeaways-as-options)). Its page frames the choice as linear ("will be used once") vs unique ("nobody else holds it"), and names the combination as research (Granule's "Entente Cordiale", Koka's FP²).

*Added with the web, staging, infrastructure and data batch.* One further GC-free mechanism, and the one closest to Alchemy's request-scoped runtimes: Ur/Web's server resets a bump heap after each request and frees pointer-free sub-computations early, with no annotations, sound because the language is pure and keeps all long-lived state in the database ([urweb/memory §19](../languages/urweb/memory.md#19-takeaways-as-options)). Its page notes this makes Ur/Web a deployed exception to MLKit's lesson that pure region inference needs a GC fallback, and the primer now says so. The price is in the compiler: closures and polymorphism are specialised away, so some well-typed programs do not compile, and the same source follows different memory rules on its JavaScript side. Elixir shows a different route to "no global GC": isolation instead of sharing, per-process heaps freed in one step when a process dies, data-race freedom with no type discipline; its page asks whether per-actor heaps could be managed by RC or regions on a native target ([elixir/memory §19](../languages/elixir/memory.md#19-takeaways-as-options)). Flix's regions are a warning about vocabulary: they confine mutation so a function that sorts in place stays pure, but nothing is freed at the end; its page poses pairing the same `region rc { }` with real deallocation as an open question. Julia shows how far layout plus specialisation goes under a GC (arrays of records with no per-element allocation). Terra's split, a GC'd generator producing code with no collector, is safe only if what crosses between them is checked, which Terra does not do (§4.7). Still no input runs RC with reuse on a JS target; Ur/Web and Links use the host GC there, and PureScript copies on every record update. → [memory](./memory.md), [runtime §2](./runtime.md#2-memory-models), [§4](./runtime.md#4-in-place-updates-of-immutable-values), [type-systems §2.8](./type-systems.md#28-ownership-linearity-quantities-and-modes)

### 4.5 Untrusted search, trusted check

```
Rattle  borrowck (untrusted) ─▶ derivation (untrusted) ─▶ proof-terms ─▶ AnTT checks
        also: register allocation, O3 passes, ring/linarith solvers
Lean    parser, macros, elaborator, tactics, deriving ─▶ kernel re-checks every declaration
        grind closes goals with ordinary proof terms; lake comparator replays in other kernels
Bend    bend.ts (fast, unproved) ─▶ --verdict recheck in a Lean-proved kernel
Move    source compiler (untrusted) ─▶ bytecode verifier on chain re-checks types, linearity, references
        WP spec inference and agents write specs ─▶ the prover re-verifies them "from scratch"
Rust    rustc + borrowck (trusted) ─▶ Aeneas: pure Lean model ─▶ agent-written proofs ─▶ Lean kernel
Rocq    notations, unification, type classes, Ltac/Ltac2/SSReflect/Elpi, plugins ─▶ proof term
        ─▶ kernel (~36k lines incl. its VM and native compiler) ─▶ rocqchk re-checks .vo files
F*      elaborator, unifier, tactics (untrusted since Nov 2026) ─▶ Core VC generator (~59k lines)
        ─▶ SMT encoding ─▶ Z3 says unsat                         no proof term, no kernel
Quint   simulator, Apalache (SMT), TLC ─▶ Veil ─▶ Lean kernel; SMT answers count only with --trust-smt
Cedar   Rust evaluator, validator, symbolic compiler ─DRT─▶ Lean model (proofs kernel-checked)
        symbolic compiler (proved sound and complete) ─▶ cvc5 says unsat   solver trusted
Agda, Idris 2, Dafny, Liquid Haskell, Rosette, P: the checker or the solver is the trusted base
```

Most of the ownership-and-effects batch sits on the trusting side: Rust's borrow checker, Swift's OSSA checks, Hylo's abstract interpreter and SPARK's GNATprove produce verdicts, not checkable objects, and SMT tools (Verus, Creusot, Move Prover, GNATprove) return a solver's yes. Move shows the "second line" idea in production and its limits: the verifier itself is unverified, and a 2023 control-flow-graph flaw (found by Zellic in a pre-mainnet audit) let a value without `drop` be discarded; the Aptos and Sui provers now put experimental Lean backends behind SMT ([move/verification](../languages/move/verification.md#verifier-and-vm-bugs)). Rust's Aeneas path is the batch's one large kernel-checked result.

*Added with the provers, specification and language-oriented batch: where trust breaks.* The four provers give a public record of failures, and they fail in different places. Rocq has the de Bruijn architecture and still lists about 110 critical bugs since 8.0; about 21 are in the kernel's syntactic guard condition, five cumulativity bugs were fixed in December 2026, many found that year by AI-assisted review; and `rocqchk` "mostly re-runs the same code", so it cannot catch a shared bug ([rocq/verification](../languages/rocq/verification.md#options-and-questions)). Agda (~100 historical `false` issues) and Idris 2 (12 open) trust their whole checker, and Agda's case trees, unifier, coverage and termination checkers are all in it. F\* moved in 2026 from "everything is trusted" to a separate Core checker, and fixed nine soundness bugs that year, some found by an AI model. Rocq's page draws the option (analysis there): if agents generate proofs, the kernel faces an adversary, so convenience features in the kernel (guard extensions, VM casts, cumulativity) could be disabled or re-checked for agent-produced proofs.

*Added with the web, staging, infrastructure and data batch.* None of its languages has a kernel; each trusts its one compiler or evaluator. Their formal work covers calculi, not implementations: Featherweight Ur in Coq, a dozen Links calculi with paper proofs ("none is mechanised or checked against the OCaml implementation", [links/verification](../languages/links/verification.md#6-options-this-suggests)), Elixir's type system proved sound on a core calculus, Flix's 2025 Boolean-qualifier calculus mechanised in Rocq, formal models of Julia's subtyping (undecidable, 2024) and world age, Terra Core's staging semantics. Nix contributes a different kind of second check: reproducibility verified by independent rebuild (69–91% bitwise across 2017–2023 Nixpkgs snapshots, rebuildability over 99%), and a store manual that separates "named by content" (anyone can check) from "produced by this recipe" (only trust or a rebuild can say) ([nix/verification](../languages/nix/verification.md#options-this-suggests)). (analysis) That separation is the deploy-time counterpart of a proof's axiom list. → [verification §3.6](./verification.md#36-untrusted-search-proved-check), [§3.4](./verification.md#34-kernels-and-trust), [runtime §10](./runtime.md#10-verified-compilation)

### 4.6 Laws and contracts in the program

| Who | Spec form | Who writes what |
| --- | --- | --- |
| Bend 2 | `law` + same-named `def` | LAWS.bend human, PROOF.bend agent |
| Rattle | `requires`/`ensures`/IO clauses → one `spec` | Humans read `src/` + `specs/`; agents write `proofs/` |
| Lean | Theorems, subtypes, `@[spec]` triples | — |
| Ship | `ensure` (runtime; static for constants); `Domain.Prove` grades | — |
| Blood | `type T = uN where …` refined integers; `requires`/`ensures \|r\|` (~380 `requires` in public code); each proved, refuted as a compile error, or kept as a trap | — |
| SPARK | Ranges and predicates on types; `Pre`/`Post`/`Contract_Cases`, ghost code with assertion levels, lemmas; contracts run under `-gnata` and are proved by GNATprove | A team picks a level per unit (stone → platinum); a proved unit may call a tested one whose `Post` was executed during tests ([spark/levels](../languages/spark/levels.md#the-ladder)) |
| Move | `spec` blocks: `requires`/`ensures`/`aborts_if` (a biconditional), `modifies`, struct and global invariants, schemas; 2.4 adds proofs and lemmas | 2026: agents plus weakest-precondition inference write specs; a fresh prover re-checks, and weakening constructs are rejected ([move/verification](../languages/move/verification.md#spec-inference-and-agents)) |
| Rust | Not in the language (`core::contracts` nightly only); seven external tools, seven spec dialects (Verus, Creusot, Prusti, Kani, Aeneas, Flux, …) | SymCrypt: agents wrote the Lean proofs, the kernel checked them; Verus needs a "cheat checker" |
| ATS | Indexed types; total proof functions (`prfun`) and dataprops left of `\|`, erased | Programmers by hand; most library code avoids proofs |
| Koka, OxCaml | `fip`/`fbip` allocation claims (warnings); OxCaml `law_?` (Alpha, "Laws are not supported yet") | — |
| Dafny | `requires`/`ensures`/`invariant`/`decreases`/`reads`/`modifies`, ghost code, `function … by method`, subset types; lemmas often with empty bodies | Programmers; agents do best here of any verifier (82% on the 2025 vericoding benchmark, Lean 27%); benchmarks had to build auditors against `assume false` and `{:verify false}` |
| F\* | Refinement types `x:t{p}`, `Lemma` = total function returning a proof, `requires`/`ensures` as a `squash` binder and result refinement; Pulse `requires`/`ensures` over owned memory | 2026: agents at the 100,000-line scale; rubrics (dependently typed interfaces) are what humans review ([fstar/verification](../languages/fstar/verification.md#6-ai-assisted-proof)) |
| Liquid Haskell | `{-@ x:{v:Int \| v > 0} -> … @-}` in comments; measures; reflection + PLE turn Haskell functions into proofs; refinements of local binders inferred from qualifiers | About 2 lines of spec per function and 3.5% hints on library code (2014); functional correctness costs about as much spec as code (POPL 2018) |
| Idris 2, Agda | Theorems as types, proofs as total programs built in holes; Idris laws often left out of interfaces | Humans with editor commands (case split, refine, proof search) |
| Rocq | Theorems with tactic proofs (Ltac, Ltac2, SSReflect); program logics (Iris) as libraries | Expert teams; CompCert, Iris, Fiat-Crypto |
| TLA+ / Quint, P | `invariant`, `observation`, temporal properties; P `spec` monitors with `hot` states | Engineers write invariants on small instances, rarely liveness, rarely proofs ([tla/practice](../languages/tla/practice.md#what-engineers-specify)) |
| Cedar | Theorems about an executable Lean model (default deny, forbid overrides permit, validator soundness, slicing) | The language team, not policy authors; policy authors get push-button analyses |
| Racket | Contracts with blame (`->i`, dependent); Rosette `assert`/`assume` with blame for the program vs the caller | — |
| CUE | Constraints are values (`replicaMem: memory/replicas & >=1024`), checked by unifying with concrete data; subsumption (`Value.Subsume`) answers "at least as strict as?" with allowed false negatives | Several teams write schema, policy and data in separate files; everything must hold at once |
| Nix (modules) | `assertions` and `warnings` over the merged configuration, checked at evaluation; option types as run-time merge rules | Module authors; failures name the option and every defining file |
| Ur/Web | Properties by construction (no injection, dead links or form/handler mismatches); UrFlow access policies written as SQL queries and checked by symbolic execution (experimental flag) | Programmers write policies, not proofs |
| Flix | `@Terminates`, `@Tailrec`, exhaustiveness, static Datalog stratification; laws not checked | — |
| PureScript, Elixir, Julia | Class laws as documentation with QuickCheck law checks (PureScript); Dialyzer and property tests (Elixir); `@inferred` and JET (Julia) | Tests, not proofs |

Links (paper proofs per calculus) and Terra (a staging semantics) have no contracts in the program. Ship and Blood use facts to delete runtime checks in generated code; one mechanism serves correctness and speed. SPARK does the same at scale: after a silver-level proof, `-gnatp` compiles with the run-time checks removed ([spark/runtime](../languages/spark/runtime.md)). Blood's facts come from branch guards that dominate a check, closed by a difference-constraint solver, not SMT (Inferred, medium). The provers batch adds the "two definitions" pattern: Dafny's function-by-method compiles only the efficient body, proved equal to the spec function, and P's and TLA+'s specs are separate artefacts whose drift from the code is the main cost reported (§4.13). Liquid Haskell shows a cost specific to non-strict code: a refinement on a binder that may never be evaluated is not a fact, so sound refinements under laziness need termination checking ([haskell/liquid-haskell §4](../languages/haskell/liquid-haskell.md#4-termination-totality-and-laziness)). → [verification §2](./verification.md#2-the-same-property-side-by-side), [§3.1](./verification.md#31-spec-forms), [§3.10](./verification.md#310-ai-agent-proof-workflows)

### 4.7 One language at every stage, hermetic compile time

```
Zig    comptime: same language, same std; IO only in build.zig
Scala  inline + quotes/splices; a macro calls only compiled code
Lean   elaboration in Lean; `meta` phase with its own dependency tracking
Ship   comptime as a closed row of four read services, reads recorded in closure_hash
Blood  derivers: ordinary functions the compiler runs under a step budget, no `needs`;
       `const` eval with no `needs` and no allocation; output stored keyed by hashes (Real)
Bend   types are terms; computed types are ordinary defs
Wing   preflight: a full program at compile time whose result is a construct tree; fs, util.exec allowed
Swift  macros: separate programs the compiler runs sandboxed, no file or network access, syntax only
Rust   const fn in the const evaluator (hermetic); proc macros and build.rs: arbitrary compiled Rust
       with the compiler's file and network access; derive output not cached
Move   none; Sui `macro fun` and Aptos `inline` expand typed call-site bodies
ATS    templates resolved late by lexical scope; `#codegen2` emits source text
Racket phases: a module used at compile time is instantiated afresh per expansion, internal
       compile-time effects discarded (the separate compilation guarantee); IO still allowed;
       `#lang` makes a language a library; same code in two stages only by importing it twice
Haskell Template Haskell quotes and splices; explicit `import splice` / `import quote` (9.14);
       compile-time IO untracked
Idris 2 elaborator reflection (`%runElab`, `Elab`); compile-time file reading, not tracked
Agda   reflection in the `TC` monad; `execTC` runs allow-listed system calls, outside `--safe`
F*     the normalizer and Meta-F* (`Tac` effect, splices, typed splices); `#lang-pulse` plugs in a
       whole surface language whose output can carry a typing derivation
Rocq   Ltac, Ltac2, SSReflect, Elpi (λProlog), MetaRocq, OCaml plugins: three systems, four tactic languages
Cedar  typed partial evaluation to residual policies (staging for a policy fragment)
Dafny, P, TLA+: none beyond constant folding, module expressions or operator expansion
Terra  a separate, dynamic meta-language (Lua) builds typed object code with quotes and escapes;
       one lexical scope, values copied in at definition; full Lua IO; generated code needs no Lua
Julia  macros over `Expr`; `@generated` bodies computed from argument types; specialisation per type
       tuple as staging; `eval` under world age; generators "pure" by contract only
Elixir macros over a plain-tuple AST; a module body runs at compile time (attributes as state);
       `@after_verify` checks DSL references once all modules compile
Nix    evaluation (pure, lazy) → build (sandboxed) → activation (imperative); import-from-derivation
       mixes the first two and is forbidden in CI; Guix gexps quote build code with tracked splices
CUE    one stage: evaluation is hermetic; injection only through declared `@tag`/`@embed`
Ur/Web, PureScript, Flix: type-level computation (rows, classes, Boolean formulas) only; no compile-time
       execution of user code; Flix's purity reflection is resolved by monomorphisation
Links  none; the query compiler reads closures' IR at run time
```

Blood's November sketch of a type-returning function (`fn route(path: str) -> Type`) did not ship; Blood computes no types at all, so it now sits with the hermetic side, not the type-computation side. Hermeticity is what makes compile-time results cacheable; Lean, Scala macros, F# type providers, Bun macros, Wing preflight, Rust's proc macros and `build.rs`, Terra's Lua and Elixir's module bodies allow arbitrary IO. Swift is the clearest hermetic macro system in the set, and pays for it: macros see syntax, never types, and a schema generator must be a build plugin instead ([swift/metaprogramming §8](../languages/swift/metaprogramming.md#8-limits)). Koka, Effekt, Hylo, SPARK and Vale have no compile-time execution beyond constant folding or derived members.

*Added with the provers, specification and language-oriented batch.* Racket brings the most careful staging model in the set, and it sits between the two sides: compile-time code is isolated (a fresh module instance per phase, effects on its own state discarded) but not hermetic (it may read files and the network). Its page compares it with Scala, Zig, Lean and Wing and observes that a deploy stage like Wing's preflight is not a Racket phase but phase 0 of another program; Racket's answer to "the same helper in two stages" is "import it again and get a separate instance" ([racket/metaprogramming §6.7](../languages/racket/metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing)). Haskell 9.14 and Lean both moved to explicit level imports, separating the compile-time dependency graph from the run-time one. Two further inputs push "a language is a library" past syntax: Racket's `#lang` and Rhombus (hygienic macros over infix syntax, with precedence attached to bindings), and F\*'s `#lang-pulse`, whose typed splices let a DSL checker hand the core a typing derivation ([fstar/metaprogramming](../languages/fstar/metaprogramming.md#typed-splices-a-dsl-checker-that-proves-its-own-output-well-typed)).

*Added with the web, staging, infrastructure and data batch.* Terra's extra page puts nine staging systems on one table (Terra, MetaOCaml, LMS, Zig, Scala 3, Racket, Julia, Lean, Wing) on the axes that matter for three stages: is the meta-language the object language, are quotes typed, when is generated code checked, can stages share variables, can a later stage be shipped ([terra/staging-compared §1](../languages/terra/staging-compared.md#1-the-one-table)). Its findings, some marked (analysis) there: only MetaOCaml, Scala 3 and LMS guarantee "well-typed generator ⇒ well-typed code"; Terra moved in 2016 from checking generated code at first compile to checking each fragment when it is built, for error locality; and, of the systems it compares, only Wing and Unison treat "ship the later stage to another machine" as the main use (Elixir's FLAME, outside that table, does it at run time). Terra itself shows both sides of a separate meta-language: compartmentalised runtimes (generated code never touches Lua's GC, so it runs on threads, GPUs and in saved binaries) and an unchecked crossing (Lua aggregates become raw pointers baked into saved binaries). Its page and MetaOCaml's analysis suggest splitting cross-stage persistence into "by name" (a shared library), "by value" (lifted data) and a kind for values that must not cross ([§5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language)). Julia's **world age** is the other staging result: code runs against a snapshot of the method table, and definitions made later become visible only at defined points, which its page calls "a worked answer to 'code defined by a later stage must not change the meaning of already-compiled code in an earlier one'" ([julia/metaprogramming §9](../languages/julia/metaprogramming.md#9-eval-and-world-age)); the price is "method too new" errors and the `invokelatest` escape. Nix keeps three stages apart on purpose (evaluation, build, activation); import from derivation, where evaluation waits on a build, is the controlled breach, discouraged in CI and being replaced by dynamic derivations, a store-level "monadic" build ([nix/effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation)). Guix gives the boundary syntax: `#~` quotes build-stratum code and `#$` splices a host value, recording it as an input, which is Nix's string context over code instead of text, untyped ([nix/metaprogramming](../languages/nix/metaprogramming.md#guix-g-expressions-quoted-build-code)). CUE is the hermetic extreme: one stage, no compile time, every non-hermetic input declared at its use site. → [metaprogramming §2.5](./metaprogramming.md#25-compile-time-execution), [§2.1](./metaprogramming.md#21-type-level-computation), [tooling: hermeticity](./tooling.md#hermeticity-vs-convenience)

### 4.8 Types as data: reflect and reify

| Who | Reflect | Reify |
| --- | --- | --- |
| Zig | `@typeInfo` → plain data | `@Struct`, `@Enum`, `@Fn` from the same shape |
| effect | Schema AST | `Schema.make<…>(ast)` is a cast |
| Vine | `Struct`/`Enum` builtin traits | Impl search builds the output record type |
| Rattle | `view : Self → Variants shape` (typed) | Derives over `Shape`, laws proved once |
| Ship | `Meta.Type -> Derived`, `Declined(reason)` | — |
| Blood | `std.meta.Schema` at check time (fields, refinements, layout, docs); `DerivePlan.Refuse { field, reason }` | — (derivers emit impls, functions, layers and sibling enums, never a new struct type) |
| Python | Annotations, `get_args`, `TypeForm` | Pydantic compiles to a Rust validator |
| Scala | `Mirror`, TASTy | `fromProduct` (cast) |
| Wing | `@type(T)` → `std.reflect.Type`, preflight only | — (the compiler derives one JSON schema per struct for `fromJson`) |
| Rust | `TypeId`, `Any`, `type_name` (identity only); nightly compile-time `type_info` over opaque ids | — (derives such as serde emit code, not types) |
| Swift | `Mirror`: read-only children of a value; metadata for every type (dropped in Embedded) | — (synthesized `Codable`, `Hashable`; macros from syntax) |
| Move | `type_info::type_of<T>()`, `type_name`: identity and name, no structure; generics never erased | — |
| OxCaml | Derived `typerep` / sexp grammars (ppx values) | — |
| Effekt | Compiler-derived `repr`: a structural value description (names only, no types) | — |
| Hylo | Type witnesses carry size/alignment at run time | — |
| Haskell | `TypeRep a` that yields equality evidence (`eqTypeRep`); `Data` for constructor and field names; `Generic`'s `Rep` as a compile-time shape with names as `Symbol`s | `Generic`'s `to` rebuilds a value from its shape; a new record *type* needs Template Haskell |
| Idris 2 | A type argument kept at quantity ω can be matched at run time | Elaborator scripts `declare` new definitions at compile time |
| Agda, Rocq, F\* | Compile time only: `Term` in `TC` (Agda), MetaRocq quotes terms into a Gallina datatype, `inspect`/`pack` (F\*) | Generated declarations (`unquoteDecl`, Elpi/MetaRocq, F\* splices such as `TypeRepr`) |
| Racket | Run-time tags; struct descriptors behind inspectors; static bindings as compile-time reflection on declarations | Macros generate declarations from a struct's static info |
| Quint / TLA+ | `fieldNames` / `DOMAIN r` over self-describing values | — |
| Cedar | `is` tests an entity's type at run time | — |
| Julia | Types are first-class run-time values: `typeof`, `fieldnames`, `fieldtypes`, `T.parameters`, `methods`, `<:` | `NamedTuple{names, types}` and `Tuple` types computed by ordinary functions; `@generated` bodies from types; structs only by macro or `@eval` |
| Terra | Lua sees every Terra type (`getentries`, `terralib.typeof`); a saved binary has none | Lua builds structs from any meta-level data (a layout read from a CSV); exotypes answer fields and methods lazily; unchecked |
| CUE | Types are values and never erased; the Go API walks fields, constraints, attributes; `reflect.Field` on master | A schema is computed by evaluating an expression |
| Elixir | Every term tagged; `__struct__`, `__info__/1`, `fun_info`; static types erased | — (`@derive` derives code) |
| Nix | `typeOf`, `attrNames`, `functionArgs` (which drives `callPackage`), `getContext` | Option types are values computed at evaluation |
| PureScript | Type-level `Symbol`/`Int` reflected to values (`Reflectable`), `RowToList`, `Generic` reps | Record types computed by solver relations (`Union`, `Nub`), reachable only through constraints |
| Flix | `reflectType`/`reflectValue` give erased JVM shapes; purity reflection resolved at compile time | — |
| Ur/Web, Links | None at run time (Ur erases by monomorphisation; folders give field order as a value) | Row types computed by type-level `map`/`++` (Ur); none (Links) |

Koka, ATS, SPARK, Vale, Dafny and P have no type reflection. No ownership-and-effects batch language reifies a type from data. In the provers batch, Haskell, Idris 2, Agda, Rocq and F\* can generate a new declaration from data at compile time, but none reifies a type from a value with a typed inverse of reflection. *Changed with the web batch:* Terra and Julia do reify types from values (Terra from any Lua data at the meta stage, Julia's `NamedTuple` types at run time), and CUE has no separate notion to reify into, but in all three nothing checks the result before it is used, so the typed inverse is still missing.

*Added with the web, staging, infrastructure and data batch: rows as mapped types.* Four of its languages type records with **rows** (label → type maps), and they are the set's evidence on mapped types without reflection. Ur makes rows a kind with type-level `map` and `++` whose laws (map fusion, map over concatenation, commutativity and associativity of `++`) the checker applies during unification, so generic code ("render any record as a table", "an admin interface for any SQL table") needs no proof terms and callers write no types ([urweb/metaprogramming §1](../languages/urweb/metaprogramming.md#1-type-level-computation)). PureScript computes rows by relations the compiler solves (`Cons`, `Lacks`, `Union`, `Nub`, `RowToList`) plus instance chains as type-level `match`, and inspects type-level strings, so key remapping and URL templates work ([purescript/metaprogramming §9](../languages/purescript/metaprogramming.md#9-scorecard-against-the-six-goals)). Links and Flix have rows with no type-level iteration. The two complete designs fail on opposite sides of TypeScript's mapped types:

| TypeScript idiom | Ur | PureScript |
| --- | --- | --- |
| `Partial<T>`, `Omit<T,K>`, `{[K in keyof T]: F<T[K]>}` | Natural, with automatic proofs | Through `RowToList` instances |
| Key remapping (`` `get${Capitalize<K>}` ``) | **Impossible**: names have no string form | Possible: `Symbol.Append` |
| Filter keys by value type | **Impossible**: no type-level case analysis | Possible: instance chains |
| Name the result (`type Patch r = …`) | Yes (`$(map option r)`) | No: reachable only as a constraint output |

(analysis) Ur's choice keeps parametricity and inference (names are opaque); PureScript's gives TypeScript's power at the cost of relational encodings that run one character per instance and errors that grow with rows. Both pages pose the same question for a dependent core: make rows ordinary data with total functions over them, and decide which of Ur's laws definitional equality must include ([urweb/overview](../languages/urweb/assessment.md#questions-it-raises), [purescript/overview](../languages/purescript/assessment.md#questions-it-raises)). CUE reaches the same idioms by evaluation (comprehensions over fields), blind to optional and required fields.

Haskell adds a second reading of "types as data": an interface written as a type with several interpreters. Servant's route type computes the server's handler types, a client and documentation, "the type-level twin of effect's `Schema`" ([haskell/metaprogramming §2](../languages/haskell/metaprogramming.md#2-typed-routes-servant)); the cost is a separate type-level language (type families, singletons), long errors and compile time growing with API size (folklore, not measured). Idris 2 and Agda write the same kind of computation as ordinary total functions over types (`printf`, codes plus an interpretation function), with no second language.

Floated law: `reify(reflect(T)) == T` ([design §6.4](../design.md#64-derivation)); few sides are typed both ways. → [metaprogramming §2.6](./metaprogramming.md#26-runtime-type-reflection), [§2.4](./metaprogramming.md#24-derivation), [tensions](./metaprogramming.md#3-tensions)

### 4.9 Code as data: closures as trees or hashes

```
C#      Expression<Func<…>>: the compiler builds a tree; EF Core separates captures as parameters
F#      <@ … %splice @>, [<ReflectedDefinition>], CEs with a Quote member
Scala   a quote = pickled typed tree + numbered holes
Unison  any closure hashes, serializes, lists its links, reloads by hash
Python  Polars trees, JAX tracers, PonyORM reading bytecode
Ship    functions never encodable
Blood   `quote { $x }` builds untyped check-time code only; closure literals second-class, no runtime reflection
Wing    closures compiled to separate JS; only `_liftMap` (method names per lifted object) reaches
        the earlier stage; the TypeScript front end serializes fn.toString()
Swift   #Predicate / #Expression: a macro turns a whitelisted closure body into a Codable tree
        (SwiftData → SQL); other closures opaque
OxCaml  <[ fun x -> … ]> : <[int -> int]> expr, typed and printable; Eval.eval compiles it at
        run time through the compiler-as-library, native only (Beta); closures stay opaque
Move    Aptos: a storable closure = module + function name + type args + BCS of captures,
        linked lazily; code identity by name, not hash. Sui: no runtime closures
Effekt  no code values, but a boxed closure's type lists every capability it captured
Rust, Koka, Hylo, ATS, SPARK, Vale: closures opaque, no serialization
Haskell `static e` → a key into the binary's table, valid only for the same binary; Cloud Haskell /
        distributed-closure: static code `cap` a serialized environment; GHC 10.0: captures must be top level
Racket  `define-closure` / `serial-lambda`: code by module + name, free variables as data;
        `#lang web-server` defunctionalizes whole continuations; obsolete after any edit
Rosette the program's own interpreter run on symbolic values: code becomes a formula, not a tree
Agda, Idris 2, Rocq, F*: quotation at compile time only; F* keeps it static so `1+2` and `3`
        stay indistinguishable
P, TLA+, Dafny, Cedar: no code values (Cedar policies are data to the host: JSON AST, templates)
Elixir  closure on the wire = (module, index, MD5 of the whole module, captured terms); FLAME runs it
        on a fresh copy of the app; macros over a plain-tuple AST; closures opaque at run time
Links   server continuation shipped to the browser as defunctionalised frames (IR id + locals),
        OCaml Marshal, unauthenticated; the query compiler reads closures' IR to emit SQL
Ur/Web  server → page only: client closures shipped as interpreted expression trees; functions never
        serialised into URLs ("no obvious way to serialize them safely")
Julia   Expr for macros and eval; lowered, typed, LLVM and native code of any method on request;
        Serialization sends lowered IR only for REPL lambdas, other closures by name
Terra   closures exist only by staging: environments fixed at generation, saved to object files
Nix     functions never ship; a built program ships as a store closure; Guix gexps are inspectable
        S-expressions (lossy)
CUE, Flix, PureScript: function values opaque; no serialisation
```

Feeds query translation, IAM inference and closure serialization. Swift's `#Predicate` is the C# expression-tree idea done as a library macro (syntax whitelist, different semantics from an ordinary closure); OxCaml's typed quotes are the nearest batch input to "code shipped to the next stage" with types, at the price of the compiler at run time; Move's stored closures are the one production format in the ownership-and-effects batch for shipping a closure with its captures ([move/runtime](../languages/move/runtime.md#serialization-of-values-and-closures)); the BEAM's run-time format is the other (below). The provers batch adds two older precedents for "(code identity, captures)" and their failure modes: Racket names code by syntactic position, refuses dynamic context (`parameterize`) and the mutable store, and checks nothing statically ([racket/runtime §6.4](../languages/racket/runtime.md#64-the-documented-limits)); GHC's `static` keys work only within one binary, and GHC 10.0 now requires captures to be top level because deciding "capture-free" from local bindings interacted badly with type classes, whose dictionaries are hidden captures ([haskell/metaprogramming](../languages/haskell/metaprogramming.md#ghc-100-simplifies-static)). F\* records a reason to keep quotation static: closures that carry their syntax are no longer extensional, the same tension as §6's "runtime code reflection vs parametricity".

*Added with the web, staging, infrastructure and data batch.* Three production-tested ways of shipping a closure, each with a different code identity and a different failure on redeploy. Elixir's is the strongest run-time example: a closure with its captures crosses machines over Erlang distribution, and FLAME uses it to run a function on a freshly booted copy of the app ("Repo calls Just Work because the new node booted your entire application"); code identity is the MD5 of the whole module, so both ends need the same build, and the cluster must be fully trusted ([elixir/effects §9](../languages/elixir/effects.md#9-flame-shipping-a-closure-to-another-machine)). Links ships the *server's continuation* to the browser so the server keeps no state between requests; code is named by IR id and the payload is unauthenticated `Marshal` output, so a client can replay, edit or forge it, captured database values (connection strings included) reach the client, and a redeploy invalidates it; its page sets this beside React Server Components, which encrypt captured variables with a per-build key ([links/tiers §4.2](../languages/links/tiers.md#42-security-implications)). Julia sends lowered IR for REPL lambdas and names everything else, with a "95% accurate" heuristic deciding which. (analysis) Unison's per-definition hashes remain the only shipped-closure identity in the set that survives unrelated edits; the batch adds the two concerns any shipped closure must answer beside identity, authentication and versioning. Links also shows a second use of code-as-data: its query compiler reads the IR of closures it was given at run time to emit SQL, which PEPM 2014 proved as expressive as F#'s quotations ([links/metaprogramming](../languages/links/metaprogramming.md#4-language-integrated-query-quotation-by-types)). → [metaprogramming §2.7](./metaprogramming.md#27-runtime-code-and-syntax-reflection), [§2.8](./metaprogramming.md#28-dsl-embedding), [runtime §9](./runtime.md#9-serialization-of-values-and-closures), [effects §2.11](./effects.md#211-distribution-remote-rpc-closures)

### 4.10 Tooling for agents, reports as interfaces

| Who | What |
| --- | --- |
| Rattle | Two Agent Skills shipped with the compiler; deterministic reports, stable codes, paste-back terms |
| Bend 2 | `LAWS.bend` as a proof-checked `AGENTS.md`; one gate command |
| Unison | `ucm mcp`: transcript tools tiered by privilege |
| Ship | Edits as S-expression batches with `--why`; diff gates; contract-first `#todo` stubs |
| Blood | "Agent-first"; every diagnostic states the rule then the fix, grouped by root cause, applied by `--fix`, with `--json`; `find --rules` codemods keep definition identities; `blood guide` embedded in the compiler |
| Scala 3 | Safe mode for agent code; spec strings |
| Move | Move Prover as an MCP service and Claude plugin; Sui Prover Claude Code plugin; `move-prover/CLAUDE.md`; scoring rules for agent-written specs: re-check in "a fresh checker process outside the agent's workspace", forbid weakening constructs, judge completeness by withheld mutants ([move/tooling](../languages/move/tooling.md#ai-and-agent-workflow)) |
| Rust | Diagnostics with stable codes and fixes, the best-studied agent interface (~74% repair rates in two studies, 28.6% on repository-scale issues); Verus's "cheat checker"; SymCrypt's agent-written Lean proofs ([rust/tooling §11](../languages/rust/tooling.md#11-ai-and-agent-workflows)) |
| SPARK | Every unproved check a located message with a reason and a validated counterexample; `--limit-subp` re-proves one subprogram; cache; `AGENTS.md` and skills for developing GNATprove (not for users) |
| Effekt | Typed holes and natural-language holes `<" prose ">` published over LSP with expected type and scope; no agent integration |
| ATS (third party) | `bats`, apparently agent-written, uses the checker as an oracle: `reject/` fixtures must fail with the exact error |
| F\* | An agent plugin (proof-copilot), an MCP server, an agent guide on the website, a book part on "rubrics, templates and audits"; published agent-written results at the 100,000-line scale; `--report_assumes error` so agents cannot silently admit |
| Dafny | The easiest verification surface for LLMs in published benchmarks (82% vs Lean's 27%, vericoding 2025); code actions that insert proof scaffolding; benchmarks built their own auditors against `assume false` |
| Idris 2, Agda | Holes, case split, refine and proof search over a machine protocol (Idris IDE protocol, `agda --interaction-json`) that editors and agents drive alike |
| Rocq | Pétanque, an agent-oriented protocol beside LSP; MCP servers; AI-assisted review found kernel bugs in 2026 |
| Quint / TLA+ | Agent skills in the repository, Quint Studio, Quint Connect ("LLMs don't think, they translate. Quint's deterministic tools do the reasoning"); TLA+-Bench: best model passes TLC on 69% but matches gold behaviour on 41% ([tla/practice](../languages/tla/practice.md#llms-writing-specs)) |
| P | PeasyAI, an MCP server that generates and fixes P models |
| Racket | Rhombus 1.0 FAQ: "coding agents are pretty good at writing idiomatic Rhombus code" |
| Flix | A "For LLMs" page in the book listing syntax that changed since the papers; an LLM contribution policy |
| Ur/Web | Nectry puts an LLM chat front end on typed Ur/Web components and markets the guarantees as holding "regardless of LLM output"; an open PR is based on an LLM-assisted security report |
| Elixir | A shell into the running production node (remote IEx), live tracing, Livebook on the same runtime; its page notes these are powerful for agents, at the price of full trust |

Swift, Koka, Hylo, OxCaml and Vale have nothing language-specific for agents (OxCaml's `AGENTS.md` is for compiler work, as are Julia's `AGENTS.md` with its `Assisted-by` trailer and Nix's 2026 AI contribution policy); Cedar has none in the repositories read, nor do Links, PureScript, Terra and CUE. Two batch results bear on agent workflows (analysis): F\*'s and TLA+'s experience is that once agents write proofs and specs, reviewing the *specification* becomes the bottleneck; and a checker pass alone overstates correctness (TLA+-Bench), so an agent's output needs a reference such as a gold spec, conformance to code, or human-chosen reachability witnesses. → [tooling §2.9](./tooling.md#29-ai-agent-workflows-and-skills), [§2.6](./tooling.md#26-review-and-gates), [verification §3.10](./verification.md#310-ai-agent-proof-workflows)

### 4.11 Must-use values: obligations as linear types

New with the ownership-and-effects batch. Four of its languages can say "this value must be consumed by one of these functions" (Move, Vale, Hylo, ATS), OxCaml can say "this closure runs at most once", and Swift has the first proposal in review. A must-use value is the shape of a protocol that has to finish (release a lock, commit an upgrade, close a deploy plan). Where the rule lives differs.

| Who | How a value becomes must-use | Where the rule lives |
| --- | --- | --- |
| Move | A struct with no `drop` ability; only its module can unpack it ("hot potato"); checked again on bytecode | On the type, by abilities |
| Vale | Withhold `drop` (`#!DeriveStructDrop`); destroyers may take arguments and return values ("Higher RAII") | On the type |
| Hylo | Omit `Deinitializable`; the compiler cannot insert the drop, so every path must consume (Implemented) | On the type, by a trait |
| Swift | `~Copyable` is affine with `deinit`; truly linear values (`@once` closures, `~Deinitable`) are in review (SE-0571) | On the type, by suppressing defaults |
| ATS | Linear `viewtype`s and views (`T @ L`, locks, file states) must be consumed | On the type (`vtype` vs `type`) |
| OxCaml | `once` on the linearity mode axis: may this closure run twice | On the use, by mode |
| Rust | Affine only: `mem::forget` is safe, so destructors may never run ("leakpocalypse") | — |
| Idris 2 | Quantity `1` on a binder: `(1 _ : ATM CardInserted)`; library protocols hand out a resource only to a linear continuation, and `Res` results make the next state depend on a run-time answer | On the binder |
| Haskell | Multiplicity on the arrow: `a %1 -> b`; existing data types reused in linear code; erased | On the arrow |
| F\* (Pulse) | Not a type: separation-logic ownership must be exactly accounted for at every exit, and `defer` cleanup is checked to `emp`; leaks are otherwise allowed | In the specification, as a proof obligation |
| Agda | A linear quantity exists in the core but is not exposed ("Mostly TODO") | — |
| Links | Session-typed channels are linear (by subkinding, `Lin` vs `Any`); a protocol left unfinished is a type error; exceptions over sessions cancel the channels a continuation holds | On the kind of a type variable; control-flow linearity adds a kind on effect rows |

Earlier inputs had the idea too: Rattle is linear by default, Vine's `IO` has no `Drop`, Blood has `linear`. Move uses it at the scale that matters here: Sui's package upgrade is a three-step protocol (`authorize_upgrade` → `Upgrade` → `commit_upgrade`) whose ticket and receipt are hot potatoes, "so an authorized upgrade cannot be left half-finished" ([move/storage](../languages/move/storage.md#upgrades-and-compatibility)). The cost everywhere is the same: obligations show only as a missing ability or trait, errors talk about abilities rather than protocols, and linearity is viral through containers and generics ([vale/overview](../languages/vale/assessment.md#what-to-take-as-options)). Koka and Effekt add the open problem: neither tracks linear resources across resumptions, so a multi-shot continuation runs a `finally` once per strand (Koka) or duplicates what it captured (Effekt) ([effekt/effects §23](../languages/effekt/effects.md#23-ideas-to-leave-or-to-handle-differently-options)). Idris 2 adds the clearest protocol example (an ATM whose `checkPIN` result decides the next state's type, [idris2/overview](../languages/idris2/assessment.md#4-linear-resources-as-protocols-in-libraries)) and two costs: without quantity polymorphism the Prelude avoids linear signatures, and its `IO` cannot throw because a linear bind must run its continuation exactly once; `Control.App` then types "may this path throw?" separately so linear resources are touched only where nothing aborts ([idris2/effects](../languages/idris2/effects.md#options-to-take)). *Changed with Links:* the open problem has a proved answer in one implementation. Links is where multi-shot handlers were found to duplicate a linear channel (a deadlock and a type-safety violation, a segmentation fault in the POPL 2024 example), and control-flow linearity, an extra kind on effect rows saying whether an operation's continuation may run more than once, fixes it with a soundness proof; but it ships behind `--track-control-flow-linearity`, off by default two years later, and the paper's annotation-free variant is not implemented ([links/effects §8](../languages/links/effects.md#8-linear-values-meet-multi-shot-continuations), [links/memory corrections](../languages/links/memory.md#corrections-applied-to-other-pages)). Flix, Elixir, Ur/Web, PureScript, Julia, CUE, Nix and Terra have no must-use values; Flix also has no `finally`, so resource safety rests on "use and close in one call" library APIs. → [memory](./memory.md), [type-systems §2.8](./type-systems.md#28-ownership-linearity-quantities-and-modes), [effects §3](./effects.md#3-tensions)

### 4.12 Analysable fragments: cutting a language to fit its checker

New with the provers, specification and language-oriented batch. Several of its inputs decide what a language (or a fragment of it) may not do so that a solver's answers are decidable, complete or stable. SMT automation is where the batch's evidence is largest, and the evidence runs both ways.

| Who | What was given up | What it buys |
| --- | --- | --- |
| Cedar | Loops, recursion, user functions, `let`, quantifiers over sets (RFC 21 accepted, then rejected: "not analyzable"), string length and concatenation; 64-bit integers with overflow errors | A symbolic compiler proved sound and complete in Lean; `compile_well_typed`: every validated policy compiles, so no "unknown"; "on average, 75.1 ms to encode and solve" in the 2024 paper's examples ([cedar/verification §7](../languages/cedar/verification.md#7-what-the-language-gave-up-for-decidability)) |
| Liquid Haskell | A quantifier-free logic (linear arithmetic, uninterpreted functions, sets); recursive functions enter by reflection and are unfolded by PLE, never as quantified axioms | No matching loops or fuel; PLE is complete for proofs by unfolding; equational proofs 2–5× shorter ([haskell/liquid-haskell §5](../languages/haskell/liquid-haskell.md#5-refinement-reflection-and-ple-haskell-as-a-theorem-prover)) |
| Quint | Recursion; types and modes mandatory | One spec accepted by a simulator, Apalache, TLC and Lean |
| Rosette | Unbounded loops: recursion must be finitized with fuel, under a declared policy (`assert` = sound, `assume` = complete); the Guide advises one SMT theory per program | Interpreters lifted to verifiers; mixing bitvectors with integers turned 160 ms into a 10-minute timeout in the Guide's example ([racket/rosette §5](../languages/racket/rosette.md#5-theories-precision-and-what-must-be-bounded)) |
| Dafny, F\* | Nothing: arbitrary quantifiers, recursive functions as axioms with fuel and triggers, nonlinear arithmetic | Push-button proofs for small code; at scale, instability: Mariposa found 2.6–5% of Dafny queries and 0.23–0.79% of F\* queries unstable under newer Z3; AWS's authorization engine had deployments delayed by up to 14 days; the fix was more proof text (800 → 1,200 lines in one module) and hiding ([dafny/verification §9](../languages/dafny/verification.md#9-proof-brittleness)) |
| Links (queries) | Recursion and most primitives inside a query (`wild`); results must be flat relations of base types (`a::Base`) | A normalisation theorem: every tame flat query becomes exactly one SQL query, with higher-order abstraction checked at the call site; shredding turns nested results into a fixed number of flat queries ([links/tiers §8](../languages/links/tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect)) |
| Flix (Datalog) | Effects in rule bodies; unbound variables (range restriction); recursion through negation (stratification checked statically, over-approximated, for programs assembled at run time) | Rules evaluated in any order and in parallel; minimal-model semantics; lattice predicates for fixpoint analyses ([flix/datalog §7](../languages/flix/datalog.md#7-stratified-negation)) |
| CUE | Recursion (even in the 2026 functions), Turing-complete composition; values combine only by a commutative, idempotent meet | Order-independent configuration; checking by evaluation is complete for concrete data; subsumption as a relation, but implemented with false negatives (regexes compared textually) ([cue/verification](../languages/cue/verification.md#6-limits)) |
| Ur/Web (UrFlow) | Policies and checked queries limited to `SELECT`/`FROM`/`WHERE` with comma joins | Access-control policies as SQL queries proved by symbolic execution with no program annotations; path explosion observed, implicit flows through `WHERE` untracked ([urweb/verification §4](../languages/urweb/verification.md#results-and-limits)) |

The same organisation shows both sides: AWS kept Dafny for its authorization engine, where code and spec are close, and moved Cedar's model to Lean because meta-theory "proved less suitable for Dafny's automation". F\* removed hint files and moved to per-goal queries, context pruning and small resource limits as defaults ([fstar/overview](../languages/fstar/assessment.md#limitations-and-known-holes)). (analysis) For the IAM goal the Cedar row is the direct precedent: a policy fragment designed with its encoding, so that containment is decided rather than attempted (see §5). The web batch adds fragments cut for a *target* rather than a solver: Links' `wild`-free queries are cut to fit SQL, Flix's rules to fit a Datalog engine, Ur/Web's server code to fit closure-free C (a cut the type system does not state, so "well-typed but does not compile" is its cost). Flix's page sketches IAM evaluation as a stratified Datalog program (grants, membership, deny as negation) that its compiler would type and stratify, computed rather than proved ([flix/datalog §12](../languages/flix/datalog.md#12-relevance-to-infrastructure-and-policy)). → [verification §4](./verification.md#4-tensions)

### 4.13 One model, several engines, and the gap to the running code

New with the provers, specification and language-oriented batch. TLA+/Quint, P and Rosette each run one model through several engines with different guarantees, and the first two report the cost of the model being separate from the code.

| Who | Engines on one source | What the verdict means | Connection to the running code |
| --- | --- | --- | --- |
| Quint | Rust simulator; Apalache (SMT, k steps or inductive); TLC (explicit-state, fingerprints); Veil → Lean | Sampled / bounded / exhaustive for one instance modulo fingerprint collisions / proved for all instances, SMT counted only with `--trust-smt` | None by construction; model-based testing, trace validation, Quint Connect |
| P | PChecker (schedule sampling), PEx (exhaustive with caching), PVerifier (UCLID5 + Z3), PObserve (logs) | Bugs or nothing / "correct up to step N" / inductive proof / log conformance | Gave up generating code in favour of checking it; PVerifier's model is a different program (no `choose`, `while`, `new`, `receive`) |
| Rosette | The program's own interpreter run concretely or symbolically; `verify`, `solve`, `synthesize`, `optimize` | Bounded, with a declared sound or complete finitization policy; solver trusted | The interpreter is the semantics: Serval's RISC-V verifier is a RISC-V interpreter |
| Cedar | Rust evaluator; Lean model; symbolic compiler | Differential testing (millions of inputs nightly) / proofs about the model / decided analyses | The production code is tested against the proved model, not proved |

Every source that measured drift between a separate spec and its code reports it: AWS 2014 ("we don't" know the code implements the design), MongoDB's trace checking abandoned after 10 weeks, mismatches in every system trace validation was tried on, and the 2025 DynamoDB race that "wasn't there at design time" ([tla/verification](../languages/tla/verification.md#how-often-they-drift)). The TLA+ page draws the consequence for a language whose verified model is the running code (analysis there): drift between model and code disappears by construction, and what remains is drift between the model's assumptions (atomicity, delivery, faults) and the platform, which is what trace validation and PObserve check. Two further lessons: every translation boundary in the TLA+ ecosystem had silent-mismatch bugs (Quint → TLA+, Quint → Lean), and checkers themselves give wrong verdicts (FuzzTLA: four incorrect-verdict defects in TLC), so several engines are worth cross-checking. The web batch adds no verification engine; its closest cases are Elixir's OTP team keeping TLA+ models of VM protocols beside the code (its page repeats that they drift unless tied by refinement), NixOS VM tests that boot the production configuration and are cached as derivations, and Links' one IR consumed by an interpreter, a JavaScript compiler and a SQL normaliser, with feature skew between them (shallow handlers only on the server; `Int` differs between tiers past 2⁵³). → [runtime §12.1](./runtime.md#121-one-semantics-four-engines-three-backends), [verification §3.6](./verification.md#36-untrusted-search-proved-check)

### 4.14 One program across tiers: typed HTML, SQL and calls

New with the web, staging, infrastructure and data batch. Ur/Web and Links each compile one program to a server, a browser and a database, and type what crosses between them. They differ from Wing and Alchemy on one axis: they split by **where** code runs, at one time; Wing and Alchemy split by **when** (deploy vs run time). Neither web language has a deploy stage ([links/tiers §12](../languages/links/tiers.md#12-comparisons), [urweb/typed-web §10](../languages/urweb/typed-web.md#comparison)).

| | Ur/Web | Links | Wing | Alchemy today |
| --- | --- | --- | --- | --- |
| How a function's side is decided | Whole-program reachability analysis after type checking | `client`/`server` annotation, else compiled for both; a run-time hint | `inflight` in every function type | Outer Effect at Construction; the inner callable requires `RuntimeContext` |
| Wrong side found | Late, as a compiler error ("Server-side code uses client-side-only identifier") | At run time | By the type checker | By the type checker for runtime-only calls |
| HTML | `xml ctx use bind`: where a fragment may go, which form fields it reads and defines | XML literals typed `Xml`; formlets compose typed forms | — | JSX |
| Database | Typed SQL combinators: tables in scope, aggregate-only columns, outer joins make columns `option` | Comprehensions that normalise to one SQL query, guaranteed by the `wild` effect | — | SDK calls |
| Calls across | `rpc (f x)` to a named function; links are calls, so no dead links | Implicit RPC; server→client by shipping the server's continuation | Lifted clients over cloud APIs | Binding clients |

Typed HTML in the set now has four points (analysis): TypeScript's opaque `JSX.Element`; Ur/Web's context flags and form-field rows, constant-size per fragment, which derive a form's handler type (`{A : string, C : bool} -> transaction page`) but accept `<ul><div/></ul>`; PureScript's Halogen, which types each element by a closed row of legal attributes, and Deku, which parses a type-level HTML template string ([purescript/overview](../languages/purescript/assessment.md#typed-html)); and SwiftUI's exact view-tree types without literal values. Ur/Web's own users reported where its design hurts most: "the most mentioned pain point" was sidedness checked by "ad-hoc static analysis on whole programs" instead of "tagging monadic computation types with sidedness information" ([typed-web §10](../languages/urweb/typed-web.md#how-the-compiler-decides-where-code-runs)); the typed and polymorphic RPC calculi from the Links group put locations in function types with soundness proofs, but are not implemented in Links. Its tooling page records why a design that reached so many of these goals stayed niche: errors that print the encoding, checks outside the type system, a closed world (one binary, one PostgreSQL, no migrations), and a flagship feature production users rarely used ([urweb/tooling §8](../languages/urweb/tooling.md#8-why-it-stayed-niche-a-cautionary-account)). Ur/Web also declares tables, sequences and cookies inside modules, named by module path and encapsulated, with a schema checked at start-up and applied by hand, "the closest thing in Ur/Web to infrastructure declared in a program". → [metaprogramming §2.8](./metaprogramming.md#28-dsl-embedding), [effects §2.11](./effects.md#211-distribution-remote-rpc-closures)

### 4.15 Configuration by merge: lattices, fixed points and priorities

New with the web, staging, infrastructure and data batch. Two of its languages are built around combining many partial definitions into one checked configuration, which is what Alchemy resource props, bindings and Layers do across files today. They answer "what happens when two definitions disagree?" in opposite ways.

| | CUE | NixOS modules | Nickel, Pkl, KCL, Jsonnet, Dhall (via [cue/contrast](../languages/cue/contrast.md#what-each-chose-differently) and [nix/modules §8](../languages/nix/modules.md#8-toward-a-statically-typed-version)) |
| --- | --- | --- | --- |
| Combine | Unification (`&`), commutative, associative, idempotent | `evalModules`: every option's definitions merged by the option's type, then fed back as `config`, a fixed point | Nickel: merge with priorities; Jsonnet and Pkl: late-bound override; KCL: union (`:`) or override (`=`) per assignment; Dhall: functions and right-biased `//` |
| Conflict | Bottom, with every conflicting position | Error unless priorities decide (`mkDefault` 1000, plain 100, `mkForce` 50) | Nickel: error at equal priority; others: the later definition wins |
| Types | Values in the same lattice as data; checked by evaluation | Run-time option types (`listOf` concatenates, `bool` must agree) | Dhall: a total typed λ-calculus; Nickel: contracts for data, gradual types for functions |
| Trap | Defaults silently yield to constraints; exponential disjunctions | The set of keys a module defines must be known before `config` is (`mkIf`), or evaluation recurses forever | Override reintroduces order dependence |

CUE's rule that "a concrete value is final" gives order independence across files and teams, and its page asks whether it suits Alchemy props, which users spread and override today ([cue/overview](../languages/cue/assessment.md#questions-it-raises-for-us)). The NixOS module system is the most widely deployed fixed-point configuration and the closest existing thing to Layers for configuration; its page lists what a static version would need: a merge law per type, priorities as part of a definition's type, shape separated from values, and assertions as refinements over the merged record ([nix/modules §8](../languages/nix/modules.md#8-toward-a-statically-typed-version)). (analysis) Both make "checking" happen after values exist; a language with a plan stage needs the shape checked before deploy-time values arrive, which CUE can only report as "incomplete". CUE's subsumption is the other result here: "is schema A at least as strict as B?" is one relation for backwards compatibility and for policy containment, the same two-sided question Cedar decides for its fragment (§5). → [type-systems](./type-systems.md)

### 4.16 Pure plans, immutable artefacts, and the stateful half

New with the web, staging, infrastructure and data batch. Nix (2006) is the longest-running purely functional language for infrastructure in the set, and its record is the clearest evidence on what purity covers. Evaluation is pure and produces a plan (derivations); builds run sandboxed and produce immutable, hash-named store objects; activation switches a machine to a new generation, atomically, with rollback by switching back ([nix/store](../languages/nix/store.md)). Its thesis derives the store from memory management: store paths are pointers, references are found by a conservative scan of build outputs, closures are reachable subgraphs, and garbage collection runs from roots.

What the model cannot express is the half Alchemy's engine exists for. The NixOS paper says it directly: "NixOS does not have any mechanism to deal directly with mutable state, such as the contents of /var" (JFP 2010). The store manual warns that the store is world-readable, so secrets must stay out of it. And, as the store page puts it, a cloud bucket, DNS zone or database is named by who it is rather than what it is, can drift, and cannot be rebuilt by re-running a recipe ([nix/store §9](../languages/nix/store.md#9-what-the-store-cannot-express)). Every Nix tool that manages external resources brings its own state file (NixOps, NixOps4, Terranix via Terraform).

| | Nix store | Alchemy engine |
| --- | --- | --- |
| Unit | Immutable bytes plus references | Resource: identity, props, attributes |
| Identity | Hash of inputs or of content | Logical ID, instance ID, physical name |
| Dependencies | Found by scanning bytes; recorded by string context | Outputs passed as inputs; bindings |
| Drift | Impossible by construction | Expected; `read` observes it |
| Rollback | Switch a symlink | Re-apply old props; data may not come back |

(analysis, after [nix/store](../languages/nix/store.md#placement-against-alchemy)) An option is to make both first-class: content-named artefacts whose dependencies are tracked in types, as string context tracks them in values, and identity-named resources reconciled by providers. The open part is how a shipped closure can be a content-addressed artefact and also capture a resource identity known only after deploy; Nix's answer inside the store is the deriving path (`drv^out`), a typed placeholder for a later stage's value, and Alchemy's is `Output<T>`. Nix's other lessons for a plan language: forbid stage mixing by default (import from derivation), pin every external read by hash (pure evaluation, lock files), and give the language a specification early (three evaluators now negotiate behaviour through tests). CUE takes the same pure-core line and puts effects in a dataflow task layer whose tasks start when their inputs are concrete, which its page offers as a shape for deploy-time ordering ("create A, read its ARN, create B") but notes is batch-only and untyped ([cue/effects](../languages/cue/effects.md#what-to-take-options)). → [runtime §9](./runtime.md#9-serialization-of-values-and-closures), [tooling §2.2](./tooling.md#22-identity-and-hashing)

---

## 5. What no studied language does

Kept from survey.md, updated with what the full reading found. Each is a gap in the inputs, not a decision. First the gaps as they stand after all forty-two languages, with what narrowed each; then the table, which keeps every batch's note so the evidence can be traced.

1. **Least-privilege IAM inferred from types.** Open as: infer, from types, a per-resource request set that survives abstraction, and check it against the generated policy. Narrowed by Wing (inference, but syntactic), Effekt and SPARK (a capture set that survives abstraction; per-resource access modes), Cedar (the check is decidable once the set exists), Flix (effect sets as checked, diffable permissions at the package boundary, without resource granularity) and UrFlow (code checked against declared policies).
2. **Deploy time as a typed stage.** Open as: three *typed* stages with closures crossing as bindings. Narrowed by Wing (two typed phases), Nix (three stages, untyped), and pieces from Scala, OxCaml, Effekt, Racket, Haskell, Julia (world age), Terra and Guix.
3. **Outputs and circular bindings as write-once values checked statically.** Open. Narrowed by Cedar templates, Nix deriving paths and CUE's incomplete values filled by tasks, none a general typed write-once value.
4. **A typed DOM whose type is the exact literal tree.** Open. Narrowed by SwiftUI (exact trees, no literals), Ur/Web (context and form-field rows, with the form → handler link) and PureScript (per-element attribute rows, template strings parsed by the checker).
5. **One semantics for state search, SMT proof and native/JS execution.** Open; each half exists (Quint, P, Rosette, F\*, Dafny; Ur/Web and Links compile one source to server, browser and SQL with no prover).
6. **RC with in-place reuse on a JS target.** Open; confirmed by every batch.
7. **TS-grade literal/union inference over a dependent core.** Open. Narrowed by Typed Racket, Cedar, Elixir (untagged set-theoretic unions with singleton atoms, inferred with no annotations) and CUE (literals as lattice values), none dependent.
8. **A content-addressed store with kernel-checked proofs.** Open. Nix (artefacts) and Dhall (hashes of normal forms) add store shapes without proofs.
9. **Durable data across type changes in a hash-identified codebase.** Open. Move is the best evidence on the data half; CUE's subsumption is a compatibility check; Elixir runs two module versions at once.
10. **Linear resources that survive multi-shot handlers.** Narrowed by Links to: a proved fix exists in one implementation, off by default.
11. **Uniqueness proved where it matters, RC elsewhere.** Open.
12. **A dependent core with linear resources and no GC.** Narrowed by ATS and F\* to: full dependent types where linearity *in the types* removes the GC.
13. **SMT-grade automation with a stable, checked or recorded verdict.** Open.
14. **Typed dataframes checked before running** (new with the web batch). Open; Julia and Python carry every needed fact at run time.
15. **Content-named artefacts and identity-named resources in one model** (new with the web batch). Open; Nix has the first half, Alchemy's engine the second.

| Gap | Closest the inputs come |
| --- | --- |
| Infer **least-privilege IAM** from effect rows refined by resource arguments | Unison Cloud: one coarse row per deployment; Blood: each foreign symbol a capability, and capabilities granted per dependency in the package manifest, but declared by hand and not refined by arguments; Unison `validateSandboxed` computes capabilities from the hash graph ([effects D4–D6](./effects.md#distribution-and-iam)). *Added with Wing:* Wing does infer least-privilege IAM per closure × resource × method, so "infer least privilege" alone is no longer a gap; the gap narrows to inferring it **from types**. Wing's inference is syntactic (receiver must be a preflight reference at the call site), sits outside the types, is not refined by arguments (the RFC's `"k*"` key-prefix qualification was not built), and fails through parameters, collections and interfaces ([wing/phases §6.3](../languages/wing/phases.md#63-lift-qualification), [§11.3](../languages/wing/phases.md#113-what-wing-could-not-express)). *Changed with Effekt and SPARK:* both narrow the "from types" half without closing it. Effekt's type checker computes the capture set of a boxed closure with no annotation, and that set survives parameters (it is in the closure's type); but its only built-in resource, `io`, covers every system call, so per-resource authority must be a user interface passed as a capability ([effekt/effects §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)). SPARK's `Global` is a generated, checked per-object read/write list with abstract state for resource groups, and SPARK 27's `Modifies` narrows a write to parts of an object under a guard; but `Global` is not polymorphic (a higher-order SPARK function cannot take an argument's globals), and nothing maps it to a cloud permission ([spark/effects](../languages/spark/effects.md#comparison-with-effect-systems)). (analysis) Together they are the two missing halves of Wing's model: a type-level set that follows a closure through abstraction (Effekt), and per-resource access modes (SPARK). *Changed with Cedar (re-checked against its two-sided analysis):* the *checking* half is no longer a gap; the *inferring* half still is. Cedar's `implies?` decides "everything `ps₁` allows, `ps₂` allows" with a concrete counterexample, by an encoding proved sound and complete in Lean (cvc5's answer itself trusted), so asking it both ways decides equivalence. [cedar/policies-as-types §5](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment) states least privilege as two containments, `Need(P) ⊆ Grant` (sufficiency) and `Grant ⊆ ⌈Need(P)⌉` (leastness, the smallest cover the target's pattern language can write); if a program's row is compiled into such a fragment, both become decidable queries (option C there, analysis). Three things stay open (analysis on that page): `Need(P)` is undecidable, so a type system proves `Need(P) ⊆ Row(P)` and "least" means least *relative to the row*, which may cover branches never taken; sufficiency holds only if the operation → action table is complete, and AWS's own data is not (Service Authorization Reference gaps, `iam:PassRole` missing from log-based generation, Forward Access Session maps "not exhaustive"); and SCPs, RCPs, boundaries and resource policies outside the program still decide the request. AWS IAM itself is outside Cedar's fragment (`?` and multiple `*` make Zelkova's problem PSPACE-complete, with "unknown" answers), but a generator that emits only literal ARNs and single trailing `*` stays inside it ([cedar/aws-iam §4](../languages/cedar/aws-iam.md#4-zelkova-smt-reasoning-over-iam)). Cedar's templates add the deploy-time half: a policy shape typed before its slots are filled, so a row could compile to a template at compile time and be linked with ARNs at deploy. The prior work on deriving policies from code bounds the gap from both sides: IAM Policy Autopilot over-approximates actions by static SDK-call analysis and replaces every resource with `*`; Access Analyzer under-approximates from 90 days of CloudTrail ([cedar/aws-iam §7](../languages/cedar/aws-iam.md#7-deriving-least-privilege-from-code-prior-work)). Restated after the batch: no studied language infers, from types, a per-resource request set that survives abstraction and checks it against the generated policy; Cedar shows the check can be decided once the set exists. *Changed with Flix and Ur/Web (the package boundary and the checked direction):* Flix makes inferred effect sets the permission set of a dependency, trustworthy because security contexts close Java interop and unchecked casts, and records them in `effects.lock` so a widened effect fails the build; its page calls this the closest existing design to IAM from types and names what is missing, resource granularity (`FileRead` says nothing about which files; `withAllowList` narrows at run time, outside the type), and asks whether a deploy gate could lock each closure's effect set the same way ([flix/effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)). Its effect algebra has difference (`ef - X`), so "program effects minus allowed is empty" is a type-level question ([§19](../languages/flix/effects.md#19-questions-it-raises)), and its file-system effects form a hierarchy with explicit "run leaf into parent" handlers, the shape of `s3:GetObject` under `s3:*`. UrFlow checked programs against access policies written as SQL queries, with no annotations, the inverse direction (a declared bound the code must stay inside); Links shows an effect label used as a target test. The restated gap stands: none of them refines effects by resource arguments |
| Treat **deploy time** as a stage between compile time and run time, closures crossing it as bindings and `cap` never captured | Scala quotes/splices and level consistency; Scala capture checking forbids a closure holding a capability; Unison ships closures by hash; Zig's `build.zig` as an IO stage. *Added with Wing:* the closest input. Preflight/inflight is a two-stage language whose phase is in every function type; captured resources cross as runtime clients built from env vars, captured data as read-only copies. It is still a gap as stated: preflight runs at compile time (deployment is Terraform's), there are only two stages, and there is no phase-polymorphic code ([wing/phases §12](../languages/wing/phases.md#12-side-by-side-with-staged-programming)). *Changed with the ownership-and-effects batch (pieces, not a stage):* Effekt's `spawn` accepts only a closure `at {io, async, global}`, a boundary checked by capture set that rejects a closure holding a local handler; OxCaml's typed quotes are code values that cross to a later stage with types; Aptos Move ships a stored closure as a persistent function's identity plus its storable captures, and Move's publish step checks upgrade compatibility at deploy; Verus's `spec`/`proof`/`exec` modes are three erased stages with call rules ([rust/verification](../languages/rust/verification.md#options-worth-taking)). *Changed with the provers batch (more pieces):* Racket isolates each stage by giving it its own module instances and shares code between stages only by importing it again; its page notes a deploy stage would be "phase 0 of a different program", not a phase ([racket/metaprogramming §6.7](../languages/racket/metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing)); Haskell's explicit `import splice`/`import quote` separate compile-time and run-time dependency graphs; Haskell's static pointers and Racket's serializable closures ship (code identity, captures) with captures restricted to top level (GHC 10.0) or to serializable values, refusing dynamic context; Cedar's typed partial evaluation and templates specialise a policy at a later stage with proofs. *Changed with the web batch (three stages exist, untyped):* the statement "none has three stages" no longer holds. Nix keeps evaluation, build and activation apart on purpose, with deriving paths (`drv^out`) as placeholders for a later stage's value and import from derivation as the discouraged breach; but it is dynamically typed, activation is imperative scripting with no plan or diff, and functions never cross a stage ([nix/effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation)). Guix gexps quote build-stratum code with tracked splices (untyped). Julia's world age is a precise rule for a later stage's definitions not changing already-compiled code. Terra's staging page compares nine systems on what crosses, when generated code is checked and whether a stage can be shipped, and proposes splitting cross-stage values into by-name, by-value and cannot-cross ([terra/staging-compared §5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language)). Ur/Web and Links split by tier, not by time, and have no deploy stage. Restated: no studied language has three *typed* stages with closures crossing as bindings |
| Type deploy-time **Outputs and circular bindings** as write-once values checked statically | Vine's `~T` exists only as a runtime net value; its *Inverse* page calls itself "niche, low-level" ([runtime §3.7](./runtime.md#37-the-t-outputs-idea)). Wing passes deploy-time values as untyped CDK token strings turned into env vars ([wing/phases §6.6](../languages/wing/phases.md#66-deploy-time-unknowns-tokens-and-environment-variables)). No ownership-and-effects batch language has a write-once value type. (analysis) The nearest verification-side idea is the prophecy that Creusot and Verus use for `&mut T`: a "final" value named now and fixed when the borrow ends ([rust/verification §1](../languages/rust/verification.md#1-why-ownership-helps-a-prover)); it is a ghost, not a runtime value. *Changed with Cedar (narrowly):* a Cedar template is a policy with typed slots that are filled at link time, and template validation enumerates slot types so that no link can make a valid policy ill-typed ([cedar/type-system §9](../languages/cedar/type-system.md#9-templates-and-links)); it is the nearest batch input to "checked before the value exists", but only for entity ids in scope positions, and not a write-once value in general. *Changed with Nix and CUE (narrowly):* Nix's deriving path names "output `out` of that derivation" before it exists, and `builtins.outputOf` and placeholders carry it through evaluation, resolved by the store, at the level of store paths and untyped ([nix/store §4](../languages/nix/store.md#4-derivations-and-deriving-paths)). CUE treats a record with holes as a valid "incomplete" value and its task layer fills outputs back in when inputs become concrete, a dataflow shape for "create A, read its ARN, create B"; nothing checks the order statically ([cue/effects](../languages/cue/effects.md#what-to-take-options)) |
| A **typed DOM** whose element type is the exact literal tree | TS `JSX.Element` opaque; Ship components return `Unit` under `Sink`, with typed attributes and context as effects; Lean `html%`/`jsx%` elaborators. *Changed with Swift:* SwiftUI's result builders give every view body its exact tree type (`VStack<TupleView<(Text, _ConditionalContent<Image, Text>, Text)>>`), at scale, with types used for identity and diffing. Still a gap: literal values (`Text("Title")` is just `Text`) and attribute names are not in the type, the tree is not inspectable at run time, and type-check time and error messages are the cost ([swift/metaprogramming §5](../languages/swift/metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees)). No provers-batch language has a typed DOM; Agda's page lists its fixed grammar as a reason to leave it "if typed JSX literals are a requirement". (analysis) Servant's typed routes are the same shape for HTTP (one type, several interpreters, literal path segments as type-level `Symbol`s) and carry the same costs (long errors, compile time). *Changed with Ur/Web and PureScript (a different trade, still a gap):* Ur/Web types a fragment by context flags and form-field rows rather than its tree, so types stay constant-size and a form's handler type is derived from the form, but several invalid nestings pass ([urweb/typed-web §2](../languages/urweb/typed-web.md#what-urwebs-html-typing-captures-compared-with-typescript-jsx)); its page asks whether that encoding is an acceptable default with exact trees on request. PureScript's Halogen types each element by a closed row of legal attributes, react-basic-dom checks props by `Union`, and Deku parses an HTML template written as a type-level string; all three return an opaque result type, and none types the content model ([purescript/overview](../languages/purescript/assessment.md#typed-html)). Links types XML only as `Xml` and composes typed forms as formlets |
| One semantics for **explicit-state search, SMT proof, and native/JS execution** | Bend: CPU/GPU/JS, but "proofs are about the theory, and backends can still disagree"; Rattle proves MIR → x86 only; Ship tests backend parity ([runtime §12.1](./runtime.md#121-one-semantics-four-engines-three-backends)). *Ownership-and-effects batch:* Koka and Effekt compile one Core to native and JS (Koka by evidence passing on every target; Effekt by CPS on JS, segmented stacks on LLVM), and OxCaml reaches JS/WasmGC from bytecode; none has a prover. Effekt's `Int` is backend-dependent; Koka's JS keeps semantics but not reuse. *Changed with the provers batch (the halves exist, not the whole):* Quint runs one spec through a simulator, SMT bounded checking, explicit-state search and a Lean proof, but specs do not run as programs; P runs one model through four engines but gave up producing code, and its proof engine needs a different model; Rosette makes one interpreter both the executor and the verifier, but only for bounded runs, with no explicit-state search and no JS target; F\* and Dafny verify one source and extract or compile it to OCaml, C, Rust and (Dafny) JS, with SMT but no state search and no verified compiler (Dafny's changelog has several "verified program, wrong executable" fixes). See §4.13. The web batch adds one-source compilation without a prover: Ur/Web compiles one program to native C and JavaScript (with two memory models and a "too higher order" limit on one side only), Links one IR to an interpreter, CPS JavaScript and SQL (with `Int` differing between tiers) |
| **RC with in-place reuse on a JS target** | Bend's JS target uses the host GC and runs forks sequentially ([runtime §12.7](./runtime.md#127-rc-on-js)). Confirmed by Koka, the strongest RC-with-reuse input: its JS backend skips the Perceus passes, so every reused cell allocates and `fip` "guarantees nothing there"; only constructor contexts still update in place ([koka/memory §15](../languages/koka/memory.md#15-other-targets)). Effekt's JS runtime uses the host GC plus snapshottable arenas for state under multi-shot; Swift and Rust reach the browser only as Wasm linear memory, with handles across the two heaps. The provers batch confirms it: Idris 2's and Agda's JS backends use the host GC (Agda's represents lists as arrays with copying cons), Dafny's JS runtime uses linear-search sets and a BigNumber per integer, and GHC's wasm backend runs its own GC inside linear memory, where cross-heap cycles with JS cannot be collected. The web batch confirms it again: Ur/Web runs request regions on the server and the browser's GC on the client, PureScript and Links rely on the JS host GC (PureScript copies on every record update), and Flix and Julia have no JS target |
| TS-grade **literal/union inference over a dependent core** | TS and Scala have unions without term dependency; Lean and Bend have dependency without surface unions; Bend has no inference ([type-systems](./type-systems.md#inference-vs-dependent-types)). *Ownership-and-effects batch:* ATS has singleton types for `int`, `bool`, `char` and `addr` over an indexed core solved by constraints, but no unions and no string literal types; OCaml's polymorphic variants (OxCaml) are inferred open unions of tags without dependency; no other ownership-and-effects batch language has literal types. *Provers batch:* still a gap, with three partial inputs. Typed Racket has occurrence typing with propositions on predicate types (the design TypeScript's narrowing descends from) and singleton types for symbols, strings and numbers, over a gradual, non-dependent core whose refinements are experimental. Cedar's validator gives `true`/`false`-sure expressions singleton types and tracks optional attributes a `has` test proved present, but types per request environment instead of using unions. The dependent languages encode literals: Idris 2 checks literals through `fromInteger`/`fromString` with an `auto` proof, F\* writes `x:string{x = "GET"}` and lets Z3 decide it, Haskell has type-level `Symbol`s but no union of literals and no narrowing of a run-time `"GET"`. *Web batch:* still a gap, with two more partial inputs. Elixir's gradual set-theoretic types have unions, intersections, negations and a singleton type for every atom, are sound with no inserted checks, and since 1.20 are inferred for every construct with no annotations (`(integer() -> integer()) and (boolean() -> boolean())` from guards), but only atoms have literal types and there is no dependency ([elixir/type-system](../languages/elixir/type-system.md)). In CUE every concrete value is its own type and unions of literals are plain disjunctions that never widen, but type checking is evaluation, with no static phase. PureScript has literal types at the type level only (`Symbol`, `Int`) |
| A **content-addressed store with user-level, kernel-checked proofs** | Unison: store, no proofs; Lean, Bend, Rattle: proofs over files; Ship: store with compiler-internal Facts; Blood: store with cached check and proof results for compiler-discharged contracts, no kernel and no user-written proofs. No ownership-and-effects batch language has a store; Rust's Aeneas route and the Move/Sui Lean backends put kernel-checked proofs over files. The provers batch does not change this: Rocq, Agda, F\* (`.checked` files) and Dafny (`.doo` artefacts recording verification options) cache per file or library, keyed by digests that detect inconsistency but give no per-definition early cutoff. The web batch adds store shapes without proofs: Nix's content-addressed store of build artefacts (closures, roots, GC, substitution, signatures), and Dhall's imports pinned by the hash of their normal form, so a meaning-preserving refactor keeps the hash ([cue/contrast](../languages/cue/contrast.md#what-each-chose-differently)) |
| **Durable data across type changes** in a hash-identified codebase | Unison's stored `Value` carries no type; Ship and Unison fall back to stable ids ([tooling](./tooling.md#hash-identity-vs-stable-ids-vs-durable-data)). *Changed with Move* (per [move/memory's corrections](../languages/move/memory.md#corrections-applied-to-other-pages)): Move is the best evidence for the durable-data half. Aptos's `compatible` policy freezes a stored struct's fields and public signatures, lets enums grow only at the end and abilities only be added, and checks this when the upgrade is published; Sui publishes each upgrade at a new address, keeps old code callable, and needs a version field in the state, checked by hand ([move/storage](../languages/move/storage.md#upgrades-and-compatibility)). Its code identity is name and address, not hash, so the gap stands as stated. The provers batch adds only counter-examples: Racket's serialized continuations are invalidated by any edit ("a feature, not an error"), and GHC's compact regions and static pointers are readable only by the same binary. The web batch adds three partial inputs, none hash-identified: CUE's subsumption is "the old API version is accepted by the new one", exposed as a query (with false negatives); Elixir loads a new module version while processes keep running the old one until a fully qualified call; NixOS freezes on-disk defaults with `system.stateVersion` by convention. Ur/Web checks at start-up that the database schema matches the program and has no migrations (issue open since 2017) |
| **Linear resources that survive multi-shot handlers** (new with the ownership-and-effects batch) | Koka runs `finally` once per completed strand ("nothing prevents double close"; its book calls the static answer "active research"), and `linear effect` (statically one-shot, tail-resumptive) is used by two stdlib effects; Effekt duplicates whatever a continuation captured and checks counts at run time on LLVM; OxCaml and Rust avoid the question with one-shot continuations or none. Effekt's page names "control-flow linearity" (POPL 2024) as the missing piece ([effekt/effects §23](../languages/effekt/effects.md#23-ideas-to-leave-or-to-handle-differently-options), [koka/effects](../languages/koka/effects.md#18-ideas-to-leave-or-to-handle-differently-options)). The provers batch adds two partial answers, neither for multi-shot: Idris 2's `Control.App` types "may this path throw?" so linear resources are used only where no abort can skip their release, and F\*'s Pulse exceptions carry per-payload ownership protocols so error paths cannot leak (checked, not yet extractable). Racket runs multi-shot continuations in production and leaves re-entry to `dynamic-wind` and custodians, with no static check. *Changed with Links:* the static answer exists. Control-flow linearity ("Soundly Handling Linearity", POPL 2024) tracks whether an operation's continuation may run more than once, is proved sound, and is implemented in Links; but behind `--track-control-flow-linearity`, off by default on `master` and the 2026 `eio` branch, and without the paper's annotation-free variant ([links/memory corrections](../languages/links/memory.md#corrections-applied-to-other-pages)). Restated: no language ships linear resources under multi-shot handlers soundly by default. Flix (multi-shot on the JVM, no linear values) and PureScript's `Run` (multi-shot through a free monad) do not meet the question |
| **Uniqueness proved where it matters, RC elsewhere** (new with the ownership-and-effects batch) | Koka's FP² paper names the combination and Koka does not do it ("Uniqueness types *on top of* RC … Koka does not do this", [koka/memory §19](../languages/koka/memory.md#19-takeaways-as-options)); OxCaml has uniqueness in its modes but in-place overwrite is not compiled; Hylo proves last use statically with no RC fallback (sharing needs copies). Idris 2 shows the two halves side by side without joining them: quantity `1` is linearity, not uniqueness, and RefC's reuse is decided by a run-time count; its page names keeping quantities in the backend IR as the missing step, which would need uniqueness and validation after optimisation ([idris2/memory §19](../languages/idris2/memory.md#19-takeaways-as-options)). The web batch adds one small data point: since OTP 27 the BEAM compiler infers when an unshared tuple may be updated in place, with no annotation and no way to require it ([elixir/memory §19](../languages/elixir/memory.md#19-takeaways-as-options)); Snix's notes point at Lean's and Koka's RC reuse for Nix evaluation |
| A **dependent core with linear resources and no GC** (narrowed by ATS) | ATS2 ships it with DML-style indices from a separate decidable language, not full dependent types; proofs by hand, library internals behind unsafe casts. Full dependent types with QTT-style linearity (Idris 2, Bend) still run on a GC or RC ([ats/memory corrections](../languages/ats/memory.md#corrections-applied-to-other-pages)). *Narrowed again with F\* (per [fstar/memory's corrections](../languages/fstar/memory.md#corrections-applied-to-other-pages)):* F\* is a shipping, fully dependently typed language whose Pulse tier extracts to C or Rust with no GC, but its ownership is a separation-logic proof per program, not linear types, and leaks are allowed. Idris 2's RefC backend runs without a tracing GC, by reference counting with linearity erased. So the gap narrows to: full dependent types where *linearity in the types* removes the GC. The web batch adds a GC-free server with no linearity and no dependent types at all (Ur/Web, by purity, request heaps and an external store) |
| **SMT-grade automation with a stable, checked or recorded verdict** (new with the provers batch) | Dafny and F\* give the automation and show the instability (Mariposa: 2.6–5% and 0.23–0.79% of queries; Everest pinned Z3 4.8.5 for six years), with neither proof objects nor per-call records. Cedar avoids instability by a decidable fragment but trusts cvc5's `unsat`. Liquid Haskell's PLE avoids quantified axioms and fuel, but trusts the solver and has no published brittleness study. Rocq checks certificates from external solvers (SMTCoq, Micromega); Lean's `grind` produces kernel terms; Quint's Veil counts SMT answers only under `--trust-smt`. No input has all three of automation at Dafny's level, stability across solver versions, and a kernel-checked or per-call-recorded verdict ([dafny/verification §9](../languages/dafny/verification.md#9-proof-brittleness), [fstar/overview](../languages/fstar/assessment.md#limitations-and-known-holes), [cedar/verification §6](../languages/cedar/verification.md#what-is-trusted)). The web batch has no SMT-backed checker in use; UrFlow's SMT-style prover is an undocumented experimental flag |
| **Typed dataframes and array DSLs checked before running** (new with the web batch) | Julia carries element type, rank, sizes (`SVector{3}`), physical units (`Quantity{T,D,U}`) and row column names (`NamedTuple{names, types}`) as type parameters, fuses broadcasts through a lazy, interceptable tree, and dispatches to fast code on them; but column names, shapes and units are checked when code runs, `DataFrame` is not parameterised by its column types, and views alias with nothing in the types ([julia/arrays-and-dataframes §8](../languages/julia/arrays-and-dataframes.md#8-what-static-typing-of-these-dsls-would-need)). Python is the same picture from the other side, "every piece working at run time and failing statically" ([python/overview](../languages/python/overview.md)). Links' comprehensions are the one statically guaranteed query DSL (one SQL query per flat result), and Ur/Web types SQL scopes, aggregates and outer joins; neither covers arrays, shapes or units. Julia's page lists what a static version needs: sizes as indices, rows as records with literal names, unit arithmetic at the type level, shape unification for broadcasting, and ownership or copy-on-write for views |
| **Content-named artefacts and identity-named resources in one model** (new with the web batch) | Nix has the artefact half: immutable, hash-named store objects with closures, roots, GC, atomic switch and rollback, and deriving paths for values a later stage produces; and it has no model for mutable state, secrets or external resources, which every Nix deploy tool handles with its own state file ([nix/store §9](../languages/nix/store.md#9-what-the-store-cannot-express)). Alchemy's engine (not a studied language) has the resource half: identity, `read`, `reconcile`, drift. Unison ships closures by hash and Wing deploys resources through Terraform's state, each covering one half. The open question in Nix's page: how a shipped closure can be a content-addressed artefact and capture a resource identity known only after deploy (§4.16) |

---

## 6. Biggest open tensions

| Tension | One side | Other side | Where |
| --- | --- | --- | --- |
| Untagged unions vs erasure vs dependent types | `A \| B` without constructors (TS, Scala, Python) | Erased unions can't be matched soundly; a dependent core needs labels or disjunction proofs. *Provers batch:* Cedar types each request environment separately instead of with unions ("unions appear only by enumeration"); Typed Racket keeps untagged unions with occurrence typing, but over a gradual, non-dependent core; Idris 2 decides what exists at run time by quantity, not by being a type, so a type argument at quantity ω can be matched. *Web batch:* Elixir keeps untagged unions sound and erased, with negation and singleton atoms, because guards and the BEAM's own checks supply the run-time evidence ("strong arrows"), a design its page notes a JS target would weaken; CUE's disjunctions are untagged, discriminated by unification and exponential when nested; Flix's restrictable variants index an enum by the set of cases present | [type-systems](./type-systems.md#untagged-unions-vs-erasure-vs-dependent-types), [cedar/type-system](../languages/cedar/type-system.md#one-check-per-request-environment) |
| Linearity vs functional style | No GC, safe resources (Bend, Rattle, Vine, Blood; Rust, Hylo, ATS, Move) | Bend rejects plain `map`; Blood writes `move`/`mut` at every call, keeps closure literals second-class, and its app code has ~9,000 `.clone()`s. *Ownership-and-effects batch:* Rust rejects correct programs and needs lifetimes, graphs become indices or RC; Hylo and Move turn parent pointers into ids or unsafe pointers; ATS threads `fold@` proofs and its own library falls back to casts. Koka shows the other end: nothing annotated, and one extra reference silently copies a structure. *Web batch:* Links gets linearity by subkinding, so polymorphic code is reused for channels, but inference must default to unlimited; Elixir and Ur/Web avoid the question without a GC on the language side: Elixir by isolation (copy on send, a heap per process), Ur/Web by purity and per-request heaps, each paying elsewhere (copies; no closures at run time on the server) | [type-systems](./type-systems.md#linearity-vs-functional-style), [runtime §12.2](./runtime.md#122-gc-free-vs-closures-and-sharing) |
| Inference vs dependent types | TS-grade inference | Bend: "Nothing is inferred"; Lean auto-bound implicits turn typos into variables. *Provers batch:* Idris 2 erases implicits by default (`0`) and infers no further erasure (Idris 1 did, by whole-program analysis); Agda erases only on request (`@0`); F\*'s extensional equality removes casts on index arithmetic but makes type checking undecidable and solver-dependent; Haskell kept HM inference by keeping types and terms apart. *Web batch:* the inference-first languages here are not dependent: Flix's inference is complete for Boolean effect formulas (NP-hard unification, formulas in errors), Elixir infers every construct with no annotations but users cannot yet state a signature, Ur's inference is heuristic with no completeness statement | [type-systems](./type-systems.md#inference-vs-dependent-types), [fstar/overview](../languages/fstar/assessment.md#2-extensional-type-equality) |
| Runtime code reflection vs parametricity | Closures as data (IAM, serialization, SQL) | `reflect(fn x => x + 0) != reflect(fn x => x)` breaks proof rewriting. *Web batch:* Ur keeps field names opaque for parametricity and free theorems, and pays with no key remapping and labels written twice as strings; Links' query compiler reads closures' IR at run time, so code cannot be erased; CUE keeps function values opaque so they never unify | [metaprogramming §3](./metaprogramming.md#3-tensions) |
| Hermetic compile time vs IO | Cacheable comptime (Zig, Ship); Swift's sandboxed macro plugins | Macros and type providers that read files and URLs (Lean, Scala, F#); Wing preflight with `fs` and `util.exec`; Rust proc macros and `build.rs` (a supply-chain surface: `cargo-vet` audits, an August 2026 crate attack). Swift's hermetic macros pay by seeing syntax only. *Provers batch:* Racket isolates compile-time state per module instance but allows IO; Template Haskell's IO is untracked; Idris 2's elaborator reads files untracked; Agda's `execTC` allow-lists system calls and leaves `--safe`. *Web batch:* Terra's generator is full Lua with unrestricted, uncached IO; Elixir's module bodies run at compile time and every macro use is a compile-time dependency; Julia's generators are pure by contract only; at the hermetic end, Nix's pure evaluation mode pins every external read by hash and forbids import from derivation in CI, and CUE evaluation is hermetic with every injection point declared | [metaprogramming §3](./metaprogramming.md#3-tensions), [tooling](./tooling.md#hermeticity-vs-convenience), [racket/metaprogramming §6.7](../languages/racket/metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing) |
| Resumable continuations vs native speed | Multi-shot handlers for search ([OQ 11](../design.md#open-question-11-continuations)) | Unison's JIT compiles only tail-resumptive handlers; Ship and effect have no user resume; Blood has no continuations at all (layers return, `suspends` marks the ops that may pause). *Changed with Koka and Effekt:* multi-shot without a GC exists on native code (Koka: RC'd closure chains built by yield bubbling, no stack switching; Effekt LLVM: RC'd segmented stacks, O(1) one-shot, copy only when shared). The cost moved from speed to resources: what a continuation holds is re-run or duplicated (see §5). OxCaml stays one-shot on fibers; Rust's `async` is a one-shot state machine. *Changed with Racket and Haskell:* Racket runs multi-shot delimited continuations in production, on Chez Scheme with a tracing GC; GHC 9.6 added delimited-continuation primops, but the effect libraries that won (effectful, Bluefin) gave up multi-shot for predictable `bracket` semantics and speed, and no safe production library is built on the primops. *Web batch:* Flix runs multi-shot handlers on the JVM by making every call return a value, a thunk or a suspension, with copy-on-capture frames (an allocation and type test per effectful call); Links compiles deep handlers to CPS JavaScript (about 2× slower than its interpreter) and, on a branch, to WasmFX (10× or more over CPS in one study); PureScript's `Run` gets multi-shot from a free monad at an allocation per operation | [effects §3](./effects.md#3-tensions), [runtime §12.6](./runtime.md#126-multi-shot-continuations-vs-native-speed), [haskell/effects](../languages/haskell/effects.md#what-to-take-options) |
| Effect rows vs signature noise; inferred vs stable | Every capability visible | Four-service rows (Ship), thirteen in one Blood function; inferred error sets silently widen callers. *Ownership-and-effects batch:* Koka infers rows and keeps them small with aliases; Effekt removes effect variables from higher-order signatures by making blocks second-class (two universes of functions, no currying); Swift avoids error unions with one thrown type; SPARK generates `Global` when absent and checks it when written. *Provers batch:* Haskell's transformer stacks (n² instances, order-dependent semantics) and eight effect libraries; F\* removed WP indices from effect types in 2026 for complexity; Quint infers modes and checks them against declarations. *Changed with PureScript:* the noise can outweigh the benefit; PureScript removed its `Eff` row after four years because, with no handlers and one runtime representation, it cost unification errors and guaranteed little. Flix keeps effects complete and inferred with set formulas, and abstraction-site sub-effecting removed all 47 effect upcasts from its standard library | [effects §3](./effects.md#3-tensions) |
| Concurrency vs verification | Fibers, races, STM | Start order and batching are "scheduler facts, not program facts"; Blood makes the scheduler a swappable `Tasks` layer, with a seeded deterministic one for tests. *Ownership-and-effects batch:* static data-race freedom exists in three forms (Rust `Send`/`Sync`; Swift actors + regions; OxCaml portability/contention, proved in Rocq/Iris), none of them about scheduling; SPARK verifies only Ravenscar/Jorvik static task sets; Hylo (designed) allows communication only at spawn and join, so a parallel program is a fork/join over disjoint values; Effekt and Koka's JS are single-threaded. *Provers batch:* P interleaves machines only at sends, creates and receives, sound because a machine's private steps commute with everyone else's; TLA+ makes concurrency interleaving plus stuttering, with fairness a separate assumption; Haskell's STM types a transaction so only `TVar` effects run inside. *Web batch:* Elixir gets data-race freedom on all language values with no type discipline, by share-nothing isolation (copy on send, a GC per process), and contains failures by supervision, but mailboxes are untyped; Ur/Web makes every server request a serialisable database transaction, retried on conflict, with client code on cooperative threads; Flix lets spawned threads touch only primitive effects and a `Global` region | [effects §3](./effects.md#3-tensions), [p/overview](../languages/p/assessment.md#questions-it-raises) |
| Nets: parallelism vs per-core speed | Automatic parallelism, exact cost counts | ~50–100× native per core *(our estimate, unverified)*; Bend left HVM over it | [runtime §12.3](./runtime.md#123-nets-parallelism-vs-per-core-speed) |
| One semantics vs fast runtime representations | "The code the prover reasons about is the code that runs" | Lean keeps two models per type; Bend's backends disagree with the theory. *Provers batch:* F\*'s three memory tiers meet only at extraction; Rocq's `Extract Inductive nat => int` changes semantics silently; Idris 2's `Int` width differs per backend; Dafny's compilers are untrusted and have shipped "verified program, wrong executable" bugs. *Web batch:* Links' `Int` is an OCaml `int` on the server and a JS number on the client, so one expression differs past 2⁵³; PureScript's `Int` wraps at 32 bits and its `String` is UTF-16 with lone surrogates; Ur/Web's one source follows region rules on the server and GC rules in the browser | [runtime §12.1](./runtime.md#121-one-semantics-four-engines-three-backends) |
| SMT convenience vs trust | Push-button refinements (SPARK, Move Prover, Verus, Creusot) | Solver in the TCB; AnTT runs zlib on tactics only; Blood stays in a decidable difference-constraint fragment with no SMT (Inferred). *Ownership-and-effects batch:* SPARK trusts Why3 and four provers but publishes its assumptions; Move needs monomorphization, triggers and seeds against instability and adds Lean backends; ATS's hand-written Fourier–Motzkin solver can be swapped for Z3, unsound on floats if `real` is trusted; in Rust's ledger only RustBelt and Aeneas end in a kernel. *Changed with Dafny, F\*, Cedar and Liquid Haskell:* the cost of SMT is also instability, measured: Mariposa found 2.6–5% of Dafny queries and 0.23–0.79% of F\* queries unstable under newer Z3, AWS deployments slipped up to 14 days, and stabilising meant tripling proof text; F\* pinned Z3 for six years and dropped hint files in 2026. Two ways around it: a decidable fragment (Cedar: sound and complete, solver still trusted) and no quantified axioms (Liquid Haskell's PLE). See §4.12 | [verification §4](./verification.md#4-tensions), [dafny/verification §9](../languages/dafny/verification.md#9-proof-brittleness) |
| Cache speed vs soundness | Proofs cached by hash ([design §9.3](../design.md#93-caching-and-early-cutoff)) | AnTT: "the cache is its weakest part", 21 of 591 wrong yeses came through it | [verification §4](./verification.md#4-tensions), [tooling](./tooling.md#cache-speed-vs-trust) |
| Store vs files | Free renames, per-definition merges, structural gates | Editors, grep, GitHub review and agents work on files; Blood keeps files as the editing surface and syncs a store behind them. *Web batch:* Nix keeps a store for build results and files and Git for code, and its tooling page names content-addressed definitions as what it lacks | [tooling](./tooling.md#store-vs-git-github-editors-agents) |
| Hash identity vs stable ids vs durable data | Exact identity, sound caches | Data typed by an old hash becomes unreadable. *Web batch:* coarser identities fail more often: an Elixir closure dies when any function in its module changes (module MD5), a Links continuation when IR ids are renumbered, a Julia anonymous function when it is renamed; Ur/Web's names from module paths are the stable-id half alone | [tooling](./tooling.md#hash-identity-vs-stable-ids-vs-durable-data) |
| Honest grades vs one green light | Four verdicts (`Proved`/`Checked`/`Sampled`/`Unknown`) | Bend and Rattle gates are pass/fail; Ship's grades are prose only; Blood's `pkg/verify` model checker does return five (`Proved`/`Bounded`/`Sampled`/`Violated`/`Unknown`), but only as a library. *Changed with SPARK:* a second axis. SPARK grades the *breadth* of properties (stone → platinum), orthogonal to the *strength* the four verdicts grade, and reports each unproved check with a severity and each justified one with a reason; its levels are convention, not declared in code ([spark/levels](../languages/spark/levels.md#relation-to-verdict-grades)). *Changed with TLA+, P and Rosette:* TLC's exhaustiveness is probabilistic (64-bit fingerprints), so a `Checked` verdict should carry its bound and collision estimate; P reports "correct up to step N"; Rosette's `unsat` is sound or complete depending on a declared finitization policy and "must not be reported as `Proved`"; Quint's Veil makes `--trust-smt` part of the verdict. *Web batch:* CUE's subsumption may answer "no" when the answer is "yes" but never the reverse, and says so; Elixir's checker and Dialyzer report only code that will certainly fail; Nix separates "named by content" from "produced by this recipe", a verdict that names what it trusts | [verification §4](./verification.md#4-tensions), [tla/verification](../languages/tla/verification.md#what-each-verdict-means) |
| Inferred vs declared permissions (new with Wing) | Wing infers operations from call sites: no annotations, an unused capability is never granted | Every abstraction step loses the information: a resource passed as a parameter is a compile error (#7037), a call through an inflight interface compiles and fails at run time with a permission error (#6673); Alchemy's declared bindings survive abstraction but grant what is bound, called or not. *Ownership-and-effects batch middle paths:* SPARK generates `Global` from bodies and checks it where declared (and can warn when a public subprogram's is missing); Effekt infers a closure's capture set and carries it in the closure's type, so it survives parameters. *Provers batch:* Cedar shows the declared side can be checked: hand-written policies analysed for equivalence and "no new access"; and the Autopilot/Access Analyzer pair shows the two inferred bounds (static over-approximation, log under-approximation). *Web batch:* Flix infers effect sets and then locks them per dependency, so inference and declaration meet in a reviewed lock file; UrFlow checks code against declared SQL policies | [wing/phases §11.4](../languages/wing/phases.md#114-where-each-model-puts-the-hard-part), [cedar/policies-as-types §8](../languages/cedar/policies-as-types.md#8-how-existing-systems-approximate-this) |
| Phase in types vs shared helpers (new with Wing) | Phase on every function type makes infrastructure-at-runtime and runtime-calls-at-deploy type errors | Without phase polymorphism every helper is written per phase; Wing's `unphased` has been rejected since 2022 (#435). The batch shows the same cost for colours: Rust's `async`/`const`/`try`/`unsafe` split APIs, Swift's `async` has no `reasync`, and OxCaml generates per-mode copies with `ppx_template` because mode polymorphism is still Alpha. *Web batch:* Ur/Web avoided sidedness types as "too complex" and its users named the resulting whole-program analysis their top complaint; Links made locations run-time hints, so wrong-side calls fail at run time; the typed and polymorphic RPC calculi (location polymorphism plus a monomorphising slicing compiler) exist on paper | [wing/phases §4](../languages/wing/phases.md#4-phase-independent-code) |
| Rows vs capabilities (new with Koka and Effekt) | Koka: a row says what a function does; handlers found dynamically through an evidence vector (constant-offset when the row is closed); always first-class functions | Effekt: a set says which capabilities the caller provides; handlers bound lexically, so a library's internal handler never intercepts its argument's operations; costs second-class blocks and boxes. Effekt's page points to Tang and Lindley's modal calculus (2025), which encodes both. *Web batch:* a third algebra, Flix's Boolean set formulas, gives exclusion (`ef - X`) and upper bounds with complete inference but dynamic, deep handler binding; Links' rows add absence (`Op-`) as a negative capability; PureScript's experience is that a row needs operational meaning to be worth having | [effekt/effects §20](../languages/effekt/effects.md#20-comparison-with-koka-and-scala-3), [effects §3](./effects.md#3-tensions) |
| Linearity on the type vs on the binder vs on the use (new with the ownership-and-effects batch) | On the type: Move abilities, Vale's withheld `drop`, Hylo's `Deinitializable`, Swift's `~Copyable`; one declaration decides, generic code constrained (`T: drop`) | On the binder (Bend marks, Idris 2 quantities) or as a mode on the use (OxCaml `once`/`unique`, inferred in a file, written in interfaces): a type can be linear in one place and shared in another. Move's own question: "a type that is linear in some contexts cannot be expressed". *Provers batch:* Idris 2 puts the quantity on every binder; Haskell on the arrow (`%1 ->`), so existing types are reused; F\* keeps linearity out of the types altogether (affine types were dropped in 2015; Pulse proves ownership instead), which its Everest authors now regret for Rust-style code | [move/overview](../languages/move/assessment.md#questions-it-raises), [oxcaml/modes](../languages/oxcaml/modes.md#the-axes), [type-systems §2.8](./type-systems.md#28-ownership-linearity-quantities-and-modes), [fstar/memory](../languages/fstar/memory.md#19-takeaways-as-options) |
| Verification inside vs outside the language (new with the ownership-and-effects batch) | Inside: SPARK contracts and Move `spec` blocks are part of the source, one spec language, prover in the CLI and CI | Outside: Rust has seven verifiers and seven spec dialects, specs pinned to toolchain versions, contracts unstable for years; but the outside route produced the largest kernel-checked result (Aeneas → Lean). *Provers batch:* Liquid Haskell is the outside route as a plugin and always lags the host compiler (one release per GHC version, type classes still partial); TLA+ and P specs are separate artefacts that drift from the code (§4.13); F\* and Dafny are inside. *Web batch:* Links proves each calculus on paper and tests the implementation (about 1,400 cases); Elixir's OTP team keeps TLA+ models beside the code; UrFlow shipped as an undocumented experimental flag | [rust/verification](../languages/rust/verification.md#trade-offs-observed), [verification §4](./verification.md#4-tensions), [haskell/liquid-haskell](../languages/haskell/liquid-haskell.md#8-limits) |
| Memory-model ambition vs delivery (new with the ownership-and-effects batch) | Layers that remove run-time cost (Vale regions, hybrid-generational memory; OxCaml uniqueness reuse; Swift lifetimes; Rust Polonius) | The run-time or simple core ships fast and the removing layers take years or fail: Vale abandoned hybrid-generational memory after 30+ attempts and was archived; OxCaml's overwrite is unimplemented; Swift's ownership work runs from 2023 past 2026; Polonius has been in progress since 2018 | [vale/overview](../languages/vale/assessment.md#trajectory-and-why-it-stopped), [memory](./memory.md) |
| Features in the checker vs a small trusted base (new with the provers batch) | Rich logic reaches users quickly when the checker implements it: Agda's case trees, cubical paths, sized types and rewrite rules; Rocq's guard condition, cumulativity and VM in the kernel; Idris 2's whole elaborator | Each feature is a soundness surface: Agda ~100 historical `false` issues (seven open ones are sized types, "known inconsistent for a decade"); Rocq ~21 guard-condition bugs and a 2026 wave found by AI review; Idris 2 `Type : Type` and 12 open issues. Lean keeps termination out of the kernel; F\* moved VC generation into one Core module | [agda/overview](../languages/agda/assessment.md#what-to-leave-options), [rocq/verification](../languages/rocq/verification.md#options-and-questions) |
| Specification beside the code vs specification as the code (new with the provers batch) | A separate model stays small enough to check: MongoDB's spec grew from 42,034 to 371,368 states (2 s to 14 min) when brought closer to the code; P and TLA+ let engineers model designs in hundreds of lines | Every measured case drifted; MongoDB abandoned trace checking after 10 weeks; P stopped generating code, so its models are checked and the shipped code is not; Rosette and Dafny's function-by-method keep one source but bound or duplicate it | [tla/practice](../languages/tla/practice.md#mongodb-2020), [tla/verification](../languages/tla/verification.md#how-often-they-drift) |
| A decidable fragment vs expressiveness (new with the provers batch) | Cedar: complete analyses with counterexamples, no "unknown", because the language has no loops, functions or set quantifiers | Every feature request is judged by "can it be modelled in Lean, does validation stay sound, does the SMT encoding stay decidable"; `any?`/`all?` was accepted and then withdrawn; AWS IAM's `?` wildcards already put Zelkova outside such a fragment. *Web batch:* the same trade for targets: Links bans recursion in queries to guarantee one SQL query; Flix rejects Datalog with recursion through negation; CUE bans recursion and pays with no general functions | [cedar/verification §7](../languages/cedar/verification.md#7-what-the-language-gave-up-for-decidability) |
| A separate type-level language vs types as values (new with the provers batch) | Haskell keeps HM inference, predictable erasure and a huge ecosystem with type families, `DataKinds` and singletons; Servant's typed routes are built this way | Functions written twice or bridged by singletons; no Π-types after fifteen years; every "partial" score on Haskell's metaprogramming scorecard traces to it. Idris 2 and Agda compute types with ordinary total functions, at the cost of annotation (quantities, `@0`) and a weaker trust story. *Web batch:* PureScript is the separate-language route without type families: type classes are its only type-level computation, results reachable only as constraint outputs; Ur computes rows with a fixed set of laws and no case analysis; Terra and CUE make types plain values, computed by Lua or by evaluation, and checked only once they exist | [haskell/metaprogramming](../languages/haskell/metaprogramming.md#what-to-leave-options), [idris2/metaprogramming](../languages/idris2/metaprogramming.md#options-to-take) |
| Tier or stage by analysis vs in the types (new with the web batch) | Ur/Web decides which side code runs on by whole-program analysis: no extra types, and helpers run on either side without annotation; Links defaults unannotated functions to "both" | Ur/Web's users named the late, confusing sidedness errors their top complaint, and inlining can move work across sides and break valid programs; Links finds wrong-side calls at run time. Wing puts phase in every type and pays with per-phase helpers ("Phase in types vs shared helpers" above) | [urweb/typed-web §10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets), [links/tiers §2](../languages/links/tiers.md#2-location-annotations) |
| Unification vs override for composing configuration (new with the web batch) | CUE: a concrete value is final, so files and teams compose in any order and every value seen is the value deployed | Override is what users write (Jsonnet, Pkl amends, KCL's `=`, NixOS priorities, Alchemy's spread-and-override props); CUE needs a second mechanism for defaults, which silently yield to constraints; the NixOS module system shows overrides made checkable by numeric priorities | [cue/overview](../languages/cue/assessment.md#questions-it-raises-for-us), [nix/modules §4](../languages/nix/modules.md#4-priorities-and-ordering) |
| Checking by evaluation vs a static phase (new with the web batch) | CUE, NixOS option types and Julia carry rich types (literals, bounds, sizes, units, merge rules) and check them exactly on concrete values, with no false positives | Nothing is known before values arrive: CUE reports a schema with holes as "incomplete", a NixOS type error surfaces only when that option is forced, Julia's DSL errors arrive at run time. A plan stage needs the shape checked before deploy-time values exist | [cue/type-system](../languages/cue/type-system.md#what-to-leave-options), [nix/modules §7](../languages/nix/modules.md#7-what-it-costs) |
| A separate meta-language vs one language at every stage (new with the web batch) | Terra: generators in a convenient dynamic language, a tiny object language ("only around 15k lines"), generated code with no runtime of its own | Generators are unchecked ("not possible to guarantee that they will work for all intended inputs"), two languages to learn, values crossing silently as raw pointers; MetaOCaml, Scala 3 and LMS guarantee "well-typed generator ⇒ well-typed code" by using one language | [terra/staging-compared §3](../languages/terra/staging-compared.md#is-the-meta-language-the-same-language), [terra/metaprogramming](../languages/terra/metaprogramming.md#11-limits) |
| State in the payload vs state on the server (new with the web batch) | Links 2006: the server's continuation travels in the page, so the server holds nothing between requests, the shape that fits Lambda and Workers | Payloads must be authenticated, versioned and size-bounded, and Links does none; Links 2019 added a persistent server with sessions over WebSockets, whose per-client state leaks when a browser vanishes silently; Ur/Web keeps all state in SQL instead; React Server Components encrypt captures per build | [links/tiers §7](../languages/links/tiers.md#7-the-persistent-server-processes-sockets-distribution), [links/memory §19](../languages/links/memory.md#19-takeaways-as-options) |

### Options added with the ownership-and-effects batch

This page had no options list; these are the ownership-and-effects batch's options that bear most on the stated goals (IAM from types, three stages, native without GC plus JS, verification). Each is one input's precedent, not a choice.

| Option | Precedent | Cost recorded on the language page |
| --- | --- | --- |
| Capture sets on first-class closures as the input to a least-privilege policy | Effekt boxes (`at {…}`), computed with no annotation | Needs per-resource capabilities instead of one `io`; capture inference with continuations not fully algorithmic; open soundness bug #1176 |
| A per-resource access mode in the effect description, generated from bodies, checked when declared; abstract names for resource groups | SPARK `Global` (`Input`/`Output`/`In_Out`/`Proof_In`), `Abstract_State`, `Modifies` | No effect polymorphism for higher-order code; coarse when generated from code outside the subset |
| Lexical handlers by capability passing as the semantics of Layers | Effekt | Two universes of functions; handlers not found by type alone |
| Operation kinds that price control flow; one-shot by default with an explicit multi-shot kind | Koka `fun`/`ctl`/`final ctl`/`linear effect`; Effekt's and Koka's pages both pose it as an option | Two classes of effects to learn; control-flow linearity still research |
| Evidence passing to compile handlers to plain code on C, Wasm and JS | Koka | A `yielding` test after every effectful call; non-tail-resumptive operations allocate |
| Precise RC with reuse and checked in-place annotations; uniqueness proved where it matters | Koka Perceus + `fip` (the uniqueness half is not done anywhere) | Invisible performance; no reuse on JS |
| Must-use values by withholding drop, for protocols that must complete | Move hot potatoes, Vale Higher RAII, Hylo | Viral through generics; errors speak of abilities, not protocols; open question under multi-shot handlers |
| A type-level "durable" marker and checked compatibility rules for stored types, enforced at publish | Move `store`/`key`, Aptos `compatible` policy, enum variants only appended | Field additions need new types or dynamic fields |
| Re-verify the shipped artefact at the receiving end | Move's on-chain bytecode verifier | A second checker to maintain; its bugs are critical |
| Ship a closure as function identity plus serialized captures; only storable captures and persistent signatures | Aptos Move function values | Code identity by name, body may change under it; lambdas storable only as curried persistent functions |
| Typed quotations as the representation of code for a later stage | OxCaml `<[ … ]>` + `Eval` (Beta) | Compiler at run time, native only, late compile errors |
| Closures-to-data by macro for queries | Swift `#Predicate` / `#Expression` | A syntax whitelist; semantics differ from ordinary closures |
| Exact static tree types for UI, hidden behind opaque result types | SwiftUI result builders + `some View` | Type-check time, opaque errors, no literal values in the type |
| Modes beside types, inferred within a file, legacy defaults | OxCaml (locality, uniqueness, linearity, portability, contention) | Nine axes; mode polymorphism Alpha; interfaces annotated |
| A named assurance ladder per module, possibly enforced by the checker | SPARK stone → platinum | Stratified checker and report; in SPARK it is convention only |
| A written, numbered list of what proofs assume | SPARK User's Guide | Prose, not machine-checked |
| Ownership as a proof device so the prover treats pointers as values | SPARK, Rust verifiers, Move, Hylo's MVS | Graphs need ids, indices or escape hatches |
| Pure translation of mutating code for a dependent kernel | Rust Aeneas → Lean | A trusted translator; proof-to-code ratio ~14:1 on SymCrypt |
| Sandboxed macros that declare the names they introduce | Swift | Syntax only, no semantic queries |
| Indexed types over a separate decidable static language, proofs erased | ATS | Index language fixed by hand; proofs by hand; opaque errors |

### Options added with the provers, specification and language-oriented batch

Same form: the batch's options that bear most on the stated goals (dependent types, IAM from types, three stages, verification with SMT and a small kernel, native plus JS, agents). Each is one input's precedent, not a choice.

| Option | Precedent | Cost recorded on the language page |
| --- | --- | --- |
| Quantities on binders, types checked at quantity 0: erasure and linearity from one rule, erasure stated in signatures | Idris 2 (QTT) | Annotation on every binder; no quantity polymorphism; linearity dropped before code generation |
| Relevance, not "being a type", decides what exists at run time, so a type kept at quantity ω can be inspected | Idris 2 | Users choose per binder; implicits erased by default break code that read them |
| Several "doesn't matter" modalities (erasure, irrelevance, `Prop`) on one modality mechanism, plus automatic erasure of forced indices and proof-only types | Agda | Each modality needs its own soundness story; erasure guarantees differ per mechanism |
| A policy sublanguage cut to fit a sound and complete SMT encoding, with "every validated term compiles" as a theorem | Cedar (`compile_well_typed`, SymCC) | No quantifiers, user functions or string operations; solver still trusted |
| Compile each closure's effect row to a typed policy *template* at compile time, link resource ARNs at deploy, and check both containments with `implies?`-style queries | Cedar templates + SymCC; [cedar/policies-as-types §6](../languages/cedar/policies-as-types.md#6-options-for-checking-containment) (analysis there) | Needs a resource-indexed row, a decidable target fragment (literal ARNs, trailing `*`), and a trusted or checked operation → action table |
| Generate effect operations from SDK models and attach the operation → action map from the Service Authorization Reference, with an explicit "assumed" marker for hand-filled entries | IAM Policy Autopilot (data); Lean's named axioms (marker) | AWS's mapping is incomplete; Forward Access Session dependencies are expert-written |
| A "no new access" deploy gate: the plan shows the permission diff per environment | Cedar `implies?`, Access Analyzer `CheckNoNewAccess` | One query per environment; Access Analyzer's `FAIL` may be spurious and is charged |
| An executable model in the language's own prover, with the production implementation differentially tested against it | Cedar (Lean model + DRT nightly) | Two implementations; production code tested, not proved |
| A kernel plus an independent re-checker that shares no code with it; a trust report listing axioms, switched-off checks and the evaluators the kernel trusted | Rocq (`rocqchk`, `Print Assumptions`), with its gaps (shared code, VM not listed) | A second checker to maintain; native evaluation either in the TCB or a recorded axiom |
| A minimal kernel mode for agent-generated proofs, with convenience features disabled or re-checked | Rocq verification page (analysis there, after the 2026 bug wave) | Fewer programs accepted directly |
| SMT verdicts counted only under an explicit trust flag, kernel proofs otherwise | Quint → Lean (Veil) `--trust-smt` | Kernel proofs need expert or agent effort |
| A small, separate VC generator with the elaborator, unifier and tactics untrusted | F\* Core (Nov 2026) | Still trusts the SMT encoding and Z3; not a kernel |
| Specifications as ordinary types (a `squash` binder plus a result refinement) rather than WP indices on effects | F\* 2026 simplification | Compositional WP reasoning moves into libraries (Pulse) |
| Separation logic as the GC-free tier, extracting the same source to C or Rust | F\* Pulse | Specs on every function; a second checker; leaks allowed |
| Refinements with liquid inference for local binders and reflection + PLE instead of quantified axioms | Liquid Haskell | First-order linear logic; qualifiers limit inference; termination needed under non-strictness |
| Contracts in signatures with modular verification, function-by-method, subset types with witnesses, and hiding (`opaque`, `reveal`, opaque blocks) | Dafny | Brittleness at scale; two definitions per function |
| Brittleness measured in CI (resource counts, seed mutation, variance gates) and an `audit` command for every assumption | Dafny `measure-complexity`, `dafny audit` | N× verification time; audit misses files not on the command line |
| One spec, several engines (simulate → bounded SMT → explicit-state → kernel proof), the verdict naming the engine and its bound | Quint; P (with a separate proof model) | Every engine must accept the same fragment, or report which construct blocked which engine |
| `nondet` / `choose` as one construct (or effect) that each engine handles its way: sample, enumerate, make symbolic | Quint modes; P `$`/`choose` | Bounded domains; all other nondeterminism must go through it |
| Specifications as observer handlers over the event stream, with `hot` states for liveness; "every message handled" as a default property | P | Monitors see events, not state (PVerifier had to add state access); liveness by bounded heuristics |
| Trace validation and log monitors that check the deployed runtime against the same model | PObserve, TLA+ trace validation (CCF in CI) | Logs need the model's atomicity; hand-written parsers are a trusted bridge |
| Report a `Checked` verdict's bound: constants, depth, symmetry, fingerprint-collision probability; differential-test the engines against each other | TLC, FuzzTLA | More to read; a cost that grows with the number of engines |
| The verifier as the language's own interpreter run on symbolic values, with a symbolic profiler | Rosette (SVM, SymPro), Serval | Interpreter limited to liftable constructs; bounded only; domain-specific optimisations (`split-pc`) |
| Interfaces as first-class type-level values with several interpreters (server, client, docs) | Haskell Servant | Long errors; compile time grows with API size; in Haskell, a separate type-level language |
| Typed type representations that yield equality evidence | Haskell `TypeRep a` / `eqTypeRep` | `Typeable` evidence must be passed or tabled |
| Static code plus a serialized environment for shipped closures, captures restricted to top level or serializable values, dynamic context refused | GHC static pointers (10.0 rule), Racket `serial-lambda` | Identity by binary or syntactic position unless content-addressed |
| Stage separation by fresh module instances per phase, with phase-shifting imports as the only sharing | Racket | Helpers instantiated twice; not hermetic (IO allowed) |
| A language as a library: `#lang` with interposition points, hygiene by sets of scopes, binding spaces | Racket, Rhombus | Tooling must query each language; users learn which space a position is in |
| DSL checkers that hand the core a typing derivation (typed splices) | F\* `#lang-pulse` | A typing judgment specified inside the language; plugin ABI tied to compiler internals |
| Occurrence typing with user-declared propositions, and blame at every run-time trust boundary | Typed Racket, Racket contracts | Wrappers cost on higher-order values (up to 105× in 2016 configurations) |
| Holes, case split and proof search over a machine protocol shared by editors and agents | Idris 2 IDE protocol, Agda interaction protocol, Rocq Pétanque | Protocol churn breaks clients |
| Reverse-dependency CI with overlays as the stability mechanism for proof libraries | Rocq (~80 projects) | Large CI budget; a social contract |
| Verified extraction through a common erased IR (λ□) instead of writing native backends | Rocq (MetaRocq, CertiRocq), Agda (agda2lambox) | Young; the front-end step is unverified; a GC spec is still assumed |

### Options added with the web, staging, infrastructure and data batch

Same form: the batch's options that bear most on the stated goals (mapped and structural types, effects and Layers, three stages with serializable closures, IAM from types, typed JSX and dataframes, native without a GC plus JS, content-addressed tooling). Each is one input's precedent, not a choice.

| Option | Precedent | Cost recorded on the language page |
| --- | --- | --- |
| Rows as a kind with `map` and `++` whose laws (fusion, map over concatenation, AC of `++`) are part of definitional equality | Ur | Only uniform maps; no key remapping or filtering; errors print `map` and unification variables |
| Solver-built row relations (`Union`, `Nub`, `Lacks`, `RowToList`) and inspectable type-level strings; in a dependent core, the same as total functions so results can be named | PureScript | Relational encodings run one character per instance; results reachable only through constraints |
| One row mechanism for records, variants, effects and protocols, with absence (`l-`, `Op-`) as a negative capability | Links | Presence variables in inferred types; no type-level iteration |
| HTML typed by context flags and form-field rows, so a form's handler type is derived from the form; exact trees on request | Ur/Web | Loose content model ("contexts are maintained in a somewhat ad-hoc way"); `useMore` in generic code |
| Per-element attribute rows for HTML; template strings parsed by the type checker | PureScript Halogen, Deku | Rows kept in sync with "a living standard"; compile time grows with props and template length |
| SQL as typed combinators (tables in scope, aggregate-only columns, outer joins making columns `option`) with prepared statements and caching derived from the typed query | Ur/Web, Sqlcache | Large signatures; no migrations; dialect differences |
| "Can be staged to target T" as an effect, with a normalisation theorem (one SQL query per flat result) | Links `wild` (PEPM 2014: as expressive as quotation) | Recursion banned in staged code; closures must keep their code available |
| Sidedness or stage in the effect type, with `rpc` as the handler that crosses | Ur/Web's road not taken; the typed RPC calculi (Links group) | Location polymorphism and inference the language must carry |
| Every server effect a transaction: automatic restart on conflict, messages and external actions released at commit | Ur/Web | All effects undoable or deferred; a commit protocol per FFI author; one database |
| A request heap reset per invocation, regions placed by type, long-lived state only in external stores | Ur/Web | No in-memory state across requests; no closures surviving to run time; some well-typed programs do not compile |
| Effect types as Boolean set formulas with complete inference (exclusion, upper bounds, `program − allowed = ∅` as a type question) | Flix | NP-hard unification; formulas in error messages |
| Library effects with stackable middleware handlers that re-raise (retry, circuit breaker, allow-list, dry-run, in-memory FS) | Flix | Handler order semantic but untyped; no acquire/release or shared construction |
| Effect hierarchies with explicit "run leaf into parent" handlers for per-operation least privilege | Flix file-system effects | A handler per edge; no subtyping |
| Security contexts per dependency plus an `effects.lock` of each dependency's effect signatures; the same lock per closure as a deploy-time permission diff | Flix (package level); deploy-gate use posed on its page | Holds only when interop and casts are closed; no resource granularity |
| An effect row only with operational meaning (handlers, compiled code or IAM grants) | PureScript's removed `Eff` row as the counter-example | Phantom rows cost unification errors for little guarantee |
| A typed, row-polymorphic Datalog sublanguage with static stratification as the policy and graph-query core | Flix Datalog | A second evaluator; solver 8–13× slower than Soufflé's interpreter; computed, not proved |
| Supervision strategies and shutdown budgets on Layer nodes | Elixir supervisors beside effect's `Layer` + `Scope` (option posed on its page) | Restart correctness needs idempotent construction; nothing types siblings today |
| Share-nothing actors with per-actor heaps, possibly RC- or region-managed on a native target | BEAM per-process heaps | Copies on every send; large data needs special shared kinds |
| Closures shipped as (code hash, captures), authenticated and versioned | Elixir (module MD5), with Links (no authentication) and Next.js per-build keys as the bounds | Both ends need the same code; per-definition hashing (Unison) avoids whole-module invalidation |
| Gradual set-theoretic types with singleton atoms and negation, sound and erased by counting run-time checks the target already performs | Elixir ("strong arrows") | Exponential worst case; a JS target checks less, so fewer functions are strong |
| A world-age rule: each stage runs against a snapshot of definitions, newer ones visible only at defined points | Julia | "Method too new" errors; an explicit `invokelatest` escape |
| Specialisation per concrete type tuple, cached by content hash, as the native-target strategy | Julia (without the hash) | Compile latency, code size, invalidation |
| Inferred effect bits (`:consistent`, `:nothrow`, `:terminates`) used for compile-time evaluation, as proof obligations rather than trusted assertions | Julia `infer_effects` / `@assume_effects` | Julia's assertions are UB when wrong |
| Broadcast fusion as a syntactic guarantee over a typed lazy expression tree; sizes, units and column names as type parameters | Julia broadcasting, StaticArrays, Unitful | Checked only at run time in Julia; static shapes need indices |
| Split cross-stage values into by name, by value and a kind for cannot-cross; check each generated fragment as it is built | Terra staging comparison, MetaOCaml | A kind or effect for non-liftable values; declarations typed up front |
| Compartmentalised runtimes: later-stage code never needs the earlier stage's runtime | Terra | Cross-stage references must be data |
| Lazily queried, memoised, termination-bounded type properties for resource types whose shape comes from a provider schema | Terra exotypes | Termination by convention and a depth cap |
| A content-addressed artefact store with closures, roots and GC for build and deploy outputs, beside identity-named resources | Nix store | A daemon, disk use, a trust model for builders |
| Deploy dependencies tracked in values' types, as string context tracks them in strings | Nix string context, Guix gexps | A staged type system |
| Forbid stage mixing by default; typed placeholders (`drv^out`) for later-stage values | Nix (IFD, deriving paths) | Some generators move to separate steps |
| Type-directed merge with priorities and shape separated from values for configuration as a fixed point | NixOS modules (Nickel for contracts) | A merge law per type; `mkIf`-style recursion traps if shape and values mix |
| Literal, refinement and record types as one lattice with `&` as meet; subsumption as a first-class query for compatibility and policy containment | CUE | No static phase; regex inclusion and cross-field constraints need real decision procedures |
| Effects as dataflow tasks that start when their inputs are concrete | CUE `cue cmd` | Discovery dynamic; batch-only, monotone |
| Imports pinned by the hash of their normal form | Dhall (via CUE's contrast page) | Needs a terminating normaliser |
| Record the trust kind of a deploy verdict: content-checked vs recipe-trusted | Nix store | Two kinds of identity in the store |

---

## 7. Perspective documents

| Document | One line |
| --- | --- |
| [type-systems.md](./type-systems.md) | Values and equality, numbers, text, ADTs and rows, unions and literals, dependent types, refinements, ownership, effects in types, termination, soundness |
| [metaprogramming.md](./metaprogramming.md) | Type-level computation, literal and mapped types, derivation, compile-time execution, runtime type and code reflection, DSL embedding, against Sam's six goals |
| [effects.md](./effects.md) | Representation, handlers, dispatch, errors, Layers, concurrency, cancellation, resources, distribution, durable workflows, testability |
| [memory.md](./memory.md) | Where values live, who frees them, compile-time vs run-time checks, linearity and ownership, closures, resources, the same six tasks in every language, each model on a JS target |
| [runtime.md](./runtime.md) | Memory models, in-place updates, interaction nets in depth, pipelines and IRs, targets, FFI, serialization, verified compilation, how far to trust performance claims |
| [verification.md](./verification.md) | The same law, contract and bounds check in every language; spec forms, proof styles, automation, kernels, trust recording, caching, agent workflows |
| [tooling.md](./tooling.md) | Files vs store, identity and hashing, early cutoff, builds, merges, gates, testing, editors, agent workflows, distribution |
| overview.md | This page |

---

## 8. Contradictions noticed while reducing

| Item | Detail |
| --- | --- |
| Four grades | design §3 says they were adopted from Ship's `Domain.Prove`; Ship's page says how `Prove` reaches `Proved` is undocumented ([verification §6](./verification.md#6-contradictions-and-gaps-noticed-in-the-inputs)) |
| Blood static dispatch | design §7.4 cites it as an example. Blood's page now grades it **Inferred (medium)**: the vendor claim plus closure and `provide` rules that only make sense if layers are resolved at compile time, but no source. Weaker than design's citation, no longer unknown; how a program picks a layer from run-time data is still **Unknown** ([blood/effects](../languages/blood/effects.md#how-dispatch-works), [effects §5](./effects.md#5-contradictions-and-gaps-in-the-inputs)) |
| Vine "Recommended position" | A map page verdict (C now, B later, A never) although the README says nothing is designed ([runtime §14](./runtime.md#14-contradictions-and-gaps-noticed-while-reducing)) |
| Option C for code storage | `unison/tooling.md` says "We keep option C"; design §13.2 and OQ 18 say open ([tooling](./tooling.md#contradictions-and-gaps-noticed-in-the-inputs)) |
| Which tests rerun on a body edit | Blood's site demo: only its own tests (Claimed; the compiler confirms per-definition test verdicts but not the rule); Ship and Unison: dependents too ([tooling](./tooling.md#contradictions-and-gaps-noticed-in-the-inputs)) |
| Blood's store format | Kit's posts say "sqlite-stored"; the 0.0.4 compiler contains no SQLite string and writes its own K2 format ([blood/tooling](../languages/blood/tooling.md#what-is-claimed)) |
| "Linear", "kernel", "SMT" | "Linear" means different things in Rattle/Vine, Ship and Scala; Bend uses "kernel" for two checkers; Rattle's "no SMT" vs an SMT-style `grind` ([type-systems](./type-systems.md#input-contradictions-and-terminology-drift), [verification §6](./verification.md#6-contradictions-and-gaps-noticed-in-the-inputs)) |
| "RTX 4090" quote | Vine's page presents it as Taelin's words; Bend's page marks it unverified ([runtime §14](./runtime.md#14-contradictions-and-gaps-noticed-while-reducing)) |
| Scorecard standards | The metaprogramming scorecards grade the same situation differently across pages ([metaprogramming §1](./metaprogramming.md#where-the-scorecards-use-different-standards)) |
| "Linear" and "region" across the ownership-and-effects batch | "Linear" adds four more meanings: Move (a type with no abilities: used exactly once), Vale (opt-in per struct; structs get `drop` by default, as the primer now also says), OxCaml's linearity axis (may a *closure* run twice), Koka's `linear effect` (one-shot, tail-resumptive operations). "Region" means a frozen read-only scope (Vale `pure`), a stack lifetime (OxCaml `exclave_`), local mutable state (Effekt `region r`), and an isolation group for concurrency (Swift region-based isolation) |
| "Closest to computing what a closure may perform" | Effekt's page calls its capture sets "the closest thing in the studied set to 'which effects may this closure perform', computed by the compiler with no annotation"; Wing also computes a per-closure permission set with no annotation. Both claims hold in different senses: Effekt's set is a type that survives abstraction, Wing's is a syntactic analysis outside the types ([effekt/effects §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)) |
| SPARK's own sources | AdaCore's 2024 white paper says SPARK's safe subset has no deallocation and no null pointers; the User's Guide allows both under ownership (with null dereference a proof obligation). The SPARK RM's introduction says exception handling is not permitted; its chapter 11 allows handlers and `Exceptional_Cases` ([spark/memory](../languages/spark/memory.md#corrections-applied-to-other-pages)) |
| Move's design goals vs Aptos | The 2019 paper made "no dynamic dispatch" a condition of verifiability; Aptos added function values (2025), a reentrancy lock and new spec constructs; Sui kept the rule ([move/overview](../languages/move/assessment.md#history)) |
| Wing docs vs compiler | Issue #7199 calls `lift {…} {…}` deprecated, the compiler at `bedcb17` accepts it; the language reference lists intrinsics (`@log`, `@unsafeCast`, `@lift`) the compiler lacks; the 2023 spec shows `Object.freeze`, the emitted code freezes nothing ([wing/phases §6.7](../languages/wing/phases.md#67-explicit-lift-blocks), [wing/metaprogramming §7](../languages/wing/metaprogramming.md#7-intrinsics)) |
| `Checked` = "exhaustive within stated bounds" | design §3's wording; TLC stores 64-bit fingerprints, so its exhaustiveness is probabilistic, and Rosette's bounded `unsat` depends on a declared finitization policy. The TLA+ page calls this a gap in design.md, not a contradiction ([tla/memory](../languages/tla/memory.md#corrections-applied-to-other-pages)) |
| Cedar Analysis: "the solver constructs a mathematical proof" | The 2025 announcement says so about soundness; the Lean code read trusts cvc5's `unsat` with no proof reconstruction ([cedar/verification §6](../languages/cedar/verification.md#what-is-trusted)) |
| Rattle's comparison table vs F\* | Rattle's overview groups F\* with Dafny and Verus as "code + spec logic" twins, gives F\* no memory entry and an "indexed monads" effect system; F\*'s pages say specs and programs are one type theory, F\* has three memory tiers, effects lost their indices in August 2026, and Low\*'s claim did not reach verified C either (the KreMLin translation is trusted). Dafny's page adds that Dafny's Rust and C++ backends use RC, not GC ([fstar/memory](../languages/fstar/memory.md#corrections-applied-to-other-pages), [dafny/memory](../languages/dafny/memory.md#corrections-applied-to-other-pages)) |
| Rosette's `debug` query | The PLDI 2014 paper has a `debug` query returning a minimal unsatisfiable core; the Rosette 4 Guide's query list does not, and the page could not establish whether it was removed |
| "Linear", "kernel" and "verdict" across the provers batch | "Linear" gains three more meanings: quantity `1` on a binder (Idris 2: "will be used once", explicitly not uniqueness), multiplicity on an arrow (Haskell `%1 ->`), and "assign each variable exactly once per step" (Quint actions). "Kernel": Rocq's includes a bytecode VM and a native compiler; F\*'s Core is called a smaller checker, not a kernel; Agda and Idris 2 have none. "Proved": Quint's Veil and Rocq report it only on standard axioms; Dafny, F\*, Liquid Haskell and PVerifier report a solver's `unsat` |
| How Links decides where code runs | Ur/Web's comparison table ([typed-web §10](../languages/urweb/typed-web.md#comparison)), written from Ur/Web's related-work sections only, lists Links' sidedness as "Checked by: Types". Links' own pages read the source: locations are a field in the IR, not the type, a wrong-side call fails at run time, and the Polymorphic RPC Calculus paper says "in Links, location attributes are hints that are used at run-time rather than part of the type" ([links/tiers §2](../languages/links/tiers.md#2-location-annotations)). This page follows Links' pages |
| "The closest design to IAM inferred from types" | Now three pages claim it in different senses: Effekt (capture sets computed with no annotation), Wing (per-closure permission sets) and Flix ("the closest existing design to 'IAM policies inferred from types'": effect sets made trustworthy by security contexts and locked per dependency). All three hold: a type that survives abstraction (Effekt), a syntactic per-resource analysis outside the types (Wing), and a package-level permission boundary without resource granularity (Flix) |
| Flix's security-context tiers | The book names them `paranoid` / `plain` / `unrestricted`; the search summary of the OOPSLA 2026 paper names "secure, trusted, unsafe", and its "48 of 51 attacks preventable" is unverified (the paper could not be downloaded) ([flix/effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)) |
| Flix's published principles vs the 2026 language | The website still says Flix has no reflection, no labelled arguments and `!` on every destructive operation, and the 2022 paper that effects do not distinguish reads from writes; the 2026 language has `Reflect`, records as named arguments, `Array.sort` without `!`, and `Read[r]`/`Write[r]` since 0.82 ([flix/overview](../languages/flix/assessment.md#the-design-values-and-principles-quoted)) |
| CUE seen from the Nix modules page | [nix/modules §8](../languages/nix/modules.md#comparison) marks its CUE column "from general knowledge; not checked" and says CUE has no override; CUE's pages confirm unification never overrides, and add the one disciplined exception the Nix page omits: defaults (`*1 \| int`), which yield to a conflicting constraint |
| Terra's own documentation | The 2013/2014 papers describe lazy type checking (changed to eager in 2016), the website says escapes run when a function is compiled, and `api.md` cites a section that does not exist ([terra/metaprogramming §7](../languages/terra/metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here)) |
| Nix forks disagree on flakes | Upstream Nix 2.36 keeps flakes experimental, Determinate Nix ships them as stable, Lix has frozen them for extraction into a plugin; with no language specification, three evaluators negotiate behaviour through a shared test suite ([nix/overview](../languages/nix/assessment.md#current-status-2026-12-20)) |
| "Region" in the web batch | Two more meanings: Flix's lexical scope that confines mutation and frees nothing; Ur/Web's nested regions placed around pointer-free sub-expressions, which do free. "Linear" gains Links' subkind (`Lin`) and its control-flow linearity on effect rows |
| Links' fix in [perspectives/memory.md](./memory.md) | That document still lists "Links fix (research)" as the only example of sound multi-shot handlers with linear resources, and says the fix was made; Links' memory page asks for the qualification applied here in §5: shipped, but off by default ([links/memory corrections](../languages/links/memory.md#corrections-applied-to-other-pages)) |

Resolved since, by corrections the ownership-and-effects and provers batches' `memory.md` pages applied to [memory-concepts.md](../memory-concepts.md) and [concepts.md](../concepts.md) on 2026-12-20 (the last two bullets from the provers batch):

- **Does linearity remove the GC with dependent types?** The primer's "not in any shipping" now says "full dependent types" and names ATS2, whose indices come from a separate decidable language, as running linear code with no GC ([primer §12.11](../memory-concepts.md#1211-dependent-types-and-linearity)). [memory](./memory.md) still quotes the older wording.
- **MVS closures and collections.** The primer now says Swift's escaping closures capture `var`s by reference through a counted heap box, and that Hylo's `Array` copies eagerly with no reference count ([swift/memory](../languages/swift/memory.md#corrections-applied-to-other-pages), [hylo/memory](../languages/hylo/memory.md#corrections-applied-to-other-pages)).
- **Vale.** The primer now says the 10.84% figure compared Vale's own modes on one 2021 program, and that linearity is opt-in per struct ([vale/memory](../languages/vale/memory.md#corrections-applied-to-other-pages)).
- **F\* and Idris 2's RefC in the primer's "Does linearity remove the GC?"** F\*'s memory page listed the primer as saying no shipping dependently typed language removes the GC, with F\* mentioned only as an Aeneas target. The primer now says F\*'s Pulse removes the GC for low-level code "with separation-logic ownership proved per program, not linear types", and that Idris 2's RefC reference-counts with linearity erased ([primer §12.11](../memory-concepts.md#1211-dependent-types-and-linearity)). §5's gap row is updated to match.
- **Rocq's impredicative `Prop`.** [concepts.md](../concepts.md) now credits the elimination restriction, not proof irrelevance, for its safety, as Rocq's memory page asked.

Resolved since, by corrections the web, staging, infrastructure and data batch's `memory.md` pages applied to [memory-concepts.md](../memory-concepts.md) and to one language page on 2026-12-20 (none was aimed at this page):

- **Links' multi-shot fix.** The primer's table now says the POPL 2024 fix is opt-in (`--track-control-flow-linearity`, off by default) and that the annotation-free variant is not implemented.
- **Regions without a GC.** The primer's MLKit lesson ("pure inference is not enough on its own") now names Ur/Web as a deployed exception for request-scoped pure code with an external store, and notes that Flix uses "region" for a scope that frees nothing.
- **BEAM.** The primer now says the write barrier is the price of mutation, not of generations (the BEAM has none), lists share-nothing isolation as a data-race-freedom technique, and adds process-owned resources as a third deterministic-release option beside destructors and `finally`.
- **Julia in Terra's staging table.** "Only types cross" into a `@generated` body now notes that values cross when lifted into types (`Val{3}`), as Julia's memory page asked.

Resolved since, by the 2026-12-20 Blood rewrite:

- **Blood's `-> Type` primitive.** Earlier versions of this page cited `fn route(path: str) -> Type` as Blood's contribution to type computation. It did not ship; Blood 0.0.4 has derivation instead and no type-level functions ([blood/metaprogramming](../languages/blood/metaprogramming.md#1-the-sketched-primitive-that-did-not-ship-a-function-that-returns-a-type)).
- **Blood semantics "mostly Claimed".** The std source, the compiler's guide and diagnostics, and ~1,400 public files now make most of Blood's surface **Real**; what stays Inferred is how the compiler does it (dispatch, the prover, the store's hash function).

---

## 9. Sources

Every page read for this overview:

- Language overviews, read in full: [TypeScript + effect](../languages/typescript-effect/overview.md), [Lean 4](../languages/lean4/overview.md), [Rattle](../languages/rattle/overview.md), [Bend 2](../languages/bend2/overview.md), [Vine](../languages/vine/overview.md), [Blood](../languages/blood/overview.md), [Unison](../languages/unison/overview.md), [Ship](../languages/ship/overview.md), [Zig](../languages/zig/overview.md), [Scala 3](../languages/scala3/overview.md), [Python](../languages/python/overview.md), [C# / F#](../languages/csharp/overview.md), [Wing](../languages/wing/overview.md). Their primary sources are listed in each page's Sources section.
- Blood's seven pages, read in full when Blood was rewritten on 2026-12-20: [overview](../languages/blood/overview.md), [type-system](../languages/blood/type-system.md), [effects](../languages/blood/effects.md), [metaprogramming](../languages/blood/metaprogramming.md), [runtime](../languages/blood/runtime.md), [tooling](../languages/blood/tooling.md), [memory](../languages/blood/memory.md).
- Ownership-and-effects batch, added 2026-12-20. Overviews read in full: [Rust](../languages/rust/overview.md), [Swift](../languages/swift/overview.md), [Hylo](../languages/hylo/overview.md), [Vale](../languages/vale/overview.md), [Koka](../languages/koka/overview.md), [OxCaml](../languages/oxcaml/overview.md), [ATS](../languages/ats/overview.md), [Move](../languages/move/overview.md), [SPARK](../languages/spark/overview.md), [Effekt](../languages/effekt/overview.md). From each language's other pages, the summary or first section and the final takeaways/options/scorecard sections, plus every `memory.md` "Corrections to other pages" (Move's applies to §5 here); read further where cited: [effekt/effects](../languages/effekt/effects.md) §9–11, §20–24; [koka/effects](../languages/koka/effects.md) §17–18; [koka/memory](../languages/koka/memory.md) §14–19; [spark/effects](../languages/spark/effects.md) (Global, Depends, comparison); [spark/levels](../languages/spark/levels.md); [move/storage](../languages/move/storage.md) (side by side, upgrades); [move/runtime](../languages/move/runtime.md) (closure serialization); [move/verification](../languages/move/verification.md) (spec inference, bytecode verifier, incidents); [rust/verification](../languages/rust/verification.md) §1, §12–16; [rust/tooling](../languages/rust/tooling.md) §11; [swift/metaprogramming](../languages/swift/metaprogramming.md) §5–9; [oxcaml/metaprogramming](../languages/oxcaml/metaprogramming.md) §4; [ats/effects](../languages/ats/effects.md) (effect tags). Extra pages skimmed: [oxcaml/modes](../languages/oxcaml/modes.md), [vale/successor](../languages/vale/successor.md).
- Provers, specification and language-oriented batch, added 2026-12-20. Overviews read in full: [Idris 2](../languages/idris2/overview.md), [Agda](../languages/agda/overview.md), [Rocq](../languages/rocq/overview.md), [F\*](../languages/fstar/overview.md), [Dafny](../languages/dafny/overview.md), [Cedar](../languages/cedar/overview.md), [TLA+ / Quint](../languages/tla/overview.md), [P](../languages/p/overview.md), [Haskell](../languages/haskell/overview.md), [Racket](../languages/racket/overview.md). Extra pages read in full: [cedar/aws-iam](../languages/cedar/aws-iam.md), [cedar/policies-as-types](../languages/cedar/policies-as-types.md), [tla/practice](../languages/tla/practice.md), [racket/rosette](../languages/racket/rosette.md), [racket/rhombus](../languages/racket/rhombus.md), [haskell/liquid-haskell](../languages/haskell/liquid-haskell.md). From each language's other pages, the summary or first section and the final takeaways/options/scorecard sections, plus every `memory.md` "Corrections" section (none was aimed at this page; two aimed at the primer and concepts.md are recorded under §8 "Resolved since"); read further where cited: [cedar/verification](../languages/cedar/verification.md) §6–10; [dafny/verification](../languages/dafny/verification.md) §9, §11; [tla/verification](../languages/tla/verification.md) (Veil, verdicts, drift); [p/verification](../languages/p/verification.md) (limits, trust, options); [haskell/metaprogramming](../languages/haskell/metaprogramming.md) §2 (Servant), static pointers; [racket/runtime](../languages/racket/runtime.md) §6; [racket/metaprogramming](../languages/racket/metaprogramming.md) §6.7.
- Web, staging, infrastructure and data batch, added 2026-12-20. Overviews read in full: [Ur/Web](../languages/urweb/overview.md), [Links](../languages/links/overview.md), [PureScript](../languages/purescript/overview.md), [Elixir](../languages/elixir/overview.md), [Julia](../languages/julia/overview.md), [Terra](../languages/terra/overview.md), [Nix](../languages/nix/overview.md), [CUE](../languages/cue/overview.md), [Flix](../languages/flix/overview.md). Extra pages read in full: [urweb/typed-web](../languages/urweb/typed-web.md), [links/tiers](../languages/links/tiers.md), [terra/staging-compared](../languages/terra/staging-compared.md), [nix/store](../languages/nix/store.md), [nix/modules](../languages/nix/modules.md), [cue/contrast](../languages/cue/contrast.md), [flix/datalog](../languages/flix/datalog.md), [julia/arrays-and-dataframes](../languages/julia/arrays-and-dataframes.md). From each language's other pages, the summary or first section and the final takeaways/options/scorecard sections, plus every `memory.md` "Corrections" section (none aimed at this page; those aimed at the primer and at Terra's staging page are recorded under §8 "Resolved since", and Links' note on [perspectives/memory.md](./memory.md) under §8); read further where cited: [purescript/effects](../languages/purescript/effects.md) §2; [flix/effects](../languages/flix/effects.md) §8, §11, §16–19; [elixir/effects](../languages/elixir/effects.md) §4, §9; [elixir/runtime](../languages/elixir/runtime.md) §5; [julia/effects](../languages/julia/effects.md) §5; [julia/metaprogramming](../languages/julia/metaprogramming.md) §9; [julia/runtime](../languages/julia/runtime.md) §8; [links/effects](../languages/links/effects.md) §8; [links/type-system](../languages/links/type-system.md) §4; [urweb/metaprogramming](../languages/urweb/metaprogramming.md) §6, §10–11; [urweb/runtime](../languages/urweb/runtime.md) §3, §6; [urweb/verification](../languages/urweb/verification.md) §4; [urweb/tooling](../languages/urweb/tooling.md) §7–8; [nix/metaprogramming](../languages/nix/metaprogramming.md) (Guix gexps); [nix/effects](../languages/nix/effects.md) §4.
- Wing's other pages, read in full when Wing was added: [phases](../languages/wing/phases.md), [type-system](../languages/wing/type-system.md), [metaprogramming](../languages/wing/metaprogramming.md), [effects](../languages/wing/effects.md), [runtime](../languages/wing/runtime.md), [tooling](../languages/wing/tooling.md), [memory](../languages/wing/memory.md).
- Perspectives, read for framing, matrices, tensions, ideas and contradictions: [type-systems](./type-systems.md), [metaprogramming](./metaprogramming.md), [effects](./effects.md), [runtime](./runtime.md) (including §11 performance claims), [verification](./verification.md), [tooling](./tooling.md).
- Earlier summary: `survey.md`, removed (themes and "What no surveyed language does" carried over and updated).
- Framing: [README](../README.md), [concepts.md](../concepts.md), [design.md](../design.md) (section headings and open questions, for links only).
