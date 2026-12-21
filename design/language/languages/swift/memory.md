# Swift: memory model

Back to [overview](overview.md).

Swift manages memory with **ARC** (automatic reference counting: the compiler inserts increments and decrements of a per-object count, and an object is freed when the count reaches zero), applied to classes, closure contexts, boxes and the buffers inside `Array`/`String`/`Dictionary`. On top of ARC sit **value types with copy-on-write**, the **law of exclusivity** (checked at compile time where possible, at run time otherwise), and since Swift 5.9 a growing **ownership layer**: `borrowing`/`consuming` parameters, affine `~Copyable` types with `deinit`, non-escaping `~Escapable` types with compile-time lifetime dependencies (`Span`, `MutableSpan`, `Ref`, `MutableRef`), and region-based `sending` for concurrency. The newest pieces (lifetime annotations for user functions, linear `@once` closures) are still experimental or in review on 2026-12-20.

| | |
| --- | --- |
| Mechanism | ARC (atomic counts) for reference types; value types inline with copy-on-write buffers; opt-in affine ownership (`~Copyable`) and non-escapable views (`~Escapable`) |
| Decided when | Allocation and freeing: run time (counts). Insertion and removal of count operations, exclusivity of local accesses, ownership of `~Copyable` values, escape of `~Escapable` values, data-race freedom: compile time. Exclusivity of class/global/escaping-captured storage: run time |
| GC? | No tracing GC. Cycles leak unless broken with `weak`/`unowned` |
| RC? | Yes. Atomic on every native object; inline count word, side table once a `weak` reference exists |
| Annotations | Usually none. Optional: `weak`, `unowned`, `unowned(unsafe)`, capture lists, `inout`, `borrowing`, `consuming`, `consume`, `copy`, `~Copyable`, `~Escapable`, `discard self`, `sending`, `@_lifetime` (experimental) |
| Can go wrong at run time | Leaks through cycles; trap on `unowned` read after deinit; trap on dynamic exclusivity violation; trap on out-of-bounds or overflow; silent O(n) copies when a buffer is shared; stack overflow; OOM. Use-after-free only through `unsafe` APIs or `unowned(unsafe)` |

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled. Compiler messages marked "template" are the exact message strings from the compiler's diagnostic tables (`include/swift/AST/DiagnosticsSIL.def`, `DiagnosticsSema.def`, `main` branch, read 2026-12-20) with the `%0` placeholders filled in by hand. No compiler was run for this page.

## 1. The model in one example

One class instance, one copy-on-write array, one noncopyable handle, one borrowed view. **(sketch)**

```swift
final class Logger { var lines: [String] = [] }       // reference type: heap object with a count

struct Fd: ~Copyable {                                  // affine value: at most one owner
  let raw: Int32
  deinit { close(raw) }                                 // runs exactly once, at a known point
}

func run(logger: Logger, bytes: [UInt8]) {
  var copy = bytes                  // copies one pointer, +1 on the buffer's count; no element copy
  copy.append(0)                    // buffer not unique (count 2): append copies the buffer first (CoW)
  let fd = Fd(raw: open("/tmp/x", O_RDONLY))
  let view: Span<UInt8> = copy.span // non-escapable view; `copy` is borrowed while `view` lives
  logger.lines.append("read \(view.count)")  // class property: dynamic exclusivity check on `lines`
  consumeFd(fd)                     // ownership moves; `fd` is dead after this line
}                                   // `copy`'s buffer: -1, freed (count 0). `bytes`: caller still owns it

func consumeFd(_ fd: consuming Fd) { /* ... */ }        // `fd.deinit` runs here, at end of scope
```

| Value | Lives | Freed by, when |
| --- | --- | --- |
| `logger` | Heap object (header: metadata pointer + one 64-bit count word) | The release that drops its strong count to zero, after the caller's last use |
| `bytes` buffer | Heap, shared by caller and callee | Whoever drops the last reference |
| `copy` buffer | New heap buffer made by `append` | Release at the end of `run` (or earlier: Array is "eager-move", see §3) |
| `fd` | Stack (a struct holding an `Int32`) | `deinit` at the end of `consumeFd`, the consumer's scope |
| `view` | Stack (pointer + count) | Nothing to free; the compiler proves it dies before `copy` is mutated or destroyed |

What the compiler checked: `fd` is not used after `consumeFd`; `view` does not escape and `copy` is not mutated while it lives. What the runtime does: count operations (atomic), the uniqueness test in `append`, the exclusivity bookkeeping on `logger.lines`, and the frees.

## 2. Where values live

Structs, enums and tuples are **value types**: stored inline in their variable, their containing value, or registers. Classes, actors, closure contexts and `indirect` enum cases are **reference types** (heap objects with a header and a count). The standard collections are value types whose storage is one counted heap buffer.

