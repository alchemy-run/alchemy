# Swift: effects, errors and concurrency

Back to [overview](overview.md).

Swift has two built-in effects, each a keyword on function types: `throws` (optionally typed, `throws(E)`, since 6.0) and `async`. Both are **colours**: a caller must mark the call (`try`, `await`) and must itself be `throws`/`async` or handle the effect. There are no user-defined effects, no handlers and no continuations beyond one-shot bridging continuations. Concurrency is **structured** (child tasks via `async let` and task groups, cooperative cancellation, task-local values), and data-race safety is a compile-time guarantee in the Swift 6 language mode, built from **actors**, **global actors** (`@MainActor`), **`Sendable`** and **region-based isolation** (`sending`). Swift 6.2's "approachable concurrency" made main-actor isolation a per-module default and changed where `nonisolated async` functions run. Abstraction over effects exists for errors (generic thrown types make `rethrows` largely obsolete) but not for `async` (`reasync` was never added; a macro substitute was rejected in 2026).

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled. Compiler message strings marked "template" come from the compiler's diagnostic tables on `main` (2026-12-20). No compiler was run.

## 1. Errors: `throws`, `try`, `do`/`catch`

An error is any value of a type conforming to `Error`. A throwing call is marked with `try`; propagation is an ordinary return path (no stack unwinding tables), so cost is comparable to returning a `Result`. **(real, TSPL Error Handling)**

```swift
enum VendingMachineError: Error {
    case invalidSelection
    case insufficientFunds(coinsNeeded: Int)
    case outOfStock
}

do {
    try buyFavoriteSnack(person: "Alice", vendingMachine: vendingMachine)
    print("Success! Yum.")
} catch VendingMachineError.invalidSelection {
    print("Invalid Selection.")
} catch VendingMachineError.insufficientFunds(let coinsNeeded) {
    print("Insufficient funds. Please insert an additional \(coinsNeeded) coins.")
} catch {
    print("Unexpected error: \(error).")
}
```

`try?` converts to an optional; `try!` traps on error. Traps (`fatalError`, failed `precondition`, overflow, force unwrap) are not errors: they cannot be caught and terminate the process.

### Typed throws (SE-0413, Swift 6.0)

`throws(E)` declares exactly one error type. `throws` means `throws(any Error)` and non-throwing means `throws(Never)`. **(real, [SE-0413](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0413-typed-throws.md))**

```swift
func callCat() throws(CatError) -> Cat {
  if Int.random(in: 0..<24) < 20 {
    throw .sleeps
  }
  // ...
}

func callCatBadly() throws(CatError) -> Cat {
  throw SimpleError(message: "sleeping")  // error: SimpleError cannot be converted to CatError
}
```

Only **one** thrown type is allowed; when a `do` block can throw several, the error is `any Error`. The proposal's reasons: a precise union "is potentially an expensive operation at compile time and run time, as well as being harder for the programmer to reason about", and "Trying to introduce multiple thrown error types directly into the language would introduce nearly all of the complexity of sum types, but without the generality." Function types are covariant in the thrown type (`throws(A)` converts to `throws(B)` when `A` is a subtype of `B`; `Never` is below everything).

The book's guidance limits where typed throws is advised: embedded systems ("throwing an error of a specific type lets Swift avoid heap allocation for errors"), errors internal to a module, and generic code that only propagates (TSPL "Specifying the Error Type"). The proposal says plainly: "untyped `throws` is better for most scenarios".

### Abstracting over throwing: `rethrows` and generic errors

`rethrows` says "throws only if a closure argument throws". Typed throws subsumes it with a generic error parameter that is `Never` for non-throwing closures. **(real, SE-0413)**

```swift
extension Collection {
  func map<U, E: Error>(body: (Element) throws(E) -> U) throws(E) -> [U] {
    var result: [U] = []
    for element in self {
      result.append(try body(element))
    }
    return result
  }
}
```

This is effect polymorphism for exactly one effect. Closures still infer untyped `throws` from `throw` statements (full inference is behind the experimental `FullTypedThrows` flag, `Features.def`), so typed errors propagate only through calls to typed functions.

