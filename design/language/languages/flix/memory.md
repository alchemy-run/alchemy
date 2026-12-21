# Flix: memory model

Flix runs on the JVM and memory is freed by the JVM's **tracing garbage collector** (a collector that periodically finds every object still reachable from the program's roots and reclaims the rest). Nothing in the language allocates or frees memory explicitly. What Flix adds on top is a typing discipline for *mutation*: every mutable array, reference, struct and mutable collection belongs to a lexically scoped **region**, reading it has the effect `Read[r]` and writing or allocating has `Write[r]`, and a value from a region cannot escape that region's scope. When the scope ends, the region's effects disappear, so a function that mutates internally can still be typed pure. Regions do not free memory: the compiler erases them before code generation, and the objects are collected like any other. Back to [overview](overview.md); the backend is on [runtime](runtime.md#data-representation).

Version read: Flix 0.82.2 (2026-12-19), compiler source `872d75c` (2026-12-20). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | JVM tracing GC (whatever collector the JVM is configured with; Flix sets none). Regions are a type-and-effect discipline for mutation, erased before code generation |
| Decided when | Region membership and escape: compile time. Freeing: run time, by the GC |
| Tracing GC? | Yes (the JVM's) |
| RC? | No |
| Programmer annotations | A region handle `rc` passed to every mutable allocation (`Ref.fresh(rc, 0)`, `Array#{…} @ rc`); `Read[r]`/`Write[r]` in the signatures of functions that touch a caller's region; nothing for immutable data |
| What goes wrong at run time | GC pauses; out of memory; stack overflow on non-tail recursion; `NullPointerException` from uninitialized arrays or Java; data races only through the `Global` region or Java objects; resource leaks (no `finally`) |

---

## 1. The model in one example

A pure function that sorts by mutating an array internally. **(real, book `regions.md`; comments added)**

```flix
def sort(l: List[a]): List[a] with Order[a] =
    region rc {                         // a new region; `rc: Region[rc]` is its handle
        let arr = List.toArray(rc, l);  // heap: a new JVM array (Object[] after erasure); effect Write[rc]
        Array.sort(arr);                // in place; effects Read[rc], Write[rc]
        Array.toList(arr)               // heap: a fresh immutable list of cons cells; Read[rc]
    }                                   // region ends: Read[rc]/Write[rc] removed from the effect,
                                        // so `sort` is pure. Nothing is freed here: `arr` becomes
                                        // unreachable and the JVM's GC reclaims it at some later point.
```

| Value | Where it lives | Who frees it, when |
| --- | --- | --- |
| `l` (input list) | JVM heap, cons cells shared with the caller | GC, once no one references it |
| `arr` | JVM heap, a JVM array | GC, after `sort` returns and no reference remains |
| the result list | JVM heap | GC |
| `rc` | Erased: no run-time object for a `region` without `spawn` (the `Region` class is used for thread tracking; whether it is allocated when no thread is spawned is unverified) | — |

## 2. Where values live

Everything that is not a JVM primitive in a local variable is a JVM heap object. There is no stack allocation of objects except what the JVM's own escape analysis does (an optimization of the JVM's JIT compiler that keeps objects which provably do not escape a method out of the heap; Flix does not control it).

| Flix | JVM representation | Boxed? |
| --- | --- | --- |
| `Int8`…`Int64`, `Float32/64`, `Bool`, `Char` | `byte`…`long`, `float`/`double`, `boolean`, `char` | Never, after monomorphization: "Flix will never box primitive integers as `java.lang.Integer` objects but still permits primitives in generic collections and functions" (book `arrays.md`) |
| `String` | `java.lang.String` | Object |
| `BigInt`, `BigDecimal` | `java.math.BigInteger`, `BigDecimal` | Object |
| Enum value | A `Tag$…` object with erased fields; nullary cases presumably shared singletons (unverified) | Object |
| Tuple | A `Tuple$…` object per erased field shape | Object |
| Record | A chain of `RecordExtend$…` objects, one per label ("holds one label of a record and the rest of the record", `GenRecordExtend.scala`) | Objects |
| `Array[Int32, r]` | `int[]`: "Arrays are _always_ unboxed … in JVM terminology, the array is represented as `int[]`" | Object, unboxed elements |
| Struct | One object; "The fields of a struct are unboxed, i.e. primitive types do not cause indirection" | Object, unboxed fields |
| Closure | An object of a generated class with captured variables as fields | Object |

Layout control is limited to these choices: there are no value types (inline structs inside arrays or other structs), no `repr`, no packing. A `Vector[Int32]` is the immutable, contiguous sequence; whether it uses an `int[]` is not stated in the book (unverified).

## 3. Who frees, and when

The JVM's collector. Flix emits ordinary `new` instructions and never frees. The default collector on JDK 21+ is G1 (generational, mostly concurrent, with short stop-the-world pauses); a user can choose ZGC or others with JVM flags, which Flix neither sets nor documents. The cost per operation is the JVM's: allocation is a pointer bump in a thread-local buffer; collection cost is proportional to live data in the generations collected.

Regions add no run-time work for memory. The design note is explicit about what happens to them after type checking. **(real, `docs/HEAP-EFFECT-INFERENCE.typ`)**

```
Monomorph — Erases `Read[r]` and `Write[r]` to `IO`, and region symbols to `Global`.
```

The 2022 principles paper states the intent: "In Flix regions are not used for static garbage collection nor are they automatically inferred, instead they are used by the programmer to delimit use of mutable memory allowing pure functions to use an imperative-style internally" (Onward! 2022 §6).

The generated `Region` class does run code at scope exit, but for threads, not memory. **(real, `GenRegion.scala`, the Java the generator emits, as its comment shows)**

```java
// final public void exit() throws InterruptedException {
//   Thread t;
//   while ((t = threads.poll()) != null)
//     t.join();
//   for (Runnable r: onExit)
//     r.run();
// }
```

It joins every thread spawned in the region, then runs an `onExit` list of `Runnable`s. I found nothing in the compiler or library that adds to `onExit` (no other reference to the method in the source tree), so as of 0.82.2 it is unused machinery.

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Mutable data does not outlive its region's scope | ✓ (region type variables; E6794) | | |
| Mutation is visible in the type (`Read[r]`, `Write[r]`) | ✓ (must be exact: missing and unused both rejected) | | |
| A spawned thread touches no region except `Global` | ✓ (spawn rule) | | |
| Memory safety (no dangling pointers, no use-after-free) | | ✓ (JVM: GC + bounds checks) | |
| Array bounds | | ✓ (`ArrayIndexOutOfBounds`, which the principles call a crash) | |
| Null dereference | Flix has no `null` in its types | ✓ (`NullPointerException` from Java or uninitialized arrays) | |
| Data races on `Global` refs or Java objects | | | ✓ |
| Resource cleanup (files, sockets) | | | ✓ (no `finally`, no destructors) |
| Deep recursion | | ✓ (`StackOverflowError`) | |
| Memory exhaustion | | ✓ (`OutOfMemoryError`) | |

## 5. Aliasing, sharing and mutation

Immutable values (lists, records, tuples, enums, `Set`, `Map`, `Vector`) are shared freely by reference; "updating" one builds a new value that shares unchanged parts. Mutable values alias as on the JVM. **(real, book `references.md`)**

```flix
region rc {
    let l1 = Ref.fresh(rc, 42);
    let l2 = l1;
    Ref.put(84, l2);
    println(Ref.get(l1))       // prints 84
}
```

Immutability is shallow, by field. A struct field without `mut` cannot be reassigned, but "field immutability is _not_ transitive" (book `structs.md`): an immutable field can hold a `MutList` that is mutated. Records and tuples are immutable but may contain `Ref`s.

There is no in-place update of immutable values: no uniqueness tracking, no reference counts, no reuse. `List.map` builds the list twice (a reversed accumulator, then `reverse`). **(real, `main/src/library/List.flix`)**

```flix
@Terminates
pub def map(f: a -> b \ ef, l: List[a]): List[b] \ ef =
    @Tailrec
    def loop(ll, acc) = match ll {
        case Nil     => acc
        case x :: xs => loop(xs, f(x) :: acc)
    };
    reverse(loop(l, Nil))
```

The idiom for in-place work is to convert into a region-local mutable structure and back, as `sort` does in §1. Destructive library functions document themselves (`Array.transform`: "Array `arr` is mutated."); the published "Destructive Operations are Marked" principle (suffix `!`) is no longer followed in the 2026 library.

Since 0.82 the type distinguishes readers from writers, so a callback can be granted read-only access to a region. **(real, book `mutable-collections.md`)**

```flix
def printFruits(fruits: MutList[String, r]): Unit \ { Read[r], IO } =
    MutList.forEach(println, fruits)
```

This is a frame condition (a statement of which memory a function may modify), not an aliasing guarantee: two `Ref`s in the same region may alias, and the type says nothing about which cells inside `r` are touched.

## 6. Linearity, affinity, uniqueness in the types

None. Every Flix value can be used any number of times, including zero. There are no linear or affine types, no uniqueness types, no modes, no ownership, no borrows. The open research list mentions "Fluent APIs" with type-level object state ("a resource must be opened before it is read and closed before it is reused") and "Controlling Variable Capture" ("an expression that is spawned on another thread … should arguably not capture mutable data"), neither implemented (`docs/PROJECTS.md`).

What plays part of the role: region variables are **rigid** (fixed, not instantiable) inside their scope, which is the same trick as Haskell's `runST`: a value whose type mentions `rc` cannot leave the `region rc { }` block because its type would mention a variable that does not exist outside.

## 7. Closures

A closure is a JVM object with its free variables copied into fields (`ClosureConv`, `LambdaLift`). It can be called any number of times and copied freely. Its effect type records what it does, including region effects. **(real, book `regions.md`)**

```flix
def deduplicate(l: List[a]): List[a] with Order[a] =
    region rc {
        let s = MutSet.empty(rc);
        List.filter(x -> {                 // this closure captures `s` and has { Read[rc], Write[rc] }
            if (MutSet.memberOf(x, s))
                false
            else {
                MutSet.add(x, s);
                true
            }
        }, l)
    }
```

A closure that captures region data cannot escape the region: its type mentions `rc` in its effect, and the escape check applies. A closure that captures only immutable data can be stored anywhere, sent on a channel, or passed to `spawn`. There is no serialization of closures to another process ([runtime](runtime.md#serialization-of-values-and-closures)). An unapplied lambda whose region nothing determines is a type error, `UnpinnedRegion`: "Unable to determine the region of the effect 'Read[rc0]'" (`docs/HEAP-EFFECT-INFERENCE.typ`, §"A region that nothing determines").

## 8. Cyclic and shared data

The GC collects cycles, so cyclic mutable structures need no special treatment. They must live in a region because only mutable memory can be cyclic: immutable values are built bottom-up and cannot refer to themselves (Flix has no `letrec` for data, as far as the book shows). A mutable tree with optional children is in the book; a parent pointer is one more `mut` field. **(real, book `structs.md`)**

```flix
mod Tree {
    struct Tree[k, v, r] {
        key: k,
        mut value: v,
        mut left: Option[Tree[k, v, r]],
        mut right: Option[Tree[k, v, r]]
    }
}
```

Shared immutable data (a large `Map` used by many functions) is shared by reference with no copying and no counts. There are no weak references in the Flix library; Java's `WeakReference` is reachable through interop with `IO`.

## 9. Resources that are not memory

Flix has no destructors, no `finally` ("Flix does not (yet) support a `finally` block", book `exceptions.md`), no `defer`, no `bracket`, no scoped resources, and no linear types to force a `close`. The standard library avoids exposing handles: `FileRead.read`, `readLines`, `FileWrite.write` open, use and close a file inside one call. The implementation closes on the success path only. **(real, `main/src/library/Fs/FsLayer.flix`)**

```flix
pub def writeLines(data: {lines = List[String]}, f: String): Result[IoError, Unit] \ IO =
    try {
        let bf = Files.newBufferedWriter(Paths.get(f));
        List.forEach(
            line -> {
                bf.write(line, 0, String.length(line));
                bf.newLine()
            },
            data#lines
        );
        bf.close();
        Ok(())
    } catch {
        case ex: InvalidPathException          => Err(IoError(ErrorKind.InvalidPath, ex.getMessage()))
        case ex: UnsupportedOperationException => Err(IoError(ErrorKind.Unsupported, ex.getMessage()))
        case ex: IOException                   => Err(IoError(ErrorKind.Other, ex.getMessage()))
    }
```

If `write` throws, `bf.close()` is skipped and the writer is left for the GC. Whether the JDK then closes the underlying file descriptor through a `Cleaner` depends on the JDK class behind `Files.newBufferedWriter`; I did not verify it. Handles that are exposed (`ProcessHandle`, `TcpSocket`) have no close operation in the Flix wrappers (`Net/TcpSocket.flix` has only `read` and `write`).

Regions do give one scoped guarantee for a non-memory resource: threads. A region "will not exit until all the processes associated with it have completed", and a child's exception is rethrown in the parent (§3).

## 10. Effects, continuations and async

Continuations are heap objects. When an effect operation is performed, every frame between the operation and its handler saves its locals into a **copy** of its frame object and adds it to a list in the `Suspension` ([runtime](runtime.md#effect-handlers-on-the-jvm)). Resuming runs the saved frames; resuming twice runs copies, so multi-shot handlers work without copying the JVM stack. Memory cost: one frame object per active effectful call level per suspension, reclaimed by the GC when the resumption is dropped.

Interaction with regions: a handler in `main` can capture a continuation whose frames hold region-local arrays. The book does not say what prevents a `resume` function from being stored (for example in a `Global` ref) and called after the region has ended. Because regions do not free memory, such a call would not be a memory error on the JVM; whether the type system rejects storing `resume` there I did not verify.

Interaction with threads: "Flix does not permit unhandled effects in new object expressions nor in spawn expressions", so a continuation never crosses threads. There is no cancellation, so no memory is reclaimed early by cancelling a computation.

## 11. Concurrency

Threads are JDK virtual threads created by `spawn e @ rc`. The typing rule restricts what they can touch. **(real, `main/src/ca/uwaterloo/flix/language/phase/typer/ConstraintGen.scala`)**

```scala
// Γ ⊢ spawn e1 @ e2 : Unit \ (ef1 ∩ allowed) ∪ ef2
//
// where allowed = prims ∪ Read[Global] ∪ Write[Global]
...
// A spawned thread may also read and write the global region, but no other region.
```

So a spawned computation can read immutable data captured from its parent (sharing by reference, no copy), communicate over channels, perform `IO`, and read and write `Global` memory. It cannot touch the parent's local regions, which rules out data races on region-local data. It does not rule out races on `Ref[_, Global]` cells or on Java objects, both of which carry only `Read[Global]`/`Write[Global]`/`IO`. Principle 15, "Share Memory by Communicating", describes intent: "only immutable values can be sent over channels". The 2026 `Channel.send(m: t, sender: Sender[t])` has no constraint on `t`, so a `Ref[Int32, Global]` can be sent; I did not find a check that prevents it (the older `Sendable` trait is no longer in the library).

`par (x <- e1; y <- e2) yield …` and purity-reflective parallel collections run only pure code in parallel, so they cannot race at all.

## 12. Escape hatches

| Hatch | What it allows | Guarded by |
| --- | --- | --- |
| Java interop | Any JVM object, `null`, mutation outside regions, threads, `WeakReference`, `Unsafe` | `IO` effect; forbidden in `plain`/`paranoid` dependencies |
| `unsafe IO { … }` | Treat Java code as pure | Forbidden in `plain`/`paranoid` dependencies |
| `unchecked_cast(e as T)` / `as _ \ {}` | Any type or effect, including removing `Write[r]` | Forbidden in `plain`/`paranoid` dependencies |
| `Array.empty(rc, n)` | Uninitialized arrays filled with JVM defaults, including `null` | Nothing ("It is dangerous to use arrays that have uninitialized elements") |
| `Global` region | Long-lived mutable data shared across threads | `Read[Global]`/`Write[Global]` in types |

There are no custom allocators, arenas or raw pointers. JVM flags are the only memory tuning.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free, dangling pointer | No | JVM GC |
| Memory leak | Yes | Anything reachable stays: a `Global` ref holding a growing collection, a long-lived closure capturing a large value |
| Resource leak (file, socket) | Yes | No `finally`, no destructors; library closes on success paths |
| Out of memory | Yes | `OutOfMemoryError` aborts ("by running out of resources, e.g., stack or heap space", Onward! 2022 principle 17) |
| Stack overflow | Yes, for non-tail recursion | Tail calls are guaranteed not to grow the stack; other calls use the JVM stack. `@Terminates` does not imply stack safety |
| GC pauses | Yes | The JVM's collector; Flix has no knob |
| Null pointer | Yes, at the Java boundary and from `Array.empty` | |
| Data race | Yes, through `Global` or Java | Region-local data cannot be shared with threads |
| Fragmentation | Managed by the JVM's compacting collectors | |

## 14. Proofs and erasure

Not applicable: there is no prover. The type system's knowledge of memory is the region typing and heap effects, which are erased by monomorphization ("Erases `Read[r]` and `Write[r]` to `IO`"). The soundness proofs in the papers cover effect safety; the region discipline itself was described in the Onward! 2022 paper and the 2026 design note, and I found no published soundness proof of the 0.82 `Read`/`Write` region system.

## 15. Other targets

None. The JVM is the only target; the FAQ says there are no plans for LLVM, and a WebAssembly backend is an open project whose description notes "WebAssembly does not provide a garbage collector, which complicates running larger programs" (`docs/PROJECTS.md`). The GraalVM native image is of the compiler, not of user programs ([runtime](runtime.md#targets)).

## 16. Performance evidence

No published measurements of Flix memory use, allocation rate or GC behavior. What exists is indirect:

| Evidence | Source |
| --- | --- |
| Primitives unboxed in generic code through monomorphization | Book `arrays.md`; principle 8 |
| Records as label chains, enums and tuples as erased-field objects | `GenRecordExtend.scala`, `docs/CHECKCAST-INVARIANT.md` |
| Tail calls cost 1.2x–2.0x over method calls on a 2018 backend (an allocation-avoiding design) | CC 2018 §5 |
| Effectful calls allocate a `Result` and copy frames on suspension | `GenResult.scala`, `GenFunAndClosureClasses.scala` (no measurements) |
| The `StackOverflowError` example for `factorial(1_000_000)` | Book `tail-recursion.md` |

## 17. What it costs the programmer

Annotation burden is small for immutable code (none) and moderate for mutable code: a region handle on every allocation, `@ rc` on array literals, and exact `Read[r]`/`Write[r]` in the signatures of helpers that touch a caller's region. The compiler rejects both too few and too many heap effects (book `for-llms.md`).

The escape error, as the book prints it. **(real, book `regions.md`)**

```
-- Type Error [E6794] -------------------------------------------- src/Main.flix

>> Unable to unify the types: 'r' and 'rc'.

2 |     region rc {
3 |         Array#{1, 2, 3} @ rc
4 |     }

mismatched types.

Type One: Array[Int32, r]
Type Two: Array[Int32, rc]
```

The message is a unification failure rather than "value escapes its region"; a reader has to know the `runST` trick to understand it. Other region errors are named in the design note: `UnexpectedRegionAsEffect` ("A region is used as an effect, as in `\ r`", the pre-0.82 syntax), `UninferrableRegion` ("A region variable of a signature occurs only in effects"), `UnpinnedRegion`.

Awkward or impossible patterns:

- Returning a mutable structure from a function requires a region parameter: `def sweetFruits(rc: Region[r]): MutList[String, r] \ { Read[r], Write[r] }`.
- Long-lived mutable state across `main` needs either a region opened in `main` and threaded everywhere, or `Global`.
- Sharing mutable state between threads requires `Global` or channels; there is no lock type tied to a region.
- Guaranteed cleanup of a file or socket on error cannot be written in Flix (no `finally`); it must be done in Java or accepted as leaking until GC.

## 18. Rosetta: six small tasks

### 1. In-place map

An `Array` in a region is mutated in place; immutable lists cannot be. **(real, `main/src/library/Array.flix`)**

```flix
pub def transform(f: a -> a \ ef, arr: Array[a, r]): Unit \ { ef, Read[r], Write[r] } =
    let len = length(arr);
    def loop(i) = {
        if (i >= len)
            ()
        else {
            Array.put(f(get(i, arr)), i, arr);
            loop(i + 1)
        }
    };
    loop(0)
```

**(sketch)**

```flix
def doubleAll(l: List[Int32]): List[Int32] =
    region rc {
        let arr = List.toArray(rc, l);        // one int[] allocation
        Array.transform(x -> x * 2, arr);     // in place, no allocation
        Array.toList(arr)                     // a new list
    }
```

Memory: the `int[]` is unboxed and updated in place; the conversion to and from a list allocates. There is no way to update a uniquely held `List` in place, because Flix does not track uniqueness.

### 2. Call a closure twice

**(real, book `functions.md`, for `twice`; the call is a sketch)**

```flix
def twice(f: Int32 -> Int32, x: Int32): Int32 = f(f(x))

def main(): Unit \ IO =
    let big = List.range(0, 1_000_000);                 // heap: one million cons cells
    let f = x -> x + List.length(big);                  // closure object with field `big` (a pointer)
    println(twice(f, 1))
```

Memory: `f` is a JVM object holding a reference to `big`; calling it twice reads the same list. No copy, no count. Both are collected when unreachable.

### 3. Tree with parent pointers

**(sketch)**, using the struct syntax from the book.

```flix
mod Node {
    struct Node[r] {
        value: Int32,
        mut parent: Option[Node[r]],
        mut children: List[Node[r]]
    }

    pub def mk(rc: Region[r], v: Int32): Node[r] \ Write[r] =
        new Node @ rc { value = v, parent = None, children = Nil }

    pub def addChild(p: Node[r], c: Node[r]): Unit \ { Read[r], Write[r] } =
        c->parent = Some(p);
        p->children = c :: p->children
}

def sumTree(): Int32 =
    region rc {
        let root = Node.mk(rc, 1);
        let kid = Node.mk(rc, 2);
        Node.addChild(root, kid);
        1 + 2                                   // whatever the computation returns, it must not mention rc
    }
```

Memory: parent and child point at each other; the GC collects the cycle once the region's values are unreachable, which happens when `sumTree` returns. Fields are accessible only inside the companion module `Node` (book `structs.md`). There is no explicit "free".

### 4. Open a file, use it, guarantee it is closed

Flix cannot express the guarantee: no `finally`, no destructors, no linear types. The idiomatic code never sees a handle. **(real, book `next-steps.md`, abridged)**

```flix
use Fs.FileRead

def wc(file: String): Unit \ { FileRead, IO } =
    match FileRead.readLines(file) {
        case Ok(lines) =>
            let totalLines = List.length(lines);
            println("Lines: ${totalLines}")
        case Err(_) =>
            println("Unable to read file: ${file}")
    }
```

The library reads the whole file inside one call; its Java implementation closes the reader on the success path (§9). If the middle step must stream or can fail while the file is open, the program has to drop to Java interop and write `try`/`catch` without `finally`, closing in each branch. **(sketch)**

```flix
import java.io.BufferedReader
import java.io.FileReader
import java.io.IOException

def firstLine(path: String): Result[String, String] \ IO =
    let r = new BufferedReader(new FileReader(path));
    try {
        let l = r.readLine();
        r.close();
        Ok(l)
    } catch {
        case ex: IOException =>
            r.close();                 // must be repeated per branch; a throw from close() itself escapes
            Err(ex.getMessage())
    }
```

### 5. Share a large immutable value between two concurrent tasks

**(sketch)**, following the book's channel and spawn examples.

```flix
def main(): Unit \ { Chan, NonDet, IO } = region rc {
    let big = List.toMap(List.map(i -> (i, i * i), List.range(0, 1_000_000)));   // immutable
    let (tx, rx) = Channel.buffered(2);
    spawn Channel.send(Map.size(big), tx) @ rc;             // captures `big` by reference
    spawn Channel.send(Map.foldLeft((a, v) -> a + v, 0, big), tx) @ rc;
    let a = Channel.recv(rx);
    let b = Channel.recv(rx);
    println(a + b)
}                                                            // region exit joins both threads
```

Memory: both threads read the same tree; no copy, no reference counts, no synchronization needed because nothing mutates it. The spawn rule allows it because reading immutable data is pure.

### 6. Use after free / use after move

There is no free and no move, so "use after" works for ordinary values: a value given to a function or a channel is still usable afterwards (the GC keeps it alive). The only "after" Flix rejects is using region data after its scope. **(real, book `regions.md`)**

```flix
def escape(): Array[Int32, r] =
    region rc {
        Array#{1, 2, 3} @ rc
    }
```

```
-- Type Error [E6794] -------------------------------------------- src/Main.flix

>> Unable to unify the types: 'r' and 'rc'.
```

And a spawned thread may not use the parent's region data at all. **(sketch; expected to fail with an effect-unification error by the spawn rule, error text not verified)**

```flix
def bad(): Unit \ IO = region rc {
    let c = Ref.fresh(rc, 0);
    spawn Ref.put(1, c) @ rc;       // Write[rc] is not in prims ∪ Read[Global] ∪ Write[Global]
    println(Ref.get(c))
}
```

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Regions as a typing scope for mutation, with read/write effects | Local mutation inside pure functions; read-only callbacks; thread isolation for free | Region handles in signatures; frees nothing unless paired with an allocator |
| Pair the same `region rc { }` with real deallocation on a native target | Arena-style freeing with escape already checked | Continuations, closures and `Global` references must be checked against the region too; Flix shows these questions but does not answer them because the GC hides them |
| Spawned code limited to primitive effects plus a global region | Data-race freedom for local mutable data without ownership types | The global region is unchecked; channel messages are not restricted to immutable values in 2026 |
| Host on a GC'd VM | No memory errors; cycles are free | Target set and pause behavior fixed by the host; no native, no deterministic freeing |
| Library-level "use and close in one call" APIs | Most code never holds a handle | Streaming and error-time cleanup impossible without `finally` or linear types |
| Copy-on-capture continuation frames | Multi-shot handlers without stack copying | Frame objects per effectful call level, collected by GC |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §7](../../memory-concepts.md) defines a region as "a named area of memory whose objects are all freed at once, when the region ends". Flix uses the word for a lexical scope that types mutation and confines it, and explicitly does not free anything at its end ("regions are not used for static garbage collection", Onward! 2022 §6; erased to `Global` before code generation). A region in the Flix sense is closer to Haskell's `runST` state thread than to Tofte–Talpin or an arena. The primer's definition is right for MLKit, Cyclone and arenas, but should not be read as covering every language that uses the term.
- The 2022 Flix principles paper (and older blog posts and talks) say the effect system "tracks reads and writes to mutable memory, but it does not distinguish between them" and use the region itself as the effect (`\ r`). Since 0.82 (2026-12-17) reads and writes are separate effects `Read[r]` and `Write[r]`, and a region is a type of kind `Region`, not an effect. Pages or primers that quote the older syntax are out of date.

## Sources

- Book "Programming Flix" (`https://github.com/flix/book`, read in full 2026-12-20): `mutable-data.md`, `regions.md`, `references.md`, `arrays.md`, `structs.md`, `mutable-collections.md`, `concurrency.md`, `parallelism.md`, `exceptions.md`, `tail-recursion.md`, `functions.md`, `next-steps.md`, `filesystem.md`, `interoperability.md`, `boxing-and-unboxing.md`, `for-llms.md` (the 0.82 region change)
- Compiler source (`https://github.com/flix/flix`, commit `872d75c`): `docs/HEAP-EFFECT-INFERENCE.typ` (stratified inference, erasure, region errors), `docs/CHECKCAST-INVARIANT.md` (erased field types), `main/src/ca/uwaterloo/flix/language/phase/jvm/classes/GenRegion.scala` (thread joining, unused `onExit`), `GenRecordExtend.scala`, `GenResult.scala`, `jvm/GenFunAndClosureClasses.scala` (frame copies), `language/phase/typer/ConstraintGen.scala` (spawn rule), `main/src/library/Array.flix`, `List.flix`, `Channel.flix`, `Ref.flix`, `Fs/FsLayer.flix`, `Net/TcpSocket.flix`; `docs/PROJECTS.md` (open projects on capture control, fluent APIs, Wasm and GC)
- Madsen, "The Principles of the Flix Programming Language", Onward! 2022 (§4.2 principle 6, §4.3 principles 15 and 17, §6 on regions vs Tofte–Talpin)
- Madsen, Zarifi, Lhoták, "Tail Call Elimination and Data Representation for Functional Languages on the JVM", CC 2018 (data representation, tail-call cost)
- Madsen & van de Pol, "Programming with Purity Reflection", ECOOP 2023 §3.6 (why read/write effects need alias information to reorder)
- In this repo: [memory-concepts.md](../../memory-concepts.md) §7
