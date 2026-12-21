# Flix: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

Flix is a functional-first language on the Java Virtual Machine (JVM) whose type system tracks effects as **set formulas** (union, intersection, complement) and infers them completely, with Hindley–Milner type inference extended by Boolean unification. On top of that core it has algebraic effects with handlers, scoped mutable memory in lexical regions, purity reflection, associated effects on traits, first-class Datalog programs as typed values, and an unusually explicit list of design values and principles. It is the clearest working example of three ideas a new language could take: effect signatures as a security boundary for dependencies, library "middleware" handlers that behave like Layers, and an embedded, statically checked logic language. It is also a clear example of what it leaves out: no dependent types, no macros, no reflection, one target (the JVM), and regions that scope mutation without managing memory.

Pages: [type-system](type-system.md), [effects](effects.md), [datalog](datalog.md), [metaprogramming](metaprogramming.md), [runtime](runtime.md), [verification](verification.md), [tooling](tooling.md), [memory](memory.md).

| | |
| --- | --- |
| What | A functional, imperative and logic language: Hindley–Milner types, traits (type classes) with higher kinds, associated types and associated effects, extensible records, a set-based effect system with handlers, regions, first-class Datalog |
| Version read | Flix 0.82.2, released 2026-12-19 (GitHub release `v0.82.2`); compiler source at `master` commit `872d75c` (2026-12-20); the book "Programming Flix" at `flix/book` `HEAD` the same day |
| Who | Magnus Madsen (Aarhus University) leads; contributors from Aarhus, Waterloo (Ondřej Lhoták), Tübingen (Brachthäuser, Schuster) and Copenhagen; "more than 50 people have contributed" (`docs/DIDYOUKNOW.md`) |
| Funding (as stated) | Independent Research Fund Denmark, Amazon Research, DIREC, the Stibo Foundation, the Concordium Foundation (`docs/DIDYOUKNOW.md`) |
| License | Apache 2.0 (`LICENSE.md`) |
| Implementation | Compiler in Scala (built with Mill), standard library in Flix; requires Java 21+ |
| Targets | JVM bytecode only. The FAQ: "Does Flix compile to LLVM? No and we don't have any plans to target LLVM." WebAssembly: "Not yet." |
| Stability | Pre-1.0 (`0.x`); the book says minor releases "may change the language". The book has a "For LLMs" page listing syntax that changed since the papers |

## History and current status (verified 2026-12-20)

Flix began as a Datalog dialect with lattice semantics (PLDI 2016), became a general functional language that "swallowed the logic programming language by allowing Datalog constraints as first-class values" (OOPSLA 2020), then gained a Boolean effect system (OOPSLA 2020), type classes and higher kinds, regions (about 2022), algebraic effects and handlers (0.53, November 2024), associated types and effects (0.46–0.47, 2024), a set-based effect language with exclusion (ICFP 2023), and a package manager with security contexts (0.66, November 2025) and effect locks (2026). Source: the Onward! 2022 principles paper §2.4 and `docs/CHANGELOG.md`.

Releases in the last quarter of 2026 show the pace. The changelog entries below are quoted from `docs/CHANGELOG.md`; dates from the GitHub releases API.

| Version | Date | Language change |
| --- | --- | --- |
| 0.77.0 | 2026-09-28 | "Added experimental support for polymorphic effects" (`eff Emit[t]`) |
| 0.78.0 | 2026-10-12 | "Reworked the package management system" (mounts, lock files) |
| 0.80.0 | 2026-11-15 | "Added sub-effecting for lambdas and local defs" |
| 0.82.0 | 2026-12-17 | "Added the `Read[r]` and `Write[r]` effects to track heap access. A region is no longer an effect" |
| 0.82.2 | 2026-12-19 | "Minor bug fixes" |

The compiler is large and tested: "more than 80,000 lines of code", "more than 13,500 manually written unit tests", "more than 6,000 pull requests have been merged" (`docs/DIDYOUKNOW.md`; these counts are self-reported and may be stale). The repository has about 2,800 GitHub stars (API, 2026-12-20).

