# Hylo: verification

Hylo has no prover, no contracts checked statically, and no proof language. Its contribution to verification is indirect but strong: mutable value semantics makes **local reasoning** a language guarantee, so a function's effect on memory is exactly what its signature says, which is the precondition most program logics (separation logic in particular) work hard to establish. The project writes contracts as structured doc comments and checks some of them with `precondition`, defines safety carefully (Lamport's safety properties, "safe operation" = no undefined behaviour even when preconditions fail), and implements its borrow checker as an abstract interpreter over IR. A small core calculus has a soundness proof; Hylo itself does not. Back to [overview](overview.md).

Status labels are defined on the [overview](assessment.md#status-labels).

## What MVS gives a verifier

The JOT paper starts from O'Hearn, Reynolds and Yang's definition of local reasoning, and shows that every MVS update is a functional update in disguise. **(real, [Implementation Strategies §1, §4.3](https://www.jot.fm/issues/issue_2022_02/article2.pdf))**

> To understand how a program works, it should be possible for reasoning and specification to be confined to the cells that the program actually accesses. The value of any other cell will automatically remain unchanged.

> The resemblance of `set` to a functional update suggests that there is a simple mapping from a program using MVS to one that is purely functional. Unlike its rendition after such a purely-functional transformation, our `set` has predictable performance: it can always be implemented as an in-place update without any optimizer heroics, since paths are known to always identify unique and independent values.

The borrow-checking paper says the same in one line: "The theoretical model of Hylo bears more similarities to a functional language with a polished syntax for the state monad than to a traditional imperative one." For a verifier this means: a function `f(a: inout T, b: U) -> V` can be modelled as a pure function `(T, U) -> (T, V)` with no frame condition to prove, because nothing else can be affected. **(sketch: the translation a verifier could use)**

```text
fun offset_inout(target: inout Vector2, by delta: Vector2)
  ≡  offset : (Vector2, Vector2) → Vector2                      -- returns the new target

subscript bit(i: Int, of n: inout Int) inout -> Bool
  ≡  a lens: get : (Int, Int) → Bool, put : (Int, Int, Bool) → Int
```

The borrow-checking paper makes the lens reading explicit ("In functional programming, a lens allows manipulation of records using a pair of functions S → V and V → S → S"), and explains that a subscript is the efficient implementation of a lens.

## Soundness of the core calculus

Swiftlet (structs, arrays, closures with copy captures, `Any`, `inout`) has a big-step and a small-step semantics, a type system, and proofs of progress and preservation in the paper's appendix. **(real, Implementation Strategies §4.6)**

> Theorem 4.1 (Type soundness). If ∆; ∅; [⊥] ⊣ e : τ and ∆ ⊣ [⊥]; [⊥]; e −→∗ π′; η′; e′, then either e′ is a value or the program is stuck due to a runtime error.

The key invariant is a well-formed memory state: "for any pair of bindings x, x′ … we have acc(π, l) ∩ acc(π, l′) = ∅" (bindings denote disjoint regions). Swiftlet lacks Hylo's projections, subscripts, `sink`/`set`, generics and unsafe code, so the theorem does not cover Hylo. The 2023 paper lists "formalizing Hylo's type system" as future work; nothing has been published since.

## The borrow checker as abstract interpretation

Hylo's borrow checker is four passes over IR; two are abstract interpreters whose transfer rules are written like small-step semantics. The `borrow[inout]` rule for exclusivity checking. **(real, [Borrow checking Hylo §4.4.2](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo))**

```text
I[C] = %x = borrow[inout] %y     ∀a ∈ L(%y), M(a) = □
─────────────────────────────────────────────────────────────
⟨I, C, L, M⟩ −→ ⟨I, C+1, L[%x ↦ L(%y)], M[a ↦ △{C} | a ∈ L(%y)]⟩
```

> In English, borrow requires that its argument %y be a set of addresses, all identifying objects that are unique. [...] A violation of the borrowing rules translates directly to a failure to take a step.

The authors contrast this with Rust: "That is in contrast to Rust's approach of collecting and then solving a set of equational constraints, which operates on a more declarative description of the type system, farther from the operational semantics." Ghost instructions (`borrow`, `end_borrow`, `consume`, `access`, `mark_state`) carry the lifetime facts and are erased before code generation, the same idea as ghost code in Why3 (the paper cites Filliâtre et al., "The spirit of ghost code"). Status: Implemented in both compilers; `hylo-new` names the passes `LifetimeNormalization`, `ExclusivityAnalysis`, `YieldCoherence` and an `AbstractInterpreter` module.

## Safety vocabulary

`hylo-new/Docs/Safety.md` (2026, announced in the blog post "What We Mean by Safety", 2026-11-08) defines terms precisely, after Lamport. **(real, [Safety.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/Safety.md))**

> An ***X* safe operation** upholds some safety property *X* **even if preconditions are violated**. [...]
> **Undefined behavior** is not bounded by any constraints and thus nullifies every safety property. [...]
> A **safe-by-default language** (such as Swift or Rust) contains a minority of unsafe operations that can be easily recognized by tooling and banned or flagged for extra scrutiny in code review.

Its companion, `Docs/Undefined-Behavior.md`, states the two laws (complete objects behind active projections; no overlap with an active mutating projection) and a table of how re-projection deactivates or downgrades the original access ([memory §4](memory.md#4-static-vs-runtime-what-is-checked-when)). It is the closest thing to a formal model of the full language's aliasing.

## Contracts as documentation

Contracts are written in doc comments with fixed keywords (`- Requires:`, `- Complexity:`, `- Note:`) and some are checked with `precondition`, which traps. Laws of a trait are stated in prose. **(real, `hylo-new/StandardLibrary/Sources/Core/Equatable.hylo`)**

```hylo
/// Returns `true` iff `self` is equal to `other`.
///
/// Let `a`, `b` and `c` be three arbitrary instances of `Self`. This method satisfies the
/// following properties:
/// - Reflexivity: `a == a` is `true`.
/// - Symmetry: if `a == b` is `true` then so is `b == a`.
/// - Transitivity: if `a == b` and `b == c` are `true` then so is `a == c`.
fun infix== (other: Self) -> Bool
```

This style comes from the authors' "Better Code" work: Abrahams' [Better Code: Contracts](https://github.com/stlab/better-code/blob/87148031e221f0c3f14820089c4d80ffe93a60c1/better-code/src/chapter-2-contracts.md) and the safety appendix with Sean Parent, and Teodorescu and Parent's "Local Reasoning Can Help Prove Correctness" (Overload 188), all linked from the safety blog post (not read in full). No tool reads these comments.

## Testing as evidence

The compiler's test suite is the specification in practice: 131 positive and 82 negative test cases (single files plus package directories) in `hylo-new/Tests/CompilerTests` (as of 2026-12-20), with expected diagnostics and optional expected IR/LLVM IR, plus cross-compilation runs under qemu. There is no property testing or test framework for Hylo programs ("testing framework for Hylo (way later)", CI blog post draft).

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Use MVS so that every imperative function has a pure model `(inputs) → (outputs, updated inouts)` | A prover reasons about mutation without separation logic or frame conditions | Programs with sharing (graphs) are modelled as maps and indices, which is what a prover wants anyway |
| Borrow checking as an abstract interpreter over a typed IR | Rules readable as operational semantics; same machinery could host other analyses | Soundness of the checker relative to a formal semantics is not proved |
| Ghost instructions erased before codegen | A home for proof-only facts in the IR | Hylo uses them only for lifetimes |
| Lamport-style safety definitions | Precise claims ("safe even when preconditions are violated") | Prose, not mechanized |

## Sources

All read 2026-12-20.

- [Implementation Strategies for Mutable Value Semantics](https://www.jot.fm/issues/issue_2022_02/article2.pdf) §1–§4.6 (semantics, typing, soundness).
- [Borrow checking Hylo](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo) (full paper).
- `hylo-new`: `Docs/Safety.md`, `Docs/Undefined-Behavior.md`, `Sources/FrontEnd/IR/Transforms`, `Sources/FrontEnd/IR/AbstractInterpreter` (file lists), `StandardLibrary/Sources/Core/{Equatable,Comparable,Pointer}.hylo`, `Tests/CompilerTests` (counts).
- Site: [What We Mean by Safety](https://hylo-lang.org/blog/what-we-mean-by-safety/) and its links (not read in full: Overload 193/194 articles by Teodorescu, Better Code chapters).
