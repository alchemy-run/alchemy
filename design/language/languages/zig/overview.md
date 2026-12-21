# Zig

> A systems language for C's niche, built around one idea: **`comptime`**, ordinary Zig code that the compiler runs while compiling, with types as values it can inspect and build. Generics, reflection, format strings and serializers are all library code written that way.

Made by Andrew Kelley and the Zig Software Foundation · first release 0.1.1 (2017-10-17), current release **0.17.1** (2026-11-02), master `0.18.0-dev` · compiles to native code for every major OS and CPU, WebAssembly and SPIR-V · **pre-1.0**: every release still breaks code (0.16 rewrote I/O, 0.17 changed `@bitCast` and removed `@cImport`).

Labels: **(real)** is copied or lightly abridged from the cited source; **(sketch)** was written for this page and not compiled. Pages in this folder are linked for evidence.

## The pitch in one program

A CSV writer derived from any struct type, with no macro, no `derive` annotation and no runtime reflection. **(sketch)**, against the 0.17.1 reference and std signatures.

```zig
const std = @import("std");

// A generic type is an ordinary function that takes a type and returns one.
fn Table(comptime Row: type) type {
    const info = @typeInfo(Row).@"struct"; // reflection: the fields, as plain data

    // A constraint is just code: this check runs in the compiler.
    for (info.field_names, info.field_types) |name, F| switch (@typeInfo(F)) {
        .int, .float => {},
        else => @compileError("Table: field '" ++ name ++ "' is " ++ @typeName(F) ++ ", not a number"),
    };

    return struct {
        rows: []const Row,

        // Computed once per Row, by the compiler: "id,celsius,humidity" ends up as a constant.
        const header = blk: {
            var s: []const u8 = "";
            for (info.field_names, 0..) |name, i| s = if (i == 0) name else s ++ "," ++ name;
            break :blk s;
        };

        pub fn writeCsv(self: @This(), w: *std.Io.Writer) !void {
            try w.print("{s}\n", .{header});
            for (self.rows) |row| {
                // Unrolled per field at compile time; `name` is a constant in each copy.
                inline for (info.field_names, 0..) |name, i| {
                    try w.print("{s}{d}", .{ if (i == 0) "" else ",", @field(row, name) });
                }
                try w.writeAll("\n");
            }
        }
    };
}

const Reading = struct { id: u32, celsius: f32, humidity: u8 };

pub fn main(init: std.process.Init) !void {
    var buf: [4096]u8 = undefined;
    var out = std.Io.File.stdout().writer(init.io, &buf);
    const t: Table(Reading) = .{ .rows = &.{ .{ .id = 1, .celsius = 21.5, .humidity = 40 } } };
    try t.writeCsv(&out.interface);
    try out.interface.flush();
}
// Table(struct { name: []const u8 }) fails to compile:
//   error: Table: field 'name' is []const u8, not a number
```

`Table` is called with a type, runs in the compiler, inspects `Reading`'s fields as data, rejects unsupported field types with a message it wrote itself, and returns a new type whose header string and per-field loop were computed before the program existed. The emitted `writeCsv` contains three `print` calls and no reflection. In TypeScript this needs a code generator, in Rust a procedural macro crate, in C++ templates or C++26 static reflection; here it is one function in the same language as the rest of the program.

## What makes it different

### The compiler runs ordinary code, and checks it while it does

Any expression whose inputs are known at compile time can be evaluated there, using the same functions and standard library. Namespace-level initializers are always evaluated at compile time; elsewhere `comptime` asks for it. **(real)**, language reference 0.17.1, *Compile-Time Expressions*:

```zig
fn fibonacci(index: u32) u32 {
    //if (index < 2) return index;
    return fibonacci(index - 1) + fibonacci(index - 2);
}

test "fibonacci" {
    try comptime expectEqual(13, fibonacci(7));
}
```

```text
error: overflow of integer type 'u32' with value '-1'
    return fibonacci(index - 1) + fibonacci(index - 2);
                     ~~~~~~^~~
note: called at comptime here (7 times)
```

