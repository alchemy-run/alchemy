# Rattle: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A Rust-like systems language with `requires`/`ensures` contracts, written and proved in **AnTT**, a new cubical proof assistant, with a proved backend to x86-64 Linux described by a formal x86 + Linux model |
| Released | 2026-12-17: https://github.com/anthropics/rattle, read at commit `3237c14` ("Initial release") |
| License | Apache-2.0 |
| Status | "Research preview. Not maintained and not accepting contributions." AnTT is "three months old, both kernels and the elaborator's core are days old"; the IO clause syntax "is still changing" |
| Who | Anthropic. Sujay Jayakar, Ben Driscoll and Rohan Yadav answered questions on HN (the repo names no one) |
| Parts | `rattle/` (language, compiler, logic, std), `antt/` (proof assistant), `x86-model/` (x86 + Linux model in Lean and AnTT), `skills/` (two Agent Skills) |
| Size (our count, comments included) | ~1.35M lines of `.rt` and ~3.2M lines of `.antt` under `rattle/`; AnTT is ~500k code lines of Rust (its own count) |
| Target | x86-64 Linux only, no glibc; x86-64-v3, optionally AVX-512 |
| Build | Bootstrap takes 4–6 hours on 12 cores with 32 GiB; builds go through Bazel |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Lean 4](../lean4/overview.md) |

The pitch is "verified down to the executable's bytes": contracts are proved of the compiler's MIR, and a proved backend carries them to an x86-64 Linux process, described by a formal model of x86 and Linux. It is built for an AI workflow in which humans review contracts and models write the code and the proofs.

The one-sentence result for us: **Rattle is the first serious end-to-end design where the contract language is a full dependent type theory, the program language is not, and the two are joined by compiler-generated proof obligations.** The source language itself has no value-indexed types. Its "dependent typing" lives in ghost fields, ghost parameters and AnTT clauses. The proved part is MIR → bytes. Source → MIR is trusted, and so is the x86/Linux model, which is tested rather than proved.

A second result, from the complete reading: **almost every search in the system is untrusted, and a proved or kernel-checked check accepts its answer.** That covers the borrow checker, the proof generator, register allocation, the O3 passes, hints, plans and object files, and the `ring`/`linarith` solvers. This certificate pattern is how a ~1M-line compiler keeps a narrow trusted base.

Snippets across these pages are copied from the repo unless marked **(sketch)**. Snippets below are short excerpts; the full examples live on the linked pages.

## Core ideas

### 1. Rust syntax, AnTT contracts

