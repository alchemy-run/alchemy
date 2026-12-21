# C# and F#: runtime

C# and F# compile to CIL plus metadata, which the CLR verifies, JIT-compiles per method on first call, and runs under a generational garbage collector. Native AOT compiles the same IL ahead of time to a self-contained binary, at the price of no runtime code generation and mandatory trimming. The runtime's facts shape the languages: reified generics exist because metadata survives, `ref struct` exists because the GC owns the heap, and source generators replaced reflection because AOT can't see it.

Read against [design §12](../../design.md#12-memory-model) and [§14](../../design.md#14-compilation-and-interop) from `dotnet/docs` (`main`) on 2026-12-20. Code is quoted from inline blocks unless marked *(sketch)*.

Related pages: [overview](./overview.md), [metaprogramming §4](./metaprogramming.md#4-runtime-type-reflection) (reflection, trimming annotations), [type system §1](./type-system.md#1-values-struct-class-record), [effects](./effects.md).

---

## 1. Managed execution

| Step | What happens |
| --- | --- |
| Compile | Source → CIL (CPU-independent) + metadata describing every type, member signature and reference, in a PE file |
| Verify | Per the Learn page (which describes the .NET Framework security model), CIL and metadata are checked for type safety before JIT; on modern .NET, IL verification is likely not performed at JIT time (the `Unsafe` class is unverifiable IL that runs everywhere), unverified against runtime source ([memory](./memory.md#corrections-applied-to-other-pages)) |
| JIT | Each method compiled to native code on first call, cached for the process |
| Run | GC, security, interop, debugging services |

Metadata is why reflection is complete ([metaprogramming §4.1](./metaprogramming.md#41-systemreflection-and-reified-generics)): every type, generic instantiation and attribute is described at run time. It is also why C#-only facts (tuple names, nullable annotations, `dynamic`) survive only as attributes.

---

## 2. Garbage collection

| Fact | Detail |
| --- | --- |
| Allocation | Bump a pointer on the managed heap; "almost as fast as allocating memory from the stack" |
| Generations | 0 (new, collected most often), 1 (buffer), 2 (long-lived) |
| Large object heap | Objects ≥ 85,000 bytes (usually arrays); collected with gen 2, usually not compacted; "generation 3" |
| Compaction | Survivors are moved together when enough garbage is found |
| Triggers | Low physical memory, an allocation threshold that adapts, or `GC.Collect` |
| Newer pieces | Pinned object heap (.NET 5), regions (.NET 7), DATAS (default since .NET 9) ([memory](./memory.md#31-the-collector)) |

Objects have identity (`ReferenceEquals`), so two equal records are still two objects. Value types avoid the heap until boxed. Finalizers exist for classes only.

---

## 3. Value types, spans and ref safety

### 3.1 Pass and return by reference

`ref`, `in`, `ref readonly` and `out` pass storage locations; `ref` returns and ref locals alias them. The compiler tracks a *ref safe context* per variable so a reference can't outlive its storage.

```csharp
public ref int CantEscape()
{
    int index = 42;
    return ref index; // Error: index's ref safe context is the body of CantEscape
}
```

| Declaration | Ref safe context |
| --- | --- |
| Non-ref local | Block where declared |
| Non-ref parameter, `out` parameter, non-ref struct field | Current method |
| `ref`/`ref readonly`/`in` parameter, class field, `ref` field of a `ref struct` | Calling method (per Learn; the C# 11 spec makes `ref`/`ref readonly`/`in` parameters *return-only*: returnable through `return`, not assignable into another `ref` parameter, enforced by CS9077/CS9079; [memory](./memory.md#53-the-ref-safety-rules-a-lifetime-checker-without-lifetime-variables)) |

### 3.2 `ref struct`: stack-only types

A `ref struct` can't escape to the heap, so the compiler forbids everything that would put it there.

| Forbidden | Why |
| --- | --- |
| Array element, field of a class or non-ref struct, `static` field | Heap storage |
| Boxing to `object`, `ValueType`, or an implemented interface | Heap storage |
| Capture in a lambda or local function | Closure is a heap object |
| Live across `await` or `yield return` (C# 13 allows it in blocks without one) | State machine is a heap object |
| Generic argument, unless the parameter says `allows ref struct` (C# 13) | Generic code might box it |

`ref` fields (C# 11) make `Span<T>` expressible in C#: a `ref T` plus a length.

```csharp
public readonly ref struct Span<T>
{
    internal readonly ref T _reference;
    private readonly int _length;
    // Omitted for brevity...
}

public Span<int> M()
{
    int length = 3;
    Span<int> numbers = stackalloc int[length];
    for (var i = 0; i < length; i++) numbers[i] = i;
    return numbers; // Error! numbers can't escape this method.
}
```

A `ref struct`'s *safe context* is the intersection of its `ref` fields' ref safe contexts. Since C# 13 a `ref struct` may implement interfaces, but can't be converted to them, and must implement every instance member even when the interface has a default, so a new default member in another assembly is a source break (and a binary break if called).

### 3.3 `Span<T>` vs `Memory<T>`

| Type | Kind | Backed by | Use |
| --- | --- | --- | --- |
| `Span<T>`, `ReadOnlySpan<T>` | `ref struct` | Array, `stackalloc`, native pointer, string | Synchronous code |
| `Memory<T>`, `ReadOnlyMemory<T>` | Ordinary struct | Array, `MemoryManager<T>`, string | Async code, fields |
| `IMemoryOwner<T>`, `MemoryPool<T>` | Interfaces | Pooled buffers | Ownership with `Dispose` |

The usage guidelines are an ownership discipline enforced by convention, ten numbered rules such as "If you have an `IMemoryOwner<T>` reference, you must at some point dispose of it or transfer its ownership (but not both)" and "If your method accepts `Memory<T>` and returns `void`, you must not use the `Memory<T>` instance after your method returns". Spans get compiler-checked lifetimes; `Memory<T>` gets prose.

### 3.4 `unsafe` and the C# 15 memory-safety preview

Classic `unsafe` permits pointers, `fixed`, `stackalloc` to pointers, fixed-size buffers and function pointers (`delegate*`, called with `calli`) inside an `unsafe` context. The .NET 11 preview splits two roles:

- `unsafe` on a member signature makes it *requires-unsafe*: every caller must be in an `unsafe` context, so the audit obligation propagates.
- An inner `unsafe { }` block scopes the operations that touch memory: dereference, `->`, pointer indexing, function-pointer calls.

```csharp
// Preview: requires the updated-memory-safety-rules feature.
public static unsafe int ReadInt32(byte* source)
{
    unsafe { return *(int*)source; }
}
unsafe { int value = ReadInt32(buffer); }   // caller discharges the obligation
```

Declaring pointers, `&`, `fixed`, `sizeof` and `stackalloc`-to-pointer no longer need a context; `unsafe(expr)` works where a block can't appear; a `safe` keyword marks `extern` members and explicit-layout fields that have been audited. It is an effect (`Unsafe`) bolted on as a modifier ([effects §4](./effects.md#4-effects-as-reflection-boundaries)).

---

## 4. Native AOT

`<PublishAot>true</PublishAot>` compiles IL to a self-contained native binary at publish time: faster startup, smaller memory, no JIT, runs where JIT isn't allowed. The docs single out "cloud infrastructure and hyper-scale services".

| Limitation | Consequence |
| --- | --- |
| No dynamic loading (`Assembly.LoadFile`) | Plugins must be known at publish |
| No `System.Reflection.Emit` | Serializers and `RegexOptions.Compiled` need source generators ([metaprogramming §4.4](./metaprogramming.md#44-reflectionemit)) |
| Trimming required | Reflection needs `[DynamicallyAccessedMembers]` contracts ([metaprogramming §4.5](./metaprogramming.md#45-why-reflection-fights-trimming-and-aot)) |
| `System.Linq.Expressions` interpreted | Expression trees still work as data; `Compile()` is slower |
| Generic instantiations over structs pregenerated | Every instantiation is compiled ahead, which can grow the binary; generic virtual methods are harder |
| Single file, self-contained | Larger than framework-dependent deployment |
| Per-RID binaries | A Linux build runs on that version or newer |

`IsAotCompatible` turns on the trim, single-file and AOT analyzers for a library; `VerifyReferenceAotCompatibility` (IL3058) warns about dependencies without the .NET 10 `IsAotCompatible` metadata. The publish step analyzes the whole program and warns per limitation, so AOT-compatibility is a whole-program property checked at build, not a type.

---

## 5. Reflection cost

Reflection is complete but expensive at three levels:

1. **Speed.** `Enum.GetValues`/`GetName` "use reflection, which has performance implications", so the constraints docs cache them in a dictionary built once.
2. **Size.** The trimmer must keep whatever reflection might touch; unknown `Type` values force it to keep everything or warn.
3. **Availability.** Under AOT, emitting code at run time is impossible, and expression trees fall back to an interpreter.

The ecosystem answer is the same each time: move the work to build time with a source generator (System.Text.Json contexts, `[GeneratedRegex]`, configuration binding, ASP.NET's Request Delegate Generator via interceptors). See [metaprogramming §3](./metaprogramming.md#3-compile-time-execution).

---

## 6. F# on the CLR

F# shares everything above. Its additions are compile-time and erased: units of measure leave no trace at run time, statically resolved type parameters are inlined per use, erased type providers compile to operations on a representation type, and `task { }` compiles to resumable state machines. `async { }` is a library over continuations. F# 11.2 (preview) can target runtime async, where the runtime rather than the compiler suspends methods ([effects §5.4](./effects.md#54-runtime-async-preview)).

---

## 7. Design notes for us

### What we take

1. **Compiler-checked lifetimes for borrowed views.** `ref struct` + ref safe contexts give `Span<T>` zero-copy slices with no GC involvement. Our `Array` in-place updates and dataframe slices ([§11.5](../../design.md#115-dataframes-and-other-dsls)) want the same guarantee, expressed as a mode rather than a separate kind of struct ([§12](../../design.md#12-memory-model)).
2. **Requires-unsafe propagation.** C# 15's "the obligation flows to the caller until someone discharges it behind a safe boundary" is exactly how our `extern` trust boundary should behave ([open question 19](../../design.md#open-question-19-trust-boundary)).
3. **AOT as the default target.** .NET's direction (no JIT, no runtime codegen, whole-program analysis) is where our LLVM and Wasm targets start ([§14](../../design.md#14-compilation-and-interop)).
4. **Pregenerated instantiations** as the cost model for static dispatch: specialization per type is fast and grows code.

### What we leave

- **Object identity and a tracing GC as the only heap.** Our values have no identity; the memory model is RC with reuse ([§12](../../design.md#12-memory-model)).
- **Ownership by convention** (`Memory<T>` rules, `IDisposable`).
- **Runtime metadata as the reflection source.** Shipped code shouldn't need it; `comptime` derivation does the work ([§6.4](../../design.md#64-derivation)).
- **AOT compatibility as warnings.** If a construct can't run on a target, it shouldn't type-check for that target.

### Questions for us

1. Should "this value never escapes to the heap" be a mode on any type (Ship/OxCaml locality) rather than C#'s separate `ref struct` kind?
2. Does a requires-`extern` obligation propagate through effect rows automatically, or is it a separate marker like C#'s `unsafe`?
3. How do we bound code growth from per-type specialization under static dispatch ([§7.4](../../design.md#74-dispatch))?

---

## Sources

Read on 2026-12-20 from `dotnet/docs` (`main`). Prose and inline code read in full; `:::code` snippet files not fetched.

- [Managed execution process](https://learn.microsoft.com/dotnet/standard/managed-execution-process)
- [Fundamentals of garbage collection](https://learn.microsoft.com/dotnet/standard/garbage-collection/fundamentals)
- [Native AOT deployment](https://learn.microsoft.com/dotnet/core/deploying/native-aot/) (full page including limitations and platform tables)
- [Reduce memory allocations using new C# features](https://learn.microsoft.com/dotnet/csharp/advanced-topics/performance/) (pass by reference, ref safe context, safe context and ref structs)
- [ref struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/ref-struct), [ref keyword](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/ref), [unsafe code, pointers and function pointers](https://learn.microsoft.com/dotnet/csharp/language-reference/unsafe-code) (both models), [what's new in C# 15](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-15) (memory safety)
- [Memory- and span-related types](https://learn.microsoft.com/dotnet/standard/memory-and-spans/), [Memory\<T> and Span\<T> usage guidelines](https://learn.microsoft.com/dotnet/standard/memory-and-spans/memory-t-usage-guidelines)
- [P/Invoke](https://learn.microsoft.com/dotnet/standard/native-interop/pinvoke) (skimmed)
- [Constraints on type parameters](https://learn.microsoft.com/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters) (enum constraint and reflection cost)
- Trimming and AOT pages are listed on the [metaprogramming page](./metaprogramming.md#sources)

Not verified: the GC page's generation details are summarized, not tested; "finalizers exist for classes only" combines the struct reference page (no finalizers in structs) with general knowledge.
