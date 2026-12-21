# C# and F#: effects

Neither language has an effect system. C# has three effect-shaped mechanisms bolted onto statements: unchecked exceptions, `async`/`await` over `Task<T>`, and `using`/`IDisposable` for scoped resources. F# has the same runtime mechanisms plus computation expressions, a general syntax that libraries use for `async { }`, `task { }`, `result { }` and `query { }`. Nothing a function does to the world appears in its signature except "returns a `Task`".

Read against [design §7](../../design.md#7-effects-errors-handlers-layers) from the Microsoft Learn sources (`dotnet/docs`, `main`) on 2026-12-20. Code is quoted from inline blocks on those pages unless marked *(sketch)*.

Related pages: [overview](./overview.md), [metaprogramming §6](./metaprogramming.md#6-dsl-embedding) (LINQ and computation expressions as DSL syntax), [type system](./type-system.md).

---

## 1. Exceptions

### 1.1 Unchecked and invisible

Every exception derives from `System.Exception`; no signature lists what a method throws. The CLR unwinds to the first matching `catch` up the stack and terminates the thread if there is none.

```csharp
// (sketch)
try { ... }
catch (FileNotFoundException e) when (e.FileName.EndsWith(".json"))   // filter runs before unwinding
{ ... }
catch (Exception e) { Log(e); throw; }   // `throw;` keeps the stack trace; `throw e;` resets it
finally { ... }                          // runs on normal exit, jumps, and exceptions
```

| Mechanism | Detail |
| --- | --- |
| `when` filters | Evaluated *before* the stack unwinds; a `false` filter leaves the original stack trace intact; a filter that logs and returns `false` observes without catching |
| `throw` expression | `x ?? throw new ArgumentNullException(...)`, in `?:`, in expression bodies |
| `finally` | Skipped only on immediate termination (`Environment.FailFast`, some fatal exceptions) |
| `ExceptionDispatchInfo` | Captures an exception to rethrow later from elsewhere with its original trace |
| Iterators | An exception surfaces only when the caller advances to the next element |

### 1.2 The guidance pushes errors back into values

The .NET best-practices page is a list of ways to avoid exceptions:

| Guidance | Shape |
| --- | --- |
| "Call `Try*` methods to avoid exceptions" | `int.TryParse(s, out var n)` returns `bool` |
| Return `null`/default for common failures | "A common error case can be considered a normal flow of control" |
| Restore state on failure | Roll back, then `throw;` |
| Throw helpers | `ArgumentNullException.ThrowIfNull`, `ArgumentOutOfRangeException.ThrowIfNegative`, … |
| Don't throw from `Equals`, `GetHashCode`, `ToString`, static constructors, `finally` | Code-analysis rules CA1065, CA2219 |
| Reserved types | Never raise `NullReferenceException`, `IndexOutOfRangeException`, `StackOverflowException`, `AccessViolationException` |

```csharp
private static void TransferFunds(Account from, Account to, decimal amount)
{
    string withdrawalTrxID = from.Withdrawal(amount);
    try { to.Deposit(amount); }
    catch { from.RollbackTransaction(withdrawalTrxID); throw; }
}
```

That rollback is a hand-written saga step: the compensation lives in a `catch` because nothing else knows the deposit can fail.

### 1.3 Resources: `using`

`using` (statement or declaration) disposes an `IDisposable` when control leaves the scope, compiled to `try/finally`; `await using` does the same for `IAsyncDisposable`. Several resources in one `using` are disposed in reverse order. A `ref struct` with a `Dispose()` method qualifies by shape.

```csharp
// (sketch)
using var file = File.OpenRead(path);          // disposed at end of the enclosing scope
await using var conn = await db.OpenAsync();   // DisposeAsync awaited
```

The warning on the page: `using (expression)` leaves the disposed object in scope, so later use throws `ObjectDisposedException`. Lifetime is lexical; the type doesn't track it.

---

## 2. `async` / `await`

### 2.1 A compiler-generated state machine over `Task<T>`

An `async` method runs synchronously to its first `await` on an incomplete task, then returns a `Task` to its caller and registers the rest as a continuation. No thread is created.

```csharp
async Task<int> GetTaskOfTResultAsync()
{
    int hours = 0;
    await Task.Delay(0);
    return hours;
}
Task<int> returnedTaskTResult = GetTaskOfTResultAsync();
int intResult = await returnedTaskTResult;
```

| Rule | Consequence |
| --- | --- |
| Return type is `Task`, `Task<T>`, `void`, or anything with `GetAwaiter` (`ValueTask<T>`) | "awaitable" is a pattern, not an interface |
| `async void` | Can't be awaited; its exceptions can't be caught by the caller; event handlers only |
| No `ref`/`out`/`in` parameters, no ref returns | State crosses awaits on the heap |
| `ref struct` locals can't live across an `await` (C# 13 allows them in blocks without one) | `Span<T>` and async don't mix ([runtime §3](./runtime.md#3-value-types-spans-and-ref-safety)) |
| No `await` in a `lock` block or a synchronous local function | |
| An `async` method with no `await` runs synchronously | Compiler warning CS1998 ("async method lacks 'await'"), which appears retired in current Roslyn; CS4014 is the different warning for a call that isn't awaited ([memory](./memory.md#corrections-applied-to-other-pages)) |

The docs call the result "monadic do-notation": `await` is `bind` for `Task`, and the compiler writes the continuation-passing code that `ContinueWith` chains would otherwise need.

### 2.2 Async is contagious

> "The composition of an asynchronous operation followed by synchronous work is an asynchronous operation. Stated another way, if any portion of an operation is asynchronous, the entire operation is asynchronous."

The only trace of the effect in a type is `Task<T>` in the return. What the task *does* (HTTP, disk, a database) is invisible.

### 2.3 Concurrency is explicit; exceptions are stored

Starting several tasks before awaiting any is how you get concurrency; `Task.WhenAll` and `Task.WhenAny` combine them.

```csharp
Task<Egg> eggsTask = FryEggsAsync(2);
Task<HashBrown> hashBrownTask = FryHashBrownsAsync(3);
Task<Toast> toastTask = ToastBreadAsync(2);
await Task.WhenAll(eggsTask, hashBrownTask, toastTask);
```

A throwing async method produces a *faulted* task. `Task.Exception` is an `AggregateException` (several children may fail); `await` rethrows the first inner exception. Argument-validation exceptions should be thrown *synchronously*, before the first `await`, or they hide in the task.

### 2.4 Cancellation is a parameter

Cancellation is cooperative: a `CancellationToken` is passed explicitly and checked with `ThrowIfCancellationRequested`, which throws `OperationCanceledException`. Code that forgets to pass it to one call makes that call uncancellable.

### 2.5 Async streams

`async` iterators (`yield return` inside an `async IAsyncEnumerable<T>` method) and `await foreach` give pull-based async streams. `IAsyncEnumerator<T>` is `IAsyncDisposable`, so the loop disposes the stream; `[EnumeratorCancellation]` threads a token into the iterator.

```csharp
var enumerator = RunPagedQueryAsync(client, PagedIssueQuery, "docs").GetAsyncEnumerator();
try { while (await enumerator.MoveNextAsync()) { var issue = enumerator.Current; ... } }
finally { if (enumerator != null) await enumerator.DisposeAsync(); }   // what `await foreach` expands to
```

---

## 3. What .NET has instead of handlers and Layers

| Our concept ([§7](../../design.md#7-effects-errors-handlers-layers)) | .NET counterpart | Gap |
| --- | --- | --- |
| Effect row `needs { … }` | Nothing; `Task<T>` marks asynchrony only | Capabilities are invisible to the checker |
| `fails { … }` | Nothing; exceptions are unchecked | `Try*`/`Result` by convention |
| Handlers | Interfaces + dependency injection containers (library, runtime-resolved) | A missing registration is a runtime error |
| Static dispatch ([§7.4](../../design.md#74-dispatch)) | Static abstract members, generics specialized per value type | Only for types, not for effects |
| `Scope`, finalizers | `using` / `IDisposable`, `finally` | Lexical only |
| Fibers, interruption | `Task`, `CancellationToken` | Cancellation is opt-in per call |

---

## 4. Effects as reflection boundaries

.NET did grow one effect-like system: trimming and AOT annotations. `[RequiresUnreferencedCode]` and `[RequiresDynamicCode]` mark a method, the warning "bubbles to every caller" until someone suppresses or annotates it, and `[DynamicallyAccessedMembers]` flows requirements backward through `Type` values ([metaprogramming §4.5](./metaprogramming.md#45-why-reflection-fights-trimming-and-aot)). The C# 15 memory-safety preview does the same for `unsafe`: a *requires-unsafe* member pushes the audit obligation to its callers ([runtime §3.4](./runtime.md#34-unsafe-and-the-c-15-memory-safety-preview)). Both are capability tracking added after the fact, as attributes and warnings.

---

## 5. F#: async, task and Result

### 5.1 `async { }` and `task { }`

Both are computation expressions ([metaprogramming §6.5](./metaprogramming.md#65-f-computation-expressions)). `let!` binds, `do!` awaits unit, `use!` binds and disposes, `return!` delegates.

```fsharp
// let just stores the result as a task.
let (result1 : Task<int>) = stream.ReadAsync(buffer, offset, count, cancellationToken)
// let! completes the asynchronous operation and returns the data.
let! (result2 : int)  = stream.ReadAsync(buffer, offset, count, cancellationToken)
```

| | `async { }` → `Async<'T>` | `task { }` → `Task<'T>` |
| --- | --- | --- |
| Starts | Cold: a value you run (`Async.RunSynchronously`, `Async.StartAsTask`) | Hot: starts immediately |
| Cancellation | Token passed implicitly, checked implicitly | Explicit parameter, explicit checks |
| Tail calls in `return!` | Supported | Not supported: recursion builds a chain of tasks and can overflow the stack |
| Async `try/finally` | Not supported | Supported (`use` with `IAsyncDisposable`) |
| Awaits | `Async<'T>` directly; `Task` via `Async.AwaitTask` | `Task`, `ValueTask`, `Async<'T>`, any `GetAwaiter` |
| Implementation | Continuations | Resumable state machines (F# 6) |

```fsharp
let rec taskLoopBad (count: int) : Task<string> =
    task {
        if count = 0 then return "done!"
        else return! taskLoopBad (count-1)       // 10,000,000 chained tasks: StackOverflowException
    }
let rec asyncLoopGood (count: int) =
    async {
        if count = 0 then return "done!"
        else return! asyncLoopGood (count-1)     // a real tail call
    }
```

`async` being a cold value is the effect-as-data view: an `Async<'T>` is a description that a runner interprets, close to an effect `Effect<A, E, R>` minus the `E` and `R`.

### 5.2 Applicative `and!` and bounded concurrency

F# 10 lets `task { }` await independent operations concurrently with `and!`:

```fsharp
let getResultsConcurrently() =
    task {
        let! x = getX()
        and! y = getY()
        return x, y        // total time = the slower of the two
    }
```

The syntax makes independence visible in the program text, which is what an IAM or batching analysis needs ([metaprogramming §9, question 5](./metaprogramming.md#questions-for-us)). FSharp.Core 11 adds `Task.parallelLimit` over token-accepting factories: results keep input order and a failure cancels siblings. `backgroundTask { }` ignores the caller's `SynchronizationContext`.

### 5.3 `Result`

`Result<'T,'TError>` is a struct DU (`Ok | Error`). Validation chains with `Result.bind`; the error type is in the signature, unlike exceptions.

```fsharp
let validateRequest reqResult =
    reqResult
    |> Result.bind validateName
    |> Result.bind validateEmail
```

The error channel is one type per function, so combining two validators with different error types needs a manual union, which an effect row would infer.

### 5.4 Runtime async (preview)

F# 11.2 (preview) lets a builder target .NET 11 *runtime async*: the runtime pauses and resumes a specially marked method instead of a compiler-generated state machine (`__runtimeAsyncReturn`, `AsyncHelpers.Await`). The docs pin an exact compiler/FSharp.Core/runtime combination and note that .NET 10.0.12 exposes the APIs but fails at run time with `TypeLoadException`.

---

## 6. Design notes for us

### What we take

1. **`await` as do-notation, and F#'s cold `Async<'T>`.** Effects as values a runner interprets, with syntax that reads sequentially ([§7.1](../../design.md#71-rows)).
2. **Applicative `and!`.** Independent effects are visible as independent, so the compiler can run, batch, or grant them together.
3. **Exception filters that run before unwinding.** A handler that inspects without capturing is a useful primitive for observability handlers.
4. **The `Try*` and `Result` conventions** as evidence that a typed `fails { … }` channel is what users reach for when they can.
5. **Lexical resource scopes** (`using`, `use!`) as the surface for `Scope` finalizers ([§7.5](../../design.md#75-runtime)).

### What we leave

- **Unchecked exceptions** and `AggregateException` unwrapping.
- **Hot tasks** that start on creation, and `async void`.
- **Opt-in cancellation** threaded by hand; interruption belongs to the runtime.
- **Effects tracked only as `Task<T>`**: the return type says "asynchronous" and nothing about which capabilities.
- **Effect-like checks added as attributes and warnings** (trimming, `unsafe`); ours are in the type from the start.

### Questions for us

1. Do we need both hot and cold forms, or is every effectful computation a cold value with a runner ([§7.5](../../design.md#75-runtime))?
2. Should independence (`and!`) be inferred from data dependencies, or written, so that a reviewer sees what runs in parallel ([open question 12](../../design.md#open-question-12-concurrency-in-the-verifier))?
3. F# `task` can't tail-call; `async` can. Do our one-shot continuations ([open question 11](../../design.md#open-question-11-continuations)) guarantee constant-stack recursion through `return!`-style delegation?

---

## Sources

Read on 2026-12-20 from `dotnet/docs` (`main`). Prose and inline code read in full; `:::code` snippet files not fetched.

- C# async: [asynchronous programming with async and await](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/), [task asynchronous programming model](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model), [await operator](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/await), [async keyword](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/async), [async streams tutorial](https://learn.microsoft.com/dotnet/csharp/asynchronous-programming/generate-consume-asynchronous-stream), [yield](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/yield)
- C# exceptions and resources: [exceptions overview](https://learn.microsoft.com/dotnet/csharp/fundamentals/exceptions/), [exception handling](https://learn.microsoft.com/dotnet/csharp/fundamentals/exceptions/exception-handling), [exception-handling statements](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/exception-handling-statements), [best practices for exceptions](https://learn.microsoft.com/dotnet/standard/exceptions/best-practices-for-exceptions), [using statement](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/using)
- F#: [task expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/task-expressions), [async expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/async-expressions), [exception handling](https://learn.microsoft.com/dotnet/fsharp/language-reference/exception-handling/), [results](https://learn.microsoft.com/dotnet/fsharp/language-reference/results)

Not verified: the `using var` / `await using var conn = await db.OpenAsync()` line in §1.3 and the `catch … when (e.FileName…)` block in §1.1 were written for this page from the pages' prose; the `TransferFunds` block is condensed from the best-practices page. "Interfaces + DI containers" in §3 is general knowledge about the .NET ecosystem, not from pages read.
