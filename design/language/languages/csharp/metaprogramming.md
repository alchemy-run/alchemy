# C# and F#: metaprogramming

C# is the language that made "a lambda the library can read" mainstream. Assign `x => x.Age >= 18` to an `Expression<Func<Person, bool>>` and the compiler emits a tree of objects instead of IL; a LINQ provider walks that tree and writes SQL. Around that one idea .NET grew query syntax (a monad comprehension in SQL clothes), anonymous types (structural records derived from a projection), runtime-reified generics, attributes, compile-time source generators, interceptors and `CallerArgumentExpression`. F# adds typed quotations, computation expressions and type providers.

This page reads all of that against Sam's goal for our language: *the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types*, with C# LINQ called out by name.

Read against the Microsoft Learn sources as of 2026-12-20 (C# 14 on .NET 10, C# 15 on .NET 11, F# 11), the C# standard (draft v8) chapter on expressions, and the Roslyn design docs for generators and interceptors. Code is quoted or adapted from those sources unless marked *(sketch)*, which means written for this page and not compiled.

Related pages: [overview](./overview.md), [type system](./type-system.md) (records, pattern matching, unions, **literal types**), [effects](./effects.md), [runtime](./runtime.md) (trimming and AOT costs).

---

## 1. Type-level computation

### 1.1 No type operators

There is no `keyof`, `Partial<T>`, `Pick<T, K>`, `Omit`, conditional or template-literal types, and no row polymorphism; a type can't be computed from another type in source. Every "mapped type" in .NET is produced by a source generator writing a new nominal type:

```ts
// TypeScript
type OrderPatch = Partial<Pick<Order, "qty" | "region">>;
```

```csharp
// (sketch) C#: a generator reads [Patch(nameof(Order.Qty), nameof(Order.Region))] and writes
[GeneratePatch(typeof(Order), nameof(Order.Qty), nameof(Order.Region))]
public partial record OrderPatch;            // generated: int? Qty; string? Region; Apply(Order)
```

Ours: types are values and `Partial` is an ordinary function ([design §6.2](../../design.md#62-type-level-computation)).

### 1.2 Generic math: static abstract interface members

C# 11 lets interfaces declare `static abstract` members, including operators, so a type parameter can require them. This is type-class dispatch resolved by the JIT per instantiation.

```csharp
static T Sum<T>(IEnumerable<T> xs) where T : INumber<T>
{
    T acc = T.Zero;
    foreach (var x in xs) acc += x;
    return acc;
}

public interface IParseable<TSelf> where TSelf : IParseable<TSelf>
{
    static abstract TSelf Parse(string s);
}
```

It is the closest C# comes to "a function on types" at compile time, and expression trees can't use it. The constraint machinery behind it (self-constraints, `static virtual` defaults, `IAdditionOperators<TSelf, TOther, TResult>`) and F#'s statically resolved type parameters are in [type-system §3](./type-system.md#3-generics).

### 1.3 F# type providers: types derived from external schemas

A type provider is a compiler plugin that **provides types** from a static parameter (a literal string, a file path, a URL, a connection string). It is the one mainstream feature where a type is computed from data at compile time.

```fsharp
type Orders = CsvProvider<"samples/orders.csv">        // FSharp.Data
for row in Orders.Load("orders-2026.csv").Rows do
    printfn $"{row.Customer} {row.Total}"              // columns are typed properties

type T = RegexTyped< @"(?<AreaCode>^\d{3})-(?<Phone>\d{3}-\d{4}$)">
let r = T().Match("425-555-2345").AreaCode.Value       // groups become properties
// an invalid pattern is a compile error
```

| Kind | What it emits | Limits |
| --- | --- | --- |
| *Erased* | Types that exist only for the checker, compiled to operations on a representation type (a CSV row is a `string[]`, a provided regex is `Regex`) | Can describe "a potentially infinite information space" lazily, but only the current assembly can use them |
| *Generative* | Real .NET types in the assembly | |

Limits from the tutorial, for both: no provided generic types or generic methods, no nested types with static parameters, providers can't report warnings, and the IDE reruns them on invalidation signals.

Erasure is exactly a refinement over a representation: `Row` is `string[] where length == 3 and parses(…)`, with the proof discarded.

---

## 2. Derived structural types

### 2.1 What C# has

| Construct | Structural? | Names at runtime? | Can appear in a signature? |
| --- | --- | --- | --- |
| Anonymous type `new { a.Name, Total = t }` | Within an assembly (same names, types, order) | Yes, real properties | No (unnameable) |
| Tuple `(string Name, decimal Total)` | Yes, by position; names are compile-time only | No: `Item1`, `Item2` | Yes |
| Record `record R(string Name)` | No: nominal, with structural equality | Yes | Yes |
| C# 15 `union U(A, B)` | Nominal union of named cases | Case types yes | Yes |

```csharp
(string Name, decimal Total) Pair(Customer c, Order o) => (c.Name, o.Total);
var t = Pair(c, o);
t.Name;                                   // compiler rewrites to t.Item1
(string Who, decimal Amt) u = t;          // allowed: names don't participate in identity
```

### 2.2 Anonymous types: structural types derived from a projection

`new { c.Name, o.Total }` declares a nameless sealed class with read-only properties `Name` and `Total`, typed from the expressions. Names are *projected*: `c.Name` means `Name = c.Name`.

```csharp
var row = new { c.Name, o.Total, Year = o.Date.Year };
// class <>f__AnonymousType0<T1,T2,T3> { string Name; decimal Total; int Year; Equals; GetHashCode; ToString }
var copy = row with { Year = 2027 };     // C# 10: `with` works on anonymous types
```

The standard's identity rule: "Within the same program, two anonymous object initializers that specify a sequence of properties of the same names and compile-time types in the same order will produce instances of the same anonymous type." Equality is structural over all properties. So it is structural *within an assembly*, keyed on ordered names and types, and nominal across assemblies.

What they can't do: you can't write their type, so they can't cross a method signature (only `var`, generics and `object`/`dynamic`). They exist to carry derived shapes through a query, and the query's own type inference threads them along (`IQueryable<<anonymous type: string Name, decimal Total>>`).

The closest built-in derivation is a LINQ projection, which derives a structural type from an expression but can't name it.

### 2.3 F# anonymous records

F# anonymous records are nameable structural records: `{| Name: string; Total: decimal |}` is a type you can write in a signature, with structural equality *and comparison*, struct variants, and JSON serialization by shape.

```fsharp
let stats r = {| Diameter = r * 2.0; Area = Math.PI * r ** 2.0 |}
let show (s: {| Area: float; Diameter: float |}) = printfn $"{s.Area}"

let d  = {| X = 1; Y = 2 |}
let d2 = {| d with Z = 3 |}          // copy-and-update can ADD a field: {| X; Y; Z |}
let d3 = {| someNamedRecord with Y = 2 |}   // extend a nominal record into a structural one
```

Copy-and-update that widens the shape is row extension (`{ name: Text, ..R }` in [§5.5](../../design.md#55-records-rows-unions-literals)). Still missing: no width subtyping ("anonymous records do not support structural subtyping – they require exact field matching"), no field removal, no pattern matching on them. F# 11 adds record spreads (`...source`) for composing anonymous records.

---

## 3. Compile-time execution

### 3.1 Source generators (incremental)

A generator is a compiler plugin that reads the compilation (syntax trees, semantic model, additional files, MSBuild properties) and **adds** C# source. Design constraints, from the Roslyn docs: *additive only* (may not modify user code), generators run *unordered* and can't see each other's output, and outputs must be deterministic.

```csharp
[Generator]
public class ConstsFromTxt : IIncrementalGenerator
{
    public void Initialize(IncrementalGeneratorInitializationContext ctx)
    {
        var files = ctx.AdditionalTextsProvider.Where(static f => f.Path.EndsWith(".txt"));
        var pairs = files.Select((t, ct) =>
            (name: Path.GetFileNameWithoutExtension(t.Path), content: t.GetText(ct)!.ToString()));
        ctx.RegisterSourceOutput(pairs, (spc, p) => spc.AddSource($"Consts.{p.name}", $$"""
            public static partial class ConstStrings { public const string {{p.name}} = "{{p.content}}"; }
            """));
    }
}
```

The incremental API is LINQ again: `Initialize` declares a pipeline of `Select`/`Where`/`Combine`/`Collect` over *providers*, and the host re-runs a step only when its input changed by **value equality**. The cookbook's rules follow from that: models must be value-equatable records, never `ISymbol` or `SyntaxNode`; drive generators from a marker attribute via `ForAttributeWithMetadataName` (about 99x cheaper than scanning syntax); emit text, not syntax nodes.

```csharp
// the user-facing side: partial declarations completed by a generator
[JsonSerializable(typeof(Order))]
internal partial class AppJson : JsonSerializerContext { }   // System.Text.Json writes the rest

[GeneratedRegex(@"^\d{3}-\d{4}$")]
private static partial Regex Phone();                         // regex compiled to C# at build
```

The cookbook rules out, on purpose: implementing language features with generators ("dialects of C#"), and any code rewriting (logging injection, IL weaving, call-site rewriting).

### 3.2 Analyzers

Analyzers share the generator host and APIs and report diagnostics (with optional code fixes) from the semantic model. Generators can't report warnings about user intent well on their own, so the guidance pairs each marker-attribute generator with an analyzer that checks the user's declarations.

### 3.3 Interceptors

Interceptors are the call-site rewriting the generator design excluded, added narrowly: a generated method declares, by source location, which calls it replaces. Stable since the .NET 9.0.2xx SDK.

```csharp
app.MapGet("/orders/{id}", (int id) => ...);   // L1: the call the generator sees

// generated, in a namespace listed in <InterceptorsNamespaces>
file static class Generated
{
    [InterceptsLocation(version: 1, data: "…xxHash128 of file + position of MapGet…")]
    public static RouteHandlerBuilder MapGet_L1(this IEndpointRouteBuilder app,
        string pattern, Delegate handler) => /* AOT-safe, no reflection */;
}
```

Rules: one interceptor per call site; only ordinary method calls (not constructors, properties, operators, delegate conversions); signatures must match modulo names, defaults and `params`; projects opt in per namespace. ASP.NET's Request Delegate Generator and the configuration binder use them to make reflection-heavy APIs AOT-safe *without changing the API*: the generator sees the lambda's syntax and types at the call site, and swaps in specialized code.

That is the pattern we care about: a library function whose generic, reflective implementation is replaced per call site by code derived from the argument's static structure. In our language it is just compile-time evaluation of a staged function ([design §8.1](../../design.md#81-three-stages)).

### 3.4 `nameof` and `CallerArgumentExpression`

`nameof` is a compile-time string constant for a symbol, refactor-safe; since C# 14 it accepts unbound generics (`nameof(List<>)` is `"List"`).

`CallerArgumentExpression` captures **the source text of an argument** at the call site, so a library can print the code a caller wrote. It is the poor man's quotation: text, not a tree, but available for any parameter type.

```csharp
public static void Require(bool condition,
    [CallerArgumentExpression(nameof(condition))] string? expr = null)
{
    if (!condition) throw new ArgumentException($"Failed: {expr}");
}

Require(order.Qty > 0 && order.Total <= limit);
// ArgumentException: Failed: order.Qty > 0 && order.Total <= limit
```

Siblings `[CallerMemberName]`, `[CallerFilePath]`, `[CallerLineNumber]` work the same way: the compiler writes literals into IL at each call. They work on extension receivers too (`Enumerable.Range(0, 10)` appears in the message when it is the `this` argument).

---

## 4. Runtime type reflection

### 4.1 `System.Reflection` and reified generics

Every object knows its exact runtime type, generic arguments included. The CLR keeps generic instantiations distinct, so `typeof(List<int>)` and `typeof(List<string>)` are different `Type` objects, and an open definition `List<>` is a value too.

```csharp
Type t = typeof(Dictionary<string, List<int>>);
t.IsGenericType;                       // true
t.GetGenericTypeDefinition();          // Dictionary`2
t.GetGenericArguments()[1];            // List`1[Int32]
typeof(List<>).MakeGenericType(typeof(Guid));   // build List<Guid> at run time

static string Describe<T>() => typeof(T).Name;  // T is real at run time, unlike Java/TS
foreach (var p in typeof(Order).GetProperties())
    Console.WriteLine($"{p.Name}: {p.PropertyType}");
```

Reflection reports IL-level facts (`IsAssembly`/`IsFamily` rather than `internal`/`protected`) and loses C#-only facts: tuple element names are replaced by `Item1…` at compile time, nullable reference annotations and `dynamic` survive only as attributes.

### 4.2 Attributes

Attributes are typed metadata, positional (constructor) and named (property) arguments restricted to constants, `typeof` and arrays of those. They are the main way C# code talks to frameworks, and since source generators, to the compiler.

```csharp
[AttributeUsage(AttributeTargets.Property)]
public sealed class IamAction(string action) : Attribute { public string Action { get; } = action; }

public record Bucket([property: IamAction("s3:GetObject")] string Name);

var a = typeof(Bucket).GetProperty("Name")!.GetCustomAttribute<IamAction>();   // "s3:GetObject"
```

Attribute arguments are constants, so an attribute can't mention an expression, a lambda or a generic type parameter's runtime value. C# 11 allows generic attributes (`[Validator<Order>]`).

### 4.3 `dynamic`

`dynamic` is a static type that turns off static checking: member access, calls and operators on it are packaged as call-site objects and bound at run time by the DLR, with overload resolution done then.

```csharp
dynamic d = JsonNodeLike(...);
int n = d.items.Count + 1;      // resolved at run time; RuntimeBinderException on failure
```

For our purposes it is the anti-pattern: types erased back into strings.

### 4.4 `Reflection.Emit`

`System.Reflection.Emit` builds types and methods as IL at run time (`TypeBuilder`, `DynamicMethod`, `ILGenerator`); it is what `RegexOptions.Compiled` and many serializers used. It is incompatible with trimming and unavailable under Native AOT ([runtime §4](./runtime.md#4-native-aot)).

### 4.5 Why reflection fights trimming and AOT

The trimmer is a whole-program reachability analysis. `type.GetMethods()` on an unknown `type` defeats it. .NET's answer is a small dataflow type system over `Type` values: `[DynamicallyAccessedMembers]` is "a contract, not a hint", and requirements "flow backward from the reflection usage to the source of the `Type` value".

```csharp
void PrintMethodNames(
    [DynamicallyAccessedMembers(DynamicallyAccessedMemberTypes.PublicMethods)] Type type)
{
    foreach (var m in type.GetMethods()) Console.WriteLine(m.Name);
}
PrintMethodNames(typeof(DateTime));   // trimmer keeps DateTime's public methods

[RequiresUnreferencedCode("Plugins are not known at publish time")]
void LoadPlugin(string path) => Assembly.LoadFrom(path);   // warning bubbles to every caller
```

Native AOT adds `[RequiresDynamicCode]` for runtime code generation, with intrinsic exceptions when arguments are statically visible (`typeof(List<>).MakeGenericType(typeof(int))` is fine; `MakeGenericType(someType)` warns).

The ecosystem's resolution is the most important fact in this section: Microsoft's guidance for serializers is "the best option is often to rewrite the system to use source generation" (System.Text.Json, configuration binding, `[GeneratedRegex]`). Runtime type reflection is being replaced, library by library, with compile-time reflection that emits ordinary code. Our design should start where .NET is ending up.

---

## 5. Runtime code and syntax reflection

### 5.1 Expression trees: code as data

"When a lambda expression is assigned to a variable of type `Expression<TDelegate>`, the compiler emits code to build an expression tree that represents the lambda expression." The conversion is target-typed: the same lambda text produces IL or a tree depending on where it goes.

```csharp
Func<int, bool>             f = num => num < 5;   // IL
Expression<Func<int, bool>> e = num => num < 5;   // a LambdaExpression object
// `var e = num => num < 5;` gives Func<int,bool>: the natural type is the delegate
```

What the compiler emits for `e` is roughly the factory calls you could write yourself:

```csharp
ParameterExpression num = Expression.Parameter(typeof(int), "num");
Expression<Func<int, bool>> e =
    Expression.Lambda<Func<int, bool>>(
        Expression.LessThan(num, Expression.Constant(5)),
        num);
```

#### Inspecting

Every node derives from `Expression` and carries `NodeType` and `Type`; method calls carry the resolved `MethodInfo`, member accesses the `MemberInfo`. Nothing about the source text survives (no parentheses; `+` is left-associative in the tree; all-constant subtrees are folded by the compiler: `() => 1 + 2 + 3 + 4` becomes `Constant(10)`).

```csharp
Expression<Func<Order, bool>> pred = o => o.Total > 1000 && o.Region == "EU";

var body = (BinaryExpression)pred.Body;                    // NodeType = AndAlso
var left = (BinaryExpression)body.Left;                    // GreaterThan
var member = (MemberExpression)left.Left;                  // o.Total
Console.WriteLine(member.Member.Name);                     // "Total"
Console.WriteLine(((ConstantExpression)left.Right).Value); // 1000
```

#### Captured variables

A captured local is not inlined. It appears as a field read on a compiler-generated closure object held in a `ConstantExpression`. That is what lets EF Core turn it into a SQL *parameter* and reuse a cached plan.

```csharp
int min = 1000;
Expression<Func<Order, bool>> pred = o => o.Total > min;
// Body.Right is MemberExpression(
//     Expression: ConstantExpression(<>c__DisplayClass0_0 instance),
//     Member:     field "min")
```

The docs warn about the consequence: the tree holds a live reference, so a captured `IDisposable` can be disposed before the compiled delegate runs ("a runtime error representing a compile-time construct").

#### Visiting and rewriting

Trees are immutable. `ExpressionVisitor` walks every node type and rebuilds only the spine above what you replace, sharing the rest. The docs' example flips `&&` to `||`:

```csharp
public class AndAlsoModifier : ExpressionVisitor
{
    public Expression Modify(Expression e) => Visit(e);

    protected override Expression VisitBinary(BinaryExpression b)
    {
        if (b.NodeType == ExpressionType.AndAlso)
            return Expression.MakeBinary(ExpressionType.OrElse,
                Visit(b.Left), Visit(b.Right), b.IsLiftedToNull, b.Method);
        return base.VisitBinary(b);
    }
}
```

A rewriter of the kind IAM inference would need, collecting every member a closure touches:

```csharp
// (sketch) which properties of the entity does a predicate read?
sealed class ReadSet : ExpressionVisitor
{
    public readonly HashSet<string> Members = new();
    protected override Expression VisitMember(MemberExpression m)
    {
        if (m.Expression is ParameterExpression) Members.Add(m.Member.Name);
        return base.VisitMember(m);
    }
}
```

#### Compiling

`LambdaExpression.Compile()` turns a tree into a delegate. Compile once and keep the delegate; the docs explicitly advise *against* caching by tree comparison because deciding that two trees are the same algorithm costs more than compiling.

```csharp
Func<Order, bool> run = pred.Compile();
bool hit = run(order);
```

Under Native AOT there is no JIT, so "`System.Linq.Expressions` always use their interpreted form". The tree is still data; only its execution changes.

#### Building at runtime

The factory methods can build more than the compiler will accept from a lambda: blocks, assignments, loops (`Expression.Loop` with `Break` labels), `try/catch`. A dynamic filter over any entity type:

```csharp
// adapted from "Query based on run-time state"
static IQueryable<T> TextFilter<T>(IQueryable<T> source, string term)
{
    var props = typeof(T).GetProperties().Where(p => p.PropertyType == typeof(string));
    var x = Expression.Parameter(typeof(T));
    var contains = typeof(string).GetMethod("Contains", [typeof(string)])!;
    Expression body = props
        .Select(p => (Expression)Expression.Call(Expression.Property(x, p), contains,
                                                 Expression.Constant(term)))
        .Aggregate(Expression.OrElse);
    return source.Where(Expression.Lambda<Func<T, bool>>(body, x));
}
```

### 5.2 Limits of expression trees

From the Learn page's list. The root cause the docs give: expression trees "don't support new expression node types. It would be a breaking change for all libraries interpreting expression trees." The node set froze around C# 3/4 (the factory API grew statements in .NET 4, the compiler never learned to emit them).

| Not allowed in a lambda converted to `Expression<…>` | Consequence |
| --- | --- |
| Statement bodies, assignment, loops | Only single-expression lambdas; factorial must be `Enumerable.Range(1, n).Aggregate(…)` |
| `async`/`await` | No async predicates |
| Pattern matching (`is`, `switch` expressions), discards, deconstruction | Modern C# idioms fall back to `?:` chains |
| Tuple literals, tuple `==`, `with` | Use anonymous types instead |
| `?.`, `??=`, `throw` expressions, interpolated strings | Write `x == null ? null : x.Y`, `string.Format` |
| Local functions, `base`, method groups | Only calls to resolvable methods |
| Named/optional/`params` arguments, index/range `^`/`..`, collection expressions | Spell out every argument |
| `ref`/`out`/`in`, `ref struct`, pointers, `dynamic` | |
| Static abstract interface members | No generic math inside queries |
| Recursion | A tree can't call itself |

Two further limits that bite us: a method body is IL, not a tree, unless the author wrote it as an `Expression` (no "reflect any function"); and the tree has no source positions, so provider errors can't point at the user's code.

### 5.3 F# quotations

`<@ … @>` quotes any F# expression (statements, `let`, recursion, pattern matching, sequence expressions) as `Expr<'T>`; `<@@ … @@>` gives an untyped `Expr`. `%e` and `%%e` splice. Inline function constraints are kept, so `<@ negate 1.0 @>` can be evaluated.

```fsharp
let threshold = <@ 1000m @>
let pred : Expr<Order -> bool> = <@ fun o -> o.Total > %threshold && o.Region = "EU" @>

let rec reads = function
    | Patterns.PropertyGet(Some (Patterns.Var v), p, []) -> [p.Name]
    | ExprShape.ShapeVar _ -> []
    | ExprShape.ShapeLambda(_, body) -> reads body
    | ExprShape.ShapeCombination(_, args) -> List.collect reads args
```

`ExprShape` gives a three-case view (`Var`, `Lambda`, `Combination`) that every node fits, so generic traversals don't need one case per node kind. `DerivedPatterns.SpecificCall <@ add @>` matches calls to a known function, the docs' example rewrites `add` to `mul`.

`[<ReflectedDefinition>]` on a `let` stores the definition's quotation in the assembly so it can be fetched at run time (`Expr.TryGetReflectedDefinition`). That fixes the gap LINQ providers hit: a helper function *called* from a quotation can itself be inlined from its reflected tree instead of being an opaque call. Fable (F# to JS) and WebSharper translate F# to JavaScript this way.

Evaluation needs a library (`FSharp.Quotations.Evaluator`, or `LeafExpressionConverter`, which converts quotations to LINQ expression trees).

### 5.4 Expression trees vs quotations

| | C# expression trees | F# quotations |
| --- | --- | --- |
| Trigger | Target type `Expression<…>` (implicit) | Explicit `<@ … @>`, or `Quote` builder, or `[<ReflectedDefinition>]` |
| Typing | `Expression<TDelegate>`, node `Type`s | `Expr<'T>` typed, `Expr` untyped |
| Coverage | Expressions only, frozen ~C# 3 | Whole language incl. `let rec`, `match`, loops |
| Splicing | None in syntax (build with factories) | `%` / `%%` |
| Definitions as trees | No | `[<ReflectedDefinition>]` |
| Execute | `.Compile()` (or interpreter under AOT) | External evaluator, or convert to LINQ |
| Main consumer | `IQueryable` providers (EF Core) | `query { }`, Fable/WebSharper, type providers' `invokeCode` |

C#'s implicit conversion is why LINQ feels seamless (users never write a quote); F#'s explicit quotes are why F#'s trees are complete and composable.

---

## 6. DSL embedding

### 6.1 LINQ query syntax is a syntactic rewrite

A query expression is translated to method calls **before** type binding or overload resolution: "a syntactic mapping", so any type with methods of the right names and shapes can be queried (C# standard §12.22.3).

```csharp
var bigSpenders =
    from c in customers
    from o in c.Orders
    where o.Total > 1000
    orderby o.Total descending
    select new { c.Name, o.Total };
```

The standard's own translation of the `from … from … select` core:

```csharp
customers
    .SelectMany(c => c.Orders, (c, o) => new { c, o })   // second `from`
    .Where(x => x.o.Total > 1000)                          // `where`
    .OrderByDescending(x => x.o.Total)                     // `orderby … descending`
    .Select(x => new { x.c.Name, x.o.Total });             // `select`
```

`x` is a *transparent identifier*: the compiler packs every range variable in scope into an anonymous type (`new { c, o }`) and rewrites later references `o.Total` to `x.o.Total`. Each extra `from`, `let` or `join` adds another layer (`new { x, n = … }`, then `y.x.c.Name`).

| Clause | Becomes |
| --- | --- |
| `from T x in e` | `e.Cast<T>()` |
| second `from` | `SelectMany(x => e2, (x, y) => …)` |
| `let n = e` | `Select(x => new { x, n = e })` |
| `where p` | `Where(x => p)` |
| `join … on k1 equals k2` | `Join(inner, x => k1, y => k2, (x, y) => …)` |
| `join … into g` | `GroupJoin(…)` |
| `orderby k1, k2 descending` | `OrderBy(…).ThenByDescending(…)` |
| `group v by k` | `GroupBy(x => k, x => v)` |
| `… into x2 rest` | `from x2 in (query) rest` (continuation) |

### 6.2 It is a monad comprehension

The standard specifies the *query-expression pattern* as a shape, not an interface. `SelectMany` with a result selector is monadic bind fused with map; `Select` is map; `Where` needs a zero.

```csharp
class C<T> {
    public C<T> Where(Func<T, bool> predicate);
    public C<U> Select<U>(Func<T, U> selector);
    public C<V> SelectMany<U, V>(Func<T, C<U>> selector, Func<T, U, V> resultSelector);
    public O<T> OrderBy<K>(Func<T, K> keySelector);           // O<T> unlocks ThenBy
    public C<G<K, T>> GroupBy<K>(Func<T, K> keySelector);
    // Join, GroupJoin, Cast …
}
```

The note that matters: "the methods can request delegates or expression trees because anonymous functions are convertible to both." So the same query text means *run this code* for `IEnumerable<T>` and *hand me this code as data* for `IQueryable<T>`. Any monad gets `from` syntax for free:

```csharp
// (sketch) a Result monad with query syntax
static Result<V> SelectMany<T, U, V>(this Result<T> r, Func<T, Result<U>> f, Func<T, U, V> g) =>
    r.IsOk ? f(r.Value).Map(u => g(r.Value, u)) : Result<V>.Err(r.Error);

var total = from cart  in LoadCart(id)
            from price in Price(cart)
            select cart.Items.Count * price;      // short-circuits on the first Err
```

Limits of the comprehension: no `let!`-style statements, no applicative `and!`, no custom keywords. F# computation expressions ([§6.5](#65-f-computation-expressions)) cover all three.

### 6.3 `IEnumerable<T>` vs `IQueryable<T>`

The two are distinguished only by the parameter types of the operator overloads, chosen at compile time by the static type of the source.

```csharp
// System.Linq.Enumerable
IEnumerable<T> Where<T>(this IEnumerable<T> s, Func<T, bool> p);
// System.Linq.Queryable
IQueryable<T> Where<T>(this IQueryable<T> s, Expression<Func<T, bool>> p);
```

| | `IEnumerable<T>` | `IQueryable<T>` |
| --- | --- | --- |
| Lambda becomes | delegate (IL) | `Expression<Func<…>>` tree |
| Query object holds | the delegates, run on enumeration | `Expression` + `Provider` |
| `Where` does | wraps an iterator | wraps the tree in a `MethodCallExpression` and calls `Provider.CreateQuery` |
| Execution | deferred, streaming or buffering per operator | provider translates the whole tree (SQL, OData, …) on enumeration |

The docs classify every operator as immediate (`Count`, `First`, `ToList`), deferred-streaming (`Select`, `Where`) or deferred-nonstreaming (`OrderBy`, `GroupBy`). Calling `AsEnumerable()` mid-chain moves the rest of the query from the provider into memory.

### 6.4 How a LINQ provider becomes SQL

`IQueryable` is two fields: `Expression` (the whole query as a tree, each operator a `MethodCallExpression` on `Queryable.Where` etc.) and `Provider`. EF Core's pipeline, per its docs:

1. Build a representation from the LINQ tree; **cache** it.
2. Turn evaluable client-side subtrees (captured locals, constant method calls) into **parameters**.
3. Translate the rest to SQL; send it with the parameters.
4. Materialize rows into entities.

```csharp
var city = "London";
var q = db.Customers.Where(c => c.City == city).Select(c => new { c.Name, c.Phone });
// SELECT [c].[Name], [c].[Phone] FROM [Customers] AS [c] WHERE [c].[City] = @city
```

Untranslatable code is the interesting edge. Since EF Core 3.0, client evaluation is allowed only in the **top-level projection**; a `Where` that calls an arbitrary C# method throws rather than silently pulling the table into memory. A method's *body* is invisible (it is IL, not a tree), so a provider can only translate calls it recognizes by `MethodInfo`. EF's escape hatch makes that explicit: map a C# method signature to a SQL function, and "the body of the CLR method is not important… EF Core only cares about the method signature."

```csharp
public int CommentedPostCountForBlog(int blogId) => throw new NotSupportedException();
modelBuilder.HasDbFunction(typeof(BloggingContext)
    .GetMethod(nameof(CommentedPostCountForBlog), [typeof(int)])!)
    .HasName("CommentedPostCountForBlog");
```

This is the key design lesson: a tree is only as inspectable as its leaves. Calls into opaque code stop translation.

### 6.5 F# computation expressions

A computation expression `builder { … }` is translated into calls on a builder object, the way LINQ translates query syntax, but covering all control flow.

```fsharp
type ResultBuilder() =
    member _.Bind(r, f) = Result.bind f r
    member _.Return x = Ok x
    member _.ReturnFrom r = r
    member _.Zero() = Ok ()
let result = ResultBuilder()

let place order = result {
    let! stock = reserve order.Sku order.Qty      // Bind
    and! price = quote order.Sku                  // MergeSources: applicative, independent
    if price > limit then return! Error "too expensive"
    return { Order = order; Price = price }
}
```

| Syntax | Builder member |
| --- | --- |
| `let! p = e in ce` | `Bind(e, fun p -> {{ce}})` |
| `let! … and! …` | `MergeSources` / `BindN` (applicative) |
| `return e` / `return! e` | `Return` / `ReturnFrom` |
| `yield` / `yield!` | `Yield` / `YieldFrom` |
| `for x in xs do ce` | `For(xs, fun x -> {{ce}})` |
| `while`, `try/with`, `try/finally`, `use` | `While`, `TryWith`, `TryFinally`, `Using` |
| `ce1; ce2` | `Combine({{ce1}}, Delay(fun () -> {{ce2}}))` |
| whole body | `Run(Delay(fun () -> {{ce}}))` |
| `Quote` member present | the body is passed to `Run` **as a quotation** |
| `[<CustomOperation("where")>]` | new keywords (`where`, `select`, `groupBy`, `sortBy`) |

The `Quote` member is where both halves meet: F#'s `query { }` is a builder with `Quote`, so the whole computation, including `for` and custom operators, arrives as an `Expr` and is converted to a LINQ expression tree for `IQueryable`. The docs add the honest limit: only constructs the provider can translate work, and an unsupported operator throws `NotSupportedException` at run time.

The built-in `async { }` and `task { }` builders, and what they say about effects, are in [effects §5](./effects.md#5-f-async-task-and-result).

---

## 7. Limits at a glance

| Mechanism | Strength | Cost |
| --- | --- | --- |
| Expression trees | Implicit quoting; typed nodes with resolved `MethodInfo`; `Compile()` | Frozen node set; expressions only; opaque callees; no source positions |
| LINQ query syntax | Any monad by shape; same text runs or quotes | No statements, no `and!`, no custom keywords |
| F# quotations + CEs | Whole language quoted; splices; `[<ReflectedDefinition>]`; applicative and quoted builders | Explicit; evaluation needs a library; untranslatable operators fail at run time |
| Reflection | Reified generics; attributes; `MakeGenericType` | Fights trimming/AOT; loses C#-only facts (tuple names, nullability) |
| Source generators | Hermetic, incremental, value-cached | Additive only; unordered; can't see each other; `partial` stubs everywhere |
| Interceptors | Per-call-site specialization without API change | Keyed by file hash + position; ordinary calls only |
| Type providers | Types from data at compile time | No provided generics; erased types assembly-local |
| Type-level computation | Static abstract members, SRTP | No type operators; mapped types only via generated nominal types |

---

## 8. Scorecard against Sam's goals

| Goal | C# | F# | One line |
| --- | --- | --- | --- |
| Dependent types | None | None | Generic math and F# units of measure are the nearest; no value in a type. |
| Mapped types | None | Partial | C# only via generators writing nominal types; F# anonymous-record copy-and-update adds fields, type providers compute types from data. |
| Runtime type reflection | Strong | Strong | Reified generics, attributes, `MakeGenericType`; but it fights trimming/AOT and the ecosystem is moving it to compile time. |
| Runtime code/syntax reflection | Partial | Strong | C# expression trees are inspectable, rewritable and compilable but only single expressions with a frozen node set; F# quotes the whole language and stores definitions. |
| Literal types | None | Partial | C# has `const`/`enum`; F# type-provider static parameters accept literals at type level. Details: [type-system §7](./type-system.md#7-literal-types-absent). |
| Derived structural types | Partial | Partial | C# anonymous types derive shapes from projections but can't be named; F# anonymous records can be named and widened but not narrowed or subtyped. |

---

## 9. Design notes for us

### What we take

1. **Expression trees as the model for "a closure the runtime can inspect and translate".** One lambda, two meanings, chosen by the target type: run it, or hand it over as data. For us the second meaning feeds three consumers:
   - *Query translation*: a `Frame` or table filter receives the predicate's syntax and emits SQL or a columnar kernel ([§11.5](../../design.md#115-dataframes-and-other-dsls)).
   - *IAM inference*: a visitor over a runtime closure's tree finds every capability call and its arguments, the way `ReadSet` above finds members ([§11.2](../../design.md#112-iam-from-effect-rows)).
   - *Closure serialization*: EF Core already separates a closure into a shape (cached, translated once) and its captured constants (turned into parameters). That is `(body hash, captures)` from [§8.2](../../design.md#82-closure-serialization) by another name.

   ```
   // (sketch) ours: a parameter typed `Code<A -> B>` receives the quoted lambda
   fn where<n, R>(df: Frame<n, R>, p: Code<Row<R> -> Bool>) -> Frame<?m, R> needs { Reflect }
   let adults = df.where(fn r => r.age >= 18)   // caller writes a plain lambda
   ```

2. **Query syntax as a pattern, not an interface.** C#'s specification of `from` as a syntactic rewrite to `SelectMany`/`Select`/`Where` by name, plus F#'s `Bind`/`MergeSources`/`Quote` table, is a compact recipe for "do-notation any library can implement, including applicative and quoted variants". Our syntax-extension mechanism ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)) should be able to express both tables.

3. **Anonymous types' projection rule.** `new { c.Name, o.Total }` takes field names from the expressions. A projection that derives a record type by naming expressions is the everyday form of a mapped type, and our rows can make it first class and nameable ([§6.2](../../design.md#62-type-level-computation)).

4. **Captures become parameters.** Separating the constant-free shape of a tree from its captured values gives a stable cache key (EF's query plan cache) and a deploy identity. Our closure hash should hash the shape, with captures listed separately, so the same lambda capturing a different bucket is "same code, different binding".

5. **`CallerArgumentExpression` as cheap provenance.** Every assertion, invariant failure and refinement obligation should carry the source of the expression that failed. In our language that is a free consequence of having the tree; we should make sure verdicts print it.

6. **Reflection's endpoint is compile time.** .NET's trimming story (dataflow-tracked `Type` values, `[RequiresUnreferencedCode]` bubbling to callers) is an effect system for reflection added after the fact, and the fix the ecosystem settled on is source generation. This supports [§8.3](../../design.md#83-reflection)'s "reflection is an effect": make it tracked from the start, and make derivation `comptime` ([§6.4](../../design.md#64-derivation)) so shipped code never needs runtime type metadata.

7. **Incremental generators' caching rule.** A compile-time step reruns only when its input changes *by value*; models must be value-equatable. That is our hash ladder applied to comptime code ([§13.1](../../design.md#131-identity)).

8. **Type providers as "types from data at compile time"**, erased to a representation plus a refinement. A JSON schema, an OpenAPI document or an HTML spec table ([§11.4](../../design.md#114-typed-dom)) should be readable by `comptime` code to produce types, with the read recorded in the closure hash so the type changes when the file does.

### What we leave

- **A frozen node set.** C#'s trees stopped growing because every consumer pattern-matches every node kind. Our `Syntax` type should be the kernel's term language (small, stable by construction) plus elaboration, and consumers should use a shape view like F#'s `ExprShape` so new surface forms don't break them.
- **Opaque leaves.** A LINQ provider can't see into a called method. In our language every definition already carries its tree (the content hash covers it), so a translator can inline callees the way `[<ReflectedDefinition>]` allows, with no opt-in attribute.
- **Implicit, target-typed quoting with no visible marker.** It is convenient, but in C# the same lambda silently changes meaning (and capabilities) based on an overload, and `var` picks the delegate. If we quote implicitly ([open question 13](../../design.md#open-question-13-implicit-or-explicit-stages)), the type `Code<…>` must be visible on hover and in the signature.
- **Runtime-only failure for untranslatable code.** EF throws at run time when a `Where` can't be translated; F#'s `query` throws `NotSupportedException`. A translator in our language should be a total function on a refined `Syntax` subset, so "is this translatable?" is a type error.
- **Unnameable structural types and erased tuple names.** Derived shapes must be nameable and must keep their field names at run time (they are `data`, they have codecs).
- **`dynamic`, `Reflection.Emit`, enums that admit any integer.**
- **Additive-only metaprogramming.** Generators can't modify code, so C# needed `partial` declarations and then interceptors keyed by file hash and byte offset. Staged functions evaluated at compile time do both without a side channel.

### Questions for us

1. Is the quoted form of a closure the same tree whose hash is its identity ([§8.2](../../design.md#82-closure-serialization)), or a separate, elaborated `Syntax` view? EF needs types on nodes and resolved callees; the hash should probably not depend on elaboration details.
2. Is `Code<A -> B>` (the inspectable closure) a subtype of `A -> B`, so a quoted lambda can always be run, and does requesting it require `Reflect` ([§8.3](../../design.md#83-reflection))? C# says yes and no respectively.
3. Should a translator's accepted subset be a type (a refinement on `Syntax`, so untranslatable predicates don't compile) or a verdict (`Unknown` with the offending node)?
4. How are captures classified in a quoted closure: deploy values that become bindings, plain `data` that becomes parameters, and `cap` which is rejected? EF's "constant vs parameter" split is the two-way version of our three kinds ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)).
5. Do we want F#-style applicative `and!` in our effect syntax so independent effects in a runtime closure are visible as independent (parallel IAM-relevant calls, batched queries)?
6. Can type providers be ordinary `comptime` functions over a file read, and how is that read made hermetic and cached ([§8.1](../../design.md#81-three-stages))?
7. Literal types: do F#'s static parameters suggest that any literal can be lifted to a type argument (`Regex<"…">`, `Arn<"photos">`), making literal types a special case of dependent types over `data` ([§5.5](../../design.md#55-records-rows-unions-literals))?

---

## Sources

Read in full on 2026-12-20 from the `dotnet/docs` repository (`main`, the source of learn.microsoft.com), unless noted. Published URLs:

- Expression trees: [index](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/) (including the limitations list), [expression-trees-explained](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/expression-trees-explained), [expression-trees-execution](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/expression-trees-execution), [expression-trees-interpreting](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/expression-trees-interpreting), [expression-trees-building](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/expression-trees-building), [expression-trees-translating](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/expression-trees-translating), [debugview-syntax](https://learn.microsoft.com/dotnet/csharp/advanced-topics/expression-trees/debugview-syntax)
- LINQ: [overview](https://learn.microsoft.com/dotnet/csharp/linq/), [introduction-to-linq-queries](https://learn.microsoft.com/dotnet/csharp/linq/get-started/introduction-to-linq-queries), [query-expression-basics](https://learn.microsoft.com/dotnet/csharp/linq/get-started/query-expression-basics), [write-linq-queries](https://learn.microsoft.com/dotnet/csharp/linq/get-started/write-linq-queries), [type-relationships-in-linq-query-operations](https://learn.microsoft.com/dotnet/csharp/linq/get-started/type-relationships-in-linq-query-operations), [features-that-support-linq](https://learn.microsoft.com/dotnet/csharp/linq/get-started/features-that-support-linq), [standard query operators overview](https://learn.microsoft.com/dotnet/csharp/linq/standard-query-operators/), [projection-operations](https://learn.microsoft.com/dotnet/csharp/linq/standard-query-operators/projection-operations), [join-operations](https://learn.microsoft.com/dotnet/csharp/linq/standard-query-operators/join-operations), [how-to-build-dynamic-queries](https://learn.microsoft.com/dotnet/csharp/linq/how-to-build-dynamic-queries), [how-to-extend-linq](https://learn.microsoft.com/dotnet/csharp/linq/how-to-extend-linq), [query keywords](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/query-keywords), [let clause](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/let-clause), [into](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/into)
- C# standard (draft v8, `dotnet/csharpstandard`): [§12.8.17.3 anonymous object creation](https://learn.microsoft.com/dotnet/csharp/language-reference/language-specification/expressions#128173-anonymous-object-creation-expressions), [§12.22 query expressions](https://learn.microsoft.com/dotnet/csharp/language-reference/language-specification/expressions#1222-query-expressions) including translation rules, transparent identifiers and the query-expression pattern, [§12.21 anonymous functions](https://learn.microsoft.com/dotnet/csharp/language-reference/language-specification/expressions#1221-anonymous-function-expressions) (conversion to delegate or expression tree)
- Anonymous types and data: [anonymous-types](https://learn.microsoft.com/dotnet/csharp/programming-guide/classes-and-structs/anonymous-types), [value-tuples](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/value-tuples), [record](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/record), [with-expression](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/with-expression), [required](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/required), [union](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/union), [closed](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/closed), [enum](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/enum), [const](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/const)
- Language features: [nameof](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/nameof), [caller-information](https://learn.microsoft.com/dotnet/csharp/language-reference/attributes/caller-information), [patterns](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/patterns), [switch-expression](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/switch-expression), [lambda-expressions](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/lambda-expressions), [yield](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/yield), [extension](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/extension), [static-virtual-interface-members](https://learn.microsoft.com/dotnet/csharp/advanced-topics/interface-implementation/static-virtual-interface-members), [generic math](https://learn.microsoft.com/dotnet/standard/generics/math), [static abstract interface errors](https://learn.microsoft.com/dotnet/csharp/language-reference/compiler-messages/static-abstract-interfaces), [what's new in C# 13](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-13), [C# 14](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-14), [C# 15](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-15), [version history](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-version-history)
- Reflection and attributes: [attributes and reflection](https://learn.microsoft.com/dotnet/csharp/advanced-topics/reflection-and-attributes/), [generics-and-reflection](https://learn.microsoft.com/dotnet/csharp/advanced-topics/reflection-and-attributes/generics-and-reflection), [attribute-tutorial](https://learn.microsoft.com/dotnet/csharp/advanced-topics/reflection-and-attributes/attribute-tutorial), [accessing-attributes-by-using-reflection](https://learn.microsoft.com/dotnet/csharp/advanced-topics/reflection-and-attributes/accessing-attributes-by-using-reflection), [generics-and-attributes](https://learn.microsoft.com/dotnet/csharp/advanced-topics/reflection-and-attributes/generics-and-attributes), [query assembly metadata with LINQ](https://learn.microsoft.com/dotnet/csharp/advanced-topics/reflection-and-attributes/how-to-query-assembly-metadata-with-reflection-linq), [using-type-dynamic](https://learn.microsoft.com/dotnet/csharp/advanced-topics/interop/using-type-dynamic)
- Trimming and AOT: [trimming-concepts](https://learn.microsoft.com/dotnet/core/deploying/trimming/trimming-concepts), [trimming incompatibilities](https://learn.microsoft.com/dotnet/core/deploying/trimming/incompatibilities), [Native AOT](https://learn.microsoft.com/dotnet/core/deploying/native-aot/) (limitations section), [intrinsic RequiresDynamicCode APIs](https://learn.microsoft.com/dotnet/core/deploying/native-aot/intrinsic-requiresdynamiccode-apis), [regex source generators](https://learn.microsoft.com/dotnet/standard/base-types/regular-expression-source-generators)
- Roslyn design docs (`dotnet/roslyn` `docs/features`): [source-generators.md](https://github.com/dotnet/roslyn/blob/main/docs/features/source-generators.md), [incremental-generators.md](https://github.com/dotnet/roslyn/blob/main/docs/features/incremental-generators.md), [incremental-generators.cookbook.md](https://github.com/dotnet/roslyn/blob/main/docs/features/incremental-generators.cookbook.md), [interceptors.md](https://github.com/dotnet/roslyn/blob/main/docs/features/interceptors.md)
- EF Core (`dotnet/EntityFramework.Docs`): [how queries work](https://learn.microsoft.com/ef/core/querying/how-query-works), [client vs server evaluation](https://learn.microsoft.com/ef/core/querying/client-eval), [user-defined function mapping](https://learn.microsoft.com/ef/core/querying/user-defined-function-mapping)
- F#: [code quotations](https://learn.microsoft.com/dotnet/fsharp/language-reference/code-quotations), [computation expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/computation-expressions), [query expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/query-expressions) (intro and operator tables; the SQL comparison tables skimmed), [type providers](https://learn.microsoft.com/dotnet/fsharp/tutorials/type-providers/), [create a type provider](https://learn.microsoft.com/dotnet/fsharp/tutorials/type-providers/creating-a-type-provider) (erased types, static parameters, CSV provider, generated types, rules and limitations), [anonymous records](https://learn.microsoft.com/dotnet/fsharp/language-reference/anonymous-records), [units of measure](https://learn.microsoft.com/dotnet/fsharp/language-reference/units-of-measure), [ReflectedDefinitionAttribute](https://fsharp.github.io/fsharp-core-docs/reference/fsharp-core-reflecteddefinitionattribute.html) (FSharp.Core API docs)

Not verified against a compiler: every block marked *(sketch)*; the exact closure-class shape shown for captured locals (`<>c__DisplayClass…` field read under a `ConstantExpression`) is the well-known compiler behaviour, not stated on the pages read; the SQL text in §6.4 is illustrative; that Fable and WebSharper translate via quotations and reflected definitions is from general knowledge, not from pages read here. Snippet bodies referenced by `:::code` includes in the Learn sources were not fetched; examples adapted from those pages follow their prose.
