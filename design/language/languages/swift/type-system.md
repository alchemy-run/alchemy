# Swift: type system

Back to [overview](overview.md).

Swift's type system is nominal (types are identified by their declared names) with structural tuples and function types, generics constrained by **protocols** (Swift's type classes: interfaces with associated types, default implementations and retroactive conformance), and two ways to hide a concrete type: **opaque** `some P` (one hidden type, fixed per declaration, statically dispatched) and **existential** `any P` (a box that may hold any conforming type, dynamically dispatched). It has algebraic data types (enums with payloads), optionals instead of null, variadic generics (parameter packs, 5.9), integer generic parameters (6.2), typed throws (6.0), and ownership in the types through suppressible protocols (`~Copyable`, `~Escapable`; see [memory.md](memory.md#6-linearity-affinity-uniqueness-in-the-types)). It has no dependent types, no refinement types, no higher-kinded types, no union or intersection types beyond protocol compositions, and no literal (singleton) types. Its type checker is a constraint solver over overloads and literals that can take exponential time.

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled. Compiler message strings marked "template" come from `include/swift/AST/DiagnosticsSema.def` on `main` (2026-12-20). No compiler was run.

## 1. Values and data

Five kinds of nominal type, split by semantics. A **value type** is copied on assignment (logically); a **reference type** is shared.

| Kind | Semantics | Inheritance | Notes |
| --- | --- | --- | --- |
| `struct` | Value | No | Memberwise initializer synthesized; `mutating` methods; may be `~Copyable` |
| `enum` | Value | No | Cases with payloads; `indirect` for recursion; may be `~Copyable` |
| `class` | Reference, ARC | Single | `final`, `open`; `deinit`; identity (`===`) |
| `actor` | Reference, isolated | No | State accessible only from the actor's executor ([effects.md](effects.md#5-actors-and-isolation)) |
| `protocol` | Constraint / existential | Protocols refine protocols | Associated types, `Self` requirements |

Tuples `(Int, label: String)` and function types `(Int) async throws(E) -> String` are structural. There is no anonymous record type with named fields beyond labelled tuples, and tuples cannot conform to protocols (an experimental `TupleConformances` feature exists, `Features.def`).

## 2. Numbers and text

| Type | Meaning |
| --- | --- |
| `Int`, `UInt` | Word-sized; overflow **traps** (`&+`, `&*` wrap) |
| `Int8`…`Int64`, `UInt8`…`UInt64`, `Int128`/`UInt128` (SE-0425, 6.0) | Fixed width |
| `Float16`, `Float`, `Double`, `Float80` (x86) | IEEE 754 |
| `Decimal` | Foundation, not stdlib |
| `String` | Unicode, a collection of `Character` (extended grapheme clusters); native UTF-8 storage |
| `Character`, `Unicode.Scalar`, `Substring`, `UTF8Span` (SE-0464) | |

There are no implicit numeric conversions: `let x: Double = someInt` is an error and `Double(someInt)` is required. There is no arbitrary-precision integer in the standard library (`StaticBigInt`, SE-0368, is only for literals). `String` indexing is by opaque `String.Index`, not integers, because characters are variable-width.

## 3. Algebraic data types and pattern matching

Enums are sum types; associated values are their payloads; `switch` must be exhaustive. **(real, TSPL Enumerations)**

```swift
enum Barcode {
    case upc(Int, Int, Int, Int)
    case qrCode(String)
}

switch productBarcode {
case let .upc(numberSystem, manufacturer, product, check):
    print("UPC : \(numberSystem), \(manufacturer), \(product), \(check).")
case let .qrCode(productCode):
    print("QR code: \(productCode).")
}
```

Recursive enums need `indirect`, which boxes the payload on the heap. **(real, TSPL Enumerations)**

```swift
indirect enum ArithmeticExpression {
    case number(Int)
    case addition(ArithmeticExpression, ArithmeticExpression)
    case multiplication(ArithmeticExpression, ArithmeticExpression)
}
```

Public enums of resilient libraries are non-exhaustive to clients (`@unknown default` required) unless `@frozen`; SE-0487 (6.2.3) added `@nonexhaustive` for non-resilient packages. `if`/`switch` are expressions since SE-0380 (5.9). Patterns cover tuples, enum cases, optionals (`x?`), type casts (`is`, `as`), ranges and `~=` overloads; there are no view patterns, no or-patterns that bind different shapes, and no pattern synonyms.

## 4. Optionals, unions and literals

### Optional

`T?` is `Optional<T>`, an enum with `.none` and `.some(T)`. The language adds `?.` chaining, `!` force-unwrap (traps on `nil`), `??`, `if let x`, `guard let x`. There is no null for non-optional types.

### No union or literal types

A value can be one of several types only through an enum, a protocol existential (`any P`), or `Any`. Protocol composition `P & Q` is the only intersection. There are no singleton literal types (`"GET"` as a type), no template-literal types and no type-level strings; integer generic parameters (§7) are the only values in types.

### Literal protocols

Literals are untyped until context picks a type that conforms to an `ExpressibleBy…Literal` protocol. This is how `let s: Set = [1, 2]`, `let u: URL = "..."` (with a user conformance) and SwiftUI's `Text("...")` work. **(sketch)**

```swift
struct Path: ExpressibleByStringLiteral {
  let segments: [String]
  init(stringLiteral value: String) { segments = value.split(separator: "/").map(String.init) }
}
let p: Path = "users/42/posts"     // the literal is typed by context
```

| Protocol | Literal |
| --- | --- |
| `ExpressibleByIntegerLiteral`, `ExpressibleByFloatLiteral`, `ExpressibleByBooleanLiteral` | `42`, `3.14`, `true` |
| `ExpressibleByStringLiteral`, `ExpressibleByUnicodeScalarLiteral`, `ExpressibleByExtendedGraphemeClusterLiteral` | `"x"` |
| `ExpressibleByStringInterpolation` | `"a \(b)"`: calls `appendInterpolation` overloads, so interpolation is typed and extensible |
| `ExpressibleByArrayLiteral`, `ExpressibleByDictionaryLiteral` | `[a, b]`, `[k: v]` |
| `ExpressibleByNilLiteral` | `nil` |
| Regex literals (SE-0354) | `/[a-z]+/` typed as `Regex<Substring>` with capture types inferred: `/(\d+)-(\d+)/` is `Regex<(Substring, Substring, Substring)>` |

The literal's value is not part of the type. `ExpressibleByStringInterpolation` gives a type-checked template mechanism (a SQL builder can accept `"... \(param)"` and receive parameters separately), but no compile-time access to the literal's characters.

## 5. Protocols, associated types and generics

A protocol lists requirements; a type conforms in its declaration or in an extension (retroactively, even for another module's type, which warns since SE-0364). Associated types make protocols type-level functions of the conforming type. **(real, TSPL Generics)**

```swift
protocol Container {
    associatedtype Item
    mutating func append(_ item: Item)
    var count: Int { get }
    subscript(i: Int) -> Item { get }
}

func allItemsMatch<C1: Container, C2: Container>
        (_ someContainer: C1, _ anotherContainer: C2) -> Bool
        where C1.Item == C2.Item, C1.Item: Equatable {
    ...
}
```

| Feature | Status |
| --- | --- |
| Protocol extensions with default implementations | Yes |
| Conditional conformance `extension Array: P where Element: P` | Yes (4.1) |
| Primary associated types `some Collection<Int>` | SE-0346, 5.7 |
| Same-type and conformance constraints in `where` | Yes |
| Overlapping conformances (one type conforming twice) | Forbidden |
| Isolated conformances `@MainActor P` | SE-0470, 6.2 |
| Higher-kinded types (`Functor<F>`), generic associated types | **No** (the [Generics Manifesto](https://github.com/swiftlang/swift/blob/main/docs/GenericsManifesto.md) files higher-kinded types and generic value parameters under "Maybe", the latter because it means "diving into dependent-typing") |
| Generic protocols `protocol P<T>` (parameters chosen by the user, not the conformer) | No (manifesto: "Unlikely") |

### Parameter packs (variadic generics)

SE-0393 (5.9) adds type and value packs: `each T` declares, `repeat` expands. **(real, SE-0393)**

```swift
func makePairs<each First, each Second>(
  firsts first: repeat each First,
  seconds second: repeat each Second
) -> (repeat Pair<each First, each Second>) {
  return (repeat Pair(each first, each second))
}
let pairs = makePairs(firsts: 1, "hello", seconds: true, 1.0)
// 'pairs' is '(Pair(1, true), Pair("hello", 2.0))'
```

Packs give typed heterogeneous lists of fixed length but not type-level iteration with computation: no pack indexing by a type-level number, no filtering, no mapping keys to new names. Pack iteration (`for x in repeat each xs`, SE-0408) exists at the value level.

## 6. Opaque `some` and existential `any`

`some P` names one concrete type chosen by the implementation and hidden from the caller; the compiler still knows its identity, so two calls return the same type and generic code specializes. `any P` is an **existential**: a box that can hold different conforming types at run time, dispatched through witness tables. **(real, TSPL Opaque Types)**

```swift
func makeTrapezoid() -> some Shape {
    let top = Triangle(size: 2)
    let middle = Square(size: 2)
    let bottom = FlippedShape(shape: top)
    let trapezoid = JoinedShape(
        top: top,
        bottom: JoinedShape(top: middle, bottom: bottom)
    )
    return trapezoid
}
```

Without `some`, the return type is `JoinedShape<Triangle, JoinedShape<Square, FlippedShape<Triangle>>>`: the book's motivation is that "Exposing detailed information about the creation of a shape allows types that aren't meant to be part of the ASCII art module's public interface to leak out." The same mechanism powers SwiftUI's typed view trees ([metaprogramming.md](metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees)).

| | `some P` | `any P` |
| --- | --- | --- |
| Identity of the type | Fixed per declaration, hidden | Varies per value |
| Dispatch | Static (specializable) | Dynamic (witness table) |
| Storage | The concrete value | Existential container (3-word inline buffer or heap box + metadata + witness tables) |
| Associated types usable | Yes, as opaque types | Only through opening (SE-0352) or constrained `any Collection<Int>` |
| As parameter | `func f(_ x: some P)` is sugar for a generic (SE-0341) | |
| Since | 5.1 (results), 5.7 (parameters) | `any` spelling 5.6 (SE-0335); required in a future mode |

Writing a bare protocol name as a type (`let x: P`) is still accepted; the `ExistentialAny` upcoming feature makes it an error in a future language mode (`Features.def`: `MIGRATABLE_UPCOMING_FEATURE(ExistentialAny, 335, LanguageMode::future)`).

## 7. Value (integer) generic parameters

SE-0452 (6.2) lets a generic parameter be an `Int` value. **(real, SE-0452)**

```swift
struct Vector<let count: Int, Element> { /*implementation TBD*/ }

struct Matrix<let columns: Int, let rows: Int> {
    var matrix: Vector<columns, Vector<rows, Double>>
}
print(Matrix<4, 3>.columns) // prints 4
```

It is the only value-level information in Swift types. The limits are deliberate (SE-0452's errors):

```swift
struct BadFoo<let x: Float> { } // Error, generic parameters of type Float not supported
let y: Array<2> // error, Array's Element is a type generic parameter
```

There is no arithmetic on type-level integers: `Vector<n + 1, T>` cannot be written in a signature. SE-0531 (accepted, behind `-enable-experimental-feature LiteralExpressions` at the time of reading) folds literal expressions like `InlineArray<(2 * schemaRowSize), UInt8>` when every operand is a compile-time constant, but not with generic parameters. No `where n > 0` constraints exist. `InlineArray<let count: Int, Element: ~Copyable>` (SE-0453) is the main user.

## 8. Key paths: typed first-class property references

`\Person.name` is a value of type `KeyPath<Person, String>`; `WritableKeyPath` and `ReferenceWritableKeyPath` refine it. Key paths compose (`\Person.address.city`), can include subscripts and optional chaining, are `Hashable`, and since SE-0249 convert to functions (`people.map(\.name)`). **(sketch)**

```swift
struct Person { var name: String; var age: Int }
let kp: WritableKeyPath<Person, Int> = \.age
var p = Person(name: "A", age: 1)
p[keyPath: kp] += 1
let sortKey: (Person) -> String = \.name            // SE-0249
func column<T, V>(_ k: KeyPath<T, V>) -> String { "\(k)" }   // SE-0369: CustomDebugStringConvertible
```

| Can do | Cannot do |
| --- | --- |
| Name a stored or computed property, subscript, optional chain, tuple element | Enumerate a type's key paths (no `allKeyPaths`) |
| Be stored, compared, hashed, appended | Refer to methods (SE-0479 "Method and Initializer Key Paths" was returned for revision) |
| Drive `@dynamicMemberLookup` with type checking (SE-0252) | Get the property *name* as a string reliably (description is debug-only) |
| Be `Sendable` when captures are (SE-0418) | Map over all fields of a type (no mapped types) |

Key paths are the closest Swift gets to TypeScript's `keyof T` / `T[K]`, but only for one property at a time and without enumeration.

## 9. Result builders and property wrappers

**Result builders** (SE-0289, 5.4) turn a closure body of statements into nested calls to `buildBlock`, `buildOptional`, `buildEither(first:)/(second:)`, `buildArray`, `buildExpression`, `buildLimitedAvailability`, preserving each branch's type. They are the DSL mechanism of SwiftUI and RegexBuilder (swift-testing's `#expect` is a macro instead). See [metaprogramming.md](metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees).

**Property wrappers** (SE-0258, 5.1) attach storage logic to a property: `@State var count = 0` expands to a private `_count: State<Int>` plus a computed `count` and a projected `$count`. **(sketch)**

```swift
@propertyWrapper struct Clamped<V: Comparable> {
  var range: ClosedRange<V>; var value: V
  var wrappedValue: V { get { value } set { value = min(max(newValue, range.lowerBound), range.upperBound) } }
  init(wrappedValue: V, _ range: ClosedRange<V>) { self.range = range; value = wrappedValue }
}
struct Volume { @Clamped(0...10) var level = 5 }
```

Since macros (5.9), many property-wrapper uses moved to attached macros (`@Observable` replaced `ObservableObject` + `@Published`), because a wrapper cannot see the enclosing type.

## 10. Dependent and refinement types: absent

Swift has no dependent types (types computed from run-time values), no refinement types (`Int where self > 0`), no type-level functions beyond associated-type projection, and no compile-time evaluation of user functions in types. The workarounds:

| Need | Swift idiom | Checked when |
| --- | --- | --- |
| Positive integer | `struct Positive { init?(_ x: Int) }` (smart constructor) | Run time, once |
| Non-empty array | A struct with `first` + `rest` | Compile time, by construction |
| Vector length in type | `InlineArray<n, T>` / `Vector<let n: Int, T>` | Compile time, literal `n` only |
| State machine states | Phantom generic parameter, or `~Copyable` state types consumed by transitions | Compile time |
| Units | Phantom types (`Measurement<UnitLength>` in Foundation) | Compile time |
| Invariants | `precondition`, `assert` | Run time (trap) |

`~Copyable` state machines give a form of typestate. **(sketch)**

```swift
struct Draft: ~Copyable { consuming func submit() -> Submitted { Submitted() } }
struct Submitted: ~Copyable { consuming func approve() -> Approved { Approved() } }
struct Approved {}
let d = Draft(); let s = d.submit(); _ = d.submit()   // error: 'd' consumed more than once
```

## 11. Ownership and isolation in the types

Ownership is carried by suppressible protocols and parameter modifiers ([memory.md §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)); concurrency safety by `Sendable` (a marker protocol: "values of this type may cross isolation domains") and by isolation attributes on functions and types (`@MainActor`, `isolated` parameters, `@isolated(any)` function types, `sending`). Function types record more than parameters and result:

```swift
typealias Handler = @MainActor @Sendable (sending Request) async throws(HTTPError) -> Response
```

**(sketch)** Each attribute is part of the type and checked at conversion: isolation, sendability, `sending`, `async`, the thrown type, escapability (`@escaping`), and convention (`@convention(c)`). Linear `@once`/`@callable(once)` would add call-count (SE-0571, in review).

## 12. Soundness and known holes

Swift is memory-safe and type-safe in its safe subset, but several gaps are documented or acknowledged.

| Hole | Nature |
| --- | --- |
| Force unwrap `!`, `as!`, `try!`, array index, integer overflow | Trap at run time (safe, but partial functions) |
| `unsafe` APIs, `unowned(unsafe)`, `@unchecked Sendable`, `nonisolated(unsafe)` | Explicit opt-outs; audited only with `-strict-memory-safety` |
| `@preconcurrency` imports | Downgrade isolation errors to warnings or run-time checks (SE-0423) |
| Class covariance of `Self` and overriding | Checked, with some historic soundness bugs fixed by language-mode changes |
| Existential self-conformance | `any P` does not conform to `P` (except `Error` and `@objc` protocols): a known expressiveness gap, not unsoundness |
| Type checker | No formal semantics or soundness proof; the compiler's `docs/TypeChecker.md` describes an implementation |

### Type-checker performance

Swift's constraint solver must resolve overloaded operators, literals that can be any `ExpressibleBy…` type, and implicit conversions together, and can blow up exponentially. The compiler gives up with (template, `expression_too_complex`):

```
error: the compiler is unable to type-check this expression in reasonable time; try breaking up the expression into distinct sub-expressions
```

Similar messages exist for conformance checking ("... in reasonable time") and switch exhaustiveness. Flags `-solver-expression-time-threshold=` and `-solver-memory-threshold=` bound the search (`FrontendOptions.td`). The usual fix is an explicit type annotation. This is a direct consequence of combining overloading, literal polymorphism and bidirectional inference; the trade-off is the price of `let x = a + b * 2.0` reading naturally.

## Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Opaque result types (`some P`) | Hide large generic types without boxing; keeps static dispatch | Type identity tied to the declaration; errors mention `some View` rather than the real type |
| Existentials as an explicit opt-in (`any P`) | Cost of dynamic dispatch visible in the source | Two spellings to learn; `any P` doesn't conform to `P` |
| Literal protocols | Domain types written as literals; typed interpolation | Literal value never reaches the type; inference cost |
| Integer generic parameters | Fixed-size arrays and matrices in the type | Without arithmetic or constraints, far from dependent types |
| Parameter packs | Typed heterogeneous lists, variadic builders | No type-level computation over packs |
| Key paths | Typed property references as values | No enumeration, no names, no mapped types |
| Typestate through `~Copyable` | Protocol states checked by the compiler | Every transition consumes and returns a new value |

## Sources

All fetched 2026-12-20.

- The Swift Programming Language (swift-book `main`, updated for Swift 6.4): The Basics, Enumerations, Generics, Protocols, Opaque and Boxed Protocol Types, Types (reference), Generic Parameters and Arguments, Attributes (propertyWrapper, resultBuilder). https://github.com/swiftlang/swift-book
- Swift Evolution proposals (statuses checked in the repo): SE-0335 (`any`), SE-0341 (opaque parameters), SE-0346 (primary associated types), SE-0352 (implicitly opened existentials), SE-0354 (regex literals), SE-0364 (retroactive conformance warning), SE-0368, SE-0380, SE-0393 (parameter packs, proposed solution), SE-0408, SE-0418, SE-0425, SE-0452 (integer generics, proposed solution and errors), SE-0453, SE-0464, SE-0470, SE-0479 (returned), SE-0487, SE-0531 (literal expressions), SE-0571 (in review). https://github.com/swiftlang/swift-evolution
- [Generics Manifesto](https://github.com/swiftlang/swift/blob/main/docs/GenericsManifesto.md) (section headings "Maybe": generic value parameters, higher-kinded types; "Unlikely": generic protocols)
- [TypeChecker.md](https://github.com/swiftlang/swift/blob/main/docs/TypeChecker.md) (constraint solver, overloading)
- [DiagnosticsSema.def](https://github.com/swiftlang/swift/blob/main/include/swift/AST/DiagnosticsSema.def), [Features.def](https://github.com/swiftlang/swift/blob/main/include/swift/Basic/Features.def), `FrontendOptions.td` (solver thresholds)
