# Swift

> A compiled, memory-safe, general-purpose language built around **value semantics with compiler-checked safety**: structs, enums and collections are values that copy (cheaply, copy-on-write); `nil`, errors, suspension and data races are all visible in types and checked at compile time; and lower-level control (ownership, borrowed views, no-allocation subsets) is opt-in rather than the default.

Made by Apple, open source since 2015 (swiftlang org, public Swift Evolution process) · first release 2014; current release **6.4.4** (2026-12-16), 6.5 in development · compiles via its own IR (SIL) and LLVM to native code for Apple platforms, Linux, Windows, Android, WebAssembly and (experimental) bare-metal Embedded Swift · mature and widely used; the ownership layer and Swift 6 concurrency model are still being completed.

Back to the [language index](../../README.md). The research assessment (status table, what to take and leave, open questions) is in [assessment](assessment.md); every construct is in [syntax](syntax.md). Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page from documented forms, not compiled. No compiler was run.

## The pitch in one program

Values, typed errors, structured concurrency and an actor, in one file. **(sketch)**

```swift
struct Order: Codable, Hashable, Sendable {        // value type; JSON coding, ==, hash synthesized
  let id: Int
  var items: [String]
}

enum OrderError: Error { case notFound(id: Int), invalid(String) }

actor OrderCache {                                  // its state is reachable only via `await`
  private var byID: [Int: Order] = [:]
  func order(_ id: Int) -> Order? { byID[id] }
  func store(_ o: Order) { byID[o.id] = o }
}

func fetchOrder(_ id: Int) async throws(OrderError) -> Order {   // effects in the signature
  guard id > 0 else { throw .notFound(id: id) }                   // `.notFound` inferred from OrderError
  return Order(id: id, items: ["widget"])
}

func loadAll(_ ids: [Int], into cache: OrderCache) async throws -> [Order] {
  try await withThrowingTaskGroup(of: Order.self) { group in      // children cancelled if one fails
    for id in ids { group.addTask { try await fetchOrder(id) } }  // run in parallel
    var loaded: [Order] = []
    for try await order in group {
      await cache.store(order)                                     // hop onto the actor
      loaded.append(order)
    }
    return loaded
  }
}

func countHits(_ ids: [Int]) async {
  var hits = 0
  await withTaskGroup(of: Void.self) { group in
    group.addTask { hits += 1 }   // error: mutation of captured var 'hits' in concurrently-executing code
  }
}
```

