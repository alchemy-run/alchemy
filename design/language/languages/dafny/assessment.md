# Dafny: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | An imperative/functional language with contracts (`requires`, `ensures`, `invariant`, `decreases`, `reads`, `modifies`) and ghost code, verified by translation to Boogie and the Z3 SMT solver, compiled to C#, Java, JavaScript, Go, Python, Rust and (limited) C++ |
| Version read | Repository `dafny-lang/dafny` at commit `44eac13` (2026-12-21 UTC, master, version prefix 4.11.1); latest release 4.11.0 (2025-08-25) |
| Who | Created by K. Rustan M. Leino at Microsoft Research (2008–2010); in recent years maintained mostly by engineers at AWS (Automated Reasoning Group; the exact date of the shift was not verified) in the `dafny-lang` GitHub org. MIT license |
| Status (2026-12-20) | Mature, in production at AWS (authorization engine since 2024, Encryption SDK, Material Providers Library). No release in 2026; commit activity near zero for most of 2026, then 90 commits in December 2026 (mostly fixes). Floating-point types, `reads **`, and brittleness reporting in `measure-complexity` are on master, unreleased |
| Book | Leino, *Program Proofs*, MIT Press, 2023 |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Rattle](../rattle/overview.md), [Lean 4](../lean4/overview.md) |

Dafny is the reference point for "write ordinary code with contracts, an SMT solver proves it, compile to mainstream languages". The programmer writes classes, loops, datatypes and functions; adds pre/postconditions, loop invariants and termination measures; and gets as-you-type verification with no proof terms and often no proof text at all. Verification is *modular*: a method is checked against its own contract using only the contracts of what it calls.

The one-sentence result for us: **Dafny shows how far SMT automation goes when the language is designed for it, and what it costs when programs get large.** Small and medium proofs are close to free, which is also why LLMs do best on Dafny of all verification languages (82% on the 2025 vericoding benchmark vs 27% for Lean). Large systems (IronFleet, VeriBetrKV, the AWS authorization engine) spend a large share of effort on *proof brittleness*, proofs that break under irrelevant edits or solver upgrades, and on heap reasoning through dynamic frames; and nothing checks Z3's answer.

Snippets across these pages are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for these pages. Snippets below are short excerpts; the full examples live on the linked pages.

## One representative program

A pure specification, an efficient implementation proved equal to it, and a lemma that needs no proof text. **(real, Reference Manual §6.4.3 and §12.5.2)**

```dafny
function Fib(n: nat): nat {
  if n < 2 then n else Fib(n - 2) + Fib(n - 1)
} by method {
  var x, y := 0, 1;
  for i := 0 to n
    invariant x == Fib(i) && y == Fib(i + 1)
  {
    x, y := y, x + y;
  }
  return x;
}

lemma FibProperty(n: nat)
  ensures Fib(n) % 2 == 0 <==> n % 3 == 0
{ }   // automatic induction + Z3 prove it
```

Only the loop is compiled; `Fib`'s exponential definition is the spec. `nat` is a subset type of `int`; arithmetic is unbounded.

## Core ideas

### 1. Contracts in the signature, SMT behind them

