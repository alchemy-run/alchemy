# Zig: metaprogramming

How far one mechanism, ordinary code run by the compiler over types as values, goes toward Sam's goal: *"the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types."* Back to [overview](overview.md).

**Version.** 0.17.1 (2026-11-02), checked against master `0.18.0-dev.1873`. The builtin signatures, the `std.lang.Type` definition and every std excerpt below were read from the 0.17.1 reference and the 0.17.1 std source. Std excerpts are quoted (trimmed). Everything marked **(sketch)** was written against those signatures and not compiled.

---

## 1. Type-level computation via comptime

### Types are values of type `type`

Any comptime expression can produce a `type`. A "type-level function" is an ordinary function with a `comptime` parameter that returns `type` (`std.meta.Float` in [type-system.md](type-system.md#integers-floats-comptime_int); `List(T)` in [type-system.md](type-system.md#generic-data-structures-are-functions-returning-types)). There is no separate type language.

### Construction builtins (0.16+)

`@Type(info)` was **removed in 0.16**, replaced by one builtin per kind. Signatures from the 0.17.1 reference. Fields go in as separate arrays (names, types, attributes), the same struct-of-arrays shape `@typeInfo` returns since 0.17.

| Builtin | Signature (abridged) | Notes |
| --- | --- | --- |
| `@Int` | `(signedness, bits: u16) type` | `@Int(.unsigned, 18) == u18`; widths up to 65535 |
| `@Tuple` | `(field_types: []const type) type` | Cannot reify `comptime` tuple fields |
| `@Pointer` | `(size, attrs, Element, sentinel: ?Element) type` | `attrs` uses defaults: `.{ .@"const" = true }` |
| `@Fn` | `(param_types, *const [n]ParamAttributes, Return, attrs) type` | No parameter **names** |
| `@Struct` | `(layout, BackingInt: ?type, names, *const [n]type, *const [n]FieldAttributes) type` | No **declarations** (no methods) |
| `@Union` | `(layout, ArgType: ?type, names, types, attrs) type` | `ArgType` is the tag enum or backing int |
| `@Enum` | `(TagInt, mode, names, *const [n]TagInt) type` | `.exhaustive` / `.nonexhaustive` |
| `@EnumLiteral` | `() type` | The type of an uncoerced `.foo` |
| `@Vector` | `(len, Element) type` | Pre-existing |

Not reifiable at all: **error sets** ("it is no longer possible to reify error sets", 0.16 notes), and `opaque`, optional, array and error union types, which are written with ordinary syntax (`?T`, `[n]T`, `E!T`). `@splat(.{})` fills an attribute array with defaults (example: [overview idea 3](assessment.md#3-reflection-is-data-reification-is-builtins)).

### Reflection data: `std.lang.Type`

`@typeInfo(T)` returns a tagged union (variant list in [type-system.md](type-system.md#values-and-data)). Since 0.17, structs and unions are reported **struct-of-arrays**: `field_names`, `field_types`, `field_attrs`. Older code uses `.fields`, an array of `{ name, type, ... }`, which no longer compiles. The parts that matter for derivation, verbatim from `lang.zig`:

```zig
pub const Struct = struct {
    is_tuple: bool,
    layout: ContainerLayout,            // .auto | .@"extern" | .@"packed"
    backing_integer: ?type,             // null unless packed
    field_names: []const [:0]const u8,
    field_types: []const type,          // same length as field_names
    field_attrs: []const FieldAttributes,
    decl_names: []const [:0]const u8,   // names only: no decl types or values
    pub const FieldAttributes = struct {
        @"comptime": bool = false,
        @"align": ?usize = null,
        default_value_ptr: ?*const anyopaque = null,
        pub inline fn defaultValue(comptime attrs: FieldAttributes, comptime FieldType: type) ?FieldType { ... }
    };
};
pub const Enum = struct { tag_type: type, mode: Mode, field_names: ..., field_values: []const comptime_int, decl_names: ... };
pub const Fn = struct {
    attrs: Attributes, is_generic: bool,
    return_type: ?type,                 // null = depends on an argument
    param_types: []const ?type,         // null = anytype / dependent on an earlier param
    param_attrs: []const ParamAttributes,
};
pub const ErrorSet = struct { error_names: ?[]const [:0]const u8 };   // null = anyerror
```

Fields and declarations come back in source order (guaranteed).

```zig
fn printFields(comptime T: type) void {
    const info = @typeInfo(T).@"struct";
    inline for (info.field_names, info.field_types) |name, F| {
        std.debug.print("{s}: {s}\n", .{ name, @typeName(F) });
    }
}
```

Reflection and reification are almost symmetric. The gaps run both ways: `decl_names` can be read but not written, error sets can be read but not built, and default values travel as type-erased `*const anyopaque`.

### Mapped types: `Partial`, `Pick`, `Omit`, renaming

The direct form, TypeScript's `Partial<T>` as an ordinary function:

```zig
// @Struct(layout, BackingInt, field_names, field_types, field_attrs) type
fn Partial(comptime T: type) type {
    const info = @typeInfo(T).@"struct";
    const types = blk: {
        var t: [info.field_names.len]type = undefined;
        for (info.field_types, 0..) |F, i| t[i] = ?F;
        break :blk t;                  // promote to const: see "Comptime memory"
    };
    return @Struct(.auto, null, info.field_names, &types, &@splat(.{}));
}

const User = struct { id: u64, name: []const u8 };
const UserPatch = Partial(User);       // struct { id: ?u64, name: ?[]const u8 }
```

It is exactly what [design.md §6.2](../../design.md#62-type-level-computation) wants, but Zig gives it no types: `Partial` accepts any `type` and fails inside its body when `T` is not a struct.

Generalized, every TypeScript mapped type becomes a loop over `field_names`. Four in one block **(sketch)**:

```zig
const std = @import("std");
const Attrs = std.lang.Type.Struct.FieldAttributes;

fn Map(comptime T: type, comptime f: fn ([]const u8, type) ?struct { []const u8, type }) type {
    const s = @typeInfo(T).@"struct";
    var names: [s.field_names.len][]const u8 = undefined;
    var types: [s.field_names.len]type = undefined;
    var n = 0;
    for (s.field_names, s.field_types) |name, F| {
        if (f(name, F)) |out| {
            names[n], types[n] = out;
            n += 1;
        }
    }
    const final_names = names[0..n].*;                // freeze before use (comptime memory rule)
    const final_types = types[0..n].*;
    return @Struct(.auto, null, &final_names, &final_types, &@splat(.{}));
}

fn Partial(comptime T: type) type {
    return Map(T, struct { fn f(n: []const u8, F: type) ?struct { []const u8, type } { return .{ n, ?F }; } }.f);
}

fn Pick(comptime T: type, comptime keys: []const std.meta.FieldEnum(T)) type {
    return Map(T, struct {
        fn f(n: []const u8, F: type) ?struct { []const u8, type } {
            for (keys) |k| if (std.mem.eql(u8, @tagName(k), n)) return .{ n, F };
            return null;
        }
    }.f);
}

fn Getters(comptime T: type) type {                   // TS: { [K in keyof T as `get${Capitalize<K>}`]: () => T[K] }
    return Map(T, struct {
        fn f(n: []const u8, F: type) ?struct { []const u8, type } {
            return .{ "get" ++ [_]u8{std.ascii.toUpper(n[0])} ++ n[1..], *const fn () F };
        }
    }.f);
}

const User = struct { id: u64, name: []const u8, email: []const u8 };
const UserKey = Pick(User, &.{ .id, .email });       // struct { id: u64, email: []const u8 }
```

`Pick` uses `std.meta.FieldEnum(T)` as its key type, so `Pick(User, &.{.idd})` fails at the call site with "no field named 'idd'". That makes `FieldEnum` the closest Zig gets to `keyof T`. `Omit` is the same loop with the test negated. What can't be expressed is `Getters` returning a struct with *methods*: `@Struct` takes no declarations, so derived types carry data fields only. zig-clap says as much about its generated `Arguments` type: "we cannot add the deinit declaration to it, we declare it here instead."

### `keyof`: `std.meta.FieldEnum`

`FieldEnum` turns field names into an enum type. It reuses a union's own tag type when the tag order and values match.

```zig
// std.meta (0.17.1), trimmed
pub fn FieldEnum(comptime T: type) type {
    const field_names = fieldNames(T);
    // ... reuse union(enum)'s tag when it already matches ...
    if (field_names.len == 0) return enum {};
    const IntTag = std.math.IntFittingRange(0, field_names.len - 1);
    return @Enum(IntTag, .exhaustive, field_names, &std.simd.iota(IntTag, field_names.len));
}
```

`DeclEnum(T)` does the same for public declarations.

### Literal types: enum literals, `comptime_int`, string lengths

Zig has no `"GET"` literal type. It has three nearby things:

| Zig | Type | Closest TS idea |
| --- | --- | --- |
| `.get` | `@EnumLiteral()`, comptime-only, coerces to any enum with a `get` tag | `"get"` before widening |
| `42` | `comptime_int`: arbitrary precision; coerces to `u8` only if it fits | `42` |
| `"GET"` | `*const [3:0]u8`: the **length** is in the type, the bytes are not | `string & { length: 3 }` |

A comptime parameter is how a value gets into a type. Each distinct value is a distinct instantiation, so a string "literal type" is a type made from a string **(sketch)**:

```zig
fn Literal(comptime s: []const u8) type {
    return struct { pub const value = s; };            // one type per distinct string
}
fn Arn(comptime bucket: []const u8) type {             // design.md §6.2's template-literal type
    return Literal("arn:aws:s3:::" ++ bucket ++ "/*");
}
comptime { std.debug.assert(Arn("photos") == Arn("photos")); }   // memoized on the argument
```

This is a singleton type, but no value of type `Arn("photos")` is a string. It's an empty struct carrying a decl. Union-of-literal types such as `"GET" | "POST"` are written as `enum { GET, POST }`, which buys exhaustive `switch` and `std.meta.stringToEnum` at the parse boundary.

### Comptime string processing

Comptime strings are arrays: `++` concatenates them, and `std.mem`, `std.ascii`, `std.fmt.parseInt` and `std.zig.findLineColumn` all run in the compiler. `std.fmt.comptimePrint` stands out because its **return type depends on its arguments**:

```zig
// std.fmt (0.17.1), verbatim
pub inline fn comptimePrint(comptime fmt: []const u8, args: anytype) *const [count(fmt, args):0]u8 {
    comptime {
        var buf: [count(fmt, args):0]u8 = undefined;
        _ = mem.print(&buf, fmt, args) catch unreachable;
        buf[buf.len] = 0;
        const final = buf;
        return &final;
    }
}
```

`count(fmt, args)` runs the formatter once to measure the output, and the result becomes an array length in the signature. That's a dependent return type in practice, available only because both arguments are comptime.

---

## 2. Derived structural types

### By reflection: a serializer

`std.json.Stringify.write` walks any value through `@typeInfo`, and it is the canonical example of comptime as "derive". A minimal encoder in the same style:

```zig
fn encode(w: *std.Io.Writer, v: anytype) !void {
    const T = @TypeOf(v);
    switch (@typeInfo(T)) {
        .bool => try w.writeAll(if (v) "true" else "false"),
        .int, .comptime_int => try w.print("{d}", .{v}),
        .optional => if (v) |x| try encode(w, x) else try w.writeAll("null"),
        .@"enum" => try w.print("\"{s}\"", .{@tagName(v)}),
        .pointer => |p| {
            if (p.size == .slice and p.child == u8) return w.print("\"{s}\"", .{v});
            @compileError("cannot encode " ++ @typeName(T));
        },
        .@"struct" => |S| {
            try w.writeAll("{");
            inline for (S.field_names, S.field_types, 0..) |name, F, i| {
                if (F == void) continue;
                if (i != 0) try w.writeAll(",");
                try w.print("\"{s}\":", .{name});
                try encode(w, @field(v, name));
            }
            try w.writeAll("}");
        },
        .@"union" => |U| {
            if (U.tag_type == null) @compileError("untagged union " ++ @typeName(T));
            switch (v) {
                inline else => |payload, tag| {
                    try w.print("{{\"{s}\":", .{@tagName(tag)});
                    try encode(w, payload);
                    try w.writeAll("}");
                },
            }
        },
        else => @compileError("cannot encode " ++ @typeName(T)),
    }
}
```

std's version adds three things. A type can override the encoding by declaring `jsonStringify(self, jw: anytype)`, checked with `std.meta.hasFn`. Options control the output, such as `emit_null_optional_fields`. And tuples encode as arrays.

```zig
try std.json.Stringify.value(T{ .a = 123, .b = "xy" }, .{}, writer); // {"a":123,"b":"xy"}
const parsed = try std.json.parseFromSlice(T, gpa, text, .{});        // innerParse: same technique
```

| Property | Zig reflection-derived codec | What we want ([§6.4](../../design.md#64-derivation)) |
| --- | --- | --- |
| Opt-out / override | `jsonStringify` decl found by name (duck typed) | Declared opt-out that propagates (secrets) |
| Round-trip law | Not stated, not checked | `decode(encode(x)) == x` as a lemma per type |
| Refinements | None; `u8` is not "1..100" | Decoder yields the refinement proof |

### From another struct: `std.MultiArrayList` (struct-of-arrays)

`MultiArrayList(T)` stores one array per field of `T`, which is the column layout a dataframe needs ([§11.5](../../design.md#115-dataframes-and-other-dsls)). Column access is typed by a field enum, and the **return type depends on which column you name**:

```zig
// std/multi_array_list.zig (0.17.1), trimmed
pub fn MultiArrayList(comptime T: type) type {
    return struct {
        bytes: [*]u8 = undefined, len: usize = 0, capacity: usize = 0,
        const Elem = switch (@typeInfo(T)) {
            .@"struct" => T,
            .@"union" => |u| struct {                        // tagged unions: tags column + bare-union column
                pub const Bare = std.meta.BareUnion(T);
                pub const Tag = u.tag_type orelse @compileError("MultiArrayList does not support untagged unions");
                tags: Tag, data: Bare,
            },
            else => @compileError("MultiArrayList only supports structs and tagged unions"),
        };
        pub const Field = meta.FieldEnum(Elem);
        fn FieldType(comptime field: Field) type { return @FieldType(Elem, @tagName(field)); }
        pub fn items(self: Self, comptime field: Field) []FieldType(field) { ... }
        // `sizes`: field sizes sorted by alignment, computed in a comptime block, so one allocation holds all columns
        const Entry = entry: {                               // a derived pointer-per-field struct, for debuggers
            ...
            name.* = field_names[i] ++ "_ptr"; Type.* = *field_types[i];
            break :entry @Struct(.@"extern", null, &entry_field_names, &entry_field_types, &entry_field_attrs);
        };
    };
}
```

```zig
const Person = struct { name: []const u8, age: u8 };
var people: std.MultiArrayList(Person) = .empty;
try people.append(gpa, .{ .name = "Ada", .age = 36 });
const ages: []u8 = people.items(.age);                   // column; `.agee` is a compile error
```

`.age` is an enum literal coerced to `Field`, `items` returns `[]u8`, and a typo fails at compile time. That's [§11.5](../../design.md#115-dataframes-and-other-dsls)'s `df["agee"]` error in about 600 lines of std, with no type-level language. What's missing is the row count as an index (`Frame<n, …>`): `len` is a runtime `usize`.

### Indexed by enum: `EnumArray`, `EnumMap`, `EnumFieldStruct`

`std.enums` derives total maps from an enum. `EnumFieldStruct(E, Data, default)` builds a struct with one field per tag. `EnumArray.init` takes that struct, so a missing key is a missing-field compile error.

```zig
// std/enums.zig (0.17.1), verbatim
pub fn EnumFieldStruct(comptime E: type, comptime Data: type, comptime field_default: ?Data) type {
    @setEvalBranchQuota(@typeInfo(E).@"enum".field_names.len + eval_branch_quota_cushion);
    const default_ptr: ?*const anyopaque = if (field_default) |d| @ptrCast(&d) else null;
    const field_names = @typeInfo(E).@"enum".field_names;
    return @Struct(.auto, null, field_names, &@splat(Data), &@splat(.{ .default_value_ptr = default_ptr }));
}
```

```zig
const Method = enum { GET, POST, DELETE };
const ports = std.enums.EnumArray(Method, u16).init(.{ .GET = 80, .POST = 443, .DELETE = 443 }); // all keys required
var seen: std.enums.EnumMap(Method, u32) = .empty;      // partial: bitset + values
```

`EnumIndexer(E)` sorts tag values at comptime (with a computed branch quota) to map sparse enums onto dense indices. `EnumSet` and `EnumMultiset` round out the family. They're the closest Zig has to TS's `Record<K, V>` with exhaustive `K`.

### From comptime data: a schema string becomes a type

Because comptime runs ordinary parsers, any text can become a type. Two shapes are common. In the first, a library parses a mini-language into parameter descriptions, then builds a struct whose field types come from a user-supplied table. zig-clap does this:

```zig
// zig-clap README (current master, targets Zig master)
const params = comptime clap.parseParamsComptime(
    \\-h, --help             Display this help and exit.
    \\-n, --number <INT>     An option parameter, which takes a value.
    \\-a, --answer <ANSWER>  An option parameter which takes an enum.
    \\<FILE>...
    \\
);
const parsers = comptime .{
    .INT = clap.parsers.int(usize, 10),
    .ANSWER = clap.parsers.enumeration(enum { yes, no }),
    .FILE = clap.parsers.string,
};
var res = try clap.parse(clap.Help, &params, parsers, init.minimal.args, .{ .allocator = init.gpa });
if (res.args.number) |n| _ = n;            // n: usize — field name and type came from the help text
```

Inside, `parseParamsComptime(str)` returns `[countParams(str)]Param(Help)`, a value-dependent array length again. `Arguments(...)` builds the result with `@Struct`, taking each field's type from `@field(value_parsers, "<INT>")`. The parse error path calls `std.zig.findLineColumn` and `@compileError(comptimePrint(...))`, so a malformed help line is reported at its line and column.

The second shape is a schema-to-record parser, written here for Alchemy-style records **(sketch)**:

```zig
fn Record(comptime schema: []const u8) type {          // "id:u64 name:str tags:[]str?"
    @setEvalBranchQuota(schema.len * 100);
    var names: [32][]const u8 = undefined;
    var types: [32]type = undefined;
    var n = 0;
    var it = std.mem.tokenizeScalar(u8, schema, ' ');
    while (it.next()) |tok| : (n += 1) {
        const colon = std.mem.indexOfScalar(u8, tok, ':') orelse
            @compileError("expected name:type, found '" ++ tok ++ "'");
        names[n] = tok[0..colon];
        types[n] = parseTy(tok[colon + 1 ..]);
    }
    const N = names[0..n].*;
    const T = types[0..n].*;
    return @Struct(.auto, null, &N, &T, &@splat(.{}));
}
fn parseTy(comptime s: []const u8) type {
    if (std.mem.endsWith(u8, s, "?")) return ?parseTy(s[0 .. s.len - 1]);
    if (std.mem.startsWith(u8, s, "[]")) return []const parseTy(s[2..]);
    if (std.mem.eql(u8, s, "str")) return []const u8;
    if (std.mem.eql(u8, s, "u64")) return u64;
    @compileError("unknown type '" ++ s ++ "'");
}
const Bucket = Record(@embedFile("bucket.schema"));    // schema file in the repo → type
```

### From format strings

A route pattern can yield its parameter struct the same way `print` checks its arguments **(sketch)**:

```zig
fn Params(comptime pattern: []const u8) type {         // "/users/{id:u64}/posts/{slug}"
    var names: [8][]const u8 = undefined;
    var types: [8]type = undefined;
    var n = 0;
    var i = 0;
    while (std.mem.indexOfScalarPos(u8, pattern, i, '{')) |open| : (n += 1) {
        const close = std.mem.indexOfScalarPos(u8, pattern, open, '}') orelse @compileError("unclosed { in " ++ pattern);
        const spec = pattern[open + 1 .. close];
        const colon = std.mem.indexOfScalar(u8, spec, ':');
        names[n] = if (colon) |c| spec[0..c] else spec;
        types[n] = if (colon) |c| parseTy(spec[c + 1 ..]) else []const u8;
        i = close + 1;
    }
    const N = names[0..n].*;
    const T = types[0..n].*;
    return @Struct(.auto, null, &N, &T, &@splat(.{}));
}
// Params("/users/{id:u64}/posts/{slug}") == struct { id: u64, slug: []const u8 }
```

### Other `std.meta` derivers

| Helper | Derives | Built with |
| --- | --- | --- |
| `FieldEnum(T)`, `DeclEnum(T)` | `keyof` as an enum | `@Enum` |
| `ArgsTuple(Fn)` | Tuple of a function's parameter types (`Parameters<F>`) | `@Tuple` |
| `BareUnion(U)` | A tagged union without its tag | `@Union` |
| `Tag(U)`, `activeTag(u)` | A union's tag enum; the runtime tag | `@typeInfo` |
| `BackingInt(T)` | An enum's or bitpack's integer | `@typeInfo` |
| `Child`, `Elem`, `Sentinel`, `Slice` | Element types (`T[number]`) | `@typeInfo` + syntax |
| `eql(a, b)` | Structural equality | `inline for` + `inline else` |
| `hasFn`, `hasMethod`, `hasUniqueRepresentation` | Duck-typed capability checks | `@hasDecl` + `@typeInfo` |
| `std.hash.autoHash` | Structural hash; refuses slices unless told a strategy | `inline for` over fields |
| `std.StaticStringMap(V).initComptime` / `initEnum` | A perfect-ish lookup table built at compile time | comptime sort + length index |

`fieldNames`, `fieldTypes` and `fieldInfo` are deprecated in 0.17 "in favor of `@typeInfo`", now that the SoA shape makes them one-liners. `ArgsTuple` refuses `anytype` parameters because their `param_types` entry is `null`.

One structural-identity fact is checked in std: `@Tuple(&.{ u32, f32, i8 }) == ArgsTuple(fn (u32, f32, i8) void)` is asserted by a `@compileError` test, so **tuple types are structural**. Whether two separate `@Struct` calls with identical arguments yield the same type isn't stated in the reference (unverified). Ordinary generic instantiations are memoized by function and argument values (`List(i32) == List(i32)`).

---

## 3. Compile-time code execution

### The evaluation model in one table

| Construct | What runs at comptime | Reference behaviour |
| --- | --- | --- |
| Namespace-level `const` | Everything | "all expressions are implicitly comptime" |
| `comptime { }` / `comptime expr` | The block | Extern calls → error "comptime call of extern function"; anything with a runtime side effect is a compile error |
| `comptime` param | The argument | Runtime argument → "unable to resolve comptime value" |
| `comptime var` | Every load and store: mutable state that exists only in the compiler | Violation → compile error |
| `inline for` / `inline while` | Unrolling; captures become comptime | Recommended only when semantics need it |
| `inline` switch prong / `inline else` | One prong per value; captures become comptime | Exhaustive; emits a real `switch` |
| `inline fn` | Comptime-known args propagate to the result | "Inline Is Not A Hint" |
| `if`/`switch` on a comptime value | The untaken branch is **not analyzed** | Basis of `@compileError` as a type error |
| `@TypeOf(expr)` | Analyzes `expr` with "no runtime side effects" | Peer type resolution |
| `@inComptime()` | Tells a function which mode it's in | "should not be used ... to exclude functions from comptime" |

### Partial evaluation by construction

This is **partial evaluation by the programmer**: the comptime half of a function is executed during compilation and the runtime half becomes the emitted code. The reference's `performFn` produces three different runtime functions from one source, "even in a debug build": it's semantics, not optimization.

```zig
// reference, "Compile-Time Variables" (abridged)
fn performFn(comptime prefix_char: u8, start_value: i32) i32 {
    var result: i32 = start_value;
    comptime var i = 0;
    inline while (i < cmd_fns.len) : (i += 1) {
        if (cmd_fns[i].name[0] == prefix_char) result = cmd_fns[i].func(result);
    }
    return result;                     // each `prefix_char` yields a different, loop-free function
}
// performFn('t', _) compiles to: result = two(result); result = three(result);
```

### `inline for` over heterogeneous data

An `inline` loop is unrolled during analysis. Its capture is comptime-known, so the body can use it as a type or a field name. This is how tuples, struct fields and type lists are iterated.

```zig
const values = .{ @as(u32, 1234), true, "hi" };   // a tuple: each element has its own type
inline for (values, 0..) |v, i| std.debug.print("{d}: {s}\n", .{ i, @typeName(@TypeOf(v)) });
```

### Runtime value → comptime value: `inline` prongs

An `inline` prong is generated once per possible value, which turns a *runtime* value into a *comptime* capture inside each copy. A finite runtime domain is lifted into comptime one case at a time: the bridge that lets reflection-derived code dispatch on runtime data.

```zig
const Shape = union(enum) {
    circle: struct { r: f32 },
    rect: struct { w: f32, h: f32 },
};

fn name(s: Shape) []const u8 {
    return switch (s) {
        inline else => |_, tag| @tagName(tag), // `tag` is comptime-known in each copy
    };
}
```

```zig
// reference, "Inline Switch Prongs", verbatim
fn isFieldOptional(comptime T: type, field_index: usize) !bool {
    const field_types = @typeInfo(T).@"struct".field_types;
    return switch (field_index) {
        inline 0...field_types.len - 1 => |idx| @typeInfo(field_types[idx]) == .optional,
        else => return error.IndexOutOfBounds,
    };
}
```

`inline else` is the exhaustiveness-checked version of an `inline for` over union tags. `inline for` + `if` relies on the optimizer and needs a trailing `unreachable`; `inline else` emits a real `switch`, and the compiler checks that every case is covered. With a tagged union, `inline else => |payload, tag|` gives a runtime payload and a comptime tag. `std.meta.eql`, `MultiArrayList.Elem.fromT` and `std.json` all use this to turn "match on the variant, then reflect on its type" into an exhaustive switch.

### `@compileError`, `@compileLog`, `@deprecated`

`@compileError` fires only when analyzed, so placing it in a comptime branch makes it a constraint check ([overview idea 4](assessment.md#4-compileerror-is-a-user-defined-type-error)):

```zig
// std.meta.ArgsTuple (0.17.1), trimmed
if (info != .@"fn") @compileError("ArgsTuple expects a function type");
if (function_info.attrs.varargs) @compileError("Cannot create ArgsTuple for variadic function");
const T = arg_type orelse @compileError("cannot create ArgsTuple for function with an 'anytype' parameter");

const os_msg = switch (builtin.target.os.tag) {
    .fuchsia => @compileError("fuchsia not supported"), // fires only when targeting fuchsia
    else => "ok",
};
```

`@compileLog(...)` is printf debugging inside the compiler: it prints values from the evaluator and always fails the build, so it can't be left in by accident. Master adds `@deprecated(value)`, which errors only in modules built with `-fno-allow-deprecated` (the default). It's the first builtin whose comptime effect depends on the *referring* module.

### Lazy analysis

The compiler analyzes only what it *discovers*. Discovery starts at `std/std.zig`, which imports `start.zig`, which references `@import("root")`. From there:

- Analyzing an `@import` call analyzes the imported file.
- Analyzing a type analyzes its `comptime` and `export` declarations, plus its `test` declarations in test builds of the root module.
- Analyzing a reference to a declaration analyzes that declaration.

Since 0.16 a struct's fields are resolved only when its size or a field type is needed, so a type used as a namespace costs nothing.

```zig
comptime {
    _ = @import("api.zig");            // the idiom to force analysis
}
```

Laziness makes conditional compilation and very large generic libraries cheap. In exchange, **dead or uninstantiated code is unchecked**, and the reference warns against `@hasDecl` probes because a misspelled name silently disables the code it guards.

### `@embedFile` + comptime parsing

`@embedFile(path)` returns `*const [N:0]u8`, "equivalent to a string literal with the file contents". Combined with comptime parsers, it turns repository data into types or tables. `@import("x.zon")` goes further: the ZON literal is typed **by result location**, so the destination type drives the parse.

```zig
const Config = struct { region: []const u8, buckets: []const struct { name: []const u8, public: bool = false } };
const cfg: Config = @import("stack.zon");        // a missing field or wrong type is a compile error (sketch)
const Bucket = Record(@embedFile("bucket.schema")); // §2 sketch
```

### Comptime memory and its limits

Comptime has pointers, arrays and mutation, but **no heap allocator in the language**. Data is built in arrays whose sizes are comptime-known, joined with `++`, then frozen. Since 0.12, a pointer to a `comptime var` may never become runtime-known and may never appear in a global's value.

```zig
fn getName() []const u8 {
    comptime var buf: [9]u8 = undefined;
    @memcpy(&buf, "some name");
    return &buf;                       // error: runtime value contains reference to comptime var
}

fn getNameFixed() []const u8 {
    comptime var buf: [9]u8 = undefined;
    @memcpy(&buf, "some name");
    const final = buf;                 // promote to an immutable comptime value
    return &final;
}
```

The idiom is to size an array from a comptime computation, fill it, copy it into a `const`, and return a pointer to that copy. `std.meta.tags`, `std.enums.valuesFromFields`, `StaticStringMap.initComptime` and `comptimePrint` all follow it:

```zig
// std.meta.tags (0.17.1), verbatim
pub fn tags(comptime T: type) *const [fieldNames(T).len]T {
    return comptime blk: {
        const field_names = fieldNames(T);
        var res: [field_names.len]T = undefined;
        for (field_names, 0..) |field_name, i| res[i] = @field(T, field_name);
        const final = res;
        break :blk &final;
    };
}
```

Whether a `std.heap.FixedBufferAllocator` over a comptime buffer works well enough to run `std.zig.Ast.parse` (which takes an allocator) at comptime isn't documented anywhere read (unverified; `heap.zig` was searched and shows no comptime allocation support). Libraries avoid it by counting first: `countParams` runs, then `parseParamsComptime` fills.

| Limit | Behaviour |
| --- | --- |
| Termination | Fuel: 1000 backwards branches by default (`@setEvalBranchQuota`) |
| IO | None. Extern calls are compile errors; files come in only via `@embedFile`/`@import` |
| Allocation | Fixed-size arrays and `++`; frozen to `const` before crossing to runtime |
| Recursion depth | Comptime calls use the compiler's own native stack, so deep recursion can overflow it ([issue #13724](https://github.com/ziglang/zig/issues/13724), open) |
| Illegal behaviour | Always a compile error at comptime (overflow, out-of-bounds index, `unreachable`), even kinds that are unchecked at runtime |
| Undefined layout | `@ptrCast` games that depend on memory layout fail at comptime |

The last two rows are notable: **comptime is a checked interpreter**. Every operation the reference calls Illegal Behaviour is detected and reported with a "called at comptime here" trace.

### Branch quota

Comptime evaluation has no termination guarantee. Instead it has a fuel limit of **1000 backwards branches** per evaluation, which can be raised but not lowered.

```zig
comptime {
    var i = 0;
    while (i < 1001) : (i += 1) {}     // error: evaluation exceeded 1000 backwards branches
}

comptime {
    @setEvalBranchQuota(1001);         // values below the current quota are ignored
    var i = 0;
    while (i < 1001) : (i += 1) {}
}
```

Std doesn't raise the quota blindly. It **computes** it from input size, which amounts to a hand-written termination measure:

| Site | Quota |
| --- | --- |
| `Io.Writer.print` | `fmt.len * 1000` |
| `EnumIndexer(E)` | `3 * n * log2(n) + cushion` ("n log n for `std.mem.sortUnstable`") |
| `StaticStringMap.initComptime` | `10 * n * log2_ceil(n)` |
| `EnumFieldStruct`, `values`, `tagName` | `n + cushion` |
| zig-clap `countParams` | `maxInt(u32)`, i.e. off |

Fuel makes the compiler terminate, but a correct program over a large input can still fail, and the limit is set by convention rather than by a proof.

### Memoization of generic instantiation

A call with comptime arguments is cached on (function, argument values). Types are named from that key: the reference shows `@typeName(List(i32))` printing `struct_name.List(i32)`, and anonymous structs get names like `struct_name.main__struct_786`. Memoization is why `Arn("photos") == Arn("photos")` holds, and why reflection over a type returned twice gives the same answer. Unlike Lean, though, the cache is an implementation fact, not a law the user can lean on in proofs.

### Hermeticity and `build.zig` as code generation

Comptime can't read the environment ([overview idea 5](assessment.md#5-hermetic-comptime-io-in-the-build-graph) shows the three input routes). A build option is declared in `build.zig`:

```zig
// build.zig
const options = b.addOptions();
options.addOption([]const u8, "version", b.option([]const u8, "version", "app version") orelse "0.0.0");
exe.root_module.addOptions("config", options);
```

Generated inputs are build-graph steps, not comptime IO: `build.zig` compiles and runs a tool (`b.addRunArtifact`), which yields a `LazyPath`; `addAnonymousImport` turns it into a module, so `@embedFile("word")` reads a cached artifact.

So Zig has **two compile-time stages**. The first is `build.zig`, which is a configure step and may do IO, run tools and fetch packages. The second is comptime, which is pure. Since 0.17 the configure logic runs in its own process, and its output is cached. The new **cache poisoning** check notices configure logic with untracked side effects (`--cache-poison=pure|poisoned|disallowed`).

`std.Build.Step.Options` is itself a code generator. `addOption(T, name, value)` reflects `T` with `@typeInfo` and **prints Zig source**, enum and struct declarations included, into a generated module:

```zig
// std/Build/Step/Options.zig (0.17.1), trimmed: reflection → source text
fn printEnum(options: *Options, out: *std.ArrayList(u8), comptime T: type, comptime val: std.builtin.Type.Enum, indent: u8) !void {
    try out.print(gpa, "pub const {f} = enum ({s}) {{\n", .{ std.zig.fmtId(@typeName(T)), @typeName(val.tag_type) });
    inline for (val.field_names, val.field_values) |field_name, field_value| {
        try out.print(gpa, "    {f} = {d},\n", .{ std.zig.fmtIdFlags(field_name, .{ .allow_primitive = true }), field_value });
    }
    if (val.mode == .nonexhaustive) try out.appendSlice(gpa, "    _,\n");
    try out.appendSlice(gpa, "};\n");
}
```

This is the only route in Zig to **generated declarations** (methods, decls), since `@Struct` can't produce them. Generated `.zig` files are real source, so they get full checking, `zig fmt` and caching.

| Need | Comptime | `build.zig` |
| --- | --- | --- |
| Types from in-repo text | `@embedFile` + parser | — |
| Types with methods | ✗ | Generate `.zig` source |
| Data from the network or a tool | ✗ | Run step → embedded artifact |
| Error sets from data | ✗ (not reifiable) | Generate `error{...}` source |

---

## 4. Runtime reflection

### What survives to runtime

`std.lang.Type` contains `type` values, so `@typeInfo` itself is comptime-only. The pieces that reach runtime:

| Builtin | Runtime cost | Note |
| --- | --- | --- |
| `@typeName(T)` | A string literal | Fully qualified (`file.List(i32)`); T must be comptime |
| `@tagName(v)` | A name table if `v` is runtime | Illegal behaviour on unnamed non-exhaustive values (`std.enums.tagName` returns `?` instead) |
| `@errorName(e)` | A global error-name table, **only if** some call has a runtime `e` | The table is otherwise omitted |
| `@src()` | `SourceLocation{ file, fn_name, line, column }` | Call site only |
| `@typeInfo(T).@"struct".field_names` | A runtime `[]const [:0]const u8` | Since 0.16, pointers to comptime-only types can exist at runtime, and their runtime-typed fields can be loaded |
| `@offsetOf`, `@sizeOf`, `@alignOf` | Constants | |

There's no `Type` value at runtime, no `typeid` registry and no dynamic cast. `anyopaque` plus a vtable is how type erasure is done (`std.mem.Allocator`, `std.Io`).

### Carrying type info to runtime: generate a table

Libraries that need runtime type descriptions (debuggers, serializers over `*anyopaque`, ECS inspectors, RPC) build them at comptime and emit plain data **(sketch)**:

```zig
const Kind = enum { int, float, bool, string, record, optional, other };
const FieldDesc = struct { name: []const u8, offset: usize, size: usize, kind: Kind, ty: *const TypeDesc };
const TypeDesc = struct { name: []const u8, size: usize, fields: []const FieldDesc };

fn describe(comptime T: type) *const TypeDesc {
    return comptime blk: {
        const s = switch (@typeInfo(T)) { .@"struct" => |s| s, else => break :blk &TypeDesc{ .name = @typeName(T), .size = @sizeOf(T), .fields = &.{} } };
        var fs: [s.field_names.len]FieldDesc = undefined;
        for (s.field_names, s.field_types, &fs) |n, F, *f| f.* = .{
            .name = n, .offset = @offsetOf(T, n), .size = @sizeOf(F),
            .kind = switch (@typeInfo(F)) { .int => .int, .float => .float, .bool => .bool, .optional => .optional,
                .@"struct" => .record, .pointer => |p| if (p.child == u8) .string else .other, else => .other },
            .ty = describe(F),                           // recursion is memoized per type
        };
        const final = fs;
        break :blk &TypeDesc{ .name = @typeName(T), .size = @sizeOf(T), .fields = &final };
    };
}
// at runtime: walk describe(Order).fields over a *const anyopaque — a fully runtime type reflector
```

The emitted table is rodata, so a program pays only for the types it describes. This is what our `Reflect` effect would hand to runtime code ([§8.3](../../design.md#83-reflection)), but in Zig every library builds its own, with nothing standard and no law tying the table to the type.

### Code and syntax reflection: none

| Want | Zig |
| --- | --- |
| A function's parameter names | ✗ `Fn.param_types` only; this is why clap and sqlite take names from strings or struct fields |
| A function body as data | ✗ Function values are opaque; comparable by identity |
| A declaration's type or value by reflection | Names via `decl_names`; then `@field(T, name)` / `@TypeOf` (public decls only since 0.17) |
| Quasi-quotes or macros | ✗ No AST values in the language |
| Doc comments | ✗ Not visible to comptime |
| Source location | `@src()` |
| Parse Zig source | `std.zig.Tokenizer` (`init([:0]const u8)`, `next()`; no allocator) and `std.zig.Ast.parse(gpa, source, .{ .mode = .zig })` (needs an allocator) |

The substitute for syntax reflection is to **parse source as data**. `@embedFile("other.zig")` plus `std.zig.Tokenizer` should run at comptime, since the tokenizer is allocation-free (unverified). A full AST needs `Ast.parse` and an allocator, so in practice the AST route is a `build.zig` tool: a program that parses sources with `std.zig.Ast` and emits generated `.zig`. That is how Zig's own tooling (zig fmt, `AstGen`, ZLS) works, but none of it is "reflection" in the language. Code is reflectable only by re-parsing its text, and nothing connects the parsed tree to the compiled function.

---

## 5. DSL embedding

### `std.fmt`: a compile-time-checked mini-language

`print`'s format string is a `comptime []const u8`. The standard library parses it with an `inline while` loop, validates each placeholder against the argument tuple, and leaves only the literal writes and the per-argument formatting calls in the emitted function. Real 0.17.1 code from `std/Io/Writer.zig`, abridged:

```zig
pub fn print(w: *Writer, comptime fmt: []const u8, args: anytype) Error!void {
    const field_names = @typeInfo(@TypeOf(args)).@"struct".field_names;
    @setEvalBranchQuota(@as(comptime_int, fmt.len) * 1000);
    comptime var arg_state: std.fmt.ArgState = .{ .args_len = field_names.len };
    comptime var i = 0;
    inline while (true) {
        // scan literal text up to '{' or '}'
        inline while (i < fmt.len) : (i += 1) switch (fmt[i]) {
            '{', '}' => break,
            else => {},
        };
        ...
        const placeholder = comptime std.fmt.Placeholder.parse(&placeholder_array);
        ...
    }
    // leftover arguments → @compileError("unused argument in '" ++ fmt ++ "'")
}
```

The result for `print("x={d} y={s}\n", .{ x, s })` is roughly `writeAll("x="); printInt(x); writeAll(" y="); writeAll(s); writeAll("\n")`.

`Placeholder.parse` is a comptime parser whose errors are `@compileError`s ("expected : or }, found 'x'", "extraneous trailing character"). The grammar `{[arg][specifier]:[fill][alignment][width].[precision]}` supports named arguments (`{[name]s}`). Format errors are compile errors, and no compiler special case produces them. The cost is that the error originates *in std*, with a reference trace back to the caller.

### SQL with checked binds: zig-sqlite

`db.prepare` takes a `comptime` query string. The library counts `?` markers at comptime and checks them against the bind struct's fields, and an optional `?{usize}` annotation types each marker:

```zig
// zig-sqlite README
var stmt = try db.prepare("SELECT id FROM user WHERE age > ? AND age < ? AND weight > ?{usize}");
const rows = try stmt.all(usize, allocator, .{}, .{ .age_1 = 10, .age_2 = 20, .weight = false });
// error: number of bind markers not equal ... / type mismatch on `weight`  (compile time)
```

The result row type is a user struct mapped by reflection (`INTEGER` → any int "provided the data fits", `TEXT` → `[]const u8` or `[N:0]u8`). Nothing checks the SQL against a schema, because comptime can't open the database. Doing that needs a build step that dumps the schema into a `.zig` or `.zon` file.

### Regular expressions: ctregex (historical)

ctregex.zig (2020) compiled regexes at comptime into matchers that work at both times, with named captures (`res.capture("test")`) and comptime matching in `@compileError` tests. It targets pre-0.11 std (`std.debug.warn`) and is unmaintained. It shows the technique works, not that a library is available today.

### ECS: zig-ecs

A port of EnTT where C++ templates became comptime tuples of types: `reg.view(.{ Velocity, Position }, .{})`, and `group.each(fn (e: struct { vel: *Velocity, pos: *Position }) void)`. The callback's parameter struct is reflected to decide which component storages to join. The query is a type, and the struct's field types are the join keys.

### The common shape

| DSL | Input | Comptime work | Output |
| --- | --- | --- | --- |
| `std.fmt` | Format string | Parse, check arity and specifiers | Unrolled writes |
| zig-clap | Help text + parser table | Parse lines, look up value types | `@Struct` args + `@Tuple` positionals |
| zig-sqlite | SQL string + bind struct | Count and type markers | Checked bind code |
| `MultiArrayList` | Struct type | Field enum, sizes sorted by alignment | SoA container, typed columns |
| `std.enums` | Enum type | Index, field struct | Total maps |
| `Build.Options` | Value + its type | Reflect → print source | Generated module |

Each one has the same structure: a string or type goes in, a hand-written parser runs, and the result is a type plus unrolled code. Every one also reports errors through `@compileError` from inside the library.

---

## 6. Limits

| Limit | Consequence |
| --- | --- |
| **Duck-typed comptime** | `fn Partial(comptime T: type) type` accepts every type; the contract is the body's `@compileError`s. Signatures, docs and LSP can't say "T must be a struct" |
| **Errors on instantiation only** | A generic with a typo compiles until called; std's `test FieldEnum` etc. exist partly to force instantiation |
| **Lazy analysis** | Untaken branches and unreferenced decls are never checked; `@hasDecl` with a misspelled name silently disables code (the reference warns about this) |
| **No type-level proofs** | `comptimePrint`'s return type depends on `count(fmt, args)`, but nothing states or proves `result.len == count(...)` for all inputs; it's evaluated per call |
| **Dependence only on comptime values** | `[n]T` needs comptime `n`. Runtime lengths are `[]T`, so `MultiArrayList` can't type a row count |
| **No declarations in reified types** | Derived structs are plain data; methods come from wrappers (`fn deinitArgs(args: anytype)`) or generated source |
| **Error sets not reifiable** | Can't derive a `fails` row from data |
| **Fuel, not totality** | Quotas are set per site by convention. The reference admits the comptime infinite-recursion check can stack-overflow the compiler instead |
| **Type identity is implementation-defined** | Tuples are structural (asserted in std); other reified types' identity isn't specified (unverified) |
| **No syntax reflection** | Function names, bodies and parameter names are invisible; DSLs fall back to strings |
| **Errors come from inside the library** | A bad format string is reported in `std/Io/Writer.zig` with a "referenced by" trail back to the caller |

### Comparison

| | Zig `comptime` | C++ templates / `constexpr` | Rust macros + const generics | Dependent types (Lean, ours) |
| --- | --- | --- | --- | --- |
| Meta-language | Zig itself | Template language + `constexpr` C++ | `macro_rules!`/proc-macros (token streams); const generics over values | The language itself |
| Types as values | Yes, comptime only | No (`decltype`, traits) | No | Yes, everywhere |
| Generic checking | At instantiation (duck typed) | At instantiation (concepts optional) | At definition (trait bounds) | At definition |
| Reflection | `@typeInfo` + reify builtins | C++26 static reflection | Proc-macros see syntax, not types | Elaborator/meta programs; types are terms |
| Value-dependent types | `[n]T` with comptime `n`; no proofs | Non-type template params | `[T; N]`, limited const exprs | Full: `Vec A n`, refinements, proofs |
| Termination | Branch quota (fuel) | Implementation limits | Recursion limit | Totality checking |
| Errors | `@compileError` in library code | SFINAE / concept failures | `compile_error!`, trait errors | Type errors with goals |
| IO at compile time | None (`@embedFile` only; build graph does IO) | None | Proc-macros may do arbitrary IO | None (tactics may, in Lean) |

Zig stands out for its *uniformity*: one language, one evaluator, no second syntax. It gives up types for type-level code (`fn (comptime T: type) type` accepts every type) and any guarantee that comptime code terminates.

---

## 7. Scorecard vs Sam's goals

| Goal | Zig | One line |
| --- | --- | --- |
| Dependent types | **Partial** | Types computed from comptime values (`[count(fmt,args):0]u8`, `items(.field) → []FieldType(field)`), but no runtime-value indices and no proofs |
| Mapped types | **Strong** | `Partial`, `Pick`, `Omit`, renaming and `keyof` (`FieldEnum`) are short ordinary functions over `field_names`/`field_types` + `@Struct`; no methods on the results |
| Runtime type reflection | **Partial** | `@typeName`/`@tagName`/`@errorName`/`field_names` survive; anything richer is a per-library table generated at comptime |
| Runtime code/syntax reflection | **None** | No AST values, no parameter names; re-parse source with `std.zig.Ast` in a build tool |
| Literal types | **Partial** | Enum literals, `comptime_int` and string *lengths* in types; string values become types only by wrapping them in a comptime-parameterized struct |
| Derived structural types | **Strong** | `MultiArrayList`, `EnumArray`, clap's `Arguments`, schema strings → `@Struct`; tuples are structural |

---

## What we take

- **Reflection by data, reification by builtins, one struct-of-arrays shape both ways.** `@typeInfo` returns plain data, and `@Struct`/`@Enum`/`@Fn` build types from that same data. `field_names`, `field_types` and `field_attrs` are what `Partial`, `Getters` and IAM tables iterate over ([§6.2](../../design.md#62-type-level-computation)). Extend it with what Zig leaves out (declarations, error sets, parameter names), and `reify(reflect(T)) == T` can hold as a law ([§6.4](../../design.md#64-derivation)).
- **Mapped types are loops.** `Partial`/`Pick`/`Getters` as functions over a reflected record are the whole idea behind [§6.2](../../design.md#62-type-level-computation). Zig shows the user-facing cost is a few lines each, and that std can drop its own helpers (`fieldNames`, deprecated) once the reflection shape is right. We add what Zig lacks: a signature `(r: Row) -> Row` checked at definition.
- **Derivation as library code.** `std.json`, `std.fmt` and `std.zon` are reflection functions, not compiler features. Our `derives` for codecs, optics, equality and generators ([§6.4](../../design.md#64-derivation)) should be written in the language and checked by it, with laws added.
- **A field enum as `keyof`, with column access typed by it.** `MultiArrayList.items(comptime field: Field) []FieldType(field)` is the dataframe column accessor from [§11.5](../../design.md#115-dataframes-and-other-dsls) in miniature. In our language `Field` is the row's label type and the return is a dependent function, with no stage restriction.
- **Return types computed from arguments.** `comptimePrint`, `parseParamsComptime` and `tags` compute array lengths in their own signatures. That's the everyday face of dependent types; we keep it and allow runtime arguments, with obligations ([§6.1](../../design.md#61-refinements-and-dependent-types)).
- **Text → type parsers as libraries.** clap, sqlite and `fmt` show that "schema string in, record type out" is a library pattern, not a compiler feature. That's how our typed DOM tables ([§11.4](../../design.md#114-typed-dom)) and OpenAPI-to-resource types should be built, with errors reported at the input's own line and column (clap's `findLineColumn` + `@compileError`).
- **Total maps from enums.** `EnumFieldStruct` + `EnumArray.init` turn a missing key into a missing-field error. Our `Map<K, V>` over a finite literal union should have the same total-record form.
- **Comptime as a checked interpreter.** Every illegal operation is a compile error with a "called at comptime here" trace. Our compile-time evaluator should report failures the same way, as `Unknown` verdicts with a trace.
- **`inline else` over `inline for`.** A per-case specialization that keeps the exhaustiveness check. Our derivations over sum types should expand to checked matches, not to chains of `if`.
- **Computed fuel.** Std derives each quota from input size (`n log n` for the sort). If we allow `partial` comptime code ([open question 3](../../design.md#open-question-3-non-termination)), its budget should be a declared measure like this, not a global constant.
- **Generated tables are the runtime reflection format.** `describe(T)` as rodata, paid for only by the types reflected, is the right cost model for a `Reflect` effect handler ([§8.3](../../design.md#83-reflection)).

## What we leave

- **Branch quotas.** Totality gives termination. Non-terminating compile-time code is rejected or marked `partial` ([open question 3](../../design.md#open-question-3-non-termination)), not cut off after N branches.
- **`type -> type` without kinds.** `fn Partial(comptime T: type) type` should be `fn Partial(r: Row) -> Row`. A non-record argument is a type error at the call, not a `@compileError` inside the body.
- **Reified types without declarations.** Derived records must be able to carry derived instances (codec, optics, equality). Zig's split, data from `@Struct` and methods from a `build.zig` code generator, is two mechanisms where we want one.
- **Duck-typed hooks.** A `jsonStringify` declaration found by name. Overrides should be declared instances or opt-outs, checked like any other definition.
- **Strings as the DSL escape hatch.** clap and sqlite parse strings because Zig can't see parameter names or syntax. With reflected syntax and a syntax-extension mechanism ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)), DSL input can be structured.
- **Library-originated errors.** A failed constraint should be reported at the caller's expression, with the library's message attached, not at a line in std with a reference trail.
- **Implementation-defined type identity.** Structural vs nominal must be specified ([open question 8](../../design.md#open-question-8-structural-vs-nominal-types)), including for types built by reification.

## Questions for us

1. **Fuel as an escape hatch?** Totality is the default. Should a `partial` compile-time function be allowed with an explicit fuel budget, as Zig does, so that a hard-to-prove type-level computation still compiles, with its result recorded as `Checked` rather than `Proved`?
2. **Reification API shape.** Should our `Type` constructors mirror reflection exactly, as Zig's do since 0.16–0.17 with struct-of-arrays in both directions, so that `reify(reflect(T)) == T` holds as a law?
3. **Do reified records carry declarations?** If `Getters(r)` produces methods, reification must accept code values, which makes reification depend on syntax reflection. Is the declared-instance form ([§6.4](../../design.md#64-derivation)) enough instead?
4. **Reflection inside the stage.** Zig's `@typeInfo` is comptime-only and unrestricted. Should our compile-time reflection be free while runtime reflection stays behind the `Reflect` effect ([§8.3](../../design.md#83-reflection))?
5. **Syntax reflection without re-parsing.** Zig's only route is re-parsing text. Our content hashes already carry the tree ([§8.3](../../design.md#83-reflection)). Should comptime see syntax freely, with only runtime syntax access behind `Reflect` ([open question 2](../../design.md#open-question-2-reflection))?
6. **Literal strings as types, or strings as indices?** Zig only gets length-in-type. We want `"GET"` as a type ([§5.5](../../design.md#55-records-rows-unions-literals)). Is a string literal type the singleton refinement `Text where self == "GET"`, so that template-literal types are concatenation on refinements?
7. **Where does schema text come from?** Zig: `@embedFile` (pure, in-repo) or a `build.zig` step (IO, cached). Our split between `comptime` and `deploy` ([§8.1](../../design.md#81-three-stages)) needs the same rule for OpenAPI specs, HTML spec tables and live database schemas (zig-sqlite can't check against a schema; we'd want to).
8. **Runtime reflection format.** Should `Reflect` hand out the same `TypeDesc` data that comptime reflection uses, so one derivation library serves both stages, and is that table part of a closure's hash ([§8.2](../../design.md#82-closure-serialization))?
9. **Comptime memory crossing to runtime.** Zig forbids pointers to comptime-mutable memory from reaching runtime, so values must be frozen first. Our compile-time values are immutable, but what is the canonical encoding of a compile-time value embedded in native or JS output, and is it the same bytes as its hash ([§8.2](../../design.md#82-closure-serialization))?
10. **Finite-domain lifting.** `inline else` lifts a runtime tag to a comptime one per case. Is our equivalent just dependent pattern matching, and does it give the same monomorphized code when the handler is static ([§7.4](../../design.md#74-dispatch))?

## Sources

- Language reference 0.17.1, sections Introduction → Builtin Functions, with close reading of: comptime (all subsections), Generic Data Structures, Case Study: print, Struct Naming, Anonymous Struct Literals, Tuples, Enum Literals, Inline Switch Prongs, inline for/while, inline fn, Function Reflection, Primitive Types, Integer Literals, Type Coercion: Compile-Time Known Numbers, Zero Bit Types, String Identifier Syntax, and the builtins `@compileError`, `@compileLog`, `@embedFile`, `@errorName`, `@field`, `@FieldType`, `@hasDecl`, `@hasField`, `@import`, `@inComptime`, `@setEvalBranchQuota`, `@splat`, `@src`, `@tagName`, `@This`, `@EnumLiteral`, `@Int`, `@Tuple`, `@Pointer`, `@Fn`, `@Struct`, `@Union`, `@Enum`, `@typeInfo`, `@typeName`, `@TypeOf`, `@unionInit`, `@Vector`, `@backingInt`: https://ziglang.org/documentation/0.17.1/
- Language reference master (`0.18.0-dev.1873+bcde4971f`): section list diffed against 0.17.1; read `@deprecated`, `@freeze`, `@fromBackingInt`, `@Struct`: https://ziglang.org/documentation/master/
- 0.17.0 release notes: Language Changes (`@backingInt`, `@hasDecl` public-only, comptime-length slices), Struct-of-Arrays `std.lang.Type`, `std.zon.parse` rework, Formatted Printing, Build System (cache poisoning), Roadmap: https://ziglang.org/download/0.17.0/release-notes.html
- 0.16.0 release notes: `@Type` replaced (all subsections, incl. no error-set reification, no comptime tuple fields), Lazy Field Analysis, Pointers to Comptime-Only Types, Reworked Type Resolution, Zero-bit Tuple Fields: https://ziglang.org/download/0.16.0/release-notes.html
- 0.12.0 release notes, "Comptime Memory Changes": https://ziglang.org/download/0.12.0/release-notes.html
- Std source at tag 0.17.1 (https://codeberg.org/ziglang/zig/src/tag/0.17.1/lib/std): `lang.zig` (`Type` and subtypes), `meta.zig` (all), `multi_array_list.zig` (all), `enums.zig` (`fromInt` → `EnumIndexer`), `static_string_map.zig` (`initComptime`, `initEnum`), `fmt.zig` (`Placeholder`, `Parser`, `comptimePrint`, API list), `json.zig`, `json/Stringify.zig`, `json/static.zig` (`innerParse` struct path), `Io/Writer.zig` (`print`), `Build/Step/Options.zig` (`addOption`, `printEnum`/`printStruct`), `hash/auto_hash.zig` (structure), `zig.zig` (API list), `zig/Ast.zig` (`parse`, `render`, accessors), `zig/tokenizer.zig` (`Tokenizer.init`/`next`), `heap.zig` (searched for comptime allocation support; none found)
- Comptime recursion depth: [issue #13724](https://github.com/ziglang/zig/issues/13724)
- zig-clap README and `clap.zig` (`parseParamsComptime`, `countParams`, `ParamType`, `Arguments`, `deinitArgs`): https://github.com/Hejsil/zig-clap
- zig-sqlite README (Comptime checks, bind/result mapping): https://github.com/vrischmann/zig-sqlite
- zig-ecs README: https://github.com/prime31/zig-ecs
- ctregex.zig README: https://github.com/alexnask/ctregex.zig
- Local: [../../design.md](../../design.md) (§5.5, §6, §8, §11.4, §11.5, open questions 2, 3, 8, 15), [../../concepts.md](../../concepts.md)

Unverified (flagged inline): whether identical `@Struct` calls are deduplicated; whether `std.zig.Tokenizer` and an allocator-backed `Ast.parse` run at comptime; that zig-sqlite, zig-ecs and ctregex build on 0.17.1. None of the sketches were compiled.
