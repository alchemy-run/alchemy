# C# and F#: memory model

.NET is a **tracing-GC** runtime: a collector periodically finds every object reachable from the program's roots (locals, statics, handles) and reclaims the rest. Over twenty years C# grew a **compile-time-checked no-GC subset** on top of it: `struct` values stored inline, `ref` parameters and returns that point into the stack or into objects, and `ref struct` types such as `Span<T>` that the compiler proves never reach the heap. That subset is a lifetime checker with almost no lifetime syntax (one keyword, `scoped`, and one attribute, `[UnscopedRef]`). Everything else (files, pooled buffers, `Memory<T>`) is managed by convention: `IDisposable`, `using`, and prose rules in the docs. F# shares the runtime and exposes the same subset as `byref<'T>` and `[<IsByRefLike>]` structs.

| | |
| --- | --- |
| Mechanism | Generational, compacting, tracing GC (gen 0/1/2 plus large-object and pinned-object heaps); value types stored inline; compiler-checked `ref`/`ref struct` lifetimes; `IDisposable` for non-memory resources |
| Decided when | Heap object lifetime: run time (GC). Stack-only-ness and lifetimes of `ref`s and spans: compile time. Stack allocation of some heap-looking objects: JIT time (escape analysis) |
| GC? | Yes, always, including Native AOT and WebAssembly |
| RC? | No. (No reference counting in the runtime; `SafeHandle` keeps an internal ref count for handle use, not for memory) |
| Annotations | Optional: `struct`, `readonly`, `ref`/`in`/`out`/`ref readonly`, `ref struct`, `scoped`, `[UnscopedRef]`, `allows ref struct`, `stackalloc`, `unsafe`/`fixed`; F# `byref`/`inref`/`outref`, `[<Struct>]`, `[<IsByRefLike>]`, `use` |
| Can go wrong at run time | GC pauses, leaks through live references (events, statics, caches), OOM, uncatchable stack overflow, LOH/pinning fragmentation, use-after-dispose (`ObjectDisposedException`), use-after-return of pooled buffers (silent corruption), data races and torn structs, early finalization. Heap use-after-free is ruled out in code without `unsafe` (and without `Unsafe.*`/`MemoryMarshal`) |

Code labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled. No compiler was run for this page. Compiler messages quoted with a CS number are the message templates from Roslyn's `CSharpResources.resx` (real); where a sketch shows which diagnostic a line triggers, the pairing is my expectation and is unverified unless the source shows it.

Related pages: [runtime §2](./runtime.md#2-garbage-collection) (GC summary), [runtime §3](./runtime.md#3-value-types-spans-and-ref-safety) (ref safety, `ref struct`, `Span<T>`), [runtime §3.4](./runtime.md#34-unsafe-and-the-c-15-memory-safety-preview) (C# 15 unsafe preview), [effects §1](./effects.md#1-exceptions) (exceptions, `using`), [type system §1](./type-system.md#1-values-struct-class-record) (struct/class/record).

---

## 1. The model in one example

One method that touches every storage class. **(sketch)**

```csharp
readonly record struct Point(int X, int Y);             // value type: 8 bytes, stored wherever its container is
sealed class Polygon { public List<Point> Pts = new(); } // reference type: a heap object with a header

