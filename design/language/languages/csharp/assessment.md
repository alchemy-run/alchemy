# C# and F#: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | C#: nominal, object-oriented, statically typed language with growing functional data features. F#: ML-family functional-first language. Both compile to CIL on the .NET runtime (CLR), JIT or Native AOT |
| Versions read | C# 14 (.NET 10), C# 15 (.NET 11: `union`, `closed`, memory-safety preview), F# 11 (with 11.2 previews); C# standard draft v8 |
| Who | Microsoft and the .NET Foundation; Roslyn (C# compiler) and the F# compiler are open source |
| Read | 2026-12-20, Microsoft Learn sources (`dotnet/docs`, `main`), Roslyn design docs, EF Core docs |

C# matters to us for one idea above all: **a lambda the library can read**. Assign `x => x.Age >= 18` to `Expression<Func<Person, bool>>` and the compiler builds a tree instead of IL; LINQ providers translate it to SQL. Around that idea .NET grew query syntax that is a monad comprehension, anonymous types derived from projections, reified generics and attributes, then source generators and interceptors that move reflection to build time. F# adds typed quotations of the whole language, computation expressions, type providers, discriminated unions and units of measure. The type system itself is nominal and only partly sound; it is the metaprogramming and the runtime's trajectory (reflection → AOT → source generation) that we learn from.

---

## Core ideas

### 1. One lambda, two meanings

The target type decides whether a lambda compiles to code or to a data structure.

```csharp
Func<int, bool>             f = num => num < 5;   // IL
Expression<Func<int, bool>> e = num => num < 5;   // a LambdaExpression object
```

[Metaprogramming §5](./metaprogramming.md#5-runtime-code-and-syntax-reflection).

### 2. Query syntax is a rewrite by name

`from … select` is translated to `SelectMany`/`Select`/`Where` calls before type checking, so any type with those methods (including any monad) gets the syntax, and `IQueryable<T>` gets trees where `IEnumerable<T>` gets delegates.

```csharp
from c in customers from o in c.Orders where o.Total > 1000 select new { c.Name, o.Total }
// customers.SelectMany(c => c.Orders, (c, o) => new { c, o }).Where(x => x.o.Total > 1000)...
```

[Metaprogramming §6](./metaprogramming.md#6-dsl-embedding).

### 3. Reflection moves to build time

Reified generics and attributes make runtime reflection complete, but trimming and Native AOT can't see through it. The ecosystem's fix is source generators (additive, incremental, value-cached) and interceptors (per-call-site replacement).

```csharp
[JsonSerializable(typeof(Order))]
internal partial class AppJson : JsonSerializerContext { }   // System.Text.Json writes the rest
```

[Metaprogramming §3–4](./metaprogramming.md#3-compile-time-execution), [runtime §4](./runtime.md#4-native-aot).

### 4. Records and closed hierarchies for data

Records synthesize value equality, `ToString`, `Deconstruct` and `with`; C# 15 `closed` classes fix the direct subclasses so `switch` is exhaustive. Both are shallow.

```csharp
public closed record class Result<T>;
public sealed record class Success<T>(T Value) : Result<T>;
public sealed record class Failure<T>(string Error) : Result<T>;
```

[Type system §1, §5](./type-system.md#5-adts-closed-hierarchies-unions-f-dus).

### 5. Unions of existing types (C# 15)

`union` composes existing types with implicit conversions and exhaustive matching, closer to TS's `A | B` than to a tagged sum, boxed, with a `null` default.

```csharp
public union Pet(Cat, Dog, Bird);
Pet pet = new Dog("Rex");
```

[Type system §5.2](./type-system.md#52-union-declarations-c-15).

### 6. F#: quote everything, compute types from data

Quotations cover the whole language with splices; `[<ReflectedDefinition>]` stores a definition's tree; computation expressions with a `Quote` member receive their body as a tree; type providers compute types from literals and files.

```fsharp
let pred : Expr<Order -> bool> = <@ fun o -> o.Total > %threshold && o.Region = "EU" @>
type Orders = CsvProvider<"samples/orders.csv">
```

[Metaprogramming §1.3, §5.3, §6.5](./metaprogramming.md#53-f-quotations).

### 7. Advisory types around a checked runtime

Nullable reference types are warnings, arithmetic wraps by default, arrays are covariant and enums admit any integer; the CLR catches what the types miss with exceptions. Exceptions are unchecked; `Task<T>` is the only effect in a signature.

```csharp
object[] array = new String[10];
// array[0] = 10;   // compiles; ArrayTypeMismatchException
```

[Type system §8](./type-system.md#8-soundness-holes), [effects](./effects.md).

### 8. Compiler-checked lifetimes for stack views

`ref struct` types (`Span<T>`) can't reach the heap; ref safe contexts stop references outliving storage; C# 15's preview makes `unsafe` an obligation that propagates to callers.

```csharp
Span<int> numbers = stackalloc int[3];
return numbers; // Error! numbers can't escape this method.
```

[Runtime §3](./runtime.md#3-value-types-spans-and-ref-safety).

---

## What we take

1. **Expression trees as the model for an inspectable closure**, feeding query translation, IAM inference and closure serialization ([§8.2](../../design.md#82-closure-serialization), [§11.2](../../design.md#112-iam-from-effect-rows), [§11.5](../../design.md#115-dataframes-and-other-dsls)).
2. **Captures become parameters**: hash a closure's shape and list its captures separately, as EF Core's plan cache does.
3. **Do-notation by pattern**: C#'s query rewrite and F#'s builder table (`Bind`, `MergeSources`, `Quote`) as the recipe for library-defined syntax ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)).
4. **Reflection's endpoint is compile time**, and reflection is an effect ([§8.3](../../design.md#83-reflection), [§6.4](../../design.md#64-derivation)).
5. **Type providers**: types from data at compile time, with the read in the closure hash.
6. **Synthesized value equality, closed hierarchies, unions of existing types**, and the C# 15 tables that say exactly how `union` and `closed` differ ([open question 6](../../design.md#open-question-6-unions-in-a-dependent-language)).
7. **Applicative `and!`** to make independent effects visible ([§7.1](../../design.md#71-rows)).
8. **Requires-unsafe propagation** as the model for the `extern` trust boundary ([open question 19](../../design.md#open-question-19-trust-boundary)).

## What we leave

- A frozen expression-node set; opaque callees; runtime-only failure for untranslatable code.
- Implicit, target-typed quoting with no visible marker ([open question 13](../../design.md#open-question-13-implicit-or-explicit-stages)).
- Unnameable anonymous types and erased tuple names.
- Additive-only metaprogramming (`partial` stubs, interceptors keyed by byte offset).
- Advisory nullability, shallow immutability, struct defaults, array covariance, open enums, unchecked arithmetic, UTF-16 text ([§5](../../design.md#5-values-and-kinds)).
- Unchecked exceptions, hot tasks, opt-in cancellation ([§7](../../design.md#7-effects-errors-handlers-layers)).
- `dynamic` and `Reflection.Emit`.

## Questions for us

1. Is the quoted form of a closure the same tree as its identity hash, or an elaborated view ([§8.2](../../design.md#82-closure-serialization))?
2. Is `Code<A -> B>` a subtype of `A -> B`, and does requesting it require `Reflect` ([§8.3](../../design.md#83-reflection))?
3. Is a translator's accepted subset a type or a verdict ([§3 principle 2](../../design.md#3-principles))?
4. Can literals be lifted to type arguments generally, making literal types dependent types over `data` ([§5.5](../../design.md#55-records-rows-unions-literals))?
5. One union construct, or C#'s split between `union` and `closed` ([open question 6](../../design.md#open-question-6-unions-in-a-dependent-language))?
6. Should "never escapes to the heap" be a mode on any type rather than a separate kind ([§12](../../design.md#12-memory-model))?

Each page has its own full list.

---

## Pages

| Page | Covers |
| --- | --- |
| [type-system.md](./type-system.md) | Struct/class/record, numbers and UTF-16 text, generics, variance, static abstract members, F# inference and SRTP, nullable reference types, `closed`, `union`, F# DUs, pattern matching, literal types (absent), units of measure, soundness holes, scorecard |
| [metaprogramming.md](./metaprogramming.md) | Type-level computation, derived structural types, source generators, interceptors, `CallerArgumentExpression`, reflection and trimming, expression trees, F# quotations, LINQ, computation expressions, scorecard against Sam's goals |
| [effects.md](./effects.md) | Exceptions, `using`, `async`/`await`, cancellation, async streams, F# `async`/`task`/`and!`/`Result` |
| [runtime.md](./runtime.md) | CIL and JIT, GC, ref safety, `ref struct`, `Span<T>`/`Memory<T>`, `unsafe` and the C# 15 preview, Native AOT, reflection cost |
| [memory.md](./memory.md) | Memory model: value types and boxing, the GC (generations, POH, regions, DATAS), escape analysis, ref-safety rules, `Span<T>`/`Memory<T>`, closures, `IDisposable`, async state machines, concurrency, `unsafe`, rosetta tasks |

Background terms: [concepts.md](../../concepts.md). Our design: [design.md](../../design.md).

---

## Sources

Every page lists what it read; the union is:

- Microsoft Learn C# docs (`dotnet/docs`, `main`, 2026-12-20): type fundamentals, built-in types, records, structs, `ref struct`, unions, `closed`, enums, numerics and conversions, `checked`, `char` and encoding, generics, constraints, variance, static virtual members, generic math, nullable value and reference types and their attributes, patterns, expression trees, LINQ, reflection and attributes, `dynamic`, `nameof`, caller information, async/await, async streams, exceptions, `using`, unsafe code, performance and ref safety, what's new in C# 13/14/15, version history. Full lists: [type-system](./type-system.md#sources), [metaprogramming](./metaprogramming.md#sources), [effects](./effects.md#sources), [runtime](./runtime.md#sources).
- .NET runtime docs: managed execution, garbage collection, memory and spans, Native AOT, trimming, intrinsic `RequiresDynamicCode` APIs, regex source generators.
- C# standard draft v8 (`dotnet/csharpstandard`): anonymous object creation, query expressions, anonymous functions.
- Roslyn design docs: source generators, incremental generators and cookbook, interceptors.
- EF Core docs: how queries work, client vs server evaluation, user-defined function mapping.
- F# docs: discriminated unions, records, anonymous records, units of measure, type inference, automatic generalization, statically resolved type parameters, active patterns, pattern matching, null values, literals, results, code quotations, computation expressions, query expressions, task and async expressions, exception handling, type providers; FSharp.Core `ReflectedDefinitionAttribute`.
