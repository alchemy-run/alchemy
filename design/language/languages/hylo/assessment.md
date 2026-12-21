# Hylo: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A safe systems language "all in on value semantics and generic programming": mutable value semantics (no stored references), four parameter conventions, projections instead of returned references, type classes as implicit parameters, native code via LLVM, no GC |
| Version read | `hylo-new` v0.0.11 (2026-12-15) and `main` at 2026-12-20; old compiler `hylo-lang/hylo` at 2026-12-15; website, tour and spec at 2026-12-20 |
| Who | Designed by Dimi Racordon (University of Geneva, then Northeastern, now EPFL LAMP per the 2025 paper's affiliation) and Dave Abrahams (Google on the 2021 paper, Adobe on the 2022–23 papers), with Sean Parent (Adobe, co-author of P2676R0); concurrency by Lucian Radu Teodorescu; compiler infrastructure largely by Ambrus Tóth since 2025 |
| History | Started as **Val** (talks and the WG21 paper P2676R0 in 2022), renamed **Hylo** by 2023. First compiler (Swift, `hylo-lang/hylo`) 2022–2025, now labelled "Outdated Implementation of Hylo". Rewrite `hylo-lang/hylo-new` started October 2024; first release with LLVM code generation May 2026 |
| License | Apache 2.0 (both compilers) |
| Status | **Pre-release, not usable for real programs.** "Hylo is under active development and is not ready to be used yet" (introduction page) |

Hylo answers one question more cleanly than any other language in this set: what does a native, GC-free, memory-safe language look like if the programmer never sees a reference? Its answer is mutable value semantics: values form trees, mutation is local and in place, and the only aliasing is temporary and second-class (a parameter or a projection), checked by a flow-sensitive analysis without lifetime annotations. The cost is that graphs and shared state become indices or unsafe code. This page summarizes status and ideas; [memory](memory.md) is the core page.

## Status labels

Hylo is mid-rewrite, so every feature on these pages carries one of four labels, verified against source code on 2026-12-20:

| Label | Meaning |
| --- | --- |
| **Implemented** | Accepted by the current compiler `hylo-new` (v0.0.11 / `main`), as shown by its test suite or standard library |
| **Implemented (old)** | Worked in the retired compiler `hylo-lang/hylo` (the GitHub organization now lists it as `hylo-old`), not yet in `hylo-new` |
| **Specified** | Described in the language tour, the specification, or papers; no compiler implements it |
| **Planned** | On a roadmap or in an open discussion; design not settled |

## Current status (2026-12-20)

### What the current compiler does

| Area | Status |
| --- | --- |
| Structs, tuples, fixed buffers `T[n]`, enums, `match` (merged 2026-12-20) | Implemented |
| Parameter conventions, `auto`/`lazy`, method and subscript bundles, projections compiled without heap allocation | Implemented |
| Borrow checking: definite (de)initialization, exclusivity | Implemented |
| `Movable` / `Copyable` / `Deinitializable`, synthesized conformances, must-consume types | Implemented |
| Traits as givens, conditional conformances, associated types, higher-kinded parameters, existentialized generics | Implemented |
| C FFI through `@extern_c_indirect`; LLVM backend; native on 6 platform targets; WebAssembly via a fork's npm package | Implemented |
| Lambdas | Parsed and type-checked, not compiled |
| `String`, `Array`, `print`, heap-allocating collections | Absent (the old compiler had them). The tour's hello world "doesn't work yet until strings are implemented" |
| Existentials (`any T`), union types, remote parts in structs | Implemented (old) or Specified |
| Error handling (`throws`), concurrency (`spawn`), `unsafe` expressions, `@implicitcopy`, fix-it diagnostics | Specified |
| C++ interop, package manager, custom allocators | Planned |

The site's own infrastructure page: "**[hylo](https://github.com/hylo-lang/hylo):** The old compiler we are migrating from. More complete feature set. **[hylo-new](https://github.com/hylo-lang/hylo-new):** A rewrite of Hylo's frontend with more principled architecture, implicit resolution, and significantly better performance (over 10x speedup)." The specification page warns: "This is a quite outdated document [...] We will start updating the specification once the new frontend is merged to the main compiler."

### Velocity

| Measure | Value | Source |
| --- | --- | --- |
| Releases of `hylo-new` | v0.0.1–v0.0.3 (May 2026), v0.0.6–v0.0.9 (Aug–Sep), v0.0.10 (2026-12-04), v0.0.11 (2026-12-15) | GitHub releases |
| Merged PRs in `hylo-new` | 300 in 2026; 86 between 2026-09-20 and 2026-12-20 | GitHub search API |
| Commits by contributor in `hylo-new` | Racordon 577, Tóth 204, then 77, 51, 29 (Abrahams), small others | GitHub contributors API |
| Old compiler | 131 commits in the last 52 weeks, 4 in the last 13 | GitHub stats API |
| Standard library in `hylo-new` | 862 lines of Hylo (core traits, `Bool`, numbers, `Optional`, `Pointer`, layout) vs 6,287 in the old one | line count of clones |

Reading: a small team (one principal compiler author plus one or two regular contributors) actively rebuilding; output in late 2026 concentrates on generics, witness tables, code generation, the Wasm playground and tooling. Language-level features that matter for the memory story (closures, collections, concurrency, error handling) are behind where the old compiler was.

## One representative program

**(real, [introduction](https://hylo-lang.org/introduction/); Specified until strings exist in `hylo-new`)**

```hylo
subscript longer_of(_ a: inout String, _ b: inout String): String {
  if b.count() > a.count() { yield &b } else { yield &a }
}

fun emphasize(_ z: inout String, strength: Int = 1) {
  z.append(repeat_element("!", count: strength))
}

public fun main() {
  var (x, y) = ("Hi", "World")
  emphasize(&longer_of[&x, &y])
  print("${x} ${y}") // "Hi World!"
}
```

`longer_of` is not a function returning a reference; it is a subscript that *projects* one of its arguments, and `emphasize` mutates that projection in place. "A Rust programmer may think of `longer_of` as a function that borrows its arguments mutably and returns a mutable reference bound by the lifetime of those arguments. What happens is semantically identical, but notice that in Hylo, `longer_of` has no lifetime annotations."

## Core ideas

### 1. Independence: no stored references

Every variable holds an independent value; parts are owned by wholes, so values form trees. → [memory](memory.md#5-aliasing-sharing-and-mutation)

```hylo
var p = (4, 2)
var q = p          // consumes p (no implicit copy); write p.copy() to keep both
```

### 2. Four conventions say everything about aliasing

`let` (read, nobody else writes), `inout` (exclusive mutation), `sink` (ownership transfer), `set` (initialize). → [memory](memory.md#the-four-parameter-conventions)

```hylo
fun offset_inout(target: inout Vector2, by delta: Vector2) { &target.0 += delta.0 }
```

### 3. Projections replace returned references

`subscript` and `property` are yield-once coroutines with `let`/`inout`/`sink`/`set` accessors; they can project parts that do not exist in memory. → [memory](memory.md#projections-subscripts-and-properties-instead-of-returned-references), [runtime](runtime.md#subscripts-ramps-slides-and-plateaus)

```hylo
subscript bit(i: Int, of n: inout Int) inout -> Bool {
  let m = 1 << i
  let b = n & m != 0
  yield b
  &n = if b { n | m } else { n & ~m }
}
```

### 4. Borrow checking without lifetimes, by abstract interpretation

Definite (de)initialization and exclusivity are abstract interpreters over a typed SSA IR with ghost instructions. → [verification](verification.md#the-borrow-checker-as-abstract-interpretation)

### 5. Copies are explicit; destruction is at last use

No implicit copy of any type; `deinit` runs right after a value's last use; a type that is not `Deinitializable` must be consumed explicitly. → [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)

### 6. Type classes as implicit parameters, without global coherence

`T is Equatable` is sugar for a given `Equatable<T>`; local conformances are allowed; resolution picks the smallest derivation. → [type-system](type-system.md#traits-are-implicit-parameters-givens)

### 7. Bundles

One method name, several convention variants; the compiler chooses per call site from whether the receiver is used later. → [type-system](type-system.md#bundles-and-overloading)

### 8. Concurrency without colouring (designed)

`spawn`/`await` on stackful coroutines, structured, with exclusivity as race freedom. → [effects](effects.md#structured-concurrency-without-colouring)

## What to take (options)

| Idea | Why it is relevant | Cost |
| --- | --- | --- |
| MVS as the execution model of a pure language | Matches "no observable identity" values (design §1.1) and gives in-place updates without RC when the compiler proves last use | Sharing needs copies or a separate RC'd type |
| Conventions `let`/`inout`/`sink`/`set` as the only ownership surface | Small, teachable, no lifetime syntax | A convention per parameter |
| Projections for views and lenses | Typed lenses with efficient in-place update; good for dataframes (column views), DOM sub-trees, record field updates | Coroutine compilation; awkward over FFI |
| Linearity by omitting `Deinitializable` | Must-consume capabilities/resources without new syntax | Generic code must constrain drops |
| Borrow checker as abstract interpreter over IR | Rules = operational semantics; debuggable | Unformalized |
| Implicit parameters with documented resolution | A model for typed dependency injection (Layers) | Incoherence must be managed |
| Existentialized generics (Swift-style witnesses) | Separate compilation of generic code with unboxed values; type witnesses could carry reflection data | Run-time cost vs monomorphization (claimed competitive) |

## What to leave (options)

| Hylo choice | Trade-off for a dependently typed, verified language |
| --- | --- |
| No metaprogramming, no reflection, no literal or dependent types | Conflicts with the stated goals; Hylo offers nothing to copy here |
| Stackful coroutines for concurrency | Hard to lower to JavaScript; FFI and thread-local hazards |
| No effect system beyond access effects | IAM-from-types needs capability tracking Hylo does not have |
| Eager copying collections | Predictable but expensive for shared immutable data, which infrastructure programs share a lot |
| Waiting on a rewrite | Little of the memory model is exercised by the current compiler; evidence is papers and the old compiler |

## Questions it raises

1. **Memory model ([design §12](../../design.md#12-memory-model)).** Can a pure language compile its functional updates (`{x with f = v}` on a dead `x`) to Hylo-style `inout` mutation by static last-use analysis, keeping RC only for values that are actually shared? Hylo shows the static half; Lean/Koka show the dynamic half.
2. **[Open question 21](../../design.md#open-question-21-linearity) (linearity).** Hylo makes values affine to the user and linear in the IR, with must-consume as an opt-out of a trait. Is that a better default than linear-by-default or quantities on binders?
3. **[Open question 22](../../design.md#open-question-22-purely-functional) (purely functional).** Hylo is the clearest "imperative-looking over value semantics" design; its papers state that MVS programs map to purely functional ones. Could a surface be pure while the compiler emits Hylo's conventions?
4. **[Closure serialization (design §8.2)](../../design.md#82-closure-serialization).** Hylo's closure type exposes its environment type (`[E](A) -> B`) and its captures are either owned (`sink`) or provably non-escaping. Is "only closures with owned, serializable environments can cross a stage" a usable rule?
5. **[Open question 11](../../design.md#open-question-11-continuations) (continuations).** Hylo gets lenses, views and scoped resources from one-shot, stack-shaped coroutines alone. Which handler use cases remain once projections exist?
6. **[Open question 12](../../design.md#open-question-12-concurrency-in-the-verifier) (concurrency).** If tasks can only communicate at spawn and join, a parallel program is a pure fork/join over disjoint values; can a verifier treat `Par` as plain function composition?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [memory.md](memory.md): the core page: MVS, conventions, projections, remote parts, exclusivity, definite (de)initialization, `Movable`/`Copyable`/`Deinitializable`, closures, what MVS cannot express, Rosetta tasks
- [type-system.md](type-system.md): values, numbers, enums and matching, unions (old), traits as givens, coherence, associated types, higher kinds, value parameters, bundles, existentials, soundness
- [metaprogramming.md](metaprogramming.md): implicit resolution as type-level search, synthesized conformances, conditional compilation, type witnesses, scorecard
- [effects.md](effects.md): access effects, errors, structured concurrency without colouring, givens as context
- [runtime.md](runtime.md): pipeline, Hylo IR, existentialization, witness tables, subscript decomposition, ABI, targets, C/C++ interop
- [verification.md](verification.md): local reasoning, Swiftlet soundness, the borrow checker as abstract interpretation, safety definitions, contracts in doc comments
- [tooling.md](tooling.md): `hc`, module archives and interface hashes, LSP, playground, debugging, stability

Related: [memory-concepts.md](../../memory-concepts.md#83-hylo-four-parameter-conventions-and-projections) (corrections in [memory](memory.md#corrections-to-other-pages)), [concepts.md](../../concepts.md), [design.md](../../design.md).

## Sources

All read 2026-12-20. Shallow read-only clones of `hylo-lang/hylo`, `hylo-lang/hylo-new`, `hylo-lang/specification`, `hylo-lang/hylo-lang.github.io` and `hylo-lang/concore2full` under `/tmp/design-language-memory/hylo/src/`; nothing was built or run.

- Site: [home](https://hylo-lang.org/) (achievements, papers, talks), [introduction](https://hylo-lang.org/introduction/), [strategy](https://hylo-lang.org/strategy/), [language tour](https://hylo-lang.org/docs/user/language-tour/) (all pages), [specification](https://hylo-lang.org/docs/reference/specification/) (in full), [IR](https://hylo-lang.org/docs/reference/ir/), [infrastructure](https://hylo-lang.org/docs/reference/infra/), [research collaboration](https://hylo-lang.org/docs/contributing/research-collab/), [installation](https://hylo-lang.org/docs/user/installation/), [blog: What We Mean by Safety](https://hylo-lang.org/blog/what-we-mean-by-safety/) (2026-11-08).
- Repositories: [hylo-new](https://github.com/hylo-lang/hylo-new) (README, all `Docs/*.md`, full standard library, diagnostics, test suite), [hylo (old)](https://github.com/hylo-lang/hylo) (README, `Docs/`, standard library, tests), [specification](https://github.com/hylo-lang/specification) (last commit 2024-07-19), [organization repository list](https://github.com/hylo-lang), [releases](https://github.com/hylo-lang/hylo-new/releases), GitHub API (contributors, merged-PR counts, commit activity).
- Papers: [Implementation Strategies for MVS](https://www.jot.fm/issues/issue_2022_02/article2.pdf) (JOT 2022), [Native Implementation of MVS](https://arxiv.org/abs/2106.12678) (2021), [Borrow checking Hylo](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo) (IWACO 2023), [Who Owns the Contents of a Doubly-Linked List?](https://doi.org/10.4230/OASIcs.Programming.2025.25) (2025), [The Val Object Model, P2676R0](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf) (2022), all read in full; [High-Fidelity C Interoperability in Hylo](https://ambrus.dev/posts/hylo-c-interop/) (2025, partial); abstracts only: Method Bundles, Existentialize Your Generics, Type Checking with Rewriting Rules, On the State of Coherence in the Land of Type Classes.
- Concurrency: [Overload 181](https://accu.org/journals/overload/32/181/teodorescu/) (Teodorescu 2024), [concore2full](https://github.com/hylo-lang/concore2full).
- Roadmap: [2023 implementation status page](https://tothambrus11.github.io/hylo-public-website/pages/implementation-status.html) (dated; no newer roadmap found).
- Not watched: the talks listed on the home page (Abrahams 2022–2026, Racordon 2023, Teodorescu 2022–2024) and podcasts.
