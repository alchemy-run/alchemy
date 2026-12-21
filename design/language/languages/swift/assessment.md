# Swift: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

Back to the [language index](../../README.md).

| | |
| --- | --- |
| What | A general-purpose, compiled, memory-safe language with value semantics, reference counting, protocols and generics, built-in `async`/`throws` effects, compile-time data-race safety, and a growing opt-in ownership system |
| Version read | Swift 6.4 (6.4.4 released 2026-12-16); `main` branch changelog for the in-development 6.5; The Swift Programming Language "Updated for Swift 6.4" |
| Who | Created at Apple (first released 2014), open source since 2015 under the `swiftlang` GitHub organization; governed by a Core Team with Language, Platform and Ecosystem steering groups and workgroups; design changes go through public Swift Evolution proposals |
| Related | [design](../../design.md), [concepts](../../concepts.md), [memory-concepts](../../memory-concepts.md#8-mutable-value-semantics) |

Swift compiles through its own ownership-aware IR (SIL) to LLVM. Memory is managed by compiler-inserted, optimized reference counting (ARC) with value types and copy-on-write collections; since 2023 an opt-in ownership layer (noncopyable `~Copyable` types, non-escapable `~Escapable` views such as `Span`, `borrowing`/`consuming` parameters) has been added to give Rust-like control without a borrow checker on ordinary code. Errors and asynchrony are function effects (`throws(E)`, `async`); the Swift 6 language mode makes data races compile errors through actors, `Sendable` and region-based isolation. Metaprogramming is by sandboxed out-of-process macros over syntax, result builders (SwiftUI) and compiler-synthesized conformances. It has no dependent, refinement, literal or higher-kinded types and no prover.

Snippets on these pages are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for these pages, never compiled). No Swift compiler was run for this research.

## Status as of 2026-12-20

| Release | Date | Headline (from release posts and the CHANGELOG) |
| --- | --- | --- |
| 5.0 | 2019 | Stable ABI on Apple platforms |
| 5.5 | 2021 | `async`/`await`, structured concurrency, actors |
| 5.9 | 2023 | Macros, `~Copyable`, `borrowing`/`consuming`, `consume`, parameter packs, C++ interop |
| 6.0 | 2024-09 | Swift 6 language mode (data-race safety), typed throws, noncopyable generics, region-based isolation, `sending`, swift-testing |
| 6.1 | 2025-04 | `nonisolated` on types and extensions (SE-0449), task-group type inference, member import visibility, package traits, trailing commas |
| 6.2 | 2025-09 | `Span`/`MutableSpan`/`RawSpan`, `InlineArray` and `[n of T]`, integer generic parameters, strict memory safety mode, default main-actor isolation, `nonisolated(nonsending)`/`@concurrent`, official WebAssembly SDK |
| 6.3 | 2026-03 | Official Android SDK, `@c`, module selectors `M::x`, `@section`, `@specialized`, `@inline(always)`, Swift Build preview |
| 6.4 | 2026-09 (6.4.4 on 2026-12-16) | `borrow`/`mutate` accessors, `Ref`/`MutableRef`, `UniqueBox`, `UniqueArray`, `Iterable`, noncopyable `Equatable`/`Hashable`, cancellation shields, `async` in `defer`, `@diagnose`, Swift Build default, Embedded existentials |
| 6.5 | In development | Dynamic casts of noncopyables, `Span(ofOne:)`, task cancellation scopes, deadlines, split continuations, file-level `default @MainActor` |

Still experimental or undecided on this date: lifetime-dependency annotations (`@_lifetime`, flag `Lifetimes`, third pitch Feb 2026, no review), `@once` linear closures (SE-0571, review ended 2026-12-17), build-time constants (`@const`, SE-0359 returned for revision), Embedded Swift as a whole ("experimental and rapidly developing"), `reasync` (no proposal; a macro alternative was rejected in 2026).

## One representative program

**(sketch)** A deploy step: a noncopyable lock that must be released, typed errors, structured concurrency, an actor for shared state, and a key-path-driven report.

```swift
struct DeployLock: ~Copyable {                    // affine: one owner, deinit runs once
  let stack: String
  consuming func release() async { await Locks.shared.unlock(stack); discard self }
  deinit { Task { [stack] in await Locks.shared.unlock(stack) } }   // fallback if not released
}

actor Locks {                                     // serialized mutable state
  static let shared = Locks()
  private var held: Set<String> = []
  func lock(_ s: String) throws(DeployError) -> DeployLock {
    guard held.insert(s).inserted else { throw .locked(s) }
    return DeployLock(stack: s)
  }
  func unlock(_ s: String) { held.remove(s) }
}

enum DeployError: Error { case locked(String), failed(resource: String) }

struct Resource: Sendable, Codable { let name: String; let kind: String }

func deploy(_ stack: String, _ resources: [Resource]) async throws(DeployError) {
  let lock = try await Locks.shared.lock(stack)
  do {
    try await withThrowingTaskGroup { group in    // children cancelled if one fails
      for r in resources { group.addTask { try await apply(r) } }
      try await group.waitForAll()
    }
  } catch {
    await lock.release()
    throw .failed(resource: "\(error)")
  }
  await lock.release()
  print(resources.map(\.name))                    // key path as a function
}
```