| Kind | Placement | Notes |
| --- | --- | --- |
| `Int`, `Double`, small structs, enums without `indirect` | Registers / stack / inline in parent | **Loadable** (fixed known layout) vs **address-only** (layout unknown at compile time, e.g. an unspecialized generic `T`: passed by pointer, sized at run time through the value witness table) ([SIL.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/SIL.md)) |
| `class`, `actor` instances | Heap; may be stack-promoted when the optimizer proves they do not escape | Header = metadata pointer + inline refcount word ([RefCount.h](https://github.com/swiftlang/swift/blob/main/stdlib/public/SwiftShims/swift/shims/RefCount.h)) |
| `Array`, `String`, `Dictionary`, `Set` | Inline: one pointer (String: 16 bytes, small strings stored inline). Elements: counted heap buffer | Copy-on-write (§5) |
| `InlineArray<n, T>` / `[n of T]` (SE-0453/0483, Swift 6.2) | Inline, no heap | Fixed size from an integer generic parameter |
| `UniqueBox<T>` (SE-0517, 6.4) | Heap, single owner, no count | Swift's `Box`/`unique_ptr` |
| `UniqueArray`/`RigidArray` (SE-0527, 6.4) | Heap buffer, single owner, no CoW | Can hold `~Copyable` elements |
| Escaping closure context, captured `var` | Heap box (counted) | Non-escaping closures and boxes can be promoted to the stack by the optimizer |
| `any P` existential | Inline 3-word buffer if the value fits, else a heap box; plus metadata and witness-table pointers | Class-bound existentials are one pointer per protocol ([Embedded docs, Existentials](https://docs.swift.org/embedded/documentation/embedded/existentials)) |

`InlineArray` in action. **(real, Swift 6.2 release post wording; sketch code)**

```swift
var sprites: [40 of Sprite] = .init(repeating: .empty)   // 40 Sprites inline, "without additional heap allocation"
```

Layout control is limited to `@frozen` (fixed layout across library versions), `MemoryLayout<T>` queries, `BitwiseCopyable` (SE-0426: "can be copied with memcpy"), and C-imported structs. There is no `repr(C)` for Swift structs; field order is not guaranteed.

## 3. Who frees, and when

### What the compiler inserts

SILGen (the stage that lowers the typed AST to SIL, Swift's intermediate language) emits an explicit copy or destroy for every ownership event; in **OSSA** (Ownership SSA, SIL form in which every value has exactly one consuming use on every path) the verifier then proves there are no leaks or double frees before optimization. **(real, [Ownership.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/Ownership.md))**

```
sil @stash_and_cast : $@convention(thin) (@owned Klass) -> @owned SuperKlass {
bb0(%kls1 : @owned $Klass): // Definition of %kls1
  %kls2 = copy_value %kls1 : $Klass          // retain
  store %kls2 to [init] %globalMem : $*Klass // "Consuming Use" of %kls2
  %kls1Casted = upcast %kls1 : $Klass to $SuperKlass
  return %kls1Casted : $SuperKlass           // "Consuming Use"
}
```

Ownership kinds on SIL values are `None`, `Owned`, `Guaranteed` (borrowed for a scope), `Unowned`. Optimizations (copy propagation, ARC sequence optimization, loop hoisting, "guaranteed" calling conventions for parameters by default) then delete most copy/destroy pairs; what survives becomes `swift_retain`/`swift_release` calls ([ARCOptimization.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/ARCOptimization.md)).

### When a value dies: three lifetime regimes

A copyable value does not die at a fixed point. The SIL ownership document names three regimes. **(real, [Ownership.md § Variable Lifetimes](https://github.com/swiftlang/swift/blob/main/docs/SIL/Ownership.md))**

| Regime | Applies to | End of life |
| --- | --- | --- |
| Strict | `~Copyable` values | "the point at which the variable is consumed, or, if it is not consumed, the point at which its lexical scope ends", deinits in reverse declaration order, "mirror[ing] the semantics of C++-style deinitializers" |
| Lexical | Copyable non-trivial variables (default) | Anchored to the variable's scope but the optimizer may shorten it, except across a **deinit barrier**: "synchronization points (locks, memory barriers, syscalls, etc.)", "loads of weak or unowned values", "accesses of pointers", "accesses of exclusive variables defined globally or as a class member" |
| Optimized ("eager-move") | `String`, `Array`, `Set`, `Dictionary`, aggregates of them, `@_eagerMove` | "immediately after its last use regardless of the variable's lexical scope and independent of any side-effects present in the deinitializer" |

The practical rule: a class `deinit` may run earlier than the closing brace; `withExtendedLifetime(x) { ... }` pins it. The ARC document adds that deinits "are not sequenced with regards to each other or code in normal control flow" and run synchronously on the releasing thread ([ARCOptimization.md § Deinit Model](https://github.com/swiftlang/swift/blob/main/docs/SIL/ARCOptimization.md)).

### The count word and the side table

Each native object has three counts in one atomic word: strong, unowned, weak. **(real, abridged, [RefCount.h](https://github.com/swiftlang/swift/blob/main/stdlib/public/SwiftShims/swift/shims/RefCount.h))**

```
When the strong RC reaches zero the object is deinited, unowned reference reads become errors,
and weak reference reads become nil. ...
When the unowned RC reaches zero the object's allocation is freed. ...
When the weak RC reaches zero the object's side table entry is freed.
Objects initially start with no side table. They can gain a side table when:
  * a weak reference is formed ...
Strong and unowned variables point at the object.  Weak variables point at the object's side table.
```

| Reference | Counts? | After the object's deinit |
| --- | --- | --- |
| strong (default) | +1 strong | n/a (keeps it alive) |
| `weak var x: T?` | +1 weak, on a **side table** (allocated on first `weak`) | Reads return `nil`; side table freed when the last weak ref goes |
| `unowned let x: T` | +1 unowned | Object memory is kept (zombie) until the unowned count hits 0; a read **traps** in `swift_abortRetainUnowned` |
| `unowned(unsafe)` | Nothing | Undefined behaviour (dangling pointer) |

So `unowned` is memory-safe but keeps the object's allocation alive; `weak` costs a side-table allocation per object that is ever weakly referenced. `weak let` became legal in Swift 6.3 (SE-0481).

### Cost per operation

Every retain/release on a native object is an atomic read-modify-write unless the optimizer removes it; no run-time "is this object thread-local?" fast path like Koka's or biased RC was found in the runtime sources read (`RefCount.h` stores the counts in one `atomic<...>` word). A hidden frontend flag `-assume-single-threaded` exists ("Assume that code will be executed in a single-threaded environment", `Options.td`, marked `HelpHidden`). Statically initialized objects (globals, empty collections) are **immortal**: counts saturate and they are never freed. Measured costs are in §16.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| Memory freed while still referenced | Run time | ARC counts (safe code cannot dangle) |
| Use of uninitialized variable | Compile time | Definite initialization |
| Array/collection index in bounds | Run time (trap) | Library checks; `Span` too |
| Integer overflow | Run time (trap) | `&+` etc. opt out |
| Overlapping access to a local `var`, `inout`, struct property of a local | Compile time | Static exclusivity (SE-0176) |
| Overlapping access to class property, global, `static`, `var` captured by an escaping closure | Run time (trap) | `swift_beginAccess` bookkeeping |
| Use after `consume`, double consume of `~Copyable` | Compile time | Move checker |
| `~Escapable` value outliving its source | Compile time | Lifetime dependence checker |
| Data races between isolation domains | Compile time (Swift 6 language mode) | `Sendable`, actor isolation, region analysis (SE-0414) |
| Isolation assumptions at runtime (`@preconcurrency`, `assumeIsolated`) | Run time (trap) | Dynamic actor isolation checks (SE-0423) |
| `unowned` read after deinit | Run time (trap) | Unowned count |
| Cycles | Not at all | Programmer adds `weak`/`unowned` |
| Unsafe pointer use | Not at all (UB); `-strict-memory-safety` only *flags* it | SE-0458 audit |
| Heap allocation / locks in a function | Compile time, opt-in | `@_noAllocation`, `@_noLocks` (underscored), Embedded "no allocations" |

## 5. Aliasing, sharing and mutation

### Mutable value semantics

Assigning a value type makes an independent value; mutation through one variable is never visible through another. Classes opt out: they are shared and mutable.

```swift
var a = [1, 2, 3]
var b = a        // shares the buffer (count 2)
b.append(4)      // b copies first; a == [1, 2, 3]
```

**(sketch)**

### Copy-on-write is a library pattern over `isKnownUniquelyReferenced`

The standard collections test their buffer's strong count before mutating; user types do the same with `isKnownUniquelyReferenced(&ref)`, which lowers to the SIL `is_unique` instruction. It "only returns true for non-null, native Swift object references with a strong reference count of one" ([ARCOptimization.md § is_unique](https://github.com/swiftlang/swift/blob/main/docs/SIL/ARCOptimization.md)). **(sketch)**

```swift
final class Storage { var items: [Int] = [] }

struct Bag {
  private var storage = Storage()
  mutating func add(_ x: Int) {
    if !isKnownUniquelyReferenced(&storage) {   // takes &: the optimizer must treat it as a possible write
      let fresh = Storage(); fresh.items = storage.items; storage = fresh
    }
    storage.items.append(x)
  }
}
```

The `&` matters: the ARC document explains that the check must look like it may replace the reference, so the optimizer cannot delete the retain that keeps a second variable's copy counted.

### Where it silently copies

| Code | What happens |
| --- | --- |
| `var b = a; b.append(x)` | One full buffer copy at the first write |
| A computed property with `get`/`set` (`obj.prop.append(x)`) | `get` returns a copy (count 2), mutation copies, `set` writes back: O(n) per call. A `yielding mutate` accessor (SE-0474, formerly `_modify`) or `mutate` accessor (SE-0507, 6.4) yields in place |
| `dict[k]!.append(x)` | In place (Dictionary's subscript has a modify accessor) |
| `var tmp = dict[k]!; tmp.append(x); dict[k] = tmp` | Copies: `tmp` and the dictionary both hold the buffer |
| Capturing an array in an escaping closure, then mutating outside | The closure's box and the variable share it; behaviour depends on capture (§7) |
| Passing an array to a `consuming` parameter the caller still uses | Copy of the reference (cheap), then CoW on the callee's first write |
| A long-lived `Span` from `array.span` | No copy, but `array` cannot be mutated while it lives (compile error, not a copy) |

None of these copies is reported. Profiling, or the `ManualOwnership` experimental diagnostic group (`-Wwarning SemanticCopies`, `Features.def`), is how they are found.

### Borrows without references: `inout`, `borrowing`, views

`inout` is semantically copy-in/copy-out and in practice a pointer to the caller's storage, held exclusively for the call. `borrowing` is a shared, read-only loan. Neither can be stored. Storable references to values arrived only with non-escapable types: `Span`/`MutableSpan` for contiguous memory and `Ref`/`MutableRef` for one value (SE-0519, Swift 6.4). **(real, [SE-0519](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0519-ref-mutableref-types.md))**

```swift
var totals = [17, 38]
do {
  let apples = Ref(totals[0])
  print(apples.value) // prints 17
  apples.value += 2   // ERROR, Ref.value is read only
  totals[1] += 1      // ERROR, cannot mutate `totals` while borrowed
}
do {
  var bananas = MutableRef(&totals[1])
  bananas.value += 2  // we can mutate the value through `MutableRef`
  print(totals[1])    // ERROR, totals is exclusively accessed by `bananas`
}
```

### The law of exclusivity

"If a storage reference expression evaluates to a storage reference that is implemented by a variable, then the formal access duration of that access may not overlap the formal access duration of any other access to the same variable unless both accesses are reads" ([Ownership Manifesto](https://github.com/swiftlang/swift/blob/main/docs/OwnershipManifesto.md)). It makes `inout` safe to implement as a pointer and lets the optimizer assume no aliasing. **(real, [TSPL Memory Safety](https://docs.swift.org/swift-book/documentation/the-swift-programming-language/memorysafety))**

```swift
var stepSize = 1
func increment(_ number: inout Int) { number += stepSize }
increment(&stepSize)
// Error: Conflicting accesses to stepSize.
```

The static error (template, `exclusivity_access_required`):

```
error: overlapping accesses to 'stepSize', but modification requires exclusive access; consider copying to a local variable
note: conflicting access is here
```

When the compiler cannot see both accesses (class properties, globals, statics, escaped captures), it emits `swift_beginAccess`/`swift_endAccess` calls that keep a per-thread access set and trap on conflict. **(real, runtime message, [Exclusivity.cpp](https://github.com/swiftlang/swift/blob/main/stdlib/public/runtime/Exclusivity.cpp))**

```
Simultaneous accesses to 0x600000c04230, but modification requires exclusive access.
Previous access (a modification) started at ...
Current access (a read) started at:
```

The dynamic check is per thread and "best-effort": "It is not required to detect race conditions" (manifesto). Cross-thread races are the concurrency checker's job (§11). It is on in release builds since Swift 5 ([Swift 5 exclusivity post](https://www.swift.org/blog/swift-5-exclusivity/)). `-enforce-exclusivity=unchecked` turns it off.

Stored properties of a local struct may be accessed in overlapping ways when the compiler can prove independence ("You're accessing only stored properties ... The structure is the value of a local variable ... not captured by any closures, or ... only by nonescaping closures", TSPL).

## 6. Linearity, affinity, uniqueness in the types

Swift's substructural features are expressed as **suppressible protocols**: every type is implicitly `Copyable` and `Escapable`, and `~Copyable` / `~Escapable` removes the default ("maybe copyable", TSPL Generics).

| Feature | Proposal, status (2026-12-20) | Substructural meaning |
| --- | --- | --- |
| `borrowing` / `consuming` parameters, `copy x` | SE-0377, Swift 5.9 | Explicit ownership convention; implicit copies of such parameters are errors |
| `consume x` | SE-0366, 5.9 | Ends a local binding's lifetime (copyable or not) |
| `~Copyable` structs/enums, `deinit`, `discard self` | SE-0390, 5.9 | **Affine**: used at most once, destroyed implicitly otherwise |
| Generics over `~Copyable` (`Optional`, `Result`, `UnsafePointer` too) | SE-0427/0437, 6.0 | Polymorphism over copyability |
| Partial consumption of fields | SE-0429, 6.0 | |
| `switch` that borrows or consumes | SE-0432, 6.0 | |
| `~Escapable`, `Span`, `RawSpan`, `MutableSpan`, `OutputSpan` | SE-0446/0447/0456/0467/0485, 6.2 | Values that cannot outlive a source |
| Lifetime dependency annotations `@lifetime(...)` | Not reviewed. Experimental `@_lifetime` under `-enable-experimental-feature Lifetimes` (pitch #3, Feb 2026; draft PR swift-evolution#3145) | Rust-style lifetime parameters, but on the function, not the type |
| `~Copyable`/`~Escapable` associated types | SE-0503, 6.4 | |
| `borrow`/`mutate` accessors; `Ref`/`MutableRef`; `UniqueBox`; `UniqueArray`; `Iterable` (borrowing `for`) | SE-0507/0519/0517/0527/0516, 6.4 | First-class borrows, unique ownership containers |
| Dynamic casts of noncopyable values | SE-0572, accepted, in the 6.5 changelog | |
| `deinit` may mutate/consume fields | SE-0544, accepted | |
| `Disconnected<T>`: keep a region "disconnected" through storage | SE-0538, accepted | Uniqueness for concurrency |
| `@once` (exactly once, **linear**) and `@callable(once)` (at most once) closures; invertible `Deinitable` | SE-0571, review ended 2026-12-17, decision not found | First **linear** types: "must be consumed exactly once and cannot be implicitly destroyed" |

### `~Copyable` in practice

**(real, [SE-0390](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0390-noncopyable-structs-and-enums.md))**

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
// Output: closing file / deinitializing file / done writing
```

`discard self` ends `self`'s lifetime without running `deinit`, for consuming methods that already released the resource (e.g. a throwing `close()`). The compiler restricts it (templates): "can only 'discard' type 'FileDescriptor' if it contains trivially-destroyed stored properties at this time" and "must consume 'self' before exiting method that discards self".

### Annotation vs inference

Ownership on copyable code is inferred (defaults: parameters `borrowing` at the ABI level, initializer/setter arguments `consuming`), and the explicit modifiers "impact only the relative efficiency ... not correctness" (TSPL Declarations). For `~Copyable` values the programmer must pick `borrowing`, `consuming` or `inout` on every parameter. **(real, TSPL Generics)**

```swift
func g<AnotherType: ~Copyable>(y: inout AnotherType) {
    let y1 = y  // The assignment consumes y's value.
    let y2 = y  // Error: Value consumed more than once.
}
```

Template: `error: 'y' consumed more than once`, with notes `consumed here`.

### Polymorphism over it

`<T: ~Copyable>` accepts both; extensions are implicitly `Copyable`-constrained unless they say `where T: ~Copyable`; `Optional<T: ~Copyable>` and `struct Box<T: ~Copyable>: ~Copyable` with `extension Box: Copyable where T: Copyable` give conditional copyability. Existentials take `any P & ~Copyable`. There is no polymorphism over *escapability with lifetimes* beyond `~Escapable` generics; protocol lifetime requirements are a "future direction" of the draft.

### Uniqueness without types

Uniqueness of a CoW buffer is a run-time fact (count = 1), not a type. `UniqueArray`/`UniqueBox` (6.4) move it into the type: noncopyable containers that never need the test. Region-based isolation (§11) is a third, flow-sensitive notion of uniqueness used only for concurrency.

## 7. Closures

A closure is a function pointer plus a context. **Non-escaping** closures (the default for function parameters) cannot be stored or outlive the call; **escaping** closures (`@escaping`, stored properties, returned closures) can. Captured `var`s are captured **by reference** (a shared heap box when the closure escapes); `let`s and capture-list entries are copied into the context at creation. **(real, TSPL Closures)**

```swift
func makeIncrementer(forIncrement amount: Int) -> () -> Int {
    var runningTotal = 0
    func incrementer() -> Int {
        runningTotal += amount
        return runningTotal
    }
    return incrementer
}
```

"It does this by capturing a *reference* to `runningTotal` and `amount` ... As an optimization, Swift may instead capture and store a *copy* of a value if that value isn't mutated by a closure, and if the value isn't mutated after the closure is created." `runningTotal` therefore lives in a counted heap box shared by every call. The compiler's performance guide states the implementation rule: "When a var is captured by an escaping closure, the compiler must allocate a heap box to store the var ... This even includes situations where the underlying type of the captured binding is trivial! In contrast, when captured a `let` is captured by value" ([OptimizationTips.rst](https://github.com/swiftlang/swift/blob/main/docs/OptimizationTips.rst)).

| Question | Answer |
| --- | --- |
| Where does it live? | Escaping: counted heap context. Non-escaping: context can be on the stack |
| Copy it? | Yes, closures are reference types ("Closures Are Reference Types", TSPL): copying retains the context |
| Call twice? | Yes. Captured `~Copyable` values are only borrowable inside, so a closure can never consume them today (SE-0571 would add `@once`) |
| Capture `inout`? | Only non-escaping: template `escaping closure captures 'inout' parameter 'x'` |
| Exclusivity of captured `var`s | Static for non-escaping, dynamic for escaping |
| Cycles | `self.handler = { self.x }` is a cycle; break with `[weak self]` or `[unowned self]`. Escaping closures must write `self.` explicitly so the capture is visible |
| Send to another task? | Must be `@Sendable` (all captures `Sendable`, no mutable captured `var`s) or a `sending` closure (region-checked) |
| Serialize? | No. Closures have no serializable form; distributed actors send method calls, not closures ([runtime.md](runtime.md#distributed-actors-serialize-calls-not-closures)) |

Noncopyable captures (template `sil_movechecking_capture_consumed`):

```
error: non-'Copyable' 'nc' cannot be consumed when captured by an escaping closure or borrowed by a non-'Escapable' type
```

## 8. Cyclic and shared data

ARC never frees a cycle. One edge of every cycle must be `weak` (optional, becomes `nil`) or `unowned` (non-optional, traps if used after the target dies). **(real, TSPL ARC)**

```swift
class HTMLElement {
    let name: String
    let text: String?
    lazy var asHTML: () -> String = {
            [unowned self] in
        if let text = self.text { return "<\(self.name)>\(text)</\(self.name)>" }
        else { return "<\(self.name) />" }
    }
    ...
}
```

| Structure | Usual Swift encoding | Cost |
| --- | --- | --- |
| Tree with parent pointers | `children: [Node]` strong, `weak var parent: Node?` | Side table per parent; optional unwrap on every upward step |
| Doubly linked list | `next` strong, `unowned(unsafe)` or `weak` `prev` | `weak`: side tables; `unowned(unsafe)`: unsafe |
| Graph | Array of nodes + integer indices; or `Unmanaged`/unsafe pointers | Indices: manual validity |
| Delegates, observers | `weak var delegate` | — |
| Cache | `NSCache` (Apple) or a dictionary of weak boxes | No weak-keyed dictionary in the standard library |
| Shared immutable data | A `let` class instance or a CoW value: every holder adds one count | Atomic increments when shared across threads |

There is no cycle collector, no "leak at exit" report in the runtime, and Embedded Swift's status page says weak and unowned references are "not yet supported" (a `main`-branch diagnostic, `attribute 'weak' in Embedded Swift requires a 64-bit target`, suggests they are arriving on 64-bit targets; **unverified** which release).

## 9. Resources that are not memory

Three mechanisms, from oldest to newest. **Class `deinit`**: runs when the last strong reference goes, at a point the optimizer may move (§3). **`defer`**: runs at scope exit on every path, including `throw`; since Swift 6.4 a `defer` body may `await` (SE-0493). **`~Copyable` with `deinit`**: runs at a precise point (consume or scope end), cannot be duplicated, and a `consuming` method can offer a throwing alternative with `discard self`.

Errors in Swift are ordinary return paths, not unwinding exceptions, so a `throw` runs every `defer` and every pending destructor. A **trap** (failed precondition, `fatalError`, overflow, force-unwrap of `nil`) terminates the process: no `defer`, no `deinit`. `deinit` cannot throw.

Cancellation shields (SE-0504, 6.4) make cleanup that checks `Task.isCancelled` run to completion. **(real, [Swift 6.4 CHANGELOG](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md))**

```swift
func example() async {
  let resource = getResource()
  defer { await resource.cleanup() }
  try resource.doSomething()
}
```

No mechanism forces a resource to be explicitly closed (a "must use" or linear resource): a `~Copyable` value that is forgotten is silently destroyed by its `deinit`. SE-0571's `@once` closures are the first must-consume values, and SE-0571 says user-defined linear types may come "in the future".

## 10. Effects, continuations and async

Swift has no first-class continuations or effect handlers. `async` functions compile to coroutine-style split functions whose frames are allocated per task in stack order rather than on the thread's stack (from general knowledge of the runtime's task allocator; not re-verified in source for this page); `withCheckedContinuation`/`withUnsafeContinuation` expose a **one-shot** continuation for bridging callbacks. Resuming a checked continuation twice traps; never resuming leaks the task (the checked version logs a warning). Swift 6.4 adds a safe noncopyable `Continuation` (SE-0528) that makes "resume exactly once" a compile-time property, and 6.5 a split continuation/waiter form (SE-0564).

| Concern | Swift |
| --- | --- |
| Multi-shot continuations | Not expressible |
| Async frames | Per-task allocation, freed when the frame returns |
| Values held across `await` | Kept alive by the frame; non-`Sendable` values may not cross an isolation hop unless their region is disconnected |
| `~Copyable` across `await` | Allowed in a frame; cannot be captured by escaping `Task { }` closures to be consumed (until `@once`) |
| `~Escapable` across `await` | Allowed within one function; a `Span` cannot be captured by an escaping closure |
| Cancellation | Cooperative flag; nothing is freed or unwound by cancellation itself |
| Async colouring | Yes: `async` is a function colour; see [effects.md](effects.md#9-effects-as-function-colours) |

## 11. Concurrency

Swift 6 language mode makes data races compile errors through **isolation domains**: each actor instance, each global actor (`@MainActor`), and "nonisolated" code. A value may cross between domains if its type is `Sendable` (checked structurally: value types of `Sendable` parts, final classes with immutable `Sendable` state, actors) or, since SE-0414, if the compiler proves it sits in a **disconnected region** (a group of non-`Sendable` values not reachable from any other domain). After sending, the region is dead in the sender. **(real, [SE-0414](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0414-region-based-isolation.md), abridged)**

```swift
func openNewAccount(name: String, initialBalance: Double) async {
  let client = Client(name: name, initialBalance: initialBalance)
  await ClientStore.shared.addClient(client)
  client.logToAuditStream() // Error! Already transferred into clientStore's isolation domain... this could race!
}
```

Without the last line the program is accepted: `client` is fresh, so its region is disconnected, and it is not used after it moves into the actor. The compiler's wording for the error is the template `sending 'client' risks causing data races` (group `SendingRisksDataRace`). `sending` on a parameter or result (SE-0430) states that the value must be (or will be) disconnected at the boundary. `Disconnected<T>` (SE-0538, accepted) preserves that property through storage. **(real, SE-0538)**

```swift
var deque = UniqueDeque<Disconnected<NonSendable>>()
deque.append(Disconnected(NonSendable()))
guard var disconnected = deque.popFirst() else { return }
let element = disconnected.consume()
Task { print(element) }
```

Atomic reference counts make sharing immutable objects across threads safe without locks; mutable shared state goes into an `actor` (serial executor) or a `Mutex` (SE-0433, noncopyable) or `Atomic<T>` (SE-0410). `nonisolated(unsafe)` and `@unchecked Sendable` opt out without checks. Exclusivity's dynamic check is per thread and does not catch races.

## 12. Escape hatches

| Hatch | What it allows | Marked how |
| --- | --- | --- |
| `UnsafePointer`/`UnsafeMutablePointer`/`Raw`/`Buffer` variants | Manual allocate/initialize/deinitialize/deallocate, pointer arithmetic | Name contains `Unsafe`; with `-strict-memory-safety` every use needs `unsafe expr` |
| `withUnsafeBytes(of:)`, `withUnsafeBufferPointer` | Scoped raw access (escaping the pointer is UB) | Being replaced by `RawSpan(bytesOf:)`, `Span(ofOne:)` (SE-0551, 6.5) |
| `Unmanaged<T>` | Manual retain/release across C callbacks (`passRetained`, `takeRetainedValue`) | |
| `unowned(unsafe)`, `@unchecked Sendable`, `nonisolated(unsafe)` | Skip a check | Flagged by strict memory safety |
| `ManagedBuffer` | A class with a tail-allocated element region: the CoW building block | Safe API with unsafe accessors |
| `withTemporaryAllocation` | Stack-preferring scratch buffer (now with `OutputSpan`, SE-0524) | |
| C/C++ interop | Imported pointers are `Unsafe*`; C++ `std::span` bridges to `Span` (6.4) | |
| Custom allocator | Not per type. Embedded Swift asks the platform for `swift_allocate`/`swift_deallocate`-style entry points; SE-0454 (accepted) is a custom allocator for the toolchain itself | |

Strict memory safety (SE-0458, opt-in, Swift 6.2) is an **audit mode**, not a safe subset that removes unsafe features. **(real, Swift 6.2 CHANGELOG)**

```swift
func evilMalloc(size: Int) -> Int {
  // use of global function 'malloc' involves unsafe type 'UnsafeMutableRawPointer'
  return Int(bitPattern: malloc(size))
}
func evilMalloc(size: Int) -> Int {
  return unsafe Int(bitPattern: malloc(size)) // no warning
}
```

Template: `warning: expression uses unsafe constructs but is not marked with 'unsafe'` (group `StrictMemorySafety`). The 6.3 changelog marks `Span.bytes` `@unsafe` after the fact: padding bytes in a stored value may be uninitialized, so viewing any `Span<T>` as raw bytes is only safe for padding-free `T`.

## 13. What can still go wrong

| Failure | Possible in safe Swift? | Why |
| --- | --- | --- |
| Use-after-free, double free | No | ARC; move checker for `~Copyable` |
| Dangling borrow/view | No | `~Escapable` + lifetime checker |
| Leak through cycles | **Yes** | RC; nothing reports it |
| Leak by never resuming a continuation | Yes | Task frame retained |
| Trap on `unowned` read | Yes | By design |
| Exclusivity trap | Yes (class/global/escaped storage) | Dynamic enforcement |
| Data race | No in Swift 6 mode without `unsafe`/`@unchecked`/`@preconcurrency` escapes | Isolation checking |
| Silent O(n) copy | Yes | CoW on a shared buffer |
| Deinit runs "early" | Yes, for copyable classes (lexical-lifetime rules) | Lifetime shortening |
| Stack overflow | Yes | Deep recursion; recursive `release` of long chains (a linked list freed node by node) |
| GC pauses | No GC; but freeing a large graph happens on the releasing thread at once | RC |
| OOM | Yes; allocation failure traps | |
| Fragmentation | Platform `malloc` decides | |

## 14. Proofs and erasure

Swift has no prover. Ownership and lifetime facts are compile-time only and fully erased: `~Copyable`, `~Escapable` and lifetime dependencies have no run-time representation (the draft lifetime proposal: "enforced entirely at compile time; it requires no run-time support"). The only "proof-like" artefacts are OSSA's invariants, checked by the SIL verifier inside the compiler, and the move checker's flow analysis. See [verification.md](verification.md).

## 15. Other targets

| Target | Memory model there |
| --- | --- |
| Apple platforms, Linux, Windows, Android (official SDK since 6.3) | Full runtime: ARC, metadata, existentials, reflection |
| WebAssembly (official SDK since 6.2; `wasm32-unknown-wasip1`, `-threads` variant) | Same ARC model inside **linear memory** (the stdlib is built on wasi-libc's `malloc`); not WasmGC. Embedded Swift "is commonly used when building for Wasm" for size ([docs/WebAssembly.md](https://github.com/swiftlang/swift/blob/main/docs/WebAssembly.md)). `wasm64` is not supported by WASI |
| Browser via JavaScriptKit | Two heaps: Swift objects in linear memory (RC), JS objects in the JS GC heap referenced by handle. A `JSClosure` (Swift closure exposed to JS) must be released by hand: in one build mode its `deinit` does `fatalError("release() must be called on JSClosure objects manually before they are deallocated")`; BridgeJS's `JSTypedClosure` adds a `FinalizationRegistry` "safety net ... non-deterministic and should not be relied on" ([JSClosure.swift](https://github.com/swiftwasm/JavaScriptKit/blob/main/Sources/JavaScriptKit/FundamentalObjects/JSClosure.swift)) |
| Embedded Swift (experimental) | No runtime metadata processing; generics fully specialized; classes still RC'd on a heap the platform supplies; "non-allocating" subset bans classes, `indirect` enums, escaping closures with captures, async calls, and the heap collections ([vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/embedded-swift.md)) |

The Embedded subset as documented today. **(real, [Embedded Swift: Language subset](https://docs.swift.org/embedded/documentation/embedded/languagesubset))**

```
Not available: Runtime reflection (Mirror APIs).
Not available: Calling generic functions on values of protocol type ("existentials").
Not available: Standard library types that rely on the above, for example Codable, are not allowed.
Not available: Printing and stringification of arbitrary types ...
Not available: Using non-final generic class methods.
Not available: Weak and unowned references are not allowed (unsafe unowned references are available).
```

The brief's premise "no existential metadata" is out of date: the vision was revised so that "dynamic language features are available so long as their costs can be scoped to their actual usage", and Swift 6.4 added existentials and `any Error` throwing to Embedded.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Swift programs spent 32% of run time on RC operations; biased RC made them 22.5% faster on average | Choi, Shull, Torrellas, PACT 2018 ([paper](https://iacoma.cs.uiuc.edu/iacoma-papers/pact18.pdf)) | Medium: 2018 compiler, before OSSA; Swift never adopted biased RC |
| Run-time exclusivity checks: impact "should be small in most cases" | [Swift 5 exclusivity post](https://www.swift.org/blog/swift-5-exclusivity/) | Author's statement, no numbers |
| Embedded "Hello World" can be "a few hundred bytes"; runtime library "less than a kilobyte" | [Embedded introduction](https://docs.swift.org/embedded/documentation/embedded/introduction) | Vendor claim, size only |
| Full Swift runtime + stdlib "around 5MB of binary size" on large OSes | [Embedded vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/embedded-swift.md) | Vendor claim |
| JavaScriptKit bridging "up to 40 times faster than earlier dynamic bridging" | [Swift 6.4 release post](https://www.swift.org/blog/swift-6.4-released/) | Vendor claim, no methodology on the page |
| `UniqueArray`, `UniqueBox`, `Iterable` avoid CoW checks, counts and per-element copies | Swift 6.4 release post | Qualitative |

No official benchmark compares ARC overhead before and after OSSA, or Swift against a GC'd language, on this date; the swift repo's `benchmark/` suite tracks regressions but publishes no headline numbers.

## 17. What it costs the programmer

Most Swift code writes no memory annotations. The costs come in four places.

| Cost | Example |
| --- | --- |
| Breaking cycles by hand | Every closure stored on `self` needs `[weak self]` thinking; every back-pointer needs `weak` |
| Invisible copies and counts | CoW copies on shared buffers; atomic retains in hot loops; get/set accessors that copy |
| `~Copyable` friction | Every parameter must say `borrowing`/`consuming`/`inout`; many protocols and generic APIs still assume `Copyable` (6.4 added `Equatable`/`Hashable`/`Comparable`) |
| Lifetimes not yet stable | Returning a `Span` or a struct containing a `Ref` from a user function needs `@_lifetime` and an experimental flag |
| Escaping closures and noncopyables | A consumed capture is always an error today |
| Concurrency diagnostics | Swift 6 mode's `Sendable`/isolation errors; 6.2's `-default-isolation MainActor` was added because "Writing a single-threaded program is surprisingly difficult under the Swift 6 language mode" ([approachable concurrency vision](https://github.com/swiftlang/swift-evolution/blob/main/visions/approachable-concurrency.md)) |

Diagnostics (templates from `DiagnosticsSIL.def`):

```
error: 'x' used after consume
note: write 'copy x' to keep 'x' valid after this consume
error: 'x' is borrowed and cannot be consumed
note: make 'x' a 'consuming' parameter to take ownership of it
error: missing reinitialization of inout parameter 'buf' after consume
error: lifetime-dependent value escapes its scope
note: it depends on the lifetime of argument 'array'
note: this use causes the lifetime-dependent value to escape
error: sending value of non-Sendable type 'Client' risks causing data races
```

The fix-it style notes ("write 'copy x'", "make 'x' a 'consuming' parameter") are a deliberate design: the move checker proposes the explicit operation it would otherwise have inserted.

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch)**

```swift
func doubleAll(_ xs: inout [Int]) {
  for i in xs.indices { xs[i] *= 2 }       // first write: uniqueness test; copies once if shared
}

func doubleAllSpan(_ xs: inout [Int]) {
  var s = xs.mutableSpan                   // SE-0467; forces unique storage, then no further tests
  for i in s.indices { s[i] *= 2 }
}

func doubleAll(_ xs: consuming UniqueArray<Int>) -> UniqueArray<Int> {
  for i in xs.indices { xs[i] *= 2 }       // SE-0527: noncopyable, never shared, never copied
  return xs
}
```

The `Array` versions are in place only if the caller's buffer is uniquely referenced at run time; otherwise one silent copy. The `UniqueArray` version is in place by type. `UniqueArray`'s exact subscript/indices API is **unverified** (from the proposal summary only).

### 2. Call a closure twice

**(sketch)**

```swift
func applyTwice<T>(_ f: (T) -> T, _ x: T) -> T { f(f(x)) }

final class Prefix { let s: String; init(_ s: String) { self.s = s } }
let p = Prefix("> ")
let out = applyTwice({ p.s + $0 }, "hi")   // context borrows `p` (non-escaping: no box needed)
```

Fine: closures are copyable and callable any number of times; the context holds `p` alive. If the closure consumed a noncopyable capture, it is rejected today (`non-'Copyable' ... cannot be consumed when captured by an escaping closure ...`, or "is borrowed and cannot be consumed" for a non-escaping one); under SE-0571 it would be typed `@callable(once)` and `applyTwice` would reject it with `'f' consumed more than once`.

### 3. Tree with parent pointers

**(sketch)**

```swift
final class Node {
  let label: String
  weak var parent: Node?          // side table on the parent; nil after parent dies
  var children: [Node] = []
  init(_ label: String) { self.label = label }
  func add(_ c: Node) { c.parent = self; children.append(c) }
}

var root: Node? = Node("root")
root!.add(Node("leaf"))
root = nil   // root's strong count 0 → deinit → children array released → leaf freed
```

Freeing is automatic once the only strong cycle edge is `weak`. Making `parent` strong leaks both nodes silently. A value-type tree cannot have parent pointers at all; the index-in-array encoding is the MVS alternative.

### 4. Open a file, use it, guarantee it is closed

**(sketch, after SE-0390's `FileDescriptor`)**

```swift
struct FileDescriptor: ~Copyable {
  private let fd: Int32
  init(path: String) throws(OpenError) {
    let fd = open(path, O_RDONLY)
    guard fd >= 0 else { throw OpenError(errno) }
    self.fd = fd
  }
  borrowing func read(into buf: inout [UInt8]) throws(IOError) { /* ... */ }
  consuming func close() throws(IOError) {   // explicit, can report errors
    let rc = Glibc.close(fd)
    discard self                             // skip deinit: already closed
    if rc != 0 { throw IOError(errno) }
  }
  deinit { _ = Glibc.close(fd) }             // implicit, errors swallowed
}

func firstLine(_ path: String) throws -> [UInt8] {
  let f = try FileDescriptor(path: path)
  var buf = [UInt8](repeating: 0, count: 4096)
  try f.read(into: &buf)                     // if this throws: f's deinit runs on the error path
  try f.close()
  return buf
}
```

A `throw` is an ordinary return, so `deinit` runs on every error path; a trap kills the process without running it. `discard self` is legal here because the only stored property is a trivial `Int32`. Forgetting both `close()` and the `deinit` is impossible, but forgetting to call `close()` is silent (the `deinit` covers it).

### 5. Share a large immutable value between two concurrent tasks

**(sketch)**

```swift
func stats(_ data: [UInt8]) async -> (Int, Int) {      // [UInt8] is Sendable
  async let a = data.reduce(0) { $0 &+ Int($1) }        // child task captures `data`: +1 count (atomic)
  async let b = data.filter { $0 == 10 }.count           // second child: +1
  return await (a, b)                                    // no element copied; buffer freed after last release
}
```

No copy: both child tasks retain the same buffer. Because neither mutates it, CoW never triggers. A non-`Sendable` class instance instead would be rejected ("sending value of non-Sendable type ... risks causing data races") unless both tasks only read it from the same actor.

### 6. Use after free / use after move

**(sketch)**

```swift
let f = try FileDescriptor(path: "/tmp/x")
try f.close()
try f.read(into: &buf)
// error: 'f' used after consume
// note: consumed here

var xs = [1, 2, 3]
let ys = consume xs      // SE-0366 works on copyable locals too
print(xs)                // error: 'xs' used after consume

final class C {}
let c = C(); let d = c   // copy of a class reference: just a retain; both valid
```

Rejected at compile time for `consume`d bindings and consumed `~Copyable` values; for ordinary copies nothing is "moved", ARC keeps the object alive.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| ARC as the base, ownership layered on top (Swift's path) | Unannotated code is simple and safe; ownership only where performance needs it | Atomic counts everywhere; cycles leak; invisible copies; the ownership layer took 2023–2026 and is still incomplete |
| Suppressible defaults (`~Copyable`, `~Escapable`, `~Deinitable`) | One mechanism for affine, non-escaping and linear values; generic code opts in per parameter | Every library API must be audited for "maybe copyable"; conditional conformances multiply |
| Lifetime annotations on functions, not types (`@lifetime(borrow self)`) | No lifetime parameters in type signatures | Still experimental after three pitches; protocols cannot state lifetime requirements yet |
| Fix-it diagnostics that name the explicit operation (`write 'copy x'`) | Users learn ownership from the compiler | — |
| Law of exclusivity, static where possible, dynamic otherwise | Enables `inout`-as-pointer and no-alias optimization while allowing classes | Per-thread dynamic checks; traps rather than compile errors for class/global state |
| CoW collections + uniqueness test | Value semantics with cheap copies | Silent O(n) copies; performance depends on a count the user cannot see |
| Unique containers in the type (`UniqueArray`, `UniqueBox`) | No runtime test, noncopyable elements | Two families of collections |
| Region-based isolation + `sending` | Moves of non-`Sendable` graphs between threads without copying or annotations at most sites | Flow-sensitive errors that are hard to explain; regions lost through storage (hence `Disconnected<T>`) |
| `weak` via side tables, `unowned` via a separate count | No per-object cost until used; safe `unowned` | Zombie objects for `unowned`; side-table allocation for `weak` |
| An audit mode for unsafety (`-strict-memory-safety`, `unsafe expr`) | Grep-able, reviewable trust boundary | Opt-in; does not remove unsafe APIs |
| An embedded mode that is a subset, not a dialect | Same source compiles in both; costs scoped to features used | Two compilation models to maintain; reflection and `Codable` gone |
| Linear closures (`@once`) | Exactly-once callbacks, consumable captures | Containers cannot hold linear values (`Optional<@once () -> Void>` cannot be formed) |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

No sibling page in this folder predates this one. Statements elsewhere in the research set that this research contradicts or qualifies (not edited):

- [memory-concepts.md §2.4](../../memory-concepts.md#24-escape-analysis) says a language without a GC "cannot 'silently move to the heap'" and that Swift "copies the value out". Swift does silently move escaping captured `var`s into counted heap boxes (TSPL: closures capture "a *reference*"); RC, not a GC, frees them.
- [memory-concepts.md §12.1](../../memory-concepts.md#121-closures) row "MVS (Swift, Hylo): ... Escaping closures capture copies". In Swift, escaping closures capture `var`s by reference through a shared heap box (mutations are visible both ways); `let`s and capture-list entries are copied into the context.
- [memory-concepts.md §8.5](../../memory-concepts.md#85-what-mvs-cannot-express) lists "Long-lived view into a value: ... a non-escaping `Span` (Swift), scoped to a call". Since Swift 6.4, `Ref`/`MutableRef` (SE-0519) and `Span` can be stored in local bindings and in fields of `~Escapable` types and live past a call; only returning them from user functions still needs the experimental `@_lifetime`.
- [memory-concepts.md §8.2](../../memory-concepts.md#82-swift-ownership-borrowing-consuming-copyable) calls `~Copyable` types "affine, like Rust values". True, but SE-0571 (review ended 2026-12-17) introduces Swift's first linear values (`@once` closures, `Deinitable` invertible protocol).
- [memory-concepts.md §12.8](../../memory-concepts.md#128-compiling-to-javascript-or-wasmgc) marks "Swift's Wasm SDK uses linear memory, not WasmGC" as unverified. The stdlib for `wasm32-unknown-wasip1` is built on wasi-libc ([docs/WebAssembly.md](https://github.com/swiftlang/swift/blob/main/docs/WebAssembly.md)), i.e. linear memory; no WasmGC backend is documented.
- The brief for this folder describes Embedded Swift as having "no existential metadata". The vision was revised to allow existentials with costs "scoped to their actual usage", and Swift 6.4 shipped existentials and `any Error` in Embedded.

## Sources

All fetched 2026-12-20.

- The Swift Programming Language (swift-book `main`, "Updated for Swift 6.4", revision 2026-09-14): chapters Memory Safety (read in full), Automatic Reference Counting, Closures, Deinitialization, The Basics § Memory Safety, Generics § Implicit Constraints, Declarations § parameter modifiers. https://github.com/swiftlang/swift-book
- [OptimizationTips.rst](https://github.com/swiftlang/swift/blob/main/docs/OptimizationTips.rst) (boxes for captured `var`s, generics and specialization)
- Ownership Manifesto (law of exclusivity, enforcement kinds): https://github.com/swiftlang/swift/blob/main/docs/OwnershipManifesto.md
- SIL docs: [SIL.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/SIL.md) (lexical lifetimes, loadable/address-only), [Ownership.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/Ownership.md) (OSSA, three lifetime regimes, deinit barriers), [ARCOptimization.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/ARCOptimization.md) (is_unique, deinit model), [FunctionAttributes.md](https://github.com/swiftlang/swift/blob/main/docs/SIL/FunctionAttributes.md) (`no_locks`, `no_allocation`)
- Runtime source: [RefCount.h](https://github.com/swiftlang/swift/blob/main/stdlib/public/SwiftShims/swift/shims/RefCount.h) (counts, side table, lifecycle), [Exclusivity.cpp](https://github.com/swiftlang/swift/blob/main/stdlib/public/runtime/Exclusivity.cpp) (trap message)
- Diagnostics tables: [DiagnosticsSIL.def](https://github.com/swiftlang/swift/blob/main/include/swift/AST/DiagnosticsSIL.def), [DiagnosticsSema.def](https://github.com/swiftlang/swift/blob/main/include/swift/AST/DiagnosticsSema.def); flags: [Options.td](https://github.com/swiftlang/swift/blob/main/include/swift/Option/Options.td); feature status: [Features.def](https://github.com/swiftlang/swift/blob/main/include/swift/Basic/Features.def); [UnderscoredAttributes.md](https://github.com/swiftlang/swift/blob/main/docs/ReferenceGuides/UnderscoredAttributes.md) (`@_noAllocation`, `@_noLocks`)
- [CHANGELOG.md](https://github.com/swiftlang/swift/blob/main/CHANGELOG.md) sections 6.2–6.5 (read in full); GitHub releases list (6.4.4 released 2026-12-16)
- Swift Evolution proposals, status lines checked in the repo on 2026-12-20: SE-0176, 0366, 0377, 0390 (sections on use, consuming, closures, deinit, discard), 0414 (examples), 0426, 0427, 0429, 0430, 0432, 0446, 0447, 0453, 0458, 0467, 0507 (intro), 0517 (full), 0519 (full detailed design), 0527 (intro), 0538 (design), 0544 (intro and design), 0571 (proposed solution, parameter conventions, type-system impact); draft "Compile-time lifetime dependency annotations" (swift-evolution PR #3145, read through "Dependent function results") and [pitch #3](https://forums.swift.org/t/pitch-3-compile-time-lifetime-dependency-annotations/84968)
- Visions: [embedded-swift.md](https://github.com/swiftlang/swift-evolution/blob/main/visions/embedded-swift.md) (full), [webassembly.md](https://github.com/swiftlang/swift-evolution/blob/main/visions/webassembly.md), [memory-safety.md](https://github.com/swiftlang/swift-evolution/blob/main/visions/memory-safety.md) (outline), [approachable-concurrency.md](https://github.com/swiftlang/swift-evolution/blob/main/visions/approachable-concurrency.md)
- Embedded Swift docs (DocC JSON): introduction, language subset, status, existentials. https://docs.swift.org/embedded/documentation/embedded
- [docs/WebAssembly.md](https://github.com/swiftlang/swift/blob/main/docs/WebAssembly.md); JavaScriptKit [README](https://github.com/swiftwasm/JavaScriptKit) and `JSClosure.swift`
- Release posts: [Swift 6.2](https://www.swift.org/blog/swift-6.2-released/), [6.3](https://www.swift.org/blog/swift-6.3-released/), [6.4](https://www.swift.org/blog/swift-6.4-released/); [Swift 5 exclusivity](https://www.swift.org/blog/swift-5-exclusivity/)
- Choi, Shull, Torrellas, *Biased Reference Counting*, PACT 2018 (via the primer)

Not verified: the exact runtime text of the `unowned` trap; whether non-escaping closure contexts are always stack-allocated; which release brings `weak`/`unowned` to Embedded Swift; `UniqueArray`'s exact API; the outcome of SE-0571's review.
