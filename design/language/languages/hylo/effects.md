# Hylo: effects

Hylo has no effect system, no effect handlers and no monads. Its only tracked "effects" are **access effects**: whether a function reads, mutates, consumes or initializes each argument (`let`, `inout`, `sink`, `set`), checked by the type system and the borrow checker. Concurrency is designed as structured `spawn`/`await` over stackful coroutines so that no function needs an `async` colour; it exists only as a design and a prototype in the retired compiler. Errors are designed as Swift-style `throws`/`try`, reserved but not implemented. Back to [overview](overview.md).

Status labels (**Implemented**, **Implemented (old)**, **Specified**, **Planned**) are defined on the [overview](assessment.md#status-labels).

## Access effects are the effect system

The compiler's own name for a convention is an *access effect*, and it is the only effect the type of a function records. **(real, `hylo-new/Sources/FrontEnd/Syntax/AccessEffect.swift`; Implemented)**

```swift
/// An access effect, specifying how a parameter, receiver, or remote part is accessed.
public enum AccessEffect: UInt8, Sendable {
  /// Value is accessed immutably.
  case `let` = 1
  /// Value is assigned but never read.
  case `set` = 2
  /// Value is accessed mutably.
  case `inout` = 4
  /// Value is consumed.
  case sink = 8
  /// Value may be accessed with any of the other effects, depending on the context.
  case auto = 16
}
```

A function's type shows its parameters' effects and its receiver's (`[E](let Void) -> Void`, `() inout -> Int`), and the closure environment type `E`. What it does *not* show: I/O, allocation, non-termination, traps, or which globals it reads. Global bindings must be `let` and are initialized "at the first dynamic use" (spec), so there is no global mutable state in safe code; side effects on the outside world are untracked.

The 2022 RemoteParts notes sketched polymorphism over access effects (a type parameter `base_access: access = sink`), and the 2023 roadmap wishlisted "polymorphic effects" and "resumable functions (generators)". Neither exists. **(real, old `Docs/RemoteParts.md`; Specified)**

```hylo
type Slice<Base: Collection, base_access: access = sink> {
  var base: remote base_access Base
  var region: Range<Base.Index>
}

conformance Slice: Movable where base_access == sink {}
```

## Errors

| Mechanism | Status |
| --- | --- |
| `precondition(_:)`, `fatal_error()` trap via `Builtin.trap()` | Implemented |
| Integer overflow, division by zero trap | Implemented |
| `Optional<T>` (an enum) for absence | Implemented |
| `throws` / `try` / `do`-`catch` | Specified: keywords reserved in the spec; used in the concurrency tour; the old lexer recognises `try`; neither compiler implements throwing |
| Typed errors | Not specified |

The tour's only example of error handling is in the concurrency chapter. **(real, [tour: concurrency](https://hylo-lang.org/docs/user/language-tour/concurrency/); Specified)**

```hylo
fun read_data(from c: FileContext) throws -> Buffer {
  var result = Buffer()
  while c.needs_more_data() {
    do {
      &result.append(try c.read_data())
    } catch {
      c.interrupted()
      throw CancelledError()
    }
  }
  return result
}
```

Hylo's safety vocabulary separates bugs from errors: a violated precondition is a bug that must stop the program safely, not an error to recover from. **(real, [hylo-new Docs/Safety.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/Safety.md))**

> A **safe operation** will never exhibit undefined behavior, even if preconditions are violated. [...] "Trapping" or otherwise stopping the program when preconditions are violated is one way to achieve safety.

## Structured concurrency without colouring

**Function colouring** is the split of a language into functions that may suspend (`async`) and those that may not, where the first kind can only be called from itself. Hylo's tour lists the principles. **(real, tour; Specified)**

> * Concurrent code has the same syntax/semantics as non-concurrent code.
>   * No function colouring (e.g., marking functions with `async`).
>   * No different abstractions for expressing concurrency (e.g., `actor` abstractions)
> * Concurrency needs to be structured. [...]
> * The user shall focus on expressing the constraints between work items.
>   * There is no need for low-level synchronization primitives, like mutexes and semaphores.

The model is a fork (`spawn`) and a join (`await`). **(real, tour; Specified)**

```hylo
fun do_greet() -> Int {
  print("Hello, concurrent world!")
  return 17
}
fun concurrent_greeting() -> Int {
  var handle = spawn(do_greet)
  let x = prime_number()
  let y = handle.await() // switching threads
  return x + y
}
```

`await` does not block an OS thread. Whichever thread finishes last continues the function, so a function can start on one thread and end on another ("thread inversion"). This requires **stackful coroutines**: the spawned work runs on its own stack, and threads swap stacks at the join. Lucian Radu Teodorescu's description of the C++ prototype. **(real, [Overload 181](https://accu.org/journals/overload/32/181/teodorescu/), paraphrased cases)**

| Case at `await` | What happens |
| --- | --- |
| Spawned work already finished | No hop; the original thread continues |
| Spawned work still running | The worker thread continues after the join when it finishes; the original thread returns to the pool ("we essentially switch the threads") |
| No worker picked the work up | It runs inline on the original thread, with no coroutine created ("B < C is a legal refinement of B ∥ C") |

Other planned features in the tour: `spawn(bulk: n, f)`, custom schedulers (`spawn(scheduler: io_scheduler, ...)`, `default_scheduler().activate()` to hop), and cancellation by `StopToken` or by dropping the handle. **(real, tour; Specified)**

```hylo
let handle = spawn(fun(s: StopToken) {
  for i in 1... {
    if s.stop_requested() {
      break
    }
    print("working")
    sleep(seconds: 1)
  }
})
sleep(seconds: 3)
sink(handle)   // dropping the handle sends a stop signal
```

### How it meets the memory model

| Question | Answer |
| --- | --- |
| Can spawned work use the spawner's stack? | Yes for structured `spawn`: the future cannot be moved, so `await` happens in the same scope. `inout` and `let` captures are projections into the spawner's frame. The C++ library: the spawned work "can safely access the stack available at the `spawn` point" |
| Escaping work | `escaping_spawn` (old library `EscapingFuture`, heap-allocated frame); "weakly structured concurrency"; the work must own its data |
| Data races | Exclusivity on captures: the quicksort example lends `&rhs` to the spawned closure and `&lhs` to the current thread after splitting the slice. The C++ library itself "assumes that the user ensures proper constraints between work items" |
| Communication between running tasks | Ruled out for now: "a communication channel is essentially a mutable reference" (2023 roadmap) |
| Stack cost | One coroutine stack per task picked up by a worker, so the count "is limited by the number of threads in the thread pool, not by the number of spawns" (Teodorescu); sizes not published |

### Status

| Piece | Status |
| --- | --- |
| Tour chapter | Specified ("still under design. This document only presents our current plans") |
| Spec grammar | Has `async` expressions and `async` types ("`await e` is sugar for `e.await()`, where `await` is a consuming method"), contradicting the no-colouring tour; the site calls the spec "quite outdated" |
| Old compiler | `spawn_` / `escaping_spawn_` in `StandardLibrary/Sources/Concurrency`, over `concore2full`, result type fixed to `Int` ("TODO"), tests compile to LLVM only; also raw `spawn_thread` over pthreads |
| `hylo-new` | Nothing |
| Design discussion | GitHub discussion #746 "Concurrency model" (not read); the roadmap floats "stackful by default, with stack information surfaced in the type system so the compiler can generate stackless code where possible" |

## Continuations and resumption

The only suspendable construct implemented is the subscript, which yields exactly once and is resumed exactly once, on the same stack ([runtime](runtime.md#subscripts-ramps-slides-and-plateaus)). The compiler checks "subscript cannot project more than once" and "subscript must yield before returning". No generators, no multi-shot continuations, no handlers. The concurrency coroutines would be one-shot as well.

## Resources and scopes

Destruction at last use gives RAII without a `using` or `Scope` construct; a type without `Deinitializable` must be consumed explicitly on every path ([memory §9](memory.md#9-resources-that-are-not-memory)). There is no `defer` in `hylo-new`'s tests (the tour uses it). There are no Layers or service injection, but **implicit parameters** ("givens", [type-system](type-system.md#traits-are-implicit-parameters-givens)) provide context-passing that resembles a reader effect: a `given` value introduced in a scope is passed implicitly to every callee that asks for it. **(real, [State-of-Generics.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/State-of-Generics.md); Implemented, e.g. `local-given.hylo`)**

```hylo
given let global_logger = Logger(terminator: ", ")

fun log<where let logger: Logger>(item: String) {
  logger.log(item)
}

fun f2() {
  given let local_logger = Logger(terminator: "!\n")
  f1("World")
}
```

For a language that wants Effect-style services and Layers, this is the closest Hylo comes: lexically scoped, statically resolved dependency injection without an effect row.

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Access effects (`let`/`inout`/`sink`/`set`) as the only tracked effect | Aliasing and ownership in signatures, which a verifier and an optimizer can trust | Says nothing about I/O, failure or capability use; IAM-style inference needs more |
| Stackful coroutines to avoid colouring | Any function can be awaited inside; no `async` virality | A stack per in-flight task; hard FFI story (thread hopping breaks thread-local storage); not portable to JS without CPS transformation |
| Structured `spawn` with non-movable futures | Spawned work can borrow from the caller's frame safely | Escaping work needs a second API and heap frames |
| No communication except fork/join | Exclusivity stays sufficient for race freedom | Pipelines, channels, actors need unsafe code or a future design |
| Implicit parameters as context | Typed, scoped dependency injection | Resolution rules (smallest derivation wins) must be learned; not an effect row |

## Sources

All read 2026-12-20.

- [Language tour: concurrency](https://hylo-lang.org/docs/user/language-tour/concurrency/) (read in full), [specification](https://hylo-lang.org/docs/reference/specification/) (async/await grammar, keywords, global bindings, sequencing).
- `hylo-new`: `Sources/FrontEnd/Syntax/AccessEffect.swift`, `Docs/Safety.md`, `Docs/State-of-Generics.md`, `Sources/FrontEnd/Diagnostic.swift`, tests `local-given`, `trap-*`, `division-by-zero-*`.
- Old compiler: `StandardLibrary/Sources/Concurrency/{Spawn,Future}.hylo`, `LowLevel/Threading/Thread.hylo`, tests `Concurrency/{mutating_spawn,escaping_spawn}.hylo`, `Docs/RemoteParts.md`, `Sources/FrontEnd/Parse/Lexer.swift` (`try`).
- L. R. Teodorescu, [Concurrency: From Theory to Practice](https://accu.org/journals/overload/32/181/teodorescu/), Overload 32(181), 2024; [In Search of a Better Concurrency Model](https://accu.org/journals/overload/31/174/teodorescu/), Overload 31(174) (via search summary); [concore2full](https://github.com/hylo-lang/concore2full) `include/concore2full/spawn.h`.
- [2023 roadmap / implementation status](https://tothambrus11.github.io/hylo-public-website/pages/implementation-status.html) (concurrency open questions, wishlist).
- Not read: GitHub discussion [#746](https://github.com/orgs/hylo-lang/discussions/746); talks "Concurrency Hylomorphism" (ACCU 2024), "Structured Concurrency" (ACCU 2022), "Concurrency Approaches: Past, Present, and Future" (ACCU 2023).