Code is Rust-like; the text inside a clause is an AnTT proposition over mathematical values, and it never runs. → [verification](verification.md#1-contracts), [type-system](type-system.md#1-syntax-rust-with-four-sharp-differences)

```rattle
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
```

### 2. Operators are proof obligations; types are linear by default

`a + b`, `a[i]`, `n as u8` and float arithmetic each create a goal instead of a runtime check; a value must be consumed exactly once unless its type is `Drop`. → [type-system](type-system.md#operators-are-proof-obligations)

```rattle
if items[i] == key { return Some(i); }   // in-bounds goal
i += 1;                                    // no-overflow goal
```

### 3. Proofs are generated goal records

The compiler writes one record type per function, with goals named after the code's shape; the author (an agent) fills it in, and a default tactic answers the rest. → [verification](verification.md#2-proofs-and-goal-records)

```antt
max = record { returns = λ known. elim known.if-x-y.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
```

### 4. Every clause is one `spec` predicate on a run

`requires`, `ensures`, `#[total]`, `panics_only_if`, IO clauses and effect limits all desugar to one predicate with an *allows* part. → [verification](verification.md#every-clause-is-sugar-for-one-spec), [effects](effects.md)

```rattle
spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }
```

### 5. Untrusted search, proved check

Borrow checker, proof generator, optimizer passes, register allocation and solvers all propose; a proved check or the kernel disposes. → [verification](verification.md#9-untrusted-search-proved-check), [runtime](runtime.md#backend-search-then-a-proved-check)

```
borrowck (untrusted) ─▶ derivation (untrusted) ─▶ proof-terms: goals + proof ─▶ AnTT checks
```

### 6. A proved backend to bytes, over a tested machine model

`IsBuiltFrom` says what is proved of the MIR holds of the executable, on a model of x86 and Linux whose match with real chips is tested, not proved. → [runtime](runtime.md#4-checked-down-to-x86-what-exactly-is-proved)

```antt
pub meets : (claim : Inputs → Claim {0, 0})
    → IsVerified x86_64 limits linux_calls linux_loader crates main claim
    → MeetsClaim config (program_of limits crates) main claim (file_of bytes)
```

### 7. IO as logs of system calls

The logic knows no system call by name; contracts are predicates over a log of request/reply exchanges, and `always io` holds after every call. → [effects](effects.md#2-io-is-a-log-of-exchanges)

```rattle
always io { specs.Own specs.Copying io.log }
```

### 8. AnTT: predictable by design for agents

Forced solutions only, deterministic reports, tactics as terms, definitions sealed by default, no macros, reflection or `deriving`. → [verification](verification.md#4-antt-the-proof-assistant), [metaprogramming](metaprogramming.md#part-c-antt)

```antt
twice-zero : twice zero ≡ zero
unfolding twice
twice-zero = refl
```

## Limitations and known holes

From the README and threat model; details on the linked pages.

- **Resource exhaustion.** Stack exhaustion is allowed anywhere and cannot be ruled out; running out of heap is allowed unless a `limited_to (λ _. all_but runs_out_of_heap)` spec plus `try_` methods rules it out ("heap overflow" in the threat model, overflowing a block's bounds, is ruled out) ([memory](memory.md#4-static-vs-runtime-what-is-checked-when)); no way to state stack requirements → [runtime](runtime.md#the-theorem)
- **FFI.** Foreign contracts are axioms; no theorem covers the resulting executable → [runtime](runtime.md#the-theorem), [verification](verification.md#8-the-trusted-computing-base)
- **Front end.** Trusted, with listed silent miscompilations → [verification](verification.md#8-the-trusted-computing-base)
- **AnTT.** Stale caches have accepted false statements; custom axioms with inferred parts can mean different things across builds → [verification](verification.md#6-an-unusually-honest-soundness-record)
- **Misleading contracts.** Accepted "with no warning" → [verification](verification.md#contracts-can-mislead)
- **Libraries.** A library that builds can still have a false contract → [verification](verification.md#8-the-trusted-computing-base)
- **Generics.** Type depth or size can abort at run time "even in a verified program" → [metaprogramming](metaprogramming.md#6-generics-compiled-once-with-run-time-type-information)
- **Scope.** One userspace Linux process, x86-64 only, no liveness or constant-time properties, no package registry, a Bazel monorepo assumed → [runtime](runtime.md#the-linux-process-model), [tooling](tooling.md#1-crate-layout)
- **Completeness.** Some safe code gets "no proof can be generated yet" (about 200 documented forms); some valid functions get "compiler bug: the proof generated .. doesn't check" → [verification](verification.md#2-proofs-and-goal-records)
- **Concurrency semantics.** No `Relaxed` atomics, no theorem that `SeqCst` is sequentially consistent; no `Command`, `mmap` or `io_uring` → [runtime](runtime.md#2-memory-allocation-and-concurrency)
- **Dialect surprises.** About 45 method-lookup gotchas; older editions silently change drop order → [type-system](type-system.md#operators-are-proof-obligations)
- **Self-declared redesigns.** IO clauses, total channels with several senders or receivers, mixing total and partial rows → [effects](effects.md)

## External coverage vs the repo

Coverage since release is heavy and uneven. The repo is the source of truth. Where coverage disagrees:

| Claim seen | Where | Repo says |
| --- | --- | --- |
| Proof assistant is "NTT" | MindStudio, KongchangAI | **AnTT** (pronounced "ant"), folder `antt/`. "NTT" is wrong |
| rattlelang.dev is the language's site | Search results titled "Anthropic's Rattle Programming Language…" | **Third-party.** Footer: "Not affiliated with or endorsed by Anthropic." Official home is the GitHub repo |
| "Verification goes all the way to the executable" | MindStudio, many summaries | MIR → bytes only. Front end trusted, model tested |
| "The parser is formally verified" (Valauskas' three parser bugs, HN front page) | dev.to, paddo.dev, codesource | Partly right. `compiler/syntax` "is proved to agree with the grammar in `specs/Grammar.antt`". The bugs were in that trusted grammar: "The proof held. The spec was wrong." |
| A formal proof of GRH | Some outlets | AnTT **checked a translation** of an existing, not peer-reviewed Lean proof ("Levent Alpöge's, with Claude") under `lem` + choice ([verification](verification.md#7-scale-mathlib-and-grh)) |
| "Dependent types" in Rattle code | Most coverage | Only in contracts/ghosts ([type-system](type-system.md#5-where-the-dependent-types-are)) |
| Release date Dec 19 | TechFlow | Commit date 2026-12-17 |
| zlib "1.5x libdeflate" | Everywhere | Decoding whole held-out files: 1.51× (faster) and 1.56× (assembly). Fresh 4 KiB inputs: 0.13–0.36× (`examples/zlib/benchmark/README.md`), which confirms MindStudio's "~⅓ on small inputs". "Preliminary" ([runtime](runtime.md#6-performance)) |

On HN (thread 50953345), Jayakar gave the reason for not extending Lean: they wanted Rust-level expressiveness, direct memory manipulation and inline assembly "without a trusted runtime", because Lean, Agda and AnTT "are, at their hearts, functional languages". Commenters criticized the choice of cubical type theory (worse evaluation, less settled metatheory, limited use of univalence), the vaguely documented fairness assumption in the refinement theorem (versus CompCert's clear story), and "vibe-coded" proof assistants as a root of trust.

## Beside Lean 4, Bend 2, F*, Dafny

| | Rattle + AnTT | Lean 4 ([overview](../lean4/overview.md)) | Bend 2 ([overview](../bend2/overview.md)) | F* / Dafny / Verus (general knowledge, not read here) |
| --- | --- | --- | --- | --- |
| Program language = logic? | No: Rust-like code, AnTT specs, "twins" | Yes | Yes | F*: yes. Dafny/Verus: code + ghost spec language in one syntax |
| Proof automation | Tactic terms (`grind`, `omega`) + generated obligations; **no SMT** | Tactics, `grind`, optional SMT bridges | `LAWS.bend` theorems proved as defs, no SMT | SMT (Z3) is the default; for Dafny the only solver supported in practice ([Dafny verification](../dafny/verification.md#9-proof-brittleness)) |
| What's trusted for proofs | AnTT (new, 17k-line kernel, partial Lean proof of a second kernel) | 6k-line kernel, many external checkers | Kernel `bend.ts` + `--verdict` Lean-proved recheck | Z3 + the verifier |
| Compiled code proved? | Backend proved MIR → x86 bytes on a model | No (C via compiler) | No (C/CUDA/JS) | No (F*'s Low* extracts to C; CompCert optional) |
| Memory | Ownership, linear by default | RC + FBIP | Affine quantities | Dafny: GC on five of seven targets, RC that leaks cycles on Rust and C++ ([Dafny memory](../dafny/memory.md#3-who-frees-and-when)). F*: GC or RC for ML-style code, manual memory with region proofs (Low*), separation-logic ownership (Pulse) ([F* memory](../fstar/memory.md)). Verus: Rust ownership |
| Effects | Surface marks + IO logs + limits, all sugar for one `spec` predicate; no handlers | Monads | IO via a runtime | F*: monadic effect labels; indexed until August 2026, no indices since ([F* effects](../fstar/effects.md)) |
| Elaboration | Forced solutions only, deterministic, errors as JSON with stable codes | Heuristic unification, defaults, backtracking instance search | No inference at all | SMT-driven; heuristic triggers |
| AI-facing artefact | Two Agent Skills + adversarial `proofs/` | — | `LAWS.bend` as a proof-checked `AGENTS.md` | — |

Bend's `LAWS.bend` is a file of laws an agent must keep proved. It and Rattle's `specs/` + contracts play the same role: a human-curated statement surface over agent-written proofs. Bend puts the laws in the same language as the code. Rattle needs twins.

F*'s Low* is the closest prior art for "verified systems code with a spec language richer than the code language". Rattle's addition is a proved backend plus a machine model, so the claim reaches bytes rather than stopping at C. Low*'s own claim does not quite reach C either: the translation to C is a paper proof about a model (λow* → C* → Clight), and the compiler that performs it (KreMLin, now KaRaMeL) is unverified OCaml and trusted ([F* runtime](../fstar/runtime.md#what-is-proved-about-the-translation)). In F* itself, Low* has since been superseded by Pulse ([F* memory](../fstar/memory.md)).

## What we take

Detailed items on each page; headlines:

- Proof author as adversary; goals as records; certificates out of the TCB; controlled unfolding; the misreading catalogue; untrusted search, proved check; forced solutions and determinism; the report as interface → [verification](verification.md#what-we-take)
- IO as a trace of exchanges with `always`; effect limits through bounds; one `spec` under the marks → [effects](effects.md#what-we-take)
- Shape-based derives with laws proved once; proof-carrying derives; derives blind to invariants; macros splice values; contracts in reviewed source; hygiene in proof names; `reify` + proved solvers; whole-function reflection; the IR as an inductive type; plug-in syntax delimiters → [metaprogramming](metaprogramming.md#what-we-take)
- Contracts in the compiler's own source → [runtime](runtime.md#what-we-take)
- Agent Skills as release artefacts → [tooling](tooling.md#what-we-take)
- Ownership checking as a certificate → [type-system](type-system.md#what-we-take)

## What we leave

- Two languages joined by twins; linear-by-default → [type-system](type-system.md#what-we-leave)
- Cubical kernel; no SMT; trusted performance devices and a cache admitted on trust → [verification](verification.md#what-we-leave)
- Five surface mechanisms instead of an effect system → [effects](effects.md#what-we-leave)
- A proved machine-code backend → [runtime](runtime.md#what-we-leave)
- Reflection only into the logic; compiler-only reflection; unproved constants; generated names as the proof interface; token-matching derives → [metaprogramming](metaprogramming.md#what-we-leave)

## Questions for us

- **Legibility.** Rattle's readers must read AnTT; the README's second open question is "How can we make contracts legible to human readers that aren't familiar with AnTT?" If AI writes most code, the contract language is the human interface. How do we keep laws readable to people who don't know the type theory?
- SMT or tactic terms; tactics that choose data; one elaborated form per indexed match → [verification](verification.md#questions-for-us)
- What is our "MIR"; an environment-assumption ledger → [runtime](runtime.md#questions-for-us)
- Which marks become effects → [effects](effects.md#questions-for-us)
- Floats → [type-system](type-system.md#questions-for-us)
- Run-time `reflect`; `reify` for proofs; where derived-law proofs live; nested inductives; run-time witness tables → [metaprogramming](metaprogramming.md#questions-for-us)

## Pages

- [assessment.md](assessment.md) — this page: header, core ideas, limitations, external coverage, comparison, sources
- [type-system.md](type-system.md) — syntax, linear-by-default ownership and borrows, operators as obligations, panics, invariants and models, twins, ghost code, where the dependent types are, universe-generic code, constants and const generics, scorecard
- [metaprogramming.md](metaprogramming.md) — `macro_rules!` that write contracts, derive macros, proof-carrying built-in derives, Shape-based derives with proved laws, traits and named impls, generics compiled once, const evaluation, types and MIR mirrored into AnTT, AnTT's lack of macros/reflection, tactics as elaborator code, `reify` + proved solvers, derived definitions, imported syntax, scorecard vs Sam's goals
- [verification.md](verification.md) — contracts and the one-`spec` desugaring, misleading contracts, goal records and default tactics, loop invariants, separation logic by hand, the derivation checker, the adversary, AnTT (design choices, elaborator principles, tactics, sealing, native extensions), the kernel and proved kernel, soundness record, Mathlib/GRH, the TCB, untrusted search + proved check
- [runtime.md](runtime.md) — pipeline source → MIR → proofs → verdict → backend, backend presets proved vs checked, `IsBuiltFrom`, allocation and concurrency, inline assembly, what "checked down to x86" says, the x86/Linux model (TSO statement, assumption lists, twin gap, demos), performance
- [effects.md](effects.md) — five surface marks over one `spec`, IO as syscall logs, effect limits and per-module allowances, threads and deadlock freedom, async and `canceled`
- [memory.md](memory.md) — memory model: value layout, linear/Drop/Copy types, the untrusted borrow checker and its certificate, `&mut` final values, `Rc`/`Arc`/`Weak`, the proved allocator, what can still go wrong, rosetta tasks
- [tooling.md](tooling.md) — crate layout, Bazel/CLI, build times and limits, incremental queries and early cutoff, Agent Skills and the AI workflow, demos

## Sources

Two research passes over the same repository, merged here. Neither built nor ran anything.

### Main language reading

Repository `anthropics/rattle` at commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`, shallow clone, read only.

**Markdown: all 371 files outside `third_party/`** (43,130 lines), read in full. Ported third-party docs under `third_party/` (licenses, Mathlib name lists) were not read. The reading was split as follows:

- **By the author directly:** the top-level `README.md`, `AGENTS.md`, `CLAUDE.md` and `NOTICE`; `rattle/README.md`; `rattle/docs/GUIDE.md`, `REFERENCE.md`, `BY_HAND.md`, `THREAT_MODEL.md` and `THREAT_MODEL_DETAILS.md`; both `SKILL.md` files and `skills/rattle/references/*`; `antt/README.md` and `antt/docs/overview.md`; plus the files cited inline.
- **By four reading agents** working for the author, each told to read every line of its batch and report design facts, verbatim excerpts and corrections:
  - `antt/docs/elaborator/**`: 122 files, ~11.5k lines, including `s1`–`s7`, `matches/s01`–`s20` and all 89 `codes/` pages.
  - The rest of `antt/docs/**` plus the `lib/`, `bench/` and `port/` READMEs: 46 files, ~10.3k lines. This covers the primer and sub-primers, `packaging`, `parallelism`, `native-extensions`, `export-format`, `tooling`, `slow-checks/*` and the soundness ledger and record.
  - `antt/docs/kernel/**`, `antt/mathlib/**`, `antt/tools/**` and `antt/fixtures/**`: 74 files, ~9k lines. This covers the `theory*.md` pages, `wire`, `judge`, `sealed`, `signatures`, `lowering-contract`, `TRUST`, `DETAILS` and every tool README.
  - All of `rattle/**` and `skills/**` not listed above: 98 files, ~9.3k lines. This covers every compiler-crate README, the logic, library, test, example, tool, bootstrap and reference READMEs, `MACROS.md`, `RELATED_WORK.md`, and the zlib benchmark README.
  - `x86-model/**`: 26 files, ~2.7k lines, including the x86 and x86-user CLAIM, COVERAGE, MEMORY, GUESTS, THEOREMS and ERRATA docs and the run, demo and example READMEs.

  The pages quote their reports. About 20 quotes and figures were checked against the repo with grep (elaborator principles, the "Searches aren't trusted" and borrowck lines, the `SeqCst` note, the lowering contract, the x86 twin and parity-flag sentences, the zlib benchmark table, the `toys`/`alpha` cost cliff, the tactic data-choice pitfall, the 200-byte rule and the 46-of-366 syscalls). All matched. The ray tracer figure was corrected to render-time ratios. Other agent-sourced details were not individually rechecked.
- **Note:** 16 compiler crates have no README (`engine`, `driver`, `resolve`, `typeck`, `elaborate`, `traits`, `mir`, `cli`, `pool`, `encoding`, `prover`, `goals`, `descriptions`, `drafts`, `validation`, `quote`).

**Source read by the author** (for the pipeline):

- `rattle/compiler/driver/src/{lib,front,query,passes,passes/stages}.rt`
- `rattle/compiler/cli/rattle/src/proved.rt` and the module headers of every `cli/rattle/src/*.rt`
- `rattle/compiler/proving/prover/src/{verdict,code}.rt` and the module headers of `prover/src/*.rt`
- `rattle/compiler/backend/codegen/specs/Program.antt` and `refinement/linux/specs/Executable.antt` (`IsCompiledFrom`)
- `rattle/logic/semantics/language/src/Syntax.antt` (`Statement`)
- `proving/proof-terms/tests/examples/lists/**` (`last_mut`)
- `tests/programs/{cat,counter,separate/a,vec/vec}`

Line counts of every crate were also taken. The rest of the ~1.35M lines of `.rt` and ~3.2M lines of `.antt` were **not** read: resolve, typeck, traits, elaborate, borrowck, lower and the backend internals, beyond their READMEs.

### Metaprogramming reading

Same commit, read-only clone at `/tmp/rattle-src/rattle`. Files read in full, in part and searched are listed on [metaprogramming](metaprogramming.md#sources). In short: `rattle/docs/MACROS.md`, all 615 lines of `compiler/proving/statements/README.md`, `derivation/README.md`, the `logic`, `checker`, `semantics` and several compiler-crate READMEs, the derive library (`Derive.antt`, parts of `Derive/Shapes.antt` and `Derive/Laws.antt`), the expand/derive sources and derive tests in full or first lines; in part `proof-terms/README.md`, `GUIDE.md` lines 236–285, `REFERENCE.md` sections, `library/core/README.md`, `Syntax.antt` line ranges, `DataType.antt`, `antt-facade`, and selected AnTT docs (`overview`, `surface-syntax`, `primer-tactics`, `primer-language`, `lib/README.md`, `native-extensions`, `messages-as-data`, `packaging`); grep searches for `macro_derive`, `use syntax` and reflection keywords.

### External coverage (context only; the repo wins on any disagreement)

- Hacker News thread 50953345 (first ~100k characters of 281k): https://news.ycombinator.com/item?id=50953345
- rattlelang.dev (third-party, "Not affiliated with or endorsed by Anthropic"): https://rattlelang.dev/
- MindStudio, "What Is Rattle?" (uses "NTT"): https://www.mindstudio.ai/blog/anthropic-rattle-verified-programming-language
- Search-result summaries only (pages not opened): dev.to (Aleinikov; Shakeel Ahmed), paddo.dev "The Proof Held. The Spec Was Wrong", The New Stack, i-scoop, KongchangAI, explainx, TechFlow
- Not found by search: HackerNoon, Analytics India Magazine and xiaohu.ai articles on Rattle

### Not read

- `third_party/` docs; the `.rt`/`.antt` source beyond the files listed above (resolve, typeck, traits, elaborate, borrowck, lower and the backend internals were read only through their READMEs)
- The rest of the HN thread beyond the first ~100k characters; search-result pages that were not opened
- F*, Dafny and Verus were compared from general knowledge, not read
