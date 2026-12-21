# Swift: runtime, compilation and interop

Back to [overview](overview.md).

Swift compiles ahead of time through its own high-level IR, **SIL** (Swift Intermediate Language, kept in **OSSA** form, Ownership SSA, through the mandatory passes and part of optimization), to LLVM IR and native code. Generics compile once to code that takes type metadata and **witness tables** (per-conformance tables of function pointers) at run time, and are **specialized** (monomorphized) when the optimizer can see both the definition and the concrete type; Embedded Swift requires full specialization. Apple platforms have had a stable ABI since Swift 5 and libraries can opt into **library evolution** (resilience: layouts and code hidden behind run-time queries so a library can change without recompiling clients). Targets in December 2026: Apple platforms, Linux, Windows, Android (official SDK since 6.3), WebAssembly (official SDK since 6.2) and bare-metal Embedded Swift (experimental). Interop covers C, Objective-C, C++ (bidirectional), Java (swift-java) and JavaScript (JavaScriptKit, on Wasm). Closures cannot be serialized; distributed actors serialize method calls.

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled. No compiler was run.

## 1. Compilation pipeline and IRs

**(real, [SIL.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/SIL.md))**

```
- The parser constructs an AST from Swift source code.
- The type checker (SEMA) type-checks the AST and annotates it with type information.
- SILGen generates *raw SIL* from an AST. ...
- A series of mandatory optimization passes are run over the raw SIL both to perform required
  optimizations and to emit language-specific diagnostics. ... produce *canonical SIL*.
- General optimization passes run over the canonical SIL ...
- IRGen lowers canonical SIL to LLVM IR.
- The LLVM backend applies LLVM optimizations, runs the LLVM code generator and emits binary code.
```

Many language rules are enforced on SIL, not on the AST: definite initialization, static exclusivity, the move checker for `~Copyable` and `consume`, lifetime-dependence checking for `~Escapable`, region-based isolation (`sending`), `@_noAllocation`/`@_noLocks` performance checks, and Embedded restrictions. This is why many of Swift's newer diagnostics come from `DiagnosticsSIL.def`.

| Stage | Form | Notes |
| --- | --- | --- |
| Parse | swift-syntax tree (the new Swift parser, also used by macros) / AST | Macros expand here (out of process) |
| Sema | Typed AST | Constraint-solver type checking |
| SILGen | Raw SIL in OSSA | Explicit `copy_value`, `destroy_value`, `begin_borrow`, `begin_access` |
| Mandatory passes | Canonical SIL | Diagnostics and required transforms (always run, even at `-Onone`) |
| Optimizer | SIL (OSSA, then lowered to plain SSA) | Inlining, specialization, ARC optimization, devirtualization, closure specialization, stack promotion |
| IRGen | LLVM IR | Lays out types, emits metadata, witness tables, runtime calls |
| LLVM | Object code | Standard LLVM backends |

Modules are compiled per file or with **whole-module optimization** (WMO, required in Embedded Swift); `@inlinable` and `@export(implementation)` (SE-0497, 6.3) expose bodies across modules for specialization; `@specialized(where ...)` (SE-0460, 6.3) pre-specializes generic functions for named types. **(real, [SE-0460](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0460-specialized.md))**

```swift
extension Sequence where Element: BinaryInteger {
  @specialized(where Self == [Int])
  func sum() -> Double {
    reduce(0) { $0 + Double($1) }
  }
}
```

## 2. Generics: witness tables vs specialization

An unspecialized generic function receives, for each type parameter, a pointer to the type's **metadata** (with a **value witness table**: size, alignment, copy, destroy, move) and one **protocol witness table** per conformance requirement. **(real, [OptimizationTips.rst](https://github.com/swiftlang/swift/blob/main/docs/OptimizationTips.rst))**

> The Swift compiler emits one block of concrete code that can perform `MySwiftFunc<T>` for any `T`. The generated code takes a table of function pointers and a box containing `T` as additional parameters. ... If the generic function's definition is visible to the optimizer and the concrete type is known, the Swift compiler will emit a version of the generic function specialized to the specific type.

