# Swift: verification

Back to [overview](overview.md).

Swift has no proof system, no contracts (preconditions are run-time `precondition`/`assert` calls) and no official static verifier. What it offers instead is a set of **compiler-enforced safety properties** (definite initialization, exclusivity, ownership, lifetimes, data-race freedom), an **audit mode** that makes every unsafe construct visible (`-strict-memory-safety`), run-time traps for the rest, and conventional testing tools. Research verifiers for Swift are small or experimental. This page is short because the material is.

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled.

## 1. What the compiler proves

These are checked on every build, as dataflow over SIL ([runtime.md §1](runtime.md#1-compilation-pipeline-and-irs)), and none can be turned into user-level theorems.

| Property | Check | Where enforced |
| --- | --- | --- |
| Every variable initialized before use | Definite initialization | Mandatory SIL pass |
| No overlapping modify access to the same variable (local storage) | Static exclusivity (SE-0176) | SIL; dynamic check for the rest ([memory.md §5](memory.md#the-law-of-exclusivity)) |
| `~Copyable` values not used after consume, not consumed twice | Move checker | SIL |
| `~Escapable` values don't outlive their sources | Lifetime dependence checker | SIL |
| No data races between isolation domains | `Sendable`, actor isolation, region analysis | Sema + SIL |
| No allocation / no locks in a function | `@_noAllocation`, `@_noLocks` (underscored, unofficial) | SIL performance diagnostics |
| Exhaustive `switch` | Space engine | Sema |
| SIL ownership invariants (no leak, no double free in generated code) | OSSA verifier | Compiler self-check, not user-facing |

## 2. Auditing unsafety: strict memory safety

SE-0458 (Swift 6.2) is not a verifier but a trust-boundary marker: with `-strict-memory-safety`, every use of an `@unsafe` declaration or type must be wrapped in `unsafe expr` or the compiler warns. **(real, [SE-0458](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0458-strict-memory-safety.md) via Swift 6.2 CHANGELOG)**

```swift
func evilMalloc(size: Int) -> Int {
  return unsafe Int(bitPattern: malloc(size)) // no warning
}
```

The memory-safety vision lists the five dimensions Swift aims at (lifetime, bounds, type, initialization, thread safety) and frames the strict mode as making unsafety auditable: grep for `unsafe` and you have the list of places a reviewer must check ([memory-safety vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/memory-safety.md)). The vision says the mode stays "an opt-in feature with no path toward becoming the default behavior in some future language mode", because the `Unsafe` pointer types "are the only way to work with contiguous memory in Swift today" outside the new `Span` family and because "Most C(++) APIs are unlikely to ever adopt the safety-related attributes". It also states that "Swift 6's strict concurrency checking extends Swift's memory safety guarantees to the last dimension" (thread safety). In 6.3, `Span.bytes` became `@unsafe` after the fact because padding bytes may be uninitialized (CHANGELOG 6.3): an example of the audit surface being refined by hand rather than derived from a model.

## 3. Run-time checks as evidence

`precondition`, `assert` (debug only), `assertionFailure`, `fatalError`, bounds and overflow traps, `unowned` traps, dynamic exclusivity checks, dynamic actor isolation checks (SE-0423), checked continuations (resume-twice trap). In `-Ounchecked` builds preconditions and overflow checks are removed. There is no `requires`/`ensures`/`invariant` syntax and no way to state a law (e.g. `Equatable` reflexivity) other than documentation and tests.

## 4. Testing

swift-testing and XCTest ([tooling.md §4](tooling.md#4-testing-swift-testing-and-xctest)), parameterized tests, sanitizers (Address, Thread, Undefined), libFuzzer integration. No property-based testing library ships with the toolchain; third-party libraries exist (not evaluated here).

## 5. External and research verifiers

A web search on 2026-12-20 found no established SMT-based verifier for Swift comparable to Verus or Prusti (Rust) or Dafny. Found: SwiftFormal (a GitHub project using `@Verify` with `#requires`/`#ensures` macros over compiler output; backend unclear), swift-formal (an experimental SIL-to-TLA+/Lean translator covering `Int64`, `UInt64`, `Bool`), and papers on verifying Swift-to-Java transpilation with Z3 or model checking. None was evaluated beyond its description. **Unverified** whether any academic group maintains a Swift front end for Viper or Boogie.

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Many safety properties as built-in dataflow checks | Strong guarantees with zero annotations for most code | Not extensible; properties are fixed by the compiler |
| `unsafe expr` as an explicit trust marker | A grep-able list of unchecked places | Audit only; nothing proves the unsafe code correct |
| Traps instead of undefined behaviour | Failures are detectable and deterministic | Partial functions remain everywhere |
| No contracts in the language | Simple surface | Verification needs an external tool with its own front end |

## Sources

All fetched 2026-12-20.

- [SE-0458](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0458-strict-memory-safety.md) (status, examples), [SE-0176](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0176-enforce-exclusive-access-to-memory.md), SE-0423
- [Memory safety vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/memory-safety.md) (outline and sections "Strictly-safe subset of Swift", "Auditability", "Should strict memory safety checking become the default?")
- [CHANGELOG.md](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) (6.2, 6.3); [SIL docs](https://github.com/swiftlang/swift/blob/main/docs/SIL/SIL.md); [UnderscoredAttributes.md](https://github.com/swiftlang/swift/blob/main/docs/ReferenceGuides/UnderscoredAttributes.md)
- Search results (descriptions only): [SwiftFormal](https://github.com/sorunokoe/SwiftFormal), [swift-formal](https://github.com/1amageek/swift-formal), [Formal Verification of Transcompiled Mobile Applications Using First-Order Logic](https://doi.org/10.3390/technologies13120580), [TC-Verifier](https://www.mdpi.com/2571-5577/8/3/60)
