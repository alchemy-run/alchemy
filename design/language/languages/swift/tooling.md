# Swift: tooling and stability policy

Back to [overview](overview.md).

Swift ships one toolchain containing the compiler, the package manager (SwiftPM, whose build engine became Swift Build by default in 6.4), a formatter (`swift format`, since 6.0), the language server (SourceKit-LSP), a test library (swift-testing, alongside XCTest), the DocC documentation compiler and LLDB. The language changes through an open **evolution process** (pitch → proposal → public review → decision by a steering group), and source compatibility is managed with **language modes** (`-language-mode 5` / `6`) plus per-feature **upcoming-feature flags** that opt into the next mode's behaviour early. There is no content-addressed codebase; code is files in packages resolved by semantic versions.

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled.

## 1. Build and packages: SwiftPM

A package is a directory with a `Package.swift` manifest written in Swift. Targets are libraries, executables, tests, macros (built for the host) and plugins. **(sketch, after the macros vision's manifest)**

```swift
// swift-tools-version: 6.2
import PackageDescription
import CompilerPluginSupport

let package = Package(
  name: "Infra",
  platforms: [.macOS(.v15)],
  dependencies: [
    .package(url: "https://github.com/swiftlang/swift-syntax.git", from: "602.0.0"),
  ],
  targets: [
    .macro(name: "InfraMacros", dependencies: [.product(name: "SwiftSyntaxMacros", package: "swift-syntax")]),
    .target(name: "Infra", dependencies: ["InfraMacros"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny"), .defaultIsolation(MainActor.self)]),
    .testTarget(name: "InfraTests", dependencies: ["Infra"]),
  ]
)
```

| Feature | Since |
| --- | --- |
| Git URL dependencies, semantic versions, `Package.resolved` lockfile | 3.0+ |
| Build tool and command plugins (sandboxed like macros) | SE-0303/0332 |
| Macro targets | SE-0394, 5.9 |
| Package registry (auth, publish, search) | SE-0378, 0391, 0536 (6.5) |
| Per-target language mode | SE-0435, 6.0 |
| Package traits (feature flags) | SE-0450, 6.1 |
| Swift SDKs for cross-compilation | SE-0387, 6.1 |
| Warning control settings | SE-0480, 6.2 |
| Prebuilt swift-syntax for macros | 6.2 / 6.3 |
| Swift Build engine | Preview in 6.3, default in 6.4 ("your projects build the same way on Linux, macOS, and Windows") |
| SBOM generation (SPDX, CycloneDX) | SE-0509, 6.4 |
| Compilation caching | SE-0547, 6.5 |

Xcode uses its own build system for app projects and reads packages. Build scripts and code generation are plugins; there is no general-purpose build-time Swift evaluation outside plugins and macros.

## 2. Formatter and linting

`swift format` ships in the toolchain since Swift 6 (the [swift-format](https://github.com/swiftlang/swift-format) project); it formats and has a `lint` subcommand, configured with a `.swift-format` JSON file, and is built on swift-syntax. SwiftLint is the common third-party linter. Compiler warnings can be grouped and controlled per declaration with `@diagnose(Group, as: error|warning|ignored)` (SE-0522, 6.4), per file with `default @diagnose` (SE-0478), or per target in SwiftPM (SE-0480).

## 3. Editor: SourceKit-LSP

SourceKit-LSP is the official Language Server Protocol implementation, bundled in the toolchain; it uses SourceKit (the compiler as a service) for semantic features and swift-syntax for syntactic ones, and supports SwiftPM, compilation databases and (via build server protocol) other build systems. The VS Code extension is on the Open VSX Registry since 6.4, so it runs in non-Microsoft VS Code forks (6.4 release post). Macro expansions can be viewed inline ("Expand Macro" refactoring).

## 4. Testing: swift-testing and XCTest

swift-testing (in the toolchain since Swift 6.0) uses macros: `@Test` functions (free functions, async, throwing), `@Suite` types, `#expect` and `#require` that capture sub-expression values, traits (tags, time limits, conditions), parameterized tests with `arguments:` (run in parallel by default). **(sketch)**

```swift
import Testing

@Test("Policies are least privilege", arguments: [Role.reader, .writer])
func leastPrivilege(role: Role) throws {
  let policy = try #require(Policy.infer(for: role))
  #expect(policy.actions.count <= role.maxActions)   // on failure prints both sides' values
}
```

| Recent addition | Proposal |
| --- | --- |
| Warning issues (`severity: .warning`), `Test.cancel()`, image attachments | ST-0012…0017, 0020 (6.3) |
| `XCTAssert` inside swift-testing and `#expect` inside XCTest | ST-0021 (6.4) |
| `CustomTestReflectable`, repeating test cases from `swift test` | ST-0022, ST-0024 (6.4) |
| HTML coverage report | SE-0501 (6.5) |

There is no built-in property-based testing or fuzzing harness in swift-testing (parameterized tests take explicit argument collections); libFuzzer integration exists in the compiler (`-sanitize=fuzzer`, [libFuzzerIntegration.md](https://github.com/swiftlang/swift/blob/main/docs/libFuzzerIntegration.md)), and Address/Thread/Undefined sanitizers are supported.

## 5. Documentation: DocC

DocC compiles Markdown documentation comments plus `.docc` catalogs (articles, tutorials) into a static site or JSON (the format apple.com and swift.org serve). Swift 6.3 added experimental Markdown output, per-page static HTML for crawlers, and code-block annotations (6.3 release post). The Swift book itself is a DocC catalog (`TSPL.docc`), and Swift 6.4 open-sourced the standard library's documentation content.

## 6. The evolution process

Every "substantial design change" goes through "the creation of a *proposal document* ... usually developed and discussed in a forums thread called a *pitch*; and an *open review* of the proposal by the community at large, after which the evolution workgroup decides what to do with it" ([process.md](https://github.com/swiftlang/swift-evolution/blob/main/process.md)). Decisions belong to the Core Team or a delegated steering group (Language, Platform, Ecosystem) or workgroup. Outcomes: accepted, accepted with modifications, returned for revision, rejected.

Status snapshot of the repository on 2026-12-20 (574 numbered proposals): SE-0571 (`@once`) finished review 2026-12-17; SE-0573/0574 are in review into January 2027; examples of returned-for-revision proposals relevant to this research are SE-0359 (`@const`), SE-0379/0385 (reflection metadata), SE-0479 (method key paths); SE-0533 (`@Reasync` macro) was rejected. Accepted features usually ship first behind an experimental flag (`-enable-experimental-feature X`), sometimes for years: lifetime dependencies were first pitched in early 2024, already back `Span` (shipped in 6.2) inside the standard library, and had their third pitch in February 2026 without a review being scheduled.

Implementation and documentation are separate: the book lags the proposals. TSPL (updated for 6.4) does not cover `~Escapable`, `Span`, `InlineArray`, `sending`, `nonisolated(nonsending)` or `@concurrent` (a search of the book source for those terms found no matches on 2026-12-20).

## 7. Source compatibility, language modes and upcoming features

A **language mode** is a compiler setting that selects source-incompatible behaviour (SE-0441 formalized the term; `-language-mode` aliases `-swift-version`). Modes in use: 5 and 6; older 4 and 4.2 remain accepted. Modules in different modes interoperate.

An **upcoming feature** is one future-mode change that can be enabled early, one at a time (SE-0362): `-enable-upcoming-feature X` or SwiftPM `.enableUpcomingFeature("X")`, and code can test `#if hasFeature(X)`. The list in the compiler on `main` ([Features.def](https://github.com/swiftlang/swift/blob/main/include/swift/Basic/Features.def)):

| Upcoming feature | Proposal | Mode |
| --- | --- | --- |
| `StrictConcurrency`, `RegionBasedIsolation`, `GlobalConcurrency`, `InferSendableFromCaptures`, `IsolatedDefaultValues`, `DynamicActorIsolation`, `DisableOutwardActorInference`, `GlobalActorIsolatedTypesUsability`, `ImplicitOpenExistentials`, `ConciseMagicFile`, `ForwardTrailingClosures`, `BareSlashRegexLiterals`, `DeprecateApplicationMain`, `ImportObjcForwardDeclarations`, `NonfrozenEnumExhaustivity` | various | 6 (on by default in Swift 6 mode) |
| `ExistentialAny` | SE-0335 | future |
| `InternalImportsByDefault` | SE-0409 | future |
| `MemberImportVisibility` | SE-0444 | future |
| `InferIsolatedConformances` | SE-0470 | future |
| `NonisolatedNonsendingByDefault` | SE-0461 | future |
| `ImmutableWeakCaptures` | SE-0481 | future |
| `ObjCAsyncBridgeImmediateTask` | — | future |

Optional, non-mode features: `StrictMemorySafety` (SE-0458) and `LibraryEvolution`. Migration tooling (SE-0486, 6.2) adds `:migrate` variants (`-enable-upcoming-feature X:migrate`, `-strict-memory-safety:migrate`) that emit fix-its for code that would change meaning.

Non-mode dialects also exist: `-default-isolation MainActor` (permanent per-module setting, SE-0466) and Embedded Swift (a subset, "not a dialect" per its vision). Some source breaks happen inside a mode when they fix unsoundness (e.g. the 6.4 forward-reference rule in closures, CHANGELOG).

## 8. AI and agent workflow

Nothing language-specific: no official model context server or agent API in the toolchain was found. Machine-readable surfaces an agent can use: SourceKit-LSP, swift-syntax (a full parser library in Swift), DocC JSON, compiler diagnostics in groups with stable identifiers (`[#DeprecatedDeclaration]` in messages, 6.4), `-strict-memory-safety` warnings as an audit trail, and `swift package describe --type json`.

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Manifest written in the language itself | Typed, refactorable build config | Manifest evaluation needs the compiler; sandboxing required |
| One toolchain with formatter, LSP, test, docs | No ecosystem fragmentation | Release coupling |
| Language modes + per-feature upcoming flags | Migrations one change at a time; mixed-mode dependency graphs | Many dialects in practice (flags, default isolation, Embedded) |
| Proposal-per-feature with public review | Recorded rationale for every feature (a research asset in itself) | Slow for large designs (ownership took 2023–2026 and continues); docs lag |
| Grouped diagnostics with source-level control | Precise suppression and escalation | Another configuration surface |

## Sources

All fetched 2026-12-20.

- [process.md](https://github.com/swiftlang/swift-evolution/blob/main/process.md) (evolution process), proposals SE-0303, 0332, 0362, 0378, 0387, 0391, 0394, 0409, 0435, 0441, 0444, 0450, 0466, 0470, 0478, 0480, 0486, 0501, 0509, 0522, 0536, 0547 (status lines). https://github.com/swiftlang/swift-evolution
- [Features.def](https://github.com/swiftlang/swift/blob/main/include/swift/Basic/Features.def) (upcoming, experimental and optional features), [Options.td](https://github.com/swiftlang/swift/blob/main/include/swift/Option/Options.td) (`-default-isolation`, `-strict-memory-safety`, `:migrate`)
- [CHANGELOG.md](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) (6.1–6.5)
- Release posts: [6.2](https://www.swift.org/blog/swift-6.2-released/), [6.3](https://www.swift.org/blog/swift-6.3-released/), [6.4](https://www.swift.org/blog/swift-6.4-released/)
- [swift-format README](https://github.com/swiftlang/swift-format) and [forum thread on `swift format` in 6.0](https://forums.swift.org/t/default-behavior-of-swift-format/74314)
- [macros vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/macros.md) (macro targets in manifests); [swift-testing vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/swift-testing.md) (outline only)
- swift-book `main` (searched for missing terms), [libFuzzerIntegration.md](https://github.com/swiftlang/swift/blob/main/docs/libFuzzerIntegration.md) (existence only)