Each method or function becomes a verification condition in Boogie, discharged by Z3; callers see only contracts. → [verification](verification.md#1-contracts-in-one-example)

```dafny
method m(x: int, y: int) returns (z: int)
  requires L: 0 < y
  ensures z == x+y
  ensures x < z
```

### 2. Ghost code, erased

Specs, lemmas, ghost fields and infinite collections exist only for the verifier; ghost inference rejects any flow into compiled code. → [verification](verification.md#2-ghost-code-and-erasure)

### 3. Refinement predicates instead of dependent types

Subset types and newtypes carry predicates the verifier proves at every assignment; types never depend on values otherwise. → [type-system](type-system.md#5-subset-types-the-refinement-types)

```dafny
type Pos = i: int | i > 0 witness 1
newtype int32 = x | -0x8000_0000 <= x < 0x8000_0000
```

### 4. Mathematical collections as values

`seq`, `set`, `multiset`, `map` (and infinite `iset`, `imap`) are immutable values with operators Z3 understands; compiled code gets runtime-library versions that copy on update. → [type-system](type-system.md#7-collections-as-mathematical-values), [memory](memory.md#5-aliasing-sharing-and-mutation)

### 5. Dynamic frames instead of ownership

Heap objects are aliased freely; `reads`/`modifies` sets (often a ghost `Repr: set<object>`) say what code touches, and the solver proves non-interference. → [memory](memory.md#5-aliasing-sharing-and-mutation)

```dafny
ghost predicate Valid()
  reads this, Repr
```

### 6. Hiding as the main proof-engineering tool

`opaque`/`reveal`, `hide *`, `assert … by`, labelled assertions, opaque blocks, fuel, `provides`-only exports: the solver works best with exactly the facts it needs. → [verification](verification.md#4-controlling-what-the-solver-sees)

### 7. Brittleness measured, not solved

Resource counts, seed mutation, coefficient-of-variation gates; Mariposa found 2.6–5% of queries unstable and Dafny projects getting *less* stable on newer Z3. → [verification](verification.md#9-proof-brittleness)

### 8. Effects = functions vs methods, errors = values

No effect system, no exceptions, no async; `:-` propagates failure-compatible values; `decreases *` marks divergence. → [effects](effects.md)

### 9. Compile to many targets, trust every compiler

Source-to-source backends plus per-target runtimes; the Rust backend is written in Dafny; AWS wrote its own idiomatic Java compiler. → [runtime](runtime.md)

## Beside Rattle and Lean 4

| | Dafny | Rattle + AnTT ([overview](../rattle/overview.md)) | Lean 4 ([overview](../lean4/overview.md)) |
| --- | --- | --- | --- |
| Program language = logic? | One syntax, two worlds: compiled code + ghost specs; logic is first-order + Dafny's built-in theories, encoded to Boogie | Rust-like code; AnTT (cubical type theory) for clauses | Yes: dependent type theory |
| Proof automation | Z3 via Boogie, the default and only realistic solver; automatic induction | Tactic terms (`grind`, `omega`) on generated goal records; no SMT | Tactics incl. `grind` (proof-producing); SMT only via community bridges |
| Proof artefact | None; Z3's `unsat` is the verdict | Kernel-checked AnTT terms; certificates from untrusted searches | Kernel-checked terms; axioms listed by `#print axioms` |
| Trusted base | Front end, Dafny→Boogie translation, 1,700-line prelude (partly proved since 4.9), Boogie, Z3; compilers for executables | AnTT kernel + elaborator + cache; front end; x86/Linux model | ~6k-line kernel; compiler for executables |
| Stability story | Brittleness tooling (`measure-complexity`, resource limits) and hiding | "Forced solutions only", deterministic reports | Elaboration heuristics; `grind` with bounds |
| Memory | GC on 5 targets, RC on Rust/C++, frames in the logic | Linear by default, proved backend | RC + in-place reuse (FBIP) |
| Dependent types | No (refinements only) | Only in contracts | Yes |
| Targets | C#, Java, JS, Go, Python, Rust, C++ (source-to-source) | x86-64 Linux (proved backend) | C / LLVM |
| Agents (vericoding 2025) | 82% (model union) | n/a | 27% |

Rattle's authors said on HN they wanted "Rust-level expressiveness" with direct memory manipulation "without a trusted runtime" ([Rattle overview](../rattle/assessment.md#external-coverage-vs-the-repo)), and Lean puts everything through a small kernel; Dafny sits at the other extreme: maximal automation, a large trusted pipeline, and no kernel. Lean's 2026 talks position a Dafny-style verifier on Lean (Velvet) as faster than Dafny on 24/27 benchmarks ([Lean verification](../lean4/verification.md#vcgen-hoare-triples-over-any-monad)), and AWS moved Cedar's model from Dafny to Lean in 2023–2024 citing brittle meta-theory proofs; AWS kept Dafny for the authorization engine, where code and spec are close.

## What we take (options)

- **Contract-first, modular verification with SMT discharge** of first-order obligations, so most code needs no proof text → [verification](verification.md#what-a-new-language-could-take-options)
- **Function-by-method**: spec function + compiled implementation proved equal → [verification](verification.md#1-contracts-in-one-example)
- **Subset types with witnesses and newtypes for machine integers** → [type-system](type-system.md#what-a-new-language-could-take-options)
- **Brittleness tooling as first-class CI** (resource counts, mutation seeds, variance gates) and **an audit command** → [verification](verification.md#11-auditing-how-a-project-knows-what-is-proved)
- **Hiding constructs** (`opaque`, `hide`, `assert … by`, opaque blocks) → [verification](verification.md#4-controlling-what-the-solver-sees)
- **`:-` with a failure-compatible protocol; `decreases *` as an explicit divergence marker** → [effects](effects.md#what-a-new-language-could-take-options)
- **Typed attributes, replaceable modules, verified-library artefacts** → [metaprogramming](metaprogramming.md#what-a-new-language-could-take-options), [tooling](tooling.md#what-a-new-language-could-take-options)
- **The agent signal**: the easiest verification surface for LLMs today → [verification](verification.md#13-agents-writing-dafny-proofs)

## What we leave (options)

- **"Z3 said unsat" as the verdict**, with no proof object, a hand-axiomatized prelude and a steady trickle of "false was provable" fixes → [verification](verification.md#what-to-leave-options)
- **Dynamic frames as the only aliasing discipline**; the largest users moved most code to linear types for speed → [memory](memory.md#19-takeaways-as-options)
- **Source-to-source backends with generic runtimes** (JS sets with linear search, BigNumber integers, O(n) copies) → [runtime](runtime.md#what-to-leave-options)
- **No metaprogramming, no literal/union/dependent types** → [metaprogramming](metaprogramming.md#scorecard-against-the-six-goals)

## Questions it raises

- **SMT trust (design open question 4).** Dafny is the clearest demonstration of "SMT, trusted": productive, but unchecked and unstable. If SMT discharge is kept, does the verdict record each solver call as an assumption, reconstruct proofs, or pin solver versions per project?
- **Stability as a requirement.** Should the new language state a stability goal (e.g., resource-count variance thresholds per law) and ship the measuring tool, as Dafny does only after the fact?
- **Heap in the logic or not.** Dafny's heap-and-frames model makes aliasing expressible but every frame an SMT problem. A purely functional surface (design §1.6.1) avoids it; Linear Dafny shows a hybrid.
- **Why agents succeed on Dafny.** Is it the imperative surface, uniform mathematical types, or the automation hiding steps? The answer decides whether a kernel-based language can match it with strong tactics.
- **Compilers in the TCB.** Dafny's users wrote custom compilers (AWS Java, VeriBetrKV C++) for idiom and performance; how does the new language avoid needing that for its LLVM and JS targets?

## Pages

- [verification.md](verification.md): contracts, ghost code, lemmas, `calc`, coinduction, hiding (`opaque`/`reveal`/`hide`/`by`/opaque blocks/fuel), triggers, termination, refinement, the Boogie→Z3 pipeline and trusted base, soundness record, proof brittleness (Mariposa, AWS, Cedar), counterexamples and proof dependencies, test generation, `dafny audit`, verification time at scale, LLM studies
- [type-system.md](type-system.md): values vs references, numbers and text (incl. unreleased floats), datatypes and codatatypes, no unions/literals, subset types and what they cover, newtypes, collections, classes/traits/arrays, type characteristics `(==)`/`(0)`/`(!new)`, function kinds, inference, no ownership types, soundness
- [memory.md](memory.md): the 19-section memory page: no freeing in the language, frames as aliasing discipline, per-target representations, Linear Dafny, Rosetta tasks
- [runtime.md](runtime.md): pipeline, targets and status, per-target differences, the JavaScript backend in detail, `{:extern}` and smithy-dafny, the trusted-compiler problem, performance evidence
- [effects.md](effects.md): functions vs methods, print tracking, nondeterminism, `:-` errors, function values with `requires`/`reads`, `decreases *`, iterators and actions, IronFleet's state machines and reduction
- [metaprogramming.md](metaprogramming.md): constant folding, modules/refinement/replaceable modules, attributes, smithy-dafny, built-in derivation, no reflection, plugins, scorecard
- [tooling.md](tooling.md): CLI, project files and `.doo`, language server, formatter/doc/test, caching and CI, standard libraries, agent workflow, releases and governance

## Sources

### Primary

- Repository `dafny-lang/dafny`, shallow read-only clone at commit `44eac13fca9ae75e099c8580739ec3de4ce5234d` (2026-12-21 UTC). Read in full: Reference Manual chapters `docs/DafnyRef/{Types (§5–6), Specifications (§7), Topics (§12), UserGuide (§13), VSCodeIDE (§14), Plugins (§15)}.md`; `docs/VerificationOptimization/VerificationOptimization.md`; `docs/DafnyRef/integration-rust/IntegrationRust.md`; `docs/dev/news/*` (all unreleased-change notes); `RELEASE_NOTES.md` sections 4.8–4.11. Read in the sections cited on each page: `Statements.md` (§8.5–8.6, §8.15–8.24), `Expressions.md` (§9.13, §9.22–9.25, §9.39), `Attributes.md` (§11), `Modules.md` (§4.6), `Refinement.md` (§10 intro), `Introduction.md`, `Features.md`; `docs/Compilation/{Boogie,ReferenceTypes}.md`; runtime sources (`DafnyRuntime.js`, `DafnyRuntime.cs`, `DafnyRuntimeRust/src/lib.rs`), backend sources, standard library sources and READMEs; integration-test `.expect` files (tallied). Not read: the Online Tutorial in full, `GrammarDetails.md`, most of `Statements.md` §8.1–8.4 and §8.7–8.14, the Boogie sources, and most compiler internals.
- GitHub API via `gh`, 2026-12-20: releases, commit counts by month, contributors, issue counts by label.
- Dafny blog index https://dafny.org/blog/; Program Proofs front matter and table of contents https://program-proofs.com/ (book itself not read).

### Papers and reports (read in full or in the sections cited on each page)

- Leino, "Dafny: An Automatic Program Verifier for Functional Correctness", LPAR-16, 2010.
- Leino, Pit-Claudel, "Trigger Selection Strategies to Stabilize Program Verifiers", CAV 2016.
- Zhou et al., "Mariposa: Measuring SMT Instability in Automated Program Verification", FMCAD 2023.
- Hawblitzel et al., "Ironclad Apps", OSDI 2014; "IronFleet", SOSP 2015.
- Hance et al., "Storage Systems are Distributed Systems (So Verify Them That Way!)" (VeriBetrKV), OSDI 2020; Li et al., "Linear Types for Large-Scale Systems Verification", OOPSLA 2022.
- Chakarov et al., "Formally Verified Cloud-Scale Authorization", ICSE 2025.
- Cutler et al., "Cedar: A New Language for Expressive, Fast, Safe, and Analyzable Authorization" (2024, Lean); Disselkoen et al., "How We Built Cedar" (FSE 2024 companion); Shah, "A Lean Formalization of Cedar" (POPL 2024 SRC), the Dafny→Lean comparison.
- Nezamabadi, Myreen, "Baking for Dafny: A CakeML Backend for Dafny" (Dafny 2025); Mayer et al., "Performant, Readable and Interoperable Rust from Dafny" (Dafny 2025, abstract only).
- Sun et al., "Clover" (2023); Loughridge et al., "DafnyBench" (2024); Bursuc et al., "A benchmark for vericoding" (2025); Breen et al., "AxDafny" (2026, abstract and introduction).

### Secondary, not read in full

- DafnyPro (arXiv 2601.05385), DafnyComp (arXiv 2509.23061), "Quantifying SMT Solver Instability for Formal Verification" (arXiv 2610.12649, skimmed, not used): numbers from abstracts or search summaries only.
- AWS Open Source blog "Lean Into Verified Software Development" (2024): fetched; does not mention Dafny.
- smithy-dafny, AWS MPL and AWS Encryption SDK READMEs (GitHub, 2026-12-20).
