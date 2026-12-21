# F*: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A dependently typed, effectful functional language and proof assistant whose proof obligations go to the Z3 SMT solver by default, with tactics (Meta-F*) for the rest, and which extracts verified code to OCaml, F#, C, Rust and (via Pulse/Kuiper) CUDA |
| Version read | F* master at tag `v2026.12.20` (released 2026-12-20), with Pulse inside the repository |
| Who | Microsoft Research with Inria and others ("researchers at a number of institutions, including Microsoft Research, MSR-Inria, Inria, Rosario, and Carnegie-Mellon", the book). Most 2026 changes are by Gabriel Ebner, Nikhil Swamy, Guido Martínez and Tahina Ramananandro (PR authors) |
| License | Apache 2.0 |
| Status | Active, with weekly dated releases in 2026. The book "is a work in progress". The README says "AI agents are proficient at using F* and Pulse" |
| Parts | F* (core language, Core checker, normalizer, SMT encoding); **Meta-F\*** (tactics in the `Tac` effect); **Pulse** (concurrent separation logic, ships with F*); **Custard** (the only extractor since Oct 2026); **Cherry** (reference-counting C backend; builds the compiler); **KaRaMeL** (C/Rust from F*'s IR). Outside the repo: **Low\*** (FStarLang/LowStar since 2026), **EverParse**, **Kuiper** (GPU), **PAL**/**PAL-CS** (verify C/C# in place via Pulse) |
| Deployed in | Firefox NSS, the Linux kernel (WireGuard Curve25519), Python `hashlib` (3.12+ fallbacks), Windows Hyper-V networking, eBPF for Windows, mbedTLS, Tezos, ElectionGuard |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Lean 4](../lean4/overview.md), [Rattle](../rattle/overview.md) |

F* puts programs, specifications and proofs in one dependently typed language. Specifications are types: refinements `x:t{p}`, pre- and postconditions, and lemmas, which are total functions returning proofs. Most proof obligations go to Z3, and no proof terms are kept. Effects are tracked as a lattice of labels: total, ghost, nondeterministic, divergent, stateful, exceptional, tactic. Erased code disappears when a program is extracted to OCaml or C. Low-level code was written in Low* (a C subset with a region memory model) and is now written in Pulse (separation logic), which extracts to C or Rust with no runtime.

The one-sentence result for us: **F\* is the only system that already combines a full dependent type theory, refinement types discharged by SMT, a user-extensible effect system and verified extraction to C/Rust without a GC, and it has shipped the result in browsers, kernels and hypervisors.** The cost shows in four places. Type checking is undecidable and proofs are unstable. The trusted base has no kernel. The effect system was too complex and was cut back to plain labels in 2026. The GC-free tier needs either Low*'s region proofs or a second language, Pulse.

Snippets across these pages are **(real)** when copied from a cited source, **(sketch)** when written for the page.

## A representative program

Pure F* with a refinement and a lemma. The specification is the type, Z3 proves it, and the lemma call adds an induction hypothesis. **(real, `doc/book/code/Part1.Quicksort.fst`)**

```fstar
let rec sort (l:list int)
  : Tot (list int) (decreases (length l))
  = match l with
    | [] -> []
    | pivot :: tl ->
      let hi, lo  = partition ((<=) pivot) tl in
      append (sort lo) (pivot :: sort hi)

let rec sort_correct (l:list int)
  : Lemma (ensures (
           let m = sort l in
           sorted m /\
           (forall i. mem i l = mem i m)))
          (decreases (length l))
  = match l with
    | [] -> ()
    | pivot :: tl ->
      let hi, lo  = partition ((<=) pivot) tl in
      sort_correct hi;
      sort_correct lo;
      partition_mem ((<=) pivot) tl;
      sorted_concat (sort lo) (sort hi) pivot;
      append_mem (sort lo) (pivot :: sort hi)
```

Imperative Pulse with ownership in the specification. The checker infers that anything else the caller owns is untouched. **(real, `pulse/share/pulse/examples/by-example/PulseTutorial.Ref.fst`)**

