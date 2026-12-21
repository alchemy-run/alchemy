# Zig: syntax

Describes Zig **0.17.1** (2026-11-02); forms that differ on master (`0.18.0-dev`, 2026-12-20) are flagged.
Checked against the [0.17.1 language reference](https://ziglang.org/documentation/0.17.1/), its [PEG grammar](https://ziglang.org/documentation/0.17.1/#Grammar) (fuzzed against the real parser since 0.17), and the [0.17.0](https://ziglang.org/download/0.17.0/release-notes.html) and [0.16.0](https://ziglang.org/download/0.16.0/release-notes.html) release notes.

Labels: **(real)** is copied or lightly abridged from the reference, release notes or std source; **(sketch)** is composed from documented forms and not compiled; **(unverified)** marks a detail not confirmed in those sources. For what the constructs mean and cost, see the [overview](overview.md) and the topic pages.

---

## 1. Lexical structure

### Comments

```zig
// line comment: runs to the end of the line. There are no block comments,
// so every line can be tokenized on its own.
//// four or more slashes: an ordinary comment again

/// doc comment: documents the declaration that follows; consecutive lines merge
const Timestamp = struct {
    /// field doc comment
    seconds: i64, // trailing comment, not a doc comment
};

//! top-level doc comment: documents the enclosing namespace (the file, or a container)
```

A doc comment in an unexpected place is a compile error (`unattached documentation comment`). Same-line doc comments are forbidden by the grammar, so docs map unambiguously to fields. **(real)**, reference *Comments*, grammar `doc_comment`.

### Source encoding and whitespace

| Rule | Detail |
| --- | --- |
| Encoding | UTF-8; invalid sequences are errors anywhere |
| Line terminator | LF only. The *Source Encoding* section forbids ASCII control characters other than LF (so tab and CR), NEL, LS, PS and a BOM, even in comments; `zig fmt` converts such files. The grammar's `skip` rule still lists `\t` and `\r` |
| Layout | Not indentation-sensitive; braces delimit blocks; `zig fmt` is the canonical style |
| Semicolons | Required after expression statements, declarations, and `var`/`const`; not after a block, `if`/`while`/`for`/`switch` statement whose body is a block |
| Operator spacing | A binary operator has whitespace on both sides or on neither (`a + b`, `a+b`; not `a +b`). Grammar: `pre_op_white`/`post_op_white` |
| Trailing commas | Allowed in every list; `zig fmt` puts one item per line when present |

### Identifiers

```zig
const snake_case_value = 1;              // [A-Za-z_][A-Za-z0-9_]*, not a keyword
const @"identifier with spaces" = 0xff;  // @"..." allows any string (also keywords, primitives)
const @"1SmallStep4Man" = 112358;
pub extern "c" fn @"error"() void;
const Color = enum { red, @"really red" };
const color: Color = .@"really red";
_ = @import("std");                      // `_` discards; `@name(...)` is a builtin call
```

**(real)**, reference *String Identifier Syntax*. Primitive type and value names (`u8`, `i7`, `bool`, `true`, `null`, `undefined`, ...) are predeclared and cannot be redeclared except through `@"u8"`.

Naming convention from the reference *Style Guide*: `TitleCase` for types and functions returning `type`, `camelCase` for other functions, `snake_case` for everything else, including namespaces (structs with no fields) and files without top-level fields.

### Keywords

The complete 0.17.1 list (grammar `keyword`). All are reserved; Zig has no contextual keywords.

```text
addrspace  align      allowzero  and        anyframe   anytype    asm
break      callconv   catch      comptime   const      continue   defer
else       enum       errdefer   error      export     extern     fn
for        if         inline     linksection noalias   noinline   nosuspend
opaque     or         orelse     packed     pub        resume     return
struct     suspend    switch     test       threadlocal try       union
unreachable var       volatile   while
```

Master replaces `packed` with `bitpack`. `async`, `await` and `usingnamespace` were removed in 0.15. `suspend`, `resume`, `nosuspend` and `anyframe` are still reserved and parsed, but async functions have not worked since 0.11 ([§11](#11-effects-async-and-concurrency)).

Builtin functions are not keywords: they are `@`-prefixed identifiers (`BUILTINIDENTIFIER <- '@'[A-Za-z_][A-Za-z0-9_]*`). Full list in [§14](#14-metaprogramming-syntax).

## 2. Literals

### Integers

```zig
const decimal_int = 98222;
const hex_int = 0xff;
const another_hex_int = 0xFF;
const octal_int = 0o755;
const binary_int = 0b11110000;
// underscores may be placed between two digits as a visual separator
const one_billion = 1_000_000_000;
const binary_mask = 0b1_1111_1111;
const big_address = 0xFF80_0000_0000_0000;
```

**(real)**, reference *Integer Literals*. No suffixes and no size limit: literals have type `comptime_int` and coerce to a sized type only if the value fits. Use `@as(u32, 5)` or a typed declaration to fix the type.

### Floats

```zig
const floating_point = 123.0E+77;
const another_float = 123.0;
const hex_floating_point = 0x103.70p-5;     // hex mantissa, binary exponent
const lightspeed = 299_792_458.000_000;
const nanosecond = 0.000_000_001;
// no literal for NaN or infinity:
const inf = std.math.inf(f32);
const nan = std.math.nan(f128);
```

**(real)**, reference *Float Literals*. Type `comptime_float` (f128 precision); coerces to any float type, and to an integer type when there is no fractional part.

### Characters and strings

```zig
const c = 'e';                 // comptime_int (a Unicode code point), not a char type
const poo = '\u{1f4a9}';       // 128169
const bytes = "hello";         // *const [5:0]u8: pointer to a 0-terminated array; length in the type
const raw_utf8 = "💯";          // source bytes kept as UTF-8
const invalid = "\xff\xfe";    // any bytes via \xNN
const hello_world_in_c =       // multiline: each line starts with \\; no escapes inside
    \\#include <stdio.h>
    \\
    \\int main(int argc, char **argv) {
    \\    printf("hello world\n");
    \\}
;
```

| Escape | Meaning |
| --- | --- |
| `\n` `\r` `\t` | newline, carriage return, tab |
| `\\` `\'` `\"` | backslash, single quote, double quote |
| `\xNN` | one byte, exactly 2 hex digits |
| `\u{NNNNNN}` | Unicode scalar (≤ `0x10ffff`), UTF-8 encoded, 1+ hex digits |

**(real)**, reference *String Literals*, *Escape Sequences*, *Multiline String Literals*. There is no string type: a string is `[]const u8` by convention, and there is no interpolation (use `std.fmt` / `Writer.print`, [§17](#format-strings)).

### Other values

```zig
true, false                    // bool
null                           // the empty value of any optional ?T
undefined                      // "no meaningful value yet"; coerces to any type
{}                             // the void value (`void{}` was removed in 0.17)
.red                           // enum literal: type @EnumLiteral(), coerces to any enum with a `red` tag
.default, .init(5), .empty     // decl literals (0.14+): `.name` resolves on the result type
error.FileNotFound             // an error value; type error{FileNotFound}
unreachable                    // expression of type noreturn
```

### Aggregate literals

```zig
const message = [_]u8{ 'h', 'i' };       // array; `_` = infer length
const alt: [2]u8 = .{ 'h', 'i' };        // anonymous literal, typed by its result location
const zeros: [10]u16 = @splat(0);        // fill (replaces `**`, removed in 0.17)
const sentinel = [_:0]u8{ 1, 2, 3 };     // [3:0]u8, element [3] == 0
const p = Point{ .x = 1, .y = 2 };       // struct literal
const q: Point = .{ .x = 1, .y = 2 };    // anonymous struct literal
const t = .{ @as(u32, 1), true, "hi" };  // tuple: fields named 0, 1, 2; t[0], t.@"2"
const u: Number = .{ .int = 42 };        // union literal: exactly one field
const v = @Vector(4, i32){ 1, 2, 3, 4 }; // SIMD vector
const empty: []const u8 = &.{};          // empty slice
```

**(sketch)** from reference *Arrays*, *Anonymous Struct Literals*, *Tuples*, *Vectors*. There are no map, set, range, regex, byte-string, duration or symbol literals. Enum literals are the nearest thing to symbols.

## 3. Bindings and declarations

```zig
const x: i32 = 1234;          // immutable binding; type optional
var y: i32 = 5678;            // mutable; must be initialized (`var y: i32;` is a parse error)
var z: i32 = undefined;       // explicitly uninitialized
y += 1;
x += 1;                       // error: cannot assign to constant
```

| Form | Meaning |
| --- | --- |
| `const`/`var` at namespace level | Global lifetime, order-independent, lazily analyzed; initializer is always `comptime` |
| `const`/`var` in a function | Stack; `const` with a comptime-known initializer is comptime-known |
| `comptime var i = 0;` | Every load and store happens in the compiler |
| `threadlocal var n: u32 = 0;` | One instance per thread; cannot be `const` |
| `pub const`, `pub var` | Visible to importing files |
| `export var`, `extern var` | C ABI symbol, defined here or elsewhere |
| `var buf: [4]u8 align(16) linksection(".data") = undefined;` | Alignment and section on a declaration |

**Shadowing is forbidden.** A local may not reuse any name visible from an enclosing scope (`error: local variable shadows declaration of 'pi'`). Separate sibling blocks may reuse a name. **Unused locals and never-mutated `var`s are compile errors**; discard with `_ = x;` or `_ = &x;`.

### Destructuring

```zig
const tuple = .{ 1, 2, 3 };
var x: u32 = undefined;
x, var y: u32, const z = tuple;     // LHS mixes lvalues and new declarations
_, x, _ = tuple;                    // `_` skips an element
const r, const g, const b, const a = rgba;  // arrays and vectors too
const div, const mod = divmod(10, 3);       // fn returning struct { u32, u32 }
```

**(real)**, reference *Destructuring*. Only tuples, arrays and vectors, and only inside a block (not at namespace scope). A `comptime` prefix evaluates the whole destructure in the compiler, making every declared variable a comptime var. No struct or nested destructuring.

### Scope

```zig
const S = struct { var count: i32 = 0; };   // namespace-level `var` inside a function's struct:
fn tick() i32 { S.count += 1; return S.count; }  // a "static local" (reference: Locally-Scoped Global Variables)

const val = blk: {          // labeled block as an expression
    const a = 2;
    break :blk a * 21;
};
```

## 4. Functions

```zig
fn add(a: i8, b: i8) i8 { return a + b; }        // private to the file
pub fn sub(a: i8, b: i8) i8 { return a - b; }    // visible to importers
export fn c_sub(a: i8, b: i8) i8 { return a - b; }   // C ABI symbol
extern "c" fn atan2(a: f64, b: f64) f64;         // resolved at link time; "c" names the library
extern "kernel32" fn ExitProcess(code: u32) callconv(.winapi) noreturn;
inline fn shl1(a: u32) u32 { return a << 1; }    // must inline at every call, or compile error
noinline fn cold() void {}                        // never inlined
fn _start() callconv(.naked) noreturn { while (true) {} }
fn derp() align(16) i32 { return 1234; }          // function alignment
fn abort() noreturn { @branchHint(.cold); while (true) {} }
```

**(real)**, reference *Functions*. Grammar:

```text
FnProto  <- KEYWORD_fn IDENTIFIER? ParamDeclList ByteAlign? AddrSpace? LinkSection? CallConv? EXCLAMATIONMARK? TypeExpr
ParamDecl <- doc_comment? (KEYWORD_noalias / KEYWORD_comptime?) (IDENTIFIER COLON)? ParamType
ParamType <- KEYWORD_anytype / TypeExpr
```

### Parameters

```zig
fn max(comptime T: type, a: T, b: T) T { ... }        // comptime: argument must be compile-time known
fn addFortyTwo(x: anytype) @TypeOf(x) { return x + 42; } // anytype: type inferred per call site
fn copy(noalias dst: []u8, noalias src: []const u8) void { ... } // promise: no aliasing
fn printf(fmt: [*:0]const u8, ...) callconv(.c) c_int;  // C variadic (extern or callconv(.c) only)
fn ignored(_: i32) void {}                             // unnamed parameter
```

| Feature | Zig |
| --- | --- |
| Default arguments | None. Idiom: an options struct with field defaults, called as `f(.{ .verbose = true })` |
| Named arguments | None (same idiom) |
| Overloading | None |
| Implicit parameters | None |
| Parameter mutability | Parameters are immutable; take `*T` to mutate the caller's value |
| Pass-by-value | Structs, unions and arrays may be passed by copy or by reference at the compiler's choice; do not keep the parameter's address |
| Return type | Any type expression, may depend on comptime params (`@TypeOf(x)`, `List(T)`); `!T` infers the error set |

### Calls, methods, function values

```zig
const v = Vec3.init(1, 0, 0);
_ = v.dot(w);                          // method sugar: same as Vec3.dot(v, w)
const Op = *const fn (a: i8, b: i8) i8; // function pointer type
fn doOp(f: Op, x: i8, y: i8) i8 { return f(x, y); }
_ = doOp(add, 5, 6);                   // a function name coerces to a pointer
_ = @call(.always_tail, add, .{ 3, 9 }); // call with a modifier
```

`@call` modifiers: `.auto`, `.never_tail`, `.never_inline`, `.no_suspend`, `.always_tail`, `.always_inline`, `.compile_time`. **(real)**, reference `@call`.

### Lambdas, partial application, pipelines

None. There are no closures over runtime values; an anonymous function is a declaration inside an anonymous struct, and it can see only comptime-known values. **(sketch)**:

```zig
fn makeAdder(comptime n: i32) *const fn (i32) i32 {
    return struct {
        fn add(x: i32) i32 { return x + n; }   // OK: n is comptime
    }.add;
}
```

Runtime state is passed as a context argument (`std.mem.sort(T, items, context, lessThan)`), or copied as an argument tuple (`io.async(f, .{ a, b })`). No pipeline operator; operators are not functions; recursion is ordinary (and tail calls can be forced with `@call(.always_tail, ...)`).

## 5. Types

### Primitive types

```text
i8 u8 i16 u16 i32 u32 i64 u64 i128 u128   isize usize      // fixed and pointer-sized ints
u0 u1 ... u65535, i1 ... i65535                            // any width up to 65535 (`i0` removed in 0.17)
c_char c_short c_ushort c_int c_uint c_long c_ulong c_longlong c_ulonglong c_longdouble
f16 f32 f64 f80 f128
bool  void  noreturn  type  anyerror  anyopaque  comptime_int  comptime_float
```

`noreturn` is the type of `break`, `continue`, `return`, `unreachable` and `while (true) {}`. `anyopaque` is C's `void` behind a pointer. `comptime_int` and `comptime_float` exist only at compile time.

### Type expressions

```zig
?T                    // optional
E!T                   // error union; `!T` in a return type infers E
error{ A, B }         // error set
[N]T  [N:s]T          // array, with sentinel s; N comptime-known
[]T  [:s]T            // slice (ptr + len), sentinel-terminated slice
*T  *const T          // single-item pointer
[*]T  [*:s]T          // many-item pointer (arithmetic, no length)
[*c]T                 // C pointer (translated C only)
*align(4) T  *volatile T  *allowzero T  *addrspace(.gs) T  *align(1:3:1) T  // pointer attributes; the last is a bit-pointer
fn (i32, bool) u8     // function type (a body type: comptime-only); use *const fn for values
@Vector(4, f32)       // SIMD vector
struct { u32, u32 }   // tuple type
struct { ... }  enum { ... }  union { ... }  opaque {}   // container types (§6)
anyframe  anyframe->T // frame types; unusable since async regressed
```

Grammar fragment for prefix type operators:

```text
PrefixTypeOp <- QUESTIONMARK / KEYWORD_anyframe MINUSRARROW
              / (ManyPtrTypeStart / SliceTypeStart) PtrMods / SinglePtrTypeStart SinglePtrMods / ArrayTypeStart
SliceTypeStart   <- LBRACKET (COLON Expr)? RBRACKET
ManyPtrTypeStart <- LBRACKET ASTERISK (LETTERC / COLON Expr)? RBRACKET
ArrayTypeStart   <- LBRACKET !ASTERISK Expr (COLON Expr)? RBRACKET
PtrMod           <- KEYWORD_allowzero / KEYWORD_const / KEYWORD_volatile
```

### Annotations, aliases, coercion

```zig
const a: u16 = some_u8;       // annotation on a binding: implicit widening coercion
const b = @as(u16, some_u8);  // @as: coercion as an expression
const Byte = u8;              // alias: a type is just a comptime value
const Id = enum(u64) { _ };   // the newtype idiom: a non-exhaustive enum over an integer
```

Coercions are implicit only when lossless (int widening, `*T` → `*const T`, `[N]T` pointer → slice, `T` → `?T` and `E!T`, error subset → superset, comptime number that fits). Everything else is an explicit cast builtin: `@intCast`, `@floatCast`, `@truncate`, `@bitCast`, `@ptrCast`, `@alignCast`, `@constCast`, `@volatileCast`, `@errorCast`, `@floatFromInt`, `@intFromFloat`, `@intFromBool`, `@intFromPtr`, `@ptrFromInt`, `@backingInt`, `@fromBackingInt`, `@intFromError`, `@errorFromInt`. Most cast builtins infer their destination from the result location: `const n: u8 = @intCast(big);`.

### Generics, constraints, kinds

```zig
fn List(comptime T: type) type {          // a generic type is a function returning `type`
    return struct { items: []T, len: usize };
}
const Ints = List(i32);                   // memoized: List(i32) == List(i32)

fn sum(xs: anytype) @TypeOf(xs[0]) { ... } // inferred parameter type
```

There are no declared bounds, traits or kinds: `type` is the only kind, and a "constraint" is a `@compileError` inside the body ([type-system](type-system.md#generics-via-comptime)). There are no union or intersection types beyond error-set merge `A || B`, no literal types (enum literals and `comptime_int` are the nearest), and no type-level operators other than ordinary comptime function calls and builtins (`@TypeOf`, `@FieldType`, `@Int`, `@Struct`, ...).

## 6. Data type declarations

Every container type is anonymous; a `const` gives it a name (`@typeName` reports `file.Name`, `file.List(i32)`, or `file.main__struct_786`).

### struct

```zig
const Vec3 = struct {
    x: f32,
    y: f32 = 0,                         // default value
    z: f32,

    pub const zero: Vec3 = .{ .x = 0, .z = 0 };   // declaration (namespace member)
    pub fn dot(self: Vec3, other: Vec3) f32 {     // "method": a fn whose first param is Self
        return self.x * other.x + self.y * other.y + self.z * other.z;
    }
    pub fn scale(self: *Vec3, k: f32) void { self.x *= k; }  // mutating method takes *Self
};
const Self = @This();                    // the enclosing container type
const C = extern struct { a: u8, b: u32 };            // C ABI layout
const Flags = packed struct(u8) { r: bool, w: bool, x: bool, _pad: u5 = 0 }; // bit-exact; master: bitpack
const Empty = struct {};                 // zero-size; a "namespace" when it holds only decls
```

Grammar: `ContainerField <- doc_comment? KEYWORD_comptime? (IDENTIFIER COLON)? TypeExpr ByteAlign? (EQUAL Expr)?`. A field may be `comptime` (fixed value, zero size) and may carry `align(n)`. Fields and declarations may not share names (0.14). A file is itself a struct and may have top-level fields.

### enum

```zig
const Value = enum(u2) { zero, one, two };            // explicit tag (backing) integer
const Value2 = enum(u32) { hundred = 100, thousand = 1000 };
const Number = enum(u8) { one, two, _ };              // non-exhaustive: `_` covers unnamed values
const Suit = enum {
    clubs, spades,
    pub fn isClubs(self: Suit) bool { return self == .clubs; }
};
const n = @backingInt(Value.two);                     // 2   (0.17; was @intFromEnum)
const e: Value = @fromBackingInt(@as(u2, 1));         // .one (0.17; was @enumFromInt)
const Empty = enum {};                                // uninstantiable; backing type noreturn
```

### union

```zig
const Payload = union { int: i64, float: f64 };            // bare: reading the wrong field is checked IB
const Tag = enum { ok, not_ok };
const Complex = union(Tag) { ok: u8, not_ok: void };       // tagged by an existing enum
const Variant = union(enum) { int: i32, boolean: bool, none }; // tag enum inferred; `none` is void
const Tagged = union(enum(u32)) { int: i64 = 123, boolean: bool = 67 }; // explicit tag values
const E = extern union { a: u32, b: f32 };
const P = packed union(u8) { a: i8, b: u8 };               // explicit backing int (0.16+)
const t = std.meta.Tag(Complex);                           // tag type
const u = @unionInit(Payload, "int", 5);                   // field chosen by comptime name
```

### opaque, error sets, generic containers

```zig
const Handle = opaque {};               // unknown size/layout; used as *Handle (C handles)
const FileError = error{ AccessDenied, FileNotFound };
const IoError = FileError || error{OutOfMemory};   // merge
fn Pair(comptime A: type, comptime B: type) type { return struct { a: A, b: B }; }
```

### Interfaces, traits, deriving

None in the language. Three idioms stand in **(sketch)**:

```zig
fn draw(shape: anytype) void { shape.render(); }      // 1. static duck typing via anytype

const Writer = struct {                                // 2. runtime interface: pointer + vtable
    ptr: *anyopaque,
    vtable: *const struct { write: *const fn (*anyopaque, []const u8) anyerror!usize },
};

const Shape = union(enum) { circle: Circle, rect: Rect }; // 3. closed set: tagged union + switch
```

Deriving is reflection code in a library (`std.json`, `std.meta.eql`, `std.hash.autoHash`), optionally overridden by a declaration found by name (`pub fn jsonStringify(...)`, `pub fn format(self, w: *std.Io.Writer) !void` for `{f}`).

## 7. Patterns

Zig has no general pattern language. Matching happens in `switch` prongs, in payload captures, and in destructuring.

```zig
switch (x) {
    1, 2, 3 => {},                 // literals, comma-separated
    5...100 => {},                 // inclusive range (integers, chars)
    zz => {},                      // any comptime-known expression
    else => {},                    // everything else
}
switch (color) { .auto, .on => {}, .off => {} }          // enum literals
switch (number) { .one => {}, _ => {}, else => {} }      // non-exhaustive: `_` = unnamed values (both allowed since 0.15)
switch (err) { error.A, error.B => |e| return e, else => {} } // error names, capture
switch (u) {
    .a, .e => |item| item,         // payload capture (prongs may share if payload types match)
    .c => |*p| p.x += 1,           // capture by pointer
    .d => |_, tag| ...,            // payload and tag capture (all prongs since 0.16)
    inline else => |v, tag| ...,   // one copy per remaining tag; `tag` is comptime
}
switch (packed_val) { .{ .b = 3 } => {}, else => {} }   // packed struct/union items compared by backing int (0.16)
```

Grammar:

```text
SwitchProng     <- KEYWORD_inline? SwitchCase EQUALRARROW PtrIndexPayload? SingleAssignExpr
SwitchCase      <- SwitchItem (COMMA SwitchItem)* COMMA? / KEYWORD_else
SwitchItem      <- Expr (DOT3 Expr)?
PtrIndexPayload <- PIPE ASTERISK? IDENTIFIER (COMMA IDENTIFIER)? PIPE
```

Payload captures elsewhere:

```zig
if (opt) |v| {} else {}                // ?T: unwrap
if (eu) |v| {} else |err| {}           // E!T: value or error
if (opt) |*v| { v.* = 2; }             // by pointer
while (it.next()) |item| {}
for (items, 0..) |x, i| {}             // element and index
for (&items) |*x| {}                   // element pointer
catch |err| ...                        // error capture
```

Absent: wildcard sub-patterns, nested patterns, record patterns, list/array patterns, or-patterns across different payload types, guards (use `if` inside the prong), as-patterns, type tests (switch on `@typeInfo(T)` at comptime instead), view patterns. Switches must be exhaustive over enums, tagged unions, error sets, `bool` and integers (integers need `else` unless every value is listed).

## 8. Expressions and control flow

### if, switch, blocks

```zig
const r = if (a != b) 47 else 3089;     // `if` is the ternary
if (a) |value| { ... } else |err| { ... }
const msg = switch (os_tag) { .linux => "linux", else => "other" };  // switch is an expression
const v = blk: { y += 1; break :blk y; };   // labeled block yields a value
{}                                       // empty block: type void
```

A `switch` or `if` on a comptime-known value analyzes only the taken branch, which is how per-target code and `@compileError` constraints work.

### Loops

```zig
while (i < 10) { i += 1; }
while (i < 10) : (i += 1) {}                       // continue expression
while (i * j < 2000) : ({ i *= 2; j *= 3; }) {}
const found = while (i < end) : (i += 1) {         // while-else: value when no `break`
    if (i == n) break true;
} else false;
while (eventuallyNull()) |v| { sum += v; }          // loop until null
while (eventuallyError()) |v| { ... } else |err| { ... }  // loop until error

for (items) |x| {}
for (items, 0..) |x, i| {}                         // index via unbounded range
for (0..5) |i| {}                                  // integer range (end exclusive)
for (a, b) |x, y| {}                               // lockstep; lengths must match (safety-checked)
for (&array) |*p| p.* += 1;
const first_big = for (items) |x| { if (x > 10) break x; } else 0;

outer: for (rows) |row| {                          // labels on loops
    for (row) |cell| { if (cell == 0) continue :outer; if (cell < 0) break :outer; }
}
inline for (tuple_or_comptime_slice) |v| {}         // unrolled; captures are comptime
inline while (i < 3) : (i += 1) {}                  // needs comptime var i
```

**(real/sketch)** from reference *while*, *for*. Grammar: `ForPrefix <- KEYWORD_for LPAREN ForArgumentsList RPAREN PtrListPayload`, `ForItem <- Expr (DOT2 (Expr / !ExprPrefix) / !DOT2)`. There is no C-style `for`, no `do`-`while` (use `while (true) { ...; if (!c) break; }`), and no comprehensions.

### Labeled switch (0.14+)

`continue :label value` re-dispatches the switch: a state machine with direct jumps. **(real)**, reference *Labeled switch*:

```zig
return vm: switch (code[ip]) {
    .add => {
        try stack.appendBounded(stack.pop().? + stack.pop().?);
        ip += 1;
        continue :vm code[ip];
    },
    .mul => { ...; continue :vm code[ip]; },
    .end => stack.pop().?,
};
```

### Jumps

```zig
return value;  return;          // from the function
break;  break :label;  break :label value;
continue;  continue :label;  continue :sw next_value;
unreachable;                    // assert this point is not reached
defer expr;  errdefer expr;     // scope-exit actions (§10)
```

No `goto`, no do-notation, no `let ... in`, no `with`.

### Optionals and errors as expressions

```zig
const n = maybe orelse 0;              // default for null
const m = maybe orelse return error.Missing;  // rhs may be noreturn
const k = maybe.?;                     // = maybe orelse unreachable
const p = parse(s) catch 13;
const q = parse(s) catch |err| return err;
const t = try parse(s);                // = catch |err| return err
```

## 9. Operators

No operator overloading: every operator does exactly what this table says. **(real)**, reference *Table of Operators* and *Precedence*.

| Operator | Name | Operand types |
| --- | --- | --- |
| `a + b`, `a += b` | Addition (overflow is checked IB) | ints, floats |
| `a +% b`, `a +%= b` | Wrapping addition | ints |
| `a +\| b`, `a +\|= b` | Saturating addition | ints |
| `a - b`, `-=`, `-%`, `-%=`, `-\|`, `-\|=` | Subtraction, wrapping, saturating | ints, floats |
| `-a`, `-%a` | Negation, wrapping negation | ints, floats |
| `a * b`, `*=`, `*%`, `*%=`, `*\|`, `*\|=` | Multiplication, wrapping, saturating | ints, floats |
| `a / b`, `/=` | Division; signed ints must be comptime-known and positive, else use `@divTrunc`/`@divFloor`/`@divCeil`/`@divExact` | ints, floats |
| `a % b`, `%=` | Remainder; signed or float operands must be comptime-known and positive, else `@rem`/`@mod` | ints, floats |
| `a << b`, `<<=` | Shift left; `b` comptime-known or of type `Log2Int` | ints |
| `a <<\| b`, `<<\|=` | Saturating shift left | ints |
| `a >> b`, `>>=` | Shift right (logical for unsigned, arithmetic for signed) | ints |
| `a & b`, `a \| b`, `a ^ b` (+ `=` forms), `~a` | Bitwise and, or, xor, not | ints (and bool vectors) |
| `a orelse b` | Default for null | optionals |
| `a.?` | Unwrap optional (checked) | optionals |
| `a catch b`, `a catch \|e\| b` | Default for error | error unions |
| `try a` | Propagate error | error unions |
| `a and b`, `a or b`, `!a` | Short-circuit logic, not | bool |
| `==`, `!=` | Equality | ints, floats, bool, type, packed types, enums, `x == null` for optionals |
| `<`, `<=`, `>`, `>=` | Ordering | ints, floats |
| `a ++ b` | Concatenation; both lengths comptime-known | arrays, tuples |
| `a \|\| b` | Merge error sets | error set types |
| `a.*`, `&a` | Dereference, address-of | pointers, any lvalue |
| `x()`, `x[i]`, `x[a..b]`, `x[a..]`, `x[a..b :s]`, `x.f` | Call, index, slice, sentinel slice, field | |
| `x{ ... }` | Typed initializer | types |
| `=` | Assignment (a statement, not an expression) | |

Precedence, highest first (0.17.1):

```text
x() x[] x.y x.* x.?
a!b
x{}
!x -x -%x ~x &x ?x try
* / % *% *| ||
+ - ++ +% -% +| -|
<< >> <<|
& ^ | orelse catch
== != < > <= >=
and
or
= *= *%= *|= /= %= += +%= +|= -= -%= -|= <<= <<|= >>= &= ^= |=
```

Associativity, from the grammar: binary levels are left-associative (`BitShiftExpr <- AdditionExpr (BitShiftOp AdditionExpr)* !BitShiftOp`); comparisons are **non-associative** (`CompareExpr <- BitwiseExpr (CompareOp BitwiseExpr)? !CompareOp`, so `a < b < c` is a parse error); assignment does not chain. `**` (array repeat) was removed in 0.17. User-defined operators: none.

**Master changes precedence** (unreleased): operators from different groups may not be mixed without parentheses. `a & b | c`, `a and b or c`, `a + b << c`, `x orelse y == z` and chained `%` all require parentheses; `* / *% *| ||` chain with each other, as do `+ - ++ +% -% +| -|`. Master grammar: `BoolExpr <- CompareExpr (BoolAndExpr / BoolOrExpr / !ControlOp)` and `ModExpr <- ModOp PrefixExpr !MultiplyNonmixingOp`.

## 10. Errors

```zig
const ParseError = error{ Empty, BadDigit };       // declare a set
fn digit(c: u8) ParseError!u8 {                    // explicit set
    return switch (c) { '0'...'9' => c - '0', else => error.BadDigit };
}
fn parse(s: []const u8) !u32 { ... }              // inferred set
fn anything() anyerror!void {}                     // the global set

return error.Empty;                                // raise: return an error value
const v = try parse(s);                            // propagate
const w = parse(s) catch 0;                        // default
const x = parse(s) catch |err| switch (err) {      // handle exhaustively
    error.Empty => 0,
    else => |e| return e,                          // re-raise the rest
};
if (parse(s)) |n| use(n) else |err| log(err);      // branch on success/failure

errdefer gpa.free(buf);                            // runs only if the scope exits with an error
defer file.close(io);                              // runs on every exit, reverse order
// a defer/errdefer body may not `return` or `try`: error: cannot return from defer expression
// `errdefer |err| ...` capture was removed in 0.17

unreachable;                                       // assertion: checked IB in debug/safe
@panic("message");                                 // abort with message
std.debug.assert(ok);                              // = if (!ok) unreachable;
const narrow: error{A} = @errorCast(wide_err);     // narrowing is safety-checked
const name = @errorName(err);                      // [:0]const u8
const trace = @errorReturnTrace();                 // ?*std.lang.StackTrace
```

There are no exceptions, no `finally` (use `defer`), no `?` operator (Zig's `try` is prefix), and no `Result`/`Option` types (built in as `E!T` and `?T`). Panics do not unwind: `defer`s do not run on panic.

## 11. Effects, async and concurrency

No effect system, handlers, generators or language-level async. Async functions "regressed with the release of 0.11.0" (reference *Async Functions*), the `async`/`await` keywords were removed in 0.15, and concurrency is library API over `std.Io` (0.16+). **(sketch)** of the library forms, names checked against `std/Io.zig` 0.17.1:

```zig
pub fn main(init: std.process.Init) !void {
    const io = init.io;                                        // the I/O capability

    var task = io.async(fetch, .{ io, url });                  // Future(Result); may run inline
    defer if (task.cancel(io)) |r| r.deinit() else |_| {};     // cancel releases the task
    const r = try task.await(io);

    var group: std.Io.Group = .init;                           // many tasks, one lifetime
    defer group.cancel(io);
    for (urls) |u| group.async(io, fetchInto, .{ io, u });
    try group.await(io);

    var t2 = try io.concurrent(worker, .{io});                 // demands real concurrency
    try io.sleep(.fromMilliseconds(10), .awake);               // cancelation surfaces as error.Canceled
    _ = &t2;
}
```

Also in `std.Io`: `Mutex`, `Condition`, `RwLock`, `Queue(T)`, `Select(U)`, `Batch`, and implementations `Io.Threaded`, `Io.Evented` (fibers: io_uring/kqueue/GCD) and `Io.failing`. Language-level concurrency syntax is limited to:

```zig
threadlocal var counter: u32 = 0;
const t = try std.Thread.spawn(.{}, work, .{arg});  t.join();
_ = @atomicRmw(u32, &n, .Add, 1, .seq_cst);   // also @atomicLoad, @atomicStore, @cmpxchgWeak, @cmpxchgStrong
```

`suspend`, `resume`, `nosuspend` and `anyframe` remain keywords with no working semantics; proposal #23446 would reintroduce stackless coroutines as builtins (`@asyncInit`, `@asyncResume`, `@asyncSuspend`), not accepted ([memory](memory.md#10-effects-continuations-and-async)).

## 12. Ownership and memory syntax

No ownership, borrow, lifetime, linearity or `unsafe` syntax. What exists:

```zig
const p = &x;                    // address-of: *T, or *const T if x is const
p.* += 1;                        // dereference
s.ptr  s.len  s[1..3]            // slice parts and slicing
ptr + 1  ptr[3]                  // arithmetic on [*]T only
const ok: *align(8) T = @alignCast(raw);
const bytes: *const [4]u8 = @ptrCast(&word);
const mmio: *volatile u32 = @ptrFromInt(0x4000_0000);
const zp: *allowzero u8 = @ptrFromInt(0);
var buf: [64]u8 = undefined;     // explicitly uninitialized (debug fills 0xaa)
const parent: *Point = @fieldParentPtr("x", x_ptr);  // field pointer → container

const item = try gpa.create(Node);  defer gpa.destroy(item);   // allocation is a library call
const arr = try gpa.alloc(u8, n);   defer gpa.free(arr);
@memcpy(dst, src);  @memset(dst, 0);  @memmove(dst, src);
{
    @setRuntimeSafety(false);       // the nearest thing to an unsafe block
}
```

Allocation goes through an `std.mem.Allocator` value; there is no `new`, no `delete`, no garbage collector and no destructor ([memory](memory.md)).

## 13. Modules and visibility

```zig
const std = @import("std");               // the standard library module
const builtin = @import("builtin");       // compile variables: target, mode, is_test, ...
const root = @import("root");             // the root module's root file
const util = @import("util.zig");         // a file, by relative path: it is a struct
const clap = @import("clap");             // a named module wired in build.zig
const cfg: Config = @import("cfg.zon");   // ZON data, typed by the result location
const schema = @embedFile("schema.json"); // file bytes: *const [N:0]u8

pub fn api() void {}                      // `pub`: visible to importers; otherwise file-private
pub const Point = struct { x: i32 };

comptime { _ = @import("api.zig"); }      // force analysis (and thus export) of another file
test { _ = @import("tests.zig"); }        // include another file's tests in test builds
```

| Concept | Zig |
| --- | --- |
| Module | A root source file plus its imports, given a name in `build.zig`; `std` and `root` always present |
| File | An implicit `struct { ... }`; may have fields (then named `TitleCase.zig`) |
| Namespace | Any `struct`/`enum`/`union`/`opaque`; accessed with `.` |
| Visibility | `pub` or file-private; no field visibility (all fields are public) |
| Re-export | `pub const X = @import("x.zig").X;` (`usingnamespace` was removed in 0.15) |
| Packages | Declared in `build.zig.zon`, fetched by hash ([§17](#zon-buildzig-and-buildzigzon)) |
| Order | Namespace-level declarations are order-independent |

## 14. Metaprogramming syntax

There are no macros, quotes, splices, attributes or decorators. Compile-time code is ordinary Zig marked by `comptime` or by context:

```zig
fn f(comptime T: type, comptime n: usize) [n]T { ... }   // comptime parameters
comptime var i = 0;                                       // comptime local
comptime { std.debug.assert(@sizeOf(Header) == 16); }     // namespace-level comptime block
const x = comptime fibonacci(20);                         // force evaluation of an expression
try comptime expectEqual(13, fibonacci(7));               // `comptime` before a call
inline for (fields) |f| {}  inline while (c) {}           // unrolled loops
switch (u) { inline else => |v, tag| {} }                 // per-value prongs
switch (i) { inline 0...3 => |idx| {} , else => {} }      // inline ranges
inline fn hot() void {}                                   // forced inlining; comptime args propagate
@setEvalBranchQuota(10_000);                              // raise the 1000-backward-branch fuel
if (@inComptime()) {} else {}                             // which mode is this call in
```

### Builtins (0.17.1, complete)

| Group | Builtins |
| --- | --- |
| Type construction (0.16+) | `@Int`, `@Tuple`, `@Pointer`, `@Fn`, `@Struct`, `@Union`, `@Enum`, `@EnumLiteral`, `@Vector`, `@SpirvType` (0.17) |
| Reflection | `@typeInfo` (returns `std.lang.Type`), `@TypeOf`, `@typeName`, `@tagName`, `@errorName`, `@FieldType`, `@field`, `@hasDecl` (public decls only since 0.17), `@hasField`, `@This`, `@src`, `@sizeOf`, `@alignOf`, `@bitSizeOf`, `@offsetOf`, `@bitOffsetOf` |
| Compile-time control | `@compileError`, `@compileLog`, `@setEvalBranchQuota`, `@inComptime`, `@import`, `@embedFile` |
| Casts | `@as`, `@intCast`, `@floatCast`, `@truncate`, `@bitCast`, `@ptrCast`, `@alignCast`, `@constCast`, `@volatileCast`, `@addrSpaceCast`, `@errorCast`, `@floatFromInt`, `@intFromFloat`, `@intFromBool`, `@intFromPtr`, `@ptrFromInt`, `@intFromError`, `@errorFromInt`, `@backingInt`, `@fromBackingInt` (0.17), `@intFromEnum`, `@enumFromInt` (both deprecated in 0.17) |
| Arithmetic | `@addWithOverflow`, `@subWithOverflow`, `@mulWithOverflow`, `@shlWithOverflow`, `@shlExact`, `@shrExact`, `@divExact`, `@divFloor`, `@divTrunc`, `@divCeil` (0.17), `@mod`, `@rem`, `@min`, `@max`, `@abs`, `@mulAdd`, `@sqrt`, `@sin`, `@cos`, `@tan`, `@exp`, `@exp2`, `@log`, `@log2`, `@log10`, `@floor`, `@ceil`, `@trunc`, `@round` |
| Bits | `@clz`, `@ctz`, `@popCount`, `@byteSwap`, `@bitReverse` |
| Vectors | `@splat` (also arrays), `@reduce`, `@shuffle`, `@select` |
| Memory | `@memcpy`, `@memset`, `@memmove`, `@fieldParentPtr`, `@prefetch`, `@wasmMemorySize`, `@wasmMemoryGrow` |
| Atomics | `@atomicLoad`, `@atomicStore`, `@atomicRmw`, `@cmpxchgWeak`, `@cmpxchgStrong` |
| Calls and codegen | `@call`, `@branchHint`, `@setRuntimeSafety`, `@setFloatMode`, `@export`, `@extern`, `@unionInit`, `@returnAddress`, `@frameAddress`, `@errorReturnTrace`, `@panic`, `@trap`, `@breakpoint` |
| C varargs | `@cVaStart`, `@cVaArg`, `@cVaCopy`, `@cVaEnd` |
| GPU | `@workGroupId`, `@workGroupSize`, `@workItemId` |
| Master only | `@deprecated(value)`, `@freeze(value)` |

Selected signatures **(real)**, reference:

```text
@typeInfo(comptime T: type) std.lang.Type
@Struct(layout, BackingInt: ?type, field_names, field_types: *const [n]type, field_attrs: *const [n]FieldAttributes) type
@Enum(comptime TagInt: type, mode, field_names, field_values: *const [n]TagInt) type
@field(lhs: anytype, comptime field_name: []const u8) (field)
@compileError(comptime msg: []const u8) noreturn
@embedFile(comptime path: []const u8) *const [N:0]u8
@call(modifier: std.lang.CallModifier, function: anytype, args: anytype) anytype
@export(comptime ptr: *const anyopaque, comptime options: std.lang.ExportOptions) void
```

### Reflection and reification in use

```zig
const info = @typeInfo(T).@"struct";               // keyword-named variants need @"..."
inline for (info.field_names, info.field_types) |name, F| {
    _ = @field(value, name);                       // field access by comptime name
    _ = @as(F, undefined);
}
const Opt = @Struct(.auto, null, info.field_names, &opt_types, &@splat(.{}));
const Key = std.meta.FieldEnum(T);                 // field names as an enum ("keyof")
comptime { if (!@hasDecl(T, "format")) @compileError(@typeName(T) ++ " needs format"); }
```

Since 0.17, struct and union reflection is struct-of-arrays (`field_names`, `field_types`, `field_attrs`); code using `.fields` no longer compiles. Reified types cannot carry declarations (methods), and error sets cannot be reified.

### Code generation hooks

Generated declarations come from `build.zig`, not the language: a build step runs a tool or `b.addOptions()`, and the output is imported as a module (`@import("config")`). See [metaprogramming](metaprogramming.md#hermeticity-and-buildzig-as-code-generation).

## 15. Specification and proof syntax

No contracts, refinements, invariants, ghost code or proofs. Checks are assertions and tests:

```zig
std.debug.assert(x < 10);                // = if (!(x < 10)) unreachable; checked in debug/safe
comptime std.debug.assert(@sizeOf(T) == 16);  // compile-time assertion

test "name as a string" { try std.testing.expect(addOne(41) == 42); }
test addOne { try std.testing.expectEqual(42, addOne(41)); }  // doctest: named by a declaration
test { _ = @import("other.zig"); }       // unnamed: always runs, ignores --test-filter
test "skip" { return error.SkipZigTest; }
const in_tests = @import("builtin").is_test;
```

**(real)**, reference *Zig Test*. A test body has the fixed type `anyerror!void`; `zig test file.zig` builds and runs them; tests are dropped from non-test builds. `std.testing` provides `expect`, `expectEqual`, `expectEqualStrings`, `expectEqualSlices`, `expectError`, `allocator` (fails on leaks), `io`, and `checkAllAllocationFailures`.

## 16. Foreign interface

```zig
pub extern "c" fn printf(format: [*:0]const u8, ...) c_int;   // import, library "c"
extern fn my_func(a: i32, b: i32) i32;                         // import, no library name
export fn add(a: i32, b: i32) i32 { return a + b; }            // export with C ABI
export fn @"A function name that is a complete sentence."() void {}
extern var errno: c_int;
export var counter: u32 = 0;
comptime { @export(&internalName, .{ .name = "foo", .linkage = .strong }); }
const sym = @extern(*const fn () callconv(.c) void, .{ .name = "sym" });

const Rect = extern struct { w: c_int, h: c_int };   // C layout
const Mode = enum(c_int) { a, b };                   // enums need an explicit C-compatible tag type
fn cb(x: c_int) callconv(.c) c_int { return x; }     // C calling convention for a Zig fn
fn sum(count: c_int, ...) callconv(.c) c_int {       // defining a C variadic
    var ap = @cVaStart();
    defer @cVaEnd(&ap);
    var s: c_int = 0;
    for (0..@intCast(count)) |_| s += @cVaArg(&ap, c_int);
    return s;
}
```

**(sketch)** from reference *C*, `@export`, `@extern`, *C Variadic Functions*. Calling conventions are `std.lang.CallingConvention` values: `.c`, `.naked`, `.winapi`, target-specific ones such as `.{ .x86_64_sysv = .{} }`, and `.{ .spirv_fragment = .{} }`.

**C headers:** `@cImport`/`@cInclude` were deprecated in 0.16 and **removed in 0.17**. Headers are translated by the `translate-c` package from `build.zig` and imported as a module (`const c = @import("c");`).

**Inline assembly** **(real)**, reference *Assembly*:

```zig
pub fn syscall1(number: usize, arg1: usize) usize {
    return asm volatile ("syscall"
        : [ret] "={rax}" (-> usize),
        : [number] "{rax}" (number),
          [arg1] "{rdi}" (arg1),
        : .{ .rcx = true, .r11 = true });     // typed clobbers since 0.15
}
comptime {
    asm (
        \\.global my_func;
        \\my_func:
        \\  lea (%rdi,%rsi,1),%eax
        \\  retq
    );
}
```

Per-target code is ordinary comptime branching on `@import("builtin").target` (`.os.tag`, `.cpu.arch`, `.abi`). The top-level `builtin.cpu`, `.os`, `.abi` and `.object_format` constants are deprecated in 0.17.

## 17. Language-specific forms

### Root declarations

```zig
pub fn main(init: std.process.Init) !void {}   // 0.16+: gpa, arena, io, environ_map, args
pub fn main(init: std.process.Init.Minimal) void {}  // raw args and environ only
pub fn main() u8 { return 0; }                 // return type: void, u8, E!void or E!u8
pub const std_options: std.Options = .{ .log_level = .info };   // customize std (field name unverified)
pub const panic = std.debug.FullPanic(myPanic); // replace the panic handler
pub const _start = {};                          // disable std.start entirely
```

### Format strings

`{[argument][specifier]:[fill][alignment][width].[precision]}`, checked at compile time by `Writer.print`. **(real)**, `std/Io/Writer.zig` doc comment:

```zig
try w.print("{s} {d} {x} {b} {o} {e} {c} {u}\n", .{ str, n, n, n, n, f, ch, cp });
try w.print("{t} {?d} {!d} {*} {any} {f} {q}\n", .{ tag, opt, eu, ptr, val, fmtable, str });
try w.print("{d:>6} {d:0>4} {d:.2} {[name]s} {0d}\n", .{ .name = "x", ... });
try w.print("{{literal braces}}\n", .{});
```

`s` string, `d` decimal, `x`/`X` hex, `b` binary, `o` octal, `e` scientific, `c` byte as char, `u` code point, `t` tag or error name, `?` optional, `!` error union, `*` address, `any` default, `f` calls the type's `format(self, w: *Writer)` method, `q` quoted string, `B`/`Bi` byte sizes, `b64` base64. Since 0.15 a type's `format` method is called only through `{f}`.

### Result location semantics and decl literals

An expression's *result location* (the place it will be stored) supplies its type, so literals and casts can omit it. **(real)** shapes from the 0.14 notes and reference:

```zig
var list: std.ArrayList(u8) = .empty;                   // decl literal: std.ArrayList(u8).empty
var b: Buffer = try .initCapacity(gpa, 5);              // decl literal call
const n: u16 = @intCast(big);                           // cast target from the annotation
const p: Point = .{ .x = 1, .y = 2 };
```

The core team considers result *pointers* "a failed experiment"; accepted issue #32009 will remove them while keeping result *types* ([memory](memory.md#5-aliasing-sharing-and-mutation)).

### Vectors, sentinels, packed data

```zig
const a: @Vector(4, f32) = .{ 1, 2, 3, 4 };
const c = a * @as(@Vector(4, f32), @splat(2));  // element-wise; runtime indexes forbidden since 0.16
const s: [:0]const u8 = "hello";                 // s[5] == 0
const z = array[0..len :0];                      // checked sentinel slice
const Hdr = packed struct(u16) { tag: u4, len: u12 };
const raw: u16 = @backingInt(hdr);               // 0.17
```

### ZON, `build.zig` and `build.zig.zon`

ZON (Zig Object Notation) is the anonymous-literal subset of Zig used as a data format. **(sketch)**; field names from the 0.17 package docs are partly unverified:

```zig
// build.zig.zon
.{
    .name = .app,
    .version = "0.1.0",
    .fingerprint = 0x9c7d3a5f1e2b4c68,     // (unverified value format)
    .minimum_zig_version = "0.17.0",
    .dependencies = .{
        .clap = .{ .url = "git+https://github.com/Hejsil/zig-clap#<commit>", .hash = "<hash>" },
    },
    .paths = .{ "build.zig", "build.zig.zon", "src" },
}
```

`build.zig` is a Zig program with `pub fn build(b: *std.Build) void` that declares a step graph; see [tooling](tooling.md#buildzig-is-zig) for a complete one.

## 18. A complete file

A small arithmetic tokenizer and evaluator using a tagged union, a comptime-built lookup table, a labeled switch, error sets, `defer`, a generic, and tests. **(sketch)**, against 0.17.1.

```zig
//! calc: evaluate "1 + 2 * 3"-style expressions with + - * and integers.
const std = @import("std");
const Allocator = std.mem.Allocator;

pub const Error = error{ UnexpectedChar, UnexpectedEnd, Overflow } || Allocator.Error;

pub const Token = union(enum) {
    number: i64,
    op: Op,
    end,

    pub const Op = enum(u8) { add = '+', sub = '-', mul = '*' };
};

/// Character classes, computed by the compiler into a 256-byte constant.
const Class = enum(u2) { space, digit, op, other };
const classes: [256]Class = blk: {
    var t: [256]Class = @splat(.other);
    for (" \t\n") |c| t[c] = .space;
    for ('0'..'9' + 1) |c| t[c] = .digit;
    for ("+-*") |c| t[c] = .op;
    break :blk t;
};

/// Caller owns the returned slice.
pub fn tokenize(gpa: Allocator, src: []const u8) Error![]Token {
    var out: std.ArrayList(Token) = .empty;
    errdefer out.deinit(gpa);
    var i: usize = 0;
    while (i < src.len) {
        switch (classes[src[i]]) {
            .space => i += 1,
            .op => {
                try out.append(gpa, .{ .op = @fromBackingInt(src[i]) });
                i += 1;
            },
            .digit => {
                var n: i64 = 0;
                while (i < src.len and classes[src[i]] == .digit) : (i += 1) {
                    n = std.math.mul(i64, n, 10) catch return error.Overflow;
                    n = std.math.add(i64, n, src[i] - '0') catch return error.Overflow;
                }
                try out.append(gpa, .{ .number = n });
            },
            .other => return error.UnexpectedChar,
        }
    }
    try out.append(gpa, .end);
    return out.toOwnedSlice(gpa);
}

fn apply(comptime T: type, op: Token.Op, a: T, b: T) error{Overflow}!T {
    return switch (op) {
        .add => std.math.add(T, a, b),
        .sub => std.math.sub(T, a, b),
        .mul => std.math.mul(T, a, b),
    };
}

/// Left-to-right evaluation (no precedence), as a labeled-switch state machine.
pub fn eval(tokens: []const Token) Error!i64 {
    var acc: i64 = switch (tokens[0]) { .number => |n| n, else => return error.UnexpectedEnd };
    var i: usize = 1;
    state: switch (tokens[i]) {
        .end => return acc,
        .number => return error.UnexpectedChar,
        .op => |op| {
            const rhs = switch (tokens[i + 1]) { .number => |n| n, else => return error.UnexpectedEnd };
            acc = try apply(i64, op, acc, rhs);
            i += 2;
            continue :state tokens[i];
        },
    }
}

test eval {
    const gpa = std.testing.allocator;
    const toks = try tokenize(gpa, "2 + 3 * 4");
    defer gpa.free(toks);
    try std.testing.expectEqual(20, try eval(toks));
}

test "bad input" {
    try std.testing.expectError(error.UnexpectedChar, tokenize(std.testing.allocator, "2 $ 3"));
}
```

`@fromBackingInt(src[i])` relies on `Op`'s backing type being `u8` and on the class table guaranteeing a valid tag; an invalid value would be checked Illegal Behavior.

## 19. Syntax that changed recently or is unstable

The language is pre-1.0. The 0.17 notes report about 25 language proposals accepted and 125 rejected since 0.16, with 84 still undecided.

| Change | Version |
| --- | --- |
| `packed` keyword renamed `bitpack` | master (0.18-dev) |
| Operator precedence becomes non-mixing (parentheses required across groups) | master |
| `@deprecated(value)`, `@freeze(value)` builtins | master |
| `@backingInt`/`@fromBackingInt` added; `@intFromEnum`/`@enumFromInt` deprecated (`zig fmt` rewrites) | 0.17 |
| `a ** n` array repetition removed (use `@splat`) | 0.17 |
| `void{}` removed (use `{}`) | 0.17 |
| `errdefer \|err\|` capture removed | 0.17 |
| `i0` removed | 0.17 |
| `@cImport` removed (deprecated 0.16); C translation via the `translate-c` package | 0.17 |
| `@bitCast` redefined over logical bit representations; no longer accepts `extern struct` | 0.17 |
| `@hasDecl` true only for `pub` declarations | 0.17 |
| `@divCeil`, `@SpirvType` added | 0.17 |
| Slices of comptime-known length dereference/coerce to arrays (`slice.*`) | 0.17 |
| `std.builtin` → `std.lang`; struct/union reflection is struct-of-arrays (`field_names`, ...) | 0.17 |
| Optimize modes `Debug`/`ReleaseSafe`/`ReleaseFast`/`ReleaseSmall` → `debug`/`safe`/`fast`/`small` | 0.17 |
| Grammar formally specified and fuzzed against the parser | 0.17 |
| `@Type` replaced by `@Int`, `@Struct`, `@Enum`, `@Union`, `@Fn`, `@Pointer`, `@Tuple`, `@EnumLiteral` | 0.16 |
| `main(init: std.process.Init)` ("Juicy Main"); I/O as the `std.Io` interface | 0.16 |
| Packed values as switch items; tag capture on every prong | 0.16 |
| Runtime vector indexes forbidden; returning `&local` trivially is an error; pointers forbidden in packed types | 0.16 |
| `usingnamespace` removed | 0.15 |
| `async`/`await` keywords and `@frameSize` removed | 0.15 |
| Format methods called only via `{f}`; typed inline-asm clobbers | 0.15 |
| Labeled `switch` with `continue :label value` | 0.14 |
| Decl literals (`.init(...)`, `.empty`) | 0.14 |
| `@branchHint` replaces `@setCold`; `@splat` on arrays; `@FieldType` | 0.14 |
| Destructuring assignment | 0.12 (unverified) |
| Multi-object `for` and `for (0..n)` ranges | 0.11 (unverified) |

Unverified in this page: the exact wording of the unused-local error; the `build.zig.zon` `fingerprint` format and every ZON manifest field; `std_options` field names; the release that introduced destructuring and multi-object `for`. None of the **(sketch)** blocks were compiled.

## Sources

- Language reference 0.17.1, all sections, including *Grammar* (PEG), *Table of Operators*, *Precedence*, *Keyword Reference*, *Source Encoding*, *Style Guide*, every builtin signature: https://ziglang.org/documentation/0.17.1/
- Language reference master (0.18.0-dev): grammar diffed against 0.17.1 (non-mixing precedence, `bitpack`), *Operator Precedence Flowchart*, `@deprecated`, `@freeze`: https://ziglang.org/documentation/master/
- Release notes 0.17.0 (*Language Changes*, Struct-of-Arrays `std.lang.Type`, `lang.Optimize`, `@import("builtin")` deprecations): https://ziglang.org/download/0.17.0/release-notes.html
- Release notes 0.16.0 (*Language Changes*, `@Type` replacement, "Juicy Main", I/O as an Interface): https://ziglang.org/download/0.16.0/release-notes.html
- Release notes 0.15.1 (`usingnamespace` and `async`/`await` removed, non-exhaustive switch, typed clobbers, `{f}`): https://ziglang.org/download/0.15.1/release-notes.html
- Release notes 0.14.0 (labeled switch, decl literals, `@branchHint`, `@FieldType`): https://ziglang.org/download/0.14.0/release-notes.html
- Std source at tag 0.17.1: `Io.zig` (`async`, `concurrent`, `Future`, `Group`, `Select`, `Queue`, `Mutex`, `Limit`), `Io/Writer.zig` (format grammar and specifiers), `Io/File.zig`, `Io/File/Writer.zig`, `Io/Dir.zig`, `hash_map.zig`, `mem.zig`, `std.zig`, `array_list.zig`: https://codeberg.org/ziglang/zig/src/tag/0.17.1/lib/std
- This folder: [type-system](type-system.md), [metaprogramming](metaprogramming.md), [effects](effects.md), [memory](memory.md), [runtime](runtime.md), [tooling](tooling.md)
