# Hylo: memory model

Hylo manages memory with **mutable value semantics (MVS)**: every variable owns an independent value, mutation is allowed, and the safe language has **no references a program can store**. Each value has one owner, so the compiler knows statically when each value dies and inserts its destruction there. There is no garbage collector and no reference counting in the language. Access to a value that lives somewhere else is passed only *down* the call stack, as a parameter convention (`let`, `inout`, `sink`, `set`) or as a **projection** (a scoped access to a value or a part of one, produced by a `subscript` or `property` that `yield`s). A flow-sensitive "borrow checker" over the compiler's IR enforces the rules, with no lifetime annotations. What MVS cannot express (graphs, parent pointers, shared mutable state) is written with indices into a collection or with unsafe `Pointer`s. Back to [overview](overview.md).

| | |
| --- | --- |
| Mechanism | Single ownership of values (whole/part trees), destruction at last use, second-class accesses (parameter conventions, projections), law of exclusivity |
| Decided when | Compile time: lifetimes, initialization state, exclusivity, where destruction goes. Run time: bounds checks and `precondition` traps; heap allocation and free inside library types (`Array`) |
| GC? | No |
| RC? | Not in the language. The current standard library uses none; papers describe copy-on-write (a reference count used as a uniqueness test) as an implementation option, which Hylo's own `Array` does not use (§5) |
| Annotations the programmer writes | A convention on each parameter (`let` is the default), `&` at every mutation site, explicit `.copy()`, capture lists for `sink` captures, conformances to `Movable` / `Copyable` / `Deinitializable` |
| What can go wrong at run time | Traps (bounds checks, `precondition`, integer overflow); OOM; stack overflow; leaks or use-after-free only through `Pointer`/FFI; no data races in safe code is a *design* claim, the concurrency model is not implemented (§11) |