Every effect is marked at the call site (`try`, `await`) and declared in the signature (`async throws(OrderError)`). The task group gives fork/join parallelism whose children cannot outlive the scope. The last function is rejected at compile time in the Swift 6 language mode: a data race is a type error, not a run-time surprise (message from the compiler's diagnostic table, see [effects §6](effects.md#6-sendable-and-region-based-isolation)). And `Order` needed no serialization, equality or hashing code.

## What makes it different

### Structs, enums and collections are values

Assignment copies. Arrays, strings and dictionaries are copy-on-write buffers, so the copy is a pointer until someone writes. **(sketch)**

```swift
var a = [1, 2, 3]
var b = a          // shares one buffer (reference count 2)
b.append(4)        // b copies the buffer first; a is still [1, 2, 3]

struct Point { var x = 0, y = 0 }
var p = Point(); var q = p
q.x = 10           // p.x == 0: no aliasing between p and q
```

The compiler and the collection keep mutation local: no defensive copying, no shared-mutable-state bugs through a struct. Classes opt out and are shared, reference-counted objects ([memory §5](memory.md#5-aliasing-sharing-and-mutation)).

### No null: optionals and exhaustive enums

`T?` is an enum (`.none`/`.some(T)`); a non-optional can never be `nil`. Enums carry payloads and `switch` must cover every case. **(real, TSPL Enumerations)**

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

Optionals in use. **(sketch)**

```swift
if let name = user.nickname { greet(name) }    // unwrap
let display = user.nickname ?? "anonymous"     // default
let len = user.nickname?.count                 // Int?: optional chaining
```

Drop the `.qrCode` case and the compiler reports `switch must be exhaustive`; use `user.nickname.count` and it refuses to compile until the optional is handled.

### Call sites read like sentences

Argument labels are part of a function's name, and trailing closures make APIs look like control flow. This is the thing users notice on day one. **(sketch)**

```swift
func move(_ piece: Piece, from start: Square, to end: Square) { ... }
move(knight, from: .b1, to: .c3)                      // name is move(_:from:to:)

let names = users
  .filter { $0.isActive }                             // trailing closure, $0 shorthand
  .sorted { $0.joined < $1.joined }                   // Date comparison via Comparable
  .map(\.name)                                        // key path used as a function

Button("Save") { save() }                             // SwiftUI: label + action closure
```

The label is not a keyword argument bolted on: `move(_:from:to:)` and `move(_:to:)` are different functions, so overloading by label is ordinary.

### Protocols: interfaces with associated types, defaults and retroactive conformance

A protocol is Swift's type class. Conformances can be added to types you don't own, and extensions supply default methods; generics are constrained by protocols, and `some`/`any` choose static or dynamic dispatch. **(real, TSPL Generics, abridged)**

```swift
protocol Container {
    associatedtype Item
    mutating func append(_ item: Item)
    var count: Int { get }
    subscript(i: Int) -> Item { get }
}

func allItemsMatch<C1: Container, C2: Container>
        (_ someContainer: C1, _ anotherContainer: C2) -> Bool
        where C1.Item == C2.Item, C1.Item: Equatable { ... }
```

Conforming and choosing dispatch. **(sketch)**

```swift
extension Array: Container {}                        // existing members satisfy it (TSPL)
func render(_ shape: some Shape) { ... }             // generic: one static type per call
var shapes: [any Shape] = [Circle(), Square()]       // existential box: dynamic dispatch
```

`some P` (an **opaque type**: the compiler knows the concrete type, the reader does not) keeps static dispatch while hiding types like `JoinedShape<Triangle, JoinedShape<Square, FlippedShape<Triangle>>>` ([type-system §6](type-system.md#6-opaque-some-and-existential-any)).

### Errors and suspension are effects in the type

`throws` (optionally `throws(E)`, one error type, since 6.0) and `async` are part of a function's type; callers must write `try` and `await`. A generic error type that is `Never` for non-throwing closures gives one function for both. **(real, SE-0413)**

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

Throwing is an ordinary return path (no unwinding tables), and `defer` runs on every exit. There is no equivalent polymorphism for `async`: no `reasync` ([effects §9](effects.md#9-effects-as-function-colours)).

### Data races are compile errors

An **actor** owns mutable state and serializes access; **`Sendable`** marks types safe to cross between isolation domains; **region analysis** lets a freshly created non-`Sendable` value move to another domain once, as long as the sender never touches it again. **(real, SE-0414)**

```swift
func openNewAccount(name: String, initialBalance: Double) async {
  let client = Client(name: name, initialBalance: initialBalance)
  await ClientStore.shared.addClient(client)
  client.logToAuditStream() // Error! Already transferred into clientStore's isolation domain... this could race!
}
```

Without the last line the program compiles: `client` is moved, not shared. The compiler's message is `sending 'client' risks causing data races`. Swift 6.2 added a per-module "main actor by default" mode because single-threaded code had become hard to write ([effects §7](effects.md#7-swift-6-data-race-safety-and-the-62-approachable-concurrency-changes)).

### Ownership is opt-in: noncopyable types and borrowed views

Every type is implicitly copyable; `~Copyable` suppresses that, giving a value with one owner and a `deinit` that runs exactly once. `borrowing`/`consuming` say what a function does with it. **(real, SE-0390)**

```swift
struct File: ~Copyable {
  var descriptor: Int32
  consuming func close() { print("closing file") }
  deinit {
    print("deinitializing file")
    closeFile(rawDescriptor: descriptor)
  }
}
do {
  let file = File(descriptor: 42)
  file.close() // consuming use
  // file's deinit runs inside `close`
  print("done writing")
}
```

```swift
let f = File(descriptor: 3); f.close(); f.close()   // error: 'f' consumed more than once (sketch)
let view: Span<UInt8> = bytes.span                   // ~Escapable view: cannot outlive `bytes` (6.2)
```

Ordinary code never writes these annotations; they are for resources and hot paths ([memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

### DSLs from ordinary syntax: result builders

A **result builder** rewrites a closure's statements into nested typed calls, so `if` and loops inside a body become part of the result's static type. It is how SwiftUI views are written. **(sketch)**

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
// body's real type is roughly VStack<TupleView<(Text, _ConditionalContent<Image, Text>, Text)>>
```

The framework diffs view trees by that type; `some View` hides it from the reader ([metaprogramming §5](metaprogramming.md#5-result-builders-and-swiftuis-typed-view-trees)).

### Macros run in a sandbox and see only syntax

Macros (5.9) are Swift programs compiled as compiler plugins, run without file or network access, that turn syntax trees into syntax trees. The standard ecosystem leans on them. **(real, Foundation `Predicate` docs; swift-testing)**

```swift
let messagePredicate = #Predicate<Message> { message in
    message.length < 100 && message.sender == "Jeremy"
}   // compiled into a Codable expression tree; SwiftData turns it into SQL

@Observable final class Model { var count = 0 }   // attached macro rewrites stored properties

@Test func addsUp() { #expect(1 + 1 == 2) }        // on failure prints both sides
```

A macro cannot ask the type checker anything: it sees the text of the declaration it is attached to, nothing more ([metaprogramming §4](metaprogramming.md#4-macros)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| No null dereferences, no unhandled cases | Optionals, exhaustive `switch`, definite initialization | Unwrapping ceremony (`if let`, `guard let`, `??`) |
| Values that don't alias | Structs/enums/collections are values, copy-on-write | Silent O(n) copies when a buffer is shared; atomic reference counts |
| Memory safety without a GC | ARC plus compile-time exclusivity and move checking | Leaked reference cycles unless you write `weak`/`unowned` |
| Data-race freedom at compile time | Actors, `Sendable`, region-based isolation (Swift 6 mode) | Large migration cost; dialect flags (default isolation, upcoming features) |
| Visible, cheap error handling | `throws(E)` as an ordinary return, `try` at call sites | One error type per function; no unions; `async` cannot be abstracted over |
| Expressive generic libraries with stable ABI | Protocols, witness tables, opt-in specialization | Slow unspecialized paths; a runtime that knows about types |
| C/C++/Objective-C/Java interop | Clang importer, generated headers, swift-java | Large toolchain; Apple-centric ecosystem |
| Readable, refactorable APIs | Argument labels, trailing closures, result builders | A constraint solver that can time out on big expressions |

## Where it falls short

- Reference counting is everywhere: cycles leak silently and atomic counts cost time → [memory §13](memory.md#13-what-can-still-go-wrong)
- The type checker can give up: `unable to type-check this expression in reasonable time` → [type-system](type-system.md#type-checker-performance)
- `async` is a colour with no polymorphism; sync code cannot call async code without spawning a `Task` → [effects §9](effects.md#9-effects-as-function-colours)
- No union, literal, refinement, dependent or higher-kinded types; no mapped types → [type-system §10](type-system.md#10-dependent-and-refinement-types-absent)
- Macros are syntax-only, so nothing can be derived from a type's semantics → [metaprogramming §8](metaprogramming.md#8-limits)
- Ownership is incomplete: returning a borrowed view from a user function still needs experimental `@_lifetime` → [memory §17](memory.md#17-what-it-costs-the-programmer)
- Swift 6 concurrency arrived with heavy migration pain and now has several dialects → [effects §7](effects.md#7-swift-6-data-race-safety-and-the-62-approachable-concurrency-changes)
- No contracts or prover; verification is tests plus the compiler's built-in checks → [verification](verification.md)

## Try reading this

A small service module: a protocol-backed store, an actor, `Codable` decoding, typed errors and a swift-testing suite. **(sketch)**

```swift
import Foundation
import Testing

public struct Deployment: Codable, Identifiable, Sendable {
  public let id: UUID
  public var stack: String
  public var status: Status

  public enum Status: String, Codable, Sendable { case pending, running, done, failed }
}

public enum StoreError: Error, Equatable {
  case missing(UUID)
  case corrupt(String)
}

public protocol DeploymentStore: Sendable {
  func load(_ id: UUID) async throws(StoreError) -> Deployment
  func save(_ d: Deployment) async
}

public actor MemoryStore: DeploymentStore {
  private var rows: [UUID: Data] = [:]

  public init() {}

  public func load(_ id: UUID) throws(StoreError) -> Deployment {
    guard let data = rows[id] else { throw .missing(id) }
    do {
      return try JSONDecoder().decode(Deployment.self, from: data)
    } catch {
      throw .corrupt(String(describing: error))
    }
  }

  public func save(_ d: Deployment) {
    rows[d.id] = try? JSONEncoder().encode(d)
  }
}

public func advance(_ id: UUID, in store: some DeploymentStore) async throws(StoreError) -> Deployment {
  var d = try await store.load(id)
  d.status = switch d.status {                 // switch is an expression (5.9)
    case .pending: .running
    case .running: .done
    case .done, .failed: d.status
  }
  await store.save(d)
  return d
}

@Suite struct AdvanceTests {
  @Test func pendingBecomesRunning() async throws {
    let store = MemoryStore()
    let d = Deployment(id: UUID(), stack: "api", status: .pending)
    await store.save(d)
    let next = try await advance(d.id, in: store)
    #expect(next.status == .running)
  }

  @Test func missingIsTyped() async {
    let store = MemoryStore()
    await #expect(throws: StoreError.self) { try await advance(UUID(), in: store) }
  }
}
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code: lexical rules, literals, declarations, patterns, operators and precedence, effects, ownership, macros |
| [assessment](assessment.md) | Release status, core ideas, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Structs/enums/classes/actors, protocols and associated types, packs, `some`/`any`, integer generics, key paths, what is absent, type-checker cost |
| [metaprogramming](metaprogramming.md) | Synthesized conformances, compile-time evaluation, macros and their sandbox, result builders, reflection, `#Predicate` |
| [effects](effects.md) | `throws` and typed throws, `async`/`await`, structured concurrency, cancellation, actors, `Sendable` and regions, task-locals, distributed actors |
| [runtime](runtime.md) | Compilation pipeline (SIL/OSSA), generics by witness tables vs specialization, ABI stability, targets, interop, serialization |
| [memory](memory.md) | ARC as implemented, copy-on-write, exclusivity, `~Copyable`/`~Escapable`, closures, cycles, resources, Embedded and Wasm, six small tasks |
| [verification](verification.md) | What the compiler proves, the strict memory safety audit, run-time checks, testing, external verifiers |
| [tooling](tooling.md) | SwiftPM and Swift Build, formatter, SourceKit-LSP, swift-testing, DocC, the evolution process, language modes |
