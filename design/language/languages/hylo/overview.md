# Hylo

> A native, garbage-collector-free systems language in which the programmer never sees a reference. It is built around **mutable value semantics**: every variable owns an independent value, mutation happens in place, and the only aliasing is temporary access passed down the call stack, checked by the compiler without lifetime annotations.

Made by Dimi Racordon and Dave Abrahams (with Sean Parent, Lucian Radu Teodorescu, Ambrus Tóth) · started as Val in 2022; current compiler `hylo-new` v0.0.11 (2026-12-15), `main` at 2026-12-20 · native code via LLVM on Linux, macOS, Windows, plus WebAssembly from a contributor's fork · **pre-release: "not ready to be used yet"**; the rewrite has no `String`, `Array` or `print`, and closures, errors and concurrency do not compile yet.

Every form on this page carries the folder's status label: **Implemented** (accepted by `hylo-new` at `main` 2026-12-20, per its test suite or standard library), **Implemented (old)** (worked only in the retired compiler `hylo-lang/hylo`), **Specified** (tour, specification or papers; no compiler), **Planned**. Snippets are **(real)**, copied or lightly abridged from a cited source, or **(sketch)**, written for this page and never compiled. Nothing was compiled or run. Each label says which compiler the form was checked against.

## The pitch in one program

**(sketch; every form is Implemented, checked against `hylo-new` tests `subscript-decomposition-2.hylo`, `exclusivity-violation.hylo`, `conditional-sink.hylo`)**

```hylo
// A subscript *projects* one of its arguments instead of returning a reference to it.
subscript pick(c: Bool, x: inout Int32, y: inout Int32) inout -> Int32 {
  if c { yield &x } else { yield &y }   // suspends here while the caller uses the value
}

fun bump(_ v: inout Int32) { &v += 1 }                // inout: exclusive, mutated in place
fun total(_ a: Int32, _ b: Int32) -> Int32 { a + b }  // let (the default): read, never copied
fun keep(_ v: sink Int32) -> Int32 { v }              // sink: ownership moves to the callee

public fun main() -> Int32 {
  var a: Int32 = 20
  var b: Int32 = 0

  inout p = &pick[true, &a, &b]  // p IS a's storage: no pointer, no lifetime parameter
  &p = 21                        // every mutation is marked with `&`
  // _ = total(a, b)             // error: illegal 'let' access (a and b are lent to p)
  bump(&p)                       // last use of p: the subscript resumes, a == 22

  let s = total(a, b)            // 22
  let k = keep(s)                // s is consumed here
  // _ = s                       // error: use of consumed object
  return k + (1 as Int32)        // exit status 23
}
```