**Status labels on this page** (see [overview](assessment.md#status-labels)): **Implemented** = accepted by the current compiler `hylo-new` v0.0.11 (2026-12-15) according to its test suite; **Implemented (old)** = worked in the retired compiler (`hylo-lang/hylo`, "outdated implementation"), not yet in `hylo-new`; **Specified** = in the language tour, specification or papers, in no compiler; **Planned** = roadmap or open discussion. Snippets are **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, never compiled). Nothing was compiled or run for this page.

## 1. The model in one example

The site's headline program: a subscript projects the longer of two strings, and a function mutates that projection in place. **(real, [introduction](https://hylo-lang.org/introduction/); Specified, since `hylo-new` has no `String` yet)**

```hylo
subscript longer_of(_ a: inout String, _ b: inout String): String {
  if b.count() > a.count() { yield &b } else { yield &a }
}

fun emphasize(_ z: inout String, strength: Int = 1) {
  z.append(repeat_element("!", count: strength))
}

public fun main() {
  var (x, y) = ("Hi", "World")
  emphasize(&longer_of[&x, &y])
  print("${x} ${y}") // "Hi World!"
}
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `x`, `y` (the `String` headers) | `main`'s stack frame | `main`, after each one's last use (the `print`) |
| The bytes of each string | Heap buffer owned by that `String` value | The `String`'s deinitializer, run when its owner dies |
| `z` inside `emphasize` | Nowhere new: `z` is the caller's `y`, accessed through a pointer the compiler passes | Not `emphasize`'s concern: `inout` parameters must be alive on exit |
| The projection `longer_of[&x, &y]` | The subscript's frame stays live (on the stack) while the caller uses the yielded value | The subscript resumes after the last use of the projection and finishes |

The introduction's own reading: "No pointers or references are used (`&` in Hylo does not mean 'address of'—it simply marks a mutation), and no unnecessary allocation occurs." While `emphasize` runs, nothing else can observe or touch `y`: "The language guarantees to `emphasize` that the value of `z` will not be accessed via `x` or `y` (or any other means) until that function returns."

## 2. Where values live

All types are value types; there are no classes. A struct, tuple, enum or fixed-size buffer (`T[n]`) is stored inline in its owner: on the stack for a local, inside the enclosing value for a part. Only types that hold a `Pointer` to dynamic storage (the old standard library's `Array`, `String`) reach the heap, and they free it themselves. **(real, [tour: basic types](https://hylo-lang.org/docs/user/language-tour/basic-types/); Implemented for tuples and `T[n]`)**

```hylo
public fun main() {
  let a = ((42, 1.0), 2.3, 3)   // nested tuples, all inline
  precondition(a.2 == 3)
  precondition((a.0).1 == 1.0)
}
```

The specification gives three lifetime categories for memory locations. **(real, [specification §Memory location lifetime](https://hylo-lang.org/docs/reference/specification/), abridged)**

> A memory location allocated for an object declared by a global binding declaration has *static lifetime* [...] declared by a local binding has *automatic lifetime* [...] allocated by a call to `Builtin.aligned_alloc(alignment:byte_count:)` has *dynamic lifetime* [...] A program shall terminate the lifetime of a dynamic memory location by calling `Builtin.dealloc`.

### Layout

The `hylo-new` ABI document fixes the record layout: members are sorted by decreasing alignment, then declaration order, so the compiler, not the programmer, decides field order. **(real, [hylo-new Docs/ABI.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/ABI.md))**

```text
A record's members are laid out in decreasing order of alignment, or when equal, in declaration order.
Enums with 0 or 1 cases have no discriminator.
0-sized objects are not guaranteed to have a unique address.
```

| Question | Answer |
| --- | --- |
| Boxed vs unboxed | Unboxed by default; nothing is boxed implicitly. Generic code compiled by *existentialization* reads size and alignment from a run-time type witness and still allocates the value inline on the stack ([runtime](runtime.md#existentialization-generics-without-boxing-or-copies)) |
| Layout control by the user | None in the language (no `repr(C)`). C structs are mirrored by hand today; a Clang-based importer is a design ([runtime](runtime.md#interop-with-c-and-c)) |
| Values in registers | Calling convention: `let` and `sink` arguments no larger than a pointer go in registers; larger ones and all `inout`/`set` arguments are passed by address; results larger than a pointer are written to caller-provided storage |
| Resilience | A module may be an ABI boundary: across it, layout is opaque and read from type witnesses |

### `let` bindings do not copy

A `let` binding to an existing value is an immutable projection of it, not a copy, so storage is allocated only when the initializer produces a new value. **(real, [old compiler Docs/LocalBindings.md](https://github.com/hylo-lang/hylo/blob/main/Docs/LocalBindings.md))**

```text
For a `let` binding of type `T`:
1. no storage is allocated if all its initializers evaluate to lvalues;
2. storage of type `T` is allocated if all its initializers evaluate to rvalues;
3. storage of type `Optional<T>` is allocated if one of its initializers evaluates to an rvalue and another to an lvalue.
```

## 3. Who frees, and when

The owner frees. A value's owner is the binding, parameter or enclosing value that holds it, and since there are no stored references, there is exactly one. The compiler ends each binding's lifetime **after its last use** (not at the end of its lexical scope) and inserts a call to the type's deinitializer there. **(real, [specification §Lifetime](https://hylo-lang.org/docs/reference/specification/))**

```hylo
fun main() {
  var count = 1 // lifetime of 'count' begins here
  &count += 1   // a use of 'count'
  print(count)  // last use of 'count', lifetime ends afterward
  print("done")
}
```

### Definite initialization and definite deinitialization

**Definite initialization** is a data-flow analysis that proves storage is initialized before it is read; Hylo extends it to **definite deinitialization**, proving that every object is destroyed exactly once before its storage goes away, and inserts the destruction itself. Both run on the IR as an abstract interpreter (a program that executes the IR over abstract states such as "initialized / uninitialized / partially initialized" instead of concrete values). **(real, [old Docs/DefiniteInitialization.md](https://github.com/hylo-lang/hylo/blob/main/Docs/DefiniteInitialization.md))**

```text
DI guarantees that objects are treated as linear resources.
Specifically, it ensures that any object assigned to a register is consumed exactly once and that, given a memory location `l`:
- loading `l` or starting a `let` or `inout` on `l` cannot occur unless the object at `l` is fully initialized; and
- deallocating `l` or starting a `set` borrow on `l` cannot occur unless the referred storage is uninitialized or the object that occupied it has been fully consumed.
```

When control flow merges and an object is initialized on one path but not another, the pass destroys it on the path where it is still alive. The `hylo-new` test suite pins this behaviour, including the error it exposes in a loop. **(real, [`negative/conditional-sink.hylo`](https://github.com/hylo-lang/hylo-new/tree/main/Tests/CompilerTests/negative); Implemented)**

```hylo
fun f0(x: sink Int) {
  // Deinitialization is inserted in the else branch of the condition.
  if x > 0 { _ = x }
}

fun f1(x: sink Int) {
  // Deinitialization is inserted before the loop, revealing an illegal use.
  while x > 0 { _ = x }
}
```

```text
negative/conditional-sink.hylo:8.8-14: error: use of consumed object
  while x > 0 { _ = x }
       ~~~~~~
```

### The cost the authors document: loops

"Borrow checking Hylo" reports one place where the rule costs performance: when a variable is uninitialized before a loop and assigned inside it, the compiler destroys the value at the end of each iteration instead of reusing it. **(real, [Borrow checking Hylo §4.3.4](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo))**

> An unfortunate consequence of this solution is that move-assignment can never occur on a variable in the body of a loop unless this variable is definitely initialized before the first iteration. In our particular example, it confines the lifetime of the array's out-of-line storage to the body of a loop, causing a new heap allocation at each iteration.

### What runs at run time

| Operation | Run-time cost |
| --- | --- |
| Destroying a value with no out-of-line storage | Nothing (the synthesized deinitializer is a no-op) |
| Destroying a value that owns heap storage | Its `deinit`: destroy the elements, then `free` |
| `let` / `inout` access | A pointer, or a register for small `let` values; no count, no check |
| Moving (`sink`, `var y = x`) | A bitwise copy at most, and often none: "A sunk argument is not actually moved in memory until and unless it escapes the callee" ([Val object model](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf)) |
| Copying | Only where `.copy()` is written; cost is whatever that type's `copy` does (eager, element by element, for the old `Array`) |
| Projection | A call to the subscript's "ramp", which calls back into the caller's code; no heap allocation ([runtime](runtime.md#subscripts-ramps-slides-and-plateaus)) |

## 4. Static vs runtime: what is checked when

| Property | When | By what | Status |
| --- | --- | --- | --- |
| No use of uninitialized or consumed storage | Compile time | Definite initialization over IR | Implemented |
| Every owned value destroyed exactly once | Compile time (destruction inserted) | Definite deinitialization | Implemented |
| No overlapping mutable access (law of exclusivity) | Compile time | Exclusivity analysis over IR | Implemented |
| A `let` parameter or projection does not escape | Compile time | Escapability: only escapable objects can be returned, stored, or sunk | Implemented as an access check (the exact message for returning a `let` parameter is unverified); friendly fix-it messages Specified |
| No dangling access after the owner dies | Compile time, by construction | Accesses are second-class; projections end before their source can be consumed | Implemented for parameters and projections |
| Array index in bounds | Run time | `precondition` in the subscript, traps | Implemented (old) |
| Integer overflow | Run time | Traps (`division-by-zero-*`, `trap-*` tests) | Implemented |
| Type-correct downcast | Run time | `as!` terminates on failure | Specified (no existentials in `hylo-new`) |
| Data-race freedom | Compile time, by the same exclusivity rule applied to captures of spawned work | Design claim | Specified |
| Pointer validity, no aliasing through `Pointer` | Not at all | Programmer's responsibility; violation is undefined behaviour | Implemented |
| Leaks | Not at all | No check; leaks need `Pointer` or FFI in safe code is the design claim | n/a |

The `hylo-new` design note on undefined behaviour states the two laws safe code upholds and that unsafe code must not break. **(real, [hylo-new Docs/Undefined-Behavior.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/Undefined-Behavior.md))**

> In entirely safe code, the compiler upholds these properties:
> - An active non-`set` projection of type `T` always refers to a complete object of type `T`.
> - if *x* is an active `sink`, `set`, or `inout` projection of an object *y*, no other active projection overlaps *y*.

## 5. Aliasing, sharing and mutation

### The four parameter conventions

A **parameter-passing convention** says what the callee may do with an argument and what the caller must guarantee. **(real, [tour: functions and methods](https://hylo-lang.org/docs/user/language-tour/functions-and-methods/); Implemented)**

```hylo
type Vector2 = {Float64, Float64}

fun offset_let(v: let Vector2, by delta: let Vector2) -> Vector2 {   // let: the default
  (v.0 + delta.0, v.1 + delta.1)
}

fun offset_inout(target: inout Vector2, by delta: Vector2) {           // inout
  &target.0 += delta.0
  &target.1 += delta.1
}

fun offset_sink(base: sink Vector2, by delta: Vector2) -> Vector2 {    // sink
  &base.0 += delta.0
  &base.1 += delta.1
  return base        // OK; base escapes here!
}

fun init_vector(target: set Vector2, _ x: sink Float64, _ y: sink Float64) {  // set
  &target = (x, y)
}
```

| Convention | Callee may | Callee may assume | Caller must | Rust / C++ analogue (the tour's own) |
| --- | --- | --- | --- | --- |
| `let` (default) | Read | No one mutates the argument during the call, not even another thread or a captured closure | Not mutate it for the call's duration | `&T` / `T const&` "with the additional static guarantee that there is no way the referenced parameters can be modified during the call" |
| `inout` | Read, mutate, even destroy and re-create, as long as a value is back on exit | Only it can observe or change the value during the call | Mark the argument `&`, pass a mutable place, no overlapping argument | `&mut T` / `T&` plus exclusivity |
| `sink` | Own it: read, mutate, store, return, destroy | It is the sole owner | Give it up; the binding is dead afterwards | Pass by move / `T&&` after `std::move`, but the moved-from binding is gone, not a hollow shell |
| `set` | Must initialize it | It starts uninitialized | Pass uninitialized storage | Placement `new` |

Two more conventions appear in sources: `auto` (also written `yielded` in older text) marks a subscript parameter whose convention follows the variant being used, and `lazy` marks an argument that is evaluated only if the callee uses it (`Bool.infix&&(other: lazy Bool)` in the `hylo-new` standard library; Implemented). `inout` may even destroy its argument temporarily. **(real, tour)**

```hylo
fun offset_inout(v: inout Vector2, by delta: Vector2) {
  let temporary = v.copy()
  v.deinit()
  // `v` is not bound to any value here
  &v = (temporary.0 + delta.0, temporary.1 + delta.1)
}
```

`sink` and `inout` are interchangeable, which the compiler uses to synthesize one from the other (§17, method bundles). **(real, tour)**

```hylo
fun offset_sink2(v: sink Vector2, by delta: Vector2) -> Vector2 {
  offset_inout(&v, by: delta)
  return v
}

fun offset_inout2(v: inout Vector2, by delta: Vector2) {
  &v = offset_sink(v, by: delta)
}
```

### Bindings are parameters to the rest of the block

Local bindings use the same conventions: `var x = e` sinks `e`; `let x = e` immutably projects `e`; `inout x = &e` mutably projects `e`, which makes `e` inaccessible until `x`'s last use. **(real, [specification §Projections](https://hylo-lang.org/docs/reference/specification/); Implemented, see the exclusivity test below)**

```hylo
fun f1() {
  var x = 42
  inout y = x // mutable projection begins here
  print(x)    // error: 'x' is projected mutably
  x += 1      // error: 'x' is projected mutably
  print(y)    // mutable projection ends afterward
}

fun f2() {
  var x = 42
  let y = x   // immutable projection begins here
  print(x)    // OK
  x += 1      // error: 'x' is projected immutably
  print(y)    // immutable projection ends afterward
}
```

The Val object model paper puts it as: "Each form can be understood as though the binding were a parameter to a continuation formed by the code through the binding's last use, with a corresponding parameter passing convention."

### The law of exclusivity, as `hylo-new` enforces it

The **law of exclusivity** (a term from Swift's SE-0176) says a value being mutated may not be accessed through any other path at the same time. This is the full real test with the compiler's real output. **(real, [`negative/exclusivity-violation.hylo`](https://github.com/hylo-lang/hylo-new/tree/main/Tests/CompilerTests/negative); Implemented)**

```hylo
subscript either(x: auto Int, y: auto Int) auto -> Int {
  let { x }
  inout { &x }
}

fun use(x: Int) {}
fun modify(x: inout Int) {}

public fun main() {
  var w = 0
  var x = 0

  // lifetime of y starts here
  let y = either[w, x]

  use(w)      // OK
  modify(&w)  // error
  use(x)      // OK
  modify(&x)  // error

  use(y)
  // lifetime of y ends here

  // lifetime of z starts here
  inout z = either[&w, &x]

  use(w)      // error
  modify(&w)  // error

  modify(&z)
  // lifetime of z ends here
}
```

```text
negative/exclusivity-violation.hylo:18.3-13: error: illegal 'inout' access
  modify(&w)  // error
  ~~~~~~~~~~
negative/exclusivity-violation.hylo:33.3-9: error: illegal 'let' access
  use(w)      // error
  ~~~~~~
```

The projection `y` might be `w` or `x` (it depends on run-time values), so the checker conservatively treats both as projected. The IR abstract interpreter tracks a *set* of possible locations per register for this reason ([old DefiniteInitialization.md](https://github.com/hylo-lang/hylo/blob/main/Docs/DefiniteInitialization.md): "`%7` is assumed to be either `(%0.0, [0])` or `(%0.0, [1])`").

Paths decide overlap. Distinct fields are disjoint, so `swap(&x.a, &x.b)` is fine; two elements of one array are not provably disjoint, so the Val paper rejects `swap(&x[i], &x[j])` and offers a method that checks `i != j` at run time. **(real, [P2676R0 §3.3](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf); Specified diagnostics)**

```hylo
swap(&x.a, &x.b)     // OK if a and b are guaranteed distinct.
&v.remove(v[2])      // ERROR: v, being mutated, overlaps v[2]. Pass v[2].copy() instead.
swap(&x[i], &x[j])   // ERROR: x[i] and x[j] may overlap; use index_swap to ensure `i != j`.
&x.index_swap(i, j)  // OK; i == j can be checked for dynamically.
```

### Copies are explicit

Hylo never copies implicitly. Assigning into a `var` and building a tuple both consume their sources, and the fix is `.copy()`. **(real, [tour: bindings](https://hylo-lang.org/docs/user/language-tour/bindings/))**

```hylo
public fun main() {
  var weight = 1.0
  var base_length = 2.0
  var length = base_length // <------------------------------------------+
  &length += 3.0           //                                            |
  let measurements = (     //                                            |
    weight,                // <-------------------------------------+    |
    length)                //                                       |    |
  print(weight)            // error: `weight` used after being consumed here
  print(base_length)       // error: `base_length` used after being consumed here
}
```

The tour states the principle: "**Copies are explicit by default** [...] Hylo naturally needs far fewer copies than other languages, so explicit copies in code are always salient rather than 'noisy.' (For code where implicit copying is appropriate, Hylo offers a scoped `@implicitcopy` directive)." `@implicitcopy` appears in no compiler source (Specified). The tour also says the compiler "will offer to insert these copies for you"; no compiler implements that fix-it (§17).

### Collections, in-place mutation and copy-on-write

Mutating an element goes through an `inout` subscript that yields the element's storage, so `&a[i] += 1` is one in-place update. **(real, old compiler [`StandardLibrary/Sources/Array.hylo`](https://github.com/hylo-lang/hylo/blob/main/StandardLibrary/Sources/Array.hylo); Implemented (old))**

```hylo
public subscript(_ position: Int): Element {
  let {
    precondition((position >= 0) && (position < count()), "position is out of bounds")
    yield pointer_to_element(at: position).unsafe[]
  }
  inout {
    precondition((position >= 0) && (position < count()), "position is out of bounds")
    yield &(pointer_to_element(at: position).unsafe[])
  }
}
```

Copying an `Array` is eager: the conformance copies every element into a new buffer. There is no reference count in the buffer header, so no copy-on-write. **(real, same file)**

```hylo
public conformance Array: Copyable where Element: Copyable {
  public fun copy() -> Self {
    var result = Array<Element>()
    &result.reserve_capacity(count())
    for let e in self {
      &result.append(e.copy())
    }
    return result
  }
}
```

This is a real departure from the papers, which implement MVS on Swift's model and rely on copy-on-write to make copies cheap ([Implementation Strategies §6.3](https://www.jot.fm/issues/issue_2022_02/article2.pdf): "Copy-on-write leverages runtime knowledge to delay copies until they are actually needed"). In Hylo, copies are rare and visible instead of lazy. `hylo-new` has no `Array` yet (its standard library is `Bool`, numbers, `Optional`, `Pointer`, layout helpers, and the core traits).

### `swap`

The `hylo-new` standard library defines `swap` on any `Movable` type through the `set`/`inout` variants of `take_value`. **(real, [`hylo-new/StandardLibrary/Sources/Core/Movable.hylo`](https://github.com/hylo-lang/hylo-new/tree/main/StandardLibrary/Sources/Core); Implemented)**

```hylo
public trait Movable {
  /// Gives `self` the value of a consumed `source`.
  fun take_value(from source: sink Self) auto {
    set
    inout
  }
}

extension T : Movable {
  /// Exchanges the value of `self` with that of `other`.
  public fun swap(other: inout Self) inout {
    var x: Self
    &x.take_value@set(from: self)
    &self.take_value@set(from: other)
    &other.take_value@set(from: x)
  }
}
```

### Projections: subscripts and properties instead of returned references

A **projection** gives the caller temporary access to a value (or part of one) without handing out a reference. A `subscript` runs until `yield`, suspends while the caller uses the yielded value, then resumes after the caller's last use. It is a **yield-once coroutine** (a function that can suspend exactly once and be resumed exactly once). **(real, [tour: subscripts](https://hylo-lang.org/docs/user/language-tour/subscripts/); Implemented)**

```hylo
subscript min(x: Int, y: Int) -> Int {
  print("enter")
  if x > y { yield y } else { yield x }
  print("leave")
}

public fun main() {
  let one = 1
  let two = 2

  let z = min[one, two] // enter
  print(z)              // 1
                        // leave
}
```

A subscript or property bundles up to four **accessors**, one per convention. The Val object model paper defines them. **(real, [P2676R0 §3.6.1](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf))**

| Accessor | Meaning | Result lifetime |
| --- | --- | --- |
| `inout` | yield a part of `self` for mutation | bounded by lifetime of `self` |
| `let` | yield a part of `self` for reading | bounded by lifetime of `self` |
| `set` | write to `self` without exposing the previous value | n/a |
| `sink` | consume `self`, exposing a part | independent |

Projections can expose parts that are not stored anywhere ("notional parts"). This test computes a bit, yields it for mutation, and writes it back after the caller is done. **(real, [hylo-new Docs/SubscriptDecomposition.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/SubscriptDecomposition.md); Implemented, `subscript-decomposition-*` tests)**

```hylo
subscript bit(i: Int, of n: inout Int) inout -> Bool {
  let m = 1 << i
  let b = n & m != 0
  yield b
  &n = if b { n | m } else { n & ~m }
}

public fun main() {
  var x = 0b11
  inout b = &bit[1, of: &x]
  &b = false
  print(x) // 1 (i.e., 0b01)
}
```

The paper lists what projections cover that would need lifetime annotations in Rust: zipped views, columns of a row-major matrix, slices ("The slice contains the region's bounds and a projection of the collection itself"), splitting a collection into two independently mutable halves (used by the concurrent sort in [effects](effects.md#structured-concurrency-without-colouring)), and a dictionary subscript that projects a writable `Optional<Value>` "using only one hash lookup where a getter/setter formulation would require two."

`property` is a parameterless subscript. Its tour section is commented out on the live site and the IR passes in `hylo-new` handle subscripts. **(real, [P2676R0 §3.6.2](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf); Implemented (old), e.g. `LocalInout.hylo` uses `property negated`)**

```hylo
type Angle {
  public var radians: Double
  public property degrees: Double {
    inout {
      var d = radians * 180.0 / Double.pi
      yield &d
      radians = d * Double.pi / 180.0
    }
    set(newValue) {
      radians = newValue * Double.pi / 180.0
    }
  }
}
```

### Lifetime of projections, and remote parts

A projection's lifetime follows the binding that holds it and ends after its last use; while it lives, its sources are frozen (`let`) or inaccessible (`inout`). The yielded value "is logically bound to its sources, with lifetime and independence guarantees upheld just as with local let or inout bindings" ([Borrow checking Hylo §2](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo)). The compiler computes this with an *extended live range*: "the live-range of d merged with the extended live-ranges of the definitions extending d."

A **remote part** (earlier: *stored projection*) is a field whose type is a projection, such as `remote let T`, so that a value such as a slice can hold a projection of its base. The specification has the type syntax `[let T]` / `[inout T]` and says "An object may capture a projection at its initialization. A captured projection is released when the lifetime of the capturing object ends." **(real, [old Docs/RemoteParts.md](https://github.com/hylo-lang/hylo/blob/main/Docs/RemoteParts.md), 2022 meeting notes; Specified)**

```hylo
type Slice<Base: Collection, base_access: access = sink> {
  var base: remote base_access Base
  var region: Range<Base.Index>
}
```

Status, by piece: the 2023 roadmap said "the design of stored projections was finalized." The old compiler accepts local remote bindings `[let x]` / `[inout &z]` (`RemotePart.hylo` test) and uses `remote let Pointee` in `PointerToMutable.unsafe[]`. `hylo-new` has a `RemoteType` (a type annotated with an access effect) that types parameters and bindings, and rejects `x: sink let Int` with "type expression may have at most one access effect"; no test stores a remote part in a struct. A value that holds a projection is itself non-escaping, so stored remote parts are how Hylo gets Rust's "struct with a lifetime parameter" without naming the lifetime.

### What MVS cannot express

| Need | Hylo's answer | Source |
| --- | --- | --- |
| Graph, parent pointers, doubly linked list | Store nodes in one collection; refer to them by index or key ("peer relationships") | [Who Owns the Contents of a Doubly-Linked List?](https://drops.dagstuhl.de/storage/01oasics/oasics-vol134-programming2025/OASIcs.Programming.2025.25/OASIcs.Programming.2025.25.pdf) |
| Shared mutable state | None in safe code (no classes, no `Rc<RefCell>`); `Pointer` in unsafe code; for threads, "communication except at spawn and join" ruled out for now | 2023 roadmap |
| Reseatable reference (a binding that later points elsewhere) | Not expressible: "in Val, one cannot 'reseat' a let or inout binding"; key paths suggested | P2676R0 §4 |
| Long-lived view | Projection or remote part, scoped by its source | above |
| Returning a reference to an argument's part | Write a `subscript` instead of a function | tour |

## 6. Linearity, affinity, uniqueness in the types

**Linear** values must be used exactly once; **affine** values at most once. Hylo's position, from the borrow-checking paper: values are linear in the IR, but the compiler consumes unused values for you, so source code behaves affinely. **(real, [Borrow checking Hylo §2](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo))**

> Hylo enforces MVS using a form of linear type system. [...] The first is that destruction need not be explicit, as the compiler can detect unused values and destroy them automatically. The second is that reading or modifying a value is safe as long as such value cannot be modified concurrently. As a result, Hylo only requires that all values be consumed (returned from a function, moved to new storage, or deinitialized) exactly once.

What a type can do is expressed by conformance to three traits in the standard library. **(real, `hylo-new/StandardLibrary/Sources/Core/{Copyable,Deinitializable}.hylo`; Implemented)**

```hylo
public trait Copyable refines Movable {
  fun copy() -> Self
}

public trait Deinitializable {
  fun deinit() sink
}
```

| Conformances | What it means for values of the type | Example |
| --- | --- | --- |
| `Movable & Copyable & Deinitializable` | Ordinary value: can be relocated, copied explicitly, dropped implicitly | `Int`, `Bool` |
| `Movable & Deinitializable` | Affine: move-only, dropped implicitly | a unique handle |
| `Deinitializable`, not `Movable` | Immovable: can be projected but not moved to new storage | `Immovable` in `sink-subscript.hylo` |
| Not `Deinitializable` | **Linear / must-consume**: the compiler cannot insert a drop, so every path must consume the value explicitly | below |

A type without `Deinitializable` must be consumed on every path; if a path forgets, the compiler cannot insert the drop. This is the full real test and its output. **(real, [`negative/impossible-implicit-deinit.hylo`](https://github.com/hylo-lang/hylo-new/tree/main/Tests/CompilerTests/negative); Implemented)**

```hylo
struct S {
  var x: Void
  fun destroy() sink { _ = self.x }
  memberwise init
}

public fun main() {
  var s = S(x: ())
  if true { s.destroy() }
}
```

```text
negative/impossible-implicit-deinit.hylo:9.26: error: no given instance of 'Deinitializable<S>' in this scope
  if true { s.destroy() }
                         ^
```

Moving an immovable value is caught the same way: the `sink` subscript projects the value, but storing it in a `var` needs `Movable`. **(real, `negative/illegal-move-sink-subscript.hylo`; Implemented)**

```text
negative/illegal-move-sink-subscript.hylo:13.11-16: error: no given instance of 'Movable<S>' in this scope
  var a = id[y] // Attempt to move the result to new storage.
          ~~~~~
negative/illegal-move-sink-subscript.hylo:14.10-13: error: illegal move
  return a.x
         ~~~
```

Conformances are opt-in and the bodies are synthesized; a struct gets nothing unless it says so (`struct Large is Movable & Copyable & Deinitializable { ... }` in `synthesized-copyable-struct.hylo`). In generic code, `T is Movable` is a constraint like any other, so polymorphism over "copyable or not" is ordinary trait polymorphism, not a separate mode system. There is no annotation for uniqueness: every owned value is unique by construction. The old library also had `Linear` (`Deinitializable, Movable`), `SemiRegular` and `Regular`; `hylo-new` removed `Regular` ("remove Regular protocol as discussed on slack", PR #638).

## 7. Closures

A **closure** is a function value with captured variables. Hylo has three kinds of capture, matching the conventions. **(real, [tour: closures](https://hylo-lang.org/docs/user/language-tour/functions-and-methods/))**

```hylo
public fun main() {
  let offset = 2
  let result = [1, 2, 3].map(fun(n) { n + offset })   // let capture of `offset`
  print(result) // [3, 4, 5]
}

public fun main() {
  var sum = 0
  let result = [1, 2, 3].for_each(fun(n) { &sum += n }) // inout capture of `sum`
  print(sum) // 6
}

public fun main() {
  var counter = fun[var i = 0]() inout -> Int {        // sink capture, explicit list
    defer { &i += 1 }
    return i.copy()
  }
  print(&counter()) // 0
  print(&counter()) // 1
}
```

| Question | Answer |
| --- | --- |
| What is captured | `let` and `inout` captures are projections of the enclosing bindings; `sink` captures (only via an explicit capture list) own their values |
| Where it lives | The environment's type is part of the closure's type: `[E](T) -> U`. Unerased, it is stored inline; the 2024 roadmap promised closures "do not require heap allocation unless the type of their environment is erased" (Planned) |
| Call twice | Yes for a `let` closure. A closure that mutates its state is `inout` (`() inout -> Int`) and each call is marked `&counter()` |
| Escape | A closure holding a `let`/`inout` capture holds a projection, so it cannot outlive the captured binding; a closure with only `sink` captures is an ordinary owned value |
| Copy | Only if its environment is `Copyable` |
| Exclusivity | A capture is an access: a `let` closure may not mutate a capture ("illegal mutating capture"), and an explicit list forbids other captures ("illegal implicit capture") |

The capture rules are tested in `hylo-new`'s type checker. **(real, `negative/invalid-captures.hylo` and its expected output; Implemented at the typing stage)**

```hylo
  // Implicit captures are allowed but the lambda is `let`; no mutating capture is allowed.
  let f1 = fun() {
    g()
    a.m()
    &a.x = ()
  }

  // Capture-list is explicit; no implicit capture is allowed.
  let f2 = fun[inout b = &a](){
    b.m()
    &b.x = ()
    g()
    &a.x = ()
  }
```

```text
negative/invalid-captures.hylo:30.6-7: error: illegal mutating capture
negative/invalid-captures.hylo:38.5-6: error: illegal implicit capture
negative/invalid-captures.hylo:39.6-7: error: illegal implicit capture
```

`hylo-new` parses and type-checks lambdas but its IR emitter has no lambda lowering yet (no `Lambda` case under `Sources/FrontEnd/IR`), so closures do not compile to code there. The old compiler ran them, including a mutable closure with an implicit `inout` capture (`Lambda.hylo`: `var borrowing_counter = fun() inout -> Int { (y.copy(), &y += 1).0 }`).

Contrast with the core calculus in the JOT paper (Swiftlet), where captures are always copies and closures are heap triples ⟨function, environment, value witness⟩: "Since Swiftlet captures only by copy, it guarantees statically that closures uphold the Law of Exclusivity." Hylo kept the static guarantee but replaced copies with projections.

## 8. Cyclic and shared data

Safe Hylo cannot build a cycle: values form trees, and a node cannot point at its parent. Racordon's 2025 paper argues this is a modelling question ("whole/part relationships" vs "peer relationships") and answers the title directly: "Who owns the contents of a doubly-linked list? The list itself of course! Crucially, a node owns neither its successor nor its predecessor." The paper's code is Swift; this is its list. **(real, Listing 4 of [the paper](https://drops.dagstuhl.de/storage/01oasics/oasics-vol134-programming2025/OASIcs.Programming.2025.25/OASIcs.Programming.2025.25.pdf), Swift)**

```swift
struct List<T> {
  private struct Node { var pred: Int, var succ: Int, var elem: T }
  struct Address { var rawValue: Int }
  private var contents: [Node] = []
  private var head: Int = -1
  private var tail: Int = -1
  mutating func insert(_ e: T, at a: Address) -> Address {
    if a == tail { return append(e) } else {
      var s = contents.count
      swap(&s, &contents[a.rawValue].successor)
      contents.append(
        Node(value: e, predecessor: a.rawValue, successor: s))
      contents[contents[s].successor].predecessor = s
      return Address(rawValue: s)
    }
  }
}
```

The paper names the costs it pays: insertion is amortized O(1) instead of O(1) (array growth), removed slots leak until a free list is added, and nothing stops passing an `Address` from one list to another list ("such a danger was already present" with references). Its benchmark claims the index version "significantly outperforms its reference-based counterpart, by one order of magnitude" in Swift (§16).

Shared *immutable* data has no special mechanism either: the same value can be read through many `let` projections at once, but only within the owner's lifetime. There is no `Rc`/`Arc`, no persistent-structure sharing, and (in the current library) no copy-on-write, so two owners that want the same large value each pay for a copy.

## 9. Resources that are not memory

A resource is a value whose `deinit` releases it; it runs at the owner's last use, so a file closes as early as possible, not at the end of a scope. For a resource that must be released explicitly (for example to observe an error from `close`), omit `Deinitializable` and the compiler forces every path to call a consuming method (§6). **(sketch)**

```hylo
struct File {                       // not Deinitializable: must be closed explicitly
  var fd: Int32
  fun close() sink -> Int32 { c_close(fd) }   // c_close: an @extern_c_indirect shim
}
```

| Situation | What happens |
| --- | --- |
| Normal path | `deinit` (or the required consuming call) runs right after the last use |
| Early `return` / `break` | Definite deinitialization inserts destruction on that path too |
| Error propagation | No error mechanism is implemented. `throws`, `try`, `do`/`catch` are reserved and used in the concurrency tour (Specified); nothing says whether unwinding runs `deinit` |
| Trap (`precondition`, `fatal_error`, overflow) | `Builtin.trap()`: the process stops; no destructors run |
| `defer` | In the tour's closure example (`defer { &i += 1 }`) and the spec's array generator; not in `hylo-new`'s tests (unverified there) |

## 10. Effects, continuations and async

Hylo has no effect handlers and no first-class continuations. The two continuation-like features are both one-shot and stack-shaped:

| Feature | How it interacts with memory | Status |
| --- | --- | --- |
| Subscript `yield` | The subscript's frame stays on the stack under the caller's code; the code using the projection is compiled into a callback (the "plateau") passed to the subscript. One yield per path: "subscript cannot project more than once" is a real error | Implemented |
| `spawn` / `await` | Spawned work runs on a separate **stackful coroutine** (a coroutine with its own call stack, so any function can suspend without being marked `async`); `inout` and `let` captures of a structured spawn point into the spawning frame, which stays alive until `await` | Specified (tour), prototype in the old compiler |
| Cancellation | Dropping the handle requests a stop; a stopped task makes `await` throw `CancelledError` | Specified |

Because nothing can be resumed twice, the multi-shot problem (a captured continuation that would duplicate owned values) never arises. See [effects](effects.md).

## 11. Concurrency

The claim: because no two bindings share mutable state, exclusivity is data-race freedom. The tour's concurrent quicksort relies on it: a projection splits the slice into two independent halves, one is mutated by spawned work and the other on the current thread. **(real, [tour: concurrency](https://hylo-lang.org/docs/user/language-tour/concurrency/); Specified)**

```hylo
fun my_concurrent_sort(a: inout ArraySlice<Element>) {
  if a.count < size_threshold {
    a.sort()
  } else {
    let mid = sort_partition(&a)
    inout (lhs, rhs) = &a.split(at: mid)
    &rhs.drop_first(1)

    let handle = spawn(fun() { my_concurrent_sort(&rhs) })
    my_concurrent_sort(&lhs)
    handle.await()
  }
}
```

| Question | Answer | Status |
| --- | --- | --- |
| Data races | Ruled out by exclusivity if captures of spawned closures are checked like any other access | Specified (design claim) |
| Shared mutable state between threads | Not in safe code: the 2023 roadmap's position is "ruling out communication except at spawn and join", because "a communication channel is essentially a mutable reference" | Planned / open |
| Atomic reference counts | None needed: no RC | n/a |
| Thread identity | `await` may return on a different OS thread ("thread inversion"); thread-local storage cannot be used "in the way people are accustomed to" (Teodorescu) | Specified |
| Implementation | Old compiler: `spawn_` / `escaping_spawn_` over the C++ library `concore2full`, result type fixed to `Int`, tests compile to LLVM only. `hylo-new`: nothing | Implemented (old, prototype) |

The library underneath does not prove race freedom itself: "The model assumes that the user ensures proper constraints between work items" ([Overload 181](https://accu.org/journals/overload/32/181/teodorescu/)). In Hylo that obligation is meant to be discharged by the exclusivity checker; the old prototype passed `PointerToMutable` into spawned closures, which bypasses it.

## 12. Escape hatches

`Pointer<T>` is the only escape hatch in `hylo-new`. Dereferencing yields a projection whose preconditions are documented, not checked. **(real, `hylo-new/StandardLibrary/Sources/Core/Pointer.hylo`; Implemented)**

```hylo
public subscript unsafe() auto -> Pointee {
  /// - Requires: while this projection is active, no `sink`, `set` or `inout` projection that
  ///   includes the pointee is active.
  let { yield (self.value as* (let Pointee)) }

  /// - Requires: while this projection is active, no other projection that includes the pointee
  ///   is active.
  inout { yield &(self.value as* (inout Pointee)) }
}
```

Breaking that precondition is undefined behaviour, and the UB document gives the canonical example. **(real, Docs/Undefined-Behavior.md)**

```swift
let i = 3
let p = pointer[to: i] // i becomes inactive
let q = p.copy()       // projection of p ends; i becomes active
let j = q.unsafe[]     // UB: active projection `j` overlaps the object bound to active `sink` projection `i`
```

| Hatch | Form | Status |
| --- | --- | --- |
| Raw typed pointer | `Pointer<T>`: `unsafe[]`, `unsafe_move_pointee`, `unsafe_initialize_pointee`, `unsafe_deinitialize_pointee`, `advanced(by:)`, `null()` | Implemented |
| Builtin casts | `value as* (inout T)` on a `Builtin.ptr` | Implemented |
| Heap allocation | `malloc`/`free` through the C shim (`c_malloc_indirect` in `shims.c`); old library had `hylo_aligned_alloc`, `PointerToMutable.allocate(count:)`, `DynamicBuffer` | Implemented (shim) / old |
| `unsafe` expression marker | `unsafe e` in the spec grammar; P2676R0: "unsafe constructs accessible only by tagging the enclosing expression with the `unsafe` keyword". Neither compiler's parser has it; the library uses `unsafe_` names instead | Specified |
| FFI | `@extern_c_indirect("symbol")`: every argument and result passed by pointer | Implemented ([runtime](runtime.md#interop-with-c-and-c)) |
| Custom allocators | Open research topic ("Custom allocators in Hylo", discussion #1347) | Planned |
| Arenas | A collection used as a node store (§8) is an arena in practice | library pattern |

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free | Only through `Pointer`/FFI | No stored references; projections end before their sources die |
| Double free | Only through `Pointer`/FFI | Definite deinitialization destroys each owned value once |
| Dangling stack reference | No in safe code | Accesses only go down the stack; a value holding a projection cannot escape its source |
| Iterator invalidation | No in safe code | Iterating projects the collection; mutating it meanwhile is an exclusivity error |
| Leak | Yes via `Pointer` (forgotten `free`); a removed node in an index-based graph stays in the array until reused | The type system does not track heap memory reachable through pointers |
| Data race | Design says no; unimplemented | §11 |
| Deadlock | Teodorescu's model has no locks: "In particular, there are no deadlocks"; FFI can still block | Specified |
| OOM | Yes | `malloc` failure; old allocator `precondition(p != .null(), "out of memory")` traps |
| Stack overflow | Yes | No guarantee; projections and stackful coroutines both put more on stacks |
| GC pauses | No | No GC |
| Pointer aliasing UB | Yes, in unsafe code | Undefined-Behavior.md |

## 14. Proofs and erasure

There is no prover. Two things are proof-shaped:

| Item | What it is |
| --- | --- |
| Ghost instructions | `borrow`, `end_borrow`, `consume`, `access`, `mark_state` in the IR "only exist for analysis purposes and have no operational semantics" and are erased before code generation ([Borrow checking Hylo §3.4](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo)). They are the borrow checker's evidence, not user-visible proofs |
| Soundness of the core | Swiftlet, the core calculus in the JOT paper, has progress and preservation lemmas: "well-typed programs can either be reduced to a value, or never terminate, or fail because of a runtime error [...] they cannot violate immutability restrictions and local reasoning." Hylo itself has no formal type system yet (the borrow-checking paper lists "formalizing Hylo's type system" as a next step) |

See [verification](verification.md).

## 15. Other targets

| Target | What happens to the memory model | Status |
| --- | --- | --- |
| Native (LLVM) | As above | Implemented |
| WebAssembly | Same model, compiled by LLVM; the website playground runs the compiler (itself compiled to Wasm) in the browser and runs the produced Wasm under an in-memory WASI. Published as `@hylo-lang/hylo-wasm` 0.0.10 from a contributor's fork | Implemented (fork) |
| JavaScript / JVM / managed runtimes | No backend. The 2021 paper sketches the problem: "A naive solution consists of boxing every field and every element into a distinct object [...] A cleverer strategy could represent inout parameters as writeable keypaths" | Not planned |

## 16. Performance evidence

There are no published benchmarks of programs compiled by a Hylo compiler. The evidence is for MVS in general, measured in Swift and in toy compilers by the same authors.

| Claim | Source | How far to trust it |
| --- | --- | --- |
| On 1,344 random programs, "Swift is the fastest language in the overwhelming majority of the benchmarks"; "Swift proved slower than C++ only for programs with extremely large number of mutating operations (> 90%)"; Swiftlet "also outperforms C++" | [Implementation Strategies, JOT 2022, §7](https://www.jot.fm/issues/issue_2022_02/article2.pdf) | Synthetic programs from the authors' fuzzer; C++ penalized by copying `std::vector` on reads. Evidence for MVS with **copy-on-write**, which Hylo's library does not use |
| Swiftlet "lags behind Swift on benchmarks that depend on heavy mutation of arrays"; "unnecessary reference counter checks account for most of the performance loss" | same, §7.4–7.5 | Shows uniqueness-check elimination matters for CoW |
| Index-based doubly linked list beats reference-based one "by one order of magnitude"; graph algorithms show "no noticeable difference" | [Who Owns the Contents of a Doubly-Linked List?](https://drops.dagstuhl.de/storage/01oasics/oasics-vol134-programming2025/OASIcs.Programming.2025.25/OASIcs.Programming.2025.25.pdf), Apple M1, Swift | Swift classes pay allocation and an atomic exclusivity check; a C-style intrusive list was not measured |
| Exclusivity enables optimizations C++ cannot do (branch-free `s += b*x`, hoisting a loop-invariant `const bool&`) | [old Docs/Performance.org](https://github.com/hylo-lang/hylo/blob/main/Docs/Performance.org) | Argument from C++ assembly; no Hylo measurements |
| "compilation times of small programs (~1000 lines of code) are on par with Rust" | Borrow checking Hylo §5 | Self-described "anecdotal evidence" |
| `spawn` on skynet "is 20% slower than the senders/receivers execution"; Mandelbrot 4K scales near-ideally to 8 performance cores, total time between 868 ms and 9319 ms | [Overload 181](https://accu.org/journals/overload/32/181/teodorescu/) | C++ library `concore2full`, not Hylo |

## 17. What it costs the programmer

### Annotations

Every parameter has a convention (defaulting to `let`), every mutation is marked `&` at the use site, and every copy is written. In exchange there are no lifetime parameters anywhere. Method bundles remove most of the "which variant do I call" burden: write the `let` and `inout` bodies once and the compiler picks per call site. **(real, [tour: method bundles](https://hylo-lang.org/docs/user/language-tour/functions-and-methods/); Implemented)**

```hylo
public fun offset(by delta: Vector2) -> Vector2 {
  let {
    Vector2(x: x + delta.x, y: y + delta.y)
  }
  inout {
    &x += delta.x
    &y += delta.y
  }
  sink {
    &x += delta.x
    &y += delta.y
    return self
  }
}

public fun main() {
  let unit_x = Vector2(x: 1.0, y: 0.0)
  var v1 = Vector2(x: 1.5, y: 2.5)
  &v1.offset(by: unit_x)           // 1. inout
  print(v1.offset(by: unit_x))     // 2. let
  let v2 = v1.offset(by: unit_x)   // 3. sink
  print(v2)
}
```

### Error messages: what the docs promise vs what compilers print

| Situation | Message in the tour / papers (Specified) | Message in `hylo-new` (real) |
| --- | --- | --- |
| Overlapping `inout` | "overlapping `inout` access to `v`; pass `v.copy()` as the second argument instead." | `error: illegal 'inout' access` / `illegal 'let' access` |
| Use after sink | "v was consumed in the previous line; to use v here, pass v.copy() to offset_sink." | `error: use of consumed object` |
| Returning a `let` | "`v` cannot escape; return `v.copy()` instead." | unverified; the closest test prints `error: illegal 'sink' access` for consuming a global |
| Mutating a `let` | "cannot assign, `gravity` is a `let` binding" | `error: illegal 'set' access` (in `illegal-sink-let.hylo`) |

The old compiler's messages are similar to `hylo-new`'s ("illegal mutable access", "parameter was consumed" with a note "escape happens here"). The borrow-checking paper's stated plan: "Although we have not yet spent significant effort on diagnostic quality, we believe our approach should be particularly well-suited to generating informative error messages."

### Patterns that are awkward or impossible

| Pattern | Cost |
| --- | --- |
| Object graphs, observers, back-pointers, caches shared by many owners | Restructure around a container and indices, or go unsafe |
| Returning "a reference into" an argument from a function | Must be a `subscript`; callers use `[ ]` and the result is scoped |
| Struct holding a borrowed view | Needs a remote part (Specified) |
| Building values in a loop | The DI loop rule can force reallocation per iteration (§3) |
| Copyable data passed around freely (strings, small arrays) | `.copy()` noise, or `@implicitcopy` once it exists |
| Distinguishing two lifetimes in one signature | Impossible by design; a Lobsters commenter notes the flexibility loss versus Rust, the authors' answer is that projections plus unsafe cover the remainder ([P2676R0 §3.7](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf)) |

### The authors' own comparisons

| Against | What the authors say |
| --- | --- |
| Rust | `let` ≈ `&T`, `inout` ≈ `&mut T`, `sink` ≈ move, "with exactly the same guarantees"; "Lifetime annotations were not elided, they simply do not exist in Hylo because it uses a simpler model, devoid of references" ([introduction](https://hylo-lang.org/introduction/)). The JOT paper's Rust example `longer_of(x, y)` fails because `x` and `y` were moved; MVS avoids "named lifetimes, which significantly raise the barrier to entry". The borrow checker differs in technique: abstract interpretation over IR instead of "collecting and then solving a set of equational constraints" (Polonius) |
| Swift | Hylo removes classes, global mutable variables and implicit copies; Swift checks exclusivity "at runtime" for escaping closures, globals and class properties, which Hylo makes static by construction. Projections generalize Swift's `_modify`/`_read` coroutine accessors ("The idea of combining inversion of control with this syntactic transformation is due to John McCall of the Swift project"). Swift's later `borrowing`/`consuming` (SE-0377) correspond to `let`/`sink`; its "yielding borrow / yielding mutate" accessors (SE-0474, accepted, not shipped as of the last status update) correspond to `let`/`inout` subscript accessors |
| C++ | `let` = `T const&` "with the additional static guarantee that there is no way the referenced parameters can be modified during the call"; `set` = placement new; the unstated "Law of Exclusivity [...] is built into every C++ programmer's mental model" (P2676R0) |

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch, old-compiler syntax and its `Array`; `hylo-new` has no `Array`)**

```hylo
fun double_all(_ xs: inout Array<Int>) {
  var i = 0
  while i < xs.count() {
    &xs[i] *= 2          // inout subscript yields the element's storage
    &i += 1
  }
}

public fun main() {
  var xs: Array<Int> = [1, 2, 3]
  double_all(&xs)        // no allocation; xs is exclusively lent to double_all
}
```

`xs` is passed as a pointer; each `&xs[i]` runs the subscript's bounds check and yields a pointer into the buffer. Nothing is allocated or counted. The spec's form `for inout x in &xs { &x *= 2 }` (from the `for` statement section, Specified) would do the same.

### 2. Call a closure twice

**(sketch, old-compiler syntax)**

```hylo
fun apply_twice<E>(_ f: [E](Int) -> Int, _ x: Int) -> Int {
  f(f(x))
}

public fun main() {
  let table: Array<Int> = [10, 20, 30]             // heap buffer
  let r = apply_twice(fun(i) { i + table[0] }, 1)  // implicit let capture of `table`
  precondition(r == 21)
}
```

The closure's environment type `E` holds a `let` projection of `table`, not a copy; the closure is valid only while `table` lives, which holds because it is used inside `main`. Calling it twice is fine because a `let` closure does not mutate its environment. To return such a closure, capture `sink let t = table.copy()` explicitly; then the closure owns its own buffer. Lambdas do not compile to code in `hylo-new` yet.

### 3. Tree with parent pointers

Rejected by design: no stored references, so a child cannot point at its parent. The idiomatic answer is a node table owned by the tree. **(sketch)**

```hylo
struct Node is Movable & Deinitializable {
  var label: Int
  var parent: Optional<Int>      // index into `nodes`, not a reference
  var children: Array<Int>
  memberwise init
}

struct Tree is Movable & Deinitializable {
  var nodes: Array<Node>
  memberwise init

  fun add_child(_ label: sink Int, under p: Int) inout -> Int {
    let i = nodes.count()
    &nodes.append(Node(label: label, parent: .some(p.copy()), children: Array()))
    &nodes[p].children.append(i.copy())
    return i
  }
}
// Freeing: the last use of the Tree destroys `nodes`, which destroys every Node and its
// `children` array, then frees the buffer. No cycle exists to break.
```

Mutating a node and its parent at once (`&nodes[i]` and `&nodes[p]`) is an exclusivity error for unknown `i`, `p`; it needs two sequential accesses or a checked `index_swap`-style method. With `Pointer` and `malloc` a real pointer tree is possible and must be freed by hand.

### 4. Open a file, use it, guarantee it is closed

**(sketch; no file API or error handling exists in either compiler, and `hylo-new`'s only file test reads through a C shim that opens and closes on the C side)**

```hylo
struct File is Movable {               // deliberately NOT Deinitializable
  var fd: Int32
  fun read_byte() inout -> Optional<UInt8> { ... }
  fun close() sink { _ = c_close(fd) }
}

fun first_byte(path: Int) -> Optional<UInt8> {
  var f = open_file(path)              // returns File
  let b = &f.read_byte()
  f.close()                            // forgetting this on any path is a compile error:
  return b                             // "no given instance of 'Deinitializable<File>'"
}
```

Leaving out `Deinitializable` makes the close impossible to forget on any path the compiler sees. With a `Deinitializable` `File` whose `deinit` closes, the file closes right after `f`'s last use. If the middle step *traps*, nothing runs; if it *throws*, the behaviour is unspecified because exceptions are not implemented.

### 5. Share a large immutable value between two concurrent tasks

**(sketch in the tour's Specified concurrency syntax)**

```hylo
fun two_counts(_ big: Array<Int>) -> Int {   // `big` is a let parameter: immutable for the call
  let h1 = spawn(fun() { count_even(big) })  // let capture: a projection, no copy
  let h2 = spawn(fun() { count_odd(big) })   // a second let projection of the same value
  return h1.await() + h2.await()             // structured: both finish before `big` can die
}
```

Two `let` projections may coexist (only mutation must be exclusive), and the structured `spawn` keeps both tasks inside `big`'s lifetime, so no copy, count or lock is needed. If a task had to outlive the call (`escaping_spawn`), it would need to own its data: a `sink` capture of `big.copy()`. Not implemented in `hylo-new`; the old prototype only spawned closures returning `Int`.

### 6. Use after free / use after move

Rejected at compile time. The tour's example: **(real, tour; message Specified)**

```hylo
public fun main() {
  let v = (1, 2)
  print(offset_sink(v, by: (3, 5)))  // prints (4, 7)
  print(v) // error: v was consumed in the previous line;
}          //        to use v here, pass v.copy() to offset_sink.
```

`hylo-new`'s message for the same situation is `error: use of consumed object` (as in `conditional-sink.hylo`, §3). There is no use-after-free to show in safe code: the only way to reach freed memory is through `Pointer`, where it is undefined behaviour, not a trap.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Remove stored references from the safe language (MVS) | No lifetime annotations, no GC, no RC; data-race freedom and local reasoning by construction; matches a "no observable identity" value model | Graphs, back-pointers, caches and shared state need indices or unsafe code; library authors write more unsafe code |
| Parameter conventions `let`/`inout`/`sink`/`set` as the only borrow syntax | Four words replace Rust's `&`, `&mut`, move and `MaybeUninit`; readable as pass-by-value | A convention on every parameter; `set` and `auto` are unusual |
| Projections (`subscript`/`property` as yield-once coroutines) instead of returned references | Views of parts that do not exist in memory (bits, degrees, dictionary slots) with one lookup; no proxy types | Codegen complexity (ramp/slide/plateau); every "getter of a part" is a coroutine; awkward across FFI (C++ interop notes: "projections could be translated into functions that accept a C++ lambda") |
| Static exclusivity via abstract interpretation of a typed SSA IR | Rules phrased as the IR's operational semantics; easy to extend and step through | Conservative on dynamic indices (`&x[i]`, `&x[j]`); diagnostics are terse until invested in |
| Explicit `.copy()` | Every copy is visible; no hidden cost | Noise for cheap copyable data; needs an opt-out such as `@implicitcopy` |
| Linearity by omission (`Deinitializable` not conformed) | Must-consume resources with no new keyword | Linear values constrain generic code: every generic function needs `T is Deinitializable` to drop a `T` |
| Destroy at last use, not end of scope | Earliest release of memory and resources | Destructor timing depends on uses; side-effecting destructors (locks) move when code changes |
| Eager copies instead of copy-on-write | No reference counts, no atomics, predictable cost | Copies of large values are real; sharing an immutable value across owners is impossible without copying |
| Method bundles (one name, `let`/`inout`/`sink` variants chosen at the call site) | Pure-looking code gets in-place updates when the value is not used again | Selection depends on later uses, so code motion changes which variant runs |
| For a pure, dependently typed language: MVS as the *implementation* of a pure semantics | A functional update `x' = {x with f = v}` whose input is dead becomes an `inout` mutation; the papers show MVS maps onto pure semantics ("The resemblance of set to a functional update suggests that there is a simple mapping from a program using MVS to one that is purely functional") | Needs last-use analysis exactly where Perceus uses run-time counts; sharing still needs copies or RC |

## Corrections applied to other pages

<a id="corrections-to-other-pages"></a>Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

These concern [memory-concepts.md](../../memory-concepts.md) (not edited):

- §8.3 says the rewritten compiler `hylo-lang/hylo-new` was "last updated October 2026". It was pushed on 2026-12-20, released v0.0.11 on 2026-12-15, and the old repository is the one renamed `hylo-old` (its README: "Outdated Implementation of Hylo").
- §8.3's first snippet is from an older tour: today's tour declares `type Vector2 = {Float64, Float64}` and uses `v.0` instead of named fields, and subscripts are written `-> Int`, not `: Int`. The error texts it quotes ("pass `v.copy()` ... instead", "`v` cannot escape; return `v.copy()` instead") are the tour's, not what any compiler prints (§17).
- §4.6's row says Hylo has "ownership plus 'ASAP destruction'". Correct in substance (destruction after last use), but "ASAP destruction" is Mojo's term; Hylo's sources say a binding's lifetime "ends after its last use".
- §8 and the comparison table say MVS implementations use copy-on-write and list MVS as "RC only for CoW buffers". Hylo's own `Array` copies eagerly and carries no reference count; CoW appears only in the papers' Swift-based implementations.
- §9 closures table, row "MVS (Swift, Hylo)": "Copy (or `inout` capture in non-escaping closures only) ... exclusivity checked at run time for captured `var`s". In Hylo, implicit captures are `let`/`inout` *projections*, not copies; owning captures are `sink` captures in an explicit list; exclusivity of captures is checked at compile time ("illegal mutating capture", "illegal implicit capture"). Run-time checks describe Swift only.
- §8.5's table offers "A reference type (Swift `class`, RC'd)" for shared mutable state. Hylo has no reference types; the only option is unsafe `Pointer`.

## Sources

All read 2026-12-20. Shallow clones in `/tmp/design-language-memory/hylo/src/` (not built or run).

Language documentation: [introduction](https://hylo-lang.org/introduction/) (headline example, Rust/C++ framing), [language tour](https://hylo-lang.org/docs/user/language-tour/) (all pages read: hello-world, modules, bindings, basic types, functions and methods, subscripts, concurrency), [specification](https://hylo-lang.org/docs/reference/specification/) (read in full; the site marks it "quite outdated"; memory model, objects, escapability, projections, lifetimes, conventions), [IR reference](https://hylo-lang.org/docs/reference/ir/), [What we mean by safety](https://hylo-lang.org/blog/what-we-mean-by-safety/).

`hylo-new` (current compiler, [repo](https://github.com/hylo-lang/hylo-new)): `Docs/Safety.md`, `Docs/Undefined-Behavior.md` (laws, UB example), `Docs/ABI.md` (layout, calling convention), `Docs/SubscriptDecomposition.md` (ramp/slide/plateau), `Docs/Depolmorphization.md`, `StandardLibrary/Sources/Core/*.hylo` (all files read: `Movable`, `Copyable`, `Deinitializable`, `Pointer`, `Bool`, `Optional`, numbers), `StandardLibrary/Sources/shims.c`, `Sources/FrontEnd/Diagnostic.swift` (every diagnostic string), `Sources/FrontEnd/IR/Transforms` (pass list), `Tests/CompilerTests/negative/*` and `positive/*` (exclusivity-violation, conditional-sink, illegal-sink-let, impossible-implicit-deinit, invalid-captures, illegal-move-sink-subscript, illegal-remote-type, sink-subscript, synthesized-*, explicit-deinit, file-reading), [releases](https://github.com/hylo-lang/hylo-new/releases) v0.0.1–v0.0.11.

Old compiler ([hylo-lang/hylo](https://github.com/hylo-lang/hylo), "Outdated Implementation"): `Docs/LocalBindings.md`, `Docs/DefiniteInitialization.md`, `Docs/RemoteParts.md`, `Docs/Subscripts.md`, `Docs/Performance.org`, `Docs/CPlusPlus.org`; `StandardLibrary/Sources/{Array,DynamicBuffer,Heap,Pointers+DynamicAllocation}.hylo`, `Core/{Movable,Copyable,Deinitializable,Linear,Regular,PointerToMutable,Optional,String}.hylo`, `Concurrency/{Spawn,Future}.hylo`; tests `Lambda.hylo`, `ExplicitCaptures.hylo`, `RemotePart.hylo`, `LocalInout.hylo`, `CustomMove.hylo`, `Concurrency/*.hylo`; `Sources/IR/Analysis/*` diagnostic strings.

Papers (read in full): Racordon, Shabalin, Zheng, Abrahams, Saeta, [Implementation Strategies for Mutable Value Semantics](https://www.jot.fm/issues/issue_2022_02/article2.pdf), JOT 2022 (Swiftlet, soundness, CoW, benchmarks); same authors, [Native Implementation of Mutable Value Semantics](https://arxiv.org/abs/2106.12678), ICOOOLPS 2021; Racordon and Abrahams, [Borrow checking Hylo](https://2023.splashcon.org/details/iwaco-2023-papers/5/Borrow-checking-Hylo), IWACO 2023 (paper PDF from the attachment); Racordon, [Who Owns the Contents of a Doubly-Linked List?](https://doi.org/10.4230/OASIcs.Programming.2025.25), Programming 2025 companion; Abrahams, Parent, Racordon, Sankel, [The Val Object Model, P2676R0](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2022/p2676r0.pdf).

Concurrency: L. R. Teodorescu, [Concurrency: From Theory to Practice](https://accu.org/journals/overload/32/181/teodorescu/), Overload 181 (2024); [In Search of a Better Concurrency Model](https://accu.org/journals/overload/31/174/teodorescu/), Overload 174 (search summary only); [concore2full](https://github.com/hylo-lang/concore2full) `include/concore2full/spawn.h`; [2023 roadmap / implementation status](https://tothambrus11.github.io/hylo-public-website/pages/implementation-status.html).

Swift for comparison: [SE-0474 Yielding Accessors](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0474-yielding-accessors.md) and its [status update](https://forums.swift.org/t/implementation-status-update-for-recent-language-and-library-proposals/89295). Third-party views (search summaries only, not cited for facts): [Lobsters thread](https://lobste.rs/s/wcak3g/hylo_systems_programming_language_all_on), [Borretti, Type Systems for Memory Safety](https://borretti.me/article/type-systems-memory-safety).

Not watched or not available: Dave Abrahams' talks "Value Semantics: Safety, Independence, Projection, & Future of Programming" (C++Now 2022), "An Object Model for Safety and Efficiency by Definition", "A Future of Value Semantics and Generic Programming" parts 1–2, the 2024 C++ on Sea keynote, the 2026 talk; Teodorescu's "Concurrency Hylomorphism" (ACCU 2024); the Method Bundles and Existentialize Your Generics papers (ACM pages returned a bot check); GitHub discussions #746 (concurrency model) and #1868 (UB).
