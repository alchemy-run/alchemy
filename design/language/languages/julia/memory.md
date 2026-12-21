# Julia: memory model

Julia manages memory with a **tracing garbage collector**: non-moving, generational, mark-sweep, with parallel marking and optional concurrent sweeping. Its distinctive half is **layout**: an immutable struct whose fields are all plain bits (`isbits`) is stored *inline* (in registers, on the stack, or packed inside arrays and other structs) and is never a separate heap object, so numeric code over `Vector{Float64}`, `Vector{Point{Float64}}` or `SVector{3,Float64}` can run with no allocation at all. Everything mutable, abstractly typed or containing pointers is a heap object the GC owns. There is no ownership, no borrow checking and no reference counting; aliasing is unrestricted, data races are undefined behaviour, and the daily discipline is measuring allocations. Back to [overview](overview.md); the compiler pipeline is on [runtime](runtime.md#1-pipeline-and-irs).

Version read: the source tree at `master` (1.15-DEV, 2026-12-20) and release notes through 1.14; current stable is 1.13.5. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | Tracing GC (non-moving, generational with sticky mark bits, parallel mark, optional concurrent sweep); pool allocator for small objects, mimalloc or `malloc` for large ones |
| Decided when | Layout (inline vs boxed): compile time, per concrete type. Whether an allocation happens: compile time, per specialization (escape analysis, inference). Freeing: run time |
| Tracing GC? | Yes. Cycles collected |
| Reference counting? | No |
| Programmer annotations | None required. Optional: `struct` vs `mutable struct`, concrete field types, `@views`, pre-allocated outputs with `!` functions, `GC.@preserve` around raw pointers, `finalizer` |
| What goes wrong at run time | Pauses; unexpected allocations from type instability or captured variables; leaks through globals; use-after-free only in `unsafe_*` code; data races (undefined behaviour, can segfault); `OutOfMemoryError`; `StackOverflowError` (catchable) |

---

## 1. The model in one example

**(sketch)**, annotated with where each value lives.

```julia
struct Point                         # immutable, fields are bits → isbits: 16 bytes, stored inline
    x::Float64
    y::Float64
end

mutable struct Particle              # mutable → always a heap object with identity
    pos::Point                       # Point stored inline inside the Particle object
    tag::String                      # pointer to a separate heap String
end

function step!(ps::Vector{Particle}, dx)   # ps: pointer to an Array → Memory buffer of pointers
    for p in ps                            # p: a pointer held in a register (a GC root while live)
        p.pos = Point(p.pos.x + dx, p.pos.y)   # new Point built in registers; stored inline: no allocation
    end                                        # the store into p is a pointer-free field: no write barrier needed
end

pts = [Point(i, 0) for i in 1:10^6]   # one Memory{Point} of 16 MB, points packed contiguously
ps  = [Particle(p, "a") for p in pts] # 10^6 heap Particles + one buffer of pointers; "a" literal shared
step!(ps, 1.0)                        # zero allocations if inference knows dx's type
ps = nothing                          # nothing frees now; the next collection that marks from the
                                      # roots no longer reaches the Particles and sweeps them
```

`@time step!(ps, 1.0)` reports allocations; if `dx` were captured from an untyped global, every iteration would allocate a boxed `Float64`.

## 2. Where values live

### Inline (`isbits`) vs heap objects

A type is **`isbits`** if it is immutable and contains only other `isbits` types (no pointers). Its values have no header and no identity: they are copied, kept in registers, stored inline in arrays and struct fields, and can be passed to C by value. Everything else is a heap object behind a pointer, with a header word holding its type and GC bits. The devdocs: "A value may be stored 'unboxed' in many circumstances (just the data, without the metadata, and possibly not even stored but just kept in registers), so it is unsafe to assume that the address of a box is a unique identifier." **Boxing** (allocating a heap object for a value so it can be held where its type is not known statically) happens when inference loses the concrete type.

| Value | Representation |
| --- | --- |
| `Int`, `Float64`, `Bool`, `Char`, `Ptr` | Raw bits; boxed only in `Any`-typed positions |
| `struct Point; x::Float64; y::Float64; end` | 16 bytes inline |
| `struct S; s::String; end` (immutable with a pointer field) | Inline in structs and arrays as a pointer-containing value (stored inline since 1.5-era changes; *unverified exact version*), but not `isbits` |
| `mutable struct` | Always a heap object; fields inline inside it |
| `Union{Int, Nothing}` field or element | Inline bytes plus a **type tag byte** ("isbits Union" layout) |
| `Vector{Float64}` | An `Array` object (size + `MemoryRef`) pointing at a `Memory{Float64}` buffer of packed doubles |
| `Vector{Any}`, `Vector{Real}` | Buffer of pointers to individually boxed values |
| Closure | A struct of its captured variables ([§7](#7-closures)) |

The isbits-union layout, from the devdocs: "allocating an extra 'type tag byte' (`UInt8`), whose value signals the type of the actual value stored inline … a value of `0x00` signals that the `nothing` value will be returned for this field." For arrays, "an extra 'type tag memory' of bytes, one byte per element" follows the data. That is how `Vector{Union{Float64, Missing}}` stays dense ([arrays-and-dataframes](arrays-and-dataframes.md#7-tablesjl-and-dataframesjl)).

### Layout control

Field order is declaration order with C alignment, so an `isbits` struct matches the C struct with the same fields; `primitive type Int24 24 end` declares raw bit types (1.14: sizes round up to alignment, matching C23 `_BitInt`). There is no packing pragma, no explicit stack allocation and no union layout control beyond isbits unions.

### Arrays and `Memory`

Since 1.11, `Memory{T}` is the fixed-size buffer primitive and `Array{T,N}` is a mutable struct holding a `MemoryRef{T}` plus the dimensions ([arrays-and-dataframes](arrays-and-dataframes.md#1-the-array-model)). `AtomicMemory{T}` gives per-element atomics. Arrays are column-major. `Vector{T}(undef, n)` of an isbits type contains "arbitrary bit patterns" that bypass inner constructors (manual: Arrays).

### Stack

There is no user-visible stack allocation. The manual's devdoc on LLVM passes: "Julia does not have the concept of a program stack as a place to allocate mutable objects." The optimizer moves allocations to the stack when it proves they do not escape (§3).

## 3. Who frees, and when

### Allocation

Small objects ("currently ≤ 2032 bytes") come from a **per-thread pool allocator** with size classes in 16 KB pages; larger objects and big `Memory` buffers come from mimalloc on Linux and Windows and `malloc` elsewhere (manual: Memory management; devdocs: GC). Allocation increments counters that decide when to collect.

### Collection

**Mark-sweep** (find everything reachable from roots, free the rest), **non-moving** (objects never change address, so pointers handed to C stay valid while the object is rooted), **generational with sticky bits**: "the lowest two bits of an object's header store a mark bit, set when an object is marked, and an age bit, set when the object is promoted … When objects reach the oldest generation, their mark-bits aren't reset during a quick sweep, so these objects aren't traced during a subsequent mark phase." Young collections trace only young objects plus a **remembered set** fed by a **write barrier** (a few instructions the compiler emits on every pointer store into a heap object, recording old→young references). **(real, devdocs: GC)**

> When the mutator is running, a write barrier intercepts field writes and pushes an object's address into a per-thread remembered set if the reference crosses generations. … The barrier is issued *before* the store, so that a collector needing the displaced reference can still read it.

**Parallel and partly concurrent.** Marking runs on `--gcthreads` mark threads (default: half the compute threads); sweeping can run on a background thread (`--gcthreads=N,1`, default off); empty pages are returned to the OS (`madvise`) by a scavenger thread. Collections are **stop-the-world**: all threads reach a safepoint (allocation sites, calls, explicit `GC.safepoint()`), so "Compute-bound, non-memory-allocating tasks can prevent garbage collection from running in other threads that are allocating memory" (manual: Multi-threading).

**Precise, mostly.** The compiler emits GC root frames for live pointers (LLVM passes `LateLowerGCFrame`), so Julia code is scanned precisely; embedders can enable conservative stack scanning (`jl_gc_enable_conservative_gc_support`).

**When.** Heuristics follow the MemBalancer paper (2023): the allowed allocation before the next collection adapts to allocation and freeing rates, and "Julia will always trigger full collections if the heap size exceeds 80% of a memory upper bound specified through `--heap-size-hint`" or the cgroup limit.

**Image objects.** Since 1.13, objects loaded from the system image and package images are "permanently marked and the mark phase never enters them", so a full collection's cost "now scales with the size of the heap that your program actually created, not with the amount of code" ([§16](#16-performance-evidence)).

**Alternatives.** The GC is behind an interface; Julia can be built with **MMTk** (Memory Management Toolkit) to try other collectors, for example Immix (`WITH_THIRD_PARTY_GC=mmtk`, `MMTK_PLAN=Immix`). Not the default in any release (devdocs: gc-mmtk).

### Allocation elimination

The compiler removes many allocations before the GC sees them:

| Optimization | Effect |
| --- | --- |
| Type inference + `isbits` layout | Concrete immutable values never boxed |
| Inlining + SROA (scalar replacement) | Temporary structs split into registers |
| `AllocOpt` LLVM pass | "heap to stack conversion of objects that it can prove do not escape the current function", removes unused allocations, hoists non-escaping allocations out of loops |
| `EscapeAnalysis` (Julia-level, in `Compiler/`) | Interprocedural escape and alias information; intended for "stack allocation of mutable objects", early `finalize` insertion and copy-free immutable arrays; the LLVM pass "does not use information from `EscapeAnalysis.jl`" yet |
| Union splitting | `Union{Int,Float64}` returns passed as tag + inline bytes, not boxed |

**Escape analysis** is a compiler pass asking whether an object can be reached after the function that created it returns; if not, it can live on the stack.

### Cost per operation

| Operation | Cost |
| --- | --- |
| Create an `isbits` value | Nothing beyond registers or stack |
| Allocate a small heap object | Pool fast path: bump within a free list, update counters |
| Store a pointer into a heap object | Write barrier: check parent age, maybe push to remembered set |
| Store bits (numbers) | Plain store, no barrier |
| Free | Nothing per object at the time of death; sweep visits pages later |
| Collection | Pause proportional to young live data (quick) or all live data outside images (full) |

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No use-after-free, no double free (safe code) | By construction | GC; no user `free` for Julia objects |
| Inline vs boxed layout | Compile time | Concrete types and `isbits` |
| Whether a call allocates | Compile time, per specialization | Inference, inlining, AllocOpt; visible with `@time`, `@allocated`, `@code_llvm` |
| Bounds of array accesses | Run time | `BoundsError`; removed by `@inbounds` (then unchecked) |
| Aliasing between arrays | Not checked; run-time `mightalias` in broadcast | — |
| Mutation of shared data | Not at all | Convention (`!` suffix) |
| Data races | Not at all | "If data-races are introduced, Julia is not memory safe" |
| Pointers kept by C | Not at all | `GC.@preserve`, manual rooting |
| Stack depth | Run time | `StackOverflowError` (an exception) |
| Heap limit | Run time | `OutOfMemoryError`; `--heap-size-hint` |

## 5. Aliasing, sharing and mutation

Arguments are passed by sharing: a callee sees the same array, and mutating it is visible to the caller. The convention is a `!` suffix for mutating functions. **(real, manual: Functions, "Argument Passing Behavior", paraphrased in code)**

```julia
function f!(v)
    v[1] = 42        # caller sees this
    v = [1, 2]       # rebinding the local name: caller does not see this
end
```

**Views** alias their parent, slices copy ([arrays-and-dataframes](arrays-and-dataframes.md#2-copies-views-and-aliasing)). **Immutable values cannot be updated in place**; `Accessors.jl`/`Setfield.jl` macros (`@set p.x = 1`) build a new value, which costs nothing when the struct is inline. There is no copy-on-write and no uniqueness test: `x = y` for a mutable object always aliases; `copy`/`deepcopy` copy explicitly.

`===` ("egal") is identity for mutable objects and structural bit equality for immutable ones, so identity is observable only where mutability makes it meaningful.

## 6. Linearity, affinity, uniqueness in the types

None. A **linear** value must be used exactly once, an **affine** value at most once, a **unique** value has exactly one reference ([concepts](../../concepts.md)); Julia's types record none of these, and no analysis enforces them. The closest facts are compiler-internal: the effect bit `:inaccessiblememonly` ("does not access or modify externally accessible mutable memory") and escape analysis, which prove locality for optimization but are not types ([effects](effects.md#5-the-compilers-effect-analysis)).

## 7. Closures

A closure is lowered to a struct whose fields are its captured variables, plus a call method. **(real, [devdocs: Functions](https://docs.julialang.org/en/v1/devdocs/functions/))**

```julia
function adder(x)
    return y->x+y
end
# is lowered to (roughly):
struct ##1{T}
    x::T
end
(_::##1)(y) = _.x + y
function adder(x)
    return ##1(x)
end
```

If every captured variable is `isbits` and never reassigned, the closure is itself an `isbits` value and allocates nothing. If a captured variable is **reassigned** (in the closure or the enclosing function), lowering puts it in a heap cell, `Core.Box` (a mutable struct with one `contents::Any` field), shared by both scopes, and accesses become dynamically typed. **(real, manual: Performance tips, "Performance of captured variable")**

```julia
function abmult(r::Int)
    if r < 0
        r = -r          # r reassigned → boxed: Core.Box, type Any
    end
    f = x -> x * r
    return f
end

function abmult3(r::Int)
    if r < 0
        r = -r
    end
    f = let r = r       # fresh binding, never reassigned → captured by value, no box
            x -> x * r
    end
    return f
end
```

The manual: lowering happens before type inference, so "the parser emits code for box that holds an object with an abstract type such as `Any`". 1.14 added `Test.detect_closure_boxes` to find these. A closure can be copied, called any number of times, stored, sent to another task (shared, not copied), or serialized to another process ([runtime](runtime.md#8-serialization-of-values-and-closures)).

## 8. Cyclic and shared data

Cycles are ordinary: the tracing GC collects unreachable cycles. Parent pointers, doubly linked lists and graphs are mutable structs that point at each other (mutually recursive *types* need the 1.14 `typegroup` block, see [type-system](type-system.md#1-values-and-data)). `WeakRef` and `WeakKeyDict` give references that do not keep their target alive, for caches. Shared immutable data is shared by pointer with no counting. Global `const` data lives as long as its module; objects loaded from package images are never collected.

## 9. Resources that are not memory

Deterministic release uses **`try`/`finally`** or a **do-block** function (`open(f, path)`), which is a closure-scoped `finally` ([effects](effects.md#6-resources)). **Finalizers** exist for heap objects and run when the GC finds the object unreachable, at an unspecified time. **(real, `finalizer` docstring)**

> Register a function `f(x)` to be called when there are no program-accessible references to `x`, and return `x`. The type of `x` must be a `mutable struct`, otherwise the function will throw. `f` must not cause a task switch, which excludes most I/O operations such as `println`. … Note that there is no guaranteed world age for the execution of `f`.

The C-interop chapter adds: "The garbage collector does not guarantee any order of finalization." `finalize(x)` runs a finalizer immediately. On an exception, `finally` blocks run; there are no destructors. Since 1.14, a cancelled task unwinds through its `finally` blocks with a `CancellationRequest`, and cleanup that must block shields itself with `cancel = nothing` ([effects](effects.md#4-cancellation-new-in-114)).

## 10. Effects, continuations and async

Tasks are coroutines with their own stacks (allocated by the runtime, with guard pages); a suspended task is a heap object that keeps everything on its stack alive. There are no multi-shot continuations, so no stack copying. Values passed between tasks through `Channel`s are shared by reference, not copied. Cancellation at `CANCEL_REQUEST_ABANDON_ALL` "freezes" unresponsive tasks, which then never release what they hold: "If any cancelled task has acquired locks or other resources that are contested, this method of cancellation may leak such resources".

## 11. Concurrency

Threads share one heap. Immutable data can be shared freely. Mutable data needs locks or atomics, and the language does not check that: "You are entirely responsible for ensuring that your program is data-race free … If data-races are introduced, Julia is not memory safe. **Be very careful about reading _any_ data if another thread might write to it, as it could result in segmentation faults or worse**" (manual: Multi-threading). `Base.Lockable` pairs a lock with a value; `@atomic` fields, `AtomicMemory`, and (1.14) `@atomic a[] += 1` on `Threads.Atomic` give atomic access. Base collections are not thread-safe ("require manual locking if used simultaneously by multiple threads where at least one thread modifies the collection").

Finalizers interact badly with threads: "finalizers registered by a library may break if threads are enabled", and the manual lists three workarounds (disable finalizers in a region, retry the lock later, or push work to a queue).

## 12. Escape hatches

| Hatch | What it does |
| --- | --- |
| `Ptr{T}`, `pointer(x)`, `unsafe_load`/`unsafe_store!` | Raw pointers; valid only while the owner is rooted |
| `GC.@preserve x expr` | Keeps `x` alive during `expr`; needed when using `pointer(x)` |
| `unsafe_wrap(Array, ptr, dims; own=true)` | Views foreign memory as an array; with `own=true` the GC frees it with libc `free` |
| `@inbounds` | Removes bounds checks; out-of-range access becomes undefined behaviour |
| `Libc.malloc`/`Libc.free` | Manual memory, untracked by the GC |
| `@ccall gc_safe=true` | GC may run during a long foreign call |
| `GC.enable(false)`, `GC.gc()` | Turn the collector off or force a collection |
| Bump allocators/arenas | Packages (e.g. Bumper.jl, from general knowledge) give stack-like scratch buffers for temporary arrays |

`GC.@preserve` example. **(real, docstring)**

```julia
julia> let
           x = "Hello"
           p = pointer(x)
           Int(GC.@preserve x @ccall strlen(p::Cstring)::Csize_t)
           # Preferred alternative
           Int(@ccall strlen(x::Cstring)::Csize_t)
       end
5
```

Ownership across the C boundary is manual: "Do not try to free an object received from a C library with `Libc.free` in Julia, as this may result in the `free` function being called via the wrong library and cause the process to abort."

## 13. What can still go wrong

| Failure | Possible? | Notes |
| --- | --- | --- |
| Use-after-free, double free | Not in safe code | Possible with `pointer` without `@preserve`, `unsafe_wrap`, wrong C ownership |
| Out-of-bounds access | Not in safe code | `@inbounds` with a wrong index is UB |
| Data races | Yes | Undefined behaviour; can segfault |
| Leaks | Yes | Reachable garbage in globals, caches, closures that capture large data; tasks blocked forever; `ABANDON_ALL` cancellation |
| Pauses | Yes | Stop-the-world for mark; safepoint starvation by non-allocating loops |
| Unexpected allocation | Yes, the common one | Type instability, captured reassigned variables (`Core.Box`), abstract fields/containers, slices instead of views |
| Fragmentation | Yes | Non-moving; pages with few live objects stay; 1.15 lets any thread reuse free cells in partly used pages to reduce footprint |
| Out of memory | `OutOfMemoryError` | The GC "is designed with the expectation that your system has adequate swap space"; set `--heap-size-hint` in containers |
| Stack overflow | `StackOverflowError` | Catchable exception; deep recursion and some pathological subtyping queries ([type-system](type-system.md#11-soundness-and-known-holes)) |

## 14. Proofs and erasure

n/a: Julia has no prover, and types are not erased (every heap object carries its type in its header; `isbits` values carry it in the compiler's knowledge). The formal work on Julia (subtyping, world age, type stability; see [verification](verification.md)) does not model memory.

## 15. Other targets

There is no official JS or Wasm target. GPU compilers (CUDA.jl etc.) compile Julia kernels that may not allocate on the GC heap: kernel code must be allocation-free, so `isbits` structs and `StaticArrays` are the device-side data model. Static Wasm compilers (WasmTarget.jl, WebAssemblyCompiler.jl) map Julia objects onto WasmGC or their own allocator according to their announcements (not verified first-hand). A `--trim`med executable keeps the same GC ([runtime](runtime.md#5-static-compilation---trim-and-juliac)).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Full GC in a fresh session: 0.035493 s (1.12) vs 0.000528 s (1.13); with GLMakie loaded 187 ms → 68 ms (Apple M4 Pro); `work(5_000_000)` from 1.70 s at 79.8% GC to 0.57 s at 44.3% GC | Julia 1.13 highlights (image objects permanently marked) | Vendor, single machine, method stated; young collections "unaffected" |
| `sum` over a 10⁶ slice: copy 0.003051 s / 7.629 MB vs view 0.001020 s / 16 bytes | Manual, performance tips | Doc example |
| StaticArrays 3×3 ops 1.8×–112.9× faster than `Array` | StaticArrays README (Julia 1.2) | "very roughly indicative" |
| Benchmarks "mostly within 2x of C"; "Slowdowns are likely due to memory operations" | OOPSLA 2018 (Julia 0.6.2) | Old |
| GC heuristics count pages, not objects, since 1.10/1.11: "should help some programs that consumed excessive memory" | Release notes 1.10 | Vendor, no numbers |

No independent 2025–2026 comparison of Julia's GC against other runtimes was found.

## 17. What it costs the programmer

Nothing to annotate for safety; the cost is **performance literacy**. The tools are run-time measurements: `@time` and `@allocated` print allocation counts, `--track-allocation` writes per-line counts, `Profile.Allocs` samples allocation sites, `@code_warntype` shows where types were lost. **(real, manual: Memory management)**

```julia
julia> @time some_computation()
  2.123456 seconds (1.50 M allocations: 58.725 MiB, 17.17% gc time)
```

Patterns that are awkward:

| Pattern | Status |
| --- | --- |
| Guarantee a hot loop allocates nothing | Only by measuring (or `AllocCheck.jl`, a package that checks LLVM IR for allocations, from general knowledge) |
| Closures over reassigned variables | Boxed; rewrite with `let` |
| Abstract field types (`x::Real`) | Boxed fields; parameterize the struct |
| Prompt release of large buffers | Wait for a collection, or `empty!`/`resize!`/`finalize` |
| Sharing mutable state across threads | Locks by hand; no checker |
| Deterministic destructors | Not available; `do`-blocks instead |

## 18. Rosetta: six small tasks

### 1. In-place map

Accepted; the destination is the source. **(sketch)**

```julia
xs = collect(1:10)
xs .*= 2              # broadcast!(*, xs, xs, 2): one fused loop, writes in place, no allocation
map!(x -> 2x, xs)     # 1.12+: map!(f, A) stores into A
```

Memory: no allocation (for a concrete element type). Nothing checks that `xs` is uniquely held: any alias (a view, another variable) sees the change.

### 2. Call a closure twice

Accepted. **(sketch)**

```julia
apply_twice(f, x) = f(f(x))

big = rand(1000)
f = x -> x + sum(big)        # closure struct with one field: a pointer to big (no copy)
apply_twice(f, 0.0)          # f called twice; big stays alive while f is reachable
```

Memory: the closure is a small struct; since `big` is never reassigned, it is captured by value of the pointer (no `Core.Box`). `apply_twice` specializes on `typeof(f)`, so `f` is inlined.

### 3. Tree with parent pointers

Accepted; the GC collects the cycle. **(sketch)**

```julia
mutable struct Node
    label::String
    parent::Union{Node, Nothing}      # self-reference in one type needs no typegroup
    children::Vector{Node}
end

root  = Node("root", nothing, Node[])
child = Node("a", root, Node[])
push!(root.children, child)            # root ↔ child cycle

root = child = nothing                 # unreachable: freed by a later collection, cycle included
```

### 4. Open a file, use it, guarantee it is closed

**(sketch)**

```julia
first_line(path) = open(path) do io       # open(f, path) wraps f in try/finally close(io)
    line = readline(io)
    isempty(line) && error("empty file")   # the exception propagates; io is closed first
    line
end
```

Memory: the `IOStream` also has a finalizer that would close it eventually, but the do-block closes it deterministically, including on the error path. If `io` escapes the block, it is closed anyway and later reads fail.

### 5. Share a large immutable value between two concurrent tasks

Accepted, no copy. **(sketch)**

```julia
table = rand(10_000_000)                              # one heap buffer
t1 = Threads.@spawn sum(table)                         # both tasks capture the same pointer
t2 = Threads.@spawn maximum(table)
fetch(t1), fetch(t2)
```

Memory: nothing is copied or counted. `table` is a mutable `Vector`; the language does not stop either task from writing to it, and a concurrent write would be a data race (UB). Freezing it (wrapping in an immutable view or a `Tuple`) is by convention only.

### 6. Use after free / use after move

There is no move and no free; the program is accepted and correct. **(sketch)**

```julia
xs = [1, 2, 3]
ys = xs                      # alias, not a move
push!(ys, 4)
xs                           # [1, 2, 3, 4]: both names see the same array
```

The only way to get a use-after-free is through raw pointers. **(sketch)**

```julia
p = let a = [1, 2, 3]
    pointer(a)               # no GC.@preserve: a may be collected after this block
end
GC.gc()
unsafe_load(p)               # undefined: may read freed memory or crash
```

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| `isbits`-style inline layout for immutable, pointer-free values | Arrays of records without per-element allocation; C-compatible layout; zero-cost wrappers (units, sizes) | Needs concrete types at compile time; abstract or polymorphic positions box |
| Inline tagged layout for small unions (tag byte) | Dense optional/missing columns without boxing | Element size = largest member + tag |
| Specialization to keep values unboxed | Generic code allocates as little as hand-written code | Compile latency; performance depends on inference succeeding |
| Escape analysis + heap-to-stack under a GC | Removes most temporaries automatically | Invisible: the programmer learns by measuring; fragile across refactors |
| Non-moving GC | Pointers stay valid for FFI; simpler interop | Fragmentation; no bump allocation in a compacting nursery |
| Treat code-image objects as permanently marked | Full collections independent of code size | Image objects must track mutations separately |
| Closures as structs of captures; boxes only for reassigned captures | Closures are cheap values, specialize, can be `isbits` | Reassignment silently changes performance; pure languages avoid it by having no reassignment |
| Effect bits (`:inaccessiblememonly`, `:effect_free`) inferred by the compiler | Optimizer knows when mutation is local | Not available to users as guarantees |
| `!`-suffix convention for mutation | Readable APIs | No enforcement; a uniqueness or ownership type would be the checked version |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md](../../memory-concepts.md) does not discuss Julia; nothing to correct there.
- [terra/staging-compared.md](../terra/staging-compared.md) summarizes Julia `@generated` as "Only types cross" into the generator. That matches the manual, with one nuance: because plain-bits *values* can be type parameters (`Val{3}`, `NTuple{N}`, `NamedTuple{names}`), values do reach the generator when they are lifted into types ([metaprogramming](metaprogramming.md#5-values-in-types-val-and-constant-propagation)). The page also lists Julia's hygiene opt-in (`esc`) "from general knowledge"; it is confirmed by the manual's Hygiene section.

## Sources

- Julia manual (source tree `doc/src/manual/`, https://docs.julialang.org/en/v1/manual/): `memory-management.md` (in full), `performance-tips.md` (allocations, closures, views, StaticArrays), `multi-threading.md` (data races, caveats, finalizers), `calling-c-and-fortran-code.md` (memory ownership, GC safety), `arrays.md` (uninitialized arrays), `functions.md` (argument passing), `types.md` (`isbits`, primitive types).
- Developer docs: `gc.md` (in full: allocation, mimalloc, marking, sweeping, heuristics), `gc-mmtk.md`, `object.md` (layout, egal, write barrier), `isbitsunionarrays.md`, `EscapeAnalysis.md`, `llvm-passes.md` (AllocOpt), `functions.md` (closures), `compiler.md` (union representation).
- Source: `base/boot.jl` (`Memory`, `Array`, `Core.Box`), `base/gcutils.jl` (`finalizer`, `GC.@preserve` docstrings), `base/cancellation.jl`, `src/julia_gcext.h` (conservative scanning).
- Release notes 1.10–1.15 (`HISTORY.md`, `NEWS.md`): GC heuristics, mark threads, `map!(f, A)`, `typegroup`, `detect_closure_boxes`, primitive type sizes, page reuse (1.15).
- "Julia 1.13 Highlights", https://julialang.org/blog/2026/09/julia-1.13-highlights/ : GC numbers.
- StaticArrays.jl README, https://github.com/JuliaArrays/StaticArrays.jl : benchmark table.
- Bezanson et al., OOPSLA 2018, http://janvitek.org/pubs/oopsla18b.pdf : performance figure and memory remark.
- Not verified: the Julia version in which immutable structs with pointer fields became inline-storable; Bumper.jl and AllocCheck.jl descriptions (general knowledge).
