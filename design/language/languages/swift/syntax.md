# Swift: syntax

Describes Swift **6.4** (6.4.4, released 2026-12-16), with forms from the in-development 6.5 changelog marked "6.5". Checked against the Language Reference of [The Swift Programming Language](https://docs.swift.org/swift-book/documentation/the-swift-programming-language/aboutthelanguagereference) ("Updated for Swift 6.4", swift-book `main`, revision 2026-09-14), whose chapters carry the formal grammar, and against Swift Evolution proposals and the compiler [CHANGELOG](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) for forms the book does not yet cover (packs, ownership, isolation, `Span`, `[n of T]`).

Back to [overview](overview.md). Labels: **(real)** = copied from the book, a proposal or the changelog (named); **(sketch)** = composed for this page from documented forms, not compiled. Grammar fragments are quoted from the book's grammar summaries. "Since 5.9" etc. names the release that shipped a form; unmarked forms predate Swift 5.

## 1. Lexical structure

### Comments

```swift
// line comment
/* block comment /* nested blocks are allowed, if balanced */ still a comment */

/// Documentation comment (Markdown), read by DocC and Quick Help.
/// - Parameter x: the input
/// - Returns: the doubled value
/// - Throws: never
func double(_ x: Int) -> Int { x * 2 }

/** Block documentation comment. */
// MARK: - Section   TODO:   FIXME:     (editor conventions, not syntax)
```

### Whitespace, semicolons and layout

Whitespace separates tokens and decides operator fixity (§9); otherwise it is ignored. Swift is not indentation-sensitive. Statements end at a newline; `;` is needed only between statements on one line.

```swift
let a = 1; let b = 2         // ';' separates statements on one line
let c = a +
        b                    // an expression continues across lines
let d = a
  .description               // a leading '.' continues the previous expression
```

The only layout rule with semantic weight is the closing `"""` of a multi-line string, whose indentation is stripped from every line (§2).

### Identifiers

```swift
let café = 1, π = 3.14, 😀 = "ok"   // Unicode letters, many symbols (grammar: identifier-head)
let _private = 0                    // leading '_' : conventionally internal even if public
// leading '__' is reserved for the compiler and standard library
let `class` = "kw"                  // backticks: use a keyword as an identifier
func `adds two numbers`() {}        // raw identifier with spaces (SE-0451, since 6.2)
let f = { $0 + $1 }                 // $0, $1 …: implicit closure parameters
@State var count = 0                // $count : property-wrapper projection (compiler-synthesized)
```

Naming conventions (API Design Guidelines, not enforced): `UpperCamelCase` for types and protocols, `lowerCamelCase` for everything else.

### Keywords

The complete list from the book (Lexical Structure, "Keywords and Punctuation"). **(real)**

```text
Declarations:  associatedtype borrowing class consuming deinit enum extension fileprivate
               func import init inout internal let nonisolated open operator precedencegroup
               private protocol public rethrows static struct subscript typealias var
Statements:    break case catch continue default defer do else fallthrough for guard if in
               repeat return switch throw where while
Expressions
 and types:    Any as await catch false is nil rethrows self Self super throw throws true try
Patterns:      _
'#' keywords:  #available #colorLiteral #else #elseif #endif #fileLiteral #if #imageLiteral
               #keyPath #selector #sourceLocation #unavailable
Contextual (identifiers outside their grammar position):
               associativity async convenience didSet dynamic final get indirect infix lazy
               left mutating none nonmutating optional override package postfix precedence
               prefix Protocol required right set some Type unowned weak willSet
```

Other contextual words that appear in later sections, from the grammar and proposals: `any` (5.6), `actor` (5.5), `macro` (5.9), `consume`, `copy`, `discard`, `each`, `repeat` (as pack expansion), `sending`, `isolated`, `unsafe` (6.2), `of` (in `[n of T]`, 6.2), `borrow`, `mutate` (accessors, 6.4), `yield`, `default` (file-level defaults, 6.5), `distributed`. Keywords other than `inout`, `var` and `let` may be used as parameter names without backticks. `#file`, `#line`, `#function`, `#column`, `#fileID`, `#filePath`, `#dsohandle`, `#warning`, `#error` were keywords before 5.9 and are now standard-library macros.

Reserved punctuation (cannot be custom operators):

```text
(  )  {  }  [  ]  .  ,  :  ;  =  @  #  &(prefix)  ->  `  ?  !(postfix)
```

## 2. Literals

A literal has no type of its own; context picks a type conforming to an `ExpressibleBy…Literal` protocol, else the default (`Int`, `Double`, `String`, `Bool`, `Regex`).

### Numbers

```swift
42  -17  1_000_000  007        // decimal; '_' separators; leading zeros ignored
0b1010  0o755  0xFF_FF         // binary, octal, hex
3.14  1.25e2  1.25e-2  6.02E23 // decimal float with fraction and/or exponent
0xFp2  0x1.8p-3                // hex float: 'p' power-of-two exponent is mandatory
let x: Int8 = 42               // typed by annotation
let y: Float = 1               // integer literal becomes a Float
let z = UInt64(1) << 40        // no literal suffixes: types come from context or conversion
```

There are no numeric suffixes (`42u`, `1.0f`) and no implicit numeric conversions.

### Booleans, nil, characters

```swift
true  false
nil                             // only for types conforming to ExpressibleByNilLiteral (Optional)
let ch: Character = "a"         // no character literal: a one-grapheme string literal, typed by context
let u: Unicode.Scalar = "\u{1F600}"
```

### Strings

```swift
"Hello, \(name)!"                       // interpolation: any expression in \( )
"Tab\there\nNewline \"quoted\" \\ \0 \u{2603}"  // escapes: \0 \\ \t \n \r \" \' \u{1-8 hex}
"""
    Multi-line: indentation up to the closing quotes is stripped.
    "Quotes" need no escaping. A trailing backslash \
    joins lines.
    """
#"Raw: \(not interpolated) \n stays"#   // extended delimiters
#"Interpolate with \#(value) in raw"#    // escape is '\' followed by the same number of '#'
###"Line 1\###nLine 2"###               // any number of '#' (real, Lexical Structure)
let textA = "Hello " + "world"           // concatenated at compile time (real)
```

Interpolation is typed and extensible (`ExpressibleByStringInterpolation` calls `appendInterpolation` overloads), so `"\(value, format: .hex)"` works when a type defines that overload.

### Regular expressions (since 5.7)

```swift
let digits = /\d+/                       // Regex<Substring>
let pair = /(\d+)-(\d+)/                 // Regex<(Substring, Substring, Substring)>: captures typed
let named = /(?<year>\d{4})-(?<month>\d{2})/   // match.year, match.month
let ws = #/ leading space and / slash/#  // extended delimiters
let multi = #/
  (?<key> \w+ ) \s* = \s* (?<value> .* )  # whitespace and comments ignored
  /#
```

A bare `/…/` may not start with a space or tab. The result-builder form (`Regex { OneOrMore(.digit) }`, module `RegexBuilder`) is a library DSL, not literal syntax.

### Collections, tuples, ranges

```swift
[1, 2, 3]                     // Array (default for array literals)
[]                            // empty array (type from context)
["a": 1, "b": 2]              // Dictionary
[:]                           // empty dictionary
let s: Set = [1, 2, 3]        // Set via ExpressibleByArrayLiteral
let fixed: [3 of Int] = [1, 2, 3]   // InlineArray (SE-0453/0483, since 6.2)
(1, "one")                    // tuple
(code: 404, reason: "Not Found")    // labelled tuple
()                            // the empty tuple, value of type Void
1...5      1..<5              // closed and half-open ranges
5...       ...5      ..<5     // one-sided ranges
[1, 2, 3,]                    // trailing commas everywhere in lists (SE-0439, since 6.1)
```

### Others

```swift
\Person.name   \.address.city   \[Int].count   \Person.friends[0].name?.count  // key paths (§17)
#colorLiteral(red: 1, green: 0, blue: 0, alpha: 1)   // playground literals
#fileLiteral(resourceName: "a.txt")   #imageLiteral(resourceName: "icon")
Duration.seconds(5)   .milliseconds(200)    // durations are library values, no literal form
```

There are no symbol/atom, byte-string or unit literals.

## 3. Bindings and declarations

```swift
let answer = 42                    // immutable binding (constant)
var count = 0                      // mutable variable
let pi: Double = 3.14159           // type annotation
let a = 1, b = 2, c: String = "x"  // several bindings
var x = 0, y = 0
let later: Int                     // declared, initialized exactly once before use (definite init)
if cond { later = 1 } else { later = 2 }

let (q, r) = (17 / 5, 17 % 5)      // tuple destructuring
let (_, second) = pair             // ignore a component
let point = (x: 1, y: 2); let (x: px, y: py) = point   // labelled destructuring (sketch)

weak var delegate: Delegate?       // weak reference (optional class type)
weak let parent: Node?             // weak let (SE-0481, since 6.3)
unowned let owner: Owner           // unowned reference (traps if used after deinit)
lazy var cache = buildCache()      // computed on first access (stored properties only)
static let shared = Store()        // type property (lazily initialized, thread-safe)
nonisolated(unsafe) var legacy = 0 // opt out of concurrency checking for a global (Swift 6)
```

Scoping is lexical; a block `{ }` opens a scope. Shadowing is allowed in inner scopes and, for optional unwrapping, in the same name:

```swift
let value: Int? = 5
if let value { print(value) }      // shorthand for `if let value = value` (SE-0345, since 5.7)
guard let value else { return }    // `value` is non-optional for the rest of the scope
let x = 1
do { let x = "shadowed"; print(x) }
```

`consume x` ends a local binding's lifetime early (SE-0366, 5.9); see §12. Global variables are lazily initialized on first use; top-level variables in `main.swift` are initialized in order.

### Properties: stored, computed, observed, wrapped

```swift
struct Temperature {
  var celsius: Double                            // stored
  var fahrenheit: Double {                       // computed get/set
    get { celsius * 9 / 5 + 32 }
    set { celsius = (newValue - 32) * 5 / 9 }    // implicit newValue; or `set(f) { … }`
  }
  var kelvin: Double { celsius + 273.15 }        // read-only computed (implicit get)
  var label = "" {
    willSet { print("will be \(newValue)") }     // observers on stored properties
    didSet  { print("was \(oldValue)") }
  }
  private(set) var reads = 0                     // setter less visible than getter
  @Clamped(0...100) var percent = 50             // property wrapper (§14)
}
var size: Int {                                  // effectful getter (SE-0310, since 5.5)
  get async throws { try await fetchSize() }
}
```

## 4. Functions

### Declarations and parameters

```swift
func greet(person: String) -> String { "Hello, \(person)!" }    // single expression: implicit return
greet(person: "Ana")                         // the label is the parameter name by default

func move(_ piece: Piece, from start: Square, to end: Square) {}  // external label, internal name
move(knight, from: .b1, to: .c3)             // full name: move(_:from:to:)

func connect(host: String, port: Int = 443, timeout: Duration = .seconds(5)) {}  // defaults
connect(host: "a.example")                   // default arguments may be omitted

func sum(_ xs: Int...) -> Int { xs.reduce(0, +) }   // variadic (an [Int] inside)
func log(_ items: Any..., separator: String = " ") {}  // several variadics allowed (SE-0284)

func swapTwo(_ a: inout Int, _ b: inout Int) { (a, b) = (b, a) }
swapTwo(&x, &y)                              // '&' marks an in-out argument

func nothing() {}                            // returns Void, i.e. ()
func fail() -> Never { fatalError("no") }    // never returns
@discardableResult func push(_ x: Int) -> Int { x }  // result may be ignored silently

func assertThat(_ cond: @autoclosure () -> Bool) {}   // argument expression wrapped in a closure
assertThat(x > 0)
func caller(file: String = #fileID, line: Int = #line) {}  // macros as default arguments
```

Parameter modifiers: `inout`, `borrowing`, `consuming` (§12), `sending` (§11), `isolated` (§11), `@escaping`, `@autoclosure`, `@Sendable`. Functions are overloaded by argument labels, parameter types and return type.

### Function types, closures, capture lists

```swift
let add: (Int, Int) -> Int = { a, b in a + b }        // closure; parameter types inferred
let typed = { (a: Int, b: Int) -> Int in return a + b }
let short: (Int, Int) -> Int = { $0 + $1 }            // implicit $0, $1
let plus: (Int, Int) -> Int = (+)                     // an operator as a function
[3, 1, 2].sorted(by: <)                               // operator passed directly
names.map { $0.uppercased() }                         // trailing closure
names.sorted { $0 < $1 }                              // the only argument: parentheses dropped
UIView.animate(withDuration: 0.3) {                   // multiple trailing closures (SE-0279, 5.3)
  view.alpha = 0
} completion: { _ in
  view.removeFromSuperview()
}
let value = [String] { "a" }                          // trailing closure after array type (SE-0508, 6.4)

lazy var asHTML: () -> String = { [unowned self] in self.render() }   // capture list
let handler = { [weak self, count = items.count] in                   // capture by expression
  guard let self else { return }                                      // rebinding self (SE-0365)
  self.update(count)
}
let task = { @MainActor in refreshUI() }              // attributes on a closure
let parse = { (s: String) throws(ParseError) -> Int in try parseInt(s) }  // typed-throwing closure
let fetch: () async throws -> Data = { try await load() }

func makeCounter() -> () -> Int {                     // returning a closure that captures a var
  var n = 0
  return { n += 1; return n }
}
func run(_ body: @escaping () -> Void) { queue.append(body) }  // may be stored: must be @escaping
```

### Nested and generic functions, methods, recursion

```swift
func outer() -> Int {
  func inner(_ x: Int) -> Int { x == 0 ? 0 : x + inner(x - 1) }   // local recursive function
  return inner(10)
}
func identity<T>(_ x: T) -> T { x }
func largest<T: Comparable>(_ xs: [T]) -> T? { xs.max() }
func describe(_ x: some CustomStringConvertible) -> String { x.description }  // opaque parameter (5.7)

struct Counter {
  var n = 0
  mutating func increment() { n += 1 }      // may modify self (value types)
  static func zero() -> Counter { Counter() }
  func callAsFunction(_ by: Int) -> Int { n + by }   // instances callable: counter(5) (SE-0253)
}
```

There is no partial application syntax and no pipeline operator; method references (`Counter.increment`, `xs.map(String.init)`) and key paths as functions (`users.map(\.name)`, SE-0249) cover common cases. Tail calls are not guaranteed.

## 5. Types

### Annotations and built-in types

```swift
let i: Int = 0            // Int, UInt (word size), Int8…Int64, UInt8…UInt64, Int128/UInt128 (6.0)
let d: Double = 0         // Float16, Float, Double, Float80 (x86)
let b: Bool = true
let s: String = ""        // Character, Substring, Unicode.Scalar
let v: Void = ()          // Void == ()
let n: Never              // uninhabited
let any: Any = 1          // any value;  AnyObject: any class instance
```

### Structural and sugared types

```swift
[Int]                      // Array<Int>
[String: Int]              // Dictionary<String, Int>
[5 of Int]   [_ of Int]    // InlineArray<5, Int>; count inferred with _ (since 6.2)
Int?                       // Optional<Int>
Int!                       // implicitly unwrapped optional (only as a declaration's type)
(Int, String)              // tuple;   (code: Int, msg: String) labelled tuple
(Int) -> String            // function type
(inout Int, borrowing T, consuming U, sending V) -> Void   // parameter modifiers in function types
() async throws(MyError) -> Int                            // effects in function types
@escaping @Sendable (Int) -> Void                          // function type attributes
@MainActor () -> Void   @isolated(any) () async -> Void    // isolation in function types
@convention(c) (Int32) -> Int32                            // C function pointer
Int.Type   P.Protocol   type(of: x)                        // metatypes
Self                       // the conforming / dynamic type in protocols, classes, extensions
_                          // type placeholder: let xs: [_] = [1, 2] (SE-0315, 5.6)
```

### Protocol-based types

```swift
P & Q                      // protocol composition (the only intersection type)
some P                     // opaque type: one hidden concrete type (results 5.1, params 5.7)
any P                      // existential box (spelling since 5.6; required under ExistentialAny)
any P & Q                  // existential of a composition
some Collection<Int>       // primary associated type constraint (SE-0346, 5.7)
any Collection<Int>        // constrained existential (SE-0353)
any P & ~Copyable          // existential that may hold noncopyable values
AnyObject                  // class-constrained existential
```

### Aliases and newtypes

```swift
typealias Handler = (Result<Data, Error>) -> Void
typealias Pair<T> = (T, T)                         // generic alias
typealias StringMap<V> = [String: V]
struct UserID: Hashable { let raw: Int }           // a newtype is just a one-field struct
```

### Generics, constraints, packs, integer parameters

```swift
struct Stack<Element> { var items: [Element] = [] }
func f<T: Hashable & Sendable, U>(_ t: T, _ u: U) where U: Collection, U.Element == T {}
extension Stack where Element: Equatable { func contains(_ e: Element) -> Bool { items.contains(e) } }
extension Array where Element == Int { var total: Int { reduce(0, +) } }

func g<T: ~Copyable>(_ t: borrowing T) {}          // suppressed default constraint (5.9 / 6.0)
struct Box<T: ~Copyable>: ~Copyable { var value: T }
extension Box: Copyable where T: Copyable {}       // conditional copyability

struct Vector<let count: Int, Element> {}          // integer generic parameter (SE-0452, 6.2)
```

Parameter packs (variadic generics, SE-0393, since 5.9). **(real, SE-0393)**

```swift
func makePairs<each First, each Second>(
  firsts first: repeat each First,
  seconds second: repeat each Second
) -> (repeat Pair<each First, each Second>) {
  return (repeat Pair(each first, each second))
}
```

```swift
func allEqual<each T: Equatable>(_ lhs: repeat each T, _ rhs: repeat each T) -> Bool {   // (sketch)
  for (l, r) in repeat (each lhs, each rhs) {        // pack iteration (SE-0408, since 6.0)
    if l != r { return false }
  }
  return true
}
struct Tuple<each Element> { var elements: (repeat each Element) }
```

### Kinds and type-level operators

There are no explicit kinds, no higher-kinded type parameters, no type-level functions beyond associated types (`C.Element`), no conditional, mapped, literal, union or dependent types. Suppression `~Copyable`, `~Escapable`, `~Sendable` (6.4), `~BitwiseCopyable` is the only operator on constraints.

## 6. Data type declarations

### Structs

```swift
struct Point: Hashable, Codable {                 // value type; conformances listed after ':'
  var x: Double
  var y: Double = 0                               // default value
  static let origin = Point(x: 0, y: 0)
  init(x: Double, y: Double) { self.x = x; self.y = y }   // memberwise init is synthesized if omitted
  init(polar r: Double, angle a: Double) { self.init(x: r * cos(a), y: r * sin(a)) }  // delegating
  mutating func translate(dx: Double) { x += dx }
  subscript(axis: Int) -> Double { axis == 0 ? x : y }
}
let p = Point(x: 1, y: 2)
```

### Enums

```swift
enum Direction { case north, south, east, west }          // plain cases
enum Planet: Int { case mercury = 1, venus, earth }       // raw values (Int, String, Character, floats)
enum Status: String, CaseIterable, Codable { case ok, failed = "FAILED" }   // raw value defaults to name
enum Barcode { case upc(Int, Int, Int, Int), qrCode(String) }   // associated values
enum Shape { case circle(radius: Double), rect(width: Double, height: Double) }  // labelled payloads
indirect enum Expr {                                      // recursive: payloads boxed
  case num(Int)
  case add(Expr, Expr)
}
enum Tree<T> { case leaf; indirect case node(Tree, T, Tree) }   // indirect per case
enum Never2 {}                                            // uninhabited
@frozen public enum Bit { case zero, one }                // layout fixed for library evolution

let d: Direction = .north                                 // implicit member expression
Planet(rawValue: 3)                                       // failable init from raw value: Planet?
Status.allCases                                           // CaseIterable synthesized
```

Enums cannot have stored properties; they may have methods, computed properties, initializers and nested types.

### Classes and actors

```swift
class Vehicle {
  var speed = 0.0
  let wheels: Int
  init(wheels: Int) { self.wheels = wheels }           // designated initializer
  convenience init() { self.init(wheels: 4) }          // must delegate across
  required init(from decoder: Decoder) throws { wheels = 0 }   // subclasses must implement
  func describe() -> String { "\(wheels) wheels" }
  class func make() -> Vehicle { Vehicle(wheels: 2) }  // overridable type method
  deinit { print("freed") }                            // runs when the last strong reference goes
}
final class Bicycle: Vehicle {                          // single inheritance; final: no subclasses
  override init(wheels: Int) { super.init(wheels: wheels) }
  override func describe() -> String { "bike: " + super.describe() }
  override var speed: Double { didSet { speed = min(speed, 40) } }
}
open class Base {}                                      // subclassable outside its module
init?(json: [String: Any]) { return nil }               // failable initializer (init!, too)

actor Account {                                         // reference type with isolated state
  private(set) var balance = 0
  func deposit(_ n: Int) { balance += n }
  nonisolated let id: UUID = UUID()                     // nonisolated member
}
distributed actor Worker {                              // `import Distributed`; plus a
  typealias ActorSystem = LocalTestingDistributedActorSystem  // system type
  distributed func run() async throws {}
}
```

### Protocols and conformances

```swift
protocol Shape {
  var area: Double { get }                     // property requirement (get / get set)
  func scaled(by k: Double) -> Self            // Self requirement
  static var unit: Self { get }
  init(size: Double)
  mutating func normalize()
  subscript(i: Int) -> Double { get }
  associatedtype Measure: Numeric = Double     // associated type with constraint and default
}
protocol Container<Item> {                     // primary associated type (5.7)
  associatedtype Item
}
protocol Named: AnyObject, CustomStringConvertible {}   // refinement; class-only
protocol Fallible { func run() async throws }
protocol HasEraser { associatedtype Eraser: ~Copyable } // ~Copyable associated type (SE-0503, 6.4)
@objc protocol Legacy { @objc optional func maybe() }   // optional requirements (Obj-C only)

extension Shape {                              // default implementations
  func scaled(by k: Double) -> Self { self }
}
extension Shape where Measure == Int {}        // constrained extension
extension Point: CustomStringConvertible {     // conformance in an extension
  var description: String { "(\(x), \(y))" }
}
extension Array: Shape where Element: Shape {} // conditional conformance (sketch)
extension Date: @retroactive Identifiable {}   // acknowledges a retroactive conformance (SE-0364, 6.0)
extension Model: @MainActor Shape {}           // isolated conformance (SE-0470, 6.2)
struct Plain: ~Sendable {}                     // suppress inferred Sendable (SE-0518, 6.4)
```

### Deriving

There is no `deriving` clause: listing a protocol triggers compiler synthesis for `Equatable`, `Hashable`, `Comparable` (enums), `Codable` (`Encodable & Decodable`), `CaseIterable`, `RawRepresentable` (raw-value enums), `Sendable` (inferred for non-public value types), `BitwiseCopyable` (inferred). Other derivations are written as attached macros (§14).

### Nested types, extensions, modules as types

```swift
struct Outer { enum Kind { case a } ; struct Inner {} }
let k: Outer.Kind = .a
extension Int { var squared: Int { self * self } }      // extensions add members, not stored properties
enum Namespace { static let version = "1" }             // caseless enum as a namespace
```

Modules are not first-class values or types.

## 7. Patterns

Grammar: `pattern → wildcard | identifier | value-binding | tuple | enum-case | optional | type-casting | expression`. **(real, Patterns)**

```swift
switch value {                                  // a catalogue: the first case would match everything
case _: break                                   // wildcard
case let x: print(x)                            // identifier, bound with let/var
case 0: break                                   // expression pattern (uses ~=)
case 1...9, 100..<200: break                    // ranges via ~= ; comma = alternatives
case (0, 0): break                              // tuple
case (let x, 0), (0, let x): print(x)           // alternatives must bind the same names and types
case (_, let y) where y < 0: print(y)           // guard clause
case .upc(let a, _, _, let d): print(a, d)      // enum case with payload
case let .qrCode(code): print(code)             // `let` outside binds every name
case .shape(.circle(radius: let r)): print(r)   // nested; labels optional in patterns
case let x?: print(x)                           // optional pattern = .some(x)
case nil: break                                 // matches .none
case is String: break                           // type test
case let n as Int: print(n)                     // cast and bind
case let s as any Shape: print(s.area)
default: break
}

if case .qrCode(let code) = barcode { use(code) }        // pattern in a condition
guard case let .upc(a, b, _, _) = barcode else { return }
for case let .some(x) in optionals { use(x) }            // pattern in for-in
for case let (name, age?) in people where age > 18 {}     // pattern + where
let (a, b) = (1, 2)                                       // irrefutable patterns in bindings
func ~= (pattern: Regex<Substring>, value: String) -> Bool { value.wholeMatch(of: pattern) != nil }
switch line { case /\d+/: print("number"); default: break }   // user ~= extends expression patterns (sketch)
```

There are no view patterns, as-patterns that name a whole matched value (bind it with `case let whole where …`), list/array patterns, record patterns by field name beyond enum labels, or pattern synonyms.

## 8. Expressions and control flow

### Conditionals

```swift
if x > 0 { a() } else if x < 0 { b() } else { c() }    // braces mandatory, no parentheses needed
if let a = f(), let b = g(a), a < b, case .ok = status { … }   // condition list: all must hold
if #available(macOS 15, iOS 18, *) { newAPI() } else { oldAPI() }
if #unavailable(iOS 17) { fallback() }                  // (since 5.6)
guard let user = session.user else { return }           // else must exit the scope
let label = x > 0 ? "positive" : "non-positive"         // ternary

let kind = if n % 2 == 0 { "even" } else { "odd" }      // if expression (SE-0380, since 5.9)
let name = switch d {                                   // switch expression
  case .north: "N"
  case .south: "S"
  default: "?"
}
```

`if`/`switch` expressions need each branch to be a single expression (or a `throw`) and must have an `else`/be exhaustive.

### switch

```swift
switch code {
case 200: ok()
case 300...399: redirect()
case 404, 410: gone()                   // multiple patterns per case
case let c where c >= 500:
  serverError(c)
  fallthrough                           // explicit fall-through; no implicit fall-through
default: break                          // every switch must be exhaustive; `break` for an empty case
}
switch futureEnum {
case .a: break
@unknown default: break                 // warns if new known cases are not handled
}
```

### Loops

```swift
for i in 0..<10 { }                                    // over any Sequence
for i in stride(from: 0, to: 10, by: 2) { }
for (key, value) in dict { }                           // tuple destructuring
for (i, x) in xs.enumerated() where x > 0 { }          // where filter
for _ in 1...3 { }
for await line in url.lines { }                        // AsyncSequence
for try await msg in stream { }                        // throwing AsyncSequence
for x in repeat each pack { }                          // pack iteration (6.0)
while queue.isEmpty == false { queue.removeFirst() }
while let next = iterator.next() { }                   // condition lists work in while
repeat { attempt() } while !done                       // do-while equivalent

outer: for row in grid {                               // labeled statement
  for cell in row {
    if cell == 0 { continue outer }
    if cell < 0 { break outer }
  }
}
```

### Blocks, scopes, early exit

```swift
do {                                   // a bare scope (also the error-handling block, §10)
  let temp = compute()
  use(temp)
}
func check(_ x: Int) -> Bool {
  guard x > 0 else { return false }    // early return
  return true
}
defer { cleanup() }                    // runs when the enclosing scope exits (§10)
```

There are no comprehensions, no `let … in` expressions and no do-notation: collection pipelines use methods (`map`, `filter`, `reduce`, `compactMap`, `flatMap`, `lazy`), and effect sequencing uses `try`/`await` in straight-line code.

### Calls and member access

```swift
obj.method(arg, label: value)                      // call
Type.staticMethod()   Type.init(x: 1)   Type(x: 1) // initializer call
let f = Type.init                                  // initializer reference
arr[0]   dict["k", default: 0]   matrix[1, 2]      // subscripts (may have labels)
optional?.member?.call()                           // optional chaining; result is optional
optional!.member                                   // force unwrap (traps on nil)
.someStaticMember                                  // implicit member expression
value.0   value.code                               // tuple elements by index or label
x.self                                             // postfix self (identity); Int.self is a metatype
super.method()   self.property
SwiftUI::View   text.Foundation::data(using: .utf8)   // module selectors (SE-0491, since 6.3)
_ = expensive()                                    // discard a result explicitly

let v = base
#if os(Linux)
  .linuxOnly()                                     // #if around postfix member chains (SE-0308)
#endif
```

## 9. Operators

Fixity is decided by whitespace: spaces on both sides or neither → infix; left only → prefix; right only → postfix. `?` and `!` with no space on the left are always postfix; the ternary `?` needs spaces on both sides.

### Precedence groups (standard library `Policy.swift`), highest to lowest

| Group | Assoc. | Operators |
| --- | --- | --- |
| (postfix, unary prefix) | — | `x!` `x?` `x...` (one-sided) · `!x` `-x` `+x` `~x` `...x` `..<x` `&x` (in-out) |
| `BitwiseShiftPrecedence` | none | `<<` `>>` `&<<` `&>>` |
| `MultiplicationPrecedence` | left | `*` `/` `%` `&` `&*` |
| `AdditionPrecedence` | left | `+` `-` `\|` `^` `&+` `&-` |
| `RangeFormationPrecedence` | none | `...` `..<` |
| `CastingPrecedence` | none | `is` `as` `as?` `as!` |
| `NilCoalescingPrecedence` | right | `??` |
| `ComparisonPrecedence` | none | `<` `<=` `>` `>=` `==` `!=` `===` `!==` `~=` |
| `LogicalConjunctionPrecedence` | left | `&&` |
| `LogicalDisjunctionPrecedence` | left | `\|\|` |
| `DefaultPrecedence` | none | custom infix operators with no group |
| `TernaryPrecedence` | right | `?:` |
| `AssignmentPrecedence` | right, assignment | `=` `+=` `-=` `*=` `/=` `%=` `&=` `\|=` `^=` `<<=` `>>=` `&+=` `&-=` `&*=` `&<<=` `&>>=` |
| `FunctionArrowPrecedence` | right | `->` (in types) |

Notes. `&+ &- &*` are wrapping arithmetic (plain `+` traps on overflow); `&<< &>>` mask the shift amount. `===`/`!==` compare object identity. `~=` is the pattern-match operator used by `case`. `&` and `|` are bitwise and sit in the arithmetic groups (unlike C). Comparison is non-associative, so `a < b < c` is an error. `try`, `try?`, `try!` and `await` are prefix keywords that cover everything to their right in the expression. Assignment returns `()`, so `if x = y` does not compile. There are no `++`/`--` (removed in Swift 3).

The standard groups as declared. **(real, `stdlib/public/core/Policy.swift`, abridged)**

```swift
precedencegroup AssignmentPrecedence {
  assignment: true
  associativity: right
}
precedencegroup TernaryPrecedence {
  associativity: right
  higherThan: FunctionArrowPrecedence
}
precedencegroup DefaultPrecedence {
  higherThan: TernaryPrecedence
}
precedencegroup NilCoalescingPrecedence {
  associativity: right
  higherThan: ComparisonPrecedence
}
infix operator ??: NilCoalescingPrecedence
infix operator ~=: ComparisonPrecedence
```

### User-defined operators

```swift
infix operator **: ExponentPrecedence          // declare once, at file scope
precedencegroup ExponentPrecedence {
  higherThan: MultiplicationPrecedence
  associativity: right
}
func ** (base: Double, exp: Double) -> Double { pow(base, exp) }
prefix operator √
prefix func √ (x: Double) -> Double { x.squareRoot() }
postfix operator %%
extension Vector2 {
  static func + (l: Self, r: Self) -> Self { … }       // operators are static methods
  static func += (l: inout Self, r: Self) { l = l + r }
}
infix operator .+.                                     // dot operators must start with '.'
```

Operator characters: `/ = - + ! * % < > & | ^ ? ~` plus Unicode math/symbol ranges; an operator not starting with `.` may not contain `.`. The tokens `=`, `->`, `//`, `/*`, `*/`, `.`, prefix `<` `&` `?`, infix `?`, postfix `>` `!` `?` are reserved.

## 10. Errors

```swift
enum ParseError: Error { case empty, bad(line: Int) }  // any type conforming to Error

func parse(_ s: String) throws -> Int {                // untyped: throws any Error
  guard !s.isEmpty else { throw ParseError.empty }
  return 0
}
func parseTyped(_ s: String) throws(ParseError) -> Int {   // typed throws (SE-0413, since 6.0)
  guard !s.isEmpty else { throw .empty }                   // type inferred from the clause
  return 0
}
func map<T, E: Error>(_ f: () throws(E) -> T) throws(E) -> T { try f() }  // E = Never → non-throwing
func apply(_ f: () throws -> Void) rethrows { try f() }    // throws only if the argument throws

do {
  let n = try parse(text)                   // `try` marks every throwing call
  use(n)
} catch ParseError.bad(let line) {          // catch clauses take patterns
  report(line)
} catch let e as DecodingError where isFatal(e) {
  fatal(e)
} catch is CancellationError {
} catch {                                   // implicit `error` binding
  print(error)
}
do throws(ParseError) {                     // pin the error type of a do block (6.0)
  try parseTyped(a); try parseTyped(b)
} catch {                                   // error: ParseError
  handle(error)
}

let maybe = try? parse(text)                // Int?; error discarded
let sure = try! parse("1")                  // traps on error
let r = Result { try parse(text) }          // Result<Int, any Error>
let v = try r.get()

func withFile() throws {
  let fd = open(path)
  defer { close(fd) }                       // runs on every exit, reverse order of declaration
  defer { log("leaving") }
  try work(fd)
}
func tidy() async { defer { await resource.cleanup() } }    // await in defer (SE-0493, 6.4)
```

Assertions and traps (not catchable):

```swift
assert(x >= 0, "negative")            // debug builds only
assertionFailure("unreachable")
precondition(index < count)           // also in release (-O), removed in -Ounchecked
preconditionFailure("bad state")
fatalError("unimplemented")           // always; returns Never
```

Optional sugar: `?.`, `??`, `!`, `if let`, `guard let`, `case let x?`. There is no `finally` (use `defer`) and no error union type: several error types in one `do` become `any Error`.

## 11. Effects, async and concurrency

### async/await and structured concurrency

```swift
func fetch(_ url: URL) async throws -> Data { try await session.data(from: url).0 }
let data = try await fetch(url)                        // effects order: try before await

async let a = fetch(u1)                                // child task, started now
async let b = fetch(u2)
let both = try await (a, b)                            // awaited (or cancelled) at scope exit

let total = await withTaskGroup(of: Int.self) { group in   // `of:` inferable since 6.1
  for x in xs { group.addTask { await work(x) } }
  return await group.reduce(0, +)
}
try await withThrowingTaskGroup(of: Void.self) { group in … }
await withDiscardingTaskGroup { group in group.addTask { await serve() } }

let t = Task { await longJob() }                        // unstructured; inherits actor & task-locals
let d = Task.detached(priority: .background) { … }      // inherits nothing
Task.immediate { … }                                    // runs synchronously until first suspension (6.2)
let result = await t.value
t.cancel()
try Task.checkCancellation(); if Task.isCancelled { return }
try await Task.sleep(for: .seconds(1))
await Task.yield()
```

### Cancellation, deadlines, continuations

```swift
await withTaskCancellationHandler {
  await op()
} onCancel: { cancelUnderlying() }
withTaskCancellationShield { cleanup() }                         // ignores cancellation (6.4)
await withTaskCancellationScope { scope in scope.cancel() }      // (SE-0568, 6.5)
let r = try await withDeadline(in: .seconds(5)) { try await fetchUserData() }  // (6.5, real CHANGELOG)

let v = await withCheckedContinuation { cont in                  // bridge a callback
  legacy { value in cont.resume(returning: value) }
}
let w = try await withCheckedThrowingContinuation { cont in … }
```

### Actors, isolation and sendability

```swift
actor Cache {
  var store: [String: Data] = [:]
  func get(_ k: String) -> Data? { store[k] }                // isolated
  nonisolated func describe() -> String { "Cache" }          // callable synchronously from anywhere
}
let hit = await cache.get("k")                               // cross-actor call: await

@MainActor final class ViewModel { var title = "" }          // global actor on a type
@MainActor func updateUI() {}
@globalActor actor DatabaseActor { static let shared = DatabaseActor() }
@DatabaseActor func query() {}
await MainActor.run { updateUI() }
MainActor.assumeIsolated { updateUI() }                      // traps if not on the main actor

func log(on actor: isolated any Actor) {}                    // run on the passed actor (SE-0313)
func now(isolation: isolated (any Actor)? = #isolation) async {}   // inherit caller's isolation (SE-0420)
let job: @isolated(any) () async -> Void = { … }             // job.isolation (SE-0431)
nonisolated(nonsending) func helper() async {}               // run on caller's actor (SE-0461, 6.2)
@concurrent func crunch() async {}                           // always off-actor (SE-0461, 6.2)
nonisolated struct Plain {}                                  // on types and extensions (SE-0449, 6.1)
default @MainActor                                           // file-level default (SE-0478, 6.5)

struct Point: Sendable { var x, y: Int }                     // may cross isolation domains
final class Box: @unchecked Sendable { … }                   // promise without checking
func handOff(_ x: sending NonSendable) async {}               // region transfer (SE-0430, 6.0)
func make() -> sending NonSendable { NonSendable() }
let work: @Sendable () -> Void = { print("ok") }
isolated deinit { }                                          // deinit on the actor (SE-0371, 6.2)
```

### Async sequences, task-locals, distributed

```swift
for await event in stream { handle(event) }
let (stream, continuation) = AsyncStream.makeStream(of: Int.self)
continuation.yield(1); continuation.finish()

enum Trace { @TaskLocal static var requestID: String? }
await Trace.$requestID.withValue("1234") { await handle() }  // scoped, inherited by child tasks

distributed actor Greeter {
  typealias ActorSystem = LocalTestingDistributedActorSystem
  distributed func greet(_ name: String) -> String { "Hi \(name)" }
}
```

There are no effect declarations or handlers, no generators (`yield` exists only in coroutine accessors, §12), no channels in the language (libraries provide `AsyncChannel`), and no `reasync`.

## 12. Ownership and memory syntax

ARC manages class instances automatically; these markers matter for reference cycles, noncopyable types and views.

```swift
weak var parent: Node?                       // zeroing weak reference
unowned let owner: Owner                     // non-owning, traps after deinit;  unowned(safe) same
unowned(unsafe) let raw: Owner               // no check: dangling is undefined behaviour
{ [weak self] in self?.reload() }            // capture lists break cycles
withExtendedLifetime(obj) { use(ptr) }       // keep a class instance alive to a point

struct FileHandle: ~Copyable {               // noncopyable (affine) type (SE-0390, 5.9)
  let fd: Int32
  borrowing func read() -> [UInt8] { [] }    // self borrowed
  consuming func close() throws {            // self consumed
    let rc = sysClose(fd)
    discard self                             // end lifetime without running deinit
    if rc != 0 { throw IOError() }
  }
  deinit { _ = sysClose(fd) }
}
func inspect(_ h: borrowing FileHandle) {}   // parameter conventions (SE-0377)
func take(_ h: consuming FileHandle) {}
func fill(_ h: inout FileHandle) {}
let y = consume x                            // end x's lifetime (SE-0366); x unusable after
take(copy h2)                                // explicit copy of a copyable borrowing/consuming param
switch consume shape { case .circle(let c): use(c) }   // consuming switch (SE-0432, 6.0)

struct View: ~Escapable { }                  // cannot outlive its source (SE-0446, 6.2)
let span: Span<Int> = array.span             // borrowed contiguous view (6.2)
var ms: MutableSpan<Int> = array.mutableSpan
let raw: RawSpan = data.bytes
let one = Span(ofOne: header)                // (SE-0551, 6.5)
let r = Ref(totals[0]); print(r.value)       // read-only borrow as a value (SE-0519, 6.4)
var m = MutableRef(&totals[1]); m.value += 2

var element: Element {                       // borrow/mutate accessors (SE-0507, 6.4)
  borrow { return _element }
  mutate { return &_element }
}
var item: Element {                          // yielding coroutine accessors (SE-0474, accepted;
  yielding borrow { yield _item }            //  shipped earlier as underscored _read/_modify)
  yielding mutate { yield &_item }
}
let box = UniqueBox(Large())                 // single-owner heap box (SE-0517, 6.4)
var arr = UniqueArray<FileHandle>()          // noncopyable-element array (SE-0527, 6.4)
let buf: [40 of Sprite] = .init(repeating: .empty)   // inline storage, no heap (6.2)
```

Experimental (flag `-enable-experimental-feature Lifetimes`, not reviewed): **(real, lifetime-dependency draft)**

```swift
extension Array {
  @_lifetime(borrow self)          // result depends on a borrow of self
  func prefixSpan(_ n: Int) -> Span<Element> { … }
}
// other forms in the draft: @lifetime(&self), @lifetime(copy x), @lifetime(target: borrow source)
```

Unsafe pointers and audit markers:

```swift
let p = UnsafeMutablePointer<Int>.allocate(capacity: 4)   // manual memory
p.initialize(repeating: 0, count: 4); p.deallocate()
array.withUnsafeBufferPointer { buf in use(buf.baseAddress) }
let u = Unmanaged.passRetained(obj)                        // manual retain/release
let n = unsafe Int(bitPattern: malloc(8))                  // 'unsafe' expression (SE-0458, 6.2)
@unsafe func raw() {}   @safe func wrapper() {}            // audit attributes under -strict-memory-safety
```

Pending: `@once () -> Void` and `@callable(once) () -> Void` closures (SE-0571, review ended 2026-12-17, decision not found).

## 13. Modules and visibility

A module is a compilation unit (a SwiftPM target or framework); every file in it shares one namespace. There are no per-file module headers and no explicit exports.

```swift
import Foundation                         // whole module
import struct Foundation.URL              // one declaration (kinds: typealias struct class enum protocol let var func)
import Darwin.C.stdio                     // submodule (Clang modules)
@testable import MyApp                    // internal members visible to tests
@_exported import Core                    // re-export (underscored, widely used)
public import Shared                      // import access level (SE-0409, 6.0)
internal import Helpers                   // default under the InternalImportsByDefault upcoming feature
package import Utilities
@preconcurrency import LegacyKit          // downgrade concurrency diagnostics from that module
#if canImport(UIKit)
import UIKit
#endif

open class A {}           // visible and subclassable/overridable outside the module
public struct B {}        // visible outside the module, not subclassable
package func c() {}       // visible to modules in the same package (SE-0386, 5.9)
internal func d() {}      // default: the defining module
fileprivate func e() {}   // the defining file
private func f() {}       // the enclosing declaration (and its extensions in the same file)
public private(set) var g = 0   // setter narrower than getter
```

Namespacing is by module and by nesting types; caseless `enum`s serve as pure namespaces. Name clashes resolve with qualification (`Swift.print`) or module selectors `Module::name` (6.3).

## 14. Metaprogramming syntax

### Attributes

```swift
@available(iOS 17, macOS 14, *)                       // platform availability
@available(*, deprecated, renamed: "newName", message: "use newName")
@available(*, unavailable)
@available(anyAppleOS 26.0, *)                        // (6.4)
@backDeployed(before: macOS 15)                       // embed a copy for older OSes
@main struct App { static func main() {} }            // program entry point
@inlinable public func fast() {}  @usableFromInline internal func helper() {}
@frozen public struct Pair {}                         // fixed layout under library evolution
@inline(__always) func hot() {}   @inline(never) func cold() {}   // also @inline(always), 6.3
@export(implementation) public func h() {}            // (SE-0497, 6.3); also @export(interface)
@specialized(where T == Int) func sum<T>(_ x: [T]) {} // pre-specialize (SE-0460, 6.3)
@abi(func oldName(_: Int)) func newName(_ x: Int) {}  // keep an old ABI (SE-0476, 6.2)
@section("__DATA,config") @used let pageSize = 4096   // binary sections (SE-0492, 6.3)
@c(MyLib_entry) func entry() {}                       // export to C (SE-0495, 6.3)
@objc class Bridge: NSObject { @objc dynamic var x = 0 }
@objcMembers class AllObjC: NSObject {}   @nonobjc func swiftOnly() {}
@dynamicMemberLookup struct JSON { subscript(dynamicMember k: String) -> JSON { self } }
@dynamicCallable struct Py { func dynamicallyCall(withArguments a: [Int]) -> Int { 0 } }
@propertyWrapper struct Clamped<V: Comparable> {
  var value: V; let range: ClosedRange<V>
  var wrappedValue: V { get { value } set { value = min(max(newValue, range.lowerBound), range.upperBound) } }
  var projectedValue: ClosedRange<V> { range }        // accessed as $name
  init(wrappedValue: V, _ range: ClosedRange<V>) { self.range = range; value = wrappedValue }
}
@resultBuilder struct ListBuilder {
  static func buildBlock(_ parts: [String]...) -> [String] { parts.flatMap { $0 } }
  static func buildExpression(_ s: String) -> [String] { [s] }
  static func buildOptional(_ p: [String]?) -> [String] { p ?? [] }
  static func buildEither(first p: [String]) -> [String] { p }
  static func buildEither(second p: [String]) -> [String] { p }
  static func buildArray(_ ps: [[String]]) -> [String] { ps.flatMap { $0 } }
}
@ListBuilder func items(_ admin: Bool) -> [String] {
  "home"
  if admin { "settings" }
  for i in 1...2 { "page \(i)" }
}
@diagnose(DeprecatedDeclaration, as: warning, reason: "migration") func legacy() {}   // (6.4)
@preconcurrency protocol OldDelegate {}
// also: @discardableResult @warn_unqualified_access @requires_stored_property_inits
//       @unchecked (Sendable) @testable (import) @unknown (default) @retroactive @globalActor
```

Type attributes: `@escaping`, `@autoclosure`, `@Sendable`, `@convention(swift|block|c|thin)`, `@MainActor`/global actors, `@isolated(any)`, `@concurrent`.

### Macros (since 5.9)

```swift
#warning("todo")   #error("unsupported")     // freestanding macros from the standard library
let line = #line; let file = #fileID
let p = #Predicate<Message> { $0.length < 100 }   // freestanding expression macro (Foundation)
@Observable final class Model { var count = 0 }   // attached macro (Observation)
#expect(a == b)   try #require(optional)        // swift-testing

// declaring a macro: signature + external implementation (a compiler plugin target)
@freestanding(expression)
public macro stringify<T>(_ value: T) -> (T, String) =
  #externalMacro(module: "MyMacros", type: "StringifyMacro")

@attached(member, names: named(init), arbitrary)
@attached(extension, conformances: Equatable)
public macro AutoInit() = #externalMacro(module: "MyMacros", type: "AutoInitMacro")
```

Roles: `@freestanding(expression)`, `@freestanding(declaration)`, `@attached(peer)`, `@attached(member)`, `@attached(memberAttribute)`, `@attached(accessor)`, `@attached(extension)`, `@attached(body)` (6.0). Attached macros that add declarations list `names:` (`named(x)`, `overloaded`, `prefixed(_)`, `suffixed(_)`, `arbitrary`).

An implementation is a type in a `.macro` target conforming to a role protocol from swift-syntax. **(real, TSPL Macros, abridged)**

```swift
public struct FourCharacterCode: ExpressionMacro {
    public static func expansion(
        of node: some FreestandingMacroExpansionSyntax,
        in context: some MacroExpansionContext
    ) throws -> ExprSyntax {
        guard let argument = node.argumentList.first?.expression, … else {
            throw CustomError.message("Need a static string")
        }
        return "\(raw: result) as UInt32"      // string interpolation into syntax = quasi-quote
    }
}
```

### Conditional compilation and compile-time diagnostics

```swift
#if os(macOS) || os(iOS)            // os: macOS iOS watchOS tvOS visionOS Linux Windows Android WASI …
#elseif arch(arm64) && !DEBUG       // arch: arm arm64 i386 wasm32 x86_64 …
#elseif swift(>=6.0) && compiler(>=6.2)
#elseif canImport(Glibc) || targetEnvironment(simulator)
#elseif hasFeature(ExistentialAny) || hasAttribute(retroactive)
#else
#endif
#sourceLocation(file: "gen.swift", line: 10)   #sourceLocation()
```

Custom flags come from `-D NAME` / SwiftPM `.define("NAME")`. There is no compile-time evaluation of user functions; build-time constants (`@const`, SE-0359) were returned for revision, and literal-expression folding (SE-0531) is accepted but experimental.

### Reflection

```swift
let m = Mirror(reflecting: value); for child in m.children { print(child.label ?? "", child.value) }
dump(value)
type(of: value)   String(describing: T.self)   MemoryLayout<T>.size
value is P   value as? P   (value as! Shape)
```

## 15. Specification and proof syntax

None in the language: no `requires`/`ensures`, invariants, refinement types, ghost code, theorems or tactics. Run-time checks are library functions (`precondition`, `assert`, §10). Tests are library macros (swift-testing):

```swift
import Testing

@Suite("Math") struct MathTests {
  @Test func addition() { #expect(1 + 1 == 2) }
  @Test(arguments: [1, 2, 3]) func positive(_ n: Int) { #expect(n > 0) }   // parameterized
  @Test(.tags(.slow), .timeLimit(.minutes(1))) func slow() async throws {}
  @Test func `parses empty input`() throws {                                // raw-identifier name (6.2)
    let v = try #require(parse(""))
    #expect(throws: ParseError.self) { try parseTyped("") }
  }
}
```

XCTest (`class T: XCTestCase { func testX() { XCTAssertEqual(a, b) } }`) remains available.

## 16. Foreign interface

```swift
import Darwin   // or Glibc / Musl / WinSDK / a Clang module from a module.modulemap
let fd = open("/tmp/x", O_RDONLY)                       // C functions imported directly
var buf = [UInt8](repeating: 0, count: 64)
let n = read(fd, &buf, buf.count)                       // arrays pass as pointers implicitly
let cb: @convention(c) (Int32) -> Void = { print($0) }  // C function pointer type

@c(MyLib_add) public func add(_ a: Int32, _ b: Int32) -> Int32 { a + b }   // Swift → C (6.3)
@_cdecl("legacy_add") public func legacyAdd(_ a: Int32) -> Int32 { a }      // older underscored form
@implementation @c func declaredInHeader() {}           // implement a C declaration from a header (sketch)

@objc class Controller: NSObject { @objc func tap(_ sender: Any) {} }      // Objective-C (Apple)
@objc @implementation extension LegacyClass { func method() {} }           // implement an ObjC @interface (SE-0436)
let sel = #selector(Controller.tap(_:))
let kp = #keyPath(Controller.view)

import CxxStdlib                                         // C++ interop (-cxx-interoperability-mode=default)
var v = std.vector<CInt>(); v.push_back(1)
let s = std.string("hello")
```

Swift does not compile to JavaScript; on WebAssembly, JavaScriptKit's `JSObject.global.document` and the experimental `@JS` BridgeJS attribute provide interop ([runtime §7](runtime.md#7-interop)). Java uses the swift-java tool (JNI/FFM), not language syntax.

## 17. Language-specific forms

### Key paths

```swift
let kp = \Person.name                     // KeyPath<Person, String>
let wk: WritableKeyPath<Person, Int> = \.age
p[keyPath: wk] += 1
let nested = \Person.address.city
let maybe = \Person.spouse?.name          // optional chaining in a key path
let elem = \[String].[0]   let selfKP = \Int.self
let appended = kp.appending(path: \.count)
people.map(\.name)                        // key path as a function (SE-0249)
people.sorted(using: KeyPathComparator(\.age))
```

### Subscripts

```swift
struct Matrix {
  subscript(row: Int, col: Int) -> Double { get { 0 } set { } }
  subscript(row r: Int) -> [Double] { [] }              // labelled
  static subscript(id: Int) -> Matrix { Matrix() }      // type subscript
  subscript<T>(key: Key<T>) -> T? { nil }               // generic
}
```

### Initialization rules

```swift
struct S { let a: Int; var b = 0 }      // memberwise: S(a: 1) or S(a: 1, b: 2)
class C {
  let x: Int
  init(x: Int) { self.x = x }           // two-phase: all stored properties set before `self` is used
  init?(s: String) { guard let v = Int(s) else { return nil }; x = v }
}
let c = C.init(x: 1)
```

### SwiftUI-style declarative code

Result builders (§14), trailing closures, opaque `some View` and property wrappers combine into the DSL used by SwiftUI; none of it is special syntax:

```swift
struct Counter: View {
  @State private var count = 0
  var body: some View {
    VStack(spacing: 8) {
      Text("Count: \(count)")
      Button("Add") { count += 1 }
      if count > 3 { Text("Many!").foregroundStyle(.red) }
    }
    .padding()
  }
}
```

### Regex builder DSL

```swift
import RegexBuilder
let kv = Regex {
  Capture { OneOrMore(.word) }
  "="
  Capture { OneOrMore(.digit) } transform: { Int($0)! }
}
if let m = "count=42".wholeMatch(of: kv) { print(m.1, m.2) }   // Substring, Int
```

### Package manifest

`Package.swift` is ordinary Swift (`// swift-tools-version: 6.2` first line), evaluated by SwiftPM; see [tooling §1](tooling.md#1-build-and-packages-swiftpm).

## 18. A complete file

**(sketch)**

```swift
// Sources/Deploy/Planner.swift
import Foundation

/// A resource in a deployment plan.
public struct Resource: Codable, Hashable, Sendable {
  public let name: String
  public var kind: Kind
  public var dependsOn: [String] = []

  public enum Kind: String, Codable, Sendable, CaseIterable { case bucket, queue, function }
}

public enum PlanError: Error, Equatable {
  case cycle([String])
  case unknown(dependency: String, of: String)
}

public protocol Applier: Sendable {
  func apply(_ r: Resource) async throws -> String
}

public actor Planner {
  private var resources: [String: Resource] = [:]
  public private(set) var applied: [String] = []

  public init(_ rs: [Resource]) {
    for r in rs { resources[r.name] = r }
  }

  /// Topologically orders resources; throws on cycles or missing deps.
  public func order() throws(PlanError) -> [Resource] {
    var visited: Set<String> = [], stack: [String] = [], out: [Resource] = []
    func visit(_ name: String) throws(PlanError) {
      if visited.contains(name) { return }
      guard !stack.contains(name) else { throw .cycle(stack + [name]) }
      guard let r = resources[name] else { throw .unknown(dependency: name, of: stack.last ?? "?") }
      stack.append(name)
      defer { stack.removeLast() }
      for d in r.dependsOn { try visit(d) }
      visited.insert(name)
      out.append(r)
    }
    for name in resources.keys.sorted() { try visit(name) }
    return out
  }

  public func run(with applier: some Applier) async throws -> [String] {
    let plan = try order()
    for r in plan {
      let id = try await applier.apply(r)
      applied.append("\(r.kind.rawValue):\(id)")
    }
    return applied
  }
}

struct DryRun: Applier {
  func apply(_ r: Resource) async throws -> String { "dry-\(r.name)" }
}

@main enum CLI {
  static func main() async {
    let planner = Planner([
      Resource(name: "fn", kind: .function, dependsOn: ["q", "b"]),
      Resource(name: "q", kind: .queue),
      Resource(name: "b", kind: .bucket),
    ])
    do {
      let ids = try await planner.run(with: DryRun())
      print(ids.joined(separator: "\n"))
    } catch let e as PlanError {
      print("plan failed: \(e)")
    } catch {
      print("apply failed: \(error)")
    }
  }
}
```

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `++`, `--`, C-style `for (;;)`, `var` parameters, curried `func f(a)(b)` | Removed in Swift 3 |
| `#file`, `#line`, `#warning` … as keywords | Became macros in 5.9 (same spelling) |
| Bare protocol as a type (`let x: P`) | Accepted; error under upcoming feature `ExistentialAny` (future mode) |
| `if`/`switch` expressions | 5.9 (SE-0380) |
| `consume`, `copy`, `borrowing`/`consuming`, `~Copyable`, macros, parameter packs, `package` | 5.9 |
| Typed throws `throws(E)`, `do throws(E)`, `sending`, `@isolated(any)`, `#isolation`, import access levels, `@retroactive`, pack iteration, `borrowing`/`consuming` `switch` | 6.0 |
| Trailing commas in all lists, `nonisolated` on types/extensions, `@objc @implementation` | 6.1 |
| Raw identifiers, `[n of T]`, integer generic parameters, `~Escapable`/`Span`, `unsafe` expressions, `nonisolated(nonsending)`, `@concurrent`, `isolated deinit`, `@abi`, `Task.immediate` | 6.2 |
| `weak let`, module selectors `M::x`, `@c`, `@section`/`@used`, `@export`, `@specialized`, `@inline(always)` | 6.3 |
| `borrow`/`mutate` accessors, `Ref`/`MutableRef`, `~Sendable`, `@diagnose`, `await` in `defer`, trailing closure after `[T]`, `anyAppleOS` | 6.4 |
| File-level `default @MainActor`/`nonisolated`/`@available`/`@diagnose`, deadlines, cancellation scopes, noncopyable casts, subscript ownership parameters | 6.5 (in development) |
| `yielding borrow`/`yielding mutate` accessors | Accepted (SE-0474); underscored `_read`/`_modify` work today |
| `@_lifetime(...)` / `@lifetime(...)` | Experimental flag `Lifetimes`; not reviewed |
| Literal expressions in constant positions (`InlineArray<(2 * n), UInt8>`) | Accepted (SE-0531); experimental flag `LiteralExpressions` |
| `@const` build-time constants | Returned for revision (SE-0359) |
| `@once`, `@callable(once)` closures | SE-0571, review ended 2026-12-17 |
| Default isolation `-default-isolation MainActor` | 6.2 per-module setting (permanent dialect) |

Language modes: `-language-mode 5` and `6` (SwiftPM `swiftLanguageModes`); upcoming features one at a time with `-enable-upcoming-feature X`, testable with `#if hasFeature(X)`; experimental ones with `-enable-experimental-feature X` ([tooling §7](tooling.md#7-source-compatibility-language-modes-and-upcoming-features)).

**Not verified** against a compiler for this page: the `@implementation @c` spelling for C declarations (taken from the book's Attributes section heading only), `@inline(always)` (from the 6.3 release summary), the exact `#if os(...)` names beyond the book's list (`Android`, `WASI` are commonly used, not in the book's grammar), and the C++ snippet's module name `CxxStdlib`.

## Sources

All fetched or read 2026-12-20.

- The Swift Programming Language, swift-book `main` ("Updated for Swift 6.4", 2026-09-14): Reference chapters Lexical Structure (keywords, literals, operators, read in full), Types, Expressions, Statements, Declarations, Attributes, Patterns, Generic Parameters and Arguments (grammar summaries read in full); Guide chapters Basic Operators, Advanced Operators, Closures, Error Handling, Concurrency, Macros, Generics, Enumerations. https://github.com/swiftlang/swift-book · https://docs.swift.org/swift-book/
- Standard library operator and precedence declarations: [`stdlib/public/core/Policy.swift`](https://github.com/swiftlang/swift/blob/main/stdlib/public/core/Policy.swift)
- [CHANGELOG.md](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) sections 6.0–6.5
- Swift Evolution proposals (status lines checked in the repository): SE-0249, 0253, 0279, 0284, 0308, 0310, 0313, 0315, 0335, 0341, 0345, 0346, 0353, 0364, 0365, 0366, 0371, 0377, 0380, 0386, 0390, 0393, 0408, 0409, 0413, 0420, 0430, 0431, 0432, 0436, 0439, 0446, 0449, 0451, 0452, 0453, 0458, 0460, 0461, 0470, 0474, 0476, 0478, 0481, 0483, 0491, 0492, 0493, 0495, 0497, 0503, 0507, 0508, 0517, 0518, 0519, 0522, 0526, 0527, 0531, 0551, 0568, 0571; lifetime-dependency draft (swift-evolution PR #3145). https://github.com/swiftlang/swift-evolution
- Release posts: [6.2](https://www.swift.org/blog/swift-6.2-released/), [6.3](https://www.swift.org/blog/swift-6.3-released/), [6.4](https://www.swift.org/blog/swift-6.4-released/)
- The folder's own pages ([type-system](type-system.md), [effects](effects.md), [memory](memory.md), [metaprogramming](metaprogramming.md), [runtime](runtime.md), [tooling](tooling.md)) for the labelled real snippets reused here
