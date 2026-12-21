# Swift: metaprogramming

Back to [overview](overview.md).

Swift has no type-level computation beyond generics, and its compile-time evaluation is limited to integer literal expressions. Its metaprogramming instead comes from four separate mechanisms: **macros** (Swift 5.9: syntax-tree transformers written in Swift against the swift-syntax library, compiled as separate programs and run by the compiler in a sandboxed process), **result builders** (closures of statements rewritten into nested typed calls; SwiftUI's typed view trees), **compiler-synthesized conformances** (`Codable`, `Equatable`, `Hashable`, `CaseIterable`), and **runtime reflection** (`Mirror`, type metadata, key paths). Foundation's `#Predicate` and `#Expression` macros turn closures into inspectable, serializable expression trees: the nearest Swift analogue to C# expression trees.

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled. No compiler was run.

## 1. Type-level computation

There is almost none. Associated types give type-level functions from a conforming type to another type (`C.Iterator.Element`); conditional conformances give type-level implication (`Array<T>: Equatable where T: Equatable`); parameter packs give typed variable-length lists ([type-system.md §5](type-system.md#parameter-packs-variadic-generics)). There are no conditional types, no mapped types, no type-level strings or arithmetic (`Vector<n + 1, T>` is not writable), no type families, and no way to compute a type from a value.

| TypeScript feature | Swift |
| --- | --- |
| `keyof T`, `T[K]` | Key paths, one at a time; no enumeration |
| Mapped type `{ [K in keyof T]: F<T[K]> }` | Only by macro: an attached member macro reads the declaration's stored properties and emits a new struct |
| Conditional type `T extends U ? X : Y` | Overloads + constrained extensions (resolved per call site, not as a type) |
| Template literal types | None |
| `infer` | Generic inference at call sites only |
| Literal types | None ([type-system.md §4](type-system.md#4-optionals-unions-and-literals)) |

## 2. Derived structural types: compiler-synthesized conformances

The compiler derives implementations of a few protocols from a type's stored properties or cases: `Equatable` and `Hashable` (SE-0185), `Comparable` for enums, `CaseIterable`, `RawRepresentable`, `Codable` (SE-0166/0167), `Sendable` (inferred for non-public structs/enums whose members are `Sendable`), and `BitwiseCopyable` (inferred, SE-0426). The derivation is a fixed set built into the compiler; users cannot add a new derivable protocol except with a macro. **(sketch)**

```swift
struct User: Codable, Hashable {        // encode/decode, ==, hash(into:) synthesized
  var id: Int
  var name: String
  var tags: [String] = []
  enum CodingKeys: String, CodingKey {  // optional: rename or omit fields
    case id, name = "display_name", tags
  }
}
let json = try JSONEncoder().encode(User(id: 1, name: "A"))
```

`Codable` synthesis produces a nested `CodingKeys` enum (one case per stored property) plus `init(from:)` and `encode(to:)`. The encoding format is chosen at run time by the `Encoder`, so the same synthesis serves JSON, property lists and user formats. Since Swift 6.3 decoding errors print paths like `Path: [0].address.city.birds[1].name` (SE-0489). `Codable` relies on reflection-free generated code, but Embedded Swift still lists it as unavailable ("Standard library types that rely on the above [existentials], for example `Codable`, are not allowed", [Embedded docs](https://docs.swift.org/embedded/documentation/embedded/languagesubset)).

## 3. Compile-time execution

User Swift code cannot run at compile time in the compiler. What exists:

| Mechanism | Status (2026-12-20) | What it evaluates |
| --- | --- | --- |
| Macro implementations | Shipping (5.9) | Arbitrary Swift, but in a separate sandboxed plugin process, over syntax only (§4) |
| `@section` / `@used` with constant initializers | SE-0492, Swift 6.3 | Literals, tuples, `@convention(c)` function references placed into a binary section |
| Literal expressions (`1 << 12`, `16 * pageSize`) | SE-0531 accepted; experimental flag `LiteralExpressions` | Integer arithmetic on standard library integer types, folded at compile time; accepted in `@section` initializers, enum raw values, integer generic arguments |
| `@const` values and parameters | SE-0359 "Build-Time Constant Values": **returned for revision**; experimental `CompileTimeValues` flag on `main` | Declared "build-time constant" properties, extractable by tools |
| Constant folding, specialization in the optimizer | Always | Not user-visible guarantees |

Literal expressions as proposed. **(real, [SE-0531](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0531-literal-expressions.md))**

```swift
@section("__DATA,config") let pageSize = 4 * 1024
@section("__DATA,config") let bufferSize = 16 * pageSize

enum Permissions: Int {
  case read    = 1 << 0
  case write   = 1 << 1
  case execute = 1 << 2
}

let schemaRowSize = 32
let buffer: InlineArray<(2 * schemaRowSize), UInt8>
```

SE-0531 rejects user-defined operators even when a standard one would match: "If lookup resolves to a user-defined overload, the expression is rejected", to keep "the fold consistent with runtime execution".

## 4. Macros

### Design

A macro is declared in a library with a signature and an external implementation; the implementation is a type in a separate **macro target** that conforms to a role protocol and transforms swift-syntax trees. The compiler loads the implementation as a **compiler plugin**, sends it the macro's syntax, receives new syntax, and type-checks the result. From the book. **(real, TSPL Macros § Macro Expansion)**

```
The compiler finds the places in the code where you call a macro,
and loads the external binary that implements those macros.
For each macro call, the compiler passes part of the AST to that macro's implementation.
...
- The AST passed to a macro implementation contains only the AST elements that represent the macro,
  not any of the code that comes before or after it.
- The macro implementation runs in a sandboxed environment
  that prevents it from accessing the file system or the network.
```

The macro vision explains why a separate program: macro implementations are "host" programs, compiled for the machine running the compiler, while their expansions are compiled for the target; and swift-syntax "does not promise a stable API", so different macros may in principle depend on different versions ([macros vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/macros.md)). SE-0382 states the sandbox is "a security precaution and a practical way of encouraging macros to not depend on any state other than the specific macro expansion node", and that future needs will extend the expansion context, "which also provides a mechanism for the compiler to track what information the macro actually queried".

### An expression macro

Declaration **(sketch, following the book's `@OptionSet` declaration form `public macro OptionSet<RawType>() = #externalMacro(module: "SwiftMacros", type: "OptionSetMacro")`)**:

```swift
@freestanding(expression)
public macro fourCharacterCode(_ s: String) -> UInt32 =
        #externalMacro(module: "MyProjectMacros", type: "FourCharacterCode")
```

Implementation. **(real, TSPL Macros)**

```swift
public struct FourCharacterCode: ExpressionMacro {
    public static func expansion(
        of node: some FreestandingMacroExpansionSyntax,
        in context: some MacroExpansionContext
    ) throws -> ExprSyntax {
        guard let argument = node.argumentList.first?.expression,
              let segments = argument.as(StringLiteralExprSyntax.self)?.segments,
              segments.count == 1,
              case .stringSegment(let literalSegment)? = segments.first
        else {
            throw CustomError.message("Need a static string")
        }
        let string = literalSegment.content.text
        guard let result = fourCharacterCode(for: string) else {
            throw CustomError.message("Invalid four-character code")
        }
        return "\(raw: result) as UInt32"
    }
}
```

`let magicNumber = #fourCharacterCode("ABCD")` expands to `1145258561 as UInt32`. String interpolation into `ExprSyntax` acts as quasi-quotation (code written as a template with holes); there is no hygiene beyond `context.makeUniqueName(_:)`.

### Roles

| Role | Spelling | Produces | Proposal |
| --- | --- | --- | --- |
| Expression | `@freestanding(expression)`, `#m(...)` | An expression | SE-0382 |
| Declaration | `@freestanding(declaration)` | Declarations at the use site | SE-0397 |
| Peer | `@attached(peer, names: ...)` | Declarations beside the annotated one | SE-0389 |
| Member | `@attached(member, names: ...)` | Members inside a type | SE-0389 |
| Member attribute | `@attached(memberAttribute)` | Attributes on each member | SE-0389 |
| Accessor | `@attached(accessor)` | `get`/`set`/observers: stored becomes computed | SE-0389 |
| Extension | `@attached(extension, conformances: ...)` | Extensions and conformances | SE-0402 |
| Body | `@attached(body)` | A function body (original may be replaced; type-checked only after expansion) | SE-0415, 6.0 |
| Code item, preamble | — | Experimental only (`CodeItemMacros`, `PreambleMacros` in `Features.def`) | — |

Peer and member macros must declare the `names:` they introduce, so the compiler can do name lookup without expanding every macro.

### What a macro can see

Only syntax: the attached declaration (for attached macros) or the argument expressions. No types, no other declarations, no conformances, no semantic information. An attached member macro on `struct User` sees the text of `User`'s properties, including their written types, but cannot ask whether `Address` is `Codable`. This is the deliberate trade-off that allows caching and parallel expansion. Arguments are type-checked against the macro signature before expansion, so a macro gets typed inputs at the boundary but cannot query those types.

### Costs

Macro implementations depend on swift-syntax, which used to be compiled from source in every project that used a macro; Swift 6.2's release notes say "SwiftPM now supports pre-built swift-syntax dependencies, completely eliminating an expensive build step", and 6.3 adds prebuilt swift-syntax for shared macro libraries. Plugins run as separate processes per expansion batch; how much this costs per build is not published (**unverified**).

### Notable macros in the ecosystem

| Macro | Role | Does |
| --- | --- | --- |
| `@Observable` (Observation, SE-0395) | member, memberAttribute, extension | Rewrites stored properties into tracked accessors; replaced `ObservableObject` |
| `@Model` (SwiftData) | member, memberAttribute, extension | Makes a class persistable (below) |
| `#Predicate`, `#Expression` (Foundation) | expression | Closure to expression tree (§7) |
| `#expect`, `#require`, `@Test`, `@Suite` (swift-testing) | expression, peer | Captures sub-expression values for failure messages; test discovery |
| `@DebugDescription` (SE-0440) | member | Generates LLDB summaries |
| `#isolation` (SE-0420) | expression | The caller's actor, as a default argument |

SwiftData's `@Model` declaration shows the role list a real macro needs. **(real, [SwiftData `Model()`](https://developer.apple.com/documentation/swiftdata/model()))**

```swift
@attached(member, conformances: Observable, PersistentModel, Sendable,
  names: named(_$backingData), named(persistentBackingData), named(schemaMetadata), named(init),
         named(_$observationRegistrar), named(_SwiftDataNoType), named(access), named(withMutation))
@attached(memberAttribute)
@attached(extension, conformances: Observable, PersistentModel, Sendable)
macro Model()
```

## 5. Result builders and SwiftUI's typed view trees

A result builder is a type with static `buildBlock`, `buildOptional`, `buildEither(first:)`/`(second:)`, `buildArray`, `buildExpression`, `buildLimitedAvailability` methods. Applied to a closure (`@ViewBuilder`), the compiler rewrites the statement list into calls to them, so each statement's static type flows into the result type. SwiftUI's current `ViewBuilder` declarations. **(real, [SwiftUI `ViewBuilder`](https://developer.apple.com/documentation/swiftui/viewbuilder), declarations as published 2026-12-20)**

```swift
static func buildBlock<each Content>(repeat each Content) -> TupleView<(repeat each Content)>
static func buildEither<TrueContent, FalseContent>(first: TrueContent) -> _ConditionalContent<TrueContent, FalseContent>
static func buildEither<TrueContent, FalseContent>(second: FalseContent) -> _ConditionalContent<TrueContent, FalseContent>
static func buildIf<Content>(_ content: Content?) -> Content?
```

So a body encodes the **exact tree** in its type. **(sketch)**

```swift
struct Card: View {
  var showBadge: Bool
  var body: some View {
    VStack {
      Text("Title")
      if showBadge { Image(systemName: "star") } else { Text("-") }
      Text("Footer").bold()
    }
  }
}
// Card.Body is (roughly):
// VStack<TupleView<(Text, _ConditionalContent<Image, Text>, Text)>>
// (`.bold()` on Text returns Text; most modifiers wrap: ModifiedContent<Text, SomeModifier>)
```

`some View` hides that type from the reader but not from the compiler; the framework diffs trees by type structure, so a view whose type changes is replaced, not updated. The `AnyView` docs state the cost of erasing it: "Whenever the type of view used with an AnyView changes, the old hierarchy is destroyed and a new hierarchy is created for the new type." **(real, [SwiftUI `AnyView`](https://developer.apple.com/documentation/swiftui/anyview))**

| Property | Consequence |
| --- | --- |
| Static structure in the type | Identity and diffing from types; no keys needed for fixed structure; `if` becomes `_ConditionalContent` |
| Exact children counts | Older SDKs had `buildBlock` overloads for a fixed maximum number of children (commonly cited as 10, **unverified** here); the current SDK uses parameter packs |
| Opaque result types | Callers never write the type; libraries can change it without breaking source |
| Type-check cost | Each body is a large single expression for the constraint solver; deep bodies are a common source of "unable to type-check this expression in reasonable time" (well known, not measured here) |
| Error messages | Refer to `some View`, generic `ModifiedContent<...>` and `_ConditionalContent` |
| Dynamic lists | `ForEach(data) { ... }` with identity from `Identifiable`; only the element type is static |

Compared with typed JSX whose element type is the exact literal tree: SwiftUI does carry the exact tree shape and leaf types in the static type, but not literal values (a `Text("Title")` is just `Text`), not attribute names (modifiers are method calls, typed by return type), and not an inspectable value of the tree at run time (no public reflection of a `View`'s children).

## 6. Runtime type and code reflection

### Type reflection

Every type has run-time **metadata** (size, alignment, value witness table, field names and types for nominal types, conformance records) unless stripped. `Mirror` exposes a value's children. **(real, [Swift `Mirror`](https://developer.apple.com/documentation/swift/mirror))**

```swift
struct Point {
    let x: Int, y: Int
}
let p = Point(x: 21, y: 30)
print(String(reflecting: p))
// Prints "▿ Point
//           - x: 21
//           - y: 30"
```

| Can | Cannot |
| --- | --- |
| Iterate stored properties of a value (labels + values as `Any`) | Set properties (Mirror is read-only) |
| Get a type's name (`String(describing: T.self)`), dynamic type (`type(of:)`) | Enumerate a type's methods or its conformances |
| Cast with `as?` to a protocol at run time (conformance lookup) | Construct a value of a type from its metadata |
| Get key paths' debug descriptions | List a type's key paths |

Opt-in reflection metadata and custom reflection attributes (SE-0379, SE-0385) were both **returned for revision**. Embedded Swift drops `Mirror` entirely ("Mirror (runtime reflection) | No, intentionally unsupported long-term"). Cross-language reflection of fields is what `swift-java`, LLDB and `dump` use; there is no stable public API for metadata beyond `Mirror` and `MemoryLayout`.

### Code reflection: closures as data

Swift closures are opaque at run time. The only way to inspect code is to capture it as syntax at compile time with a macro. Foundation's `#Predicate` does exactly that. **(real, [Foundation `Predicate`](https://developer.apple.com/documentation/foundation/predicate))**

```swift
let messagePredicate = #Predicate<Message> { message in
    message.length < 100 && message.sender == "Jeremy"
}
```

"Even though you write the predicate using a closure, the macro transforms that closure into a predicate when you compile. The code in the closure isn't run as part of your program." The expansion is a tree of `PredicateExpressions` values. **(real, swift-foundation `PredicateMacroLanguageOperatorTests.swift`)**

```swift
// #Predicate<Object, Object> { inputA, inputB in inputA && inputB }  expands to:
Foundation.Predicate<Object, Object>({ inputA, inputB in
    PredicateExpressions.Foundation::build_Conjunction(
        lhs: PredicateExpressions.Foundation::build_Arg(inputA),
        rhs: PredicateExpressions.Foundation::build_Arg(inputB)
    )
})
// inputA?.foo  becomes  build_flatMap(build_Arg(inputA)) { build_KeyPath(root: build_Arg($0), keyPath: \.foo) }
```

The result is `Sendable` and `Codable` ("You can safely encode and decode predicates, pass predicates across concurrency boundaries, and load a predicate from a file"), evaluable in memory, and translatable (SwiftData turns it into SQL; `NSPredicate(_:)` converts). `#Expression<Input, Output>` (SF-0006) generalizes to non-boolean results. The macro only knows syntax, so it rejects what it cannot translate. **(real, `PredicateMacro.swift` diagnostic strings)**

```
The '<op>' operator is not supported in this predicate
Optional chaining is not supported here in this predicate. Use the flatMap(_:) function explicitly instead.
Global functions are not supported in this predicate
Tuples are not supported in this predicate
Predicate body may only contain one expression
Switch expressions are not supported in this predicate
```

Comparison with C# expression trees: C# lets the *type checker* decide that a lambda assigned to `Expression<Func<T,bool>>` becomes data, for any expression the language supports. Swift does it in a library macro over syntax, so the set of supported forms is the macro's whitelist, the tree is built by generic `build_*` functions that the type checker then checks, and member access becomes key paths.

## 7. Other DSL hooks

| Hook | Since | Use |
| --- | --- | --- |
| `@dynamicMemberLookup` with `subscript(dynamicMember: String)` | SE-0195, 4.2 | Untyped member access (Python interop, JSON) |
| `@dynamicMemberLookup` with `subscript(dynamicMember: KeyPath<T, V>)` | SE-0252, 5.1 | **Typed** forwarding: a wrapper exposes the wrapped type's properties; SE-0484 (6.5) allows extra arguments |
| `@dynamicCallable` | SE-0216, 5.0 | `x(a, b)` on a value |
| `callAsFunction` | SE-0253, 5.2 | Callable values |
| Custom operators with precedence groups | 1.0 | Operator DSLs (and type-checker cost) |
| String interpolation (`ExpressibleByStringInterpolation`) | 5.0 | Typed templates (SQL with bound parameters, logging with privacy levels) |
| Regex literals + `RegexBuilder` result builder | 5.7 | Typed captures |
| Property wrappers | 5.1 | Storage policies (`@State`, `@TaskLocal`) |

Typed member forwarding with key paths. **(sketch)**

```swift
@dynamicMemberLookup
struct Logged<T> {
  var value: T
  subscript<V>(dynamicMember kp: KeyPath<T, V>) -> V { print("read \(kp)"); return value[keyPath: kp] }
}
let u = Logged(value: User(id: 1, name: "A"))
u.name          // type-checked: String; u.nmae is a compile error
```

## 8. Limits

| Limit | Effect |
| --- | --- |
| Macros are syntactic | Cannot derive from types, conformances or other files |
| Macros are sandboxed, deterministic by convention | No reading schema files or network at build time (a Prisma-like generator needs a SwiftPM build plugin instead) |
| No compile-time evaluation of user functions | Tables, parsers, IAM policies cannot be computed during compilation except by macro implementations |
| Synthesis is closed | Only the compiler's fixed list of derivable protocols; others need macros |
| Reflection is read-only and partial | No generic serialization of arbitrary values without `Codable` |
| Result builders have fixed hooks | No access to names of bound variables or source text |

## 9. Scorecard

| Goal | Swift | Why |
| --- | --- | --- |
| Dependent types | **None** | Integer generic parameters only; no type-level arithmetic or predicates |
| Mapped types | **None in the type system; Partial by macro** | Key paths name one field; a member/peer macro can generate a derived struct from a declaration's syntax |
| Runtime type reflection | **Partial** | `Mirror` reads fields and enum cases; metadata exists for every type (except Embedded); no methods, no construction, opt-in metadata proposals returned |
| Runtime code reflection | **Partial (by macro)** | Closures are opaque; `#Predicate`/`#Expression` capture a whitelisted subset as `Codable` expression trees |
| Literal types | **None** | `ExpressibleBy…Literal` types literals by context but literal values never enter types |
| Derived structural types | **Partial** | Fixed set of synthesized conformances (`Codable`, `Hashable`…); arbitrary derivation through attached macros, syntax-only |

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Macros as sandboxed out-of-process plugins | Security, caching, cross-compilation, each macro its own dependency set | Syntax only; build-time cost of the syntax library; no semantic queries |
| Macros must declare introduced names | Name lookup without expansion; IDE and incremental build friendliness | More ceremony per macro |
| Result builders that keep each statement's type | Exact static tree types (SwiftUI) | Huge types, slow type checking, opaque errors |
| Opaque result types over builders | Tree types hidden from users and API | Debugging shows `some View` |
| Closures-to-data by macro (`#Predicate`) | Serializable, translatable queries, no language change | Whitelist of supported syntax; different semantics from ordinary closures |
| Closed, compiler-known derivation (`Codable`) | Fast, predictable | Cannot be extended without macros |

## Sources

All fetched 2026-12-20.

- The Swift Programming Language: Macros (read in full), Attributes (`attached`, `freestanding`, `resultBuilder`, `propertyWrapper`, `dynamicMemberLookup`, `dynamicCallable`), Opaque and Boxed Protocol Types. https://github.com/swiftlang/swift-book
- [Macros vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/macros.md) (sections "Macro definitions via a separate program", roles)
- Proposals (status checked): SE-0166/0167 (Codable), SE-0185, SE-0195, SE-0216, SE-0252, SE-0253, SE-0258, SE-0289, SE-0359 (returned), SE-0379 and SE-0385 (returned), SE-0382 ("Sandboxing macro implementations"), SE-0389, SE-0394, SE-0395, SE-0397, SE-0402, SE-0415, SE-0420, SE-0440, SE-0484, SE-0489, SE-0492 (`@section`), SE-0531 (literal expressions, read through "Literal expressions"). https://github.com/swiftlang/swift-evolution
- [Features.def](https://github.com/swiftlang/swift/blob/main/include/swift/Basic/Features.def) (`CodeItemMacros`, `PreambleMacros`, `CompileTimeValues`, `LiteralExpressions`)
- swift-foundation: [SF-0006 `#Expression`](https://github.com/swiftlang/swift-foundation/blob/main/Proposals/0006-expression-macro.md), `Sources/FoundationMacros/PredicateMacro.swift` (diagnostics), `Tests/FoundationMacrosTests/PredicateMacro*Tests.swift` (expansions)
- Apple developer documentation (DocC JSON): SwiftUI `ViewBuilder` (+ `buildBlock`, `buildEither`, `buildIf` declarations), `AnyView`, `TupleView`; Swift `Mirror`; SwiftData `Model()`; Foundation `Predicate`
- [Embedded Swift status](https://docs.swift.org/embedded/documentation/embedded/status) (Mirror, Codable)
- [Swift 6.2](https://www.swift.org/blog/swift-6.2-released/) and [6.3](https://www.swift.org/blog/swift-6.3-released/) release posts (prebuilt swift-syntax)