```pulse
fn swap u#a (#a: Type u#a) (r0 r1:ref a)
requires pts_to r0 'v0
requires pts_to r1 'v1
ensures pts_to r0 'v1
ensures pts_to r1 'v0
{
    let v0 = !r0;
    let v1 = !r1;
    r0 := v1;
    r1 := v0;
}
```

Both are checked by `fstar.exe M.fst`. Extraction names entry points, as in the book's example: `fstar.exe --codegen C --custard_entry PulseTutorial.Algorithms.majority_mono -o PulseTutorial_Algorithms.c` (a monomorphic instance; the C backend has no generics).

## Current status (December 2026)

2026 was a year of large changes, nearly all visible in `CHANGES.md` and the PR history:

| Change | When | Page |
| --- | --- | --- |
| The fstar2 branch merged: Pulse built in; **Low\***, monotonic heaps, **DM4F** and Reflection V1 removed from the core library | Apr 2026 (#4161); Low* moved to FStarLang/LowStar in Feb 2026 | [memory](memory.md) |
| **Simplified effect system**: no WP indices; `requires` is a `squash` binder, `ensures` a refinement; hints, unsat cores and `--split_queries` removed; one SMT query per goal | Aug 2026 (#4378) | [effects](effects.md#the-2026-simplification), [type-system](type-system.md#11-proof-instability) |
| Overloading by type; machine-integer operators renamed | Aug 2026 | [type-system](type-system.md#8-type-classes-overloading-and-coercions) |
| `Nd` effect (total but nondeterministic) | Sep 2026 (#4532) | [type-system](type-system.md#div-and-nd) |
| **Custard** the only extractor; legacy extraction, F# library and `pulse2rust` removed | Sep–Oct 2026 (#4395, #4653) | [runtime](runtime.md#2-custard-one-whole-program-extractor) |
| Default Z3 5.3.0 | Oct 2026 | [tooling](tooling.md#1-installing-and-versions) |
| **Core** the only VC generator; elaborator, unifier, tactics untrusted | Nov 2026 (#4605) | [verification](verification.md#core-the-2026-move-to-a-smaller-checker) |
| Native type-class resolution with caching | Nov 2026 (#4883) | [metaprogramming](metaprogramming.md#type-classes-were-a-meta-f-program) |
| Pulse: terminating `fn` vs `divergent fn`; `stt` semantically total; first-class C closures; native exceptions (checked, not yet extractable) | Jul–Dec 2026 (#4358, #4948, #4813, #4961) | [effects](effects.md#6-state-exceptions-and-resources-in-pulse) |
| **Cherry** RC backend; the default `fstar.exe` is Cherry-compiled C | Oct–Dec 2026 (#4667, #4988) | [runtime](runtime.md#5-cherry-an-rc-runtime-for-ml-style-f) |

Large existing proof bases have frozen. HACL* "builds and verifies using a frozen F* version, prior to the removal of the Low* toolchain" and is being reimplemented in Pulse (FStarLang/hacl-pulse, 2026).

## Core ideas

### 1. Refinement types proved by SMT, with no proof terms

`x:t{p}` is a subtype of `t`; introducing it means Z3 proves `p`. One value has many types, and proofs are irrelevant by construction. → [type-system](type-system.md#2-refinement-types-and-subtyping)

```fstar
let incr5 (x:int) : y:int{y = x + 1} = x + 1
```

### 2. Extensional type equality

Provable equalities convert types, so index arithmetic needs no casts. Type checking is undecidable and "can time-out and refuse to accept your program". → [type-system](type-system.md#equality-reflection-makes-checking-undecidable)

```fstar
let pconv_vec_nm (#a:Type) (#n #m:nat) (_:(n == m)) (v:vec a n) : vec a m = v
```

### 3. An effect lattice instead of a pure/impure split

`Tot`, `GTot` (erased), `Nd`, `Div` (partial correctness), `St`, `Ex`, `ML`, `Tac`, plus user effects with `reify`/`reflect`. Pulse adds `stt` (terminating), `stt_div`, `stt_atomic` and `stt_ghost`. → [effects](effects.md)

### 4. Termination as a refinement

Each recursive call must prove its argument `<<` the current one, so termination checks go to SMT like any other refinement. → [type-system](type-system.md#5-termination)

### 5. Meta-F*: tactics are F* programs

`assert p by tau` sends one goal to a tactic and leaves the rest to SMT. Splices generate declarations, and typed splices let a DSL checker (Pulse) emit terms with typing proofs. → [metaprogramming](metaprogramming.md#3-meta-f-tactics-and-metaprograms-in-f)

### 6. Three memory tiers

GC or RC for ML-style code; regions and `modifies` for Low*; separation logic with fractional permissions for Pulse. → [memory](memory.md)

### 7. Extraction with erasure and specialization

Custard compiles the whole program from its entry points, erases ghost code, monomorphizes generics and type classes, and emits OCaml, F#, C, C with reference counting, or KaRaMeL's C and Rust. → [runtime](runtime.md)

### 8. Agents as first-class users

An agent plugin (proof-copilot), an MCP server, a book part on "rubrics, templates and audits", and published results: a verified OCaml GC, a TLS 1.3 client and server, CLRS algorithms. → [verification](verification.md#6-ai-assisted-proof), [tooling](tooling.md#5-agents-as-users)

## Beside Lean 4 and Rattle

| | F* (Dec 2026) | Lean 4 ([overview](../lean4/overview.md)) | Rattle ([overview](../rattle/overview.md)) |
| --- | --- | --- | --- |
| Program language = logic? | Yes: one dependent type theory; Pulse assertions are F* terms | Yes | No: Rust-like code, AnTT specs ("twins") |
| Type equality | Extensional (equality reflection, SMT); undecidable | Intensional, decidable in principle; casts for index arithmetic | AnTT (cubical) |
| Default automation | Z3 on every refinement and VC | Tactics; `grind` produces kernel terms; SMT optional | Generated goal records + tactic terms; no SMT |
| Proof objects | None for SMT steps | Kernel terms for everything | AnTT terms |
| Checker of record | Core (~59k lines) + SMT encoding + Z3 | ~6k-line kernel, external re-checkers | AnTT kernel; proved backend |
| Effects | Label lattice (`Tot`/`GTot`/`Nd`/`Div`/…), user effects with `reify`/`reflect`; no handlers | Monads and `do`; transformer stacks | Surface marks over one `spec` predicate |
| Ghost / erasure | `GTot`, `erased`, non-informative types | `Prop` (proof irrelevance) | Ghost fields and parameters |
| Memory | GC (OCaml) or RC (Cherry) for ML-style code; regions (Low*); separation logic (Pulse) | RC with in-place reuse | Ownership, linear by default |
| Compiled code proved? | No (paper proof of a Low*→C model; KaRaMeL/Custard trusted) | No | MIR → x86 proved on a model |
| Targets | OCaml, F#, C (three ways), Rust, CUDA (Kuiper) | C, LLVM | x86-64 Linux |
| Scale shipped | HACL*, EverParse, DICE*, msQuic, Windows parsers | Mathlib; Lean itself | Repo only (Dec 2026) |

Rattle's overview called Low* "the closest prior art for "verified systems code with a spec language richer than the code language"". In F*'s own evolution that role has passed to Pulse. Specifications in F* are not a separate language: Low* and Pulse are libraries and a checker inside the same type theory. Compared with Lean, F* trades the small kernel and decidable conversion for SMT automation and extensional equality. Lean's `grind` (2025) is the reverse bet: SMT-style automation that still emits kernel terms ([Lean verification](../lean4/verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs)). The Everest team considered Lean in 2016 and found integration too hard "given subtle logical differences (e.g., Lean is intensional whereas F★ is extensional)".

## Limitations and known holes

- **Proof instability.** Proofs depend on Z3's heuristics. 0.23–0.79% of queries in two F* projects were unstable under a newer Z3 (Mariposa). Everest pinned Z3 4.8.5 from 2019 until 2025. Hints were removed in 2026 in favor of context pruning and per-goal queries. → [type-system](type-system.md#11-proof-instability)
- **Large TCB.** There is no kernel and no proof terms. 26 soundness bugs over Everest's lifetime, and nine fixed in 2026 alone, some found by an AI model. → [verification](verification.md#2-the-trusted-computing-base)
- **Unverified extraction.** Custard, Cherry and KaRaMeL are tested, not proved, and have had silent miscompilations. → [runtime](runtime.md#what-is-proved-about-the-translation)
- **No effect polymorphism, no handlers.** → [effects](effects.md#5-effect-polymorphism)
- **No structural types.** There are no row types, unions or literal types; records are nominal. → [type-system](type-system.md#12-unions-literals-linearity-what-f-does-not-have)
- **No runtime reflection.** → [metaprogramming](metaprogramming.md#6-runtime-reflection)
- **The book trails the system.** Chapters on effects (WP internals), type classes (resolution as a tactic) and Pulse loops, references and universes describe pre-2026 behaviour.
- **Churn.** Large codebases freeze (HACL*) or pay continuous migration costs. → [tooling](tooling.md#6-stability-policy)
- **Leaks are allowed in Low* and Pulse,** and allocation failure is not modelled. → [memory](memory.md#13-what-can-still-go-wrong)

## Options to take

| Option | Where it is described |
| --- | --- |
| Refinements as the everyday surface, discharged by SMT, with full dependent types underneath | [type-system](type-system.md#2-refinement-types-and-subtyping) |
| Specifications as ordinary types (implicit `squash` binder + result refinement) rather than effect indices: the simplification F* itself made | [effects](effects.md#the-2026-simplification) |
| A separate, small VC-generating checker with an untrusted elaborator, unifier and tactics | [verification](verification.md#core-the-2026-move-to-a-smaller-checker) |
| Tactics as an effect in the same language, used surgically on SMT-hostile goals | [verification](verification.md#4-meta-f-tactics-when-smt-is-not-enough) |
| Typed splices: DSL checkers that hand the core a typing derivation (how Pulse plugs in) | [metaprogramming](metaprogramming.md#7-dsls-and-language-extensions) |
| `GTot`/`erased`/non-informative types as the erasure story | [type-system](type-system.md#6-erasure-gtot-erased-and-non-informative-types) |
| Separation logic with fractional permissions and exact ownership at exits for a GC-free tier | [memory](memory.md#19-takeaways-as-options) |
| Whole-program monomorphizing extraction to C, Rust or C-with-RC from one IR | [runtime](runtime.md#10-options-this-suggests) |
| Context pruning, per-goal queries, small rlimits and `--quake` as defaults | [type-system](type-system.md#11-proof-instability) |
| Rubric-style dependently typed interfaces to review agent-written code | [verification](verification.md#6-ai-assisted-proof) |

## Options to leave

| Option | Why it is costly |
| --- | --- |
| Extensional equality as the conversion rule | Undecidable checking; type errors depend on the solver |
| SMT as the trusted judge with no proof reconstruction | No independent re-check; the TCB grows with the encoder |
| WP-indexed computation types | F*'s own maintainers removed them for complexity and bugs ("140 hardwired `lident` comparisons") |
| A region/`modifies` model for pointer-rich code (Low*) | "more than six months" for a doubly linked list; superseded by Pulse |
| Effect labels without polymorphism | Generic code over effects needs encodings |
| Hint files as the stabilizer | Repository churn; removed in 2026 |

## Questions it raises

- **SMT trust.** F* accepts Z3's answers; Lean's newer tools reconstruct or bound them ([open question 4](../../design.md#open-question-4-smt-trust)). Is a Core-style small VC generator plus recorded trust enough, or must SMT proofs be replayed into a kernel? The Everest team now calls reconstruction "worth revisiting".
- **Extensional or intensional conversion.** F*'s experience says programmers love "no casts" and pay with undecidability. Is a linear-arithmetic normalizer in conversion a middle path ([Lean type system](../lean4/type-system.md#questions-for-us))?
- **Effects.** F* moved from WP-indexed monads to plain labels plus refinements, and has no handlers. Does an effect system with handlers and Layers ([§7](../../design.md#7-effects-errors-handlers-layers)) need per-handler WPs (Lean's `vcgen`), or does F*'s "specs as types" suffice?
- **Memory.** Is the GC-free tier a separation logic in the language (Pulse), ownership in the types (Rust, Rattle), or RC with reuse (Cherry, Lean, Koka)? F* ships all three, and they meet only at extraction ([open question 21](../../design.md#open-question-21-linearity)).
- **Non-termination.** F* has `Div` (partial correctness, opaque to extrinsic proofs), the new `Nd`, and Pulse's `divergent fn` with a semantic termination model ([open question 3](../../design.md#open-question-3-non-termination)).
- **Agents.** F*'s 2026 results suggest specifications, not proofs, become the bottleneck. How should laws and verdicts be shaped for review?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md): the code-first tour; [syntax.md](syntax.md): the syntax reference
- [type-system.md](type-system.md): data and numbers, refinements and SMT subtyping, dependent types and equality reflection, computation types (`Tot`/`GTot`/`Nd`/`Div`/`Lemma`/`Pure`), termination, erasure, positivity and universes, type classes, overloading and coercions, normalization, SMT patterns, fuel and rlimit, proof instability, soundness record
- [effects.md](effects.md): the label lattice, the history from Dijkstra monads to layered effects to the 2026 simplification, user effects with `reify`/`reflect`, handlers as a library, effect polymorphism limits, Pulse computation types and exceptions, concurrency, monads versus handlers
- [verification.md](verification.md): workflow, TCB and the Core checker, the SMT encoding, Meta-F*, artifacts and their cost, AI-assisted proof, what extraction leaves unverified
- [metaprogramming.md](metaprogramming.md): type-level computation, the normalizer, Meta-F* (Tac, quotation, splices, plugins), partial evaluation for extraction, derivation, runtime reflection, DSLs and language extensions, scorecard
- [runtime.md](runtime.md): pipeline, Custard, erasure, targets, KaRaMeL and its proof, Cherry, FFI, serialization, performance
- [memory.md](memory.md): the three memory tiers, the same function in Low* and Pulse, who frees, aliasing and permissions, closures, cycles, resources, concurrency, escape hatches, Rosetta tasks
- [tooling.md](tooling.md): installation and versions, checked files and builds, editors and the IDE protocol, proof diagnostics, agents, stability policy

## Sources

Primary sources, read 2026-12-20. "Via notes" means a reading agent read the source in full and reported verbatim excerpts, and the excerpts used here were checked against the files where they were local.

**F\* repository**, tag `v2026.12.20` (https://github.com/FStarLang/FStar), shallow read-only clone:
- `README.md`, `INSTALL.md`, `CHANGES.md` (master section, read in full), `version.txt`
- `doc/ref/`: `simplified_effect_system.md`, `core_typechecking.md`, `custard.md` (§0–7, 11–13), `cherry.md`, `targets.md`, `pulse_exceptions.md`, `coercions.txt`, `bootstrapping.md`
- `ulib/`: `Prims.fst`, `FStar.Pervasives.fsti`, `FStar.All.fsti`, `FStar.Ghost.fsti`, `FStar.Dyn.fsti`, `FStar.IO.fsti`, `FStar.Tactics.Effect.fsti`, `FStar.Tactics.TypeRepr.fsti`, `experimental/FStar.Reflection.Typing.fsti`
- `pulse/lib/` (Core, Reference, Box, Vec, Array, Closure, Par, Task, Mutex, SpinLock, Send, Borrow, LinkedList, effects), `pulse/share/pulse/examples/`
- `examples/` (layeredeffects, typeclasses, tactics, dsls, param), `tests/` (TypeRepr, extension-lang, SimpleEffects_ReprUniverse)
- `src/basic/FStarC.Options.fst` (defaults)

**Book**: *Proof-Oriented Programming in F\** (`doc/book/PoP-in-FStar/book/`, online at https://fstar-lang.org/tutorial/). Every chapter read in full via notes: index, intro, structure, parts 1–5, the Pulse part (17 chapters), "Under the hood: SMT", and the agentic part (7 chapters), with all included code files.

**Releases and PRs**: GitHub releases v2025.01.07 to v2026.12.20 (bodies read for 2025–2026); PR descriptions #4161, #4378, #4395, #4532, #4560, #4605, #4653, #4667, #4813, #4847, #4883, #4948, #4959, #4961, #4988, #5033, #5052.

**Related repositories**: FStarLang/LowStar (README, library interfaces via notes), FStarLang/karamel (README, DESIGN, manual, Rust/Wasm backends via notes), FStarLang/proof-copilot (README, `smtprofiling` and `fstarmcp` skills), FStarLang/AlgoStar (README), FStarLang/hacl-pulse (README), hacl-star/hacl-star (README), FStarLang/fstar-vscode-assistant (README); website https://fstar-lang.org/, https://fstar-lang.org/research.html, https://fstar-lang.org/agent-guide.txt.

**Papers** (read in full or in the main sections; via notes unless stated):
- Swamy et al., *Dependent Types and Multi-Monadic Effects in F\**, POPL 2016 (abstract and §1 read directly): https://fstar-lang.org/papers/mumon/paper.pdf
- Ahman et al., *Dijkstra Monads for Free*, POPL 2017: https://arxiv.org/abs/1608.06499
- Maillard et al., *Dijkstra Monads for All*, ICFP 2019: https://arxiv.org/abs/1903.01237
- Rastogi et al., *Programming and Proving with Indexed Effects* (tech report; abstract, §1, §4 read directly): https://fstar-lang.org/papers/indexedeffects/indexedeffects.pdf
- Protzenko et al., *Verified Low-Level Programming Embedded in F\**, ICFP 2017: https://arxiv.org/abs/1703.00053
- Martínez et al., *Meta-F\**, ESOP 2019: https://arxiv.org/abs/1803.06547
- Swamy et al., *SteelCore*, ICFP 2020; Fromherz et al., *Steel*, ICFP 2021; Ebner et al., *PulseCore*, PLDI 2025: https://fstar-lang.org/papers/pulsecore-indirection-2025.pdf
- Ramananandro et al., *EverParse*, USENIX Security 2019; Swamy et al., *Hardening Attack Surfaces … (EverParse3D)*, PLDI 2022; Ramananandro et al., *Secure Parsing and Serializing with Separation Logic Applied to CBOR, CDDL, and COSE*, CCS 2025 (arXiv 2505.17335)
- Zinzindohoué et al., *HACL\**, CCS 2017; Protzenko et al., *EverCrypt*, S&P 2020; Polubelova et al., *HACL×N*, CCS 2020
- Ahman et al., *Project Everest: Perspectives from Developing Industrial-Grade High-Assurance Software*, ACM TOPLAS 48(2), 2026, read directly in full: https://project-everest.github.io/assets/everest-perspectives-2025.pdf
- Zhou et al., *Mariposa*, FMCAD 2023 (extended version); *Shake*, FMCAD 2024; *Cazamariposas*, CADE 2025; Amrollahi et al., *Towards SMT Solver Stability via Input Normalization* (arXiv 2410.22419)
- Chakraborty et al., *Towards Neural Synthesis for SMT-Assisted Proof-Oriented Programming*, ICSE 2025 (abstract): https://arxiv.org/abs/2405.01787
- Ioannidis et al., *Proofs Promptly*, ICFP 2026: abstract only (ACM full text inaccessible)
- Swamy et al., *The ART of Agentic Proof-Oriented Programming* (preprint, 2026; introduction read directly): https://fstar-lang.org/papers/PoP-ART.pdf
- Martínez et al., *Kuiper*, PLDI 2026; Andrici et al., *Misquoted No More*, ICFP 2026 (arXiv 2602.19973)
- Fromherz & Protzenko, *Scylla* (arXiv 2412.15042, OOPSLA 2026)
- RiSE blog, *A Verified Generational GC for OCaml* (2026-08-21): https://risemsr.github.io/blog/2026-08-21-gc/

**Not read**: Steel's and miTLS's source; the HACL* source; the full *Proofs Promptly* paper and artifact; the bodies of custard.md §14–§134; the Vale papers; Wys*; DY*; the full text of the 2013 Dijkstra monad paper; issues beyond those cited.
