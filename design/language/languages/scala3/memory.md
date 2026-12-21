# Scala 3: memory model

Scala 3 manages memory with the host's **tracing garbage collector** (a GC finds every object still reachable from the program's roots and frees the rest). On the JVM that is HotSpot's G1, ZGC, Shenandoah, Parallel or Serial collector. On Scala.js it is the JavaScript engine's GC or WasmGC, and on Scala Native it is Immix, Commix, Boehm or "none". The language adds no ownership to memory. What it does add, experimentally, is **capture checking**: types record which *capabilities* (files, mutable cells, zones, exception permissions) a value may hold. A scoped capability cannot escape its scope, and with **separation checking** a writable reference cannot be aliased. Those are ownership-like guarantees layered *over* a GC; they decide what code may touch, not when memory is freed. Back to [overview](overview.md). Targets are on [runtime](runtime.md), capture checking as effects on [effects](effects.md).

| | |
| --- | --- |
| Mechanism | Tracing GC of the host runtime (JVM, JS/WasmGC, Scala Native's Immix/Commix/Boehm/none). Unmanaged memory on Scala Native: `Zone`, `stackalloc`, `malloc`. |
| Decided when | **Run time:** every free, by the collector. **Compile time (opt-in, experimental):** capture sets, scope escape, read-only vs write access, non-aliasing of writable references, `consume`. **JIT time (JVM):** escape analysis may remove allocations. |
| GC? | Yes, on every target (unless Scala Native is built with `GC.none`). |
| RC? | No. |
| Programmer writes | Nothing for ordinary memory. Optionally `T^`, `T^{c}`, `A ->{c} B`, `x.rd`, `update def`, `consume`, `caps.Mutable`, `caps.freeze`, `fresh`; `@volatile`, `synchronized`; on Scala Native `Ptr[T]`, `Zone`, `stackalloc`, `alloc`. |
| Can go wrong at run time | Leaks through reachable-but-unused objects; `OutOfMemoryError`; `StackOverflowError` (a segfault on Scala Native); GC pauses; use of a closed resource (an exception, not memory corruption); data races (memory-safe on the JVM, but racy); on Scala Native, use-after-free and out-of-bounds through `unsafe` pointers are undefined behaviour. |

**Version read.** Scala 3.10.1 (current, 2026-11-11) and `main` of `scala/scala3` on 2026-12-20: every page of the capture-checking reference (`docs/_docs/reference/experimental/capture-checking/*.md`), `library/src/scala/caps/package.scala`, `IArray.scala`, `util/Using.scala`, the lazy-val and `@threadUnsafe` pages, the specialized-traits page, and the 3.8.0, 3.9.0 and 3.10.0 release notes. Scala Native 0.5.14 (released 2026-12-20): `docs/user/{interop,lang,runtime,sbt}.md`, `SafeZone.scala`, `SafeZoneAllocator.scala`, `Continuations.scala`, the SafeZone unit tests and the 0.5.14 release notes. Scala.js: the WebAssembly page and the Wasm emitter's technical readme. OpenJDK: the JDK 25 GC tuning guide and JEPs 318, 379, 401, 439, 444, 450, 474, 490, 491, 519, 521, 534, 535. Nothing was compiled or run. **(real)** = copied or lightly abridged from a cited source; **(sketch)** = written for this page and never compiled.

---

## 1. The model in one example

One program, read as the JVM runs it. **(sketch)**

```scala
final case class Point(x: Double, y: Double)        // a class: instances are heap objects

def centroid(ps: Vector[Point]): Point =            // `ps` is a reference (a pointer) to a heap Vector
  var sx = 0.0; var sy = 0.0                        // primitives in locals: registers / stack frame
  for p <- ps do { sx += p.x; sy += p.y }           // the for-loop lambda captures sx, sy:
                                                    //   scalac boxes them in scala.runtime.DoubleRef heap cells
  Point(sx / ps.size, sy / ps.size)                 // `new Point`: a bump-pointer allocation in the young generation

@main def run() =
  val ps = Vector.tabulate(1_000_000)(i => Point(i, i)) // 1M Point objects + a radix tree of arrays
  val c = centroid(ps)
  println(c)                                         // after this line nothing refers to `ps`:
                                                     // the next young/old collection finds it unreachable
                                                     // and reclaims it. No code was inserted to free it.
```

Who frees what, and when. The compiler inserts no frees, counts or destructors. Each `new` takes memory from the collector's current thread-local allocation buffer (a per-thread chunk of the young generation handed out by bumping a pointer). Later, at a time the program does not choose, the collector traces from the roots (thread stacks, static fields, JNI handles) and reclaims what it cannot reach. The JIT compiler (C2 or Graal) may notice that a `Point` or `DoubleRef` never escapes `centroid` after inlining, and then replace it with plain registers ("scalar replacement", §3), so some of these allocations may never happen. Whether they do is not visible in the source.

## 2. Where values live

On the JVM there are exactly two kinds of value: **primitives** (`Int`, `Double`, `Boolean`, …, stored inline in locals, fields and arrays) and **references** to heap objects. Every Scala class instance, closure, tuple, `List` cell, `Option`, `String` and boxed number is a heap object with a header (96 or 128 bits on 64-bit HotSpot, 64 bits with compact object headers, per JEP 450). There is no stack allocation of objects and no way to lay one object inside another.

| Scala construct | Representation on the JVM | Allocates? |
| --- | --- | --- |
| `Int`, `Double`, … in a non-generic position | JVM primitive | No |
| Same, as a type argument (`List[Int]`, `Option[Int]`, `T`) | `java.lang.Integer` etc. (boxing; erasure turns `T` into `Object`) | Yes, except small cached `Integer`s |
| `Array[Int]` | JVM `int[]`, unboxed | One object |
| `Array[T]` with a `ClassTag` | Primitive or reference array chosen at run time | One object |
| `IArray[T]` | `opaque type IArray[+T] = Array[? <: T]`: the same array, read-only by type | One object |
| `class Meter(val v: Double) extends AnyVal` | A `double` where the static type is `Meter`; a real `Meter` object otherwise (below) | Sometimes |
| `opaque type Meter = Double` | Always a `double` (or a boxed `Double` where generic) | Never by itself |
| `(Int, String)` (arity ≤ 22) | `scala.Tuple2` object with `Object` fields | Yes; the `Int` is boxed |
| A lambda | An object made by `invokedynamic`/`LambdaMetafactory` (not re-verified for this page) | Yes, unless non-capturing (then a cached singleton) or scalar-replaced |
| `lazy val` | A field plus initialisation state, guarded for thread safety | Field in the owner |

**Value classes (`AnyVal`)** are Scala's old unboxing tool. The official guide lists when the wrapper is allocated anyway **(real, abridged from the value-classes overview)**:

```scala
trait Distance extends Any
case class Meter(value: Double) extends AnyVal with Distance

def add(a: Distance, b: Distance): Distance = ...  // Meter treated as another type: allocated
identity(Meter(5.0))                                 // used as a type argument: allocated
val array = Array[Meter](Meter(5.0))                 // stored in an array: allocated
p match { case P(3) => ... }                         // runtime type test: allocated
```

**Opaque types** are the Scala 3 replacement: "Opaque types aliases provide type abstraction without any overhead" (reference). The type is erased to its right-hand side, so there is no wrapper object ever; the only boxing is the ordinary boxing of a primitive in generic position. Details on [type-system.md](type-system.md#opaque-types).

**Specialization** (generating per-primitive copies of generic code) is gone from Scala 3: `@specialized` is not honoured. The experimental replacement is `inline trait` plus a `Specialized` context bound, which generates `Vec$sp$Int`-style interfaces and implementations to avoid the bridge-method boxing the reference shows **(real, from specialized-traits)**:

```scala
inline trait Vec[T: {Specialized, Numeric}](elems: Array[T]):
  def apply(i: Int): T = elems(i)
  ...
// Specialization will generate:
inline trait Vec$sp$Int extends Vec[Int]:
  def apply(i: Int): Int
```

**Project Valhalla.** JEP 401 *Value Objects (Preview)* is "Integrated" with release 28 (page updated 2026-12-18). Value objects "lack object identity", and a JVM may **flatten** them (store the fields inline in the containing object or array) or **scalarize** them (keep the fields in locals), in which case "it has no impact on garbage collection". Flattening of mutable fields is limited by atomicity: "On common hardware architectures, this limits the size of mutable fields that store flattened references to no more than 64 bits." JDK 28 is a preview, and we found no Scala compiler support for emitting value classes **(unverified: no announcement found)**. `AnyVal` remains Scala's own erasure trick, unrelated to Valhalla.

**Scala Native** adds a second world: unmanaged memory reached through `Ptr[T]`, laid out by `CStruct1..22` and `CArray[T, N]`, allocated in a `Zone`, with `stackalloc`, or with `malloc` (§12). Its managed objects are laid out like the JVM's. Since 0.5.14 they use "compact object headers [that] combine class references and lock state into a single 64-bit word, saving 8 bytes per object and array in multithreaded programs" (release notes).

## 3. Who frees, and when

**The collector frees, at a time it chooses.** The compiler emits allocation and nothing else; liveness is rediscovered at run time by tracing. The choice of collector is a JVM flag, not a language decision. The JDK 25 tuning guide and JEPs say:

| Collector | Flag | Kind | Pause claim (quoted) | Source |
| --- | --- | --- | --- | --- |
| G1 (default on most machines) | `-XX:+UseG1GC` | Generational, mostly concurrent, region-based | "meet a pause-time goal with high probability, while achieving high throughput" | JDK 25 GC guide |
| ZGC (generational only since JDK 24) | `-XX:+UseZGC` | Concurrent, generational | "max pause times under a millisecond, but at the cost of some throughput … independent of heap size"; JEP 439 goal: "Pause times should not exceed 1 millisecond" | JDK 25 guide, JEP 439/474/490 |
| Shenandoah | `-XX:+UseShenandoahGC` | Concurrent compacting; generational mode a product feature in JDK 25 (JEP 521), the default mode in JDK 28 (JEP 535) | none quoted (the OpenJDK wiki was not reachable) | JEP 379, 521, 535 |
| Parallel | `-XX:+UseParallelGC` | Generational, stop-the-world, multi-threaded | for when "pauses of one second or longer are acceptable" | JDK 25 guide |
| Serial | `-XX:+UseSerialGC` | Generational, single-threaded | "data sets (up to approximately 100 MB)" | JDK 25 guide |
| Epsilon | `-XX:+UseEpsilonGC` (experimental) | Allocates, never frees; "Once the available Java heap is exhausted, the JVM will shut down" | none: no collections | JEP 318 |

**Cost per operation.** Allocation is a pointer bump plus header initialisation. Reading a reference costs a load plus, for concurrent collectors, a *barrier* (a few instructions the JIT adds around loads or stores so the collector can run concurrently); the size of that cost is collector-specific and we found no quotable number. Freeing an object costs nothing directly; the cost is paid per collection, roughly proportional to *live* data for copying young collections.

**What the JIT removes: escape analysis.** Escape analysis is a compiler pass that decides whether an object can be seen outside the method (or thread) that created it. HotSpot's documentation **(real, Oracle Java SE performance enhancements page)**:

```
GlobalEscape – An object escapes the method and thread …
ArgEscape    – An object passed as an argument or referenced by an argument but does not globally escape …
NoEscape     – A scalar replaceable object, meaning its allocation could be removed from generated code.

"After escape analysis, the server compiler eliminates scalar replaceable object allocations and
associated locks from generated code. … It does not replace a heap allocation with a stack
allocation for non-globally escaping objects."
```

*Scalar replacement* means the object's fields become local variables, so the object never exists. Graal's *partial* escape analysis (Stadler, Würthinger, Mössenböck, CGO 2014) goes further: an object that escapes on only some paths is materialised only on those paths. This is how idiomatic Scala (tuples, `Option`, closures, iterator chains) can run without allocating, but it depends on inlining budgets and is invisible in source.

**What Scala itself adds.** Inlining that the *Scala* compiler guarantees (`inline def`, [metaprogramming.md](metaprogramming.md#31-inline)) removes closure objects at compile time when the lambda argument is `inline`. `@threadUnsafe lazy val` drops the synchronisation of a lazy val. Nothing else in the language affects freeing.

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| No dangling pointer to a managed object | | GC keeps everything reachable alive | |
| No use of a *closed* resource | With capture checking, only for code that types the resource `T^` and the scope's parameter as `T^ => R` | `IOException` / `IllegalStateException` from the resource | Without capture checking |
| No leak of a scoped capability into a longer-lived value | Capture checking (escape check, levels) | | Without it |
| Writable reference not aliased | Separation checking (`T^` parameters, statement sequences) | | Without it |
| Read-only access really read-only | Capture checking with `Stateful`/`Mutable` + `update` | | For the standard mutable collections (they do not extend `Mutable`) |
| Value used at most once after `consume` | Separation checking | | |
| Memory freed | | GC | Unmanaged Scala Native memory: by hand / `Zone` |
| Array bounds, nulls, casts | `-Yexplicit-nulls` for nulls (opt-in) | Exceptions on JVM and Native | `Ptr[T]` on Native (UB) |
| Data races | Partly, `any.except[Control]` etc. only model capabilities | | No race checker; the JMM defines racy behaviour |
| Stack overflow | | `StackOverflowError` (JVM); segfault (Native) | |

## 5. Aliasing, sharing and mutation

Without capture checking, aliasing is unrestricted: every reference to an object may read and write it. Immutability is a convention of the libraries (`val`, immutable collections), and **persistent collections** give cheap updates by *structural sharing* (the new version reuses most of the old version's nodes). **(sketch)**

```scala
val xs = List(2, 3)
val ys = 1 :: xs            // one new cons cell; `ys.tail eq xs`
val v1 = Vector.fill(1000)(0)
val v2 = v1.updated(500, 7) // copies one path of the 32-way tree; shares the rest with v1
```

There is no in-place update of an immutable value: the compiler never turns `updated` into a write, because it cannot know the old version is unshared. In-place update means choosing a mutable structure (`Array`, `ArrayBuffer`, `mutable.Map`) and owning the aliasing discipline yourself.

**Capture checking adds read/write capabilities.** A class extending `caps.Mutable` marks mutating methods `update`. A bare type then gives read-only access and `T^` gives full access **(real, from the mutability page)**:

```scala
class Ref[T](init: T) extends Mutable:
  var current = init
  update def set(x: T) =
    current = x   // ok, set is an update method
  def badSet(x: T) =
    current = x   // error: `this` is read-only access

val r: Ref[Int]^ = Ref(0)
r.set(22)         // ok, `r` is exclusive capability.
val ro: Ref[Int] = r
ro.set(22)        // error: `ro` is read-only access
```

A closure that only reads charges the *read-only capability* `x.rd`; one that writes charges `x` **(real)**:

```scala
val x = Ref(1)
val f = () => x.get    // f: () ->{x.rd} Unit
val g = () => x.set(1) // g: () ->{x} Unit
```

**Separation checking adds non-aliasing.** "Anything that can be updated must be unaliased." Each `^` (an occurrence of the root capability `any`) *hides* the capabilities widened into it, and a hidden capability may not be used again while the hiding one is visible **(real, from separation-checking)**:

```scala
val y = Ref(1)
val x: Ref^ = y
x.get
y.get // error

def multiply(a: Matrix, b: Matrix, c: Matrix^): Unit = ???
multiply(a, b, a) // error: `a` is hidden by c's ^ and also passed as `a`
```

Two calls to a function returning `Ref^{fresh}` give provably distinct cells; a function typed `() -> Ref^` (plain `any`) may return the same one twice. Arrays are treated as `Mutable` under separation checking; the standard mutable collections are not ("an alternative class library has to be used").

**Freezing** turns a privately built mutable structure into an immutable one by consuming the only writable reference **(real, from separation-checking)**:

```scala
val f: IArr[String] =        // type IArr[T] = Arr[T]^{}
  val a = Arr[String](2)
  a(0) = "hello"
  a(1) = "world"
  freeze(a)                  // def freeze(@internal.consume x: Mutable | Array[?]): x.type
```

This is the "build mutably, publish immutably" pattern that uniqueness types give elsewhere, done without copying. It changes nothing at run time: the array is the same object; only the type has lost its write capability.

## 6. Linearity, affinity, uniqueness in the types

Plain Scala has none: every value can be used any number of times. Capture checking with separation checking adds three things that behave like substructural types (types that restrict how often a value may be used) for **capabilities only**, never for plain data.

| Feature | What it restricts | Closest classical notion |
| --- | --- | --- |
| `T^` parameter, separation checked | The argument may not alias any other argument or the result | Uniqueness of a *mutable borrow* for the call |
| `consume x: T^` | The caller may not use the argument after the call | Affine move (use at most once; dropping is allowed) |
| `T^{fresh}` in a function result | Each call returns a capability unaliased with anything else | A unique, freshly allocated result |
| `.rd` | Read-only capability, freely shareable | Shared borrow / fractional permission |
| `Unscoped` classifier (`Mutable` is one) | May leave the scope that created it | Opt-out of the region discipline |

`consume` from the reference **(real)**:

```scala
def incr(consume a: Ref^): Ref^ =
  a.set(a.get + 1)
  a

val a1 = Ref(1)
val a2 = incr(a1)
val a3 = incr(a2)
val a4 = println(a2) // error
val a5 = incr(a1)    // error
```

**Linear case classes** propagate `consume` into `apply`, `copy` and `unapply`, so pattern matching on them is a move **(real, abridged)**:

```scala
case class FreshCons[+A](consume head: A^, consume tail: FreshList[A]^) extends FreshList[A]
val ys: FreshList[Ref^{}]^ = xs match
  case FreshCons(h, t) => FreshCons(h, t)
// xs no longer available here
```

**Annotations vs inference.** Capture sets of local values and closures are inferred; signatures need annotations only where a capability crosses them. The reference's claim: strict lists and eager collections need no annotations at all, because `A => B` already means "may capture anything" and *capture tunneling* hides what a generic container's elements capture until an element is read. Lazy structures need `LzyList[B]^{xs, f}`. The 3.8.0 release notes say the standard library and `Predef` were made capture-checked.

**Polymorphism over capture sets** is either implicit (through `=>` and tunneling) or explicit (`class Source[X^]`, capability members `type Cap^ <: {ui, log}`). **Reach capabilities** (`xs*`, "what is inside the box", formalised in Xu et al., *What's in the Box*, OOPSLA 2025) were **dropped** in Scala 3.10.0 (release notes: "Drop reach capabilities #26246", merged 2026-06-16). The current reference does not mention them.

**What is missing for memory.** These rules are about who may *use* a capability. They never let the compiler free anything, and a `consume`d value is still collected by the GC. "Linear" in the reference means affine: nothing forces a `consume`d `Buffer` to be used or closed.

## 7. Closures

A Scala closure is a heap object holding the captured values (references or primitives). Captured `var`s are boxed into `scala.runtime.IntRef`/`ObjectRef` cells so the closure and the enclosing method share them **(compiler behaviour, not re-verified for this page)**. A closure can be called any number of times, copied freely (copying copies the reference), stored, and sent to another thread; the GC keeps whatever it captured alive.

Capture checking puts the captured capabilities into the function's type. A pure function is `A -> B`, one that may capture `c` is `A ->{c} B`, and `A => B` means `A ->{any} B`. **(real, overview)**

```scala
val next: Int ->{lg} Int = (x: Int) =>
  lg.log(s"called with parameter $x")
  x + 1
```

Where it can be *sent* is then checked by the parameter's capture set. Gears-style `Control` capabilities (exception permissions, `boundary` labels, `Async`) are bound to one thread's stack, so a thread-spawning API excludes them **(real, classifiers)**:

```scala
def runOnNewThread[T](body: () ->{any.except[Control]} T): T = ???
def onIO(fs: FileSystem^) = runOnNewThread(() => fs.read())                // ok
def onControl(async: Async^) = runOnNewThread(() => async.toString)        // error
def onUnclassified(proc: () => Unit) = runOnNewThread(() => proc())        // error
```

Calling twice is never restricted by the type system: there is no one-shot closure type. Under separation checking, passing the same writable closure twice to one call is an error unless the signature allows it (`def seq(f: () => Unit, g: () ->{any, f} Unit)`).

## 8. Cyclic and shared data

Cycles are free: a tracing GC reclaims an unreachable cycle like any other garbage, so parent pointers, doubly linked lists, graphs and caches need no weak references for correctness. `java.lang.ref.WeakReference`/`SoftReference` and `WeakHashMap` exist for caches that should not keep their keys alive.

Creating a cycle needs mutation or laziness: a `var` assigned after construction, a `lazy val`, or a by-name constructor argument. Under separation checking the `var` must live in a `Stateful` class and be assigned from an `update` method, or be marked `@untrackedCaptures` (from `caps.unsafe`, rejected in safe mode). A lazy val's initializer in a `Stateful` class has only read access to non-local exclusive capabilities.

Shared immutable data needs nothing: any number of references, from any number of threads, with no counts and no copies. On the JVM a `val` field compiled to a `final` field is safely published to other threads once the constructor finishes (Java final-field semantics). Scala Native relaxes this by default: "Scala Native does not follow Java final fields semantics. Safe publication of final fields (`val`s in Scala) can be enabled by annotating fields or the whole class with `@scala.scalanative.annotation.safePublish`" **(real, lang.md)**.

## 9. Resources that are not memory

The GC does not close files. Finalizers are deprecated on the JVM and on Scala Native "Finalize method from `java.lang.Object` is never called" **(real)**. Resources are closed by scopes.

**`try`/`finally` and `scala.util.Using`** (Scala's try-with-resources). Resources are released in reverse order, also on exceptions, with suppressed-exception rules **(real, Using.scala scaladoc)**:

```scala
val lines: Seq[String] =
  Using.resource(new BufferedReader(new FileReader("file.txt"))) { reader =>
    Iterator.continually(reader.readLine()).takeWhile(_ != null).toSeq
  }
```

`Using` is not capture-annotated (`def resource[R, A](resource: R)(body: R => A)`), so nothing stops `body` from returning a closure or an iterator that still refers to `reader`. Returning a lazy `Iterator` instead of `.toSeq` above would compile and then fail at run time with a closed stream.

**Capture checking makes the escape a type error.** Changing one character of the signature (`FileOutputStream^`) is enough **(real, basics, including the compiler output)**:

```scala
def usingLogFile[T](op: FileOutputStream^ => T): T =
  val logFile = FileOutputStream("log")
  val result = op(logFile)
  logFile.close()
  result

val later = usingLogFile { f => () => f.write(0) }
```
```
   |  val later = usingLogFile { f => () => f.write(0) }
   |                           ^^^^^^^^^^^^^^^^^^^^^^^^^
   |  Found:    (f: java.io.FileOutputStream^'s1) ->'s2 () ->{f} Unit
   |  Required: java.io.FileOutputStream^ => () ->'s3 Unit
   |
   |  Note that capability f cannot be included in outer capture set 's3.
```

How it works: every class, method and block has its own *local* `any`, nested scopes' `any`s subsume outer ones, and a capability "can flow into `any`s at the same level or more deeply nested, but not outward". `T` is instantiated outside `usingLogFile`, so its capture set cannot contain `f`. Assigning to an outer `var` is caught the same way **(real, scoped-capabilities)**:

```scala
var esc: File^/*{any₁}*/ = null
withFile("test.txt"): f /* : File^{any₂} */ =>
  esc = f   // error, since any₂ cannot flow into any₁
```

The reference compares this to Rust lifetimes: "Capability name ≈ Lifetime parameter … Capture set ≈ Lifetime bound … Level containment ≈ Outlives", and states the difference: "Rust tracks memory validity (preventing dangling pointers). Scala CC tracks capability usage (preventing unauthorized effects)."

Strict use inside the scope is fine (`List(1,2,3).map { x => f.write(x); x * x }`), while a lazy list doing the same is rejected, because its type `LzyList[Int]^{f}` captures `f`. A value classified `Unscoped` (such as a `Mutable` `Ref`) may leave the scope, because the classifier guarantees it cannot capture the scoped `File`.

**Effect libraries' resource models** (brief; none of these use capture checking for resources today, as far as we read):

| Library | Construct | Release guaranteed on | Escape prevented by |
| --- | --- | --- | --- |
| Cats Effect | `Resource[F, A]` (`Resource.make(acquire)(release).use(f)`) | success, error, cancellation | Convention only: `use`'s result may still hold `A` |
| ZIO 2 | `Scope` in the environment, `ZIO.acquireRelease`, `ZIO.scoped` | success, error, interruption | The `Scope` requirement in the type, not the value |
| Ox | `useCloseable`, `resourceScope { useCloseableInScope(...) }`; every `supervised` scope is a resource scope; release is uninterruptible | success, exception, interruption | Lexical scope only |
| Gears | `Async.blocking`, structured `Future`s; `Async` is a `Control` capability | scope exit cancels children | Capture checking of `Async` where enabled |

Ox **(real, from doc/utils/resources.md)**:

```scala
def process(): Unit = resourceScope {
  val in = useCloseableInScope(new FileReader("in.txt"))
  val out = useCloseableInScope(new FileWriter("out.txt"))
  // both closed when the scope completes, out first
  out.write(in.read())
}
```

**On error or panic:** a thrown exception unwinds through `finally` blocks, so scoped releases run. `boundary`/`break` and `CanThrow` are exceptions underneath and also run `finally`. A JVM crash or `kill -9` runs nothing.

## 10. Effects, continuations and async

The JVM has no first-class continuations. Scala offers:

| Mechanism | Shots | Memory consequence |
| --- | --- | --- |
| `scala.util.boundary` / `break` | Escape only (no resume) | An exception unwinds the stack; nothing is copied |
| Virtual threads (JDK 21, JEP 444) used by Ox and Gears on the JVM | One-shot: a blocked virtual thread's stack frames are moved to the heap and resumed once | Each suspended task holds its stack in heap objects; JEP 491 (JDK 24) stopped `synchronized` from pinning |
| Monadic effects (Cats Effect `IO`, ZIO, Kyo) | A description can be run many times; fibers are one-shot | Each step allocates a small node; the fiber's stack is a heap structure |
| Scala Native `Continuations` | `single` and `multi` (multi-shot supported on more platforms in 0.5.14) | `multi` copies the stack on each resume |

Scala Native's API states the memory hazard of multi-shot resumption directly **(real, Continuations.scala)**:

```scala
/** Two implementations share one API:
 *    - [[Continuations.single]]: a continuation can be resumed once. The
 *      suspended computation keeps its own stack, so it can hold addresses of
 *      stack memory (`stackalloc`) and be resumed on any thread.
 *    - [[Continuations.multi]]: a continuation can be resumed many times. Its
 *      stack is copied on every resume, so the suspended computation must not
 *      hold addresses of stack memory.
 */
```

The `BoundaryLabel` there "MUST NOT escape the `boundary` that created it" and "suspending to a `BoundaryLabel` not created by a `boundary` call higher on the same call stack is undefined behaviour": a documented rule, not a checked one. Capture checking can check this kind of rule: the reference's *capture-safe lexical control* example makes a nested `suspend` that would capture an inner label a type error (see `Label{type Fv = {C}}` in the "advanced" page, and [effects.md](effects.md#capability-classes-uses-classifiers) for `Control`).

Cancellation (Cats Effect, ZIO, Ox, Gears) interrupts a fiber and runs its finalizers; memory held by the cancelled fiber becomes garbage once unreachable. Multi-shot continuations and mutation interact as in any language: a resumed copy shares heap objects with the original, so a mutable object captured before `suspend` is seen by every resumption. Nothing in Scala's types tracks that.

## 11. Concurrency

**The Java Memory Model** (JLS ch. 17) applies on the JVM. It is defined by *happens-before*, a partial order on actions: a write is guaranteed visible to a read only if the write happens-before it. Edges come from program order within a thread, a monitor unlock before a later lock of the same monitor (`synchronized`), a `volatile` write before a later read of the same field, `Thread.start`/`join`, and `java.util.concurrent` operations. Scala exposes these as `@volatile var`, `x.synchronized { … }`, and the `java.util.concurrent` atomics. **(sketch)**

```scala
class Flag:
  @volatile var ready = false      // compiled to a JVM volatile field
  var data = 0
  def publish() = { data = 42; ready = true }         // volatile write
  def consume() = if ready then println(data)         // volatile read: sees 42
```

A data race (two unsynchronised accesses, at least one a write) is **memory-safe** on the JVM: it cannot corrupt the heap or create a dangling reference. It can give stale or reordered values, and JLS 17.7 allows a non-`volatile` `long` or `double` write to be seen as two 32-bit halves. Scala Native "ensures that all class field operations would be executed atomically, but does not impose any synchronization or happens-before guarantee" **(real, lang.md)** unless strict semantics are configured.

There is no data-race freedom by typing. Capture checking contributes two pieces:

| Capture-checking piece | Concurrency meaning |
| --- | --- |
| `SharedCapability` vs `ExclusiveCapability` | `caps` scaladoc: shared ones "can be safely shared in a concurrent context"; exclusive ones "should only be used by one concurrent process at a given time" |
| Separation checking over exclusive capabilities | Two forked closures that both capture a writable `Ref^` fail the separation check, if the fork API types its arguments with `^` (the *Degrees of Separation* paper, OOPSLA 2024 / arXiv 2308.07474, builds fork-join data-race prevention on this) |

**Virtual threads** (JEP 444, JDK 21) are JVM threads scheduled onto a small pool of carrier threads; their stacks live in the heap while parked. Ox and Gears build direct-style concurrency on them (Gears: "Works on JVM >= 21, Scala Native and Scala.js with WAsm support").

**Lazy vals** are thread-safe by default: Scala 3 "implements Version 6 of the SIP-20 improved lazy vals initialization proposal", a CAS-based state machine; `@threadUnsafe` opts out. The reference page still shows the older `LazyVals.CAS`/bitmap scheme, while the 3.9.0 notes mention patching "Scala 3.0-3.7 lazy vals on classpath using `sun.misc.Unsafe`", which suggests the 3.8+ encoding changed **(unverified which encoding 3.10 emits)**. "The current behavior for recursive lazy vals is undefined (initialization may result in a deadlock)" **(real)**.

## 12. Escape hatches

| Hatch | Where | What it turns off |
| --- | --- | --- |
| `caps.unsafe.unsafeAssumePure` | capture checking | "If argument is of type `T^C`, assume it is of type `T`" |
| `caps.unsafe.unsafeAssumeSeparate(op)` | separation checking | separation checks inside `op` |
| `caps.unsafe.unsafeDiscardUses(op)` | capture checking | recording of capability uses |
| `@untrackedCaptures` | capture/separation checking | tracking of a field (mutable caches) |
| `asInstanceOf`, `@unchecked` | everywhere | type tests; can forge capture sets |
| `sun.misc.Unsafe`, `VarHandle`, JNI, FFM (`java.lang.foreign.Arena`, `MemorySegment`) | JVM | managed memory safety (FFM arenas are bounds- and lifetime-checked at run time) |
| `scala.scalanative.unsafe` (`Ptr`, `Zone`, `stackalloc`, `@extern`) | Scala Native | everything: "Dereferencing null. Out-of-bounds memory access. Use-after-free. Use-after-return. Double-free" are UB **(real)** |

Safe mode (`import language.experimental.safe`, [effects.md](effects.md#safe-mode)) rejects the `caps.unsafe` object (`@rejectSafe("it is unavailable in safe mode")` in the source).

**Scala Native's unmanaged memory** **(real, interop.md)**:

```scala
Zone {
  val buffer = alloc[Byte](n)        // freed when the Zone block exits
}
val buffer = unsafe.stackalloc[Byte](256)   // valid until the enclosing method returns
val ptr = unsafe.stackalloc[unsafe.CStruct2[Int, Int]]()
ptr._1 = 10
ptr._2 = 20
```

"When using zone allocated memory one has to be careful not to capture this memory beyond the lifetime of the zone. Dereferencing zone-allocated memory after the end of the zone is undefined behavior." "Memory of an open zone is scanned conservatively by the garbage collector."

**`SafeZone`: a region checked by capture checking.** Scala Native's nativelib ships, for Scala 3.9+, a zone for *managed objects* whose allocations carry the zone in their capture set, so the escape check of §9 becomes a region check. It is in the 0.5.14 source tree but not in the user docs **(real, SafeZone.scala and SafeZoneAllocator.scala, abridged)**:

```scala
import language.experimental.captureChecking

trait SafeZone:
  inline infix def alloc[T <: AnyRef](inline obj: T): T^{this} = allocate(this, obj)

object SafeZone:
  final def apply[T](f: (SafeZone^) ?=> T): T =
    val sz: SafeZone^ = new MemorySafeZone(SafeZoneAllocator.Impl.open())
    try f(using sz)
    finally sz.close()

object SafeZoneAllocator:
  /* The result captures both the zone and everything captured by `obj`, so
   * that references from zone allocated objects cannot be used to hide
   * captured capabilities. */
  def allocate[T](sz: SafeZone^, obj: T^): T^{sz, obj} = intrinsic
```

Its test shows objects in two zones and the heap mixed, with the types recording which region each reference depends on **(real, SafeZoneTest.scala)**:

```scala
SafeZone { sz0 ?=>
  SafeZone { sz1 ?=>
    val aInSz0 = allocate(sz0, new A())
    val aInHeap = new A()
    val b0: B^{sz1, sz0} = allocate(sz1, new B(aInSz0))
    val b3: B = new B(aInHeap)
  }
}
```

And what should be rejected **(sketch: inferred from §9's rules, not from a test)**:

```scala
val leaked = SafeZone { sz ?=> sz alloc new A(1) }   // error: A^{sz} cannot flow into the outer `any`
```

Allocation in a closed zone is still a run-time check: `allocImpl` calls `checkOpen()`, which throws `IllegalStateException` (tested).

## 13. What can still go wrong

| Failure | JVM | Scala.js | Scala Native | Ruled out by |
| --- | --- | --- | --- | --- |
| Use-after-free of a managed object | Impossible | Impossible | Impossible | GC |
| Use-after-free of unmanaged memory | Only via `Unsafe`/JNI | n/a | Possible (UB) through `Ptr`, `Zone`, `stackalloc` | Nothing; `SafeZone` covers managed objects only |
| Use of a closed resource | Exception | Exception | Exception | Capture checking, if the API is typed with `^` |
| Leak by retention (reachable but unused) | Possible | Possible | Possible | Nothing |
| Leak of unreachable cycles | No | No | No (Boehm is conservative: a stray integer can keep an object alive) | Tracing |
| OOM | `OutOfMemoryError` | engine-specific | `OutOfMemoryError` (Immix/Commix; none GC when it cannot map) | |
| Stack overflow | `StackOverflowError` | `RangeError` (JS) | "undefined behavior … would typically segfault" | |
| GC pauses | Collector-dependent: ZGC goal < 1 ms; Parallel "one second or longer" | Engine's GC | Immix stop-the-world; Commix concurrent sweep | Epsilon / `GC.none` (no collection at all) |
| Fragmentation | Compacting collectors move objects | engine | Immix is mark-region (defragments by opportunistic evacuation in the original design; not verified for SN) | |
| Data race | Defined but racy | Single-threaded JS | Relaxed by default | Separation checking only for APIs typed with it |
| Deadlock in GC | No | No | Threads blocked in unannotated extern calls can stall a collection ("`@blocking`"; timeout then abort) | `strictExternCallSemantics` |

## 14. Proofs and erasure

There is no prover. Capture sets are checked in a separate phase after typing and are **erased**: they have no run-time representation, and a program compiles to the same bytecode with or without them (`CapSet^{a}` "erase[s] to plain `CapSet`"). `erased` definitions and the erased `CanThrow` are the language's only other compile-time-only values ([type-system.md](type-system.md#capture-checking-and-ownership)). The calculi have mechanised soundness proofs in papers (System Capless in Lean, "type soundness and scope safety", for the reach-capability design that 3.10 dropped; System CSC for *Degrees of Separation*; System Capybara, arXiv 2607.09383, for separation and freshness); we did not check which of them matches the 3.10 implementation.

## 15. Other targets

**Scala.js (JavaScript).** Objects become JS objects collected by the engine's GC (V8, SpiderMonkey, JavaScriptCore). There is one thread, so the JMM, `@volatile` and `synchronized` have nothing to do. `Int`/`Double` are JS numbers; the run-time boxing of §2 mostly disappears because a boxed `Int` *is* a number.

**Scala.js (WebAssembly).** Stable since Scala.js 1.22 (Scala 3.9 bundles it). It targets Wasm 3.0 and uses **WasmGC**, the engine's GC exposed to Wasm as typed `struct`s and arrays: "All our heap values are allocated as GC data structures. We do not use the linear memory of WebAssembly at all" **(real, emitter readme)**. Classes are `struct`s starting with a vtable reference; "a struct cannot contain another struct; it can only contain a reference to another struct", so there is no flattening here either. `long` is `i64`, but `jl.Long` and `jl.Character` keep "a real boxed class".

**Scala Native.** LLVM-compiled, with a GC chosen at link time **(real, sbt.md)**:

```
1. immix  (default since 0.3.8)  "a mostly-precise mark-region tracing garbage collector"
2. commix (since 0.4)            "parallel mark and concurrent sweep garbage collector based on Immix"
3. boehm  (default through 0.3.7) "Conservative generational garbage collector"
4. none   (experimental)         "allocates things without ever freeing them. Useful for short-running
                                  command-line applications or applications where garbage collections
                                  pauses are not acceptable."
```
```scala
nativeConfig ~= { _.withGC(GC.commix).withGarbageCollectorConfig(_.withMaxHeapSize(2.gb).withThreads(4)) }
```

Multithreading is supported and assumed: the runtime switches to single-threaded mode if the linked program starts no threads. Collections stop all threads at a safepoint; extern calls notify the GC only when annotated `@blocking` (or with `strictExternCallSemantics`). Virtual threads and one-/multi-shot continuations exist (0.5.14 extends them to Windows).

**How far is Scala Native from "native without GC"?** `GC.none` removes collection but not allocation: every `new`, closure, boxed `Int`, `List` cell and `String` still goes to a heap that is never freed. Programs without GC are possible only by staying inside `Ptr`/`CStruct`/`Zone`/`stackalloc` code, which is C semantics with UB and no checking, plus the experimental `SafeZone`, which frees a whole region of managed objects at once and is checked by capture checking. No Scala feature tracks per-object ownership or inserts frees.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| ZGC max pauses "under a millisecond … independent of heap size", "at the cost of some throughput" | JDK 25 GC tuning guide; JEP 439 goal | Vendor documentation; a goal, not a measurement |
| Compact object headers cut the header "from between 96 and 128 bits down to 64 bits"; goal "not more than 5% throughput or latency overheads … in infrequent cases"; default in JDK 27 (JEP 534) | JEP 450, 519, 534 | Vendor; numbers are goals |
| Scala Native 0.5.14 compact headers save "8 bytes per object and array in multithreaded programs" | 0.5.14 release notes | Arithmetic about layout, not a benchmark |
| Graal beats C2 with a 20% median speedup on the Renaissance benchmarks where it wins; where C2 wins, Graal's median loss is 4%. Seven Graal optimisations (including escape analysis with atomic operations) have median impact of 6.4% on Renaissance, 2.8% on ScalaBench | Prokopec et al., *Renaissance*, PLDI 2019 (as summarised by search results; full paper not read) | Peer-reviewed, by Graal's developers; 2019 JVMs |
| Scala.js Wasm: "geomean 30% lower run time across our benchmarks" for compute-heavy code; output "about twice as big"; interop-heavy code "may be (significantly) slower" | Scala.js WebAssembly page | Project's own benchmarks, unnamed |
| Value objects that are flattened or scalarized have "no impact on garbage collection" | JEP 401 | Design statement; preview in JDK 28 |

We found no published measurement of what capture or separation checking costs at compile time, or of allocation rates of idiomatic Scala 3 vs Java.

## 17. What it costs the programmer

**Without capture checking:** nothing to annotate, and nothing to learn about ownership. What the programmer pays instead is run-time cost (allocation, boxing in generic code, GC CPU and pauses, memory overhead of headers) and run-time failures (use of a closed resource, races), plus folklore for performance: avoid `AnyVal` in generic positions, prefer `Array`/`while` in hot loops, trust escape analysis but verify with a profiler.

**With capture checking**, the cost is a new vocabulary and subtle rules:

| Thing to learn | Why it is hard |
| --- | --- |
| `->` vs `=>`, `^` vs bare type | `Ref[Int]` means read-only only for `Stateful` exclusive types; for other capabilities `C` and `C^` are equivalent |
| `any` vs `fresh` | "a result `fresh` cannot flow into a local `any` … and a local `any` cannot flow into a result `fresh`"; `fresh` is allowed only in function-type results |
| Levels and avoidance | Error messages mention inferred capture-set variables (`'s1`, `'s3`) and levels |
| Tunneling | A `Pair[Int ->{ct} String, Logger^{fs}]` is pure, yet reading `p.fst` charges `ct` |
| Separation errors | The reference shows where they occur (`// error`) but not their text; we found no published message to quote |
| Moving syntax | `cap` renamed to `any` (merged 2026-01-21, temporarily still accepted), `fresh` introduced, reach capabilities dropped in 3.10, `@reserve` deprecated; the reference says of separation checking "less mature … we are less sure we got the balance of safety and expressivity right" |
| Library coverage | The standard mutable collections do not extend `Mutable`, so separation checking does not protect them |

Awkward or impossible patterns:

- Returning a parameter as a fresh writable reference needs `consume` **(real, the rejected version)**:
  ```scala
  def incr(a: Ref^): Ref^ =
    a.set(a.get + 1)
    a            // error: parameters cannot appear in the hidden set of a result `any`
  ```
- Two writable views of one structure (an iterator and its collection) are rejected unless expressed with explicit capture parameters; the reference says this case is "currently under development".
- A memoizing class with a `var` needs `@untrackedCaptures` or becomes `Stateful` with `update` methods everywhere.
- Using a scoped resource from a lazy structure (`LazyList`, `Iterator`, a `Future`) is rejected, by design.

## 18. Rosetta: six small tasks

**1. In-place map.** Plain Scala: the array is mutated with no checking; `mapInPlace` is in the standard library's `ArrayOps`. With separation checking, a `^` parameter says "writable and unaliased". **(sketch)**

```scala
def doubleAll(a: Array[Int]): Unit = a.mapInPlace(_ * 2)       // plain Scala: no allocation, any alias sees it

import language.experimental.separationChecking
def doubleAll(a: Array[Int]^): Unit =                          // writable, may not alias other args
  var i = 0
  while i < a.length do { a(i) = a(i) * 2; i += 1 }
def doubled(consume a: Array[Int]^): Array[Int]^ = { doubleAll(a); a } // "functional" API, same storage
```

An immutable `List` or `Vector` cannot be mapped in place: `xs.map(_ * 2)` always allocates new nodes, whatever the reference count.

**2. Call a closure twice.** Works; the closure is a heap object and its captures stay alive as long as it does. **(sketch)**

```scala
def applyTwice[A](f: A => A, x: A): A = f(f(x))       // f: A ->{any} A under capture checking
val big = Vector.range(0, 1_000_000)
val addLen: Int => Int = n => n + big.length          // captures `big` (a reference, not a copy)
applyTwice(addLen, 1)                                   // 2_000_001
```

**3. Tree with parent pointers.** The cycle needs a `var`; freeing it is the GC's job, including the cycle. **(sketch)**

```scala
final class Node(val label: String):
  var parent: Node | Null = null
  val children = scala.collection.mutable.ArrayBuffer.empty[Node]
  def add(c: Node): Unit = { c.parent = this; children += c }

def build(): Unit =
  val root = Node("root"); val kid = Node("kid"); root.add(kid)
  // root <-> kid is a cycle; when build returns, nothing refers to either and the next GC frees both
```

Under separation checking, `Node` must extend `Mutable` and `add` must be an `update def`; `children` would have to be a capture-aware buffer, since `ArrayBuffer` is not `Mutable`.

**4. Open a file, use it, guarantee it is closed.** `Using.resource` closes on success and on exception; capture checking additionally rejects escape. **(sketch, built from the real `Using` and `usingLogFile` APIs)**

```scala
import scala.util.Using
def firstLine(path: String): String =
  Using.resource(java.io.BufferedReader(java.io.FileReader(path))) { r =>
    val s = r.readLine()
    if s == null then throw java.io.EOFException(path)   // the reader is still closed
    s
  }

import language.experimental.captureChecking
def withFile[T](path: String)(op: java.io.BufferedReader^ => T): T =
  val r = java.io.BufferedReader(java.io.FileReader(path))
  try op(r) finally r.close()
val bad = withFile("x")(r => () => r.readLine())       // error: capability r cannot be included in outer capture set
```

**5. Share a large immutable value between two tasks.** Pass the reference; no copy, no count. `Vector` fields are `final`, so the JMM publishes them safely. **(sketch)**

```scala
import scala.concurrent.{Future, Await}, scala.concurrent.duration.*
given scala.concurrent.ExecutionContext = scala.concurrent.ExecutionContext.global
val table: Vector[Int] = Vector.range(0, 10_000_000)
val a = Future(table.sum.toLong)
val b = Future(table.count(_ % 2 == 0))
Await.result(a.zip(b), 10.seconds)
```

With separation checking, a fork API typed `(f: () => A, g: () => B)` would reject two closures that both *write* the same `Ref^`; closures that only read charge `.rd`, and read-only capabilities do not interfere.

**6. Use after free / use after move.** On the managed heap nothing is ever freed while reachable, so "use after free" is impossible and "use after giving away" simply works. Use after `close` compiles and fails at run time:

```scala
val w = java.io.FileWriter("log.txt")      // (sketch)
w.close()
w.write("late")                            // run time: java.io.IOException: Stream closed
```

With separation checking, use after `consume` is a compile error **(real, separation-checking)**:

```scala
val a1 = Ref(1)
val a2 = incr(a1)          // def incr(consume a: Ref^): Ref^
val a5 = incr(a1)          // error
```

On Scala Native, use after the end of a `Zone` compiles and is undefined behaviour **(sketch)**:

```scala
var p: Ptr[Int] = null
Zone { p = alloc[Int](); !p = 1 }
println(!p)                // UB: the zone's memory has been released
```

## 19. Takeaways as options

| Option | What it gives | Cost |
| --- | --- | --- |
| Capabilities tracked in types (capture sets) on top of any memory manager | Scope escape of resources, effect polymorphism "for free" through `=>` and tunneling, `any.except[Control]` for "may be sent to another thread" | A second checking phase; new syntax; experimental for years and still moving |
| Lexical *levels* instead of named lifetimes | No lifetime parameters to write: "you name the capability, not the lifetime" | Tracks capability use, not memory validity; returning a scoped value needs `Unscoped` or a classifier |
| `fresh` vs `any` results | Distinguishes "a new object each call" from "something you already know about" | Two root capabilities whose rules users must learn |
| Read-only `.rd` + `update` methods | Read/write split of access without a separate type | Only for classes that opt into `Stateful`; library coverage needed |
| `consume` parameters and linear case classes | Affine moves for in-place update of "functional" buffers | Opt-in per parameter; affine only (nothing forces a close) |
| `freeze` | Build mutably, publish immutably, no copy | Needs separation checking to be sound |
| A capture-checked region allocator (`SafeZone`) | Region allocation whose escape is a type error, with region membership in the type (`B^{sz1, sz0}`) | Still a GC heap underneath; closed-zone allocation checked at run time; undocumented and experimental |
| Opaque types for zero-cost newtypes | Abstraction with no wrapper object | Invariance, `Matchable` needed to stop matches from seeing through |
| Relying on escape analysis (C2/Graal) | Idiomatic high-level code that may not allocate | Unpredictable; depends on inlining; invisible in source; no equivalent in an AOT LLVM backend unless implemented |
| A pluggable GC including "none" (Scala Native, Epsilon) | Pause-free short-lived programs | Memory is never reclaimed |
| One-shot and multi-shot continuations as separate APIs (Scala Native) | Multi-shot where needed; one-shot can keep stack addresses | Multi-shot copies stacks; must not hold `stackalloc` addresses; label escape is UB, not a type error |

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20. No direct contradictions were found. Three clarifications:

- [type-system.md](type-system.md#state-read-only-access-separation) says "`consume` makes a parameter linear". The reference also says "Consume parameters enforce linear access", but by the definitions in [concepts.md](../../concepts.md) the rule is **affine**: the caller may not use the argument again, and nothing forces it to be used or closed.
- [effects.md](effects.md) and [type-system.md](type-system.md#capture-checking-and-ownership) do not mention that **reach capabilities were dropped in 3.10.0** (#26246). Neither page shows them, so nothing there is wrong; readers of older papers will meet `xs*` and `@use`.
- [effects.md](effects.md#capture-checking) says the universal capability "was `cap` in earlier releases". The rename PR (#24923) merged on 2026-01-21, the day before 3.8.0 was tagged, so whether 3.8.x already uses `any` is **unverified**; 3.9.0 and later do. `caps.cap` is still accepted "for a limited time" (#25076).

## Sources

- Capture checking reference, `scala/scala3` `main`, read 2026-12-20 (raw Markdown under `docs/_docs/reference/experimental/capture-checking/`): [overview](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/overview.html) (status: "Capture checking is by now quite mature … Separation checking is still a bit more fluid"), [basics](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/basics.html) (escape error text, lazy vals, monotonicity), [classes](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/classes.html) (tunneling, `uses`, `LzyList`), [polymorphism](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/polymorphism.html), [advanced](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/advanced.html) (capture-safe lexical control), [scoped-capabilities](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/scoped-capabilities.html) (levels, `any`/`fresh`, Rust comparison), [classifiers](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/classifiers.html) (`Control`, `Unscoped`, `except`), [mutability](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/mutability.html) (`Stateful`, `Mutable`, `update`, `.rd`, `@untrackedCaptures`), [separation-checking](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/separation-checking.html) (hidden sets, `consume`, linear case classes, `freeze`), [how-to-use](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/how-to-use.html), [safe](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/safe.html), [checked-exceptions](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/checked-exceptions.html), [internals](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/internals.html)
- Library sources on `main`: [caps/package.scala](https://github.com/scala/scala3/blob/main/library/src/scala/caps/package.scala) (`any`, `fresh`, classifiers, `freeze`, `unsafe`), [IArray.scala](https://github.com/scala/scala3/blob/main/library/src/scala/IArray.scala), [util/Using.scala](https://github.com/scala/scala3/blob/main/library/src/scala/util/Using.scala); `library/src/scala/annotation/internal/reachCapability.scala` (found by code search)
- Reference pages: [lazy-vals-init](https://docs.scala-lang.org/scala3/reference/changed-features/lazy-vals-init.html), [threadUnsafe-annotation](https://docs.scala-lang.org/scala3/reference/other-new-features/threadUnsafe-annotation.html), [specialized-traits](https://docs.scala-lang.org/scala3/reference/experimental/specialized-traits.html), [opaques](https://docs.scala-lang.org/scala3/reference/other-new-features/opaques.html)
- [Value classes overview](https://docs.scala-lang.org/overviews/core/value-classes.html) (when `AnyVal` allocates)
- Release notes: [3.8.0](https://github.com/scala/scala3/releases/tag/3.8.0) (JDK 17+, capture-checked stdlib), [3.9.0](https://github.com/scala/scala3/releases/tag/3.9.0) (Scala.js 1.22, lazy vals), [3.10.0](https://github.com/scala/scala3/releases/tag/3.10.0) (drop reach capabilities, classifier exclusion); PRs [#26246](https://github.com/scala/scala3/pull/26246), [#24923](https://github.com/scala/scala3/pull/24923); release dates from `gh release list`
- Papers: Xu, Bračevac, Pham, Odersky, *What's in the Box* (OOPSLA 2025, [arXiv 2509.07609](https://arxiv.org/abs/2509.07609)) for reach capabilities and `@use`; *Degrees of Separation* ([arXiv 2308.07474](https://arxiv.org/abs/2308.07474)); *System Capybara* ([arXiv 2607.09383](https://arxiv.org/abs/2607.09383), title only); Stadler et al., *Partial Escape Analysis and Scalar Replacement for Java* (CGO 2014, cited from memory, not re-read); Prokopec et al., *Renaissance* (PLDI 2019, [pdf](https://renaissance.dev/resources/docs/renaissance-suite.pdf), numbers from search summaries)
- JVM: [JDK 25 GC tuning: available collectors](https://docs.oracle.com/en/java/javase/25/gctuning/available-collectors.html); [HotSpot escape analysis](https://docs.oracle.com/javase/8/docs/technotes/guides/vm/performance-enhancements-7.html); JEPs [318](https://openjdk.org/jeps/318), [379](https://openjdk.org/jeps/379), [401](https://openjdk.org/jeps/401), [439](https://openjdk.org/jeps/439), [444](https://openjdk.org/jeps/444), [450](https://openjdk.org/jeps/450), [474](https://openjdk.org/jeps/474), [490](https://openjdk.org/jeps/490), [491](https://openjdk.org/jeps/491), [519](https://openjdk.org/jeps/519), [521](https://openjdk.org/jeps/521), [534](https://openjdk.org/jeps/534), [535](https://openjdk.org/jeps/535); JLS ch. 17 (happens-before, 17.5 final fields, 17.7 non-atomic `long`/`double`) from memory, not re-read
- Scala Native 0.5.14: [interop](https://scala-native.org/en/stable/user/interop.html) (`Ptr`, `Zone`, `stackalloc`, UB list), [lang](https://scala-native.org/en/stable/user/lang.html) (multithreading, final fields, `@blocking`, stack overflow), [runtime](https://scala-native.org/en/stable/user/runtime.html) and [sbt](https://scala-native.org/en/stable/user/sbt.html) (GCs); sources [SafeZone.scala](https://github.com/scala-native/scala-native/blob/main/nativelib/src/main/scala-3.9%2B/scala/scalanative/memory/SafeZone.scala), [SafeZoneAllocator.scala](https://github.com/scala-native/scala-native/blob/main/nativelib/src/main/scala-3.9%2B/scala/scalanative/runtime/SafeZoneAllocator.scala), [SafeZoneTest.scala](https://github.com/scala-native/scala-native/blob/main/unit-tests/native/src/test/scala-3.9%2B/scala/SafeZoneTest.scala), [Continuations.scala](https://github.com/scala-native/scala-native/blob/main/nativelib/src/main/scala-3/scala/scalanative/runtime/Continuations.scala); [v0.5.14 release notes](https://github.com/scala-native/scala-native/releases/tag/v0.5.14)
- Scala.js: [WebAssembly](https://www.scala-js.org/doc/project/webassembly.html); [Wasm emitter README](https://github.com/scala-js/scala-js/blob/main/linker/shared/src/main/scala/org/scalajs/linker/backend/wasmemitter/README.md)
- Libraries: [Gears README](https://github.com/lampepfl/gears) (platforms); [Ox resources](https://github.com/softwaremill/ox/blob/master/doc/utils/resources.md). Cats Effect `Resource` and ZIO `Scope` are described from general knowledge, not re-read for this page.
- Not verified: Scala lambda and captured-`var` encoding, which lazy-val encoding 3.10 emits, Immix defragmentation in Scala Native, Scala support for Valhalla value classes, the Shenandoah pause claims (wiki returned 403), and every **(sketch)**.