## One representative program

Effects declared as interfaces, a pure core written against them, handlers installed once near `main`. **(real, book `effect-oriented-programming.md`, abridged)**

```flix
eff Guess {
    def readGuess(): Result[String, String]
}

eff Terminal {
    def println(s: String): Unit
}

def readAndParseGuess(): Result[String, Int32] \ Guess =
    forM(g <- Guess.readGuess();
         n <- Int32.parse(10, g)
    ) yield n

def gameLoop(secret: Int32): Unit \ { Guess, Terminal } = {
    Terminal.println("Enter a guess:");
    match readAndParseGuess() {
        case Result.Ok(g) =>
            if (secret == g) Terminal.println("Correct!")
            else { Terminal.println("Incorrect!"); gameLoop(secret) }
        case Result.Err(_) =>
            Terminal.println("Not a number? Goodbye.")
    }
}

def main(): Unit \ IO =
    run {
        gameLoop(42)
    } with handler Guess {
        def readGuess(_, resume) = resume(Result.Ok("42"))
    } with handler Terminal {
        def println(s, resume) = { println(s); resume() }
    }
```

`\ { Guess, Terminal }` is the effect set of `gameLoop`, inferred and checked. After both handlers, `main` keeps only `IO` (from the `println` inside the handler).

## Core ideas

### 1. Effects are Boolean formulas over a set of effect names