Where it shows Swift's limits for the target language: the IAM permissions `apply` needs are nowhere in its type; `withThrowingTaskGroup`'s error is `any Error`, so the typed error must be rebuilt; `lock` cannot be captured and consumed by the group's escaping closures; `Resource` is serialized by synthesized `Codable`, but `apply` (a closure) cannot be.

## Core ideas

### 1. Value semantics by default, reference counting underneath

Structs, enums and collections are values; classes are shared and RC'd; collections are CoW buffers. → [memory](memory.md#5-aliasing-sharing-and-mutation), [type-system](type-system.md#1-values-and-data)

```swift
var b = a; b.append(4)   // a unchanged; buffer copied at the first write
```

### 2. Ownership as suppressible defaults

Every type is implicitly `Copyable` and `Escapable`; `~Copyable` gives affine values with `deinit`, `~Escapable` gives views tied to a source (`Span`, `Ref`). → [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)

```swift
func g<T: ~Copyable>(y: inout T) { let y1 = y; let y2 = y }  // Error: Value consumed more than once.
```

### 3. The law of exclusivity

No modifying access to a variable may overlap any other access; checked statically for locals, dynamically for class/global storage. → [memory](memory.md#the-law-of-exclusivity)

### 4. Effects as keywords, typed errors with `Never`

`throws(E)` with `E = Never` meaning "doesn't throw" gives error polymorphism through generics; `async` has no polymorphism. → [effects](effects.md#9-effects-as-function-colours)

### 5. Data-race safety from isolation + regions

Actors and global actors define isolation domains; `Sendable` and flow-sensitive region analysis decide what may cross. → [effects](effects.md#6-sendable-and-region-based-isolation)

### 6. Opaque types and typed trees

`some View` hides an exact, nested generic type that encodes the UI tree. → [metaprogramming](metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees)

### 7. Macros as sandboxed plugins over syntax

Macro implementations are separate programs, run by the compiler without file or network access, seeing only the macro's syntax. → [metaprogramming](metaprogramming.md#4-macros)

### 8. Separate compilation of generics, optional specialization

Witness tables and metadata at run time, specialization when visible; Embedded Swift is the specialization-only subset. → [runtime](runtime.md#2-generics-witness-tables-vs-specialization)

## What to take (options)

- **Suppressible-default ownership** (`~Copyable`, `~Escapable`, and SE-0571's `~Deinitable`): one mechanism for affine, non-escaping and linear values, with ordinary code unannotated. Cost: every generic API must be audited. → [memory](memory.md#19-takeaways-as-options)
- **An ownership-checked IR (OSSA)** where move checking, exclusivity, lifetimes and isolation are dataflow problems. → [runtime](runtime.md#1-compilation-pipeline-and-irs)
- **Typed errors with `Never` and one thrown type**: simple polymorphism over throwing; the price is no error unions. → [effects](effects.md#typed-throws-se-0413-swift-60)
- **Region-based isolation**: moving non-`Sendable` graphs between threads without annotations at most sites. → [effects](effects.md#6-sendable-and-region-based-isolation)
- **Sandboxed, name-declaring macros**: cacheable, cross-compilation-safe metaprogramming. → [metaprogramming](metaprogramming.md#takeaways-as-options)
- **Closures-to-data by macro** (`#Predicate`): serializable, translatable expression trees without changing the language. → [metaprogramming](metaprogramming.md#code-reflection-closures-as-data)
- **`unsafe expr` as a trust boundary marker**. → [verification](verification.md#2-auditing-unsafety-strict-memory-safety)
- **Subset-not-dialect embedded mode** with costs "scoped to their actual usage". → [runtime](runtime.md#4-targets)
- **Language modes plus per-feature upcoming flags** for migrations. → [tooling](tooling.md#7-source-compatibility-language-modes-and-upcoming-features)

## What to leave (options)

- **ARC as the universal default**: atomic counts everywhere, leaked cycles, silent CoW copies, lifetimes the optimizer may shorten. → [memory](memory.md#13-what-can-still-go-wrong)
- **A colour without polymorphism** (`async` without `reasync`). → [effects](effects.md#9-effects-as-function-colours)
- **Requirements invisible in types** (task-locals as DI). → [effects](effects.md#10-task-local-values-as-dependency-injection)
- **Syntax-only macros** for a language that wants derived types from types (mapped types). → [metaprogramming](metaprogramming.md#9-scorecard)
- **A bidirectional constraint solver with overloading and literal polymorphism** that can time out. → [type-system](type-system.md#type-checker-performance)
- **Permanent dialects by build setting** (`-default-isolation MainActor`). → [effects](effects.md#7-swift-6-data-race-safety-and-the-62-approachable-concurrency-changes)

## Questions it raises

- Ownership added after the fact took Swift from 2023 to beyond 2026 and is still incomplete (lifetimes, linear types). Would a language that starts with ownership, or with purely immutable values plus RC reuse, avoid most of that machinery?
- Swift's region analysis gives "unique ownership for concurrency" without types; `Disconnected<T>` (SE-0538) then puts it back into a type. Which of the two should a new language expose?
- Swift chose one thrown type to avoid "nearly all of the complexity of sum types". A language with first-class unions and row-typed effects would not face that trade-off; does it then need typed throws at all?
- SwiftUI shows that exact static tree types are viable at scale, and also what they cost (type-check time, opaque errors). How should typed JSX hide its types?
- `#Predicate` shows code reflection can be a library macro over syntax. For closure serialization across stages, is a syntax-level capture enough, or does the language need typed core terms?
- Distributed actors serialize calls, not closures, and require code to be deployed already. Is that a constraint or a feature for deploy-time vs run-time stages?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md): structs/enums/classes/actors/protocols, numbers and text, ADTs, optionals, literal protocols, associated types, parameter packs, `some`/`any`, integer generics, key paths, result builders and property wrappers, absence of dependent/refinement types, ownership and isolation in function types, soundness, type-checker performance
- [metaprogramming.md](metaprogramming.md): (lack of) type-level computation, synthesized conformances and `Codable`, compile-time evaluation (`@section`, literal expressions, `@const`), macros and their sandbox, result builders and SwiftUI's typed trees, `Mirror`, `#Predicate`/`#Expression`, dynamic member lookup, scorecard
- [effects.md](effects.md): `throws`, typed throws, `rethrows`, `defer`, `async`/`await`, structured concurrency, cancellation, actors and isolation, `Sendable` and regions, Swift 6 and 6.2 approachable concurrency, `AsyncSequence`, colours, task-locals as DI, distributed actors
- [runtime.md](runtime.md): pipeline (AST, SIL/OSSA, LLVM), generics by witness tables vs specialization, ABI stability and library evolution, targets (Apple, Linux, Windows, Android, Wasm, Embedded), interop (C, Objective-C, C++, Java, JavaScript), serialization, distributed actors, performance evidence
- [memory.md](memory.md): ARC as implemented, side tables, lifetime regimes, CoW, exclusivity, ownership features, closures, cycles, resources, concurrency, escape hatches, Embedded and Wasm, the six Rosetta tasks
- [verification.md](verification.md): compiler-enforced properties, strict memory safety audit, run-time checks, testing, external verifiers
- [tooling.md](tooling.md): SwiftPM and Swift Build, swift-format, SourceKit-LSP, swift-testing, DocC, the evolution process, language modes and upcoming features

## Sources

All fetched 2026-12-20. Each page lists the sources it used in detail.

- The Swift Programming Language, swift-book `main` (revision history: "Updated for Swift 6.4", 2026-09-14): all 47 chapters downloaded; read in full for these pages: Memory Safety, Automatic Reference Counting, Closures, Concurrency, Error Handling, Macros, Opaque and Boxed Protocol Types, Generics (incl. Implicit Constraints), Deinitialization, Declarations (parameter modifiers), The Basics (Memory Safety), Revision History; consulted by search: Enumerations, Protocols, Attributes, Types, Expressions, Statements, Initialization. https://github.com/swiftlang/swift-book
- Swift Evolution repository (proposals 0001–0574 status lines tabulated; proposals cited on each page read in the sections listed there; visions: embedded-swift, memory-safety, approachable-concurrency, macros, webassembly). https://github.com/swiftlang/swift-evolution
- Compiler repository `main`: CHANGELOG (6.0–6.5 read), `docs/OwnershipManifesto.md`, `docs/SIL/*.md`, `docs/OptimizationTips.rst`, `docs/LibraryEvolution.rst`, `docs/Distributed.md`, `docs/WebAssembly.md`, `docs/GenericsManifesto.md`, `include/swift/Basic/Features.def`, diagnostics tables, `stdlib/public/SwiftShims/swift/shims/RefCount.h`, `stdlib/public/runtime/Exclusivity.cpp`. https://github.com/swiftlang/swift
- GitHub releases (6.4.4, 2026-12-16): https://github.com/swiftlang/swift/releases
- Release posts: [6.2](https://www.swift.org/blog/swift-6.2-released/), [6.3](https://www.swift.org/blog/swift-6.3-released/), [6.4](https://www.swift.org/blog/swift-6.4-released/)
- Embedded Swift documentation: https://docs.swift.org/embedded/documentation/embedded
- Lifetime dependencies: [pitch #3](https://forums.swift.org/t/pitch-3-compile-time-lifetime-dependency-annotations/84968) and draft PR swiftlang/swift-evolution#3145

**Not read in full:** the ownership manifesto beyond the exclusivity sections; SE-0390, SE-0414, SE-0447, SE-0458, SE-0467, SE-0527 beyond their motivation/solution/design sections cited; the C++ interop visions; the swift-testing vision; the Swift Forums review threads except those linked.
