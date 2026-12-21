# Zig: memory model

Zig manages no memory for the programmer. There is no garbage collector, no reference counting, no destructors and no default allocator: every heap allocation goes through an `Allocator` value someone passed in, and every free is a call the programmer writes, usually right after the allocation in a `defer`. The compiler checks nothing about lifetimes. Safe build modes instead insert run-time checks (bounds, null, overflow, `unreachable`), and debug allocators catch leaks and double frees. Use-after-free, dangling stack pointers and data races are not checked at all. Version read: **0.17.1** (2026-11-02), with master and open proposals noted where they change the picture. This page is the reference point for "fully manual, fully explicit".

| | |
| --- | --- |
| **Mechanism** | Manual: explicit `Allocator` parameters, `defer`/`errdefer` for cleanup, ownership described in doc comments |
| **Decided when** | All allocation and freeing decisions are in the source; nothing is inserted by the compiler |
| **GC? RC?** | Neither. Not in the language, not in std |
| **Annotations the programmer writes** | Pointer kinds (`*T`, `[*]T`, `[]T`, `[*:0]T`, `?*T`), `const`, `align`, `volatile`, `allowzero`; an `Allocator` argument; `defer`/`errdefer`; `try` on every allocation (`error.OutOfMemory`) |
| **Compile-time checks** | Types, `const`, nullability, sentinel and alignment in pointer types; "returning address of expired local variable" for the trivial case (since 0.16); everything at comptime |
| **Run-time checks (debug, safe only)** | Bounds, null unwrap, integer overflow, `unreachable`, bad casts, wrong union field, sentinel mismatch; leaks, double free, foreign free (`SafeAllocator`) |
| **Not checked** | Use-after-free (heap or stack), data races, aliasing, stack overflow (no protection yet) |

---

## 1. The model in one example

One function, three places for bytes: the stack frame, an allocator the caller chose, and constant data in the binary. **(sketch)**, written against the 0.17.1 std signatures read for this page, not compiled.

```zig
const std = @import("std");

const greeting = "hello";                     // rodata: lives for the whole program, never freed

/// Caller owns the returned slice and must free it with `gpa`.
fn shout(gpa: std.mem.Allocator, name: []const u8) ![]u8 {
    var buf: [64]u8 = undefined;              // stack: dies when shout returns (debug: filled with 0xaa)
    const tmp = try std.fmt.bufPrint(&buf, "{s}, {s}", .{ greeting, name }); // slice into buf, no allocation

    const out = try gpa.alloc(u8, tmp.len);   // heap: from whatever allocator the caller passed
    errdefer gpa.free(out);                   // runs only if a later `try` in this function fails

    for (out, tmp) |*o, c| o.* = std.ascii.toUpper(c);
    return out;                               // ownership moves to the caller by convention only
}

pub fn main(init: std.process.Init) !void {
    const s = try shout(init.gpa, "zig");     // init.gpa: SafeAllocator in debug/safe, smp/c allocator in fast/small
    defer init.gpa.free(s);                   // runs at scope exit, after the print
    std.debug.print("{s}\n", .{s});
}                                             // in debug, start.zig's SafeAllocator.deinit() logs any leak here
```

| Value | Where | Freed by | When |
| --- | --- | --- | --- |
| `greeting` | Constant data section | Nobody | Never |
| `buf`, `tmp` | `shout`'s stack frame | The return | When `shout` returns; a pointer kept past that is unchecked Illegal Behavior |
| `out` / `s` | Heap, from `init.gpa` | `main`'s `defer` | At the closing brace of `main` |
| `init.gpa` itself | A global `SafeAllocator` in `start.zig` | `start.zig` | After `main` returns |

The compiler inserted nothing here except the bounds checks on `buf` and the loop. Leave out `defer init.gpa.free(s)` and it still compiles; in debug the program prints a leak report with the allocation's stack trace on exit.

## 2. Where values live

The reference states the rule directly: "The Zig language performs no memory management on behalf of the programmer… Zig programmers must always be able to answer the question: Where are the bytes?" **(real)**, language reference 0.17.1, *Memory* and *Where are the bytes?*:

| Declaration | Lives in |
| --- | --- |
| String literals, comptime-known `const`, comptime variables | Global constant data section |
| `var` inside a function | The function's stack frame |
| `var` at top level or in a struct declaration | Global data section |
| `threadlocal var` | One instance per thread (plain globals in `-fsingle-threaded` builds) |
| `allocator.alloc` / `allocator.create` | "determined by the allocator's implementation" |