`pick` hands the caller one of its arguments for mutation, the way a Rust function returning `&mut i32` would, but nothing in the signature names a lifetime and no reference value exists at run time: the compiler keeps `pick`'s frame on the stack and runs the caller's code as a callback. While `p` is alive, `a` and `b` are inaccessible; after its last use they are usable again. Copies never happen implicitly, ownership transfer is a parameter convention, and destruction is inserted after each value's last use. All of it is checked by abstract interpretation of the compiler's IR ([verification](verification.md#the-borrow-checker-as-abstract-interpretation)).

## What makes it different

### There are no references, so every value is independent

A **mutable value semantics** (MVS) language has no classes and no stored pointers in safe code; values form trees whose parts are owned by wholes. Assigning into a `var` or building a tuple *consumes* the source; a copy is a method call. **(real, [tour: bindings](https://hylo-lang.org/docs/user/language-tour/bindings/); Specified for `Float64` printing, the consumption rule is Implemented)**

```hylo
public fun main() {
  var weight = 1.0
  var base_length = 2.0
  var length = base_length   // consumes base_length (no implicit copy)
  &length += 3.0
  let measurements = (weight, length)   // consumes weight and length
  print(weight)              // error: `weight` used after being consumed here
  print(base_length)         // error: `base_length` used after being consumed here
}
```

The tour's messages are the designed ones; `hylo-new` prints `error: use of consumed object`. The fix is `weight.copy()`. A scoped `@implicitcopy` opt-out is Specified only.

### Four parameter conventions say everything about aliasing

`let` (read; nobody else may write during the call), `inout` (exclusive mutation), `sink` (ownership transfer), `set` (initialize uninitialized storage). **(real, [tour: functions and methods](https://hylo-lang.org/docs/user/language-tour/functions-and-methods/); Implemented in `hylo-new`)**

```hylo
type Vector2 = {Float64, Float64}

fun offset_let(v: let Vector2, by delta: let Vector2) -> Vector2 { (v.0 + delta.0, v.1 + delta.1) }
fun offset_inout(target: inout Vector2, by delta: Vector2) { &target.0 += delta.0 ; &target.1 += delta.1 }
fun offset_sink(base: sink Vector2, by delta: Vector2) -> Vector2 {
  &base.0 += delta.0
  return base                   // OK: base is owned, so it may escape
}
fun init_vector(target: set Vector2, _ x: sink Float64, _ y: sink Float64) { &target = (x, y) }
```

Rejected: returning a `let` parameter (it cannot escape), passing `&v` and `v` to the same call (overlap), using `v` after `offset_sink(v, ...)`. The tour maps them to Rust `&T`, `&mut T`, move, and C++ placement `new`.

### Projections replace returned references

A **subscript** (or a `property`, a subscript without parameters) is a **yield-once coroutine**: it runs to `yield`, the caller uses the yielded value, then it resumes. It can project a part that is not stored anywhere. **(real, [hylo-new Docs/SubscriptDecomposition.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/SubscriptDecomposition.md); subscripts Implemented, this exact program is a design-document example)**

```hylo
subscript bit(i: Int, of n: inout Int) inout -> Bool {
  let m = 1 << i
  let b = n & m != 0
  yield b                               // the caller mutates b...
  &n = if b { n | m } else { n & ~m }   // ...then the write-back runs
}

public fun main() {
  var x = 0b11
  inout b = &bit[1, of: &x]
  &b = false
  print(x) // 1 (i.e., 0b01)
}
```

`hylo-new` compiles projections without heap allocation (a "ramp" on the stack plus the caller's code as a "plateau" callback; [runtime](runtime.md#subscripts-ramps-slides-and-plateaus)). It rejects a second yield: `error: subscript cannot project more than once`.

### Borrow checking without lifetimes

The **law of exclusivity** (a value being mutated is reachable through no other path) is checked flow-sensitively. Even a projection that might be either of two variables freezes both. **(real, `hylo-new` [`negative/exclusivity-violation.hylo`](https://github.com/hylo-lang/hylo-new/tree/main/Tests/CompilerTests/negative); Implemented)**

```hylo
subscript either(x: auto Int, y: auto Int) auto -> Int {
  let { x }
  inout { &x }
}

public fun main() {
  var w = 0
  var x = 0
  let y = either[w, x]     // lifetime of y starts here
  use(w)                   // OK: reading alongside a let projection
  modify(&w)               // error
  use(y)                   // lifetime of y ends here
  inout z = either[&w, &x]
  use(w)                   // error
  modify(&z)
}
```

```text
negative/exclusivity-violation.hylo:18.3-13: error: illegal 'inout' access
negative/exclusivity-violation.hylo:33.3-9: error: illegal 'let' access
```

### One name, several conventions: bundles

A **bundle** groups `let`/`inout`/`sink`/`set` variants of one operation; the compiler picks a variant per call site from whether the receiver is marked `&` and whether it is used again. Missing variants are synthesized (`sink` from `let` or `inout`). **(real, `hylo-new` `positive/member-bundle.hylo`; Implemented)**

```hylo
struct A {
  public memberwise init
  public fun f(x: inout B) auto -> B {   // `auto` marks a bundle in hylo-new
    let   { (A(), B()) }
    inout { B() }
  }
}

public fun main() {
  var a = A()
  var b = B()
  check<B>(&a.f(&b))        // receiver marked & : the inout variant
  check<{A, B}>(a.f(&b))    // the let variant
}
```

The tour writes bundles without `auto` (`fun offset(by:) -> Vector2 { let {..} inout {..} sink {..} }`), the older syntax. A missing variant is a real error: `cannot call bundle of type '[Void](auto A) auto -> B { let }' mutably`.

### Leaving out one trait makes a type linear

`Movable`, `Copyable` and `Deinitializable` are ordinary traits with synthesized bodies. A type that is not `Deinitializable` cannot be dropped implicitly, so every path must consume it. **(real, `hylo-new` `negative/impossible-implicit-deinit.hylo`; Implemented)**

```hylo
struct S {
  var x: Void
  fun destroy() sink { _ = self.x }
  memberwise init
}

public fun main() {
  var s = S(x: ())
  if true { s.destroy() }     // the else path forgets to consume s
}
```

```text
error: no given instance of 'Deinitializable<S>' in this scope
```

Destruction of ordinary values happens right after their last use, not at the end of the scope.

### Traits are implicit parameters, and conformances can be local

`T is Equatable` desugars to an implicit parameter (a **given**) holding the conformance's witness. Conformances need not be globally unique; they can be declared in a function, and resolution picks the smallest derivation. **(real, `hylo-new` `positive/local-given.hylo` and [State-of-Generics.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/State-of-Generics.md); Implemented)**

```hylo
trait P {}
struct A {}
struct B {}

fun f<where B is P>() {}

fun g() {
  given A is P {}                     // a conformance scoped to this function
  given <where A is P> => B is P {}   // a conditional conformance, also local
  f()                                 // resolves B is P via A is P
}
```

Without the givens: `error: no given instance of 'P<B>' in this scope`. Any value can be a given (`given let logger = Logger(...)`), which gives lexically scoped dependency injection ([effects](effects.md#resources-and-scopes)). Higher-kinded parameters (`T :: * -> *`) and associated types are Implemented to type checking.

### Generic code compiles without boxing

`hylo-new` compiles generics either by monomorphization or by **existentialization**: type parameters become run-time type witnesses (size, alignment) and trait constraints become witness tables, yet values stay unboxed on the stack. **(real, [Depolmorphization.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/Depolmorphization.md); Implemented)**

```hylo
fun swap<T is Movable>(a: inout T, b: inout T) {
  var x = a ; a = b ; b = x
}
```

```text
fun swap(_:_:).existentialized(let %p0: Type, let %p1: Movable<?0>, inout %p2: ?0, inout %p3: ?0, set %p4: Void)
%r0 = alloca %r1 as ?0, #preferred      // stack slot sized by the type witness
```

### Concurrency without function colouring (designed, not built)

`spawn` and `await` run on stackful coroutines, so no function is marked `async`; exclusivity on captures is meant to rule out data races. **(real, [tour: concurrency](https://hylo-lang.org/docs/user/language-tour/concurrency/); Specified; a prototype existed in the old compiler)**

```hylo
fun my_concurrent_sort(a: inout ArraySlice<Element>) {
  if a.count < size_threshold { a.sort() } else {
    let mid = sort_partition(&a)
    inout (lhs, rhs) = &a.split(at: mid)     // two disjoint mutable projections
    &rhs.drop_first(1)
    let handle = spawn(fun() { my_concurrent_sort(&rhs) })
    my_concurrent_sort(&lhs)
    handle.await()
  }
}
```

Nothing in `hylo-new` implements `spawn`, closures or `throws` yet ([effects](effects.md#status)).

### The surprise for newcomers: `&` and whitespace are grammar

`&` is not "address of"; it marks every mutation site and may appear only there. Infix operators need spaces on both sides, and two statements on one line need `;`. **(real, `hylo-new` negative tests; Implemented)**

```hylo
inout (y, z) = (&x, &x)   // error: '&' may only be used to assign a variable, form a binding, or pass an argument
return return             // error: consecutive statements on the same line must be separated by ';'
```

Argument labels are part of a function's name (`scale(_:by:)` and `scale(_:uniformly_by:)` are different functions). The tour says that is the *only* way to share a base name; `hylo-new` also resolves overloads by expected type (`positive/overloading-1.hylo`).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Memory safety with no GC and no reference counting | Single ownership, destruction at last use, no stored references | Graphs, back-pointers and shared caches become indices or unsafe `Pointer` code |
| Rust-level aliasing guarantees with no lifetime syntax | Accesses are second-class (parameters and projections only) | You cannot name or compare two lifetimes; returning "a reference into" an argument must be a `subscript` |
| Local reasoning and data-race freedom by construction | A `let` or `inout` argument is reachable by nobody else during the call | `&` at every mutation, a convention on every parameter |
| Views, lenses and in-place element updates without proxy types | Projections are yield-once coroutines compiled without heap allocation | Each projection is a call plus a callback unless inlined |
| Visible costs | No implicit copies; `.copy()` is written | Noise for cheap copyable data until `@implicitcopy` exists |
| Must-consume resources without new keywords | Linearity is the absence of `Deinitializable` | Generic code must constrain `T is Deinitializable` to drop a `T` |
| Scoped, explicit dependency injection | Traits and context are implicit parameters resolved by proof search | Incoherence: generic types cannot carry constraints |
| A language you can study, not yet use | Principled rewrite with >10x faster front end | No strings, collections, closures codegen, errors or concurrency in `hylo-new` |

## Where it falls short

- The current compiler cannot run the tour's hello world: no `String`, `print`, `Array` ([assessment](assessment.md#what-the-current-compiler-does)).
- Shared and cyclic data have no safe answer besides index-based stores ([memory](memory.md#8-cyclic-and-shared-data)).
- Lambdas parse and type-check but do not compile in `hylo-new` ([memory](memory.md#7-closures)).
- Error handling and concurrency exist only as designs; the spec and the tour disagree on `async` ([effects](effects.md#status)).
- No macros, reflection, dependent or literal types ([metaprogramming](metaprogramming.md#8-scorecard)).
- Diagnostics are terse compared with what the tour promises ([memory](memory.md#error-messages-what-the-docs-promise-vs-what-compilers-print)).
- No published benchmarks of Hylo-compiled programs; performance evidence is from Swift and toy compilers ([runtime](runtime.md#performance-evidence)).
- The specification is self-described as "quite outdated" and differs from both compilers' syntax ([syntax](syntax.md#19-syntax-that-changed-recently-or-is-unstable)).

## Try reading this

**(sketch in `hylo-new` syntax: struct, enum, trait, `given`, bundle, `match`, `while`, conventions; not compiled. `Float64` arithmetic and `match` are Implemented; `match` reaches type checking only)**

```hylo
/// A 2-D vector stored inline (no heap).
public struct Vec2 is Movable & Copyable & Deinitializable {
  public var x: Float64
  public var y: Float64
  public memberwise init

  /// One operation, two written variants; `sink` is synthesized.
  public fun offset(by d: Vec2) auto -> Vec2 {
    let   { Vec2(x: x + d.x, y: y + d.y) }
    inout { &x += d.x ; &y += d.y }
  }
}

public trait Shape {
  fun area() -> Float64
  fun translate(by d: Vec2) inout
}

public enum Figure is Deinitializable {
  case circle(center: Vec2, radius: Float64)
  case rect(origin: Vec2, size: Vec2)
}

public given Figure is Shape {
  public fun area() -> Float64 {
    match self {
      case .circle(center: _, radius: let r) { 3.14159 * r * r }
      case .rect(origin: _, size: let s) { s.x * s.y }
    }
  }
  /// `inout` may consume self, as long as a value is back on exit.
  public fun translate(by d: Vec2) inout {
    &self = match self {
      case .circle(center: sink let c, radius: sink let r) { .circle(center: c.offset(by: d), radius: r) }
      case .rect(origin: sink let o, size: sink let s) { .rect(origin: o.offset(by: d), size: s) }
    }
  }
}

/// Generic over any Shape; `T is Shape` is an implicit witness parameter.
fun total_area<T is Shape>(_ a: T, _ b: T) -> Float64 { a.area() + b.area() }

/// Builds a figure into uninitialized storage.
fun make_unit_square(_ out: set Figure) {
  &out = .rect(origin: Vec2(x: 0.0, y: 0.0), size: Vec2(x: 1.0, y: 1.0))
}

public fun main() {
  var sq: Figure
  make_unit_square(&sq)                       // `set`: sq starts uninitialized
  var c = Figure.circle(center: Vec2(x: 0.0, y: 0.0), radius: 1.0)

  var steps = 0
  while steps < 3 {
    &c.translate(by: Vec2(x: 1.0, y: 0.0))    // in place; c is exclusively lent
    &steps += 1
  }
  precondition(total_area(sq, c) > 4.0)       // sq and c are read, not copied
}                                             // sq and c are destroyed after their last use
```

Hylo has no test framework; the compiler's own tests are `.hylo` files whose first line states the expected outcome (`//! exit-status:23`, `//! stage:typing`) plus `.diagnostics.expected` files ([verification](verification.md#testing-as-evidence)).

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with its status in `hylo-new`, the old compiler and the spec |
| [assessment](assessment.md) | Project status and velocity, what to take and leave, open questions, all sources |
| [memory](memory.md) | The core page: MVS, conventions, projections, exclusivity, definite (de)initialization, linearity, closures, what MVS cannot express, Rosetta tasks |
| [type-system](type-system.md) | Values, numbers, enums and matching, unions (old), traits as givens, coherence, associated and higher-kinded types, bundles, existentials |
| [metaprogramming](metaprogramming.md) | Implicit resolution as type-level search, synthesized conformances, conditional compilation, type witnesses, scorecard |
| [effects](effects.md) | Access effects, errors, structured concurrency without colouring, givens as context |
| [runtime](runtime.md) | Pipeline, Hylo IR, existentialization, witness tables, subscript decomposition, ABI, targets, C/C++ interop |
| [verification](verification.md) | Local reasoning, Swiftlet soundness, the borrow checker as abstract interpretation, safety definitions, contracts in doc comments |
| [tooling](tooling.md) | `hc`, module archives and interface hashes, LSP, playground, debugging, stability |