static int Read(string path)
{
    using var file = File.OpenRead(path);              // FileStream object on the heap; the OS handle
                                                       // lives in a SafeFileHandle; Dispose() at scope exit
    var poly = new Polygon();                          // heap, allocated into generation 0
    Span<byte> buf = stackalloc byte[64];              // 64 bytes in this stack frame; gone at return
    int n = file.Read(buf);                            // Read may use buf only during the call
    for (int i = 0; i + 1 < n; i += 2)
        poly.Pts.Add(new Point(buf[i], buf[i + 1]));   // Point copied by value into List's array (heap)
    int scale = n;
    Func<Point, int> f = p => (p.X + p.Y) * scale;     // captures `scale`: a closure object on the heap
    return poly.Pts.Sum(f);                            // LINQ: delegate calls, iterator objects
}                                                      // file.Dispose() runs here, even on exception
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `buf` (64 bytes) | This stack frame | Popped at return; the compiler rejects any attempt to return or store `buf` |
| `n`, `i`, `scale` (before capture) | Registers or the frame | Popped at return |
| Each `Point` | Inline, 8 bytes each, inside `List<Point>`'s backing `Point[]` | Freed with the array |
| `poly`, its `List`, the `Point[]` | Gen 0 of the managed heap | The GC, at some collection after `Read` returns; most likely a gen 0 collection |
| Closure for `f` (a "display class" holding `scale`) and the `Func` | Heap (the JIT may stack-allocate the `Func`, [§3.4](#34-escape-analysis-the-jit-removes-some-allocations)) | The GC |
| `file` (`FileStream`) | Heap | Memory: the GC. The OS handle: `Dispose` at the closing brace, or the `SafeHandle` finalizer if `Dispose` never ran |

What the compiler checked: `buf` cannot escape `Read`. What it did not check: that nobody keeps `file` after disposal, that `f` is called only while it makes sense, or that two threads don't share `poly`.

---

## 2. Where values live

Every .NET type is a **reference type** (`class`, `record`, `interface`, `delegate`, arrays, `string`: the variable holds a pointer to a heap object) or a **value type** (`struct`, `record struct`, enums, primitives: the variable holds the bytes). A value type lives wherever its container lives: a local's value sits in the frame or a register, a field sits inline in its object, an array element sits inline in the array.

```csharp
// (sketch)
struct Vec3 { public float X, Y, Z; }       // 12 bytes, no header
class  Body { public Vec3 Pos, Vel; }       // one heap object: header + method-table pointer + 24 bytes
Vec3[] particles = new Vec3[1_000_000];     // ONE heap object of ~12 MB (large-object heap), no per-element objects
Body[] bodies    = new Body[1_000_000];     // one array of 1,000,000 pointers; each Body is a separate object
```

| Place | What goes there | Source |
| --- | --- | --- |
| Registers / stack frame | Locals of value types, `ref` locals, `ref struct` values, `stackalloc` buffers | [Performance: ref safety](https://learn.microsoft.com/dotnet/csharp/advanced-topics/performance/), [stackalloc](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/stackalloc) |
| Small object heap (gen 0/1/2) | Objects under 85,000 bytes | [GC fundamentals](https://learn.microsoft.com/dotnet/standard/garbage-collection/fundamentals) |
| Large object heap (LOH) | Objects of 85,000 bytes or more (usually arrays); logically gen 2 | [LOH](https://learn.microsoft.com/dotnet/standard/garbage-collection/large-object-heap) |
| Pinned object heap (POH, .NET 5) | Arrays allocated with `GC.AllocateArray<T>(n, pinned: true)`; never moved | [Internals of the POH](https://devblogs.microsoft.com/dotnet/internals-of-the-poh/) |
| Unmanaged memory | `NativeMemory.Alloc`, `Marshal.AllocHGlobal`, memory from native code | [unsafe code](https://learn.microsoft.com/dotnet/csharp/language-reference/unsafe-code) |

### 2.1 Boxing

**Boxing** converts a value type to `object` or to an interface it implements by copying it into a new heap object; unboxing copies it back out. It is implicit, so allocation hides in ordinary code. **(real, abridged from [boxing](https://learn.microsoft.com/dotnet/csharp/programming-guide/types/boxing-and-unboxing))**: "When the common language runtime (CLR) boxes a value type, it wraps the value inside a System.Object instance and stores it on the managed heap."

```csharp
// (sketch)
int i = 42;
object o = i;                  // box: allocation
IComparable c = i;             // box: allocation
string s = $"{i}";             // modern interpolation handlers avoid the box (C# 10+)
static bool Eq<T>(T a, T b) where T : IEquatable<T> => a.Equals(b);
Eq(1, 2);                      // no box: T = int gets its own compiled code
```

### 2.2 Generics are specialised per value type

Unlike the JVM, .NET does not erase generics. Each value-type instantiation gets its own machine code, so `List<int>` stores raw `int`s and calls `int`'s methods directly; reference-type instantiations share one copy. The Native AOT docs state the cost: **(real, [Native AOT limitations](https://learn.microsoft.com/dotnet/core/deploying/native-aot/))** "Generic parameters substituted with struct type arguments have specialized code generated for each instantiation. ... In Native AOT, all instantiations are pre-generated. This can have significant impact to the disk size of the application." (That reference instantiations share code is general knowledge about CoreCLR's "canonical" form, not stated on the pages read.)

### 2.3 Layout control

Field layout is the runtime's choice for classes and is sequential for structs by default; `[StructLayout(LayoutKind.Explicit)]` with `[FieldOffset]` gives C-style unions, and C# 12's `[InlineArray(n)]` gives a fixed-length buffer inside a struct without `unsafe`. **(sketch, following the C# 12 shape)**

```csharp
[StructLayout(LayoutKind.Explicit)]
struct IntOrFloat { [FieldOffset(0)] public int I; [FieldOffset(0)] public float F; }

[InlineArray(8)]
struct Eight<T> { private T _e0; }           // 8 inline Ts; indexable, convertible to Span<T>
```

Under the C# 15 memory-safety preview, every field of an explicit-layout type must be marked `safe` or `unsafe` ([§12](#12-escape-hatches)).

### 2.4 Copies are the price of value types

Structs are copied on assignment, argument passing and return. **(real, [struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/struct))**: "When you pass a structure-type variable to a method as an argument or return a structure-type value from a method, the whole instance of a structure type is copied." Hidden copies also appear when a `readonly` context calls a non-`readonly` member: "the compiler creates a copy of the structure instance and calls the non-`readonly` member on that copy." The fix is `ref`, `in` or `ref readonly` ([§5](#5-aliasing-sharing-and-mutation)).

---

## 3. Who frees, and when

### 3.1 The collector

The **mark–compact** algorithm: mark everything reachable from roots, move survivors together, fix up pointers. **(real, [GC fundamentals](https://learn.microsoft.com/dotnet/standard/garbage-collection/fundamentals))**: "An application's roots include static fields, local variables on a thread's stack, CPU registers, GC handles, and the finalize queue."

| Fact | Detail | Source |
| --- | --- | --- |
| Allocation | Bump a pointer: "almost as fast as allocating memory from the stack". Memory comes back zeroed | GC fundamentals |
| Generations | **Generational**: new objects in gen 0, survivors promoted to gen 1 then gen 2, because "newer objects have shorter lifetimes". Collecting gen N collects all younger ones; a gen 2 collection is a *full GC* | GC fundamentals |
| Write barrier | Every store of a reference into a heap object runs a small barrier so the GC knows which old objects point at young ones | [.NET 10 runtime](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-10/runtime) |
| LOH | Objects ≥ 85,000 bytes; collected only with gen 2; swept into a free list, compacted only on request or under a hard limit | LOH page |
| POH | Never compacted; pinned at allocation; collected with gen 2 | POH blog |
| Regions | Since .NET 7 (64-bit Windows/Linux) the heap is made of regions (4 MB for small objects by default, 8× for LOH/POH) instead of large segments | [GC config](https://learn.microsoft.com/dotnet/core/runtime-config/garbage-collector) |
| Triggers | Gen 0 budget exhausted (the common case), low physical memory, `GC.Collect` | GC fundamentals |

The fundamentals page still documents "ephemeral segment" sizes (e.g. 256 MB for 64-bit workstation GC); with regions that table describes the pre-.NET 7 layout. The page was not updated to say so (**unverified** how much of that table still applies).

### 3.2 Flavours and pause behaviour

| Flavour | What it does | Pauses |
| --- | --- | --- |
| Workstation (default for apps) | Collects on the allocating thread | Gen 0/1: stop-the-world. Gen 2: background by default |
| Server | One heap and one GC thread per logical CPU, collected in parallel | Same shape, more threads, larger budgets |
| Background GC (default on) | Gen 2 marked concurrently on a dedicated thread; gen 0/1 "foreground" GCs can run during it | "When foreground garbage collections occur, all managed threads are suspended" ([background GC](https://learn.microsoft.com/dotnet/standard/garbage-collection/background-gc)) |
| DATAS (default since .NET 9, server GC) | Starts with one heap, grows/shrinks heap count; sizes the gen 0 budget from the long-lived data size | Trades throughput for a heap proportional to live data |

**(real, [GC fundamentals](https://learn.microsoft.com/dotnet/standard/garbage-collection/fundamentals))** "Before a garbage collection starts, all managed threads are suspended except for the thread that triggered the garbage collection." Threads running native code are not suspended. No page read gives a pause-time bound: .NET documents no maximum pause.

Controls the programmer has:

```csharp
// (sketch) the documented knobs
GCSettings.LatencyMode = GCLatencyMode.SustainedLowLatency;  // no foreground gen 2; heap grows, fragments
if (GC.TryStartNoGCRegion(totalSize: 16 << 20))              // pre-commit 16 MB (SOH) + 16 MB (LOH)
{
    try { CriticalPath(); }                                  // no GC unless it allocates more than that
    finally { if (GCSettings.LatencyMode == GCLatencyMode.NoGCRegion) GC.EndNoGCRegion(); }
}
byte[] io = GC.AllocateArray<byte>(4096, pinned: true);       // POH: never moves, never fragments the SOH
```

`TryStartNoGCRegion` is a promise about a budget, not a type: **(real, [API docs](https://learn.microsoft.com/dotnet/api/system.gc.trystartnogcregion))** "`totalSize` must be large enough to handle all memory allocations that occur in the critical path. This includes allocations by the app, as well as allocations that the runtime makes on the app's behalf." Nothing checks statically that `CriticalPath` stays under it.

### 3.3 What the compiler inserts

The C# compiler inserts no frees. It inserts: allocations (`newobj`, boxing, closures, iterator and async state objects), `try/finally` + `Dispose()` for `using`, and nothing else. The JIT inserts write barriers on reference stores, GC safepoints and stack maps (so the GC knows which stack slots hold pointers), bounds checks on array and span indexing (removed when it can prove them redundant), and zeroing of locals.

| Operation | Run-time cost (qualitative; no numbers in the sources read) |
| --- | --- |
| `new` of a small object | Pointer bump + header write + zeroing; occasionally triggers a gen 0 GC |
| Storing a reference into a heap field | Write barrier |
| Storing a value-type field | Plain store |
| `ref` / `Span<T>` access | Plain load/store + bounds check for spans |
| Large object (≥ 85 KB) | Clearing dominates: "Clearing the memory of a 16-MB object on a 2-GHz machine takes approximately 16 ms" (LOH page) |
| Dispose | Whatever `Dispose` does; `GC.SuppressFinalize` removes the object from the finalization queue |

### 3.4 Escape analysis: the JIT removes some allocations

**Escape analysis** decides whether an object can outlive the method that creates it; if not, the object can live on the stack, or be split into scalar locals. .NET 9 did this for boxes; .NET 10 added small arrays (of value and reference types), objects held in non-escaping struct locals, and delegates. **(real, [.NET 10 runtime](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-10/runtime))**

```csharp
public static int Main()
{
    int local = 1;
    int[] arr = new int[100];
    var func = (int x) => x + local;
    int sum = 0;
    foreach (int num in arr) sum += func(num);
    return sum;
}
```

In .NET 10, `arr` and the `Func` are stack-allocated, but "there is one remaining `CORINFO_HELP_NEW*` call, which is the heap allocation for the closure. The runtime team plans to expand escape analysis to support stack allocation of closures in a future release." The .NET 11 runtime notes read for this page say nothing further about closures. This analysis is invisible in the source: whether an object is on the stack depends on inlining decisions, and nothing tells the programmer.

---

## 4. Static vs runtime: what is checked when

| Property | Checked | By |
| --- | --- | --- |
| No dangling pointer to a freed heap object | Run time (by construction) | GC: nothing is freed while reachable |
| A `ref` does not outlive the local/frame it points into | Compile time | Ref-safe-context rules |
| A `Span<T>`/`ref struct` never reaches the heap | Compile time | `ref struct` restrictions |
| A span over `stackalloc` does not escape | Compile time | Safe-context rules |
| Index within bounds | Run time | Bounds checks (`IndexOutOfRangeException`) |
| Pointer dereference valid | Not at all | `unsafe`: programmer |
| Using a disposed object | Run time, if the type checks | `ObjectDisposedException`, by convention |
| `Dispose` is called at all | Not at all (analyzer warning CA2000 is opt-in); finalizer as fallback | Convention, `SafeHandle` |
| Pooled buffer not used after `Return` | Not at all | Convention ("high-severity security issue") |
| `IMemoryOwner<T>` disposed exactly once | Not at all | Prose rule #7 |
| `ValueTask` awaited at most once | Not at all; "the results are undefined" | Docs |
| No data race | Not at all | Programmer; `lock`, `Interlocked` |
| No null dereference | Warnings only (nullable reference types) | Flow analysis + run-time `NullReferenceException` |
| Stack depth | Run time, fatal | `StackOverflowException` terminates the process |
| Allocation budget in a no-GC region | Not at all | Programmer |
| Code is AOT-compatible / trimmable | Build-time warnings | Analyzers ([runtime §4](./runtime.md#4-native-aot)) |
| `unsafe` obligation discharged by callers | Compile time, C# 15 preview only | Requires-unsafe rules |

---

## 5. Aliasing, sharing and mutation

### 5.1 References to objects: unrestricted

Any number of variables may point at the same object, from any thread, and mutate it. Nothing in the type system distinguishes a shared object from an unshared one. `readonly` fields and `init` properties stop reassignment of a field, not mutation of what it points to (shallow, [type system §1.2](./type-system.md#12-mutability-is-opt-in-and-shallow)).

### 5.2 `ref`, `in`, `out`, `ref readonly`: pointers the compiler tracks

A **managed pointer** (written `ref T`, called a *byref* in the runtime) points at a storage location: a local, a field inside an object, an array element. The GC knows about byrefs, so a byref into an object keeps it alive and is updated when the object moves.

```csharp
// (sketch)
static void Scale(ref Vec3 v, float k) { v.X *= k; v.Y *= k; v.Z *= k; }   // mutate caller's storage
static float Dot(in Vec3 a, in Vec3 b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z; // no copy, read-only
static bool TryParse(string s, out int value) { value = 0; return false; }  // must assign before return
static ref int Largest(int[] xs) { int i = 0; /* ... */ return ref xs[i]; } // ref return into an array

ref int big = ref Largest(arr);   // ref local
big = 0;                          // writes arr[i]
```

| Modifier | Callee may | Caller must pass |
| --- | --- | --- |
| `ref` | Read and write | An assignable variable |
| `in` | Read only | A variable, or a value (compiler makes a temporary) |
| `ref readonly` (C# 12) | Read only; may capture/return by ref | A variable (warning otherwise) |
| `out` | Must write before returning | A variable |

**Aliasing is allowed.** `Scale(ref a, ...)` while another `ref` to `a` exists is fine; `in` does not mean the value won't change: **(real, F# [byrefs](https://learn.microsoft.com/dotnet/fsharp/language-reference/byrefs), equally true of C#)** "There is no implication that other threads or aliases do not have write access to `x`." So .NET refs are Rust's `&`/`&mut` *without* the exclusivity rule: they track lifetime, not uniqueness.

### 5.3 The ref-safety rules: a lifetime checker without lifetime variables

Every expression of `ref` type has a **ref-safe-context** (how far the *reference* may travel) and every `ref struct` value has a **safe-context** (how far the *value*, and the refs inside it, may travel). The contexts form a short chain, narrowest to widest:

```
declaration-block  <  function-member  <  return-only  <  caller-context
```

| Declaration | ref-safe-context | Source |
| --- | --- | --- |
| Non-ref local | Its block | [performance](https://learn.microsoft.com/dotnet/csharp/advanced-topics/performance/) |
| Non-ref parameter, `out` parameter, struct `this` | Function member | performance; [C# 11 spec](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/low-level-struct-improvements.md) |
| `ref`/`in` parameter | Return-only (docs simplify to "calling method") | C# 11 spec |
| Field of a class, element of an array | Caller context (the heap outlives the call) | performance |
| `ref` field of a `ref struct` `e` | The *safe-context* of `e` | C# 11 spec |

A value may flow only into a place whose context is no wider than its own. **(real, [performance](https://learn.microsoft.com/dotnet/csharp/advanced-topics/performance/))**

```csharp
public ref int CantEscape()
{
    int index = 42;
    return ref index; // Error: index's ref safe context is the body of CantEscape
}
```

`ref struct` values (spans) take the narrowest context of what they were built from. **(real, same page)**

```csharp
public Span<int> M()
{
    int length = 3;
    Span<int> numbers = stackalloc int[length];
    for (var i = 0; i < length; i++) numbers[i] = i;
    return numbers; // Error! numbers can't escape this method.
}
```

The diagnostics, as message templates from Roslyn **(real, `CSharpResources.resx`)**:

| Code | Message |
| --- | --- |
| CS8168 | Cannot return local '{0}' by reference because it is not a ref local |
| CS8352 | Cannot use variable '{0}' in this context because it may expose referenced variables outside of their declaration scope |
| CS8347 | Cannot use a result of '{0}' in this context because it may expose variables referenced by parameter '{1}' outside of their declaration scope |
| CS8350 | This combination of arguments to '{0}' is disallowed because it may expose variables referenced by parameter '{1}' outside of their declaration scope |
| CS8353 | A result of a stackalloc expression of type '{0}' cannot be used in this context because it may be exposed outside of the containing method |
| CS8374 | Cannot ref-assign '{1}' to '{0}' because '{1}' has a narrower escape scope than '{0}'. |
| CS9075 | Cannot return a parameter by reference '{0}' because it is scoped to the current method |
| CS9080 | Use of variable in this context may expose referenced variables outside of their declaration scope (the *warning* twin of CS8352) |

The CS90xx *warnings* exist because inside an `unsafe` context these checks are downgraded: **(real, [caller-unsafe design](https://github.com/dotnet/designs/blob/main/accepted/2025/memory-safety/caller-unsafe.md))** "Unsafe has subsequently been augmented to also turn off lifetime checking for ref-like variables."

**How a call is checked without lifetime parameters.** The compiler never looks inside the callee. It assumes the result of `M(a, b)` may contain anything reachable from any argument, unless the parameter is `scoped`. For calls with `ref` arguments to `ref struct`s, the "method arguments must match" rule checks that no argument with a narrow context can be stored into another argument with a wide one. **(real, C# 11 spec, "Method arguments must match")**

```csharp
ref struct R { }

class Program
{
    static void F0(ref R a, scoped ref R b) => throw null;

    static void F1(ref R x, scoped R y)
    {
        F0(ref x, ref y);   // illegal: F0 could store y (function-member) into x (caller-context)
    }
}
```

`scoped` narrows a parameter or local to the function member; `[UnscopedRef]` widens one by a step. **(real, C# 11 spec)**

| Parameter or local | ref-safe-context | safe-context |
| --- | --- | --- |
| `Span<int> s` | function-member | caller-context |
| `scoped Span<int> s` | function-member | function-member |
| `ref Span<int> s` | caller-context | caller-context |
| `scoped ref Span<int> s` | function-member | caller-context |

```csharp
// (real, C# 11 spec) the same signature shape, with and without scoped
Span<int> CreateWithoutCapture(scoped ref int value)
{
    // Error: the result's safe-context is limited to value's ref-safe-context (function-member)
    return new Span<int>(ref value);
}
Span<int> CreateAndCapture(ref int value)
{
    return new Span<int>(ref value);   // Okay: value's ref-safe-context reaches the caller
}
```

### 5.4 What this can and cannot express, compared with Rust lifetimes

The C# designers state the limit directly. **(real, C# 11 spec, "Advanced lifetime annotations")**: "At the core the C# model is still effectively binary: can a value be returned or not? ... There is no way to describe the lifetime relationship between values that can be returned from a method though." Their sketch of what full lifetimes would look like (never implemented):

```csharp
// (real, from the spec's "Future considerations", not valid C#)
void M(scoped<'a> ref MyStruct s, scoped<'b> Span<int> span)
  where 'b >= 'a
{
    s.Span = span;
}
```

| Capability | Rust | C# / F# |
| --- | --- | --- |
| Named lifetime parameters (`'a`) | Yes | No; contexts are fixed positions in one chain |
| "Result borrows from argument 1, not 2" | `fn f<'a>(x: &'a T, y: &T) -> &'a U` | Only by marking 2 `scoped`; can't relate two returnable inputs |
| Lifetimes on struct fields | `struct S<'a> { r: &'a T }` | One implicit lifetime per `ref struct` (its safe-context) |
| A reference to a reference-holding struct (`&'a mut Span<'b>`) | Yes | `ref` fields to `ref struct`s not allowed (CS9050 "A ref field cannot refer to a ref struct."); deferred since C# 11 |
| Exclusive vs shared borrows | `&mut` excludes all other access | None: `ref` and `in` may alias freely |
| Borrows of heap data | Checked | Not needed: heap refs keep their object alive; GC |
| Non-lexical lifetimes, two-phase borrows | Yes | Contexts are lexical blocks/methods |
| Generic over "may be a borrow" | Lifetime + type params | `allows ref struct` (C# 13), F# can only consume it |
| Lifetimes in async/closures | Yes (with pinning) | Forbidden: `ref struct`s can't be captured or held across `await` |
| Escape hatch | `unsafe` | `unsafe` (turns checks into warnings), `Unsafe.*`, `MemoryMarshal.*` |

What C# gets for this simplicity: almost all annotations are inferred from the declaration form (local, parameter, `ref` or not), and the remaining friction is handled by `scoped`. What it loses: APIs with two returnable inputs, or containers of spans, need `unsafe` (the spec lists `Utf8JsonReader`/`Utf8JsonWriter` as examples that needed it before `scoped`). An unshipped proposal, [expand-ref](https://github.com/dotnet/csharplang/blob/main/proposals/expand-ref.md), says: "To _fully_ satisfy all of these scenarios would require us to introduce explicit lifetime parameters and relationships into the language. That is a _huge_ investment that is not yet motivated by need."

Why the checker matters for memory safety, not just style: a span is a pointer plus a length, so a torn span could index anything. **(real, [span-safety](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-7.2/span-safety.md))**: "Concurrent 'tearing' of such struct would lead to the possibility of `length` not matching the `data`, causing out-of-range accesses and type-safety violations, which ultimately could result in GC heap corruption in seemingly 'safe' code." Keeping spans on the stack keeps them single-threaded.

### 5.5 `Span<T>` vs `Memory<T>`: compiler-checked vs convention-checked views

A **view** (a slice, a borrowed window into someone else's buffer) comes in two forms. `Span<T>` is a `ref struct`: checked, but stuck in synchronous code. `Memory<T>` is an ordinary struct holding an object + offset + length: it can live in fields and cross `await`, and its lifetime rules are prose. **(real, [Memory\<T\> guidelines](https://learn.microsoft.com/dotnet/standard/memory-and-spans/memory-t-usage-guidelines))**

> Rule #3: If your method accepts `Memory<T>` and returns `void`, you must not use the `Memory<T>` instance after your method returns.
>
> Rule #7: If you have an `IMemoryOwner<T>` reference, you must at some point dispose of it or transfer its ownership (but not both).

Even the checked form doesn't check the *owner*: Rule #1 says span restrictions "don't enforce ownership of the backing storage. For example, a span over a managed array keeps that array reachable, but doesn't prevent code from returning it to `ArrayPool<T>` while the span still exists."

### 5.6 In-place update of "immutable" values

There is no compiler-checked uniqueness, so no automatic in-place update of immutable data. Immutable collections (`ImmutableArray<T>`, `ImmutableList<T>`, `FrozenDictionary`) copy or share structure on update; the escape hatch for builders is explicit (`ImmutableArray.CreateBuilder`, `ImmutableCollectionsMarshal.AsImmutableArray(array)` which wraps a mutable array without copying, trusting the caller to drop it; general knowledge, not from pages read). `string` is immutable and copied by every operation; `string.Create(length, state, (span, state) => ...)` exposes the new string's buffer as a `Span<char>` once, during construction.

---

## 6. Linearity, affinity, uniqueness in the types

**None.** No .NET type says "use exactly once" (**linear**) or "use at most once" (**affine**), and no type says "this is the only reference" (**uniqueness**). Values can always be copied (structs) or aliased (references). What exists instead:

| Mechanism | What it restricts | Kind of check |
| --- | --- | --- |
| `ref struct` / `[<IsByRefLike>]` | Where a value may be *stored* (stack only), not how often it's used | Compile time. Closest relative: OxCaml/Ship's `local` mode, but as a separate kind of type, not a mode on any type |
| `scoped` | Whether a value may escape a call | Compile time; one bit |
| `readonly`, `in`, `inref` | Writes through this path, not writes through aliases | Compile time; shallow |
| `IDisposable` + `using` | Nothing in the type; `using` only *calls* `Dispose` | Lexical sugar |
| `IMemoryOwner<T>`, `ArrayPool<T>.Rent/Return` | "Single owner", "return once" | Prose |
| `ValueTask<T>` | "May only be awaited once" | Prose; "the results are undefined" |
| CA2000 / IDISP analyzers | "Dispose before losing scope" | Opt-in heuristics |

Polymorphism over these "modes" exists in exactly one place: `where T : allows ref struct` (C# 13), an *anti-constraint* that lets a generic parameter accept stack-only types, after which `T` obeys every `ref struct` rule. **(real, [ref struct interfaces spec](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-13.0/ref-struct-interfaces.md))**

```csharp
T Identity<T>(T p)
    where T : allows ref struct
    => p;

// Okay
Span<int> local = Identity(new Span<int>(new int[10]));

interface I1 { }
I1 M1<T>(T p)
    where T : I1, allows ref struct
{
    // Error: cannot box potential ref struct
    return p;
}
```

It is opt-in per declaration ("not inherited" from a constraining type parameter), so most of the BCL's generic code does not accept spans. F# can *instantiate* such generics since F# 9 but: **(real, F# byrefs)** "It is impossible to author generic code supporting byref-like types in F#."

---

## 7. Closures

A C# lambda or local function that captures variables gets a compiler-generated **display class**: one heap object per scope instance holding the captured variables as fields, shared by every lambda that captures from that scope. Captured variables are hoisted *by reference*, not copied, so the lambda and the enclosing method see the same variable. **(real, [lambda expressions](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/lambda-expressions))**: "A variable that you capture isn't garbage collected until the delegate that references it becomes eligible for garbage collection."

```csharp
// (sketch)
var cache = new Dictionary<string, int>();          // heap
Func<string, int> get = k => cache[k];             // display class {cache} + Func: 2 allocations
cache = new();                                     // the lambda now sees the NEW dictionary (shared variable)
Func<int, int> sq = static x => x * x;             // `static`: may not capture; delegate cached, no allocation
```

| Question | Answer |
| --- | --- |
| Where does it live? | Display class and delegate on the heap; .NET 10's JIT may stack-allocate the delegate, not yet the display class ([§3.4](#34-escape-analysis-the-jit-removes-some-allocations)) |
| Copy it? | Copying a delegate copies a reference; both copies share captures |
| Call twice? | Always allowed |
| Send to another thread? | Always allowed; captured variables become shared mutable state with no checking |
| What can't be captured? | `ref`/`in`/`out` parameters (CS1628), ref locals (CS8175), `ref struct` values (CS4013 "Instance of type '{0}' cannot be used inside a nested function, query expression, iterator block or async method"), anything in a `static` lambda (CS8820) |
| Captured `IDisposable`? | Allowed, and nothing stops the lambda running after disposal; the expression-tree docs call this "a runtime error representing a compile-time construct" ([metaprogramming §5.1](./metaprogramming.md#51-expression-trees-code-as-data)) |

Two details from general knowledge, not confirmed on the current docs pages: a lambda with no captures has its delegate cached in a static field (one allocation per program, not per call), and a local function that is called directly (never converted to a delegate) captures through a *struct* passed by `ref`, so it allocates nothing.

**Expression trees** are closures as heap data: `Expression<Func<T, bool>> e = x => x.Age > min` builds a tree of `Expression` objects at run time, with the display class held in a `ConstantExpression` ([metaprogramming §5.1](./metaprogramming.md#51-expression-trees-code-as-data)). Each evaluation of that lambda expression allocates the whole tree again, and `Compile()` allocates a delegate plus generated code (or an interpreter under Native AOT).

**F# closures** are `FSharpFunc` subclass objects on the heap; partial application allocates. A captured `let mutable` is silently boxed: **(real, F# [values](https://learn.microsoft.com/dotnet/fsharp/language-reference/values/))** "Values marked `mutable` may be automatically promoted to `'a ref` if captured by a closure, including forms that create closures, such as `seq` builders. If you wish to be notified when this occurs, enable warning 3180." `inline` functions with `[<InlineIfLambda>]` parameters let the compiler substitute the lambda body and allocate no closure; F# 11 adds `OptimizeClosureIfNotInlined`, which the docs say "doesn't guarantee zero allocations".

---

## 8. Cyclic and shared data

A tracing GC collects cycles like anything else: a doubly linked list or a tree with parent pointers is just objects pointing at each other, freed together when unreachable. No weak pointers or arenas are needed for correctness.

```csharp
// (sketch)
sealed class Node
{
    public Node? Parent;                     // plain reference: a cycle with Children
    public List<Node> Children = new();
}
var root = new Node();
var kid = new Node { Parent = root };
root.Children.Add(kid);
root = null; kid = null;                     // whole cycle now unreachable; reclaimed at a future GC
```

| Tool | Use |
| --- | --- |
| `WeakReference<T>` | Point at an object without keeping it alive (caches) |
| `ConditionalWeakTable<K,V>` | Attach data to an object; entry dies with the key, even if the value points back at the key |
| `GCHandle` (normal, weak, pinned) | Roots and pins for interop |
| `MemoryCache` with size limits | Caches; the GC itself never evicts strongly-held entries |

Leaks come from *reachability*, not cycles: an event subscription (`publisher.Changed += subscriber.Handler`) keeps the subscriber alive as long as the publisher; statics and caches grow forever. The LOH docs suggest one structural alternative for large graphs: store children as **indices** into a struct array, so "the garbage collector doesn't need to look at any references" ([LOH](https://learn.microsoft.com/dotnet/standard/garbage-collection/large-object-heap)).

Shared immutable data needs nothing special: pass the reference. Immutability is by convention or by the collection type (`ImmutableArray<T>`, `FrozenSet<T>`), not by a type-system guarantee about the referent ([§11](#11-concurrency)).

---

## 9. Resources that are not memory

The GC reclaims memory only. Files, sockets, locks and native buffers use **`IDisposable`**: a `Dispose()` method that releases them, called deterministically by `using`, plus an optional **finalizer** the GC runs at some unspecified time after the object becomes unreachable.

```csharp
// (sketch)
using (var f = File.OpenRead(path)) { Use(f); }     // try { Use(f); } finally { f?.Dispose(); }
using var g = File.OpenRead(path);                   // declaration form: disposed at end of enclosing block
await using var conn = await db.OpenAsync();        // IAsyncDisposable: DisposeAsync awaited
```

| Situation | What happens |
| --- | --- |
| Exception in the middle | `finally` runs `Dispose` during unwinding |
| `Environment.FailFast`, stack overflow | Process dies; no `finally`, no `Dispose` |
| Caller forgets `using` | Nothing at compile time (CA2000 is opt-in); the resource stays open until a finalizer runs, if there is one |
| Use after `Dispose` | Type-specific; BCL types throw `ObjectDisposedException` |
| `Dispose` twice | Should be a no-op: "a `Dispose` method should be idempotent" |
| Disposing a field you don't own | Nothing stops it; ownership is a doc convention ("If your class has an IDisposable field or property but doesn't own it, then the class doesn't need to implement IDisposable") |

The **dispose pattern** for a type that directly owns a native handle, as the docs recommend it: wrap the handle in a `SafeHandle` (which has its own finalizer and guarantees `ReleaseHandle` runs once), and call `GC.SuppressFinalize(this)` from `Dispose` so the finalizer doesn't also run. **(sketch, following [implementing Dispose](https://learn.microsoft.com/dotnet/standard/garbage-collection/implementing-dispose))**

```csharp
sealed class Native : IDisposable
{
    private readonly SafeFileHandle _h;            // finalizable, ref-counted handle wrapper
    private bool _disposed;
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _h.Dispose();                              // ReleaseHandle exactly once
        GC.SuppressFinalize(this);                 // no-op here (no finalizer), shown for the pattern
    }
}
```

Finalizers are a hazard, not a safety net. **(real, [unsafe best practices §7](https://learn.microsoft.com/dotnet/standard/unsafe-code/best-practices))**

```csharp
public class MyClassWithBadCode
{
    public IntPtr _handle;
    public void DoWork() => DoSomeWork(_handle); // A use-after-free bug!
    ~MyClassWithBadCode() => DestroyHandle(_handle);
}
```

"`DestroyHandle` might be called before `DoWork` completes or even before it begins", because the JIT may treat `this` as dead after its last use, and the GC may then finalize it while `DoSomeWork` still uses the raw handle. The fix is `GC.KeepAlive(this)` or `SafeHandle`.

**F#** has `use` (the same as `using var`), `use!` in computation expressions, and the `using` function. **(real, F# [use](https://learn.microsoft.com/dotnet/fsharp/language-reference/resource-management-the-use-keyword))**: "the compiler inserts a null check on the value, so that if the value is `null`, the call to `Dispose` is not attempted." Multiple `use`s are disposed in reverse order.

`ref struct` types can be disposed by shape (a public `Dispose()` method) since C# 8, and implement `IDisposable` since C# 13, but nothing forces a `ref struct` to be disposed either.

---

## 10. Effects, continuations and async

.NET has no effect handlers and no first-class continuations ([effects](./effects.md)). The memory questions are about the objects that hold suspended computations.

### 10.1 `async` state machines

The C# compiler rewrites an `async` method into a **state machine**: a struct whose fields are the locals that live across an `await`. If the method completes without suspending, the struct never leaves the stack and a completed `Task` is reused. On the first real suspension, the struct is moved into one heap object that is both the returned `Task` and the state machine's home. **(real, [How async/await really works](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/))**: "if the method ever suspends, it allocates that single `Task`-derived type which stores all other required state ... if the method never suspends, there's no additional allocation incurred."

The same post measured 1000 calls each suspending 1000 times: on .NET Framework "more than 5 million allocations totaling ~145MB", on .NET Core "only ~1000 allocations totaling only ~109KB" (one run, one benchmark; a demonstration, not a general figure).

| Variant | Allocation when it suspends |
| --- | --- |
| `Task<T>` | One box-and-task object |
| `ValueTask<T>` | None if it completes synchronously; the same box otherwise. Rule: await once only |
| `[AsyncMethodBuilder(typeof(PoolingAsyncValueTaskMethodBuilder<>))]` | Box rented from a per-thread/per-core cache: "(amortized) zero allocation" |
| Runtime async (.NET 11) | The runtime, not the compiler, suspends the method; "continuation objects are cached and reused"; the .NET 11 runtime libraries are compiled this way. Opt in with `<Features>runtime-async=on</Features>` ([runtime async](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/runtime-async)) |

Stack-only values and suspension don't mix: a `ref struct` or `ref` local may not be live across an `await` or `yield`. **(real, Roslyn messages)** CS4007 "Instance of type '{0}' cannot be preserved across 'await' or 'yield' boundary."; CS4012 "Parameters of type '{0}' cannot be declared in async methods or async lambda expressions."; CS1988 "Async methods cannot have ref, in or out parameters". C# 13 relaxed this to "not in the same block as an `await`". The standard workaround is to split a method into an async outer part using `Memory<T>` and a synchronous inner part using `Span<T>`.

### 10.2 Iterators and LINQ

`yield return` methods compile to a state machine *class*: one heap allocation per call to the iterator (reused as the first enumerator, general knowledge). LINQ operators chain such objects plus delegates. Each `foreach` over an `IEnumerable<T>` interface may box a struct enumerator; `foreach` over a concrete `List<T>` uses its struct enumerator directly. (Specific per-operator allocation counts vary by .NET version and were not verified.)

### 10.3 Multi-shot continuations

C# has none: a `Task` completes once; `await` resumes once. F# computation expressions built from closures (`Bind(m, f)` calling `f`) *can* call the continuation several times, because `f` is an ordinary heap closure; this is how list/nondeterminism builders work (**sketch**, general knowledge). The GC makes that memory-safe: every resumption shares the captured environment, which is exactly the aliasing hazard multi-shot effects have in non-GC languages, handled here by never freeing. F#'s `task { }` compiles to **resumable state machines** (F# 6, RFC FS-1087), which are one-shot, and cannot tail-call: **(real, F# [task expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/task-expressions))** "recursive functions and methods implemented using task expressions may create unbounded chains of tasks, and these may use unbounded stack or heap." F# `async { }` is continuation-based and supports tail calls ([effects §5](./effects.md#5-f-async-task-and-result)).

### 10.4 Cancellation

Cancellation is cooperative (`CancellationToken`); an abandoned operation may keep using a buffer after the caller stops waiting. Memory rule #4: "The caller must not release or reuse the buffer until the operation's task reaches a terminal state", which matters only for pooled buffers, since the GC keeps ordinary ones alive.

---

## 11. Concurrency

Threads share one heap; any reference can be passed to any thread. There is **no data-race freedom**: no `Send`/`Sync`, no isolation, no ownership. The memory model (since ECMA-335 is too weak to program against, the runtime documents its own) gives these guarantees. **(real, [.NET memory model](https://github.com/dotnet/runtime/blob/main/docs/design/specs/Memory-model.md))**

| Guarantee | Detail |
| --- | --- |
| Atomicity | Aligned primitives up to pointer size and object references are read/written atomically. Larger structs are not: they can tear |
| Ordering | Ordinary accesses reorder freely within single-thread consistency; `Volatile.Read` is acquire, `Volatile.Write` release; `Interlocked.*` and `lock` are full fences / acquire-release |
| Publication | "Object assignment to a location potentially accessible by other threads is a release with respect to accesses to the instance's fields": a freshly constructed object is safely published by a plain store |
| No invented reads | "Reads cannot be introduced", so a local copy of a shared reference can't later re-read as `null` |
| C# `volatile` | Only tells the compiler to emit `volatile.`-prefixed accesses |
| Locals of another thread | "There is no type-safe mechanism for accessing locations on one thread's stack from another thread" |

```csharp
// (real, memory-model spec) a flag must be read with Volatile, or the loop may never see it
static bool flag;
Task.Run(() => flag = true);
while (!Volatile.Read(ref flag)) { }
```

The `ref struct` rules give one real concurrency property: spans can't be shared across threads because they can't be stored in the heap or captured. Everything else (concurrent collections, `ImmutableArray<T>`, `Channel<T>`, the C# 13 `System.Threading.Lock` type) is library discipline.

There is no atomic reference counting to pay for: sharing a reference across threads costs nothing beyond the write barrier. The GC's own cost of concurrency is suspension (all managed threads stop for foreground collections).

---

## 12. Escape hatches

| Hatch | What it allows | Marked by |
| --- | --- | --- |
| Pointers `T*`, `&`, `*p`, `p->f`, `p[i]` | Raw memory, no bounds or lifetime checks | `unsafe` (original model) |
| `fixed` | Pin a moveable object for a block, get a pointer | `unsafe` (original); none for the pin itself in the C# 15 preview |
| `stackalloc` to pointer | Uninitialised stack buffer | `unsafe` (original) |
| Function pointers `delegate* unmanaged[Cdecl]<int, int>` | `calli` without a delegate object | `unsafe` |
| `NativeMemory.Alloc/Free`, `Marshal.AllocHGlobal` | Manual heap | Nothing in the original model |
| `Unsafe.As`, `Unsafe.Add`, `Unsafe.AsRef`, `Unsafe.AsPointer` | Reinterpret, offset or forge managed refs | **Nothing**: callable from "safe" code today |
| `MemoryMarshal.CreateSpan`, `.Cast`, `.GetReference`; `CollectionsMarshal.AsSpan(list)` | Spans with unchecked lifetime or over a `List`'s internal array | **Nothing** |
| `[SkipLocalsInit]`, `GC.AllocateUninitializedArray`, `ArrayPool.Rent` | Uninitialised memory | Attribute only / nothing |
| P/Invoke `[LibraryImport]`, `extern` | Native code | Nothing (original); `safe`/`unsafe` required (C# 15 preview) |
| `unsafe` context | Also downgrades ref-safety errors to warnings | `unsafe` |

The `Unsafe` class is the gap the C# 15 work targets. **(real, [caller-unsafe design](https://github.com/dotnet/designs/blob/main/accepted/2025/memory-safety/caller-unsafe.md))**: "almost all methods in the System.RuntimeServices.CompilerServices.Unsafe class have the same safety issues as pointers, but do not require an `unsafe` block."

### 12.1 The C# 15 memory-safety preview (.NET 11)

Shipped as a preview in the .NET 11 SDK (needs `<LangVersion>preview</LangVersion>` and the `updated-memory-safety-rules` feature). It redefines `unsafe` from "uses pointer types" to "accesses memory the runtime doesn't manage", and makes `unsafe` on a member an obligation that propagates to callers (*requires-unsafe*) until a *safe boundary* discharges it. **(real, [unsafe code](https://learn.microsoft.com/dotnet/csharp/language-reference/unsafe-code))**

```csharp
// Preview
public static int SumBytes(byte[] source)
{
    ArgumentNullException.ThrowIfNull(source);

    fixed (byte* first = source)          // pinning and pointer creation: no longer unsafe
    {
        unsafe                            // only the dereferences are
        {
            // SAFETY: the null check and source.Length bound every read to the pinned array.
            int total = 0;
            for (int i = 0; i < source.Length; i++)
            {
                total += first[i];
            }

            return total;
        }
    }
}
```

| Operation | Original model | Updated model |
| --- | --- | --- |
| Declare a pointer, `&`, `fixed`, `stackalloc` to pointer, `sizeof` | `unsafe` | Safe |
| `*p`, `p->m`, `p[i]`, function-pointer call, fixed-buffer element | `unsafe` | `unsafe` |
| Call a member marked `unsafe` | No requirement | `unsafe` (CS9362 "'{0}' must be used in an unsafe context because it is marked as 'unsafe'") |
| `extern` member | No requirement | Must say `safe` or `unsafe` (CS9389) |
| Field in an explicit-layout type | No requirement | Must say `safe` or `unsafe` |

`/// <safety>` doc blocks state a requires-unsafe member's contract; `// SAFETY:` comments justify each `unsafe` block. Annotating the BCL (`Unsafe.AsRef(void*)` is the proposal's own example of a requires-unsafe member) is the multi-release part; the proposal warns "large parts of reflection may need to be marked `unsafe`". What this does *not* add: any check that a `// SAFETY:` claim is true. It is an audit-tracking effect, like Rust's `unsafe fn`, with no verifier behind it.

### 12.2 Pooling and custom allocators

There are no allocator parameters in .NET: `new` always goes to the GC heap. Custom allocation means pools (`ArrayPool<T>.Shared`, `MemoryPool<T>`, `ObjectPool<T>`), slabs of structs indexed by `int`, or native memory. Pools reintroduce manual memory bugs in safe code. **(real, [ArrayPool.Return](https://learn.microsoft.com/dotnet/api/system.buffers.arraypool-1.return))**: "Returning the same array reference twice or continuing to use the array reference after it has been returned is a high-severity security issue. These actions can lead to double-free and use-after-free vulnerabilities." The unsafe-code guide even advises against the obvious `try/finally`: "It's better to abandon the buffer rather than risk a use-after-free bug due to an unexpected early `Return`."

### 12.3 Interop

P/Invoke passes blittable arrays and spans by pinning them for the call; anything native code keeps longer must be pinned with `GCHandle` or allocated natively. Delegates passed as callbacks must be kept alive by hand (`Marshal.GetFunctionPointerForDelegate` "Bug! The delegate might be collected", unsafe best practices §7).

---

## 13. What can still go wrong

| Failure | Possible? | Ruled out / caused by |
| --- | --- | --- |
| Use-after-free of a heap object | No, in code without `unsafe`/`Unsafe.*`/`MemoryMarshal.*` | GC |
| Dangling `ref` / span into a dead frame | No, unless an `unsafe` context downgraded the check | Ref-safety rules |
| Logical use-after-free (pooled buffer, disposed object) | **Yes**, silently for pools | Convention only |
| Double free | Pools: yes ("double-free ... vulnerabilities"). `Dispose`: tolerated if idempotent | Convention |
| Leaks | Yes: reachable-but-unused objects (events, statics, caches), undisposed handles until finalization | Programmer; finalizers as backstop |
| Out of memory | Yes: `OutOfMemoryException`; also from address-space fragmentation and `GCHeapHardLimit` in containers | Nothing static |
| Stack overflow | Yes; **uncatchable**, terminates the process. Deep recursion, large `stackalloc` ("If you allocate too much memory on the stack, a StackOverflowException is thrown"), F# `task` recursion | Nothing static; F# `[<TailCall>]` warns on non-tail recursion |
| GC pauses | Yes; foreground GCs suspend all managed threads; no documented bound | Tuning, latency modes, no-GC regions, fewer allocations |
| Fragmentation | Yes: pinned objects in the SOH; LOH (swept, not compacted); `SustainedLowLatency` ("Because it does not compact the managed heap, higher fragmentation is possible") | POH, DATAS's compacting GCs |
| Early finalization | Yes: `this` may be collected while a method still uses a raw handle taken from it | `SafeHandle`, `GC.KeepAlive` |
| Data races, torn structs | Yes; structs wider than a pointer tear | Nothing static |
| Null dereference | Yes; warnings only | Nullable analysis (advisory) |
| Uninitialised memory | Only via `[SkipLocalsInit]`, `stackalloc` contents ("The content of the newly allocated memory is undefined"), `AllocateUninitializedArray`, pooled arrays (stale contents) | Zeroing by default for `new` |
| Heap corruption | Only from `unsafe`/`Unsafe.*`/interop bugs, which "can remain hidden for a long time and only manifest after an unrelated code change or runtime update" (unsafe best practices) | Audits; C# 15 tracking |

---

## 14. Proofs and erasure

n/a. Neither C# nor F# has a prover, ghost code or erased proof terms in the memory model. The nearest things are: nullable annotations (erased to attributes, advisory), `scoped`/`[UnscopedRef]` (erased to `ScopedRefAttribute` metadata, enforced by every consuming compiler), and C# 15's `/// <safety>` contracts (checked by nobody). Verified languages that compile *to* .NET (Dafny has a C# backend; F* still extracts to F# with `--codegen FSharp`, though its F# support library was removed: [F* memory](../fstar/memory.md#15-other-targets)) inherit the GC and prove nothing about it.

---

## 15. Other targets

| Target | Memory model there |
| --- | --- |
| Native AOT | Same GC, same rules; compiled ahead of time with "a stripped-down version of the coreclr runtime" ([Native AOT](https://learn.microsoft.com/dotnet/core/deploying/native-aot/)). Trimming removes unreferenced code, not the GC. Every struct generic instantiation is pre-generated |
| WebAssembly (Blazor, `wasm` workloads) | A .NET runtime (Mono or, newer, CoreCLR) compiled to Wasm, with its own GC inside Wasm linear memory, not the browser's GC (general knowledge; the .NET 11 notes confirm CoreCLR-on-Wasm work and span marshalling across the JS boundary) |
| JavaScript | No official C# → JS compiler. F# → JS via Fable uses the JS GC; byref/`Span` low-level features are not expected to carry over (**unverified**) |
| iOS / Android | Native AOT or Mono AOT; same GC model |

---

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Allocation is a pointer bump, "almost as fast as allocating memory from the stack" | GC fundamentals | Qualitative, from the vendor |
| Clearing a 16 MB LOH object costs ~16 ms on 2 GHz (2 cycles/byte assumption) | LOH page | Back-of-envelope, not a measurement |
| DATAS: TechEmpower JSON/Fortunes on 48 cores, "Maximum throughput ... 2-3% reduction, but with a working set improvement of over 80%" | [DATAS](https://learn.microsoft.com/dotnet/standard/garbage-collection/datas) | Vendor benchmark, one suite |
| Arm64 write barrier in .NET 10: "GC pause improvements from 8% to over 20% with the new GC defaults" | .NET 10 runtime notes | Vendor, no methodology given |
| Async: ~5M allocations / ~145 MB (.NET Framework) vs ~1000 / ~109 KB (.NET Core) for 1000×1000 suspensions | How async/await really works | One microbenchmark by the implementer |
| .NET 10 escape analysis removes the array and `Func` heap allocations in the shown example (assembly listings) | .NET 10 runtime notes | Real codegen for that example; coverage in general unknown |
| Satori, an experimental low-pause GC fork: author reports roughly 0.5 ms gen 0, ~1 ms gen 1, ~2 ms gen 2 pauses; third-party posts report 50× better median pauses at 15–20% lower allocation throughput, and other users report 40–200 ms tails | Search summaries of [dotnet/runtime#96213](https://github.com/dotnet/runtime/issues/96213), [Satori](https://github.com/VSadov/Satori), [Applied Algorithms blog](https://blog.applied-algorithms.tech/a-sub-millisecond-gc-for-net) | **Low**: not read in full, not a shipped runtime |

No primary source read for this page gives typical or worst-case pause times for the shipped collectors.

---

## 17. What it costs the programmer

**Most code costs nothing.** Allocate with `new`, share references freely, let the GC clean up. The cost appears when code must not allocate, must not pause, or holds non-memory resources.

**The no-GC subset is a different dialect.** Spans can't be fields of classes, can't be captured, can't cross `await`, can't be generic arguments without `allows ref struct`. **(sketch, expected diagnostics)**

```csharp
class Parser { Span<byte> _buf; }            // CS8345: Field or auto-implemented property cannot be of type
                                             //   'Span<byte>' unless it is an instance member of a ref struct.
async Task F() { Span<byte> s = stackalloc byte[8]; await G(); s[0] = 1; }
                                             // CS4007: Instance of type 'System.Span<byte>' cannot be
                                             //   preserved across 'await' or 'yield' boundary.
Span<int> s = stackalloc int[4];
Func<int> f = () => s[0];                    // CS4013: Instance of type 'System.Span<int>' cannot be used
                                             //   inside a nested function, query expression, iterator block or async method
List<Span<int>> list;                        // CS0306: The type 'Span<int>' may not be used as a type argument
object o = s;                                // CS0029: Cannot implicitly convert type 'System.Span<int>' to 'object'
```

**Lifetime errors are about contexts, not names.** CS8350 ("This combination of arguments ... may expose variables referenced by parameter ... outside of their declaration scope") is the "method arguments must match" rule, which the spec itself calls "a common source of confusion for developers"; the fix is usually `scoped` on a parameter the method doesn't capture. Signatures become part of the contract: adding `scoped` to an override is allowed, removing it is a mismatch error.

**Struct copies are silent.** A large struct passed by value, or a non-`readonly` member called through an `in` parameter, copies; the only feedback is a profiler. Choosing `struct` vs `class` changes semantics (copy vs share) as well as performance.

**Ownership lives in prose.** `IMemoryOwner<T>` has ten rules; `ArrayPool` has "return once, never use after"; `ValueTask` has "await once". Breaking them compiles cleanly.

**F# adds its own walls.** `byref`-like structs "cannot be used as a generic parameter", so `x |> f` with a span fails because `|>` is generic; a captured `let mutable` silently becomes a heap `ref` cell; `task { }` recursion grows the heap where `async { }` tail-calls.

**What is easy:** cyclic graphs, closures that outlive their scope, sharing immutable data between threads, async code that holds big buffers in `Memory<T>`. **What is awkward:** zero-allocation async (needs `ValueTask`, pooling builders, or runtime async), containers of spans (impossible without `unsafe`), two-input lifetime relations (impossible), guaranteed no-pause sections (budget-based no-GC regions only).

---

## 18. Rosetta: six small tasks

### 18.1 In-place map

No notion of "uniquely held": mutate through any reference. A span view makes it bounds-checked and allocation-free. **(sketch)**

```csharp
static void DoubleAll(Span<int> xs) { for (int i = 0; i < xs.Length; i++) xs[i] *= 2; }

int[] arr = [1, 2, 3];
DoubleAll(arr);                                   // implicit int[] -> Span<int>; no allocation
var list = new List<int> { 1, 2, 3 };
DoubleAll(CollectionsMarshal.AsSpan(list));       // the List's backing array; don't Add while the span is alive
```

Memory: zero allocations. Aliases are not tracked: another reference to `arr` sees the doubled values; growing `list` during the span's use would leave the span pointing at the old array (no error, stale writes). F#: `for i in 0 .. a.Length - 1 do a[i] <- a[i] * 2` on an array; F# lists are immutable and can't be updated in place.

### 18.2 Call a closure twice

**(sketch)**

```csharp
static T ApplyTwice<T>(Func<T, T> f, T x) => f(f(x));

var seen = new List<int>();                          // heap value the closure captures
int r = ApplyTwice(x => { seen.Add(x); return x + 1; }, 1);   // r = 3, seen = [1, 2]
```

Memory: one display class (holding `seen`) and one `Func` on the heap; calling twice is always allowed; the GC keeps `seen` alive as long as the delegate is. Rejected variant: capturing a `Span<int>` instead of a `List<int>` is CS4013 ([§17](#17-what-it-costs-the-programmer)). F#: `let applyTwice f x = f (f x)`; the closure is an `FSharpFunc` object; `inline` + `[<InlineIfLambda>]` would remove it.

### 18.3 Tree with parent pointers

**(sketch)**

```csharp
sealed class Node(string name, Node? parent)
{
    public string Name = name;
    public Node? Parent = parent;              // back-pointer: a cycle
    public List<Node> Children = [];
    public Node Add(string n) { var c = new Node(n, this); Children.Add(c); return c; }
}

var root = new Node("root", null);
root.Add("a").Add("a1");
root = null;                                   // "free": drop the last outside reference
```

Memory: every node is a heap object; parent and child pointers form cycles; the whole tree is reclaimed by a later GC once unreachable, with no destructor code and no weak pointers. There is no deterministic "free now". A doubly linked list (`LinkedList<T>`) works the same way.

### 18.4 Open a file, use it, guarantee it is closed

**(sketch)**

```csharp
static int CountLines(string path)
{
    using var reader = new StreamReader(path);    // disposed at the end of the method
    int n = 0;
    while (reader.ReadLine() is not null) n++;    // an IOException here still closes the file
    return n;
}
```

```fsharp
// (sketch) F#
let countLines (path: string) =
    use reader = new System.IO.StreamReader(path)
    let mutable n = 0
    while not (isNull (reader.ReadLine())) do n <- n + 1
    n
```

Memory: the reader and its buffers are heap objects reclaimed by the GC; the OS handle is closed by `Dispose` in the compiler-generated `finally`, on success or exception. If the programmer writes `var reader = new StreamReader(path)` without `using`, it compiles; the handle closes only when `SafeFileHandle`'s finalizer runs after a GC. Using `reader` after the method returned it to someone else and disposed it throws `ObjectDisposedException` at run time.

### 18.5 Share a large immutable value between two concurrent tasks

**(sketch)**

```csharp
ImmutableArray<double> data = LoadHuge();            // one heap array, wrapped; never copied below
var t1 = Task.Run(() => data.Sum());
var t2 = Task.Run(() => data.Max());
await Task.WhenAll(t1, t2);
```

Memory: both lambdas capture the same display class holding one reference to the array; no copy, no reference counting, no synchronization needed for reads. The array lives until both tasks (and their closures) are unreachable. Immutability is a library guarantee: `ImmutableCollectionsMarshal.AsArray(data)` (general knowledge) returns the underlying `double[]`, and nothing in the type system stops a writer. With a plain `double[]`, the same code compiles and any concurrent writer is an unchecked data race.

### 18.6 Use after free / use after move

C# has no "move": passing a value never invalidates the source. What exists:

```csharp
// (sketch) 1. GC: "use after giving away" just works
var list = new List<int> { 1 };
Consume(list);                     // Consume stores it somewhere
list.Add(2);                       // legal: both places share one object; no error ever

// (sketch) 2. Dispose: a run-time check, by convention
var s = File.OpenRead(path);
s.Dispose();
s.ReadByte();                      // ObjectDisposedException at run time

// (sketch) 3. Pool: a silent use-after-free in safe code
byte[] buf = ArrayPool<byte>.Shared.Rent(1024);
ArrayPool<byte>.Shared.Return(buf);
buf[0] = 42;                       // compiles, runs, may corrupt whoever rented it next

// (sketch) 4. Stack memory: rejected at compile time
Span<int> Leak() { Span<int> s = stackalloc int[4]; return s; }   // CS8352 (expected)
Span<int> Leak2() => stackalloc int[4];                           // CS8353 (expected)
ref int Leak3() { int x = 0; return ref x; }                      // CS8168 (expected)
```

| Case | Outcome |
| --- | --- |
| Heap object used after handing it off | Works (shared, GC-managed) |
| Disposed object | Run-time exception, if the type checks |
| Pooled array after `Return` | Undetected; documented as a use-after-free vulnerability |
| Span/ref to a dead frame | Compile-time error (warning inside `unsafe`) |

---

## 19. Takeaways as options

1. **A stack-only kind checked by escape contexts.** C# shows that a two-or-three-level lifetime lattice (block, function, return-only, caller), inferred from declaration form, covers zero-copy slices, stack buffers and ref returns with almost no annotation. Cost: it cannot relate two returnable inputs, cannot nest borrows (`ref` to `ref struct`), and splits every API into sync/span and async/memory halves.
2. **`scoped` as the only lifetime annotation.** One bit per parameter ("may not escape") is learnable and makes most signatures expressible. Cost: the "method arguments must match" rule that remains is the part users find hardest, and widening needs a second annotation (`[UnscopedRef]`).
3. **Make stack-only-ness a mode, not a kind.** `ref struct` is a separate kind of type, so generic code must opt in with `allows ref struct`, and F# can't write such generic code at all. A mode on any type (OxCaml/Ship `local`) avoids the split, at the cost of mode polymorphism in the type system.
4. **Value types with per-instantiation specialisation.** Unboxed structs in arrays and generics give C-like layout under a GC. Cost: code size (Native AOT pre-generates every struct instantiation) and silent copies.
5. **Escape analysis in the backend.** .NET 10's JIT removes some heap allocations invisibly. Cost: performance depends on inlining decisions the programmer cannot see; a language could instead *check* non-escape (as `ref struct` does) and only use analysis as a bonus.
6. **Requires-unsafe propagation with documented contracts.** C# 15's `unsafe` as a caller obligation plus `/// <safety>` and `// SAFETY:` is an audit trail. Cost: nothing verifies the contracts; a language with a prover could make the `<safety>` block a precondition.
7. **Explicit no-GC budgets.** `TryStartNoGCRegion(bytes)` is a run-time promise. An option is a static allocation bound (an effect or a resource type) so the budget is checked, not hoped for.
8. **Ownership by convention is where .NET's memory bugs live.** Pools, `IMemoryOwner<T>`, `ValueTask`, `Dispose`: each is a linear or affine resource expressed only in prose. An option is to give exactly these an affine/linear type while leaving ordinary data GC- or RC-managed.
9. **A documented memory model with safe publication.** The runtime's "object assignment is a release" rule makes publishing freshly built objects safe without fences. Cost: data races on everything else remain legal.
10. **Separate memory from resources.** GC for memory plus `using`/`use` for handles works, but finalizers as a fallback create early-finalization bugs. An option is to make resources must-consume and drop finalizers entirely.

---

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

1. **[effects.md §2.1](./effects.md#21-a-compiler-generated-state-machine-over-taskt)** says "An `async` method with no `await` runs synchronously | Compiler warning CS4014 family". CS4014 is "Because this call is not awaited, execution of the current method continues before the call is completed" (a call that isn't awaited). The "async method lacks 'await'" warning was CS1998, which is commented out (`// WRN_AsyncLacksAwaits = 1998,`) in Roslyn's current `ErrorCode.cs`, so it appears to be retired. Not edited.
2. **[runtime.md §3.1](./runtime.md#31-pass-and-return-by-reference)** gives `ref`/`ref readonly`/`in` parameters a ref safe context of "calling method", copying the Learn table. The C# 11 specification makes it *return-only* (returnable only through `return`, not assignable into another `ref` parameter); diagnostics CS9077/CS9079 enforce the difference. A refinement, not a reversal.
3. **[runtime.md §1](./runtime.md#1-managed-execution)** says CIL "is checked for type safety" before JIT. On modern .NET, IL verification is not performed when code is JIT-compiled (the `Unsafe` class itself is unverifiable IL that runs everywhere), and the Learn page on managed execution describes the .NET Framework security model. **Unverified** against runtime source; flagged as likely inaccurate.
4. **[runtime.md §2](./runtime.md#2-garbage-collection)** lists generations and the LOH but not the pinned object heap (.NET 5), regions (.NET 7), or DATAS (default since .NET 9). An omission rather than an error; the details are in [§3.1](#31-the-collector)–[§3.2](#32-flavours-and-pause-behaviour) here.

---

## Sources

Read on 2026-12-20. Microsoft Learn pages were read from the `dotnet/docs` repository (`main`) as raw Markdown; `:::code` snippet includes were not fetched.

- GC: [Fundamentals](https://learn.microsoft.com/dotnet/standard/garbage-collection/fundamentals) (generations, roots, suspension, LOH threshold), [workstation vs server](https://learn.microsoft.com/dotnet/standard/garbage-collection/workstation-server-gc), [background GC](https://learn.microsoft.com/dotnet/standard/garbage-collection/background-gc) (foreground suspension), [latency modes](https://learn.microsoft.com/dotnet/standard/garbage-collection/latency), [LOH](https://learn.microsoft.com/dotnet/standard/garbage-collection/large-object-heap) (sweep, clearing cost, index-based nodes), [DATAS](https://learn.microsoft.com/dotnet/standard/garbage-collection/datas) (benchmark), [GC runtime config](https://learn.microsoft.com/dotnet/core/runtime-config/garbage-collector) (regions, hard limits, DATAS parameters), [induced collections](https://learn.microsoft.com/dotnet/standard/garbage-collection/induced), [notifications](https://learn.microsoft.com/dotnet/standard/garbage-collection/notifications) (skimmed)
- GC APIs: [GC.TryStartNoGCRegion](https://learn.microsoft.com/dotnet/api/system.gc.trystartnogcregion), [GC.AllocateArray](https://learn.microsoft.com/dotnet/api/system.gc.allocatearray), [ArrayPool.Return](https://learn.microsoft.com/dotnet/api/system.buffers.arraypool-1.return), [ValueTask\<TResult\>](https://learn.microsoft.com/dotnet/api/system.threading.tasks.valuetask-1)
- [Internals of the POH](https://devblogs.microsoft.com/dotnet/internals-of-the-poh/) (.NET Blog, 2021): why the POH exists, gen 2, never compacted
- Resources: [implementing Dispose](https://learn.microsoft.com/dotnet/standard/garbage-collection/implementing-dispose), [implementing DisposeAsync](https://learn.microsoft.com/dotnet/standard/garbage-collection/implementing-disposeasync) (skimmed), [cleaning up unmanaged resources](https://learn.microsoft.com/dotnet/standard/garbage-collection/unmanaged), [using objects that implement IDisposable](https://learn.microsoft.com/dotnet/standard/garbage-collection/using-objects), [using statement](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/using)
- Ref safety: [Reduce memory allocations (ref safety)](https://learn.microsoft.com/dotnet/csharp/advanced-topics/performance/), [ref struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/ref-struct), [ref-safety errors](https://learn.microsoft.com/dotnet/csharp/language-reference/compiler-messages/ref-safety-errors), [method parameters](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/method-parameters), [struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/struct), [stackalloc](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/stackalloc), [fixed](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/fixed), [boxing](https://learn.microsoft.com/dotnet/csharp/programming-guide/types/boxing-and-unboxing)
- C# language design (`dotnet/csharplang`): [span-safety (C# 7.2)](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-7.2/span-safety.md) (why spans are stack-only, tearing), [low-level struct improvements (C# 11)](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/low-level-struct-improvements.md) (ref fields, `scoped`, return-only, method arguments must match, `[UnscopedRef]`, advanced lifetimes), [ref struct interfaces (C# 13)](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-13.0/ref-struct-interfaces.md) (`allows ref struct`), [ref/unsafe in iterators and async (C# 13)](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-13.0/ref-unsafe-in-iterators-async.md) (skimmed), [expand-ref](https://github.com/dotnet/csharplang/blob/main/proposals/expand-ref.md) (unshipped, intro only), [unsafe evolution](https://github.com/dotnet/csharplang/blob/main/proposals/unsafe-evolution.md) (C# 15 preview)
- [Caller-unsafe design](https://github.com/dotnet/designs/blob/main/accepted/2025/memory-safety/caller-unsafe.md) (`dotnet/designs`): `Unsafe`/`Marshal` need no `unsafe` today; `unsafe` disables lifetime checks
- Roslyn (`dotnet/roslyn`, `main`): `src/Compilers/CSharp/Portable/CSharpResources.resx` and `Errors/ErrorCode.cs`, for every CS message template quoted
- Unsafe code: [unsafe code, pointers, function pointers](https://learn.microsoft.com/dotnet/csharp/language-reference/unsafe-code) (both models), [unsafe code best practices](https://learn.microsoft.com/dotnet/standard/unsafe-code/best-practices) (sections 1, 7, 8, 9, 19, 20 read in full; others by heading), [what's new in C# 15](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-15), [C# 14](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-14) and [C# 13](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-13) (feature lists)
- Spans and buffers: [memory and spans](https://learn.microsoft.com/dotnet/standard/memory-and-spans/), [Memory\<T\> and Span\<T\> usage guidelines](https://learn.microsoft.com/dotnet/standard/memory-and-spans/memory-t-usage-guidelines) (all ten rules)
- JIT and runtime: [.NET 9 runtime](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-9/runtime) (box stack allocation, DATAS default), [.NET 10 runtime](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-10/runtime) (escape analysis, Arm64 write barrier), [.NET 11 runtime](https://learn.microsoft.com/dotnet/core/whats-new/dotnet-11/runtime) (runtime async, Wasm), [runtime async](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/runtime-async), [Native AOT](https://learn.microsoft.com/dotnet/core/deploying/native-aot/)
- Async: [How async/await really works](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/) (.NET Blog: state machine boxing, pooling builder, allocation measurements), [async return types](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/async-return-types)
- Closures: [lambda expressions](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/lambda-expressions) (capture, static lambdas), [local functions](https://learn.microsoft.com/dotnet/csharp/fundamentals/building-software/local-functions)
- Threads: [.NET memory model](https://github.com/dotnet/runtime/blob/main/docs/design/specs/Memory-model.md) (`dotnet/runtime`, read in full), [volatile](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/volatile), [managed threading best practices](https://learn.microsoft.com/dotnet/standard/threading/managed-threading-best-practices) (skimmed), [lock](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/lock)
- F#: [byrefs](https://learn.microsoft.com/dotnet/fsharp/language-reference/byrefs), [structs](https://learn.microsoft.com/dotnet/fsharp/language-reference/structs), [use](https://learn.microsoft.com/dotnet/fsharp/language-reference/resource-management-the-use-keyword), [task expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/task-expressions), [computation expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/computation-expressions) (resumable code, tail operations), [values](https://learn.microsoft.com/dotnet/fsharp/language-reference/values/) (mutable capture), [inline functions](https://learn.microsoft.com/dotnet/fsharp/language-reference/functions/inline-functions) (`InlineIfLambda`), [recursive functions](https://learn.microsoft.com/dotnet/fsharp/language-reference/functions/recursive-functions-the-rec-keyword) (`[<TailCall>]`), [tuples](https://learn.microsoft.com/dotnet/fsharp/language-reference/tuples), [discriminated unions](https://learn.microsoft.com/dotnet/fsharp/language-reference/discriminated-unions), [compiler options](https://learn.microsoft.com/dotnet/fsharp/language-reference/compiler-options) (`--tailcalls`)
- Satori (low trust, search summaries only): [dotnet/runtime#96213](https://github.com/dotnet/runtime/issues/96213), [VSadov/Satori](https://github.com/VSadov/Satori), [Applied Algorithms: A sub-millisecond GC for .NET](https://blog.applied-algorithms.tech/a-sub-millisecond-gc-for-net)

Not verified: every **(sketch)** block and the CS-code pairings shown on sketch lines; that reference-type generic instantiations share code; that non-capturing lambdas are cached in a static field and that directly-called local functions capture through a struct (both well-known Roslyn behaviour, no longer stated on current docs pages); iterator allocation details and LINQ per-operator costs; `ImmutableCollectionsMarshal` methods; the WebAssembly GC placement and Fable's treatment of byrefs; whether the fundamentals page's ephemeral-segment table still applies under regions; the Satori figures.
