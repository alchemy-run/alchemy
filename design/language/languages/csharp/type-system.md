# C# and F#: type system

C# is a nominal, statically typed, object-oriented language on a runtime that keeps types at run time (reified generics, metadata on every object). Since C# 7 it has steadily added functional data features: tuples, pattern matching, records, nullable reference types, list patterns, and in C# 15 (.NET 11) `union` declarations and `closed` hierarchies. F# shares the runtime and adds Hindley–Milner-style inference, discriminated unions, units of measure and statically resolved type parameters.

This page reads the type system against what our language needs ([design §5](../../design.md#5-values-and-kinds), [§6](../../design.md#6-types)). Read from the Microsoft Learn sources (the `dotnet/docs` repository, `main`) on 2026-12-20: C# 14 on .NET 10, C# 15 on .NET 11, F# 11. Snippets referenced from Learn pages through `:::code` includes were not fetched, so code below is either quoted from inline blocks on those pages or written for this page from their prose. Blocks marked *(sketch)* were written here and not compiled.

Related pages: [overview](./overview.md), [metaprogramming](./metaprogramming.md) (type-level computation, anonymous types, derived structural types), [effects](./effects.md), [runtime](./runtime.md) (`ref struct`, `Span<T>`, boxing cost).

---

## 1. Values: struct, class, record

### 1.1 Value types and reference types

Every type is one or the other. A value type holds its data; assignment copies it. A reference type holds a pointer to a heap object; assignment shares it.

```csharp
// (sketch, from the prose of "The C# type system")
public record struct Coords(int X, int Y);

var a = new Coords(1, 2);
var b = a;            // copy
b = b with { X = 9 }; // a is unchanged

var l1 = new List<int> { 1 };
var l2 = l1;          // same object
l2.Add(2);            // l1.Count == 2
```

All types derive from `System.Object`; value types derive from `System.ValueType`. That unified hierarchy is the Common Type System. Converting a value type to `object` or an interface **boxes** it (a heap allocation plus a type check on unbox).

| Kind | Category | Default equality | Inheritance | `with` |
| --- | --- | --- | --- | --- |
| `class` | Reference (heap) | Reference | Single class, many interfaces | No |
| `struct` | Value (inline) | `ValueType.Equals` (value equality) | None; interfaces only | Yes |
| `record class` (`record`) | Reference (heap) | Synthesized value equality | Single record class | Yes |
| `record struct` | Value (inline) | Synthesized value equality | None; interfaces only | Yes |
| `union` (C# 15) | Value (a struct holding `object? Value`) | None added | None | No |

The compile-time type controls overload resolution and conversions; the run-time type controls virtual dispatch, `is` and `switch`.

### 1.2 Mutability is opt-in and shallow

`readonly struct` requires every field to be `readonly` and every property get-only or `init`; `readonly` members promise not to mutate `this`. All of it is shallow:

```csharp
public readonly struct Temperature(double celsius)
{
    public double Celsius { get; } = celsius;
    public readonly List<string> Notes = new();   // can't be replaced...
}
var t = new Temperature(20);
t.Notes.Add("hot");                              // ...but can be mutated
```

The docs: "a field that holds a mutable object, such as a `List<T>` or an array, still allows that object's contents to change." *Deep* immutability is a convention, not a type.

### 1.3 Struct defaults bypass constructors

`default(T)` and array allocation produce the all-zero bit pattern without running any constructor, so every struct has an inhabitant its author never wrote.

```csharp
public struct Range(int lo, int hi) { public int Lo = lo, Hi = hi; }   // (sketch)
var r = default(Range);                 // Lo = 0, Hi = 0: no invariant check ran
var month = new TemperatureRange[30];   // 30 default values
```

### 1.4 Records

Records are the closest C# has to `data`: compiler-synthesized value equality (`Equals`, `GetHashCode`, `==`, an `EqualityContract` that includes the runtime type), `ToString`, `Deconstruct`, and nondestructive update.

```csharp
public sealed record Order(OrderId Id, int Qty, decimal Total)
{
    public required string Region { get; init; }
}

var o  = new Order(id, 2, 40m) { Region = "EU" };   // omitting Region is a compile error
var o2 = o with { Qty = 3 };                         // clone + set; shallow copy
```

Caveats from the docs: immutability is shallow; `with` copies then sets, so a property computed at construction goes stale; equality over a `List<T>` field is reference equality; there is no generic `record` constraint. `required` is checked only by object initializers and can be switched off by `[SetsRequiredMembers]`.

More from the record pages:

| Fact | Consequence |
| --- | --- |
| Positional `record class` and `readonly record struct` generate `init` properties; plain `record struct` generates read-write ones | "Record" doesn't mean immutable |
| Equality compares instance fields and requires matching run-time types; not a recursive comparison of reachable objects | Two records holding equal-content arrays are unequal |
| A record class inherits only from a record class (or `object`); a class can't inherit from a record | Record hierarchies stay closed to ordinary classes |
| A record struct can't be a `ref struct` | |
| Avoid records for EF Core entities | EF tracks entities by reference identity |

### 1.5 F# records

F# records are immutable by default, have structural equality *and comparison*, and are reference types unless marked `[<Struct>]`. Copy-and-update is `{ r with F = v }`; F# 11 adds type and expression spreads (`...Source`).

```fsharp
type MyRecord = { Field1 : int; Field2 : int }
let defaultRecord1 = { Field1 = 0; Field2 = 0 }
let rr3 = { defaultRecord1 with Field2 = 42 }
```

`[<ReferenceEquality>]` opts out of structural equality. Labels are inferred from use, and the most recently declared type with matching labels wins, so two record types sharing labels need an annotation.

---

## 2. Numbers and text

### 2.1 Fixed-width numbers, unchecked by default

| Family | Types | Notes |
| --- | --- | --- |
| Integral | `sbyte byte short ushort int uint long ulong`, `nint nuint` | Two's complement; `nint` is pointer-sized, its constants limited to 32-bit range |
| Big | `System.Numerics.BigInteger` | Library type, no literal |
| Binary float | `float` (IEEE binary32), `double` (binary64), `Half` | NaN, ±∞; the format "doesn't guarantee that every math API is IEEE 754-compliant or correctly rounded" |
| Decimal | `decimal` | Win32 `DECIMAL`, not IEEE decimal128: 96-bit coefficient × 10^-s, 28–29 digits, no NaN/∞; `1m / 3m` still rounds |

Overflow is a context, not a type. Non-constant integer arithmetic is **unchecked** (wraps) unless the project sets `CheckForOverflowUnderflow` or the code is lexically inside `checked`. Constant expressions are checked at compile time.

```csharp
int x = int.MaxValue;
int a = x + 1;              // -2147483648, silently
int b = checked(x + 1);     // OverflowException
// checked is textual: a method called inside checked(...) keeps its own context
```

`decimal` throws in both contexts; `float`/`double` saturate to ±∞.

### 2.2 Implicit conversions widen, sometimes lossily

Every integral type converts implicitly to every floating type. The docs' caveat: `int`/`long` → `float` and `long` → `double` "can cause a loss of precision, but never a loss of an order of magnitude". Explicit casts truncate (unchecked), round toward zero (float → int), or throw (`decimal` out of range). `decimal` and `float`/`double` never convert implicitly either way. An `int` literal converts to a narrower type only when the constant fits (`byte b = 300;` is CS0031). Since .NET 11, `decimal` ↔ `double` conversions are correctly rounded.

Unlike C, `bool` never converts to `int`.

### 2.3 Text is UTF-16

`char` is a UTF-16 **code unit** (U+0000–U+FFFF), not a character; `string` is an immutable sequence of `char` with value `==`. Characters outside the BMP are surrogate pairs, and a `string` can hold a lone surrogate. `System.Text.Rune` is a validated Unicode scalar value (its constructors throw otherwise).

```csharp
string s = "𐑉";            // Deseret letter: two chars, U+D801 U+DC49
char.ToUpperInvariant(s[0]); // operates on half a character
ReadOnlySpan<byte> auth = "AUTH "u8;   // UTF-8 literal: a span, not a string, not a const
```

Raw string literals (`"""…"""`, indentation set by the closing quotes) and verbatim strings (`@"…"`) are lexical conveniences; there is no type-level string.

---

## 3. Generics

### 3.1 Reified, with nominal constraints

Generic instantiations are distinct runtime types ([metaprogramming §4.1](./metaprogramming.md#41-systemreflection-and-reified-generics)), and value-type instantiations get specialized code (no boxing in `List<int>`). Constraints are nominal and limited to a fixed menu:

| Constraint | Meaning |
| --- | --- |
| `struct` / `class` / `class?` / `notnull` / `unmanaged` | At most one, first; `unmanaged` implies `struct` |
| `BaseClass` / `BaseClass?` | At most one base class |
| `IInterface` / `IInterface?` | Any number, may be generic and self-referential |
| `U` | Type parameter `T` must derive from `U` |
| `new()` | Public parameterless constructor; last |
| `default` | Only on overrides, to say "neither `class` nor `struct`" |
| `allows ref struct` | An *anti*-constraint (C# 13): `T` may be a `ref struct`; not inherited |
| `System.Enum`, `System.Delegate` | Allowed as base-class constraints since C# 7.3 |

There is no constraint on constructors with parameters, on members by name, on numeric literal values, or on type equality. `where T : class` makes `==` reference equality even when `T` is `string`.

### 3.2 Variance: declaration-site, interfaces and delegates only

`out T` (covariant) and `in T` (contravariant) are allowed only on generic interfaces and delegates, apply only to reference type arguments, and are checked by position.

```csharp
IEnumerable<string> strings = new List<string>();
IEnumerable<object> objects = strings;        // out T
Action<object> actObject = SetObject;
Action<string> actString = actObject;         // in T
Func<object> del = GetString;                 // method-group variance works for any delegate
```

Classes and structs are invariant (`List<Derived>` is not a `List<Base>`). Variant interfaces in the BCL: `IEnumerable<out T>`, `IReadOnlyList<out T>`, `IQueryable<out T>`, `IComparer<in T>`, `IEqualityComparer<in T>`, `Func<in…, out TResult>`, `Action<in…>`. C# 9 added covariant return types on overrides.

### 3.3 Static abstract members (generic math)

Interfaces can require static members and operators (C# 11). The self-referential constraint lets an interface name the implementing type in operator signatures; `static virtual` supplies a default.

```csharp
public record Point<T>(T X, T Y) : IAdditionOperators<Point<T>, Translation<T>, Point<T>>
    where T : IAdditionOperators<T, T, T>
{
    public static Point<T> operator +(Point<T> left, Translation<T> right) =>
        left with { X = left.X + right.XOffset, Y = left.Y + right.YOffset };
}

public static Translation<T> AdditiveIdentity =>
    new Translation<T>(XOffset: T.AdditiveIdentity, YOffset: T.AdditiveIdentity);   // `0` depends on T
```

`T.CreateChecked(2)` builds a literal in any numeric `T`. Dispatch is resolved per instantiation, so this is type classes with nominal, one-per-type instances. The headline `Sum<T> where T : INumber<T>` example is on the [metaprogramming page §1.2](./metaprogramming.md#12-generic-math-static-abstract-interface-members). `static abstract` and `static virtual` need runtime support (C# 15 only relaxes *non-virtual* static interface members on older runtimes).

### 3.4 F#: inference, generalization, SRTP

F# infers parameter and return types from use and generalizes anything that doesn't depend on a specific type.

```fsharp
let makeTuple a b = (a, b)          // 'a -> 'b -> 'a * 'b
let max a b = if a > b then a else b  // 'a -> 'a -> 'a  (when 'a : comparison)
let biggestIntFloat = max 2.0 3     // error: type mismatch
```

The **value restriction** limits generalization to function definitions with explicit arguments and simple immutable values:

```fsharp
let counter = ref None                          // error: not generalizable
let counter : int option ref = ref None         // fix: annotate
let maxhash = max << hash                       // error: partial application
let maxhash obj = (max << hash) obj             // fix: eta-expand
let arrayOf10Lists<'T> = Array.create 10 ([]:'T list)   // an explicit type function
```

**Statically resolved type parameters** exist only in `inline` functions and are solved at compile time, one specialized copy per use. They are the only way to write a member constraint (structural: "has a static `Zero`").

```fsharp
type Record =
    { Number: int }
    member this.Double() = { Number = this.Number * 2 }
    static member Zero() = { Number = 0 }
let inline double<'a when 'a:(member Double: unit -> 'a)> (x: 'a) = x.Double()
let inline zero<'a when 'a:(static member Zero: unit -> 'a)> () = 'a.Zero()
```

| | Generic | Statically resolved |
| --- | --- | --- |
| Resolved | Run time | Compile time |
| Member constraints | No | Yes |
| Code | One generic method | One copy per instantiation |
| On types | Yes | No (inline functions only) |

F# 11.2 (preview) lets in-scope extension members satisfy SRTP constraints.

---

## 4. Nullable reference types

### 4.1 Two unrelated features share `?`

| | `int?` (nullable value type) | `string?` (nullable reference type) |
| --- | --- | --- |
| What it is | `System.Nullable<T>`, a real struct | An annotation; `string` and `string?` are the same runtime type |
| Runtime effect | `HasValue`, lifted operators, boxing to `null` | None: "entirely a compile-time feature" |
| Violations | `InvalidOperationException` on `.Value` | Warnings only |

```csharp
string  notNull  = "hello";
string? nullable = null;
notNull = nullable!;          // `!` silences the warning; no runtime check
```

Lifted comparison operators return `false` when either side is null, so `10 >= null` and `10 < null` are both `false`.

### 4.2 Flow analysis with per-file contexts

The compiler tracks *not-null* / *maybe-null* per expression through assignments, null checks and patterns, but "doesn't trace into the bodies of methods": cross-method facts need attributes (`[NotNullWhen(true)]`, `[MaybeNull]`, `[NotNullIfNotNull]`, …). The BCL has been annotated since .NET 5.

```csharp
// (sketch, from the prose of the NRT fundamentals page)
static bool IsPresent([NotNullWhen(true)] string? value) => value is not null;
if (IsPresent(name)) Console.WriteLine(name.Length);   // no warning
```

Two flags (annotations, warnings) give four contexts: `disable`, `enable`, `warnings`, `annotations`, settable per project (`<Nullable>enable</Nullable>`, the template default since .NET 6) or per region with `#nullable`. Code compiled with nullable disabled is *oblivious*: assignable from null, assumed not-null. Generated files (`*.g.cs`, `<auto-generated>`) default to disabled. Nullable annotations are invisible at run time except as attributes, which some libraries (EF Core) read.

### 4.3 Where null still gets in, with no warning

| Path | Example |
| --- | --- |
| Struct default | `default(S)` or `new S()` leaves non-nullable reference fields `null` |
| Arrays | `new string[10]` holds ten nulls typed `string` |
| `!` | Any expression, any time |
| Oblivious code | Libraries compiled with nullable disabled |
| Union default | A default `union` value has `null` contents even when every case is non-nullable (§5.2) |

### 4.4 Generics and `T?`

Unconstrained `T?` means "`T` made nullable if it is a reference type, `T` itself if it is a value type"; only `where T : struct` makes `T?` mean `Nullable<T>`.

```csharp
public class Box<T> { public T Contents { get; set; } }
// Box<string>: T? = string?   Box<int>: T? = int (!)   Box<string?>: T? = string?
```

`notnull` violations are warnings, not errors.

### 4.5 F# 9 nullness

F# models absence with `option` and keeps null for interop. With `<Nullable>enable</Nullable>` (`--checknulls+`), `| null` is written as a union with the null set:

```fsharp
type AbNull = AB | null
type RecordField = { X: string | null }
type DUField = N of (string | null)           // parentheses needed inside a DU case
let len s = match s with | Null -> -1 | NonNull s -> String.length s
```

F# 11 also reads `[NotNullIfNotNull]` contracts from C# APIs. The docs: `| null` is "not considered idiomatic for denoting missing information"; use `option`.

---

## 5. ADTs: closed hierarchies, unions, F# DUs

### 5.1 Closed record hierarchies (C# 15)

`closed` on a class fixes its direct subclasses to the declaring assembly, so a `switch` that handles each one needs no default arm. A `closed` class is implicitly `abstract`.

```csharp
public closed record class Result<T>;
public sealed record class Success<T>(T Value) : Result<T>;
public sealed record class Failure<T>(string Error) : Result<T>;

string FormatResult<T>(Result<T> result) => result switch
{
    Success<T> s => $"Success: {s.Value}",
    Failure<T> f => $"Failure: {f.Error}"
};
```

| Rule | Consequence |
| --- | --- |
| Only *direct* descendants are fixed; closure isn't transitive | An unsealed `Failure` can be extended from another assembly; mark leaves `sealed` or `closed` |
| A generic subclass must use every type parameter in its base | `Constant<U>(U) : Tree<int>` is an error, so constructed descendants are determinable |
| Exhaustiveness counts only descendants visible at the switch | A closed `public` base with an `internal` case isn't exhaustive from another assembly |
| A type parameter constrained to a closed class is exhaustive on the same terms | Generic code can dispatch on the hierarchy |
| A nullable governing type needs a `null` arm | `JobStatus?` |

### 5.2 `union` declarations (C# 15)

C# 15 (.NET 11) adds `union Pet(Cat, Dog, Bird);` (a struct holding `object? Value`, implicit conversions from each case, exhaustive `switch`) and `closed` classes whose direct subclasses are fixed, so switches over them need no default arm. Unions are of *existing types* (closer to TS's `A | B` than to tagged sums), but each value-type case is boxed and there are no literal cases.

```csharp
public record class Cat(string Name);
public record class Dog(string Name);
public record class Bird(string Name);
public union Pet(Cat, Dog, Bird);

Pet pet = new Dog("Rex");
string name = pet switch { Dog d => d.Name, Cat c => c.Name, Bird b => b.Name };
```

More facts from the reference page:

| Fact | Detail |
| --- | --- |
| Case types | Anything convertible to `object`: classes, structs, interfaces, type parameters, nullable types, other unions |
| No data, equality or deconstruction | "A union focuses on 'which case is it?' rather than 'what fields does it have?'" |
| Body | May add members, but no instance fields or auto-properties; constructors must chain to the generated ones |
| Conversion ambiguity | If a value converts to two cases equally well, it's a compile error; a user-defined implicit conversion wins over the union conversion |
| Patterns | Type patterns test the *contents*; untyped property/positional/list patterns and `var`/`_` see the union itself; `pet is Pet` is CS8121 |
| Default value | Contents are `null`. Nullable analysis still assumes not-null when all cases are non-nullable, so an omitted `null` arm can throw `SwitchExpressionException` with no warning |
| Runtime | Needs `UnionAttribute`/`IUnion` from .NET 11 |

**Custom unions** are any class or struct with `[Union]`, one public single-parameter constructor per case and a `Value` property. Optional `HasValue`/`TryGetValue(out T)` members let the compiler match value-type cases without boxing; a nested `IUnionMembers` interface can supply them via static `Create` factories. The compiler *assumes*, and does not check, that a custom union is sound (`Value` is always null or a case), stable, and consistent across creation members.

```csharp
// (sketch, following the "basic union pattern")
[Union] public struct IntOrText
{
    public IntOrText(int i)    { Value = i; }
    public IntOrText(string s) { Value = s; }
    public object? Value { get; }
}
```

### 5.3 F# discriminated unions

Tagged sums with named cases, named or anonymous fields, recursion and mutual recursion (`and`), generics, members and interfaces. `[<Struct>]` makes a value-type DU (no recursion; F# 9 lifted the unique-field-name rule). F# 9 generates `.IsCase` properties.

```fsharp
type Shape =
    | Rectangle of width : float * length : float
    | Circle of radius : float
    | Prism of width : float * float * height : float

let getShapeWidth shape =
    match shape with
    | Rectangle(width = w) -> w
    | Circle(radius = r) -> 2. * r
    | Prism(width = w) -> w

type ShaderProgram = | ShaderProgram of id:int
let use (ShaderProgram id) = id              // single-case unwrap in a parameter
```

`Result<'T,'TError>` in FSharp.Core is a struct DU (`Ok | Error`) with structural equality, used for railway-style validation ([effects §5.3](./effects.md#53-result)).

| | C# `closed` records | C# `union` | F# DU |
| --- | --- | --- | --- |
| Cases are | New subclasses | Existing types | Named constructors |
| Tag | Runtime type | Runtime type of `Value` | Case tag |
| Same type twice | Impossible (one class per case) | Ambiguous, error | Fine (`A of int \| B of int`) |
| Value-type storage | Boxed (classes) | Boxed (generated) / custom | `[<Struct>]` inline |
| Equality | Synthesized | None | Structural |

---

## 6. Pattern matching

### 6.1 C# patterns

Patterns cover types, constants, relations (`< 0`), logic (`and`/`or`/`not`), properties (nested), positions (via `Deconstruct`), lists (C# 11) and slices.

```csharp
string Describe(Order o) => o switch
{
    { Qty: 0 }                         => "empty",
    { Total: > 10_000, Region: "EU" }  => "large EU",
    { Lines: [var first, .., var last] } => $"{first.Sku}…{last.Sku}",
    _                                  => "other",
};
```

| Pattern | Notes |
| --- | --- |
| Declaration / type | Runtime type test; ignores user-defined and span conversions |
| Constant | Numbers, `char`, string, `bool`, enum, `const`, `null`; `Span<char>` matches string constants; `x is null` never calls an overloaded `==` |
| Relational | `<`, `>`, `<=`, `>=` against a constant |
| Logical | `not` binds tighter than `and`, then `or`; order of checking within a level is undefined |
| Property / extended property | `{ A.B: 1 }`; `is { } x` = non-null with binding |
| Positional | Calls `Deconstruct`, or matches tuples |
| `var`, discard | `_` only in `switch` expressions; elsewhere `var _` |
| List / slice | One `..` per list; C# 15 lets extension indexers supply count/indexing |

A non-exhaustive `switch` expression is a **warning**, and an unmatched input throws at run time. Exhaustiveness knows enums aren't closed (any integer can be cast in), so a switch over an enum needs `_`; it knows `closed` classes and `union` cases are.

### 6.2 F# active patterns

User-defined partitions usable in any `match`: total (`(|Even|Odd|)`, up to seven cases), partial (`(|Int|_|)`, returning `option`, `voption` with `[<return: Struct>]`, or `bool` since F# 9), and parameterized.

```fsharp
let (|CaseInsensitive|_|) (pattern: string) (value: string) =
    String.Equals(value, pattern, StringComparison.OrdinalIgnoreCase)

match key with
| CaseInsensitive "foo" -> ...
| CaseInsensitive "bar" -> ...
```

They give the same data several views (RGB and HSB of one `Color`) without changing its type. Partial patterns aren't checked for exhaustiveness, since the compiler can't know they cover the input.

---

## 7. Literal types (absent)

Neither C# nor F# has literal types: `"GET"` is a `string`, and no type contains only `"GET"`. What substitutes:

```csharp
public enum Method { Get, Post }              // nominal; any int casts in: (Method)42 is legal
public const string Get = "GET";              // a compile-time constant, still type string

public static class Methods                   // (sketch) "string enum" by convention
{
    public const string Get = "GET", Post = "POST";
}

public union HttpMethod(GetM, PostM);         // (sketch) C# 15: singleton records as cases
public sealed record GetM; public sealed record PostM;
```

| Need | TypeScript | C# / F# substitute |
| --- | --- | --- |
| `"GET" \| "POST"` | literal union | `enum` (not closed: any underlying value casts in), or a C# 15 union of singleton records |
| Literal-keyed access `o["name"]` | `keyof` + indexed access | `nameof`, expression `o => o.Name` as a member selector |
| Template literals `` `arn:${string}` `` | template literal types | none; a generator or F# type provider (`RegexTyped<"…">`) checks the literal |
| Numeric literal in a type `Vec<3>` | none | none; F# units of measure cover one dimension (`float<m/s>`) |

The interesting substitute is the **F# type provider's static parameter**: `RegexTyped<"(?<Area>\d{3})">` takes a literal at the type level and computes members from it at compile time. That is a dependent type over a string literal, delivered as a plugin ([metaprogramming §1.3](./metaprogramming.md#13-f-type-providers-types-derived-from-external-schemas)).

Two more pieces from the research:

- **Enums accept `0` implicitly.** "C# allows implicit conversions from the literal value `0` to any enum type", because zero is every struct's default; the docs advise always defining a zero member and validating with `Enum.IsDefined`.
- **F# `[<Literal>]`** makes a binding a compile-time constant (usable in patterns, attributes, type-provider arguments), but functions can't compute one (`error FS0267`), and the type is still `string`.

### 7.1 F# units of measure

The one place F# puts compile-time-only information into a numeric type. Units are checked, normalized (`kg m s^-2` = `m /s s * kg` = `kg m/s^2`) and erased.

```fsharp
[<Measure>] type cm
[<Measure>] type ml = cm^3
let convertg2kg (x : float<g>) = x / 1000.0<g/kg>
let better_age = 3u<days>                 // unsigned integers too, since F# 6
```

"Units of measure are used for compile-time unit checking but are not persisted in the run-time environment", so `ToString` can't print them. Generic units (`float<'u>`) and unit-parametric record fields are supported; FSharp.UMX reuses the mechanism for zero-cost tags on non-numeric types.

---

## 8. Soundness holes

| Hole | Example | Status |
| --- | --- | --- |
| Array covariance | `object[] a = new string[10]; a[0] = 10;` | Compiles; `ArrayTypeMismatchException` at run time |
| Nullable reference types are warnings | `!`, default structs, arrays, oblivious code | By design: "no runtime difference" |
| Struct `default` | `default(Range)` skips every constructor | By design |
| Enum values | `(Method)42`, implicit `0` | By design; switches need `_` |
| Union default contents | `default(Pet).Value == null`, no warning, `SwitchExpressionException` | Documented in C# 15 |
| Custom unions | Soundness/stability rules assumed, not checked | Documented |
| Integer overflow | Wraps unless `checked` | Default context is unchecked |
| Casts | `(Derived)baseRef` | `InvalidCastException` |
| Delegate combination after variance | `Action<string> c = stringAction + objectAction;` | Compiles; fails at run time because runtime types differ |
| `dynamic` | Any member access | `RuntimeBinderException` |
| `unsafe` / pointers | Raw memory | Opt-in; C# 15 preview narrows `unsafe` to dereference sites ([runtime §3.4](./runtime.md#34-unsafe-and-the-c-15-memory-safety-preview)) |
| Non-exhaustive `switch` | Missing arm | Warning, then `SwitchExpressionException` |
| F# | `Unchecked.defaultof`, `Array.zeroCreate`, .NET nulls | Interop escape hatches |

Exceptions are not in types at all, in either language ([effects §1](./effects.md#1-exceptions)).

---

## 9. Scorecard

| Need ([design](../../design.md)) | C# | F# | Note |
| --- | --- | --- | --- |
| Immutable canonical values ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)) | Partial | Good | Records give value equality, but shallow; struct defaults; no canonical encoding |
| Exact numbers, no implicit conversion ([§5.2](../../design.md#52-numbers)) | Poor | Poor | Unchecked wraparound by default, lossy implicit int→float, `decimal` not IEEE |
| Text as scalar values ([§5.3](../../design.md#53-text)) | Poor | Poor | UTF-16 `char`; `Rune` is a library type |
| Literal types ([§5.5](../../design.md#55-records-rows-unions-literals)) | None | Partial | Enums, consts; F# static parameters and units of measure |
| Untagged unions ([§5.5](../../design.md#55-records-rows-unions-literals)) | Partial | No | C# 15 `union` of existing types, boxed, with a null default |
| Tagged sums | Partial | Good | `closed` hierarchies vs DUs |
| Rows / structural records | Poor | Partial | Anonymous types unnameable; F# anonymous records ([metaprogramming §2](./metaprogramming.md#2-derived-structural-types)) |
| Refinements / dependent types ([§6.1](../../design.md#61-refinements-and-dependent-types)) | None | None | Units of measure are the nearest |
| Inference ([§6.3](../../design.md#63-inference)) | Local `var` | Global HM + value restriction | |
| Soundness ([§1.2](../../design.md#12-typescripts-types)) | Fair | Good | Runtime checks catch what the types miss; NRT is advisory |

---

## 10. Design notes for us

### What we take

1. **Value equality synthesized from the declaration.** Records generate `Equals`, `GetHashCode`, `ToString`, `Deconstruct` and `with`. Ours does the same for every `data` type ([§6.4](../../design.md#64-derivation)), but deep and canonical.
2. **Closed hierarchies with non-transitive closure made explicit.** C# 15's rule that only direct descendants are fixed, and that exhaustiveness depends on what's visible at the switch, is a precise statement of a problem our modules will have.
3. **Unions of existing types**, distinct from tagged sums. C# 15 shipped both (`union` and `closed`) and documented exactly where they differ (ambiguous cases, equality, storage). That table is a checklist for [open question 6](../../design.md#open-question-6-unions-in-a-dependent-language).
4. **Non-boxing access members** (`TryGetValue`, `HasValue`) as the compiler's view of a union. Our backends need the same split between the semantic union and its representation.
5. **F# units of measure**: compile-time dimensions, normalized, erased. In our language these are ordinary type-level data, but the normalization rule (sorted numerator/denominator) is a ready canonical form.
6. **F# active patterns**: user-defined views that participate in `match`. Useful for matching on a refinement or a codec-decoded shape without changing the value's type.
7. **Static abstract members**: type-class-style dispatch with operators, resolved per instantiation, which is what our static handler dispatch ([§7.4](../../design.md#74-dispatch)) does for services.

### What we leave

- **Advisory nullability.** Two features share `?`, one real and one a warning; ours has no null.
- **Shallow immutability, struct defaults, array covariance**, and enums that admit any integer.
- **Unchecked arithmetic by default** and lossy implicit widening ([§5.2](../../design.md#52-numbers) forbids both).
- **UTF-16 text.**
- **A union whose default value is outside every case.** Every `data` type needs an inhabited, valid default or none.
- **Assumed laws on custom unions.** Where C# trusts `[Union]` types to be sound, ours would prove it or refuse.

### Questions for us

1. Do we need C#'s split between `union` (existing types) and `closed` (new cases), or does one construct with automatic injection cover both ([open question 6](../../design.md#open-question-6-unions-in-a-dependent-language))?
2. Is F#'s value restriction a sign that our effect rows need a similar rule when generalizing a binding whose initializer performs effects?
3. Should exhaustiveness across module boundaries follow C#'s "visible at the switch" rule, or should a closed type always export its full case list ([open question 8](../../design.md#open-question-8-structural-vs-nominal-types))?
4. Units of measure: built in, or a library of type-level functions over a normalized `Map<Unit, Int>`?

---

## Sources

All read on 2026-12-20 from the `dotnet/docs` repository (`main`), the source of learn.microsoft.com. Prose and inline code read in full; `:::code` snippet files were not fetched.

- C# type fundamentals: [The C# type system](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/), [classes](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/classes), [structs](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/structs), [records](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/records), [interfaces](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/interfaces), [generics](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/generics), [enums](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/enums), [tuples](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/tuples), [built-in types](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/built-in-types), [conversions](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/conversions), [delegates and lambdas](https://learn.microsoft.com/dotnet/csharp/fundamentals/types/delegates-lambdas), [polymorphism](https://learn.microsoft.com/dotnet/csharp/fundamentals/object-oriented/polymorphism)
- C# built-in types reference: [value types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/value-types), [built-in reference types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/reference-types), [built-in types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/built-in-types), [struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/struct), [ref struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/ref-struct), [record](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/record), [union](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/union), [enum](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/enum), [integral numeric types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/integral-numeric-types), [floating-point numeric types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types), [numeric conversions](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/numeric-conversions), [char](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/char), [value tuples](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/value-tuples), [arrays](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/arrays), [default values](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/default-values), [nullable value types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/nullable-value-types), [nullable reference types](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/nullable-reference-types)
- C# keywords, operators, statements: [closed](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/closed), [where constraint](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/where-generic-type-constraint), [in (generic modifier)](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/in-generic-modifier), [out (generic modifier)](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/out-generic-modifier), [ref](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/ref), [extension](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/extension), [patterns](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/patterns), [is](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/is), [switch expression](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/switch-expression), [null-forgiving](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/null-forgiving), [checked and unchecked](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/checked-and-unchecked), [declarations](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/declarations), [unsafe code](https://learn.microsoft.com/dotnet/csharp/language-reference/unsafe-code)
- Pattern matching: [pattern matching overview](https://learn.microsoft.com/dotnet/csharp/fundamentals/patterns/pattern-matching)
- Null safety: [overview](https://learn.microsoft.com/dotnet/csharp/fundamentals/null-safety/), [nullable reference types](https://learn.microsoft.com/dotnet/csharp/fundamentals/null-safety/nullable-reference-types), [null operators](https://learn.microsoft.com/dotnet/csharp/fundamentals/null-safety/null-operators), [resolve nullable warnings](https://learn.microsoft.com/dotnet/csharp/fundamentals/null-safety/common-tasks/resolve-warnings), [nullable tutorial](https://learn.microsoft.com/dotnet/csharp/fundamentals/tutorials/nullable-reference-types), [nullable warnings](https://learn.microsoft.com/dotnet/csharp/language-reference/compiler-messages/nullable-warnings), [nullable analysis attributes](https://learn.microsoft.com/dotnet/csharp/language-reference/attributes/nullable-analysis)
- Generics and variance: [constraints on type parameters](https://learn.microsoft.com/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters), [covariance and contravariance (C#)](https://learn.microsoft.com/dotnet/csharp/programming-guide/concepts/covariance-contravariance/), [variance in generic interfaces](https://learn.microsoft.com/dotnet/csharp/programming-guide/concepts/covariance-contravariance/variance-in-generic-interfaces), [variance in delegates](https://learn.microsoft.com/dotnet/csharp/programming-guide/concepts/covariance-contravariance/variance-in-delegates), [covariance and contravariance in generics (.NET)](https://learn.microsoft.com/dotnet/standard/generics/covariance-and-contravariance), [static virtual interface members tutorial](https://learn.microsoft.com/dotnet/csharp/advanced-topics/interface-implementation/static-virtual-interface-members), [generic math](https://learn.microsoft.com/dotnet/standard/generics/math)
- Text: [character encoding in .NET](https://learn.microsoft.com/dotnet/standard/base-types/character-encoding-introduction) (surrogates and `Rune` sections)
- Versions: [what's new in C# 13](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-13), [C# 14](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-14), [C# 15](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-15), [version history](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-version-history) (feature lists)
- F#: [discriminated unions](https://learn.microsoft.com/dotnet/fsharp/language-reference/discriminated-unions), [records](https://learn.microsoft.com/dotnet/fsharp/language-reference/records), [units of measure](https://learn.microsoft.com/dotnet/fsharp/language-reference/units-of-measure), [type inference](https://learn.microsoft.com/dotnet/fsharp/language-reference/type-inference), [automatic generalization](https://learn.microsoft.com/dotnet/fsharp/language-reference/generics/automatic-generalization), [statically resolved type parameters](https://learn.microsoft.com/dotnet/fsharp/language-reference/generics/statically-resolved-type-parameters), [active patterns](https://learn.microsoft.com/dotnet/fsharp/language-reference/active-patterns), [pattern matching](https://learn.microsoft.com/dotnet/fsharp/language-reference/pattern-matching), [null values](https://learn.microsoft.com/dotnet/fsharp/language-reference/values/null-values), [literals](https://learn.microsoft.com/dotnet/fsharp/language-reference/literals), [results](https://learn.microsoft.com/dotnet/fsharp/language-reference/results)
- Carried over from the metaprogramming input: [record](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/record), [required](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/required), [with-expression](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/with-expression), [const](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/const) (full list on the [metaprogramming page](./metaprogramming.md#sources))

Not verified against a compiler: blocks marked *(sketch)*, and blocks noted as written "from the prose" of a page whose snippet file wasn't fetched (`Coords`, `Temperature`, `Range`, `IsPresent`, `IntOrText`). The Deseret example is from the encoding page's prose. `Half` is named on the checked/unchecked page; it has no section of its own here. That F# partial active patterns are excluded from exhaustiveness checking is general knowledge, not stated on the pages read; so is the claim in §6.1 that an enum switch needs `_` (the patterns page shows a discard arm handling undefined `DayOfWeek` values but doesn't state the rule).
