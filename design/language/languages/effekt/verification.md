# Effekt: verification

Effekt has no prover, no contracts, no refinement types and no laws in the language. Its verification material is about the language, not about user programs: a **Coq mechanization of System C** (the core calculus with boxes, handlers, regions and type polymorphism) proving progress, preservation and effect safety; paper proofs that each compilation strategy preserves typing and meaning; and a large golden-test suite. For user programs the only checked guarantee beyond ordinary typing is **effect safety plus capture safety**: every operation is handled, and no capability, region or handler is used outside its scope. That guarantee has one known open hole. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page.

---

## What the type system proves about programs

Effect safety in the ECB paper is stated as the absence of one class of stuck terms. **(real, ECB §4.5)**

> "Theorem 4.2 (Progress of System C). If ∅ ⊢ s : τ | ∅, then s is return v or s ↦→ s′."
>
> "Theorem 4.4 (Preservation of System C). If ∅ ⊢ s : τ | ∅ and s ↦→ s′ then ∅ ⊢ s′ : τ | ∅."
>
> "Definition 4.7 (Undelimited Label). A statement s contains an undelimited label l, if it has the form Hl[(capl(vi))]. Corollary 4.8. Starting from an empty context reducing a well-typed program ∅ ⊢ s : τ | ∅ never results in an undelimited label."

In user terms: a well-typed program never performs an operation whose handler is gone. Capture sets also give a weak purity property: a value of type `σ at {}` closes over no capability, which the tour uses to type a safe `parallel`. **(real, tour "Captures")**

```effekt
def parallel (f: () => Unit at {}, g: () => Unit at {}): Unit = <>
```

This is not purity in the mathematical sense: built-in resources (`io`, `global`) are captures, so `at {}` excludes them too, but divergence and `panic` are not tracked.

## The Coq mechanization

The OOPSLA 2022 artifact contains the proofs, with a correspondence guide. **(real, artifact `STEP-BY-STEP.md`)**

> "Theorem 3.2 - Preservation. Theorem 3.4 - Progress. Lemma 3.5 - styping_through_subst_cs. Lemma 3.6 - unwind_step. … Note that our mechanization uses abstract machine semantics … Our implementation is also slightly stronger than the exact calculus we present in the paper, as it supports type polymorphism."

The paper lists the choices made to mechanize it: locally nameless binders following Aydemir et al., capability sets as "triples of free variables (opaque atoms), bound variables (natural numbers), and labels", explicit capability-set annotations on applications, definitions and handlers ("in the mechanization we never have to infer the capability sets"), and an abstract machine that unwinds the stack frame by frame. Lemma 3.3 ("labels are delimited") is assumed by definition in Coq and proved on paper.

What is not covered: the source language's inference (capture sets are annotated in Coq), bidirectional operations, overloading, implicits, regions in the mechanization (regions are a paper extension, §5.2), and the compiler.

## Paper proofs about the compiler

| Paper | Claim |
| --- | --- |
| *Effects as Capabilities* (OOPSLA 2020) | Semantics of Effekt defined "as a translation to System Ξ, a calculus in explicit capability-passing style" (proofs in the technical report; not read) |
| *Compiling Effect Handlers in CPS* (ICFP 2020) | A type-directed translation for a restricted λCap "inserts staging annotations and prove[s] that no abstractions or applications related to effect handlers occur in the translated program" |
| *A Typed CPS Translation for Lexical Effect Handlers* (PLDI 2022) | "the first CPS translation for lexical effect handlers to pure System F. It preserves well-typedness and simulates the traditional operational semantics … without requiring runtime labels" |
| *From Capabilities to Regions* (OOPSLA 2023) | "this lift-inference translation is typability- and semantics-preserving" |
| *Dynamic Wind for Effect Handlers* (OOPSLA 2025) | Progress and preservation for finalization clauses (artifact: "the formal proof of progress and preservation in the paper (appendix section 3 and 4)") |
| *The Simple Essence of Monomorphization* (OOPSLA 2025) | "our translation is type-preserving and preserves semantics step-wise" |

