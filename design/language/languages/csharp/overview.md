# C# and F#

> C# is a statically typed, object-oriented language on .NET that grew a functional core, built around one idea: **a lambda the library can read**. The same `x => …` compiles to code or to an inspectable tree, depending only on the type it is assigned to; F#, an ML-family language on the same runtime, takes that idea to the whole language.

Microsoft and the .NET Foundation (C# designed by Anders Hejlsberg's team; F# by Don Syme at Microsoft Research) · C# 1.0 in 2002, F# 1.0 in 2005 · current as of 2026-12-20: **C# 15 / F# 11 on .NET 11** (November 2026), with C# 14 / F# 10 on .NET 10 as the long-term-support line · runs on the CLR (JIT) or as Native AOT binaries, on Windows, Linux, macOS, iOS, Android and WebAssembly · mature, open source, very widely used; C# 15's memory-safety rules and F# 11.2 features are previews.

Code labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = written for this page, not compiled.

---

## The pitch in one program

The same predicate, written once as an ordinary lambda, runs as compiled code, is taken apart as data, and becomes SQL. **(sketch, using EF Core's documented API; the SQL is illustrative)**

```csharp
using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;

// One lambda text, two meanings, chosen by the target type:
Func<Order, bool>             run  = o => o.Total > 1000 && o.Region == "EU"; // IL, a delegate
Expression<Func<Order, bool>> tree = o => o.Total > 1000 && o.Region == "EU"; // objects you can walk

Console.WriteLine(((BinaryExpression)tree.Body).Left);   // (o.Total > 1000): the tree, inspected

// Query syntax is rewritten to Where/OrderBy/Select calls. On IQueryable<T> those
// methods take Expression<...>, so the whole query arrives at the provider as a tree.
var min = 1000m;
await using var db = new Shop(new DbContextOptionsBuilder<Shop>().UseSqlite("Data Source=shop.db").Options);
var bigEu =
    from o in db.Orders
    where o.Total > min && o.Region == "EU"      // captured `min` becomes a SQL parameter
    orderby o.Placed descending
    select new { o.Id, o.Total };                // anonymous type derived from the projection
foreach (var row in await bigEu.Take(10).ToListAsync())
    Console.WriteLine($"{row.Id}: {row.Total:C}");
// SELECT [o].[Id], [o].[Total] FROM [Orders] AS [o]
// WHERE [o].[Total] > @min AND [o].[Region] = 'EU' ORDER BY [o].[Placed] DESC LIMIT @p

public sealed record Order(int Id, string Region, decimal Total, DateOnly Placed);
public sealed class Shop(DbContextOptions<Shop> options) : DbContext(options)
{
    public DbSet<Order> Orders => Set<Order>();
}
```

Nothing in the query is a string: `o.Region` is checked against the record, renames refactor it, and the editor completes it. Yet the library receives the predicate as a typed tree with resolved members, separates captured locals into parameters, caches the translated plan by the tree's shape, and emits SQL. In most languages you choose between typed code the library can't see (a callback) and visible code the compiler can't check (a string or a builder DSL); here the target type `Expression<…>` makes the compiler quote the lambda for you ([metaprogramming §5](./metaprogramming.md#5-runtime-code-and-syntax-reflection), [§6.4](./metaprogramming.md#64-how-a-linq-provider-becomes-sql)).

## What makes it different

### A lambda can be data

Assign a lambda to `Expression<TDelegate>` and the compiler emits factory calls that build a tree instead of IL; you can inspect it, rewrite it with `ExpressionVisitor`, or `Compile()` it back into a delegate. **(real, Learn: expression trees)**

```csharp
Expression<Func<Order, bool>> pred = o => o.Total > 1000 && o.Region == "EU";
var body   = (BinaryExpression)pred.Body;                  // AndAlso
var left   = (BinaryExpression)body.Left;                  // GreaterThan
Console.WriteLine(((MemberExpression)left.Left).Member.Name);   // "Total"
Console.WriteLine(((ConstantExpression)left.Right).Value);      // 1000
Func<Order, bool> compiled = pred.Compile();               // back to code (interpreted under Native AOT)
```

What the compiler rejects: anything outside the frozen expression subset (statement bodies, `await`, `switch` expressions, `?.`, tuple literals) is an error in a lambda converted to `Expression<…>`, because adding node types would break every library that walks trees ([metaprogramming §5.2](./metaprogramming.md#52-limits-of-expression-trees)).

### Query syntax is a monad comprehension, rewritten by name

`from … select` is translated to `SelectMany`/`Select`/`Where` calls *before* type checking, so any type with methods of those names gets the syntax: lists, SQL tables, observables, or your own `Result<T>`. **(real, C# standard §12.22.3 translation)**

```csharp
from c in customers
from o in c.Orders
where o.Total > 1000
select new { c.Name, o.Total }
// becomes
customers.SelectMany(c => c.Orders, (c, o) => new { c, o })
         .Where(x => x.o.Total > 1000)
         .Select(x => new { x.c.Name, x.o.Total });
```

What the compiler did: invented the transparent identifier `x` that carries both range variables, and picked `Enumerable.Where(Func<…>)` or `Queryable.Where(Expression<…>)` from the static type of `customers` ([metaprogramming §6](./metaprogramming.md#6-dsl-embedding)).

### Records, patterns, and closed hierarchies for data

Records synthesize value equality, `ToString`, `Deconstruct` and non-destructive `with`; patterns match types, properties, relations and lists; C# 15's `closed` fixes a class's direct subclasses so `switch` needs no default arm. **(real, Learn: what's new in C# 15)**

```csharp
public closed record class GateState;
public record class Closed : GateState;
public record class Open(float Percent) : GateState;

string Describe(GateState state) => state switch
{
    Closed => "closed",
    Open(var percent) => $"{percent}% open",
    // No warning: every direct descendant of 'GateState' is handled.
};
var g = new Open(40) with { Percent = 50 };   // copy with one property changed
```

What the compiler checks: exhaustiveness. Drop the `Open` arm and you get warning CS8509 (a warning, not an error), and an unmatched value throws `SwitchExpressionException` at run time ([type system §5–6](./type-system.md#5-adts-closed-hierarchies-unions-f-dus)).

### Unions of existing types (C# 15)

`union` composes types that already exist, with implicit conversions in and exhaustive matching out: closer to TypeScript's `A | B` than to a tagged sum. **(real, Learn: what's new in C# 15)**

```csharp
public record class Cat(string Name);
public record class Dog(string Name);
public record class Bird(string Name);
public union Pet(Cat, Dog, Bird);
Pet pet = new Dog("Rex");                          // implicit conversion from a case type
string name = pet switch { Dog d => d.Name, Cat c => c.Name, Bird b => b.Name };
```

What it costs: a `union` is a struct holding `object? Value`, so value-type cases box, and `default(Pet)` holds `null` even though no case is nullable ([type system §5.2](./type-system.md#52-union-declarations-c-15)).

### `async`/`await` is do-notation for tasks

An `async` method runs synchronously to its first incomplete `await`, then returns a `Task<T>`; the compiler writes the state machine. Async streams add `await foreach` over `IAsyncEnumerable<T>`. **(sketch)**

```csharp
async IAsyncEnumerable<Issue> PagesAsync(HttpClient http, [EnumeratorCancellation] CancellationToken ct = default)
{
    for (string? url = "/issues"; url is not null; )
    {
        var page = await http.GetFromJsonAsync<Page>(url, ct);
        foreach (var issue in page!.Items) yield return issue;
        url = page.Next;
    }
}
await foreach (var issue in PagesAsync(http).WithCancellation(cts.Token))
    Console.WriteLine(issue.Title);
```

What it doesn't track: only "returns a `Task`" reaches the signature; exceptions are unchecked and cancellation is a token you must pass by hand ([effects §2](./effects.md#2-async--await)).

### Reflection moved to build time: source generators and interceptors

Generics and attributes are reified, so runtime reflection is complete, but Native AOT and trimming can't see through it. The ecosystem's answer is compile-time code generation that fills in `partial` declarations. **(real, metaprogramming §3.1)**

```csharp
[JsonSerializable(typeof(Order))]
internal partial class AppJson : JsonSerializerContext { }   // System.Text.Json's generator writes the rest

[GeneratedRegex(@"^\d{3}-\d{4}$")]
private static partial Regex Phone();                         // the regex compiled to C# at build time
```

What the compiler does: runs incremental generators (cached by value equality) inside the build; interceptors (stable since the .NET 9.0.2xx SDK) let a generator replace a specific call site, which is how ASP.NET makes `MapGet(…, lambda)` AOT-safe without changing the API ([metaprogramming §3](./metaprogramming.md#3-compile-time-execution)).

### `Span<T>`: compiler-checked lifetimes inside a GC language

A `ref struct` can never reach the heap, and every `ref` carries a *ref-safe context* (how far it may travel), so slices over stack memory or arrays are zero-copy and safe without any lifetime syntax. **(real, Learn: reduce memory allocations)**

```csharp
public Span<int> M()
{
    int length = 3;
    Span<int> numbers = stackalloc int[length];   // 12 bytes in this frame
    for (var i = 0; i < length; i++) numbers[i] = i;
    return numbers; // Error! numbers can't escape this method.
}
```

The real diagnostic is CS8352 "Cannot use variable 'numbers' in this context because it may expose referenced variables outside of their declaration scope". The price: spans can't be fields of classes, captured, or held across `await` ([memory §5](./memory.md#5-aliasing-sharing-and-mutation), [runtime §3](./runtime.md#3-value-types-spans-and-ref-safety)).

### Generic math: operators in interfaces, specialized per type

Interfaces can require `static abstract` members, including operators, so one generic algorithm works for `int`, `decimal` or `BigInteger`; generics are reified and each value-type instantiation gets its own machine code. **(real, metaprogramming §1.2; calls are a sketch)**

```csharp
static T Sum<T>(IEnumerable<T> xs) where T : INumber<T>
{
    T acc = T.Zero;
    foreach (var x in xs) acc += x;
    return acc;
}
Sum(new[] { 1, 2, 3 });       // int, no boxing
Sum(new[] { 1.5m, 2.5m });    // decimal
```

What surprises newcomers: this is type-class-style dispatch, but there are still no type-level operators (`keyof`, `Partial<T>`, literal types); derived types come from generators ([metaprogramming §1](./metaprogramming.md#1-type-level-computation)).

### Null safety and arithmetic are advisory

Nullable reference types are a compile-time analysis that produces warnings, not a type distinction; integer overflow wraps unless you ask for `checked`. **(sketch)**

```csharp
#nullable enable
string? name = Lookup(id);
Console.WriteLine(name.Length);     // warning CS8602: Dereference of a possibly null reference.
string sure = name!;                // `!` silences it; no run-time check
int x = int.MaxValue + Random.Shared.Next(1, 2);   // wraps to int.MinValue
int y = checked(int.MaxValue + Random.Shared.Next(1, 2));   // OverflowException
```

What the runtime does instead: catches what the types miss with exceptions (`NullReferenceException`, `InvalidCastException`, `ArrayTypeMismatchException`) ([type system §4](./type-system.md#4-nullable-reference-types), [§8](./type-system.md#8-soundness-holes)).

## F#: the same runtime, with the whole language quotable

F# is an indentation-sensitive ML: global type inference, immutable records and discriminated unions by default, and syntax that libraries extend. It calls every .NET library and is called from C#.

### Pipelines, inference and discriminated unions

**(real, F# docs: discriminated unions; pipeline sketch)**

```fsharp
type Shape =
    | Rectangle of width : float * length : float
    | Circle of radius : float

let area = function
    | Rectangle (w, l) -> w * l
    | Circle r -> System.Math.PI * r * r          // no annotations: area : Shape -> float

[ Circle 1.0; Rectangle (2.0, 3.0) ]
|> List.map area
|> List.sum                                       // 9.14159...
```

What the compiler did: inferred every type, and warns (FS0025) if a `match` misses a case.

### Computation expressions: user-defined do-notation

A `builder { … }` block is desugared into calls on a builder object (`Bind`, `Return`, `MergeSources`, …), so `async`, `task`, `seq`, `query` and your own `result { }` share one syntax. `and!` marks independent steps. **(real, F# 10 what's new)**

```fsharp
task {
    let! a = fetchA()
    and! b = fetchB()          // awaited concurrently; F# 10
    return combineAB a b
}
```

### Quotations and type providers: code and schemas as compile-time data

`<@ … @>` quotes any F# expression (including `let rec`, `match` and loops) as a typed `Expr<'T>`, with `%` splices; a type provider computes types from a static argument such as a sample file. **(real, metaprogramming §5.3, §1.3)**

```fsharp
let threshold = <@ 1000m @>
let pred : Expr<Order -> bool> = <@ fun o -> o.Total > %threshold && o.Region = "EU" @>

type Orders = CsvProvider<"samples/orders.csv">        // FSharp.Data reads the sample at compile time
for row in Orders.Load("orders-2026.csv").Rows do
    printfn $"{row.Customer} {row.Total}"              // columns are typed properties
```

### Units of measure and active patterns

Units are checked, normalized and erased; active patterns are user-defined views usable in any `match`. **(sketch, following the units-of-measure and active-patterns pages; error text unverified)**

```fsharp
[<Measure>] type m
[<Measure>] type s
let speed = 100.0<m> / 9.58<s>          // float<m/s>
// let bad = speed + 1.0<m>             // error FS0001: the unit of measure 'm' does not match 'm/s'

let (|CaseInsensitive|_|) (pattern: string) (value: string) =
    String.Equals(value, pattern, StringComparison.OrdinalIgnoreCase)
match key with CaseInsensitive "foo" -> 1 | CaseInsensitive "bar" -> 2 | _ -> 0
```

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Typed queries that run in a database | `Expression<…>` quotes lambdas; LINQ rewrites by method name | A frozen expression subset; untranslatable calls fail at run time |
| One language from scripts to services to games | A mature runtime, huge standard library, JIT and Native AOT | Two dialects: reflection-friendly vs AOT-safe code |
| Value-equality data and exhaustive matching | Records, patterns, `closed`, `union` (C# 15), F# DUs | Shallow immutability; struct and union defaults outside every case |
| Async code that reads sequentially | `async`/`await`, `IAsyncEnumerable`, F# `task`/`async` | Hot tasks, unchecked exceptions, hand-threaded cancellation |
| Zero-copy, allocation-free hot paths | `struct`, `Span<T>`, `ref` safety rules | Spans can't cross `await`, be captured, or be stored in classes |
| Build-time metaprogramming | Incremental source generators, interceptors, F# type providers | Additive-only generators and `partial` stubs; no type-level functions |
| ML-style modelling on the same runtime | F# inference, DUs, CEs, quotations, units of measure | A smaller ecosystem; C#-first libraries and tooling |

## Where it falls short

- Nullable reference types and non-exhaustive switches produce warnings, not errors; `!` silences them ([type system §4](./type-system.md#4-nullable-reference-types)).
- Arrays are covariant, enums accept any integer, and integer arithmetic wraps by default ([type system §8](./type-system.md#8-soundness-holes)).
- No effect tracking: exceptions are unchecked and only `Task<T>` marks asynchrony ([effects §3](./effects.md#3-what-net-has-instead-of-handlers-and-layers)).
- Expression trees stopped growing around C# 3; modern syntax can't be quoted, and called methods are opaque to providers ([metaprogramming §5.2](./metaprogramming.md#52-limits-of-expression-trees)).
- No type-level computation, literal types or nameable structural types in C# ([metaprogramming §1](./metaprogramming.md#1-type-level-computation), [§2](./metaprogramming.md#2-derived-structural-types)).
- Reflection fights trimming and Native AOT; much of the ecosystem is mid-migration to generators ([runtime §4](./runtime.md#4-native-aot)).
- Ownership of pooled buffers, `IDisposable` and `Memory<T>` lives in prose; misuse compiles ([memory §6](./memory.md#6-linearity-affinity-uniqueness-in-the-types)).
- The GC documents no pause bound ([memory §3.2](./memory.md#32-flavours-and-pause-behaviour)).

## Try reading this

A small service module: a JSON client, a closed result hierarchy, pattern matching, async, a source-generated serializer, and an xUnit test. **(sketch)**

```csharp
using System.Net.Http.Json;
using System.Text.Json.Serialization;
using Xunit;

namespace Shop.Billing;

public readonly record struct InvoiceId(Guid Value);

public sealed record Invoice(InvoiceId Id, string Customer, decimal Total, DateOnly Due)
{
    public bool IsOverdue(DateOnly today) => Due < today && Total > 0;
}

public closed record ChargeResult;
public sealed record Charged(InvoiceId Id, string Receipt) : ChargeResult;
public sealed record Declined(InvoiceId Id, string Reason) : ChargeResult;

[JsonSerializable(typeof(Invoice[]))]
internal partial class BillingJson : JsonSerializerContext;

public sealed class Billing(HttpClient http, TimeProvider clock)
{
    public async Task<IReadOnlyList<Invoice>> OverdueAsync(CancellationToken ct = default)
    {
        var all = await http.GetFromJsonAsync("/invoices", BillingJson.Default.InvoiceArray, ct)
                  ?? throw new InvalidOperationException("empty response");
        var today = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        return [.. all.Where(i => i.IsOverdue(today)).OrderByDescending(i => i.Total)];
    }

    public static string Summarize(ChargeResult result) => result switch
    {
        Charged { Receipt: var r }              => $"paid ({r})",
        Declined { Reason: "insufficient_funds" } => "declined: no funds",
        Declined d                               => $"declined: {d.Reason}",
    };
}

public class BillingTests
{
    [Theory, InlineData("2026-12-01", 10, true), InlineData("2026-12-31", 10, false)]
    public void Overdue(string due, decimal total, bool expected) =>
        Assert.Equal(expected, new Invoice(new(Guid.NewGuid()), "acme", total, DateOnly.Parse(due))
                                   .IsOverdue(new DateOnly(2026, 12, 20)));
}
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](./syntax.md) | Every C# and F# construct, as code: lexical rules, literals, declarations, patterns, operators and precedence, async, `unsafe`, LINQ and computation expressions |
| [assessment](./assessment.md) | The research assessment: core ideas, what to take and leave for our language, open questions, sources |
| [type-system](./type-system.md) | Struct/class/record, numbers and UTF-16 text, generics and variance, static abstract members, F# inference and SRTP, nullable reference types, `closed`, `union`, DUs, patterns, units of measure, soundness holes |
| [metaprogramming](./metaprogramming.md) | Expression trees, LINQ translation, anonymous types, source generators, interceptors, reflection vs trimming, F# quotations, computation expressions, type providers |
| [effects](./effects.md) | Exceptions and filters, `using`, `async`/`await`, cancellation, async streams, F# `async` vs `task`, `and!`, `Result` |
| [runtime](./runtime.md) | CIL and the JIT, the GC in brief, ref safety and `ref struct`, `Span<T>` vs `Memory<T>`, `unsafe` and the C# 15 preview, Native AOT, reflection cost |
| [memory](./memory.md) | The memory model in depth: where values live, boxing, the collector, escape analysis, ref-safety rules vs Rust lifetimes, closures, `IDisposable`, async state machines, concurrency, escape hatches, rosetta tasks |
