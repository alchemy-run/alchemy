# Effekt: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A strict, statically typed research language built around **lexical effect handlers**: handlers are bound by scope, not by the call stack, and every handler becomes a **capability** passed to the code that uses it. Functions are second-class by default; first-class functions are **boxed** and carry a **capture set** in their type. Compiles to JavaScript (default), LLVM (native), and Chez Scheme |
| Who | Effects research group at the University of Tübingen, led by Jonathan Immanuel Brachthäuser; core authors on the papers include Philipp Schuster, Klaus Ostermann, Marius Müller, Serkan Muhcu, Jiří Beneš, Matthew Lutze, David Voigt, Marcial Gaißert; with Edward Lee (Waterloo) and Aleksander Boruch-Gruszecki (EPFL) on System C |
| Version read | Compiler `main` at `7a76a63` (2026-12-17); latest release **v0.89.0** (2026-12-14); read 2026-12-20 |
| License | MIT; compiler in Scala 3 (runs on the JVM, also built with Scala.js for the browser) |
| Status | "Since Effekt is a research language, everything is subject to change" (tour); weekly 0.x releases |
| Related | [Koka](../koka/overview.md) (the row-typed alternative), [Scala 3](../scala3/effects.md) (capture checking, shared authors and ideas), [design](../../design.md), [concepts](../../concepts.md), [memory-concepts](../../memory-concepts.md) |

Effekt is the main alternative to Koka's design for typed effect handlers. Koka puts an inferred **effect row** (a list of effects, with a polymorphic tail) on every function type, and handlers are found dynamically. Effekt reads an effect type as *the capabilities the caller must provide*, binds handlers lexically, and gets effect polymorphism without any effect variables by making functions second-class: a block passed as an argument may use whatever its caller has in scope, and nothing about it shows in the callee's signature. When a function must escape (be returned or stored), `box` turns it into a value whose type lists the capabilities it captured, and the type checker refuses to let a capability outlive its handler. The same mechanism scopes mutable variables to **regions**. The native backend implements continuations with segmented, reference-counted stacks and stable prompts: constant-time capture and resume when resumed once, copying when resumed again.

Snippets on these pages are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for these pages and not compiled. Effekt was not installed or run.

## Current status (2026-12-20)

