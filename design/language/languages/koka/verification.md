# Koka: verification

Koka has no prover, no contracts and no proof terms. What it verifies, it verifies through types: the effect row is a machine-checked specification of what a function may do (in particular `total` means "terminates without exceptions", and `div` marks possible non-termination), and the `fip`/`fbip` annotations are checked claims about allocation. The heavier guarantees are theorems about the *language and compiler*, proved on paper in the papers (effect soundness, evidence translation, Perceus garbage-freedom, FIP in-place execution, TRMC), plus one mechanised result: Coq/Iris proofs that classic imperative binary-search-tree algorithms are equivalent to Koka's functional ones. Testing is a golden-output suite over the compiler. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## 1. Kernel and trust

There is no kernel. The trusted base for every guarantee below is the Haskell compiler, the C runtime `kklib`, the C compiler, and mimalloc (or Node.js for the JS target). Escape hatches that can falsify an effect type are ordinary library functions with "unsafe" or "pretend" in their names ([type-system](type-system.md#12-soundness-and-known-holes)).

## 2. Totality and divergence as a specification

A `total` function is a mathematical function. The MSFP 2014 paper proves the effect types mean what they say. **(real, MSFP 2014 §4, quoted by the research notes)**

```
Theorem 2 (Exceptions)  If Γ ⊢ e : τ | ε where exn ∉ ε then either e ⇑, e ↦→→ v or e ↦→→ hpϕ.v.
Theorem 3 (State)       Iff Γ ⊢ e : τ | ε where st⟨h⟩ ∉ ε then either e ⇑, e ↦→→ v or e ↦→→ throw c.
Theorem 4 (Divergence)  If Γ ⊢ e : τ | ε where div ∉ ε then e ↦→→ a.
```

The termination checker that decides whether `div` can be dropped is deliberately simple: direct recursion on a constructor argument of an inductive type, or productive recursion for a `co type`. Mutual recursion always gets `div`. Divergence from other sources is caught by construction: recursive types with negative occurrences must be `div type`, effects with negative occurrences must be `div effect`, and reading a heap that may contain functions adds `div` through the `hdiv` implicit. MSFP 2014: "The current analysis is quite limited and syntactically fragile but seems to work well enough in practice."

Totality is therefore usable as a lightweight specification: a function annotated `: total int` that the checker accepts cannot loop, throw, or touch state, unless it calls `pretend-no-div`, `pretend-decreasing` or `unsafe-total`. **(real, stdlib `std/core/undiv.kk`)**

```koka
// _Unsafe_. Mark a function parameter as decreasing to suppress the non-termination effect (`:div`).
// The compiler has a very limited termination analysis, only recognizing direct recursion on
// inductive datatypes. ...
pub inline fip extern pretend-decreasing( x : a ) : a
```

The stdlib's own handler runtime uses `pretend-decreasing` on every resumption (`hnd.kk`), so the property "no `div` means termination" depends on the runtime library being correct.

## 3. Effect types as checked specifications

Two lemmas carry most of the weight. POPL 2017, Lemma 4b: "If Γ ⊢ Xop[op(v)] : τ| ϵ, with op ∈ Σ(l), then l ∈ ϵ", which "states that effect types cannot be discarded (except through handlers)". Evidently, Lemma 5: "effect types cannot be discarded without a handler." Together with the `run` rule (MSFP: "the first proof of the safety of run in a strict setting"), a closed row such as `<console,exn>` is an upper bound on behaviour that holds for every execution. The book makes the same argument informally: "the full type of a Koka function corresponds directly to the type signature of the mathematical function that describes its denotational semantics."

This is a capability discipline without a separate mechanism: a function whose row lacks `net` cannot reach the network, because there is no way to perform a `net` operation without it appearing in the row.

## 4. `fip` and `fbip`: checked allocation claims

`fip` asserts that, if the owned arguments are unique at run time, the function performs no allocation or deallocation and runs in constant stack space; `fbip` allows deallocation and stack growth; `fip(n)`/`fbip(n)` allow n allocations. FP² proves the calculus behind the checker (Theorem 1, store semantics sound; Theorem 2, "A FIP program reduces in-place"; Theorem 3, "A FBIP program can only deallocate"; Theorem 4, constant stack). The compiler's check (`src/Core/CheckFBIP.hs`) runs during type checking and reports **warnings**, so a mis-annotated function still compiles ([memory](memory.md#4-static-vs-runtime-what-is-checked-when)). The guarantee is also conditional: nothing checks that callers pass unique values.

`tail fun` is a similar checked claim: "To be sure this optimization happens, we can write `tail fun` to get a warning if our function is not quite TRMC" (`samples/learn/contexts.kk`).

## 5. Mechanised proofs in the papers

The only mechanised work is in *The Functional Essence of Imperative Binary Search Trees* (Lorenzen, Leijen, Swierstra, Lindley, PLDI 2024). The authors derive `fip` functional algorithms for move-to-root, splay and zip trees using zippers and constructor contexts, implement the published imperative algorithms in "AddressC", a C-like language embedded in Coq on top of Iris's HeapLang, and prove each imperative algorithm equal to the functional one. Abstract: "The functional and imperative algorithms are equivalent: we mechanise the proofs establishing this in the Coq proof assistant using the Iris framework." **(real, PLDI 2024 §4.1)**

```coq
Theorem 3. (Stephenson's imperative top-down move-to-root algorithm is correct)
Lemma heap_mtr_insert_td_correct (k : Z) (tv : val) (t : tree) :
  {{{ is_tree t tv }}}
    heap_mtr_insert_td (ref #k) (ref tv)
  {{{ v, RET v; is_tree (mtr_insert_td t k) v }}}.
```

The paper also proves functional properties of the specification in Coq ("we have proven that (1) whenever t is a binary search tree, so is insert(t,k); (2) every key in t also occurs in insert(t,k); and (3) the key stored at the root of insert(t,k) is equal to k") and reports a finding from the verification: "the imperative top-down and bottom-up splay algorithms are not equivalent." Constructor contexts were what made the proof go through: "this proof would not be possible without constructor contexts." The Coq development verifies the algorithms; it does not verify the Koka compiler or `kklib`.

## 6. Paper proofs about the language and compiler

All of these are pen-and-paper proofs in technical-report appendices; none is mechanised (FP²: "Our proof (in Appendix E) is novel and may be well suited to possible mechanized formalization").

| Paper | What is proved |
| --- | --- |
| MSFP 2014 | Semantic soundness of the row-polymorphic effect system; meaning of `exn`, `st<h>`, `div` (Theorems 1–4); safety of `run` |
| POPL 2017 | Soundness of algebraic effect handlers with row types; effects not discarded except by handlers |
| *Effect Handlers, Evidently* (ICFP 2020) | Progress and preservation; evidence translation sound and coherent; "the evidence corresponds exactly to dynamic execution context"; monadic translation sound (for scoped resumptions) |
| *Generalized Evidence Passing* (ICFP 2021) | Soundness of evidence-passing semantics for full handlers; tail-resumptive optimisation proved by contextual equivalence; translations semantics-preserving |
| *First-Class Names for Effect Handlers* (OOPSLA 2022) | Preservation; progress for handle-safe expressions; uniqueness of names |
| Perceus (PLDI 2021) | λ1 heap semantics sound (Theorem 1); no garbage (Theorem 2); Perceus sound (Theorem 3) and precise/garbage-free (Theorem 4) |
| Frame-limited reuse (ICFP 2022) | Drop-guided reuse is frame-limited (Theorem 5) |
| FP² (ICFP 2023) | FIP store semantics sound; in-place; FBIP only deallocates; constant stack; TRMReC sound; λfip heap semantics sound |
| TRMC (POPL 2023) | TRMC transformation derived by calculation from two context laws; constructor-context instantiation sound in the Perceus heap semantics; hybrid approach sound with multi-shot control |
| First-order Laziness (ICFP 2025) | Type soundness by a step-indexed logical relation; lazy evaluation referentially transparent; indirection short-cutting sound |
| Implicits TR (2026) | Principal derivations; elaboration sound with respect to HM; coherence; stability; resolution algorithm sound and complete for a finite-depth variant |

## 7. Equational reasoning as a design method

Several Koka features were *calculated* rather than designed: TRMC is derived from the specification `app k (f e) ≅ f′ e k` plus two context laws (POPL 2023); FP²'s TRMReC derives a fully in-place, tail-recursive traversal (Schorr–Waite) for any polynomial data type from a defunctionalised CPS transformation; the BST paper derives top-down algorithms from bottom-up ones. FP² notes that this makes a famously hard imperative proof easy: "the Schorr-Waite tree traversal is equivalent to a stack-based depth-first traversal … This was already shown by Yang [2007] in the context of separation logic, but that required more advanced methods than straightforward induction." The enabling property is purity plus FBIP: the code reasoned about equationally is the code that runs in place.

Overloading keeps equational reasoning available after elaboration: "In Koka, a program with fully qualified names has an _untyped dynamic semantics_" (`samples/learn/qualifiers.kk`).

## 8. Testing as evidence

The compiler's test suite (`test/`, run by `stack test`) compiles each `.kk` file and compares the output with a checked-in `.kk.out`, which may be program output, inferred type signatures, final Core after Perceus (`test/parc` with `--showfcore`), or expected error messages (`*/wrong/*`). Categories include `algeff`, `parc`, `fip`, `cgen`, `jsgen`, `finally`, `lazy`, `overload`, `type`, `kind`. Options select the backend (`--target-js`, `--target-c64c`) and optimisation. `test/bench` holds the benchmarks used in the papers, with Koka, C++, OCaml, Haskell, Java, Swift and Lean versions. In user code, `assert` exists ("Compiler removes assert calls in optimized builds"), and VS Code runs any `test…` or `example…` function from a code lens; there is no property-testing library in the stdlib (searched 2026-12-20).

## 9. Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Effect rows as the first, always-on verification layer (`total` = terminates, no exceptions, no state) | Requires a termination checker; Koka's is weak, so `div` is common |
| Checked performance claims (`fip`, `fbip`, `tail`) as annotations | Warnings, conditional on run-time uniqueness; useful only if enforced in CI |
| Deriving efficient code by calculation from a specification (TRMC, TRMReC), so correctness is by construction | Needs the specification's laws in a form a compiler can apply |
| Relating functional specifications to imperative implementations in a separation logic (Iris) | A large external proof effort per algorithm |

## 10. Ideas to leave (options)

| Koka choice | Trade-off |
| --- | --- |
| No user-level proofs or contracts | Correctness claims stay in papers and comments |
| Effect soundness proved only on paper, for core calculi | The implementation (named handlers, umbrella effects) diverges from the formal systems in known ways |
| `fip` violations as warnings | A guarantee that can be ignored |

## 11. Questions it raises

1. **[§9 Proofs and verdicts](../../design.md#9-proofs-and-verdicts).** A `fip` claim is exactly the kind of property a verdict could record (proved, conditional on uniqueness at call sites). Should allocation and stack bounds be first-class verdicts alongside functional laws?
2. **[Open question 3](../../design.md#open-question-3-non-termination).** Koka's `div` is sound but blunt. If the new language has a prover, should termination proofs remove `div`, the way Koka's syntactic checker does, so that `total` stays the common case?
3. **[Open question 19](../../design.md#open-question-19-trust-boundary).** Koka's trusted base includes unsafe stdlib functions used by its own runtime (`pretend-decreasing` in `hnd.kk`). Should such trust be tracked per definition, like Lean's `#print axioms`?

## Sources

All read 2026-12-20.

- Koka repository `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2`: <https://github.com/koka-lang/koka> — `test/readme.md`, `test/` layout, `test/bench/`, `src/Core/CheckFBIP.hs`, `src/Core/Divergent.hs`, `lib/std/core/undiv.kk`, `debug.kk`, `hnd.kk`, `samples/learn/contexts.kk`, `qualifiers.kk`, book sources `doc/spec/tour.kk.md`
- Leijen, *Koka: Programming with Row Polymorphic Effect Types*, MSFP 2014: <https://arxiv.org/abs/1406.2061>
- Leijen, *Type Directed Compilation of Row-Typed Algebraic Effects*, POPL 2017: <https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/algeff.pdf>
- Xie et al., *Effect Handlers, Evidently*, ICFP 2020: <https://www.microsoft.com/en-us/research/uploads/prod/2020/07/evidently-with-proofs-5f0b7d860b387.pdf>
- Xie, Leijen, *Generalized Evidence Passing for Effect Handlers*, ICFP 2021: <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/08/genev-icfp21.pdf>
- Xie, Cong, Ikemori, Leijen, *First-Class Names for Effect Handlers*, OOPSLA 2022: <https://xnning.github.io/papers/oopsla22namedh.pdf>
- Reinking, Xie, de Moura, Leijen, *Perceus*, MSR-TR-2020-42: <https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf>
- Lorenzen, Leijen, *Reference Counting with Frame Limited Reuse*: <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/11/flreuse-tr.pdf>
- Lorenzen, Leijen, Swierstra, *FP²*: <https://www.microsoft.com/en-us/research/uploads/prod/2023/05/fbip.pdf>
- Leijen, Lorenzen, *Tail Recursion Modulo Context*, POPL 2023: <https://www.microsoft.com/en-us/research/wp-content/uploads/2023/07/trmc-popl23.pdf>
- Lorenzen, Leijen, Swierstra, Lindley, *The Functional Essence of Imperative Binary Search Trees*, PLDI 2024: <https://www.microsoft.com/en-us/research/uploads/prodnew/2024/05/fiptree-full.pdf>
- Lorenzen, Leijen, Swierstra, Lindley, *First-order Laziness*, ICFP 2025: <https://antonlorenzen.de/papers/lazycons.pdf>
- Leijen, Whiting, *Syntactic Implicit Parameters with Static Overloading*, MSR-TR-2025-56: <https://www.microsoft.com/en-us/research/wp-content/uploads/2025/11/implicits-tr-v5.pdf>

Theorem statements for MSFP, POPL 2017, Evidently, OOPSLA 2022, frame-limited reuse, TRMC, the BST paper, First-order Laziness and the implicits report were collected by a research assistant from text extractions and are quoted from its notes; Perceus, FP² and Generalized Evidence Passing were read directly.