With the base case restored, the same function runs at run time too. At compile time every operation the language calls *Illegal Behavior* (overflow, out-of-bounds, reaching `unreachable`) is a compile error with a "called at comptime here" trace, even kinds that go unchecked at run time. Termination is not checked: evaluation stops after 1000 backward branches unless `@setEvalBranchQuota` raises it ([metaprogramming](metaprogramming.md#branch-quota)).

### Types are values, so generics are functions

`type` is a type. A parameter marked `comptime` must be known at the call site, and a branch on it that is not taken is never analyzed. **(real)**, abridged, reference, *Compile-Time Parameters*:

```zig
fn max(comptime T: type, a: T, b: T) T {
    if (T == bool) return a or b;     // decided at compile time
    return if (a > b) a else b;       // never analyzed when T is bool
}
```

Without the `bool` branch, `max(bool, true, false)` fails with `error: operator > not allowed for type 'bool'`, reported inside `max`. The reference calls this "compile-time duck typing": a generic body is checked only for the arguments it is called with ([type-system](type-system.md#generics-via-comptime)). Generic containers are functions returning a `struct`, memoized so `List(i32) == List(i32)`.

### Reflection returns data, and new types are built from data

`@typeInfo(T)` returns a tagged union of plain data; `@Struct`, `@Enum`, `@Int`, `@Fn` and friends (since 0.16) build types from the same shape. TypeScript's `Partial<T>` is a loop. From [metaprogramming](metaprogramming.md#mapped-types-partial-pick-omit-renaming) **(sketch)**:

```zig
fn Partial(comptime T: type) type {
    const info = @typeInfo(T).@"struct";
    const types = blk: {
        var t: [info.field_names.len]type = undefined;
        for (info.field_types, 0..) |F, i| t[i] = ?F;  // each field becomes optional
        break :blk t;
    };
    return @Struct(.auto, null, info.field_names, &types, &@splat(.{}));
}

const User = struct { id: u64, name: []const u8 };
const UserPatch = Partial(User);       // struct { id: ?u64, name: ?[]const u8 }
```

The standard library is built this way: `std.MultiArrayList(T)` stores one array per field and `people.items(.age)` returns a `[]u8` column, where `.agee` is a compile error ([metaprogramming](metaprogramming.md#from-another-struct-stdmultiarraylist-struct-of-arrays)). Reified types carry only fields, never methods.

### A format string is a program the compiler runs

`print`'s format string is a `comptime` parameter. std parses it during compilation, checks each placeholder against the arguments, and emits only the writes. **(real)**, reference, *Case Study: print in Zig* (paths shortened):

```zig
print("here is a string: '{s}' here is a number: {}\n", .{
    a_string,
    a_number,
    a_number,
});
```

```text
Writer.zig:822:18: error: unused argument in 'here is a string: '{s}' here is a number: {}
            1 => @compileError("unused argument in '" ++ fmt ++ "'"),
```

No compiler special case produces that error: it is an `@compileError` in std, which fires only if the branch holding it is analyzed. The cost shows here too: the error points into std, with a "referenced by" trail back to the caller.

### `inline` turns a runtime value into compile-time cases

An `inline else` prong is generated once per possible value, so a runtime tag becomes a constant inside each copy, while the compiler still checks the switch covers every case. **(real)**, reference, *Inline Switch Prongs*:

```zig
const U = union(enum) {
    a: u32,
    b: f32,
};
fn getNum(u: U) u32 {
    switch (u) {
        // `num` is runtime-known; `tag` is comptime-known in each generated prong
        inline else => |num, tag| {
            if (tag == .b) {
                return @intFromFloat(num);
            }
            return num;
        },
    }
}
```

This is the bridge `std.json`, `std.meta.eql` and similar derivations use to reflect on whichever variant is live ([metaprogramming](metaprogramming.md#runtime-value--comptime-value-inline-prongs)).

### Errors are values, and the compiler infers which ones

`E!T` is an *error union*: a result that is either an error from the set `E` or a `T`. `try` propagates, `catch` handles, and leaving `E` off makes the compiler infer the set. From [effects](effects.md#error-sets-and-error-unions) **(sketch)**:

```zig
fn parse(s: []const u8) !u32 {         // inferred: error{ Empty, BadDigit, Overflow }
    if (s.len == 0) return error.Empty;
    var n: u32 = 0;
    for (s) |c| n = try std.math.add(u32, try std.math.mul(u32, n, 10), try digit(c));
    return n;
}

const v = parse(input) catch |err| switch (err) {
    error.Empty, error.BadDigit => 0,
    error.Overflow => std.math.maxInt(u32),   // leaving a case out is a compile error
};
```

An unhandled error union is a compile error, `errdefer` runs cleanup only on the error path, and a failing `main` prints an *error return trace*: every `try` the error passed through, recorded nearly for free.

### Nothing allocates or does I/O unless you hand it the means

There is no default allocator and, since 0.16, no ambient I/O. Code that allocates takes a `std.mem.Allocator`; code that blocks takes a `std.Io`. `main` receives both. **(real)**, reference, *Report Memory Leaks*, and its output:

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
[SafeAllocator] (err): leaked [addr: 7d9d890fc010, len: 132 (0x84) align: 4] allocated at: ...
1 tests leaked memory.
```

Freeing is manual (`defer` on the next line), out-of-memory is an ordinary error, and swapping in an arena, a fixed buffer or a failing allocator is passing a different value ([memory](memory.md#3-who-frees-and-when), [runtime](runtime.md#allocators-as-explicit-parameters)).

### Safety checks are a build setting

Overflow, bounds, null unwrap and bad casts panic in the `debug` and `safe` modes and are unchecked in `fast` and `small` (names since 0.17). Wrapping and saturating arithmetic have their own operators. **(sketch)**:

```zig
var x: u8 = 255;
x += 1;                    // debug/safe: panic "integer overflow"; fast/small: unchecked
const w = x +% 1;          // wrapping, always defined
const s = x +| 1;          // saturating: 255
{ @setRuntimeSafety(false); x += 1; }   // opt one block out: unchecked even in debug
```

Use-after-free, dangling pointers and data races are not checked in any mode ([memory](memory.md#4-static-vs-runtime-what-is-checked-when)).

### Every target from every host, and C is a peer

Zig ships libc sources and headers for its targets, so cross-compiling needs no separate toolchain, and the build description is a Zig program ([tooling](tooling.md#buildzig-is-zig)). C functions are declared and called directly. **(real)** commands from [runtime](runtime.md#cross-compilation); declaration from the reference, *C Variadic Functions*:

```zig
// $ zig build-exe hello.zig -target aarch64-linux
// $ zig build-exe hello.c -lc -target x86_64-linux-musl   (static; musl built from source)
pub extern "c" fn printf(format: [*:0]const u8, ...) c_int;  // [*:0]: zero-terminated, so an unterminated array is a type error
```

### What surprises newcomers

Each of these compiles in most languages and fails in Zig. Messages from the reference **(real)** except where marked:

```zig
fn foo() i32 { return 1234; }
test { foo(); }                // error: value of type 'i32' ignored
const pi = 3.14;
test { var pi: i32 = 1234; }   // error: local variable shadows declaration of 'pi'
fn bar() void { const y = 1; } // unused local constant: error (exact wording unverified)
fn makeAdder(n: i32) *const fn (i32) i32 {
    return struct { fn add(x: i32) i32 { return x + n; } }.add;  // no closures: cannot capture runtime `n` (sketch)
}
```

There is also no operator overloading, no exceptions, no destructors and no hidden control flow: a call is the only thing that calls a function. Code nobody references is not type-checked at all ([metaprogramming](metaprogramming.md#lazy-analysis)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Generics, reflection, derivation and DSLs in one language | `comptime` runs ordinary code over types as values | Generic code is checked only per instantiation; signatures say nothing about what `T` must be |
| Compile-time-checked format strings, CLI parsers, SQL binds | Libraries parse `comptime` strings and call `@compileError` | Errors come from inside the library, with a reference trail |
| Every allocation and blocking call visible at the call site | `Allocator` and `std.Io` are explicit parameters | Every allocating function takes an allocator and returns `!T`; every caller writes `try` |
| Predictable code, no GC, C-level control of layout | Unboxed values, `packed`/`extern` layouts, manual memory | Use-after-free and data races are unchecked; ownership lives in doc comments |
| Cheap fast builds and loud debug builds | Safety checks per build mode | Two semantics for one program; `fast` is unchecked |
| Cross-compilation and C interop out of the box | Bundled libc sources, C ABI types, `extern`/`export` | `[*c]` pointers and translated headers bring C's looseness with them |
| A small language to read | No macros, no overloading, no hidden calls | More explicit code to write: no closures, no RAII, no traits |

## Where it falls short

- Pre-1.0: each release breaks code, and tutorials from 0.14–0.15 often no longer compile ([assessment](assessment.md)).
- Generic and dead code is not checked until something uses it; a typo in an uncalled generic compiles ([metaprogramming](metaprogramming.md#lazy-analysis)).
- `anytype` and `comptime T: type` declare no contract, so docs and editors cannot say what a parameter must support ([type-system](type-system.md#anytype-and-its-trade-offs)).
- Compile-time code is not guaranteed to terminate; a fuel quota stops it instead ([metaprogramming](metaprogramming.md#branch-quota)).
- Types built by reflection cannot have methods, and error sets cannot be built at all ([metaprogramming](metaprogramming.md#6-limits)).
- No lifetime checking: use-after-free, dangling pointers and data races compile and are caught only by debug allocators, if at all ([memory](memory.md#13-what-can-still-go-wrong)).
- No language-level async since 0.11; concurrency is a library over `std.Io`, and stackless coroutines are only a proposal ([memory](memory.md#10-effects-continuations-and-async)).
- No effect or capability tracking in types: a function taking `std.Io` says so, but nothing checks that one without it does no I/O through a global ([effects](effects.md#stdio-as-a-capability)).

## Try reading this

A word-frequency counter as typical 0.17 code: a file doc comment, explicit allocator and I/O, `defer`/`errdefer`, an unmanaged hash map, an error union `main`, and a doctest. **(sketch)**, against the 0.17.1 std source.

```zig
//! wordfreq: print the ten most frequent words in a file.
const std = @import("std");
const Allocator = std.mem.Allocator;

const Count = struct { word: []const u8, n: u32 };

/// Counts the words in `text`, most frequent first.
/// Words borrow from `text`; the caller frees the returned slice with `gpa`.
pub fn countWords(gpa: Allocator, text: []const u8) ![]Count {
    var map: std.StringHashMapUnmanaged(u32) = .empty;
    defer map.deinit(gpa);

    var words = std.mem.tokenizeAny(u8, text, " \t\r\n.,;:!?\"()");
    while (words.next()) |word| {
        const entry = try map.getOrPut(gpa, word);
        if (!entry.found_existing) entry.value_ptr.* = 0;
        entry.value_ptr.* += 1;
    }

    const counts = try gpa.alloc(Count, map.count());
    var it = map.iterator();
    var i: usize = 0;
    while (it.next()) |e| : (i += 1) counts[i] = .{ .word = e.key_ptr.*, .n = e.value_ptr.* };
    std.mem.sort(Count, counts, {}, moreFrequent);
    return counts;
}

fn moreFrequent(_: void, a: Count, b: Count) bool {
    return a.n > b.n or (a.n == b.n and std.mem.lessThan(u8, a.word, b.word));
}

pub fn main(init: std.process.Init) !void {
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    if (args.len != 2) {
        std.log.err("usage: {s} FILE", .{args[0]});
        return error.Usage;
    }

    const text = try std.Io.Dir.cwd().readFileAlloc(init.io, args[1], init.gpa, .unlimited);
    defer init.gpa.free(text);
    const counts = try countWords(init.gpa, text);
    defer init.gpa.free(counts);

    var buf: [4096]u8 = undefined;
    var out = std.Io.File.stdout().writer(init.io, &buf);
    for (counts[0..@min(10, counts.len)]) |c| {
        try out.interface.print("{d:>6} {s}\n", .{ c.n, c.word });
    }
    try out.interface.flush();
}

test countWords {
    const counts = try countWords(std.testing.allocator, "the cat. The cat sat; the end");
    defer std.testing.allocator.free(counts);
    try std.testing.expectEqualStrings("cat", counts[0].word);
    try std.testing.expectEqual(2, counts[0].n);
}
```

`test countWords` is a *doctest*: named after a declaration, it appears in that declaration's generated docs. `std.testing.allocator` fails the test if anything leaks. "The" and "the" count separately, so "cat" (2) sorts before "the" (2) and "The" (1).

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the 0.17.1 surface syntax, with code: lexical rules, literals, types, control flow, operators, builtins, grammar fragments |
| [assessment](assessment.md) | The research assessment: version notes, core ideas, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Integers, structs, enums, tagged unions, optionals, pointers and slices, generics via `comptime`, `anytype`, packed layouts, safety checks |
| [metaprogramming](metaprogramming.md) | Reflection and reification, mapped and derived types, compile-time execution and its limits, runtime reflection, DSLs built on `comptime` |
| [effects](effects.md) | Error sets and error unions, and `std.Io` as an explicitly passed capability |
| [runtime](runtime.md) | Allocators, cross-compilation, the self-hosted and LLVM backends, incremental compilation |
| [memory](memory.md) | The manual memory model: allocators, `defer`/`errdefer`, what is checked when, aliasing, async tasks, concurrency, what can still go wrong |
| [tooling](tooling.md) | `build.zig` as a Zig program, packages in `build.zig.zon`, C translation as a package |