### `defer`

`defer { ... }` runs at scope exit on every path, including thrown errors, in reverse order. Since 6.4 a `defer` body may `await` (SE-0493). Combined with cancellation shields, cleanup that awaits runs to completion. **(real, Swift 6.4 CHANGELOG)**

```swift
func example() async {
  let resource = getResource()
  defer { await resource.cleanup() }
  try resource.doSomething()
}
```

## 2. `async`/`await`

`async` functions can suspend at `await` points; they run on **tasks** scheduled on executors (a cooperative thread pool by default, or an actor's serial executor). Suspension never blocks a thread. Effectful read-only properties and subscripts can be `async`/`throws` (SE-0310). **(real, TSPL Concurrency)**

```swift
func listPhotos(inGallery name: String) async -> [String] {
    let result = // ... some asynchronous networking code ...
    return result
}

let photoNames = await listPhotos(inGallery: "Summer Vacation")
let sortedNames = photoNames.sorted()
let name = sortedNames[0]
let photo = await downloadPhoto(named: name)
show(photo)
```

Bridging from callbacks uses one-shot continuations (`withCheckedContinuation`, SE-0300); Swift 6.4 adds a noncopyable `Continuation` that must be resumed exactly once (SE-0528), and 6.5 a split continuation/waiter whose cancellation handler is active only while suspended (SE-0564).

## 3. Structured concurrency

**Structured concurrency** means child tasks are scoped to a parent: the parent cannot finish until its children do, cancellation and priority propagate down, and task-local values are inherited. Two forms. **(real, TSPL Concurrency)**

```swift
async let firstPhoto = downloadPhoto(named: photoNames[0])
async let secondPhoto = downloadPhoto(named: photoNames[1])
async let thirdPhoto = downloadPhoto(named: photoNames[2])

let photos = await [firstPhoto, secondPhoto, thirdPhoto]
show(photos)
```

```swift
await withTaskGroup(of: Data.self) { group in
    let photoNames = await listPhotos(inGallery: "Summer Vacation")
    for name in photoNames {
        group.addTask {
            return await downloadPhoto(named: name)
        }
    }
    for await photo in group {
        show(photo)
    }
}
```

| Construct | Structured? | Notes |
| --- | --- | --- |
| `async let` | Yes | Implicitly cancelled and awaited at scope exit if not awaited |
| `withTaskGroup`, `withThrowingTaskGroup` | Yes | Dynamic number of children; result type inferred since SE-0442 |
| `withDiscardingTaskGroup` | Yes | Children's results dropped, memory reclaimed as they finish (SE-0381) |
| `Task { }` | No (unstructured) | Inherits actor isolation, priority and task-locals; must be awaited or cancelled manually. Since 6.4 an unused throwing `Task` warns |
| `Task.detached { }` | No | Inherits nothing |
| `Task.immediate`, `addImmediateTask` | — | Start synchronously on the caller's executor until first suspension (SE-0472, 6.2) |

## 4. Cancellation

Cancellation is **cooperative**: a flag on the task, propagated to children; nothing is interrupted. Code checks `Task.isCancelled` or calls `try Task.checkCancellation()` (throws `CancellationError`), and `withTaskCancellationHandler` runs a callback when cancellation happens while the operation is in progress. **(real, TSPL Concurrency)**

```swift
let photos = await withTaskGroup { group in
    let photoNames = await listPhotos(inGallery: "Summer Vacation")
    for name in photoNames {
        let added = group.addTaskUnlessCancelled {
            Task.isCancelled ? nil : await downloadPhoto(named: name)
        }
        guard added else { break }
    }
    var results: [Data] = []
    for await photo in group {
        if let photo { results.append(photo) }
    }
    return results
}
```

Recent additions show the model still being completed:

| Feature | Status | What it adds |
| --- | --- | --- |
| `withTaskCancellationShield` | SE-0504, 6.4 | Code inside does not observe cancellation (cleanup runs to completion) |
| `withTaskCancellationScope` | SE-0568, accepted, in the 6.5 changelog | Cancel a sub-scope without cancelling the task or making a child |
| `withDeadline(in:)` | SE-0526, accepted with modifications, in the 6.5 changelog | Time limits that compose ("the 'nearest' deadline is the effective one") |
| Escalation handler called on install | SE-0462 + SE-0564, 6.5 | Fix a lost-update race in priority escalation |

**(real, Swift 6.5 CHANGELOG)**

```swift
let result = try await withDeadline(in: .seconds(5)) {
  try await fetchUserData()
}
```

## 5. Actors and isolation

An **actor** is a reference type whose mutable state is reachable only from its own serial executor; outside calls are `async` and `await`ed. A **global actor** (`@MainActor`, or user-declared with `@globalActor`) is one executor shared by every declaration annotated with it. **Isolation** is the static property "which executor does this code run on": each actor instance, each global actor, or `nonisolated`. **(real, TSPL Concurrency)**

```swift
actor TemperatureLogger {
    let label: String
    var measurements: [Int]
    private(set) var max: Int

    init(label: String, measurement: Int) {
        self.label = label
        self.measurements = [measurement]
        self.max = measurement
    }
}

let logger = TemperatureLogger(label: "Outdoors", measurement: 25)
print(await logger.max)
// Prints "25".
```

Actors are **re-entrant**: during an `await` inside an actor method, other calls may run and change state, so invariants must hold at every suspension point. Accessing isolated state from outside (template `actor_isolated_non_self_reference`) produces errors such as "actor-isolated property 'max' can not be referenced from outside the actor" (wording varies by declaration kind).

| Isolation tool | Proposal | Purpose |
| --- | --- | --- |
| `isolated` parameter, `#isolation` default argument | SE-0313, SE-0420 | A function runs on whatever actor is passed |
| `@isolated(any)` function types | SE-0431 | A closure carries its isolation dynamically (`f.isolation`) |
| `nonisolated` | SE-0313, SE-0449 | Opt out of the enclosing isolation |
| Isolated conformances `@MainActor P` | SE-0470, 6.2 | A main-actor type can conform to a non-isolated protocol, usable only on the main actor |
| `isolated deinit` | SE-0371, 6.2 | A class `deinit` runs on its actor |
| Custom executors, task executor preference | SE-0392, SE-0417 | Control where actors and tasks run |

## 6. `Sendable` and region-based isolation

`Sendable` marks types safe to share across isolation domains: value types with `Sendable` parts, immutable final classes, actors, `@Sendable` closures (no mutable captured state, all captures `Sendable`). It is checked structurally and inferred for non-public types. Crossing a boundary with a non-`Sendable` value is an error unless region analysis proves the value is in a **disconnected region** ([memory.md §11](memory.md#11-concurrency)). **(real, [SE-0414](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0414-region-based-isolation.md))**

```swift
func openNewAccount(name: String, initialBalance: Double) async {
  let client = Client(name: name, initialBalance: initialBalance)
  await ClientStore.shared.addClient(client)
  client.logToAuditStream() // Error! Already transferred into clientStore's isolation domain... this could race!
}
```

`sending` (SE-0430) puts the disconnected requirement into a signature. Templates: `sending 'client' risks causing data races`; `capture of 'x' with non-Sendable type 'X' in a '@Sendable' closure`; `mutation of captured var 'count' in concurrently-executing code`. `~Sendable` (SE-0518, 6.4) explicitly suppresses inferred sendability.

## 7. Swift 6 data-race safety and the 6.2 "approachable concurrency" changes

The Swift 6 language mode (6.0, September 2024) turns concurrency checking from warnings into errors: "Swift 6 comes with a new language mode that prevents the risk of data races at compile time" (CHANGELOG 6.0). Adoption pain led to a vision document. **(real, [approachable concurrency vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/approachable-concurrency.md))**

> Unfortunately, it's not quite that simple right now. Writing a single-threaded program is surprisingly difficult under the Swift 6 language mode. This is because Swift 6 defaults to a presumption of concurrency: if a function or type is not annotated or inferred to be isolated, it is treated as non-isolated, meaning it can be used concurrently.

```swift
class AudioManager {
  static let shared = AudioManager() // error: Static property 'shared' is not concurrency-safe because non-'Sendable' type 'AudioManager' may have shared mutable state
}
```

Swift 6.2's response:

| Change | Mechanism | Default |
| --- | --- | --- |
| Default main-actor isolation | SE-0466, `-default-isolation MainActor` (SwiftPM `.defaultIsolation(MainActor.self)`); per-file `default @MainActor` in 6.5 (SE-0478) | Off; the vision proposes on for executables and off for libraries |
| `nonisolated async` runs on the **caller's** actor | SE-0461, `nonisolated(nonsending)`; upcoming feature `NonisolatedNonsendingByDefault` | Old behaviour until a future language mode |
| `@concurrent` | SE-0461 | Explicitly "switch off the actor" (the old default) |
| Isolated conformances, inferred | SE-0470, `InferIsolatedConformances` | Upcoming |
| `Task.immediate` | SE-0472 | — |

The change in SE-0461. **(real, SE-0461)**

```swift
class NotSendable {
  func performSync() { ... }
  func performAsync() async { ... }
}

actor MyActor {
  let x: NotSendable

  func call() async {
    x.performSync() // okay
    await x.performAsync() // error (Swift 6 default); okay with NonisolatedNonsendingByDefault
  }
}
```

The vision admits the cost: "Adding a per-module setting to specify the default isolation would introduce a new permanent language dialect", and argues it is acceptable because it "only affects the isolation of declarations". Result: the meaning of an unannotated `func` depends on a build setting and an upcoming-feature flag.

## 8. `AsyncSequence`

`for await x in seq` iterates an `AsyncSequence`; since SE-0421 (6.0) the protocol has a `Failure` associated type, so a non-throwing async sequence is typed as such and `next(isolation:)` inherits the caller's isolation. `AsyncStream` adapts callback sources (`makeStream`, SE-0388); backpressure for `AsyncStream` (SE-0406) was returned for revision. Higher-level operators live in the separate `swift-async-algorithms` package.

## 9. Effects as function colours

**Function colouring** means a function's effect is part of its type and spreads to callers. Swift has two colours and partial polymorphism.

| Effect | Polymorphism | Mechanism |
| --- | --- | --- |
| `throws` | Yes | `rethrows`; generic `throws(E)` with `E = Never` (SE-0413) |
| `async` | **No** | Duplicate the function, or make everything `async` |
| Isolation | Partial | `isolated` parameters + `#isolation`, `nonisolated(nonsending)`, `@isolated(any)` |
| Sendability of results | Partial | `sending` |

`reasync` (the `async` analogue of `rethrows`) has never been proposed formally. The 2026 attempt to replace it with a macro that generates a synchronous twin of an `async` function (SE-0533) was **rejected**: "the feedback we received during review made it clear that there is still a lot of design space ... it is premature to accept this particular implementation into the standard library" ([rejection](https://forums.swift.org/t/rejected-se-0533-generating-synchronous-overloads-of-async-functions-with-a-macro/88186)). The proposal quotes a compiler engineer: "`reasync` is in a tricky place because the design is easy (just follow `rethrows` but with `async`), and the motivation is easy, but a decent implementation in the compiler is a bunch of work."

Sync code cannot call async code at all except by starting a `Task` (unstructured, fire-and-forget) or, on the main actor, `MainActor.assumeIsolated` for the reverse direction. There is no `runBlocking`.

## 10. Task-local values as dependency injection

`@TaskLocal` static properties are bound for a scope with `withValue`, inherited by child tasks (and copied by unstructured `Task {}`), and readable from synchronous code inside a task. **(real, [SE-0311](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0311-task-locals.md))**

```swift
enum MyLibrary {
  @TaskLocal
  static var requestID: String?
}

await MyLibrary.$requestID.withValue("1234-5678") {
  await asyncPrintRequestID() // prints: 1234-5678
}
```

This is the closest built-in to Effect's `Context`/Layer or a reader effect: a dynamically scoped, typed value. Differences: the requirement is not in the function's type (a function that reads `requestID` looks like any other), there is no "missing service" error at compile time (the property needs a default), and values are per-declaration globals rather than a typed environment. The swift-dependencies library (Point-Free) builds a DI system on task-locals; swift-testing uses them for test-scoped state (third-party behaviour not verified here).

## 11. Distributed actors

`distributed actor` (SE-0336/0344, 5.7) declares an actor whose `distributed func`s may be called on a remote instance; calls are serialized by a user-provided `DistributedActorSystem` (arguments and results must satisfy its `SerializationRequirement`, usually `Codable`). A remote reference holds only `id` and `actorSystem`; "User-declared stored properties are never backed by memory on a remote ref" ([Distributed.md](https://github.com/swiftlang/swift/blob/main/docs/Distributed.md)). Closures are not sent; see [runtime.md](runtime.md#distributed-actors-serialize-calls-not-closures).

## 12. Handlers and continuations

Swift has no algebraic effects, no effect handlers, no delimited continuations, no generators (`yield` exists only in coroutine accessors: `yielding borrow`/`yielding mutate`, SE-0474, accepted; an experimental `CoroutineFunctions` flag exists). Dependency injection, retries, logging and resource scoping are written with protocols, task-locals, result-returning functions, or libraries.

| Effect-TS concept | Nearest Swift |
| --- | --- |
| `Effect<A, E, R>` | `async throws(E) -> A`, with `R` absent from the type |
| Layers / `Context` | Task-locals; protocol-typed parameters; environment objects (SwiftUI) |
| Fibers, interruption | Tasks; cooperative cancellation (no asynchronous interruption) |
| `Scope`, finalizers | `defer`, `~Copyable` `deinit`, task groups |
| Schedules, retries | Library code |
| Typed error channel with unions | One thrown type; unions collapse to `any Error` |

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Effects as keywords with marked call sites (`try`, `await`) | Visible control flow; cheap error propagation | Colouring; no user effects |
| One typed error per function, `Never` as "doesn't throw" | Error polymorphism with ordinary generics; no allocation | No unions: multi-source errors become `any Error` |
| Structured concurrency as the default | Lifetime of tasks bounded by scope; propagation of cancellation and context | Unstructured `Task {}` still needed at sync/async boundaries |
| Cooperative cancellation | No asynchronous exceptions | Every library must check; shields/scopes/deadlines added years later |
| Compile-time data-race safety (isolation + `Sendable` + regions) | Races are compile errors | Large migration cost; dialects (default isolation, upcoming flags) |
| Task-locals as context | Scoped DI without threading parameters | Requirements invisible in types |
| No `reasync` | Simpler compiler | Duplicate sync/async APIs |

## Sources

All fetched 2026-12-20.

- The Swift Programming Language: Error Handling (read in full), Concurrency (read in full), Statements (`defer`). https://github.com/swiftlang/swift-book
- Proposals (status checked in the repo): SE-0296, 0298, 0300, 0302, 0304, 0306, 0310, 0311 (task locals), 0313, 0317, 0336, 0344, 0371, 0381, 0388, 0392, 0406 (returned), 0413 (typed throws: "An alternative to rethrows", "Multiple thrown error types", "Closure thrown type inference"), 0414, 0417, 0420, 0421, 0430, 0431, 0442, 0449, 0461 (motivation and proposed solution), 0462, 0466, 0470, 0472, 0474, 0478, 0493, 0504, 0518, 0526, 0528, 0533 (rejected), 0564, 0568. https://github.com/swiftlang/swift-evolution
- [Approachable concurrency vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/approachable-concurrency.md) (sections through "Risks of a language dialect")
- [CHANGELOG.md](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) (6.0–6.5); [Features.def](https://github.com/swiftlang/swift/blob/main/include/swift/Basic/Features.def) (`NonisolatedNonsendingByDefault`, `FullTypedThrows`, `CoroutineFunctions`)
- [SE-0533 rejection post](https://forums.swift.org/t/rejected-se-0533-generating-synchronous-overloads-of-async-functions-with-a-macro/88186)
- [Distributed.md](https://github.com/swiftlang/swift/blob/main/docs/Distributed.md)
- Diagnostic tables: `DiagnosticsSema.def`, `DiagnosticsSIL.def` (concurrency and region-isolation messages)
