# Koka: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A strict, statically typed functional language whose function types carry inferred **effect rows**, with algebraic effect handlers as the single mechanism for exceptions, state, iterators, async and more; compiled to C with **Perceus** reference counting (no garbage collector), and to JavaScript and WebAssembly |
| Who | Daan Leijen (Microsoft Research), with Anton Lorenzen (Edinburgh; reuse, FIP, laziness), Ningning Xie (evidence passing; Toronto), Alex Reinking (Perceus implementation), Tim Whiting (language server, implicits, `std/async`), Fredrik Wieczerkowski (VS Code); co-authors on papers include Wouter Swierstra, Sam Lindley, Leonardo de Moura, Youyou Cong |
| Version read | Repository `master` at `d370c01` (2026-12-19, version string 3.3.0, unreleased); latest release **v3.2.9** (2026-09-17, tagged 18 Sep); read 2026-12-20 |
| License | Apache-2.0; compiler in Haskell, runtime in C |
| Status | "_Koka v3 is a research language that is currently under development and not quite ready for production use_" (README) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [memory-concepts](../../memory-concepts.md) |

Koka is the reference design for two of the techniques the new language is considering at once: **row-typed algebraic effects** (every function's type lists what it may do, inferred, with handlers that can resume a continuation zero, one or many times) and **Perceus** (precise, compiler-inserted reference counting that frees memory at the last use and reuses unique cells in place). The two depend on each other: Perceus needs every control transfer to be explicit, and Koka gets that by compiling handlers away with *evidence passing* into ordinary code that returns normally and checks a "yielding" flag. The result is functional code that runs close to C on allocation-heavy benchmarks, without a GC or runtime system, plus a checked programming style ("functional but in-place", with `fip` annotations) in which pure algorithms execute as in-place imperative ones when their inputs are unshared.

Snippets on these pages are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for these pages and not compiled.

## Current status (2026-12-20)

| Area | State | Source |
| --- | --- | --- |
| Releases | v3.2.9 (Sept 2026): initial `std/async`, mimalloc v3.5.3, conditional and relative imports. v3.2.3 (Mar 2026): new implicit resolution. v3.2.0/3.2.2 (Jul 2025): `hole` keyword, `_` eta-expansion, implicits must be unambiguous. v3.1.3 (Jul 2025): lazy constructors, `reference type`, `div type` | `whatsnew.md`, GitHub releases |
| Recent papers | *Syntactic Implicit Parameters with Static Overloading* (TR v5, Feb 2026; the repository news says "accepted at PLDI'26"); *First-order Laziness* (ICFP 2025, distinguished paper); two PLDI 2025 distinguished papers on Koka's type inference; TRMC extended version (JFP 2025) | `news.mdk`; papers |
| Backends | C (main), Wasm via Emscripten, JavaScript; a C# generator remains in the source but appears unmaintained | [runtime](runtime.md#targets) |
| Async | Reintroduced in v3.2.9; "currently only basic operations are supported" | [effects](effects.md#12-async-and-concurrency) |
| Parallelism | `std/os/task`: "very experimental" | [effects](effects.md#parallel-tasks) |
| Packages | None | [tooling](tooling.md#packages) |
| Docs | The book's "Linear Effects", "Named and Scoped Handlers", "Matching", "Extensible Data Types" sections are still "Todo" | `doc/spec/tour.kk.md` |

## History

| Year | Milestone |
| --- | --- |
| 2012 | Koka v1: effect inference, JavaScript and C# backends (the `v1-master` branch still holds it) |
| 2014 | *Koka: Programming with Row Polymorphic Effect Types* (MSFP): rows with duplicate labels, `div`, `st<h>` and a proved `run` |
| 2016–17 | User-defined algebraic effects and handlers (*Type Directed Compilation of Row-Typed Algebraic Effects*, POPL 2017); selective CPS to JavaScript; async via handlers (MSR TR 2017) |
| 2020 | Koka v2.0: new C backend with Perceus and evidence passing (*Effect Handlers, Evidently*, ICFP 2020) |
| 2021 | Perceus at PLDI (distinguished paper); *Generalized Evidence Passing* (ICFP) lifts the scoped-resumption restriction |
| 2022 | Frame-limited reuse (ICFP); `final ctl`, `pub` syntax |
| 2023 | FP² (`fip`/`fbip`, ICFP); TRMC (POPL); first-class constructor contexts; VS Code language server |
| 2024 | Koka v3: implicit parameters and locally qualified names; named-handler redesign; *Functional Essence of Imperative BSTs* (PLDI) |
| 2025 | Lazy constructors; `hole` keyword; implicit resolution rewritten; type inference papers at PLDI |
| 2026 | New implicit resolution (v3.2.3), `std/async` (v3.2.9), resumption finalisation rules in `hnd.kk` |

## One representative program

An effect, a function that uses it, and a handler that resumes. **(real, book "Effect Handlers" in "Why Koka?")**

```koka
effect yield
  ctl yield( i : int ) : bool

fun traverse( xs : list<int> ) : yield ()
  match xs
    Cons(x,xx) -> if yield(x) then traverse(xx) else ()
    Nil        -> ()

fun print-elems() : console ()
  with ctl yield(i)
    println("yielded " ++ i.show)
    resume(i<=2)
  traverse([1,2,3,4])
```

`traverse` gets the `yield` effect in its type because it calls `yield`; `print-elems` handles it, so its type has only `console`. And a function that is purely functional but checked to run in place on a unique list. **(real, `samples/learn/fip.kk`)**

```koka
fip fun rev-acc( xs : list<a>, acc : list<a> ) : list<a>
  match xs
    Cons(x,xx) -> rev-acc(xx, Cons(x,acc))
    Nil        -> acc
```

## Core ideas

### 1. Every function type has an effect row

`(int) -> total int`, `(string) -> console ()`, `(list<a>, a -> e b) -> e list<b>`. Rows are inferred, polymorphic in their tail, and may repeat labels; there is no effect subtyping. `div` (may not terminate) and heap state (`st<h>`) are effects too, and `run` erases state that cannot escape. → [effects](effects.md#2-effect-rows-and-row-polymorphism)

### 2. Handlers are the only control-flow primitive

Exceptions (`exn` is an effect with one `final ctl` operation), state, generators, backtracking, async and cancellation are libraries. Operations are declared `val`, `fun` (tail-resumptive, as cheap as a virtual call), or `ctl` (general, may resume many times); handlers can be named, scoped by rank-2 types, masked and overridden. → [effects](effects.md#4-declaring-effects-and-operations) **(real, book "Resuming more than once")**

```koka
fun choice-all(action : () -> <choice|e> a) : e list<a>
  with handler
    return(x)    [x]
    ctl choice() resume(False) ++ resume(True)
  action()
```

### 3. Evidence passing compiles handlers to plain code

Each function receives a vector of the handlers in scope (constant-offset lookup when the row is closed); tail-resumptive operations run in place; general operations unwind with a flag and build their continuation from heap closures. No stack switching, so the same Core compiles to C, Wasm and JS. → [effects](effects.md#13-how-handlers-compile-evidence-passing), [runtime](runtime.md#handlers-become-plain-code)

### 4. Perceus: precise reference counting with reuse

The compiler inserts `dup`/`drop` so objects die at their last use (proved garbage-free for cycle-free code), specialises drops, and pairs each match with a same-sized allocation so unique cells are updated in place. Counts are non-atomic until an object is shared with another thread. Inductive data cannot form cycles; `ref` cycles leak. → [memory](memory.md#3-who-frees-and-when)

### 5. Functional but in-place, checked

`fip`, `fip(n)`, `fbip` and `tail` annotations make the compiler check that a function performs no allocation (or at most n) and uses constant stack, provided its arguments are unique at run time; violations are warnings. Zippers and first-class constructor contexts (`ctx Cons(x, hole)`) replace parent pointers and accumulators. → [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)

### 6. Overloading by names, not type classes

Definitions are locally qualified (`int/show`, `list/show`) and resolved by type; implicit parameters (`?show`) are filled by name at each call site, recursively. "A program with fully qualified names has an _untyped dynamic semantics_." → [type-system](type-system.md#6-overloading-without-type-classes)

### 7. Minimal but general

`{ … }` suspends, `with` captures the rest of a block, and dot notation chains calls, so `while`, `finally`, `foreach` and handler installation are functions. There are no macros, no reflection and no compile-time evaluation. → [metaprogramming](metaprogramming.md)

## What to take (options)

Detailed tables are at the end of each page; the headlines:

- **Effect rows with duplicate labels, `total`/`div`/`st<h>` built in, and `run` by rank-2 polymorphism** → [effects](effects.md#17-ideas-to-take-options)
- **Operation kinds that price control flow (`fun` vs `ctl` vs `final ctl`), and `linear effect` to remove the monadic translation** → [effects](effects.md#operation-kinds-and-what-each-costs)
- **Evidence passing as a portable compilation scheme for handlers (C, Wasm, JS)** → [runtime](runtime.md#ideas-to-take-options)
- **Perceus + drop-guided reuse + `fip` checks, and constructor contexts** → [memory](memory.md#19-takeaways-as-options)
- **Implicit parameters + qualified names instead of type classes** → [type-system](type-system.md#13-ideas-to-take-options)
- **Calculated optimisations (TRMC) and mechanised equivalence of functional and imperative algorithms** → [verification](verification.md#9-ideas-to-take-options)

## What to leave, or do differently (options)

- **Multi-shot `ctl` as the default**: resources wrapped with `finally` are closed once per strand, and the book has no static answer → [effects](effects.md#18-ideas-to-leave-or-to-handle-differently-options)
- **Invisible uniqueness**: one extra reference silently copies a structure; `fip` is a warning and says nothing about callers → [memory](memory.md#17-what-it-costs-the-programmer)
- **No dependent, refinement, literal or structural types; no reflection; no metaprogramming** → [type-system](type-system.md#14-ideas-to-leave-options), [metaprogramming](metaprogramming.md#10-ideas-to-leave-options)
- **Weak termination checking**, so `div` appears in ordinary code → [type-system](type-system.md#8-divergence-in-the-types)
- **No packages, no serialisation of values or closures** → [tooling](tooling.md#packages), [runtime](runtime.md#serialization-of-values-and-closures)

## Questions it raises

1. **[Open question 11](../../design.md#open-question-11-continuations).** Koka makes multi-shot continuations cheap by representing them as reference-counted closure chains, at the price of making every resource wrapper re-entrant. For infrastructure code, is one-shot-by-default with an explicit multi-shot kind the better trade? Koka already has the pieces (`linear effect`, `raw ctl`).
2. **[§12 Memory model](../../design.md#12-memory-model) and [open question 21](../../design.md#open-question-21-linearity).** FP² names the two embeddings of in-place code: "a static approach based on uniqueness typing, or a dynamic approach based on precise reference counting". Koka chose dynamic. A language with a prover could prove uniqueness where it matters and fall back to RC elsewhere; would `fip` become a verdict instead of a warning?
3. **[§7.4 Dispatch](../../design.md#74-dispatch).** Canonical evidence vectors give constant-time handler lookup without monomorphisation whenever rows are closed. Is that the right default for Layers?
4. **[§14 Compilation and interop](../../design.md#14-compilation-and-interop).** Koka's JS backend keeps semantics but loses reuse. Is that acceptable for Workers and browsers, or does the JS target need its own uniqueness mechanism?
5. **[Open question 3](../../design.md#open-question-3-non-termination).** `div` as an effect is Koka's answer; its weakness is the checker, not the idea.
6. **[§11.2 IAM from effect rows](../../design.md#112-iam-from-effect-rows).** Koka's built-in I/O effects are coarse labels (`net`, `fsys`). Scoped and named effects (`file<s>`, `ev<h>`) show how a label can be indexed by a resource instance, which is the shape least-privilege IAM needs.

## Pages

- [assessment.md](assessment.md) — this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md) — effect-annotated arrows, ADTs, `value` types, numbers, higher-rank inference, kinds, qualified names and implicit parameters, named/optional parameters, divergence, absence of dependent/literal/union types, soundness holes
- [effects.md](effects.md) — rows and row polymorphism, built-in effects, `val`/`fun`/`ctl`/`final ctl`/`raw ctl`, handlers and `with`, resumption rules, masking and override, named/scoped/umbrella handlers, `var`/`ref`/`run`, exceptions, `finally`/`initially`, `std/async`, tasks, evidence passing, performance, error messages, limits
- [runtime.md](runtime.md) — compiler pipeline and Core, specialisation, evaluation strategy and laziness, targets and their status, `kklib`, FFI, serialisation, REPL and playground
- [memory.md](memory.md) — Perceus in detail: header and count encoding, dup/drop insertion, drop specialisation, reuse tokens, borrowing, frame-limited reuse, TRMC and constructor contexts, `fip`/`fbip`, closures, cycles, resources, multi-shot resumptions, threads, other targets, performance, six Rosetta tasks
- [verification.md](verification.md) — totality and `div`, effect types as specifications, `fip` checks, the Coq/Iris BST proofs, paper proofs, calculated optimisations, the test suite
- [tooling.md](tooling.md) — compiler as build tool, no packages, language server, playground, REPL, profiling, stability policy

No extra page: Koka's unique material (Perceus, FBIP, evidence passing) fits the standard pages.

## Sources

All read 2026-12-20.

- Koka repository, shallow clone of `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2` (2026-12-19): <https://github.com/koka-lang/koka>. Read in full: `readme.md`; book sources `doc/spec/why.kk.md`, `tour.kk.md`, `spec.kk.md`, `getstarted.kk.md`, `news.mdk`; `support/vscode/koka.language-koka/whatsnew.md` and `README.md`; samples `samples/learn/*.kk`, `samples/handlers/**/*.kk`, `samples/async/basic.kk`; stdlib `lib/std/core/types.kk`, `hnd.kk`, `exn.kk`, `undiv.kk`, `lib/std/async/async.kk`, `lib/std/os/task.kk`. Read in part: `lib/std/core.kk`, `list.kk`, `vector.kk`, `int.kk`, `debug.kk`, `unsafe.kk`, `lib/std/async/interleave.kk`, `channel.kk`; `kklib/include/kklib.h`, `kklib/src/refcount.c`, `ref.c`, `lib/std/core/inline/hnd.c`, `hnd.js`, `types-cctx.*`; compiler `src/Compile/Options.hs`, `CodeGen.hs`, `Optimize.hs`, `TypeCheck.hs`, `src/Backend/C/FromCore.hs`, `Parc.hs`, `src/Core/CheckFBIP.hs`, `Core.hs`, `Monadic.hs`, `Divergent.hs`, `src/Kind/Infer.hs`, `src/Common/Syntax.hs`, `src/Main/langserver/.../CodeAction.hs`; tests `test/parc`, `test/algeff/wrong`, `test/type/wrong`, `test/overload`, `test/finally`, `test/readme.md`; `web/playground/PLAYGROUND.md`
- Koka book (rendered): <https://koka-lang.github.io/koka/doc/book.html> (table of contents and news checked; content matches the repository sources except the news version number)
- GitHub releases: <https://github.com/koka-lang/koka/releases>
- Papers (full text; the four effect papers and four of the memory papers were read by research assistants from text extractions, returning verbatim quotes with page numbers; Perceus, FP² and Generalized Evidence Passing were read directly):
  - Leijen, *Koka: Programming with Row Polymorphic Effect Types*, MSFP 2014: <https://arxiv.org/abs/1406.2061>
  - Leijen, *Type Directed Compilation of Row-Typed Algebraic Effects*, POPL 2017: <https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/algeff.pdf>
  - Xie, Brachthäuser, Hillerström, Schuster, Leijen, *Effect Handlers, Evidently*, ICFP 2020: <https://www.microsoft.com/en-us/research/uploads/prod/2020/07/evidently-with-proofs-5f0b7d860b387.pdf>
  - Xie, Leijen, *Generalized Evidence Passing for Effect Handlers*, ICFP 2021: <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/08/genev-icfp21.pdf>
  - Reinking, Xie, de Moura, Leijen, *Perceus: Garbage Free Reference Counting with Reuse*, PLDI 2021 (TR v4): <https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf>
  - Lorenzen, Leijen, *Reference Counting with Frame Limited Reuse*, ICFP 2022 (TR): <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/11/flreuse-tr.pdf>
  - Xie, Cong, Ikemori, Leijen, *First-Class Names for Effect Handlers*, OOPSLA 2022 (the extended version of "First-class Named Effect Handlers"): <https://xnning.github.io/papers/oopsla22namedh.pdf>
  - Leijen, Lorenzen, *Tail Recursion Modulo Context: An Equational Approach*, POPL 2023: <https://www.microsoft.com/en-us/research/wp-content/uploads/2023/07/trmc-popl23.pdf>
  - Lorenzen, Leijen, Swierstra, *FP²: Fully in-Place Functional Programming*, ICFP 2023 (TR): <https://www.microsoft.com/en-us/research/uploads/prod/2023/05/fbip.pdf>
  - Lorenzen, Leijen, Swierstra, Lindley, *The Functional Essence of Imperative Binary Search Trees*, PLDI 2024: <https://www.microsoft.com/en-us/research/uploads/prodnew/2024/05/fiptree-full.pdf>
  - Lorenzen, Leijen, Swierstra, Lindley, *First-order Laziness*, ICFP 2025: <https://antonlorenzen.de/papers/lazycons.pdf>
  - Leijen, Whiting, *Syntactic Implicit Parameters with Static Overloading*, MSR-TR-2025-56 v5 (2026): <https://www.microsoft.com/en-us/research/wp-content/uploads/2025/11/implicits-tr-v5.pdf>
- Not read: Leijen, *Structured Asynchrony with Algebraic Effects* (MSR-TR-2017-21); the PLDI 2025 type-inference papers; the HMF paper; the JFP 2025 extended TRMC; the Collège de France talk; the ICFP 2021 tutorial video.
