# Rust: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

Rust is a compiled, statically typed systems language whose central idea is **ownership**: every value has one owner, references to it are checked by the compiler (the **borrow checker**) so they cannot outlive it or alias a mutation, and memory is freed when the owner goes out of scope, with no garbage collector. Around that core it has algebraic data types, traits (type classes), monomorphized generics, `Result`-based errors, stackless `async`, hygienic and procedural macros, and an `unsafe` sublanguage for what the checker cannot prove. It is the reference point for "native code without a GC, memory-safe by default", which is the memory goal of the language this research serves. Back to [assessment](assessment.md) (this page); tour: [overview](overview.md); siblings: [type-system](type-system.md), [effects](effects.md), [memory](memory.md), [metaprogramming](metaprogramming.md), [runtime](runtime.md), [verification](verification.md), [tooling](tooling.md).

| | |
| --- | --- |
| What | Systems language: ownership + borrowing instead of a GC; traits; monomorphized generics; LLVM backend |
| Version read | Stable **1.100.1** (1.100.0 released 2026-11-12); 1.101.0 in beta, due 2026-12-24; 1.102.0 on nightly, due 2027-02-04 ([releases.rs](https://releases.rs/)) |
| Edition | **Rust 2024** (stable since 1.85.0, 2025-02-20). Earlier editions: 2015, 2018, 2021. No newer edition is accepted; the edition team was drafting a "2026 or 2027" edition RFC and an "(at least) yearly editions" RFC in October 2026 (meeting minutes, not an announcement) |
| Who makes it | The Rust Project: an open-source organization of teams (lang, types, compiler, libs, opsem, cargo, …) under a **Leadership Council**; the **Rust Foundation** (a non-profit funded by member companies) holds trademarks and infrastructure and funds maintainers |
| Source / license | [github.com/rust-lang/rust](https://github.com/rust-lang/rust), MIT/Apache-2.0 |
| History | Personal project of Graydon Hoare (2006), sponsored by Mozilla (2009), 1.0 on 2015-05-15; Rust Foundation founded 2021 |
| Specification | No ISO standard. The **Rust Reference** (informative), and since 2025 the Ferrocene Language Specification adopted by the project as the **FLS** ([blog, 2025-03-26](https://blog.rust-lang.org/2025/03/26/adopting-the-fls/)). Operational semantics ("what is undefined behaviour") is still being specified: Miri, Stacked/Tree Borrows, MiniRust |

## Status on 2026-12-20

Rust ships a release every six weeks and keeps a stability promise (code that compiles on stable keeps compiling, except for soundness fixes and documented "compatibility notes"). Large language changes go through RFCs, unstable feature gates on nightly, and a stabilization FCP ("final comment period").

| Item | State today | Source |
| --- | --- | --- |
| Never type `!` | **Stable in 1.100** ("After 10 years and 5 failed stabilization attempts"); `Infallible` is now an alias for `!` | [1.100 announcement](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/) |
| Custom allocators (`Allocator` trait, `Box::new_in`, `Vec::new_in`) | **Stable in 1.100** (core only: `Vec` and `Box`) | same |
| Next-generation trait solver | Default on nightly since 2026-08-22; stabilization PR `-Znext-solver=globally` merged into 1.102 (stable 2027-02-04) | [blog](https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/), [releases.rs 1.102](https://releases.rs/docs/1.102.0/) |
| Polonius Alpha (next borrow checker) | Default on **nightly** since nightly-2026-08-06; **not** in stable 1.100 or beta 1.101; no stabilization PR found | [blog](https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/), [tracking #160456](https://github.com/rust-lang/rust/issues/160456) |
| Async closures, async fn in traits | Stable (1.85, 1.75) | [effects](effects.md#async-closures-and-async-fn-in-traits) |
| `gen` blocks, `try` blocks, async drop, return-type notation, TAIT, const traits, `adt_const_params` | Nightly only | [effects](effects.md), [type-system](type-system.md) |
| Rust in the Linux kernel | The "Rust experiment" was declared concluded in December 2025; first visible in Linux 7.0 (April 2026). Rust is used for new code (drivers), not rewrites | [LWN via New Stack](https://thenewstack.io/rust-goes-mainstream-in-the-linux-kernel/) |

### Why the kernel and safety-critical users matter for language design

These users push features that a new language would also face: they need code that never allocates implicitly, never unwinds, and can be certified.

| Need | Rust feature it drives | State |
| --- | --- | --- |
| Pinned, self-referential kernel objects initialised in place | "In-place initialization", "Field projections", `Pin` ergonomics | 2026 project goals, all experimental ([memory](memory.md#pin-and-self-referential-data)) |
| Custom smart pointers (`Arc` variants, `ListArc`) usable as method receivers | Arbitrary self types, `derive(CoercePointee)` | Experimental / stabilization PR open |
| No allocation failure panics | Fallible allocation (`try_reserve`), `Allocator` trait | Partly stable ([memory](memory.md#allocators-and-no_std)) |
| A written specification for certification | FLS, "Normative Documentation for Sound `unsafe` Rust", MC/DC coverage | 2026 goals; qualified toolchains exist commercially (Ferrocene) |

## One representative program

An owned value, a borrowed view, a trait, an enum with exhaustive matching, and `?` for errors. **(sketch)**

```rust
use std::collections::HashMap;
use std::fmt;

#[derive(Debug, Clone, PartialEq)]
enum Status { Pending, Done { by: String } }

struct Task { id: u32, title: String, status: Status }

impl fmt::Display for Task {                         // a trait implementation
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.status {                          // exhaustive match on an enum
            Status::Pending => write!(f, "#{} {} (pending)", self.id, self.title),
            Status::Done { by } => write!(f, "#{} {} (done by {by})", self.id, self.title),
        }
    }
}

#[derive(Debug)]
enum Error { NotFound(u32), AlreadyDone }

fn complete(tasks: &mut HashMap<u32, Task>, id: u32, who: &str) -> Result<&Task, Error> {
    let task = tasks.get_mut(&id).ok_or(Error::NotFound(id))?;   // `?` returns early on Err
    if let Status::Done { .. } = task.status { return Err(Error::AlreadyDone); }
    task.status = Status::Done { by: who.to_owned() };           // owned copy of the borrowed &str
    Ok(task)                                                     // returns a borrow tied to `tasks`
}
```

`complete` borrows the map mutably and returns a shared view into it; the caller cannot touch `tasks` again until it has finished with that view. Nothing here is reference-counted or collected: the `HashMap`, its `Task`s and their `String`s are freed when the map's owner goes out of scope.

## Core ideas

### Ownership with affine values

A non-`Copy` value is **moved** on assignment or call; the source becomes unusable. This is affine typing (a value may be used at most once) applied to every type by default ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

### Aliasing XOR mutation

At any point a value has either many `&T` (shared, read-only) or one `&mut T` (exclusive). The same rule gives memory safety, iterator-invalidation freedom and data-race freedom ([memory](memory.md#5-aliasing-sharing-and-mutation)).

### Zero-cost abstractions by monomorphization

Generic code is copied per concrete type and optimised; traits dispatch statically unless you ask for `dyn Trait` ([type-system](type-system.md#generics-and-monomorphization)).

### Errors as values

`Result<T, E>` and `?` for recoverable errors; `panic!` for bugs, which unwinds or aborts ([effects](effects.md#result-and-)).

### `unsafe` as a scoped proof obligation

Safe Rust cannot cause undefined behaviour. `unsafe` blocks may, and the programmer promises the invariants the compiler cannot check; safe abstractions (`Vec`, `Rc`, `Mutex`) are built from it ([memory](memory.md#12-escape-hatches)).

### Editions

Opt-in, per-crate language versions that may change syntax and lints but interoperate in one build ([type-system](type-system.md#editions)).

## What a new language could take (options)

| Idea | Gain | Cost |
| --- | --- | --- |
| Ownership + borrows instead of GC/RC | Deterministic frees, no runtime, data-race freedom, in-place mutation of unique data | Lifetime annotations, rejected-but-correct programs, graphs need indices or RC ([memory](memory.md#17-what-it-costs-the-programmer)) |
| Affine by default + opt-in `Copy` | Uniform rule; moves are cheap memcpys | Types are affine, not linear: destructors are not guaranteed to run, which shaped many APIs ([memory](memory.md#leaks-are-safe-the-leakpocalypse)) |
| Auto traits for thread safety (`Send`/`Sync`) | Data-race freedom with no annotation in most code | Leaks into every generic async signature (the "`Send` bound problem", [effects](effects.md#the-send-bound-problem)) |
| Traits with coherence (one impl per type/trait pair) | Predictable dispatch, no runtime dictionary | Orphan rule friction; newtype boilerplate ([type-system](type-system.md#coherence-and-the-orphan-rule)) |
| `Result` + `?` | Errors visible in types, cheap | No effect polymorphism: `async`, `const`, `try`, `unsafe` each split APIs ([effects](effects.md#effect-like-colours)) |
| Editions | Syntax evolution without breaking the ecosystem | Two-to-three-year cadence; only surface changes allowed |
| Unstable feature gates on nightly | Years of real-world testing before commitment | Features spend 5–10 years on nightly (never type: 10) |

## What a new language would likely leave (options)

| Rust choice | Why a dependently typed, effect-tracking language might not copy it |
| --- | --- |
| No effect system; async/const/unsafe/try as separate colours | The target language wants algebraic effects with handlers; Rust shows the cost of not having them ([effects](effects.md#effect-like-colours)) |
| Stackless async with `Pin` | Pin is widely described as Rust's hardest feature; one-shot continuations only |
| No dependent or refinement types | Const generics are the only value-in-type feature ([type-system](type-system.md#what-rust-does-not-have)) |
| Operational semantics still unspecified for `unsafe` | A verified language needs its aliasing model fixed before proofs about low-level code mean anything |
| Proc macros as arbitrary compile-time Rust with filesystem/network access | Non-hermetic compile time; see [metaprogramming](metaprogramming.md) |

## Questions it raises

1. Rust proves borrows safe with a checker that is not itself verified (RustBelt verifies a model of the type system, not rustc). Should a new language's borrow or ownership checker produce certificates a small kernel can check? (Compare Rattle's untrusted borrow checker.)
2. Polonius took from 2018 to (not yet) 2026 to reach stable. Is a flow-sensitive borrow analysis worth its cost if most of the expressiveness it adds is "conditional return of a borrow"?
3. Rust's types are affine because `mem::forget` is safe. Would linear types for resources (files, IAM capabilities, deploy handles) be worth the API friction Rust avoided?
4. Rust's closures have three kinds (`Fn`, `FnMut`, `FnOnce`) chosen by inference. Which of these does a serializable, shippable closure need?
5. Rust has no handlers; async is a one-shot, compiler-built state machine. Does a language with multi-shot handlers need a GC or RC for continuations, and can ownership coexist with them?
6. Rust's error messages are widely cited as its best feature. What would it take for a dependently typed checker's errors to be as specific?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md): the code-first tour
- [type-system.md](type-system.md): structs, enums, patterns, traits, coherence, GATs, `dyn`, generics, const generics, `impl Trait`, never type, lifetimes in types, auto traits, next-gen solver, soundness holes, editions
- [effects.md](effects.md): `Result`/`?`/panic, error crates, async/await, `Future`/`Pin`/`Waker`, cancellation, async closures and traits, async drop, structured concurrency, `Send` bounds, generators, `const`/`unsafe` as colours, effect generics, `try` blocks
- [memory.md](memory.md): ownership, borrows, lifetimes, variance, NLL/Polonius, `Box`/`Rc`/`Arc`, interior mutability, `Pin`, closures, unsafe and aliasing models, `Send`/`Sync`, leaks, drop and panics, allocators, `no_std`, Wasm/JS, compiler errors, Rosetta
- [metaprogramming.md](metaprogramming.md), [runtime.md](runtime.md), [verification.md](verification.md), [tooling.md](tooling.md): written separately

Related: [memory-concepts.md](../../memory-concepts.md#6-ownership-and-borrowing-rust), [concepts.md](../../concepts.md), [design.md](../../design.md#12-memory-model).

## Sources

All read 2026-12-20.

- Rust blog index, https://blog.rust-lang.org/ — release dates 1.84–1.100.1, list of 2025–2026 posts.
- "Announcing Rust 1.100.0", https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/ — never type, `Allocator`, `DropGuard`.
- "Announcing Rust 1.85.0 and Rust 2024", https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/ — 2024 edition, async closures.
- RELEASES.md, https://github.com/rust-lang/rust/blob/master/RELEASES.md — language/compatibility notes 1.85–1.100.
- releases.rs, https://releases.rs/ , https://releases.rs/docs/1.101.0/ , https://releases.rs/docs/1.102.0/ — beta/nightly contents, next-solver stabilization.
- "Enabling the next iteration of the borrow checker on nightly", https://blog.rust-lang.org/2026/08/04/enabling-polonius-alpha-on-nightly/ ; tracking issue https://github.com/rust-lang/rust/issues/160456.
- "Enabling the next-generation trait solver on nightly", https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/ ; PR https://github.com/rust-lang/rust/pull/164209.
- Rust Project Goals 2026, https://goals.rust-lang.org/2026/goals.html — the 93 goals (in-place init, field projections, Polonius, const generics, RfL).
- "Adopting the FLS", https://blog.rust-lang.org/2025/03/26/adopting-the-fls/ — specification status.
- "What does it take to ship Rust in safety-critical?" (Rust blog, 2026-01-14; title and date from the blog index, the post itself was not read).
- Edition team minutes, https://hackmd.io/@rust-edition-team/B1Y-9S02Gl (2026-10-27) — next-edition planning.
- The New Stack, "Rust Goes Mainstream in the Linux Kernel", https://thenewstack.io/rust-goes-mainstream-in-the-linux-kernel/ — end of the kernel experiment (secondary source; the LWN original was not fetched).

Not verified: the exact remaining Polonius blocker (the goal page and the blog disagree on whether a soundness bug remains, see [memory](memory.md#nll-and-polonius)); whether a 2026 or 2027 edition will be accepted.