Every value is unboxed. A struct is its fields laid out in memory, an array `[n]T` is `n` values inline, an optional `?T` is the value plus a flag (or nothing extra for `?*T`, which uses address 0), and an error union `E!T` is a tag plus the payload. There is no hidden header, no object identity and no boxing for generics; a generic `List(T)` is specialized per `T` ([type-system.md](type-system.md#generic-data-structures-are-functions-returning-types)).

Layout is controlled per type. **(sketch)**:

```zig
const Auto = struct { a: u8, b: u32, c: u8 };          // .auto: compiler may reorder and pad
const C = extern struct { a: u8, b: u32, c: u8 };      // C ABI order and padding: @sizeOf == 12 on common targets
const Bits = packed struct(u16) { tag: u4, len: u12 }; // exactly the bits of a u16 (master renames to `bitpack`)

comptime {
    std.debug.assert(@sizeOf(Bits) == 2);
    std.debug.assert(@offsetOf(C, "b") == 4);           // @offsetOf, @alignOf, @bitOffsetOf are comptime constants
}
```

Packed types may not contain pointers since 0.16, because "constant values containing non-byte-aligned pointers cannot be represented in the vast majority of binary formats" (0.16 notes). Details of `packed`: [type-system.md](type-system.md#packed-layouts-bitpack-on-master).

**Struct of arrays.** `std.MultiArrayList(T)` stores one array per field of `T` in a single allocation, with columns sorted by alignment, so iterating one field touches only that field's bytes. Its comptime construction is in [metaprogramming.md](metaprogramming.md#from-another-struct-stdmultiarraylist-struct-of-arrays). **(sketch)** of use:

```zig
var people: std.MultiArrayList(struct { name: []const u8, age: u8 }) = .empty;
defer people.deinit(gpa);
try people.append(gpa, .{ .name = "Ada", .age = 36 });
for (people.items(.age)) |*age| age.* += 1;            // []u8 column: no padding, cache-dense
```

**Pointer types** say what a pointer may be used for. A *slice* is a pointer plus a length ("fat pointer"); a *sentinel-terminated* pointer promises a terminator value such as `0` at the end. **(real)**, condensed from the reference's *Pointers*, *Slices*, *Sentinel-Terminated Pointers*, *allowzero*, *volatile* and *Alignment* sections:

| Type | Meaning | Arithmetic | Bounds-checked |
| --- | --- | --- | --- |
| `*T` | Exactly one `T` | No | n/a |
| `*[N]T` | Pointer to an array of comptime length `N` | No | Yes (length in type) |
| `[*]T` | Unknown number of `T` | Yes (`ptr + i`) | No |
| `[]T` | `[*]T` plus runtime `len` | Via `.ptr` only | Yes |
| `[*:0]T`, `[:0]T` | Terminated by `0` (C strings) | Many-item yes | Slice yes; slicing checks the sentinel |
| `?*T` | Nullable; same size as `*T` | | `.?` unwrap is checked |
| `*const T` | No writes through this pointer (others may still write) | | |
| `*align(16) T` | Address is a multiple of 16; `@alignCast` checks it | | |
| `*volatile T` | Every load/store happens, in order (MMIO only; "unrelated to concurrency") | | |
| `*allowzero T` | Address 0 is valid (freestanding targets) | | |
| `[*c]T` | C pointer from translated headers; "to be avoided whenever possible" | Yes | No |

## 3. Who frees, and when

The programmer frees, by calling the same allocator that allocated. The allocator is an interface: a type-erased pointer plus a table of four function pointers. **(real)**, `std/mem/Allocator.zig` (0.17.1), doc comments trimmed:

```zig
pub const Error = error{OutOfMemory};

ptr: *anyopaque,
vtable: *const VTable,

pub const VTable = struct {
    alloc: *const fn (*anyopaque, len: usize, alignment: Alignment, ret_addr: usize) ?[*]u8,
    /// Attempt to expand or shrink memory in place.
    resize: *const fn (*anyopaque, memory: []u8, alignment: Alignment, new_len: usize, ret_addr: usize) bool,
    /// Attempt to expand or shrink memory, allowing relocation.
    remap: *const fn (*anyopaque, memory: []u8, alignment: Alignment, new_len: usize, ret_addr: usize) ?[*]u8,
    /// Free and invalidate a region of memory.
    free: *const fn (*anyopaque, memory: []u8, alignment: Alignment, ret_addr: usize) void,
};
```

Note what `free` takes: the slice and its alignment. The caller must remember the exact length it asked for ("`memory.len` must equal the length requested from the most recent successful call"), so the allocator needs no per-allocation header. The typed helpers on top (`create`/`destroy`, `alloc`/`free`, `dupe`, `realloc`, `print`) are ordinary functions; `free` also overwrites the bytes with `undefined` before releasing them, which in debug and safe builds means `0xaa`. **(real)**, same file:

```zig
pub fn free(self: Allocator, memory: anytype) void {
    const slice_info = @typeInfo(@TypeOf(memory)).pointer;
    ...
    const bytes: []u8 = @ptrCast(@constCast(mem.absorbSentinel(memory)));
    if (bytes.len == 0) return;
    @memset(bytes, undefined);
    self.rawFree(bytes, .fromByteUnits(slice_info.attrs.@"align" orelse @alignOf(slice_info.child)), @returnAddress());
}
```

**Cost per operation**: one indirect call through the vtable, plus whatever the chosen allocator does. Nothing else runs: no write barrier, no count update, no scan.

**The allocators in std (0.17.1).** An *arena* is an allocator that hands out memory from big blocks and frees all of it at once; a *pool* hands out fixed-size slots for one type.

| Allocator | What it does | Thread-safe | Typical use |
| --- | --- | --- | --- |
| `std.heap.page_allocator` | One `mmap`/`VirtualAlloc` syscall per allocation and free | Yes | Backing for other allocators |
| `std.heap.ArenaAllocator` | Bump-allocates from blocks of a child allocator; `free` only undoes the most recent allocation; `deinit` frees everything | Yes, lock-free since 0.16 (if the child is) | One request, one frame, one CLI run |
| `std.heap.FixedBufferAllocator` | Bump-allocates inside a slice you give it; never calls the OS | `threadSafeAllocator()` variant | Bounded memory, stack buffers |
| `std.heap.BufferFirstAllocator` | A buffer first, then a fallback allocator. Was `StackFallbackAllocator` until 0.17 | If the fallback is | "Small vector" optimization |
| `std.heap.MemoryPool(T)` | Free list of `T`-sized slots carved from an arena; unmanaged (allocator passed to `create`) | No | Many objects of one type |
| `std.heap.smp_allocator` | Global singleton; per-thread free lists; large sizes mapped directly | Yes | Release builds, multithreaded |
| `std.heap.c_allocator` | `malloc`/`realloc`/`free` (+ `posix_memalign`) | Yes | When linking libc |
| `std.heap.SafeAllocator` | Never reuses memory; footer with checksum and stack traces; leak report on `deinit` | Yes | Debug builds, tests |
| `std.heap.DebugAllocator` | The previous debug allocator (formerly `GeneralPurposeAllocator`, renamed in 0.14) | | **Deprecated in 0.17** in favor of `SafeAllocator` |
| `std.testing.allocator` | A `SafeAllocator`; the test runner fails any test that leaks | | Tests |
| `std.testing.FailingAllocator` | Fails after N allocations | | Out-of-memory tests |

`main` does not choose by default since 0.16 ("Juicy Main"): taking `std.process.Init` gets a `gpa` and an `arena` picked by `start.zig`. **(real)**, `std/start.zig` (0.17.1), trimmed:

```zig
const use_safe_allocator = !is_wasm and switch (builtin.mode) {
    .debug, .safe => true,
    .fast, .small => !builtin.link_libc and builtin.single_threaded, // Also not ideal.
};
var safe_allocator: std.heap.SafeAllocator = .init(std.heap.page_allocator, .{});
...
    const gpa = if (use_safe_allocator) safe_allocator.allocator()
        else if (builtin.link_libc) std.heap.c_allocator
        else if (is_wasm) std.heap.wasm_allocator
        else if (!builtin.single_threaded) std.heap.smp_allocator
        else comptime unreachable;
    defer if (use_safe_allocator) {
        _ = safe_allocator.deinit(); // Leaks do not affect return code.
    };
    var arena_allocator = std.heap.ArenaAllocator.init(arena_backing_allocator);
    defer arena_allocator.deinit();
```

**Unmanaged containers.** Containers store no allocator; each method that may allocate takes one. 0.14 deprecated the "managed" variants, 0.15 made `std.ArrayList` unmanaged, and 0.16 and 0.17 finished the migration (hash maps, priority queues, memory pools, bit sets). The 0.15 notes give the reasoning: storing the allocator gives "worse method function signatures in the face of reservations", "inability to statically initialize" and "extra memory storage cost, particularly for nested containers", and "incorrect use can be trivially safety-checked". **(real)**, langref *Report Memory Leaks* example:

```zig
test "detect leak" {
    const gpa = std.testing.allocator;
    var list: std.ArrayList(u21) = .empty;
    // missing `defer list.deinit(gpa);`
    try list.append(gpa, '☔');
    try std.testing.expectEqual(1, list.items.len);
}
```

```text
[SafeAllocator] (err): leaked [addr: 7d9d890fc010, len: 132 (0x84) align: 4] allocated at:
.../lib/std/array_list.zig:1375:56: 0x124faf1 in ensureTotalCapacityPrecise (std.zig)
...
1 tests leaked memory.
```

**`defer` and `errdefer`** are the only cleanup mechanism. `defer e` runs `e` at scope exit on every path; `errdefer e` runs it only when the scope exits by returning an error. Both run in reverse order, and a `defer` cannot `return`. **(real)**, reference *errdefer*:

```zig
fn createFoo(param: i32) !Foo {
    const foo = try tryToAllocateFoo();
    // now we have allocated foo. we need to free it if the function fails.
    // but we want to return it if the function succeeds.
    errdefer deallocateFoo(foo);

    const tmp_buf = allocateTmpBuffer() orelse return error.OutOfMemory;
    // tmp_buf is truly a temporary resource, and we for sure want to clean it up
    // before this block leaves scope
    defer deallocateTmpBuffer(tmp_buf);

    if (param > 1337) return error.InvalidParam;

    // here the errdefer will not run since we're returning success from the function.
    // but the defer will run!
    return foo;
}
```

**Why no destructors.** Zig's stated design is "no hidden control flow" and "no hidden allocations": a function call is the only thing that can call a function, and nothing allocates unless it was handed an allocator. A destructor is a call the reader cannot see at the point it happens, and a copy constructor is a hidden allocation, so both are out. The price is that the *pairing* of acquire and release is the programmer's job, made local by putting the `defer` on the next line.

## 4. Static vs runtime: what is checked when

Zig calls the operations that are not allowed *Illegal Behavior* (IB). At comptime, every IB is a compile error. At run time, most IB is *safety-checked* in the `debug` and `safe` modes (a failed check panics with a stack trace) and becomes unchecked in `fast` and `small`; the rest is unchecked in every mode, meaning "the optimizer is free to make Unchecked Illegal Behavior do anything" (reference, *Illegal Behavior*). `@setRuntimeSafety(bool)` overrides the mode per block. Build modes were renamed in 0.17 from `Debug`/`ReleaseSafe`/`ReleaseFast`/`ReleaseSmall` to `debug`/`safe`/`fast`/`small` ([type-system.md](type-system.md#soundness-and-safety-checks)).

| Property | Compile time | Run time, `debug`/`safe` | Run time, `fast`/`small` |
| --- | --- | --- | --- |
| Type, `const`, nullability of pointers | Yes | | |
| Sentinel and alignment in pointer types | Yes (coercions) | `@alignCast`, sentinel slicing checked | Unchecked |
| Every IB in comptime code | Yes, compile error | | |
| Index out of bounds (arrays, slices) | If index is comptime | Panic | Unchecked |
| `[*]T` indexing | No | **No** (no length) | No |
| Null unwrap (`.?`), `orelse unreachable` | | Panic | Unchecked |
| Integer overflow, bad shift, division by zero | If comptime | Panic | Unchecked (`+%`, `+|` are defined) |
| Lossy `@intCast`, invalid enum/error cast | If comptime | Panic | Unchecked |
| Wrong field of a union | | Panic | Unchecked |
| Ignored non-void value | Yes ("all non-void values must be used") | | |
| Ignored error union | Yes (must be handled with `try`, `catch` or `if`) | | |
| Return `&local` trivially | Yes, since 0.16 | | |
| Dangling stack pointer otherwise | No | **No** (accepted proposal) | No |
| Use-after-free (heap) | No | Only if the allocator catches it (`SafeAllocator` segfaults or panics on "most" writes) | No |
| Double free, free with wrong allocator | No | `SafeAllocator`: panic or segfault | No |
| Leak | No | `SafeAllocator.deinit` / test runner reports | No |
| ArrayList element pointer invalidated by growth | No | Only if you call `lockPointers()` (0.17) | No |
| Data race | No | No | No |
| Stack overflow | No | No (guard page segfault from the OS) | No |
| Read of `undefined` | Arithmetic on it is a compile error at comptime (0.15) | Memory is `0xaa` "to catch bugs early"; not a check | No |

The one compile-time lifetime check is new and deliberately narrow. **(real)**, 0.16.0 release notes, *Forbid Trivial Local Address Returned from Functions*:

```zig
fn foo() *i32 {
    var x: i32 = 1234;
    return &x;
}
```

```text
test.zig:3:13: error: returning address of expired local variable 'x'
    return &x;
            ^
test.zig:2:9: note: declared runtime-known here
    var x: i32 = 1234;
        ^
```

The justification is "syntactic pedantry": the expression trivially lowers to `return undefined`, so it must be written that way. Storing `&x` in a struct and returning the struct still compiles. "More compile errors of this nature are planned."

## 5. Aliasing, sharing and mutation

There are no borrows: a *borrow* in Rust is a reference the compiler tracks to prove that while it exists nobody else mutates or frees the value. Zig pointers are plain addresses, any number of `*T` may point at the same thing, and `*const T` only forbids writes *through that pointer*. Parameters are immutable bindings, so to mutate a caller's value a function takes `*T`.

**In-place update** is ordinary mutation through a pointer capture. **(real)**, reference *for*:

```zig
test "for reference" {
    var items = [_]i32{ 3, 4, 2 };
    // Iterate over the slice by reference by
    // specifying that the capture value is a pointer.
    for (&items) |*value| {
        value.* += 1;
    }
    try expectEqual(4, items[0]);
}
```

**Copies are always shallow and always allowed.** Assigning a struct copies its bytes, including any pointers and slices inside it, so two variables can now "own" the same heap block. Nothing marks the original as moved. **(sketch)**:

```zig
var a: std.ArrayList(u8) = .empty;
try a.append(gpa, 1);
var b = a;            // copies { items.ptr, items.len, capacity }: both point at the same buffer
try b.append(gpa, 2); // may reallocate: a.items now dangles
a.deinit(gpa);        // frees the old buffer (or the same one): double free / use-after-free territory
b.deinit(gpa);
```

**Container growth invalidates pointers into it.** The reference warns that `ArrayList(T).items` "has a lifetime that remains valid until the next time the list is resized". 0.17 adds an opt-in debug check. **(real)**, devlog "Pointer Stability for ArrayLists" (2026-08-27), the bug and the fix:

```zig
fn parse(ctx: *Context, allocator: std.mem.Allocator, input: []const u8) !void {
    const slice = try ctx.history.addManyAsSlice(allocator, input.len);
    @memcpy(slice, input);
    var it = std.mem.tokenizeScalar(u8, slice, '\n');
    while (it.next()) |line| {
        try ctx.lines.append(allocator, line);   // `line` points into ctx.history's buffer
    }
}
```

```zig
    try ctx.parse(gpa, input);
+   ctx.history.lockPointers();
+   defer ctx.history.unlockPointers();
    try ctx.parse(gpa, input_two);   // growth now panics: "assertUnlocked ... ensureTotalCapacityPrecise"
```

Without the lock the test read `UUUUUUUUUU` instead of `I'm first!`. The check is a `std.debug.SafetyLock` (a counter that exists only when runtime safety is on), so it costs nothing in `fast` builds and catches nothing if you forget to lock.

**Result location semantics and aliasing.** *Result location semantics* (RLS) means an expression writes directly into its destination instead of building a temporary and copying it; this is how Zig guarantees copy elision. The side effect is aliasing between the destination and the expression. **(real)**, reference *Result Locations*:

```zig
test "attempt to swap array elements with array initializer" {
    var arr: [2]u32 = .{ 1, 2 };
    arr = .{ arr[1], arr[0] };
    // The previous line is equivalent to the following two lines:
    //   arr[0] = arr[1];
    //   arr[1] = arr[0];
    // So this fails!
    try expectEqual(2, arr[0]); // succeeds
    try expectEqual(1, arr[1]); // fails
}
```

As of April 2026 the core team "broadly considers RLS to be a failed experiment", and Codeberg issue #32009 ("remove result pointers from the language", labelled *accepted*, open) will remove result pointers while keeping result *types*. That would remove guaranteed copy elision as a language rule.

**Pass-by-value parameters and the aliasing footgun.** The 0.17.1 reference still says that for structs, unions and arrays "Zig may choose to copy and pass by value, or pass by reference, whichever way Zig decides will be faster. This is made possible, in part, by the fact that parameters are immutable." That optimization (*Parameter Reference Optimization*, PRO) made a by-value parameter change under the callee when the caller also passed a mutable pointer to the same memory. **(real)**, GitHub issue #5973 (2020):

```zig
fn inner(state: *State, thing: Thing) void {
    std.debug.warn("before: {}\n", .{thing.value}); // prints 10
    state.thing.value = 0;
    std.debug.warn("after: {}\n", .{thing.value}); // prints 0
}
pub fn main() void {
    var state: State = .{ .thing = .{ .value = 10 } };
    inner(&state, state.thing);
}
```

The issue was closed on 2026-04-28 with the statement that PRO "was removed during the 0.16.0 release cycle"; the plan accepted in 2024 replaces it with promoting parameters to references only for functions the optimizer proves pure. The reference text quoted above was not updated (unverified whether any by-reference passing remains in 0.17.1).

**`noalias`** on a pointer parameter promises the optimizer that nothing else aliases it. Violating it is unchecked IB (a proposal to safety-check it, #476, exists; status not checked).

## 6. Linearity, affinity, uniqueness in the types

None. There is no move semantics, no affine or linear type, no uniqueness annotation and no ownership in pointer types ([concepts.md](../../concepts.md#6-affine-and-linear-values) defines the terms). A value can be copied, dropped or used after it was "given away", and the compiler accepts it.

The closest things are rules about *values that must be used*, not about resources. **(real)**, reference *void*:

```zig
test "ignoring expression value" {
    foo();
}
fn foo() i32 {
    return 1234;
}
```

```text
error: value of type 'i32' ignored
note: all non-void values must be used
note: to discard the value, assign it to '_'
```

So a function returning a handle cannot be called and its result silently dropped, and an error union has to be handled with `try`, `catch` or `if`. But `const f = try open(); _ = f;` compiles, and so does never closing `f`. Unused locals and never-mutated `var`s are also compile errors, which is why reference examples write `_ = &start;`. Ownership lives in doc comments ("caller owns the returned memory", reference *Lifetime and Ownership*) and in the convention that an `init` has a matching `deinit`.

## 7. Closures

Zig has no closures: a nested function cannot capture a runtime local. A function value is a pointer to code (`*const fn (i32) i32`), and anonymous functions are written as declarations inside an anonymous struct, which can see only comptime values. **(sketch)**:

```zig
fn makeAdder(comptime n: i32) *const fn (i32) i32 {
    return struct {
        fn add(x: i32) i32 { return x + n; }   // OK: n is comptime, so it is baked into the code
    }.add;
}
fn makeAdderRt(n: i32) *const fn (i32) i32 {
    return struct {
        fn add(x: i32) i32 { return x + n; }   // compile error: cannot capture runtime `n`
    }.add;
}
```

Captured state is passed explicitly as data: a context struct and a function that takes it, often through `anytype` so the call is static. Where std needs a closure for running code elsewhere, it copies an *argument tuple*. **(real)**, `std/Io.zig` `async` (0.17.1), trimmed:

```zig
pub fn async(io: Io, function: anytype, args: std.meta.ArgsTuple(@TypeOf(function)))
    Future(@typeInfo(@TypeOf(function)).@"fn".return_type.?) {
    const Args = @TypeOf(args);
    const TypeErased = struct {
        fn start(context: *const anyopaque, result: *anyopaque) void {
            const args_casted: *const Args = @ptrCast(@alignCast(context));
            const result_casted: *Result = @ptrCast(@alignCast(result));
            result_casted.* = @call(.auto, function, args_casted.*);
        }
    };
    var future: Future(Result) = undefined;
    future.any_future = io.vtable.async(io.userdata, @ptrCast(&future.result), .of(Result),
        @ptrCast(&args), .of(Args), TypeErased.start);   // VTable doc: context is "Copied and then passed to `start`"
    return future;
}
```

The "closure" is the `args` tuple, copied by value into memory the `Io` implementation allocates. If one of the arguments is a pointer, only the pointer is copied, and nothing checks that what it points to outlives the task. `std.Thread.spawn(config, function, args)` works the same way.

## 8. Cyclic and shared data

Pointers are plain addresses, so cycles cost nothing to build: a parent pointer is just a `?*Node` field. Freeing is the problem, and the idiomatic answers are to not free nodes individually: allocate the whole structure from an arena or a `MemoryPool` and drop it in one call, or keep nodes in an array and link them by index.

**Intrusive lists.** Since 0.15 std's linked lists are not generic: the node holds only `prev`/`next`, the programmer embeds it in their own struct, and `@fieldParentPtr` recovers the containing struct from a pointer to the field. The 0.15 notes add: "If you're not already doing that, there's a good chance linked list is the wrong data structure." **(real)**, `std/DoublyLinkedList.zig` test, trimmed:

```zig
const L = struct {
    data: u32,
    node: DoublyLinkedList.Node = .{},
};
var list: DoublyLinkedList = .{};
var one: L = .{ .data = 1 };
var two: L = .{ .data = 2 };
list.append(&two.node);
list.prepend(&one.node);
var it = list.first;
while (it) |node| : (it = node.next) {
    const l: *L = @fieldParentPtr("node", node);   // pointer arithmetic from field to parent
    _ = l.data;
}
```

The list owns nothing. The nodes here live on the stack, and the list holds pointers to them; returning `list` from this function would leave it full of dangling pointers, unchecked.

**Shared immutable data** is shared by passing `[]const T` or `*const T`. Nothing is counted, and nothing guarantees the data stays alive or stays unchanged (another `*T` to the same bytes may still write). Data known at comptime is the exception: it lives in the binary's read-only section for the whole run.

**Caches and weak references** have no language support. A cache that hands out pointers must document when they are invalidated (as `ArrayList.items` does), or hand out indices or generation-tagged handles, written by hand.

## 9. Resources that are not memory

Files, sockets and locks are handled exactly like memory: an explicit acquire, a `defer` release on the next line. Since 0.16 every I/O call also takes an `Io` value ([effects.md](effects.md#stdio-as-a-capability)), so closing a file is `file.close(io)`. **(real)**, the 0.16.0 notes' cancelation demo, which also shows the "account for success even when canceling" pattern:

```zig
test "trivial cancel demo" {
    const io = std.testing.io;
    var file_task = io.async(Io.Dir.openFile, .{ .cwd(), io, "hello.txt", .{} });
    defer if (file_task.cancel(io)) |file| file.close(io) else |_| {};
}
```

Release functions return `void`: `File.close` cannot fail, `Allocator.free` cannot fail. This is a stated principle, the last line of the reference's *Zen*: "Resource allocation may fail. Resource deallocation must succeed." It is what makes `defer` workable, since a deferred expression cannot propagate an error.

**On panic** nothing is cleaned up. A panic (a failed safety check, `@panic`, `unreachable` in debug) calls the panic handler, which by default prints a stack trace and aborts the process; `defer`s do not run, because there is no unwinding. `errdefer` runs only for error *returns*. A program can override the panic handler, but cannot resume the panicking code.

## 10. Effects, continuations and async

Zig has no effect handlers and no first-class continuations. The old language-level `async`/`await` (stackless frames, stage1 compiler) regressed in 0.11, and the keywords were removed in 0.15: "it is settled that there will not be async/await keywords in the language. Instead, they will be in the Standard Library as part of the Io Interface" (0.15.1 notes).

**Since 0.16, concurrency is a library over `std.Io`.** `io.async(f, args)` returns a `Future(T)`; it "may be called immediately, before `async` returns", so it never fails. `io.concurrent` demands real concurrency, "necessarily requires memory allocation", and can fail with `error.ConcurrencyUnavailable`. `Group` runs many tasks with one lifetime; `Queue(T)`, `Select` and `Batch` complete the set. Where the task's memory comes from depends on the implementation:

| `Io` implementation | Mechanism | Where a task's stack and closure live |
| --- | --- | --- |
| `Io.Threaded` | OS threads from a pool | Each worker thread has its own stack (default 16 MiB, `std.Thread.SpawnConfig.default_stack_size`); the future (result + copied args) is allocated from the `Io`'s `gpa` |
| `Io.Evented` = `Uring` (Linux), `Kqueue` (BSD), `Dispatch` (macOS) | Userspace stack switching ("fibers", "stackful coroutines", "green threads"), M:N with work stealing | One allocation per fiber from the `Io`'s allocator: header, result, a minimum 60 MiB stack, closure and context; recycled through per-thread free lists |
| `Io.failing` | Supports no operations | |

A *stackful* coroutine has its own call stack and can suspend anywhere in it; a *stackless* one is compiled into a state machine whose locals live in a fixed-size frame. The fiber sizing is in the source. **(real)**, `std/Io/Uring.zig` (0.17.1):

```zig
/// This includes any stack realignments that need to happen, and also the
/// initial frame return address slot and argument frame, depending on target.
const min_stack_size = 60 * 1024 * 1024;
...
const allocation_size = std.mem.alignForward(usize,
    max_closure_align.max(max_context_align).forward(
        max_result_align.forward(@sizeOf(Fiber)) + max_result_size + min_stack_size,
    ) + max_closure_size + max_context_size,
    std.heap.page_size_max);
```

That is virtual address space; it relies on the OS committing pages lazily. The devlog announcing these implementations lists the missing piece: a "builtin function to tell you the maximum stack size of a given function to make these implementations practical to use when overcommit is off" (issue #157, accepted, open since 2016).

**Out-of-memory in `async` degrades to a plain call.** **(real)**, `std/Io/Threaded.zig` (0.17.1), trimmed:

```zig
    const future = Future.create(gpa, result.len, result_alignment, context, context_alignment, start) catch |err| switch (err) {
        error.OutOfMemory => {
            start(context.ptr, result.ptr);   // run it now, synchronously
            return null;
        },
    };
```

**Cancelation** is requested, not forced: an acknowledged request makes cancelable I/O return `error.Canceled`, which travels like any error, so `errdefer` and `defer` run. A canceled task may still have succeeded, and its resources must then be released by the canceler, which is why the idiom is `defer if (future.cancel(io)) |r| r.deinit() else |_| {}`. "The cancel is necessary however because it releases the async task resource" (0.16 notes).

**Stackless coroutines are proposed as builtins**, not keywords. GitHub #23446 (open, not accepted, milestone "urgent") proposes `@asyncFrameSize(func)` (comptime-known), `@asyncInit(frame_buf: []u8, func)`, `@asyncResume`, `@asyncSuspend`: the frame lives in a byte buffer the caller provides, so it can be on the stack, in an arena or inside another frame. It depends on #23367, *restricted function types* (accepted), which lets the compiler know every function an indirect call can reach; without that, neither a frame size nor `@stackSize` can be computed through vtables like `Allocator` and `Io`. Multi-shot resumption is not in any proposal read: resuming a completed frame is checked IB.

## 11. Concurrency

Threads share everything. There is no `Send`/`Sync`, no ownership transfer, no isolation and no data-race detection; a *data race* (two threads touching the same memory, at least one writing, without synchronization) is unchecked IB. Atomics are builtins (`@atomicLoad`, `@atomicStore`, `@atomicRmw`, `@cmpxchgWeak`, `@cmpxchgStrong`) with explicit orderings, wrapped by `std.atomic.Value(T)`, "a thin wrapper around a primitive value to prevent accidental data races". `volatile` is not for concurrency ("it is probably a bug"). **(real)**, 0.16.0 notes, *Group*, abridged:

```zig
test "sleep sort" {
    const io = std.testing.io;
    var array: [10]i32 = undefined;   // filled with random values (elided)
    var sorted: [10]i32 = undefined;
    var index: std.atomic.Value(usize) = .init(0);

    var group: Io.Group = .init;
    defer group.cancel(io);
    for (&array) |elem| group.async(io, sleepAppend, .{ io, &sorted, &index, elem });
    try group.await(io);
}

fn sleepAppend(io: Io, result: []i32, i_ptr: *std.atomic.Value(usize), elem: i32) !void {
    try io.sleep(.fromMilliseconds(elem), .awake);
    result[i_ptr.fetchAdd(1, .monotonic)] = elem;
}
```

Every task gets a pointer to `sorted` on the caller's stack. That is safe only because `group.await` (and the deferred `group.cancel`) block until all tasks finish before the frame dies; the type system knows nothing about it.

Mutexes, conditions and wait groups moved from `std.Thread` to `std.Io` in 0.16, so that a contended lock blocks a thread under `Io.Threaded` and switches fibers under `Io.Evented`. Allocators are expected to be lock-free instead: `ThreadSafeAllocator` was removed as "an anti-pattern", and `ArenaAllocator` became lock-free. `-fsingle-threaded` turns thread-locals into globals and `std.Mutex`-style types into no-ops.

## 12. Escape hatches

Everything is already an escape hatch; there is no `unsafe` keyword marking where the dangerous operations are. The operations that defeat even the safe-mode checks are ordinary builtins:

| Operation | What it bypasses |
| --- | --- |
| `[*]T` indexing, `ptr + n` | Bounds checks (no length) |
| `@ptrCast`, `@ptrFromInt`, `@intFromPtr` | Type and provenance; "can cause undetectable Illegal Behavior" |
| `@constCast`, `@volatileCast` | Qualifiers |
| `@setRuntimeSafety(false)` | All safety checks in a block |
| `undefined` | Initialization |
| `noalias` | Aliasing (promise to the optimizer) |
| `extern fn`, `export fn`, `[*c]T` | C ABI calls and C pointers |
| Inline `asm` | Everything |

**Custom allocators** are ordinary structs that fill in the four-entry vtable, which is how TigerBeetle forbids allocation after startup. **(real)**, `src/static_allocator.zig` (TigerBeetle, main):

```zig
//! An allocator wrapper which can be disabled at runtime.
//! We use this for allocating at startup and then
//! disable it to prevent accidental dynamic allocation at runtime.
const State = enum {
    /// Allow `alloc` and `resize`.
    init,
    /// Don't allow any calls.
    static,
    /// Allow `free` but not `alloc` and `resize`.
    deinit,
};
fn alloc(ctx: *anyopaque, len: usize, ptr_align: Alignment, ret_addr: usize) ?[*]u8 {
    const self: *StaticAllocator = @ptrCast(@alignCast(ctx));
    assert(self.state == .init);
    return self.parent_allocator.rawAlloc(len, ptr_align, ret_addr);
}
```

TigerStyle, TigerBeetle's coding guide, states the rule this enforces: "All memory must be statically allocated at startup. No memory may be dynamically allocated (or freed and reallocated) after initialization. This avoids unpredictable behavior that can significantly affect performance, and avoids use-after-free." It pairs it with "Put a limit on everything", "Do not use recursion", and at least two assertions per function. The enforcement is a run-time assertion, not a type: the guarantee comes from the discipline, the allocator wrapper and fuzzing.

**C interop.** A C pointer has no ownership information, so the convention is the C library's own: memory a C function returns is freed with the matching C function (often `std.c.free`, or `std.heap.c_allocator` when Zig allocated it via `malloc`). Zig memory passed to C must not be freed while C holds it; `[*:0]const u8` encodes "NUL-terminated" in the type, and passing a non-terminated array is a compile error (reference, *Sentinel-Terminated Pointers*). Exported Zig functions use the C ABI, so a Zig library that returns memory to C must also export a matching free function. C translation moved out of the compiler in 0.17 ([tooling.md](tooling.md#packages-and-configuration-017)).

## 13. What can still go wrong

| Failure | Possible? | What rules it out or catches it |
| --- | --- | --- |
| Leak | Yes | Nothing statically; `SafeAllocator`/`testing.allocator` report at `deinit`; arenas make many leaks impossible by construction |
| Heap use-after-free | Yes | Nothing statically; `SafeAllocator` never reuses memory, so "most writes after free will segmentation fault or are eventually detected"; reads may go unnoticed |
| Dangling stack pointer | Yes | Trivial `return &local` is a compile error; accepted proposal #23528 would catch the rest at run time in safe modes |
| Double free | Yes | `SafeAllocator` panics or segfaults; `c_allocator`/`smp_allocator` do not check |
| Out of bounds | Slices/arrays: checked in safe modes. `[*]T`: no | Safety checks |
| Null dereference | Only via `[*c]T`, `allowzero` or unchecked modes | `?*T` in the type system |
| Uninitialized read | Yes (`undefined`) | Debug fills with `0xaa`; no check |
| Out of memory | Yes, as a value | `error.OutOfMemory` in every allocating signature; `checkAllAllocationFailures` tests every path |
| Stack overflow | Yes | Guard pages give a segfault; "Zig code is not yet protected from stack overflow" (reference, *Recursion*); `@stackSize` proposal #157 |
| Data race | Yes | Nothing |
| GC pauses | No | No GC |
| Fragmentation | Yes, allocator-dependent | Choose an arena, pool or fixed buffer |

**Out of memory is an ordinary error.** The reference rejects "unconditionally crashing" on allocation failure and argues against relying on overcommit ("Windows does not overcommit. Embedded systems do not have overcommit"). The cost is that every allocating function is fallible, and every caller has to `try`. `std.testing.checkAllAllocationFailures` re-runs a test, failing the 1st, 2nd, 3rd… allocation in turn, to find the cleanup paths that leak. **(real)**, its doc comment in `std/testing.zig`:

```zig
fn testImpl(allocator: std.mem.Allocator, length: usize) !void {
    var foo = try allocator.alloc(u8, length);
    var bar = try allocator.alloc(u8, length);   // when this fails, foo leaks
    allocator.free(foo);
    allocator.free(bar);
}
test {
    const length: usize = 10;
    const allocator = std.testing.allocator;
    try std.testing.checkAllAllocationFailures(allocator, testImpl, .{length});
}
```

It also returns `error.SwallowedOutOfMemoryError` when a failed allocation did not surface as `error.OutOfMemory`, and `error.NondeterministicMemoryUsage` when the number of allocations changes between runs.

## 14. Proofs and erasure

n/a: Zig has no prover. The nearest things are comptime assertions over sizes and layouts (`comptime assert(@sizeOf(T) == 16)`), which TigerStyle recommends ("Assert the relationships of compile-time constants"), and the fact that comptime is a checked interpreter in which every IB, including use of a comptime pointer that would dangle, is a compile error ([metaprogramming.md](metaprogramming.md#comptime-memory-and-its-limits)).

**Comptime memory** is the one place the compiler tracks lifetimes. A `comptime var` lives only in the compiler; since 0.12 a pointer to one may never become runtime-known, so values are frozen into a `const` before they cross into the binary, where they land in read-only data. Comptime has no allocator in the language: data is built in fixed-size arrays and `++`. Example and rule: [metaprogramming.md](metaprogramming.md#comptime-memory-and-its-limits).

## 15. Other targets

Zig compiles to native code and WebAssembly (and SPIR-V for GPUs), not to JavaScript or a VM. On `wasm32` the same manual model applies over linear memory: `std.heap.wasm_allocator` (backed by `BrkAllocator`, single-threaded builds only in 0.17.1; multithreaded Wasm is `@compileError("unimplemented")`) replaces `page_allocator`, and `start.zig` uses it as both `gpa` and the arena's backing allocator. Linear memory is grown with `@wasmMemoryGrow`. Freestanding targets need `allowzero` when address 0 is real memory. The fiber-based `Io.Evented` is only available on aarch64, riscv64 and x86_64 (`std.Io.fiber.supported`), one reason stackless coroutines are proposed for Wasm and SPIR-V (#23446).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| `SmpAllocator` matches glibc `malloc` building the Zig compiler: wall time +0.0% ± 1.5%, peak RSS −2.2% ± 3.6%, instructions −3.9% | 0.14.0 notes, 3 runs with `poop` | One workload, by the author; "about 200 lines of code" |
| Rewriting the debug allocator cut a debug `ast-check` from 22.8 s to 20.5 s (−10.1%) and peak RSS −6.2% | 0.14.0 notes / devlog 2025-02-07 | One degenerate case chosen to stress the allocator |
| `SafeAllocator` vs `DebugAllocator` building std tests (`-Osafe` compiler, `-Ddebug-allocator`): wall time −24.7%, peak RSS −50.3% | 0.17.0 notes | 3 runs, author's benchmark |
| Lock-free `ArenaAllocator`: "comparable performance" single-threaded, "a slight speedup" vs. a mutex-wrapped arena up to ~7 threads | 0.16.0 notes | No numbers published in the notes |
| Looping over slices generates "~30% less code" after improving safety-check codegen | 0.16.0 notes | Code size, not speed |

No source read measures the run-time cost of `safe` vs `fast` mode in general, or compares Zig's manual model to a GC or RC language on the same program; none is claimed here.

## 17. What it costs the programmer

The annotation burden is small in characters and large in attention. Every allocating function takes an allocator and returns `!T`, every call site writes `try`, every acquisition needs a `defer` or `errdefer` on the next line, and every function returning memory needs a sentence in its doc comment about who frees it. Since 0.16 the same is true of `Io`. The compiler errors that do exist are precise; the bugs that matter most produce no compiler error at all. **(real)**, reference *Where are the bytes?*:

```text
test_string_literal_to_slice.zig:6:9: error: expected type '[]u8', found '*const [5:0]u8'
    foo("hello");
        ^~~~~~~
note: cast discards const qualifier
note: parameter type declared here
fn foo(s: []u8) void {
          ^~~~
```

| Pattern | Cost in Zig |
| --- | --- |
| Allocate, use, free in one scope | Easy: `defer` on the next line |
| Return owned memory | Easy, but ownership is a comment; `errdefer` on every path before the return |
| Many short-lived objects per request | Easy and fast: an arena per request |
| Store a pointer into a growable container | A latent bug; opt-in `lockPointers` in 0.17 |
| Shared ownership (two owners, last one frees) | Hand-written reference counting |
| Graphs with arbitrary lifetimes | Arena for the whole graph, or indices plus a free list |
| Closures over runtime state | Not in the language: context struct + function |
| Cleanup on panic | Impossible; panics abort |
| Proving no use-after-free | Impossible in the language; tests with `SafeAllocator` and fuzzing |
| Bounded stack | Impossible to check today (#157) |

The design bet is stated in the *Zen*: "Runtime crashes are better than bugs. Compile errors are better than runtime crashes." Zig gets as many bugs as it can into the first category with safe modes and debug allocators, and few into the second.

## 18. Rosetta: six small tasks

**1. In-place map.** Mutation through a pointer capture; no allocation. The "uniquely held" part cannot be stated. **(sketch)**, after the reference's `for` example:

```zig
fn doubleAll(xs: []i32) void {
    for (xs) |*x| x.* *= 2;         // overflow panics in debug/safe, wraps unchecked in fast
}
```

Memory: none allocated. Any other slice aliasing `xs` sees the change.

**2. Call a closure twice.** No closures; the captured heap value becomes a field of a context struct. **(sketch)**:

```zig
const Scale = struct {
    factors: []const i32,            // the "captured" heap value; Scale does not own it
    fn call(self: Scale, x: i32) i32 { return x * self.factors[0]; }
};

fn applyTwice(f: anytype, x: i32) i32 {   // static dispatch: one copy of applyTwice per F
    return f.call(f.call(x));
}

const factors = try gpa.dupe(i32, &.{3});
defer gpa.free(factors);
_ = applyTwice(Scale{ .factors = factors }, 2);   // 18; calling twice is free, nothing is consumed
```

Memory: `Scale` is two words on the stack. If `factors` were freed before the call, it would compile and read freed memory.

**3. Tree with parent pointers.** Cycles are free to build; free the whole tree with one arena. **(sketch)**:

```zig
const Node = struct {
    parent: ?*Node,
    children: std.ArrayList(*Node) = .empty,
    value: u32,
};

fn build(arena: std.mem.Allocator) !*Node {
    const root = try arena.create(Node);
    root.* = .{ .parent = null, .value = 0 };
    for (1..4) |i| {
        const child = try arena.create(Node);
        child.* = .{ .parent = root, .value = @intCast(i) };
        try root.children.append(arena, child);
    }
    return root;
}

var arena: std.heap.ArenaAllocator = .init(gpa);
defer arena.deinit();                        // frees every node and every children buffer at once
const root = try build(arena.allocator());
_ = root.children.items[0].parent.?.value;  // walk up: 0
```

Memory: one arena; no per-node free, no cycle problem. Freeing one subtree early is not possible with an arena; with a general allocator it would be a manual post-order walk, and any parent pointer still held would dangle.

**4. Open a file, use it, guarantee it is closed.** `defer` runs on the error path too. **(sketch)**; `file.reader(io, &buf)` and `Dir.openFile(io, …)` are the 0.17.1 signatures, but the `.interface` field name of `File.Reader` is unverified:

```zig
fn firstLine(io: std.Io, gpa: std.mem.Allocator, path: []const u8) ![]u8 {
    const file = try std.Io.Dir.cwd().openFile(io, path, .{});
    defer file.close(io);                    // runs whether the next lines succeed or fail

    var buf: [4096]u8 = undefined;
    var fr = file.reader(io, &buf);
    const line = try fr.interface.takeDelimiterExclusive('\n'); // may fail: close still runs
    return gpa.dupe(u8, line);               // copy out: `line` points into `buf`, which dies here
}
```

Memory: `buf` is on the stack; the result is heap, owned by the caller. A panic in the middle would not close the file (no unwinding), but the process is then gone.

**5. Share a large immutable value between two concurrent tasks.** Pass a `[]const u8`; nothing is copied, nothing is counted, and liveness is the `await`. **(sketch)**, after the 0.16 `Group` example:

```zig
fn count(data: []const u8, needle: u8, out: *usize) void {
    out.* = std.mem.countScalar(u8, data, needle);   // function name unverified for 0.17.1
}

const data = try std.Io.Dir.cwd().readFileAlloc(io, "big.txt", gpa, .unlimited);
defer gpa.free(data);                         // must run after both tasks finish

var a: usize = 0;
var b: usize = 0;
var group: std.Io.Group = .init;
defer group.cancel(io);
group.async(io, count, .{ data, 'a', &a });   // copies the slice header (ptr, len), not the bytes
group.async(io, count, .{ data, 'b', &b });
try group.await(io);
```

Memory: one heap buffer shared by both tasks. Correctness depends on declaration order: `defer group.cancel(io)` is declared after `defer gpa.free(data)`, so it runs first. Swap them and the tasks may read freed memory; it would compile. A task that wrote to `data` (after a `@constCast`) would be a data race, also unchecked.

**6. Use after free / use after move.** Accepted by the compiler; caught at run time only by a debug allocator, and only probably. **(sketch)**:

```zig
test "use after free" {
    const gpa = std.testing.allocator;       // a SafeAllocator
    const p = try gpa.create(u32);
    p.* = 1;
    gpa.destroy(p);
    p.* = 2;                                  // compiles. SafeAllocator: memory is not reused, so this
                                              // "will segmentation fault or [is] eventually detected and panic".
                                              // With smp_allocator in fast mode: silent corruption.
}

test "use after move" {
    var a: std.ArrayList(u8) = .empty;
    try a.append(std.testing.allocator, 1);
    var b = a;                                // "move" is a copy; `a` is still usable
    b.deinit(std.testing.allocator);
    a.deinit(std.testing.allocator);          // compiles; SafeAllocator: double free → panic or segfault
}
```

The only variant the compiler rejects is the trivial stack case from §4 (`return &x;` → "returning address of expired local variable 'x'").

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| **Allocator as an explicit value** (a vtable interface passed as an argument) | Every allocation is visible at the call site; callers choose arenas, pools, fixed buffers or failing allocators; testable OOM | Every signature carries it; the vtable call blocks inlining unless devirtualized; in a functional language with immutable values most allocations are implicit, so this would apply to an explicit-region subset at most |
| **Unmanaged containers** (allocator passed per method, not stored) | Smaller structs, static initialization, no "which allocator?" field | More arguments; wrong-allocator bugs need a run-time check |
| **`defer` / `errdefer`** | Cleanup next to acquisition; no hidden calls; works without destructors | Pairing is unchecked; forgetting compiles; no cleanup on panic. A linear or must-consume type could check the pairing statically |
| **"Deallocation must succeed"** as a rule | Makes `defer` composable | Release operations that can genuinely fail (flush on close) need a separate, explicit step |
| **OOM as a typed error** | Allocation failure is handled, not fatal; works without overcommit | Every allocating function is fallible; with an effect system this is one more row entry rather than a return type |
| **Safety checks per build mode** (checked in debug/safe, unchecked in fast) | Cheap production code, loud development builds | The same program has two semantics; a proof about the checked build says nothing about the unchecked one unless the checks are proven redundant |
| **Debug allocator that never reuses memory** | Turns most heap use-after-free and double free into crashes in tests | 2× memory or more; only catches what tests exercise |
| **Opt-in pointer-stability locks** (`lockPointers`) | Catches invalidation of element pointers in debug | Opt-in, run time only; a borrow checker states the same thing statically |
| **Static allocation at startup** (TigerBeetle) | No allocation after init: no use-after-free from reuse, predictable latency | Every limit fixed in advance; needs a design where all memory is known up front; enforced by assertion, not type |
| **Comptime as a checked interpreter** with frozen comptime data | Compile-time values land in rodata, never freed, never dangling | Needs a rule for when mutable compile-time memory may cross into run time |
| **Arena-per-scope as the default lifetime tool** | Graphs and cycles cost nothing; one free | Memory held until the arena dies; no per-object reclamation; region inference or region types could make this checked |
| **Closures as copied argument tuples** (`io.async(f, args)`) | Explicit capture, no hidden allocation | No lexical capture; pointers in the tuple are unchecked |
| **Stackless coroutine frames in caller-provided buffers** (proposal #23446) | Frame size known at comptime; frames can live anywhere | Needs a closed call graph (restricted function pointers, #23367) and no unbounded recursion |

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [effects.md](effects.md#stdio-as-a-capability) lists the `std.Io` implementations as "`Io.Threaded`, `Io.Evented`, `io_uring`, GCD and `Io.failing`". In 0.17.1 `Io.Evented` is not a separate implementation: it is an alias that selects `Io.Uring` on Linux, `Io.Kqueue` on the BSDs and `Io.Dispatch` (GCD) on Apple targets, and is `void` where fibers are unsupported (`std/Io.zig`).
- [effects.md](effects.md#stdio-as-a-capability) says "The sources read say nothing beyond the `Io.Evented` and concurrency implementations above; no separate `async` language feature is described for 0.17.1." That is right about the language, but std does have the task API: `io.async`, `io.concurrent`, `Future(T)` with `await`/`cancel`, `Group`, `Queue(T)`, `Select`, `Batch`, and cancelation via `error.Canceled` (0.16.0 notes, *I/O as an Interface*); the `async`/`await` keywords were removed in 0.15.
- [runtime.md](runtime.md#allocators-as-explicit-parameters) says "`main` gets an arena from `std.process.Init`". It gets both an `arena` (`*std.heap.ArenaAllocator`) and a `gpa` (`Allocator`): `SafeAllocator` in debug/safe, otherwise `c_allocator`, `wasm_allocator` or `smp_allocator` (`std/start.zig`, `std/process.zig`).
- Not a page, but the brief: `DebugAllocator` was itself deprecated in **0.17.0** in favor of `std.heap.SafeAllocator`, `std.testing.allocator` is now a `SafeAllocator`, and `StackFallbackAllocator` was renamed `BufferFirstAllocator` (0.17.0 notes). The 0.17.1 language reference is stale on this: its *Memory* section still calls `std.testing.allocator` "a global FixedBufferAllocator" and recommends `DebugAllocator`, while its own leak-report output prints `[SafeAllocator]`.
- Also stale in the 0.17.1 reference, not in these pages: *Pass-by-value Parameters* still says Zig "may choose to copy and pass by value, or pass by reference", although issue #5973 was closed with the statement that this optimization was removed during the 0.16.0 cycle.

## Sources

- Language reference 0.17.1, read in full for: Memory, Choosing an Allocator, Where are the bytes?, Heap Allocation Failure, Recursion, Lifetime and Ownership, Illegal Behavior (and every subsection), Optimization Mode, Single Threaded Builds, Pointers, volatile, Alignment, allowzero, Sentinel-Terminated Pointers, Slices, Sentinel-Terminated Slices, defer, errdefer, unreachable, Pass-by-value Parameters, Result Location Semantics / Result Types / Result Locations, void, undefined, Report Memory Leaks, Thread Local Variables, Locally-Scoped Global Variables, for, Atomics, Async Functions, C Pointers, Exporting a C Library, Zen: https://ziglang.org/documentation/0.17.1/
- Language reference master (0.18.0-dev), section list compared: https://ziglang.org/documentation/master/
- 0.17.0 release notes: StackFallbackAllocator → BufferFirstAllocator, SafeAllocator Introduced (design and benchmark), ArrayList Pointer Stability, `debug.SafetyLock` shared locking, `fmt.allocPrint` → `Allocator.print`, `std.zon.parse` arena, managed bit sets deprecated, `lang.Optimize` renames: https://ziglang.org/download/0.17.0/release-notes.html
- 0.16.0 release notes: I/O as an Interface, Future, Group, Cancelation, Batch, Sync Primitives, Forbid Trivial Local Address Returned from Functions, Forbid Pointers in Packed Structs and Unions, `heap.ArenaAllocator` thread-safe and lock-free, `heap.ThreadSafe` Allocator removed, Migration to "Unmanaged" Containers, Thread.Pool removed, For-loop safety-check codegen: https://ziglang.org/download/0.16.0/release-notes.html
- 0.15.1 release notes: async and await keywords removed, arithmetic on undefined, Writergate (buffer in the interface), De-Genericify Linked Lists, ArrayList unmanaged by default, Removal of BoundedArray: https://ziglang.org/download/0.15.1/release-notes.html
- 0.14.0 release notes: DebugAllocator (rename of GeneralPurposeAllocator, benchmark), SmpAllocator (design, benchmark), Allocator `remap`, Runtime Page Size, Embracing Unmanaged-Style Containers, `Allocator.ptr` comparison is IB: https://ziglang.org/download/0.14.0/release-notes.html
- Devlog 2026 ("Pointer Stability for ArrayLists", 2026-08-27; "io_uring and Grand Central Dispatch std.Io implementations landed", 2026-02-13): https://ziglang.org/devlog/2026/
- Devlog 2025 ("No-Libc Zig Now Outperforms Glibc Zig", 2025-02-07): https://ziglang.org/devlog/2025/
- Std source at tag 0.17.1 (https://codeberg.org/ziglang/zig/src/tag/0.17.1/lib/std): `mem/Allocator.zig` (VTable, `free`, `destroy`, `failing`), `heap.zig` (allocator list, `c_allocator`, `page_allocator`, `smp_allocator`, `wasm_allocator`, deprecations), `heap/SafeAllocator.zig` (guarantees, design, Options, `init`/`deinit`), `heap/ArenaAllocator.zig`, `heap/FixedBufferAllocator.zig`, `heap/BufferFirstAllocator.zig`, `heap/memory_pool.zig`, `heap/SmpAllocator.zig`, `testing.zig` (`allocator`, `io`, `checkAllAllocationFailures`), `start.zig` (Juicy Main allocator selection), `process.zig` (`Init`), `Io.zig` (VTable, `async`, `Group`, `Select`, `Evented` alias), `Io/Threaded.zig` (`async`, OOM fallback, limits), `Io/Uring.zig` (fiber allocation size), `Io/fiber.zig` (supported arches, context switch), `Io/Dir.zig` (`openFile`, `readFileAlloc`), `Io/File.zig` (`close`, `reader`), `Thread.zig` (`spawn`, `default_stack_size`), `atomic.zig` (`Value`), `array_list.zig` (`lockPointers`), `debug.zig` (`SafetyLock`), `DoublyLinkedList.zig` (intrusive node, test)
- GitHub issues: #23446 stackless coroutines as low-level primitives (open, proposal): https://github.com/ziglang/zig/issues/23446; #23367 restricted function types (accepted): https://github.com/ziglang/zig/issues/23367; #157 builtin for maximum stack size (accepted, open): https://github.com/ziglang/zig/issues/157; #23528 runtime safety for dangling stack pointers (accepted, open): https://github.com/ziglang/zig/issues/23528; #5973 hidden pass-by-reference footguns (closed 2026-04-28): https://github.com/ziglang/zig/issues/5973; #12251 result location aliasing (closed, superseded): https://github.com/ziglang/zig/issues/12251
- Codeberg issue #32009 "remove result pointers from the language" (open, accepted, 2026-04-22), read via the Codeberg API: https://codeberg.org/ziglang/zig/issues/32009
- TigerBeetle `src/static_allocator.zig`: https://github.com/tigerbeetle/tigerbeetle/blob/main/src/static_allocator.zig; TigerStyle (static allocation, limits, recursion, assertions): https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md
- Local: [overview.md](overview.md), [type-system.md](type-system.md), [metaprogramming.md](metaprogramming.md), [effects.md](effects.md), [runtime.md](runtime.md), [tooling.md](tooling.md), [../../concepts.md](../../concepts.md)

Not verified: the `File.Reader.interface` field name and `std.mem.countScalar` in 0.17.1 (Rosetta 4 and 5); whether any by-reference parameter passing remains in 0.17.1 after PRO's removal; whether `SafeAllocator` catches reads (not only writes) after free; status of the `noalias` safety-check proposal #476. None of the **(sketch)** examples were compiled.
