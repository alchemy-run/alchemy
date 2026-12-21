# Zig: type system

Version 0.17.1 unless noted. Back to [overview](overview.md). Reflection and reification of these types live in [metaprogramming.md](metaprogramming.md); error unions in [effects.md](effects.md).

---

## Values and data

Every kind of type is one variant of `std.lang.Type`, the union `@typeInfo` returns (full definition in [metaprogramming.md](metaprogramming.md#reflection-data-stdlangtype)):

```zig
// std.lang.Type (0.17.1), abridged
pub const Type = union(enum) {
    type, void, bool, noreturn,
    int: Int, float: Float, pointer: Pointer, array: Array,
    @"struct": Struct, optional: Optional, error_union: ErrorUnion,
    error_set: ErrorSet, @"enum": Enum, @"union": Union, @"fn": Fn,
    @"opaque": Opaque, vector: Vector, enum_literal, comptime_int, ...
};
```

Keyword-named variants need `@"..."` quoting. `type` itself is a type: types are values, but only at comptime ([overview idea 2](assessment.md#2-types-are-values)).

## Integers, floats, `comptime_int`

| Thing | Detail |
| --- | --- |
| Arbitrary-width ints | `@Int(.unsigned, 18) == u18`; widths up to 65535 |
| `comptime_int` | Arbitrary precision; coerces to `u8` only if the value fits |
| Floats | `f16`, `f32`, `f64`, `f80`, `f128` |

A width-indexed type family is an ordinary function:

```zig
// std.meta (0.17.1), verbatim
pub fn Float(comptime bit_count: u8) type {
    return switch (bit_count) {
        16 => f16, 32 => f32, 64 => f64, 80 => f80, 128 => f128,
        else => @compileError("invalid float bit count"),
    };
}
```

## Structs, enums, tagged unions

```zig
const Event = union(enum) {
    deposited: u64,
    withdrawn: u64,
    closed,

    fn apply(e: Event, balance: u64) !u64 {
        return switch (e) {
            .deposited => |n| balance + n,
            .withdrawn => |n| if (n > balance) error.Insufficient else balance - n,
            .closed => balance,
            // adding a variant makes every switch without `else` a compile error
        };
    }
};
```

| Rule | Detail |
| --- | --- |
| Exhaustiveness | Switches over enums, tagged unions and error sets must be exhaustive unless they have an `else` |
| Non-exhaustive enums | `enum(u8) { a, b, _ }` use the `_` prong instead, which still requires every *named* tag to be handled |
| Labeled switch | `continue :sw next` gives a state machine with predictable jumps |
| Tuples | Each element has its own type (`.{ @as(u32, 1234), true, "hi" }`); tuple types are structural ([metaprogramming.md](metaprogramming.md#other-stdmeta-derivers)) |

## Optionals and error unions

`?T` replaces null pointers. `?*T` is pointer-sized, because address 0 represents null.

```zig
fn find(xs: []const u32, x: u32) ?usize {
    for (xs, 0..) |v, i| if (v == x) return i;
    return null;
}

const i = find(xs, 7) orelse return error.NotFound;
if (find(xs, 7)) |idx| use(idx);
const j = find(xs, 7).?;               // `orelse unreachable`: safety-checked
```

`E!T` is an error union over an inferred or declared error set: see [effects.md](effects.md#error-sets-and-error-unions).

## Pointers and slices

| Form | Meaning |
| --- | --- |
| `[n]T` | Array; `n` must be comptime-known |
| `[]T` | Slice: runtime length |
| `?*T` | Optional pointer, pointer-sized |
| `"GET"` | `*const [3:0]u8`: the **length** (and sentinel) is in the type, the bytes are not |
| `@Pointer(size, attrs, Element, sentinel)` | Builds a pointer type ([metaprogramming.md](metaprogramming.md#construction-builtins-016)) |

Value-dependence stops at comptime: `[n]T` needs a comptime `n`, so runtime lengths are `[]T`.

## Generics via comptime

### `comptime` parameters

A `comptime` parameter must be known at the call site. Inside the function it is a constant the compiler can branch on, and branches that are not taken are never analyzed.

```zig
fn max(comptime T: type, a: T, b: T) T {
    if (T == bool) return a or b;      // decided at compile time
    return if (a > b) a else b;
}

_ = max(u64, 3, 9);
_ = max(bool, true, false);            // the `a > b` branch is never analyzed for bool
```

Each distinct comptime argument produces one specialized function. The reference calls this "compile-time duck typing": a body is type-checked only for the arguments it is actually called with, so without the `T == bool` branch the error would be `operator > not allowed for type 'bool'`.

### Generic data structures are functions returning types

A generic type is a function with comptime parameters that returns an anonymous `struct`. Calls are memoized, so `List(i32) == List(i32)`.

```zig
fn List(comptime T: type) type {
    return struct {
        const Self = @This();
        items: []T,
        len: usize,

        pub fn get(self: Self, i: usize) ?T {
            return if (i < self.len) self.items[i] else null;
        }
    };
}

comptime std.debug.assert(List(i32) == List(i32)); // memoized; @typeName is "file.List(i32)"
```

Types are identified structurally by their *creation site and comptime arguments*, which is how the compiler names and deduplicates them ([memoization](metaprogramming.md#memoization-of-generic-instantiation)).

### `anytype` and its trade-offs

`anytype` infers a parameter's type at each call site. The function is generic, and the "constraint" is whatever its body happens to use.

```zig
fn addFortyTwo(x: anytype) @TypeOf(x) {
    return x + 42;
}

pub fn print(w: *Writer, comptime fmt: []const u8, args: anytype) Error!void {
    if (@typeInfo(@TypeOf(args)) != .@"struct")
        @compileError("expected tuple or struct argument, found " ++ @typeName(@TypeOf(args)));
    ...
}
```

| | Gain | Cost |
| --- | --- | --- |
| Expressiveness | Any type, including tuples like `.{ a, b }`; no trait declarations | No declared contract; the signature says nothing |
| Errors | Precise at the failing line inside the body | Reported deep in library code, with a "referenced by" trail back to the caller |
| Tooling | Simple compiler | Docs and LSP cannot say what `args` must be |
| Checking | Only instantiated paths are checked | A generic body with a typo compiles until someone calls it |

Libraries recover a contract by hand, using `@typeInfo` checks plus `@compileError` at the top of the function. That is a refinement type written as a runtime check that happens to run in the compiler.

## Packed layouts (`bitpack` on master)

A `packed struct` has the exact ABI of its backing integer. Fields are laid out from the least significant bit up, and `@bitCast` reinterprets the whole value. Master (only) renames the keyword to `bitpack`.

```zig
const Flags = packed struct(u8) {      // master: bitpack struct(u8)
    read: bool,
    write: bool,
    exec: bool,
    _pad: u5 = 0,
};

const f: Flags = .{ .read = true, .write = false, .exec = true };
const byte: u8 = @bitCast(f);          // 0b0000_0101; also @backingInt(f) since 0.17.0
```

`@backingInt`/`@fromBackingInt` landed in **0.17.0**, deprecating `@intFromEnum`/`@enumFromInt`. 0.17 also redefined `@bitCast` as a reinterpretation of the *logical bit representation*. That representation exists only for bools, ints, floats, integer-backed enums and packed types, and arrays of those. The new definition is endian-independent, and it no longer allows casting `extern struct` values, which must use `@ptrCast` instead.

| Layout | `ContainerLayout` |
| --- | --- |
| Compiler-chosen | `.auto` |
| C ABI | `.@"extern"` |
| Bit-packed into `backing_integer` | `.@"packed"` |

## Soundness and safety checks

| Check | Behaviour |
| --- | --- |
| `.?` on null | Safety-checked (`orelse unreachable`) |
| Error-set narrowing | `@errorCast` is safety-checked |
| Optimization modes | 0.17 renamed them `debug`, `safe`, `fast`, `small` (formerly `Debug`/`ReleaseSafe`/`ReleaseFast`/`ReleaseSmall`). Only `debug` and `safe` keep safety checks |
| Per block | `@setRuntimeSafety(bool)` overrides the mode |
| At comptime | Every Illegal Behaviour is a compile error, even kinds unchecked at runtime ([metaprogramming.md](metaprogramming.md#comptime-memory-and-its-limits)) |
| Generics | Checked only per instantiation; dead code is unchecked ([lazy analysis](metaprogramming.md#lazy-analysis)) |
| Refinements | None: `u8` is not "1..100" |

## Scorecard

| Dimension | Zig | Note |
| --- | --- | --- |
| Sum types + exhaustiveness | **Strong** | Tagged unions, enums and error sets; adding a variant breaks every `switch` without `else` |
| Null safety | **Strong** | `?T`, no null pointers |
| Generics checked at definition | **None** | Duck typed per instantiation (`anytype`, `comptime T: type`) |
| Value-dependent types | **Partial** | `[n]T` with comptime `n`; no runtime indices, no proofs |
| Refinements | **None** | Hand-written `@compileError` contracts only |
| Layout control | **Strong** | `packed`/`extern`, arbitrary-width ints |
| Memory safety | **Partial** | Checks exist in `debug`/`safe` only |

## What we take

- **Exhaustive `switch`.** Exhaustiveness forces callers to update when a type gains a new variant (or a function a new error: [effects.md](effects.md#what-we-take)).

## What we leave

- **`anytype` duck typing.** Our generics are typed and checked at definition; a constraint is a type (a row, an interface, a refinement), not whatever the body happens to use.

## Sources

- Language reference 0.17.1 (Primitive Types, Integer Literals, Type Coercion: Compile-Time Known Numbers, Generic Data Structures, Tuples, Enum Literals, packed structs, `@bitCast`, `@backingInt`, `@setRuntimeSafety`) and master (`bitpack`, `@fromBackingInt`): https://ziglang.org/documentation/0.17.1/, https://ziglang.org/documentation/master/
- Release notes 0.17.0 (`@backingInt`, `@bitCast` semantics, optimize-mode names): https://ziglang.org/download/0.17.0/release-notes.html
- Devlog 2026 (`@bitCast` semantics): https://ziglang.org/devlog/2026/
- Std source 0.17.1: `lang.zig`, `meta.zig`: https://codeberg.org/ziglang/zig/src/tag/0.17.1/lib/std