`ef1 + ef2` (union), `ef1 & ef2` (intersection), `~ef` (complement), `ef - IO` (difference). Two effect types are equal when the formulas are equivalent, and inference finds most general unifiers by Boolean unification. → [effects](effects.md#2-effects-are-set-formulas)

```flix
def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2) = x -> g(f(x))
def onClick(listener: KeyEvent -> Unit \ (ef - Block), ...): ...
```

**(real, book `effect-polymorphism.md`)**

### 2. Three kinds of effects

Primitive effects (`IO`, `NonDet`, `Chan`) cannot be handled; algebraic effects (`eff Ask { ... }`) are handled with `run … with handler`; heap effects `Read[r]`/`Write[r]` disappear when their region's scope ends. → [effects](effects.md#3-three-kinds-of-effects)

### 3. Library effects with middleware handlers

The standard library models the file system, HTTP, clock, environment, processes and logging as effects with default handlers, plus stackable "middleware" handlers such as `withChroot`, `withAllowList`, `withReadOnly`, `withRetry`, `withCircuitBreaker`. A middleware handler intercepts an effect and re-raises it, which is the same shape as a Layer that wraps a service. → [effects](effects.md#8-library-effects-and-middleware-handlers)

### 4. Effects as a supply-chain boundary

Each dependency builds in a security context (`paranoid`, `plain`, `unrestricted`) that forbids Java interop, unchecked casts and, in `paranoid`, even `IO`. In `plain` or `paranoid`, "a package … can only do what its types and effects say it does"; `eff-lock`/`eff-check` record and diff every dependency's public effect signatures. → [effects](effects.md#11-effects-as-a-security-boundary-for-dependencies), [tooling](tooling.md#packages-security-contexts-and-effect-locks)

### 5. Regions: local mutation inside pure functions

`region rc { ... }` creates a scope; arrays, references and structs allocated `@ rc` cannot escape it, and once the scope ends their `Read[rc]`/`Write[rc]` effects vanish, so a function that sorts in place can still be pure. Regions do not free memory; the JVM's garbage collector does. → [effects](effects.md#9-regions-and-heap-effects), [memory](memory.md)

### 6. Purity reflection

A higher-order function can ask whether its argument is pure and pick a parallel or lazy implementation; the compiler resolves the question during monomorphization, so no run-time check remains. → [effects](effects.md#10-purity-reflection), [metaprogramming](metaprogramming.md#purity-reflection-a-compile-time-type-case-on-effects)

### 7. Datalog programs are values

`#{ Path(x, z) :- Path(x, y), Edge(y, z). }` is an expression with a row type `#{ Edge(Int32, Int32), Path(Int32, Int32) | r }`; programs compose, are solved with `query`/`solve`, and the compiler checks types, range restriction and stratified negation. → [datalog](datalog.md)

### 8. Principles as a written contract

The Onward! 2022 paper lists six values ("Simple is not easy", "Principle of least surprise", "Functional-first", "One language", "Productivity over performance", "Correctness over performance") and 41 principles, plus two abandoned ones. Quoted in full below.

## The design values and principles, quoted

The paper (Madsen, Onward! 2022) defines a **value** as "a property of a programming language that its designers consider to be important" and a **principle** as "a design guideline … actionable and decidable". Its values, verbatim headlines:

| # | Value | Rationale in one line (paraphrase) |
| --- | --- | --- |
| 1 | Simple is Not Easy | Prefer getting things right over making them easy (Hickey) |
| 2 | Principle of Least Surprise | "When no reasonable default is apparent, there should not be a default" |
| 3 | Functional-First | Conflicts between paradigms are resolved for the functional side |
| 4 | One Language | "Flix does not have feature flags, compiler plugins, or any other means of changing the language" |
| 5 | Productivity Over Performance | Development time is more expensive than hardware |
| 6 | Correctness Over Performance | E.g. full tail call elimination via trampolines, at a cost |

Its principles, by section (names verbatim):

| Section | Principles |
| --- | --- |
| Syntax | 1 Syntax vs. Semantics · 2 Expression-based Syntax · 3 Keyword-based Syntax · 4 Mirrored Term and Type Syntax |
| Static semantics | 5 Separate Pure and Impure Code · 6 Separate Pure and Impure Data · 7 Complete Local Type Inference · 8 Whole-Program Compilation · 9 Single Entry Point · 10 Minimize Declarations · 11 Private by Default · 12 Timeless Design |
| Correctness and safety | 13 No Warnings, Only Errors · 14 No Global State · 15 Share Memory by Communicating · 16 Concurrency vs. Parallelism · 17 Bugs are Not Recoverable · 18 No Useless Expressions · 19 No Unused Variables · 20 No Variable Shadowing · 21 No Unused Declarations · 22 No Implicit Coercions · 23 Declaration Monotonicity · 24 No Null · 25 No Unprincipled Overloading |
| Compiler messages | 26 The 80/20 Rule · 27 Compiler Message Structure · 28 Straight to the Point · 29 Style and Tone · 30 Split Compiler Messages · 31 Relate to Other Languages |
| Standard library | 32 Minimal Prelude · 33 Layered Abstractions · 34 No Dangerous Functions · 35 Subject-Last · 36 Non-Commutative Functions · 37 Symbolic Operators Must Have Names · 38 Destructive Operations are Marked · 39 Mirrored Names of Destructive and non-Destructive Operations |
| Miscellaneous | 40 Annotation vs. Modifiers · 41 Annotations are Built-in |
| Abandoned | No Blessed Library ("it simply became 'too convenient' for the compiler to know about the standard library") · Uniform Function Call Syntax (ambiguous with records; conflicts with subject-last) |

Some principles no longer match the 2026 language, which is itself informative:

| Principle (as published) | 2026 state |
| --- | --- |
| 38 "every destructive operation is suffixed with `!`" (`Array.sort!`) | Dropped: `Array.sort`, `Array.transform` have no `!` (`main/src/library/Array.flix`); the website still lists the rule |
| Website: "Flix does not support labelled function arguments" | Records-as-named-arguments exist: `translate(src = English, dst = French, …)` (book `records.md`) |
| Website: "Flix does not support reflection" | `Reflect.reflectType`/`reflectValue`/`reflectEff` exist, all resolved or limited to erased JVM representations ([metaprogramming](metaprogramming.md#runtime-reflection)) |
| 2020 effect paper: "we do not permit sub-effecting" | Abstraction-site sub-effecting since 0.80 (OOPSLA 2025 paper) |
| 2022 paper: effects track reads and writes "but [do] not distinguish between them" | `Read[r]` and `Write[r]` since 0.82 (2026-12-17) |

## What to take (options)

| Idea | Why it is relevant | Cost |
| --- | --- | --- |
| Effect types as Boolean/set formulas with complete inference | Exclusion (`ef - Net`), upper bounds and disjointness are expressible; no row variables in user code | Unification is NP-hard in general; types can display as odd formulas; principal types only modulo Boolean equivalence |
| Abstraction-site sub-effecting | Removes every effect upcast from Flix's stdlib (47 casts, OOPSLA 2025) without hurting inference | Top-level functions still cannot over-declare effects |
| Library effects plus stackable middleware handlers | The same shape as effect-ts Layers, with the effect set in the type; `withChroot`/`withAllowList` are capability narrowing | Handler order matters and is only documented, not typed |
| Security contexts + effect lock files | A concrete design for "IAM from effect types" at the package boundary | Holds only for code that cannot reach the host (no Java interop, no unchecked casts) |
| Regions with `Read[r]`/`Write[r]` | Local mutation without losing purity; a precise read/write split | Scoping only; does not free memory; spawned threads may touch only `Global` |
| Purity reflection resolved by monomorphization | Parallel/lazy implementations chosen statically by effect | Needs whole-program compilation |
| First-class Datalog with row types and static stratification | A typed, composable query and policy sublanguage | A second evaluator in the runtime; solver 8x–13x slower than Soufflé's interpreter (OOPSLA 2025) |
| Written values and principles | Decisions get a rationale and become reviewable | Principles drift; the published list already lags the language |

## What to leave (options)

| Flix choice | Trade-off for the language described in the brief |
| --- | --- |
| JVM as the only target, "no plans to target LLVM" | The native/no-GC and JavaScript requirements are both unmet; effects and tail calls are paid for with trampolines and heap frames |
| No dependent or refinement types (type-level Booleans are "experimental, do not use in production") | No proofs, no indexed types; refinement types are listed as "in progress" on the website |
| No macros, no user annotations, no compile-time execution | DSLs require compiler changes (Datalog is built in) |
| Whole-program compilation from source | Enables monomorphization and purity reflection; rules out separate compilation and binary packages |
| `IO` as a catch-all primitive effect | Any Java call is `IO`; `unsafe IO { … }` can erase it, which "breaks the type and effect system" if misused |
| Division by zero returns zero | A verification-oriented language would rather make it a proof obligation or an effect |

## Questions it raises

1. **Can the effect lock be the deploy-time IAM diff?** Flix hashes each dependency's public type-and-effect signature and refuses silently widened effects. A deploy gate could hash each runtime closure's effect set and refuse widened permissions the same way.
2. **Set formulas or rows?** Flix shows complement and difference are usable and inferable; Koka shows rows with duplicate labels support handler masking ([Koka effects](../koka/effects.md)). Which algebra fits Layers (which add and remove services) and IAM (which needs exclusion and upper bounds)?
3. **Middleware handlers vs Layers.** Flix's `withRetry`/`withChroot` are handlers that re-raise the same effect. Is that enough to model effect-ts Layers (construction, scoping, sharing), or do Layers need a separate resource lifetime, which Flix lacks (no `finally`)?
4. **Regions that also free.** Flix's regions are a typing discipline over a GC. Could the same `region rc { }` syntax and `Read[r]`/`Write[r]` effects drive real region deallocation on a native target, and what happens to closures and continuations that capture region values?
5. **Datalog as the policy language.** IAM policies are monotone rules over relations; Flix shows a typed, row-polymorphic embedding with static stratification. Is that the right core for policy inference and checking, or should policies be SMT formulas?
6. **Purity reflection, generalized.** Flix reflects only "pure vs impure". Reflecting the full effect set at compile time would let a library choose an implementation per capability; is that sound with handlers?

## Pages

- [type-system.md](type-system.md): primitives, ADTs, records and row polymorphism, traits, higher kinds, associated types, type-level Booleans, restrictable variants, no null, no subtyping, soundness claims
- [effects.md](effects.md): set-formula effects, primitive/algebraic/heap effects, handlers and resumptions, polymorphic effects, default handlers, exclusion, sub-effecting, associated effects, library effects and middleware, regions, purity reflection, security contexts, concurrency, errors
- [datalog.md](datalog.md): first-class constraints, row types, `inject`/`query`/`solve`, rho abstraction, stratification, lattices, the solver
- [metaprogramming.md](metaprogramming.md): what exists (derivation, purity and type reflection, Datalog) and what does not (macros, compile-time execution, runtime code reflection); scorecard
- [runtime.md](runtime.md): compiler phases, monomorphization, JVM representation, tail calls, effect handlers on the JVM, threads, Java interop, performance evidence
- [verification.md](verification.md): termination and tail-call checks, soundness proofs in the papers, laws, testing
- [tooling.md](tooling.md): CLI, packages, mounts, security contexts, lock files, LSP and editors, the "For LLMs" page, stability
- [memory.md](memory.md): JVM GC under regions, the full 19-section memory outline and the six Rosetta tasks

## Sources

All fetched or cloned 2026-12-20.

- Book "Programming Flix", source `https://github.com/flix/book` (`src/*.md`, all 113 chapters in `SUMMARY.md`, read in full); rendered at https://doc.flix.dev/
- Compiler and library source, `https://github.com/flix/flix` (shallow clone, commit `872d75c`): `docs/CHANGELOG.md`, `docs/DIDYOUKNOW.md`, `docs/HEAP-EFFECT-INFERENCE.typ`, `docs/GRAAL.md`, `docs/CHECKCAST-INVARIANT.md`, `docs/LLM-POLICY.md`, `LICENSE.md`, `main/src/library/*.flix`, `main/src/ca/uwaterloo/flix/api/Flix.scala` (phase list)
- GitHub API: releases (dates of 0.10–0.82.2), repository metadata
- Website source `https://github.com/flix/flix.dev`: `src/pages/principles.astro`, `src/pages/faq.astro` (LLVM, Wasm, performance answers)
- M. Madsen, "The Principles of the Flix Programming Language", Onward! 2022, https://doi.org/10.1145/3563835.3567661 (author PDF from the `flix/flix.dev` repository history), read in full
- M. Madsen, J. van de Pol, "Polymorphic Types and Effects with Boolean Unification", OOPSLA 2020, https://cs.au.dk/~magnusm/papers/oopsla20/paper_b.pdf (intro, motivation, §3.1–3.2, §3.6–8 read; proofs skimmed)
- M. Lutze, M. Madsen, P. Schuster, J. I. Brachthäuser, "With or Without You: Programming with Effect Exclusion", ICFP 2023, https://pure.au.dk/ws/files/417147060/3607846.pdf (§1–2, §4–5 read; calculus skimmed)
- E. Lee, J. L. Starup, O. Lhoták, M. Madsen, "Qualified Types with Boolean Algebras", OOPSLA 2025, https://plg.uwaterloo.ca/~olhotak/pubs/oopsla25.pdf (intro and §4 abstraction-site sub-effecting read)
- M. Madsen, O. Lhoták, "Flix: A Design for Language-Integrated Datalog", OOPSLA 2025, https://plg.uwaterloo.ca/~olhotak/pubs/oopsla25b.pdf (§1, §3–5 read)
- Other papers used on specific pages are listed there. Not read in full because ACM's site refused automated download: "Associated Effects" (PLDI 2024), "Fast and Efficient Boolean Unification" (OOPSLA 2023), "Fighting Supply Chain Attacks with Effect Systems" (OOPSLA 2026, https://doi.org/10.1145/3839494; known only from its abstract on the SPLASH 2026 site and a search summary)
- In this repo: [design.md](../../design.md), [concepts.md](../../concepts.md), [memory-concepts.md](../../memory-concepts.md), [Koka effects](../koka/effects.md)