| Strategy | When | Cost |
| --- | --- | --- |
| Dictionary passing (metadata + witness tables) | Default ABI; across resilient module boundaries; when the type is not known statically | Indirect calls, values of unknown size handled by pointer ("address-only") |
| Specialization | Optimizer sees body and concrete types (same module, WMO, `@inlinable`, `@specialized`) | Code size |
| Existential (`any P`) | Values of varying type at run time | Boxing + witness table dispatch |
| Full specialization only | Embedded Swift | No separate compilation of generics; "library code providing generic types and functions will be required to provide function bodies as serialized SIL" ([embedded vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/embedded-swift.md)) |

Generic type metadata is instantiated lazily at run time and cached; protocol conformances are looked up at run time for `as?` casts. Swift is thus one of the few languages that supports separately compiled, polymorphic generics over unboxed values of unknown size, at the cost of a runtime that knows about types.

## 3. ABI stability and library evolution

Swift 5.0 (2019) stabilized the ABI on Apple platforms, so the runtime and standard library ship with the OS. Library evolution (SE-0260, `-enable-library-evolution`) lets a library add stored properties, cases and methods without recompiling clients: "Last year's apps should work with this year's library. Next year's apps should work with this year's library." ([LibraryEvolution.rst](https://github.com/swiftlang/swift/blob/main/docs/LibraryEvolution.rst)).

| Annotation | Effect |
| --- | --- |
| (default, resilient module) | Clients access struct layout, enum cases, class fields through run-time queries |
| `@frozen` | Layout fixed forever; clients may inline field access and switch exhaustively |
| `@inlinable`, `@usableFromInline` | Body becomes part of the ABI, specializable by clients |
| `@backDeployed(before:)` (SE-0376) | Embed a copy of a new function for older OS versions |
| `@abi(...)` (SE-0476) | Keep an old mangled ABI while changing the source signature |
| `.swiftinterface` files | Textual module interfaces readable by newer compilers (module stability, 5.1) |

On non-Apple platforms the runtime is shipped with the application (static or dynamic); ABI stability is not promised there. Embedded Swift disables library evolution ("intentionally unsupported long-term").

## 4. Targets

| Target | Status (2026-12-20) | Notes |
| --- | --- | --- |
| macOS, iOS, tvOS, watchOS, visionOS | Primary | ABI-stable runtime in the OS; `@available(anyAppleOS 26.0, *)` in 6.4 |
| Linux (glibc, static musl SDK) | Supported | Official toolchains; Static Linux SDK |
| Windows (x86-64, ARM64) | Supported | |
| Android | Official Swift SDK since 6.3; built with NDK 30 in 6.4 | Integrates via swift-java/JNI |
| WebAssembly (`wasm32-unknown-wasip1`, `-threads`) | Official SDK on swift.org since 6.2 ("Swift 6.2 gains support for WebAssembly") | Linear memory, wasi-libc; `wasm64` unsupported by WASI; often built with Embedded Swift for size |
| Embedded (ARM, RISC-V, bare metal, `-target ...-none`) | "experimental and rapidly developing" ([introduction](https://docs.swift.org/embedded/documentation/embedded/introduction)) | No reflection, no library evolution, full specialization; existentials and `any Error` since 6.4 |
| FreeBSD, OpenBSD | Community ports (`docs/OpenBSD.md`) | |

Cross-compilation uses Swift SDKs (SE-0387). Platform support is graded by an accepted policy, SP-0001 "Swift Platform Support Tiers", which requires each platform to have an owner.

## 5. Evaluation strategy

Strict, call-by-value, with value types copied (logically) and reference types shared. Arguments are passed `borrowing` by default at the ABI level (the callee does not own them) except initializers and setters, which take `consuming` arguments ([SE-0377](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0377-parameter-ownership-modifiers.md)). `lazy` properties and `@autoclosure` give opt-in laziness. Global variables are initialized lazily and thread-safely on first access (script-mode top-level variables excepted). Errors are returned through a dedicated register, not unwound.

## 6. Memory

ARC with compiler-inserted, optimized atomic reference counting; value types with copy-on-write; opt-in ownership (`~Copyable`, `~Escapable`, `borrowing`/`consuming`). Details, costs and the six Rosetta tasks are in [memory.md](memory.md).

## 7. Interop

### C and Objective-C

C headers are imported through Clang modules: functions, structs, enums, macros (simple ones), pointers as `Unsafe*Pointer`. Objective-C classes map to Swift classes (Apple platforms only, not Embedded). Exporting to C: `@c` functions and enums (SE-0495, 6.3), optionally checked against an existing header with `@implementation`. **(sketch; the custom-name form `@c(MyLibrary_callFromC)` is from the Swift 6.3 release post)**

```swift
@c(MyLibrary_callFromC)
func callFromC() { ... }
```

### C++

Bidirectional since Swift 5.9: C++ types, templates (instantiated), methods, `std::vector`/`std::string` usable from Swift; Swift types and functions exposed through generated headers ([visions: using C++ from Swift / Swift from C++](https://github.com/swiftlang/swift-evolution/blob/main/visions/using-c%2B%2B-from-swift.md)). Swift 6.4 "bridges C++20's `std::span` with Swift's `Span`" (6.4 release post); `SafeInteropWrappers` (experimental) generates `Span`-taking overloads from `__counted_by` and lifetime annotations in C/C++ headers.

### Java

swift-java provides a `swift-java` tool and libraries to call Java from Swift (wrapping Java classes as Swift types over JNI) and to expose Swift to Java over JNI or the JDK's FFM API (Panama), with Maven artifacts `org.swift.swiftjava:swiftkit-core` (JNI) and `swiftkit-ffm` ([README](https://github.com/swiftlang/swift-java)). Swift 6.4 extended it to async and throwing protocol and callback wrappers, `Runnable` mapping for closures and Java record types (6.4 release post).

### JavaScript (on Wasm)

JavaScriptKit gives dynamic access to JS objects from Swift compiled to Wasm, and the experimental BridgeJS plugin generates typed bindings both ways, including `.d.ts` output. **(real, [JavaScriptKit README](https://github.com/swiftwasm/JavaScriptKit))**

```swift
import JavaScriptKit

let document = JSObject.global.document
var div = document.createElement("div")
div.innerText = "Hello from Swift!"
_ = document.body.appendChild(div)

@JS class Greeter {
    @JS var name: String
    @JS init(name: String) { self.name = name }
    @JS func greet() -> String { return "Hello, \(name)!" }
}
```

```javascript
const greeter = new exports.Greeter("World");
console.log(greeter.greet()); // "Hello, World!"
```

Swift 6.4's release post claims "safe bridging up to 40 times faster than earlier dynamic bridging". Closures passed to JS need manual `release()` ([memory.md §15](memory.md#15-other-targets)). Swift does not compile to JavaScript source; the browser path is Wasm plus JS glue.

## 8. Serialization of values and closures

Values: `Codable` (compiler-synthesized `init(from:)`/`encode(to:)`, format chosen by the `Encoder`), [metaprogramming.md §2](metaprogramming.md#2-derived-structural-types-compiler-synthesized-conformances). There is no canonical binary encoding and no content hashing of values in the language.

Closures: not serializable. A closure is a function pointer and an opaque context; there is no way to obtain its code or captures. The only code-as-data path is a macro that captures syntax at compile time (`#Predicate`, `#Expression`), restricted to a whitelist of expression forms ([metaprogramming.md §6](metaprogramming.md#code-reflection-closures-as-data)).

### Distributed actors serialize calls, not closures

A `distributed actor` is location-transparent: its `distributed func`s may be invoked on a remote instance through a user-supplied `DistributedActorSystem`, which encodes the call target (a mangled method identifier), arguments (subject to the system's `SerializationRequirement`, e.g. `Codable`) and the result. A remote reference "is just a normal heap object" with `id`, `actorSystem` and an executor, and "User-declared stored properties are never backed by memory on a remote ref" ([Distributed.md](https://github.com/swiftlang/swift/blob/main/docs/Distributed.md)). **(sketch)**

```swift
distributed actor Worker {
  typealias ActorSystem = ClusterSystem            // e.g. swift-distributed-actors
  distributed func resize(_ image: ImageRef, to size: Size) async throws -> ImageRef { ... }
}
let worker = try Worker.resolve(id: someID, using: system)  // may be remote
let out = try await worker.resize(img, to: .thumbnail)       // encoded call, not a shipped closure
```

What crosses the wire is "call method M on actor ID with these encoded arguments"; the code must already be deployed on the receiving node. Swift 6.5 adds `resignRemoteID` for remote references (SE-0548).

## 9. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Generic code is specialized when definition and type are visible; otherwise dispatch through tables | [OptimizationTips.rst](https://github.com/swiftlang/swift/blob/main/docs/OptimizationTips.rst) | Design statement, no numbers |
| `@specialized` "restores the performance of the specialized version ... (less a check and branch of the calling type)" | SE-0460 | Design statement |
| RC operations took 32% of Swift programs' run time (2018 measurements) | Choi et al., PACT 2018 ([memory.md §16](memory.md#16-performance-evidence)) | Old compiler |
| Full runtime + stdlib "around 5MB" on large OSes; Embedded "Hello World" "a few hundred bytes" | Embedded vision and docs | Vendor claims, size only |
| Wasm JS bridging "up to 40 times faster" | Swift 6.4 release post | Vendor claim, no methodology |
| Debug builds and dSYMs "shrink significantly" in 6.4 | Swift 6.4 release post | Qualitative |

No neutral, recent benchmark comparing Swift against Rust, C++ or a GC'd language was read for this page; the Swift repository's `benchmark/` suite tracks regressions without publishing comparisons.

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| A high-level ownership-aware IR (SIL/OSSA) below the AST | Ownership, exclusivity, lifetime and isolation checks as dataflow; optimizations aware of semantics | A second large IR to maintain |
| Dictionary-passing generics with optional specialization | Separate compilation, stable ABI, unboxed values of unknown size | Runtime metadata; slow unspecialized paths; size of runtime |
| Specialization-only mode (Embedded) | Tiny binaries, no metadata | No separate compilation of generics; reflection gone |
| Library evolution as opt-in resilience | OS-shipped libraries evolve without breaking apps | Indirection everywhere unless `@frozen`/`@inlinable` |
| Wasm via linear memory + JS bridge | Same memory model everywhere | Two heaps in the browser, manual release of cross-heap closures |
| Calls, not closures, across the network (distributed actors) | Typed, versionable RPC | Code must be pre-deployed; no shipping of computations |

## Sources

All fetched 2026-12-20.

- [SIL.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/SIL.md) (pipeline, OSSA lowering), [Ownership.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/Ownership.md), [OptimizationTips.rst](https://github.com/swiftlang/swift/blob/main/docs/OptimizationTips.rst), [LibraryEvolution.rst](https://github.com/swiftlang/swift/blob/main/docs/LibraryEvolution.rst), [Distributed.md](https://github.com/swiftlang/swift/blob/main/docs/Distributed.md), [WebAssembly.md](https://github.com/swiftlang/swift/blob/main/docs/WebAssembly.md), [ABIStabilityManifesto.md](https://github.com/swiftlang/swift/blob/main/docs/ABIStabilityManifesto.md) (skimmed)
- Proposals: SE-0260, 0336, 0344, 0376, 0377, 0387, 0460 (proposed solution), 0476, 0495, 0497, 0548. https://github.com/swiftlang/swift-evolution
- Visions: [embedded-swift.md](https://github.com/swiftlang/swift-evolution/blob/main/visions/embedded-swift.md), [webassembly.md](https://github.com/swiftlang/swift-evolution/blob/main/visions/webassembly.md), using-c++-from-swift.md (title and scope)
- Policy [SP-0001 Platform Support Tiers](https://github.com/swiftlang/swift-evolution/blob/main/policies/0001-platform-support-tiers.md)
- Release posts: [6.2](https://www.swift.org/blog/swift-6.2-released/), [6.3](https://www.swift.org/blog/swift-6.3-released/), [6.4](https://www.swift.org/blog/swift-6.4-released/); GitHub releases (6.4.4, 2026-12-16)
- [swift-java README](https://github.com/swiftlang/swift-java); [JavaScriptKit README](https://github.com/swiftwasm/JavaScriptKit)
- Embedded Swift docs: introduction, language subset, status. https://docs.swift.org/embedded/documentation/embedded