| Area | State | Source |
| --- | --- | --- |
| Releases | v0.89.0 (2026-12-14). 2026 so far: name-based implicit parameters (v0.68.0), easy C externs and managed `C::Obj` (v0.71.0, v0.74.0), monomorphization (v0.77.0), community build in CI (v0.81.0), lambda-set specialization and multi-arity returns (v0.83.0), small stack allocator and LLVM calling-convention work (v0.84.0), generational I/O handles and in-place string append (v0.85.0), overloading and capabilities resolved by one mechanism (v0.87.0) | GitHub releases |
| Backends | `js` (default), `js-web`, `llvm`, `chez-cps`, `chez-monadic`, `chez-callcc`. MLton removed after v0.3.0. No Wasm | `Backend.scala` |
| Recent papers | *Multiple Resumptions and Local Mutable State, Directly* (ICFP 2025, the LLVM backend); *Dynamic Wind for Effect Handlers*, *The Simple Essence of Monomorphization*, *The Simple Essence of Overloading*, *Tracing JIT Compilation for Effects and Handlers* (all OOPSLA 2025) | website "Research Papers" |
| Concurrency | Single-threaded cooperative tasks (`spawn`, `promise`); libuv on LLVM, event loop on JS | stdlib `io` |
| Packages | None; a Nix-based community build of 22 projects | `flake.nix` |
| Soundness | System C mechanized in Coq; open effect-safety bug [#1176](https://github.com/effekt-lang/effekt/issues/1176) (bidirectional/higher-order resumptions) | [verification](verification.md) |
| Finalization | No `finally`; dynamic wind (OOPSLA 2025) not merged into `main` | [effects §15](effects.md#15-resources-and-finalization) |

## History

| Year | Milestone |
| --- | --- |
| 2017 | *Effekt: Extensible Algebraic Effects in Scala* (Scala Symposium): a Scala library with capability passing over a multi-prompt delimited-control monad |
| 2018 | Java Effekt (*Effect Handlers for the Masses*, OOPSLA) |
| 2020 | JFP paper on the Scala library (effect rows as intersections of path-dependent effect members). Standalone language: *Effects as Capabilities* (OOPSLA) defines it by translation to System Ξ; *Compiling Effect Handlers in Capability-Passing Style* (ICFP) compiles to iterated CPS. v0.1.x releases |
| 2022 | *Effects, Capabilities, and Boxes* (OOPSLA): System C restores first-class functions with boxes and capture sets; built-in effects become resources (`io`). *A Typed CPS Translation for Lexical Effect Handlers* (PLDI); *Region-based Resource Management … in CPS* (ESOP). v0.2.0 |
| 2023 | *From Capabilities to Regions* (OOPSLA): lift inference to regions and iterated CPS, compiled by MLton |
| 2024 | v0.4.0 (October) drops the lift-inference/MLton pipeline; weekly releases begin |
| 2025 | LLVM backend paper (ICFP); four OOPSLA papers; language server, holes, visibility modifiers, Chez CPS backend, concurrency primitives, removal of value subtyping (v0.56.0) |
| 2026 | Implicits, C FFI, monomorphization, community build, diagnostics work; v0.58.0–v0.89.0 |

## One representative program

A generator, two handlers stacked with `with`, a multi-shot search, and a box whose capture set the checker enforces. **(real, tour "Effects and handlers" and "Captures"; docs "Effect Handlers"; the comments are ours)**

```effekt
interface Yield[A] {
  def yield(x: A): Unit
}

def fib(): Unit / { Yield[Int] } = {
  def inner(a: Int, b: Int): Unit = {
    do yield(a)
    inner(b, a + b)
  }
  inner(0, 1)
}

def evenFibs(limit: Int): List[Int] = {
  with collect(limit)                       // handles Yield by collecting `limit` values, then stops resuming
  with filter { x => x.mod(2) == 0 }        // handles Yield by re-yielding only even values
  fib()
}

def handledTriple(n: Int, s: Int): List[Solution] / {} =
  try {
    try {
      [ triple(n, s) ]
    } with fail { () => [] }
  } with flip { () => resume(true).append(resume(false)) }   // multi-shot

def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = <>
// parallel(box { () => println("Hello, ") }, box { () => println("world!") })
//   rejected: both boxes capture {io}, the parameters require {}
```

## Core ideas

### 1. Effect types are requirements, handlers are lexical

`div(a, b): Double / { Exception }` reads "requires an `Exception` capability from its context". The handler that serves it is the one in scope where the code was written, so a higher-order function's internal handler can never intercept its argument's operations. → [effects §5](effects.md#5-lexical-versus-dynamic-handler-binding)

### 2. Capability-passing style

The compiler rewrites every handler into a capability binder and every `do op()` into a method call on that capability; handlers and objects are the same thing, and two instances of one effect are just two names. → [effects §6](effects.md#6-capability-passing-style)

### 3. Contextual effect polymorphism through second-class blocks

`def map[A, B](xs: List[A]) { f: A => B }: List[B]` is effect-polymorphic with no effect variable: blocks cannot escape, so whatever `f` uses is handled at the caller. → [effects §7](effects.md#7-contextual-effect-polymorphism-no-effect-variables)

### 4. Boxes and capture sets

`box b : σ at C` makes a block first-class and records the capabilities `C` it closes over; `unbox` is allowed only where `C` is in scope. This is type-based escape analysis, mechanized as System C. → [effects §9](effects.md#9-boxes-and-capture-sets)

### 5. No built-in effects, only resources

Console, global heap and async are resources (`io`, `global`, `async`) that appear in capture sets but never in effect sets and cannot be handled. → [effects §10](effects.md#10-built-in-resources-io-async-global)

### 6. Regions for local state

`var x in r` lives in region `r`'s stack frames, backtracks under multi-shot resumption, and becomes visible in a type only when a closure over it escapes. → [effects §13](effects.md#13-local-state-var-regions-ref)

### 7. Stacks with stable prompts on native code

Continuations are reference-counted stack segments: O(1) one-shot capture and resume, copy only when a resumption is shared, `var`s addressed relative to their prompt so copies stay correct. → [memory §10](memory.md#10-effects-continuations-and-async)

## What to take (options)

- **Lexical handlers by capability passing** as the semantics of Layers and services: a Layer is a handler instance, provided by scope, with no run-time lookup → [effects §22](effects.md#22-ideas-to-take-options)
- **Capture sets as the statement of what a first-class closure may touch**, which is the shape of the checks "a shipped closure captures no live handler" and "IAM from what a closure holds" need → [effects §11](effects.md#11-effect-sets-as-least-privilege-and-their-limit)
- **Second-class by default** to keep higher-order signatures free of effect variables → [type-system §14](type-system.md#14-ideas-to-take-options)
- **Segmented stacks + stable prompts + copy-on-shared resumption** for a native target with multi-shot handlers and no GC → [memory §19](memory.md#19-takeaways-as-options)
- **Templates as effects** (`write`/`splice[A]`) for typed embedded languages → [metaprogramming](metaprogramming.md#string-interpolation-as-effects)
- **Mechanize the core calculus** (System C in Coq) → [verification](verification.md#the-coq-mechanization)

## What to leave, or do differently (options)

- **Unrestricted multi-shot** with no control-flow linearity: resources captured by a continuation are silently duplicated → [effects §23](effects.md#23-ideas-to-leave-or-to-handle-differently-options)
- **No finalization** in the shipped language → [effects §15](effects.md#15-resources-and-finalization)
- **Coarse built-in resources** (`io` covers all I/O), too coarse for least-privilege policies → [effects §11](effects.md#11-effect-sets-as-least-privilege-and-their-limit)
- **No dependent, refinement, literal, union or structural types; no metaprogramming or reflection** → [type-system](type-system.md#15-ideas-to-leave-options), [metaprogramming](metaprogramming.md#scorecard-against-the-six-goals)
- **Backend-dependent `Int`**, reference-count cycles leaking on LLVM, single-threaded runtime, no serialization → [runtime](runtime.md#ideas-to-leave-options)

## Questions it raises

1. **[§7 Effects, errors, handlers, Layers](../../design.md#7-effects-errors-handlers-layers).** Rows (Koka) or capabilities (Effekt)? Tang and Lindley (2025) encode both in one modal calculus; is a hybrid (rows for what a function does, capabilities for which instance serves it) the right base for Layers?
2. **[§11.2 IAM from effect rows](../../design.md#112-iam-from-effect-rows).** Effekt computes, with no annotation, the set of capabilities a boxed closure holds. If capabilities are indexed by resource, is that set the closure's least-privilege policy?
3. **[§8.2 Closure serialization](../../design.md#82-closure-serialization).** `spawn`'s `at {io, async, global}` is a precedent for "this closure may cross a boundary": the boundary is checked by capture set. Does a deploy-time stage boundary work the same way?
4. **[Open question 11](../../design.md#open-question-11-continuations) and [open question 21](../../design.md#open-question-21-linearity).** Effekt shows multi-shot can be cheap on native code, and also that multi-shot without control-flow linearity duplicates resources. One-shot by default plus an explicit multi-shot kind?
5. **Dependent types vs second-class functions.** A dependently typed language needs functions as ordinary terms in types and proofs. Can blocks be second-class operationally but first-class in the logic?

## Pages

- [assessment.md](assessment.md): this page; the code-first tour is [overview.md](overview.md)
- [effects.md](effects.md): interfaces and `do`, handlers, resumptions, lexical vs dynamic binding, capability passing, contextual polymorphism, blocks vs values, boxes and capture sets, resources, bidirectional effects, `var`/regions/`ref`, errors, finalization, async, linearity, compilation history, performance, comparison with Koka and Scala 3, known holes
- [type-system.md](type-system.md): built-in types, backend-dependent numbers, ADTs and existentials, absence of unions/literals, value vs block types, higher-rank, overloading and name-based implicits, effect and capture sets, the "limited term dependency", subtyping, inference, soundness
- [metaprogramming.md](metaprogramming.md): string interpolation as effects, derived `show` and `repr`, `?sourcePosition`/`?callId`, holes, extern templates, scorecard
- [runtime.md](runtime.md): pipeline and IRs (Core, CPS, Machine), backends and their status, evaluation, JS and LLVM runtimes, FFI, serialization (none), performance
- [verification.md](verification.md): System C in Coq, paper proofs of the compilation strategies, trust in the implementation, testing
- [tooling.md](tooling.md): `effekt` command, npm/Nix, community build, language server, holes, playground, stability
- [memory.md](memory.md): host GC on JS/Chez, precise RC on LLVM, segmented stacks and prompts, `var`/regions/`ref`, closures, cycles, resources, multi-shot copying, six Rosetta tasks

No extra page: Effekt's distinctive material (capabilities, boxes, regions) fits on the effects page.

## Sources

All read 2026-12-20.

- Compiler repository, shallow clone at `7a76a63c9ad6d9ec516271c32644aa0a26d5207f` (2026-12-17): <https://github.com/effekt-lang/effekt> (tour sources, stdlib, runtimes, compiler sources and tests; listed per page).
- Website repository at `f2aae13` (2026-12-15): <https://github.com/effekt-lang/effekt-website>; site <https://effekt-lang.org> (tour, docs, examples, publications, evolution, blog post 2026-04-20 "Effectful Recursion Schemes").
- GitHub releases v0.1.13–v0.89.0: <https://github.com/effekt-lang/effekt/releases> (all 2025–2026 release bodies read).
- Papers read in full: *Effects, Capabilities, and Boxes* (OOPSLA 2022; PDF from <https://github.com/se-tuebingen/oopsla-2022-artifact>); *Soundly Handling Linearity* (POPL 2024, arXiv 2307.09383); *Rows and Capabilities as Modal Effects* (Tang, Lindley; draft 2025, arXiv 2507.10301); *Effekt: Capability-passing style … in Scala* (JFP 2020), §1–2.
- Papers known from abstracts and the website's evolution page only (ACM, Springer and the Tübingen web servers were not reachable from this machine): OOPSLA 2020, ICFP 2020, PLDI 2022, ESOP 2022 (title only), OOPSLA 2023, ICFP 2025, OOPSLA 2025 ×4; Lexa papers OOPSLA 2024 and PLDI 2026 for comparison.
- Artifacts: <https://github.com/se-tuebingen/oopsla-2025-artifact-finalizers>, <https://github.com/ps-tuebingen/oopsla-2023-liftinference-artifact>, <https://github.com/effekt-lang/effekt-plots>.
- Issue tracker: [#1176](https://github.com/effekt-lang/effekt/issues/1176), #50, #362, #365.
