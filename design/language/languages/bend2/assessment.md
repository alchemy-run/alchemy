# Bend 2: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A pure language with affine values and dependent types, pitched as "a fast language that blocks AI mistakes via proof" |
| Repository | https://github.com/bendlang/bend (moved from `HigherOrderCO/Bend2`) |
| Version read | 2.0.0 on 2026-09-17; 2.0.41 on 2026-12-10 (CHANGELOG); metaprogramming read at `6dda209` (2026-12-18) |
| Author | Victor Taelin, Higher Order Company (HOC), plus a team of 4 humans and "25 non-humans" |
| Papers | *BendTT: An Affine Dependent Type Theory*; *BendRT: A Parallel Runtime for CPUs and GPUs* (both in `paper/`, both say they were written by an AI from the author's notes) |
| Trust | The kernel (`bend2/bend.ts`) is human-written; the compiler (`comp.ts`) is "99% AI-written and not yet fully audited"; `--verdict` rechecks with a Lean-proved kernel |
| Ancestry | Kind → HVM1 (2022) → HVM2 + Bend 1 (2024) → HVM3/HVM4 (public repos, last pushed 2026) and HVM5 (posts and a Bend demo only, no public repo found; see [memory](memory.md#what-hvm3-and-hvm4-changed)) and, separately, Bend 2 (no HVM) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Lean 4](../lean4/overview.md) |

Syntax is Python-shaped; semantics are closer to Lean; memory is ownership-based like Rust. One `bend` command checks proofs, runs programs, and compiles to C (CPU), Metal/CUDA (GPU) and JavaScript.

The one-sentence result for us: **Bend 2 dropped interaction nets for performance on ordinary hardware, not for correctness, and kept them alive in a separate project (HVM4/5) for higher-order, optimal-evaluation workloads.** → [runtime: why Bend 2 left HVM](runtime.md#why-bend-2-left-hvm)

Snippets across these pages are copied from the sources unless marked **(sketch)**; the full examples live on the linked pages.

## Core ideas

### 1. Kinds carry copyability

`is Data` values may be copied, `is Type` values are affine; generic types inherit their elements' quantity. → [type-system](type-system.md#1-datatypes-and-kinds)

```python
type List<a, -A: Kind(a)> is Kind(a):
  Nil{}
  Con{head: A, tail: List<a, A>}
```

### 2. Every binder has a quantity; nothing is inferred

`-x` erased, `x` affine, `+x` reusable at `Data`. Every def and operator is annotated; the checker is one linear pass. → [type-system](type-system.md#2-definitions-and-quantities)

```python
def replicate(-A: Data, n: Nat, +x: A) -> List<A>:
```

### 3. Closures are affine; templates fill the gap

A closure runs at most once, so plain `map` is rejected; a closed `~f` is substituted at compile time and checked once generically. → [type-system](type-system.md#4-affinity-closures-templates-what-cannot-be-shared), [metaprogramming](metaprogramming.md#3-compile-time-mechanisms)

```python
def twice(~f: U32 -> U32, x: U32) -> U32:
  f(f(x))
```

### 4. `Type : Type`, consistent by affinity

The paradoxes copy a function; live code can't. Dead code (types, proofs) may do anything. → [type-system: BendTT](type-system.md#9-bendtt-type--type-consistent-by-affinity)

```python
def app(r: R) -> Empty:
  match r:
    case Fold{f}:
      f(Fold{f})               # rejected: f consumed more than once
```

### 5. Types are terms

Dependent types, computed types and "mapped types over codes" are ordinary defs returning `Type`; there is no reflection, quoting or deriving. → [metaprogramming](metaprogramming.md)

```python
def Word(n: Nat) -> Data:
  match n:
    case 0n:
      Word.Nil
    case 1n+p:
      Word.Con<p>
```

### 6. Laws, human-owned; proofs, agent-owned

`law` states a type, the same-named `def` proves it by rewriting; `bend PROOF.bend` is the gate, `--verdict` rechecks in a Lean-proved kernel. → [verification](verification.md)

```python
law comm:
  for +a: Nat
  for +b: Nat
  {add(a, b) == add(b, a) : Nat}
```

### 7. Parallelism from ownership, not nets

A parallel let forks, a bang `f!(x)` runs on the GPU; no GC, no work stealing, balance is the programmer's job. → [runtime](runtime.md#parallelism)

```python
      a b = pow2(p) pow2(p)       # parallel let: fork, then join
```

### 8. IO is a library monad plus foreign imports

No algebraic effects; handles are affine constructor-less laws. → [effects](effects.md)

```python
def Clock.now() -> IO(U32):
  import "./clock.c"
  import "./clock.js"
```

## Trade-offs at a glance

| Bend 2 choice | Gain | Cost |
| --- | --- | --- |
| No inference | Sub-second checking, precise errors | Verbose code; fails our TS-grade inference requirement |
| Affine by default, copy only `Data` | No GC; consistency with `Type : Type`; GPU-ready runtime | No reusable closures; templates and fuel everywhere |
| Live/dead split | Types may use anything; erasure is principled | Two checking modes to teach |
| No tactics, no SMT | Small trusted core; proofs are terms | Proving is expensive; "we need a mathlib" |
| Explicit balanced parallelism | No work stealing; one scheduler for CPU and GPU | Skewed work silently serializes |
| Fixed IO monad + foreign effects | Simple, proofs never see host code | No handlers, no effect rows, no capability typing |
| Two checkers (TS + Lean kernel) | Real defense against checker bugs | Translation layer unproved |

## What we take

Detailed items on each page; headlines:

- Laws checked on every edit with the LAWS/SPEC/PROOF ownership split; a two-checker trust story → [verification](verification.md#what-we-take)
- Kinds that carry copyability (`Data`/`Type` ≈ our `data`/`code`/`cap`); handles as a model for `cap`; the live/dead split; label enumerations with subtractive matching → [type-system](type-system.md#what-we-take)
- Type-level computation as ordinary code; templates checked once; deep embeddings with proved rewrites; two term forms, hashes on the tree; derivation as "reflect, emit, re-check" → [metaprogramming](metaprogramming.md#what-we-take)
- Ownership-driven memory (share + borrow inference); proof facts feeding codegen; nets are not needed for parallelism → [runtime](runtime.md#what-we-take)

## What we leave

- No inference; affine-only closures and arrays; `Type : Type`; the numeric tower; equality-only singletons → [type-system](type-system.md#what-we-leave)
- Codes instead of reflection; no inference of computed types; name-based overloading; `Type : Type` as licence for non-total type-level code → [metaprogramming](metaprogramming.md#what-we-leave)
- Programmer-balanced parallelism and the GPU focus → [runtime](runtime.md#what-we-leave)
- A fixed IO monad with foreign imports → [effects](effects.md#what-we-leave)
- An unaudited, AI-written compiler as a trust base → [verification](verification.md#what-we-leave)

## Questions for us

- **Open question 1:** does Bend's answer push us to position **B** (nets as an optional backend)? Which workloads need optimal sharing? Does static ownership give us fork/join without nets? Restrict nets to `data`/`cap`? A net backend for the kernel normalizer? → [runtime](runtime.md#questions-for-us)
- Ownership semantics for `law` files; inference outside the kernel at every-edit recheck cost → [verification](verification.md#questions-for-us)
- Strict descent for Domain `decide`/`evolve`; syntactic consistency via `cap` affinity; literal types as kernel enumerations → [type-system](type-system.md#questions-for-us)
- Templates vs `comptime`; which form `Reflect` returns; no reflection of `cap`; derivations emitting text or terms → [metaprogramming](metaprogramming.md#questions-for-us)

## Pages

- [assessment.md](assessment.md) — this page ([overview.md](overview.md) is the code-first tour, [syntax.md](syntax.md) the syntax reference)
- [type-system.md](type-system.md) — datatypes and kinds, quantities (`-x`/`x`/`+x`), pattern matching, affine closures and templates, what cannot be shared, equality types, literal unions and label enumerations, residuals, termination, numbers and strings, BendTT (`Type : Type` consistent via affinity), scorecard
- [metaprogramming.md](metaprogramming.md) — types as terms, computing types, kinds that compute, mapped types through codes (sketches), templates `~f`, static dictionaries, name-directed sugar, normalization, no deriving (and the compiler's internal printer), reflection (none), the checker's `LTerm`/`HTerm` representations and share cells, the Book, scorecard vs Sam's goals
- [verification.md](verification.md) — laws and proofs, rewrites, LAWS.bend/PROOF.bend workflow, field reports, `--verdict` Lean kernel and trust layers, checker speed and caching
- [runtime.md](runtime.md) — parallelism, GPU, targets and the compilation pipeline, BendRT, modules and packages, Bend 1 on HVM2, interaction nets (gave/cost, dup-of-dup), why Bend 2 left HVM
- [effects.md](effects.md) — IO via do-blocks, foreign effects, affine handles
- [memory.md](memory.md) — memory model: BendRT term layout and free lists, compiled drops, share and borrow inference, affinity, closures, arrays as arenas, concurrency, GPU/JS targets, the HVM lineage

## Unverified or caveated

- The full text of Taelin's 2025-11-03 post is truncated by the X API after "interpretation overhead still"; the RTX 4090 / OCaml comparison comes only from a search-engine summary.
- The YouTube video "Bend 2: How It Still Scales Without Interaction Nets" could not be read (no description or transcript retrieved); its author and claims are unknown.
- Both papers disclose they were written by an AI (Claude Fable 5.1) from the author's notes and reviewed by him. Benchmarks are self-reported on one machine; CUDA is unmeasured.
- Checker benchmarks are synthetic generated files; Isabelle numbers were carried over from an older pin.
- The "oracle" terminology for HVM's dup-of-dup issue is ours (common usage around optimal reduction); HOC's docs describe the symptom, not that word.
- HN point counts and comment details come from a fetched page summary, not a full read.
- Every **(sketch)** block is unchecked; see [metaprogramming: sources](metaprogramming.md#sources) for the specific doubts.

## Sources

Repository files (bendlang/bend, fetched 2026-12-20, all read in full unless noted; metaprogramming pass at `6dda209`, 2026-12-18, via `gh api`):

- README (all, including *Limitations*): https://github.com/bendlang/bend/blob/main/README.md
- Guide: https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
- Effects guide: https://github.com/bendlang/bend/blob/main/guide/EFFECTS.md
- Shaders guide: https://github.com/bendlang/bend/blob/main/guide/SHADERS.md
- WONTFIX: https://github.com/bendlang/bend/blob/main/WONTFIX.txt
- CHANGELOG (2.0.0–2.0.41; metaprogramming pass searched for template, residual, verdict and elaboration entries and read 2.0.10–2.0.18 and 2.0.34–2.0.41 template/sharing entries in full): https://github.com/bendlang/bend/blob/main/CHANGELOG.md
- AGENTS.md (file roles): https://github.com/bendlang/bend/blob/main/AGENTS.md
- BendTT paper source: https://github.com/bendlang/bend/blob/main/bend2/docs/BendTT/main.typ (PDF: https://github.com/bendlang/bend/blob/main/paper/BendTT.pdf)
- BendRT paper source: https://github.com/bendlang/bend/blob/main/bend2/docs/BendRT/main.typ (PDF: https://github.com/bendlang/bend/blob/main/paper/BendRT.pdf)
- Base library: https://github.com/bendlang/bend/blob/main/bend2/base.bend (3,665 lines; read the type section, `Word`, `Pair`/`Exists`/`Or`, IO, handles, Equal, U32/F32, `List.*`/`Array.*` templates, `Maybe.*`, `Nat.is_eq`, `String.eq`/`String.cmp` laws; skimmed the rest)
- `bend2/bend.ts` (4,021 lines) and `bend2/comp.ts` (6,451 lines): sections listed on [metaprogramming](metaprogramming.md#sources)
- Demo READMEs: `demos/app_win_is_bug_2d/README.md`, `demos/app_slash_boss_3d/README.md`, `demos/io_rollback_netcode/README.md`
- Demo laws/proofs: `demos/app_win_is_bug_2d/LAWS.bend`, `demos/proof_insertion_sort/{LAWS,SPEC,main}.bend`, `demos/io_http_server/{LAWS,PROOF}.bend`, `demos/proof_typed_eval/{main,LAWS,PROOF}.bend`, `demos/pure_hvm5_mini/LAWS.bend` and the header comment and type list of its `main.bend`
- Tool READMEs: `tools/bend-cache/README.md`, `tools/bend-fmt-lsp/README.md`, `tools/bend-lint/README.md` (rule-authoring sections skimmed)
- Checker bench pins: https://github.com/bendlang/bend/blob/main/bench/checker/_pin_/apple_m4_max.txt
- Repository tree via the GitHub API: https://api.github.com/repos/bendlang/bend/git/trees/HEAD?recursive=1

History (HigherOrderCO):

- HVM1 README and FAQ: https://github.com/HigherOrderCO/HVM1
- HVM2 README: https://github.com/HigherOrderCO/HVM2
- HVM3 README: https://github.com/HigherOrderCO/HVM3
- HVM4 README and Interaction Calculus theory: https://github.com/HigherOrderCO/HVM4/blob/main/docs/theory/interaction_calculus.md
- Bend 1 README and GUIDE: https://github.com/HigherOrderCO/Bend1 , https://github.com/HigherOrderCO/Bend1/blob/main/GUIDE.md
- Bend 1 docs: https://github.com/HigherOrderCO/Bend1/blob/main/docs/dups-and-sups.md , https://github.com/HigherOrderCO/Bend1/blob/main/docs/lazy-definitions.md

Statements by Victor Taelin (X):

- 2025-11-03, HOC/HVM/Bend state (truncated): https://x.com/VictorTaelin/status/1985423273304473788
- 2026-06-04, nets not needed for parallelism; HVM kept for SupGen: https://x.com/VictorTaelin/status/2062564713347588511
- 2026-07-11, parallelism vs laziness: https://x.com/VictorTaelin/status/2075929097486659585
- 2026-09-16, launch post: https://x.com/VictorTaelin/status/2100374221671051472
- 2026-09-17, "inets without the overhead": https://x.com/VictorTaelin/status/2100387075648373242
- 2026-12-07, HVM5 sugar slowdown: https://x.com/VictorTaelin/status/2130001978025529483

Discussion and reviews:

- Hacker News launch thread (read in three passes to the end): https://news.ycombinator.com/item?id=49746163
- AkitaOnRails hands-on review: https://akitaonrails.com/en/2026/09/19/new-ai-language-just-released-bend-2/
- bend2.dev, "Interaction nets, explained" (third-party, operator unknown): https://bend2.dev/notes/interaction-nets-explained/
- Site: https://bend-lang.com (no docs pages of its own; links to the repo)

Local: [design.md](../../design.md), [concepts.md](../../concepts.md).

Could not access or not read:

- YouTube, "Bend 2: How It Still Scales Without Interaction Nets": https://www.youtube.com/watch?v=vR4ERX38mXA (no description or transcript retrieved)
- x.com direct fetch returned HTTP 402; posts were read through the X API instead
- https://bend2.dev/notes/hvm4-explained/ , https://ai.thesatyajit.com/articles/bend-2 , and the HVM2 paper PDF were found but not read
- The interactive lab at https://bend-lang.com/#lab (not rendered)
- Individual GitHub issues cited by number in WONTFIX/CHANGELOG were not opened
- `bend2/safe.ts` beyond its role (the `--verdict` translator) and `bend2/bendtt.lean` (metaprogramming pass); the other demos