None of these is mechanized except System C, and the shipped compiler implements none of them literally: the MLton pipeline the 2020–2023 proofs describe was removed after v0.3.0, and the LLVM backend (ICFP 2025) has no stated proof.

## Trust in the implementation

| Component | Checked by |
| --- | --- |
| Source type checker (Typer) | Tests only |
| Core | A Core type checker exists, run only under a debug flag since v0.57.0 ("Experiment: hide core type checking behind debug flag"); v0.56.0 introduced it ("Disable subtyping, introduce coercions, and type check core") |
| Extern definitions | Trusted, including their declared captures; v0.85.0 fixed "dishonest captures of ByteArray/String conversions" in the stdlib |
| Runtimes (`rts.ll`, `effekt_runtime.js`, C files) | Tests; `valgrind` in CI (v0.20.0 "Valgrind fails in CI"); debug-mode stack-discipline assertions (v0.82.0) |

Known open soundness issue: [effekt#1176](https://github.com/effekt-lang/effekt/issues/1176), a resumption that captures a handler introduced inside a bidirectional or higher-order operation clause without that handler in its capture set; the result is `Prompt not found` at run time ([effects §21](effects.md#21-known-holes-and-gaps)). Earlier capture-checking soundness bugs (#50, #362, #365) were closed.

## Testing as evidence

The compiler's tests are golden files: each `examples/pos/**.effekt` has a `.check` file with expected output, run on several backends, and `examples/neg/**` (about 219 entries) pins expected error messages. v0.84.0 added "a flag to update checkfiles automatically". A **community build** (v0.81.0) compiles external projects in `github.com/effekt-community` against every compiler PR through Nix, and checks that known-broken projects still fail. The `acme` module imports every stdlib module so CI notices a module that no longer compiles.

User code tests with the `test` library, where assertions are an effect and source positions arrive as implicit parameters. **(real, stdlib `test.effekt`)**

```effekt
interface Assertion {
  def assert(condition: Bool, msg: String, ?sourcePosition: SourcePosition): Unit
}

def assertTrue(condition: Bool, ?sourcePosition: SourcePosition) =
  do assert(condition, "Assertion failed", sourcePosition)

def assertThrows[E](?sourcePosition: SourcePosition) { body: => Unit / Exception[E] }: Unit / Assertion =
  …
def suite(name: String) { body: => Unit / { Test, Formatted } }: Bool / {} = …
```

Effects make test doubles direct: a test handles `Files` or `Exception[E]` with its own handler. There is no property-based testing library in the stdlib (not found in `libraries/common`).

## Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Mechanize the core calculus early, with the effect and capture discipline in it | The mechanized calculus drifts from the implementation (no inference, no bidirectional operations) |
| State effect safety as "no undelimited label" | Says nothing about resources or termination |
| A typed Core checked after every optimization pass | Effekt keeps it behind a debug flag for compile-time cost |
| Community build gating compiler changes | Needs a package ecosystem worth building |

## Sources

All read 2026-12-20.

- Brachthäuser et al., *Effects, Capabilities, and Boxes*, OOPSLA 2022, §4.5 (PDF in <https://github.com/se-tuebingen/oopsla-2022-artifact>), and the artifact's `README.md`, `STEP-BY-STEP.md`, `coq/` listing.
- Abstracts (Semantic Scholar) of the OOPSLA 2020, ICFP 2020, PLDI 2022, OOPSLA 2023, OOPSLA 2025 papers; Dynamic Wind artifact README: <https://github.com/se-tuebingen/oopsla-2025-artifact-finalizers>.
- Compiler at `7a76a63`: `examples/pos`, `examples/neg`, `.github/workflows/ci-pr.yml`, `acme.yml`, `flake.nix`, stdlib `test.effekt`. <https://github.com/effekt-lang/effekt>
- Release notes v0.20, v0.56, v0.57, v0.81, v0.82, v0.84, v0.85.
- Issues #1176, #50, #362, #365.
