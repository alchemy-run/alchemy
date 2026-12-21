# Julia: effects

Julia has **no user-facing effect system**: any function may throw, do I/O, mutate its arguments or globals, spawn tasks or yield. Errors are exceptions; concurrency is tasks (green threads scheduled onto OS threads) with channels, locks and atomics; resources are closed with `try`/`finally` or do-block functions; and since **1.14** there is structured, level-triggered **task cancellation** with cancellation tokens carried in a *scoped value* (dynamic scope that is inherited by child tasks). Separately, the compiler *infers* a lattice of effects for every call (`:consistent`, `:effect_free`, `:nothrow`, `:terminates`, …) and uses it to constant-fold and delete calls; users can read it (`Base.infer_effects`) and override it with unchecked assertions (`@assume_effects`). That inferred lattice is the most interesting part for a language with typed effects. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. Errors: exceptions everywhere

Any call can throw any `Exception`, including `MethodError` when no method matches, `BoundsError`, `InexactError` (`Int(2.5)`), `UndefVarError`. `try`/`catch`/`else`/`finally` handle them; `rethrow()` continues unwinding. **(real, [manual: Control flow](https://docs.julialang.org/en/v1/manual/control-flow/))**

```julia
f = open("file")
try
    # operate on file f
finally
    close(f)
end
```

Exceptions are not in signatures and there is no checked-exception mechanism. Conventions fill the gap: functions that may fail return `nothing` (`findfirst`, `tryparse`) and callers test with `isnothing` or `something`. `@inbounds` removes bounds checks: an out-of-range index is then undefined behaviour, not an exception.

## 2. Tasks, channels and threads

A `Task` is a coroutine with its own stack; `Threads.@spawn` schedules it on the worker thread pool, and tasks can migrate between threads at yield points. **(real, [manual: Asynchronous programming](https://docs.julialang.org/en/v1/manual/asynchronous-programming/))**

```julia
julia> t = @task begin; sleep(5); println("done"); end
Task (runnable) @0x00007f13a40c0eb0

julia> schedule(t); wait(t)
```

> `Threads.@spawn x` is equivalent to `task = @task x; task.sticky = false; schedule(task)`.

I/O is non-blocking under the hood (libuv): a task that reads a socket yields to the scheduler, so code is written in direct style with no `async`/`await` colouring. `Channel{T}` is a typed bounded queue; `@sync` waits for tasks spawned in its block; `fetch(t)` returns a task's result (since 1.14 its return type is inferred when the spawned code is known). Since 1.12 Julia starts with one *interactive* thread in addition to the worker thread, for latency-sensitive tasks.

**Data races are undefined behaviour.** The manual: "You are entirely responsible for ensuring that your program is data-race free … If data-races are introduced, Julia is not memory safe." `push!` on a shared `Vector` or `Dict` from two threads needs a lock. `Base.Lockable` ties a lock to a value; `@atomic` fields and `Threads.Atomic` give atomic access ([memory](memory.md#11-concurrency)).

## 3. Scoped values: dynamic scope across tasks

`ScopedValue` (1.11) is the standard way to pass context (a logger, a precision setting, a cancellation token) without threading arguments. A value set with `with`/`@with` is visible in the dynamic extent of the block, including tasks spawned inside it. **(sketch)**

```julia
using Base.ScopedValues
const REQUEST_ID = ScopedValue("none")

handle(req) = @with REQUEST_ID => req.id begin
    @sync for part in req.parts
        Threads.@spawn process(part)   # each task sees REQUEST_ID[] == req.id
    end
end
```

This is the closest Julia has to effect-ts's `Context`/`FiberRef` or an effect handler that installs a service: a typed, immutable, inherited binding. It has no type-level tracking of which scoped values a function reads.

## 4. Cancellation (new in 1.14)

1.14 introduced cooperative, structured cancellation. A `CancellationTokenSource` is a node in a DAG; cancelling it cancels its descendants at a severity that can only escalate. A `CancellationToken` is the observe-only view, and "Only the holder of the *source* can call `cancel!`." The governing token is the scoped value `Base.CANCEL_TOKEN`, inherited by child tasks. **(real, 1.14 release notes)**

```
* Task cancellation is now supported, organized around cancellation tokens:
  `Base.CancellationTokenSource` is a level-triggered, tree-structured cancellation scope
  (cancelling a source cancels its whole subtree, at monotonically escalating severities), and
  `Base.CancellationToken` is its observe/wait view. The token governing a computation is carried
  as a scoped value (`Base.CANCEL_TOKEN`, established with the standard `ScopedValues` API) that
  propagates to child tasks; blocking operations
  (`wait`, `lock`, Channel operations, `sleep`, stream and command I/O, Sockets, FileWatching,
  ...) accept a `cancel` keyword argument defaulting to the scoped token and throw a
  `Base.CancellationRequest` while it is cancelled. Cancellation is uniformly level-triggered:
  cleanup code that must block under a cancelled scope shields itself with `cancel = nothing`
  (or by scoping `Base.CANCEL_TOKEN => nothing` over a whole block). Compute-bound code can opt into cancellation with the
  `Base.@cancel_check` cancellation point.
```

`@sync` and `Threads.@threads` now scope a cancellation source over their children, so cancelling an enclosing scope reaches everything spawned within: this is structured concurrency in the effect-ts / Trio sense, added to an existing language. Three severities exist. **(real, `base/cancellation.jl`)**

| Severity | Meaning |
| --- | --- |
| `CANCEL_REQUEST_SAFE` | Cancel and wait for resources to cancel safely (may hang if something cannot) |
| `CANCEL_REQUEST_ABANDON_EXTERNAL` | Stop waiting for external resources (I/O); still await internal tasks |
| `CANCEL_REQUEST_ABANDON_ALL` | Stop waiting for everything; unresponsive tasks are "frozen in place and never scheduled again" (may leak locks; "should in general be considered a bug") |

Two implementation details are unusual. Cancelled running code can be **asynchronously reset** to its last cancellation point ("threads inside a compiled cancellation region are asynchronously reset to their cancellation point, which observes the cancellation and throws"); the compiler tracks whether a function is safe to abandon at any instruction through a new `reset_safe` effect bit (§5). And foreign calls can opt in: `@ccall cancel_handler=(fn, state) …` runs a C callback when cancelled, while `@ccall reset_safe=true …` lets a cancellation unwind the foreign computation at an arbitrary instruction ("`BigInt` (GMP) arithmetic uses this").

| | effect-ts | Julia 1.14 |
| --- | --- | --- |
| Interruption | Asynchronous, at any yield point of a fiber | Level-triggered; observed at cancellation points (blocking ops, `@cancel_check`), plus best-effort asynchronous reset |
| Masking | `Effect.uninterruptible` | `cancel = nothing` / `@with Base.CANCEL_TOKEN => nothing` |
| Structure | Fibers in scopes | Token sources form a DAG; `@sync` scopes children |
| Typed | Errors and requirements in the type | Not typed |

## 5. The compiler's effect analysis

Type inference computes an `Effects` value per call, a vector of bits. **(real, `Compiler/src/effects.jl`, `effects_key_string`, abridged)**

```
1. `consistent` (`c`)       same inputs (===) → same outcome and egal result
2. `effect_free` (`e`)      no externally visible side effects
3. `reset_safe` (`re`)      may be interrupted and reset to an earlier cancellation point
4. `nothrow` (`n`)
5. `terminates` (`t`)
6. `notaskstate` (`s`)      does not touch task-local state (RNG, TLS)
7. `inaccessiblememonly` (`m`)  reaches no externally accessible mutable memory
8. `noub` (`u`)             no undefined behaviour
9. `nonoverlayed` (`o`)     does not call overlay methods
10. `nortcall` (`r`)        does not call Core.Compiler.return_type
```

Each bit starts optimistic and is "tainted" by statements that may violate it; some have conditional states (`?c`, `?e`, `?m`) that are refined when, for example, arguments are known immutable. The optimizer uses combinations: a call proven `:foldable` (`:consistent` + `:effect_free` + `:terminates_globally` + `:noub` + `:nortcall`) can be evaluated at compile time; a call proven `:removable` (`:effect_free` + `:nothrow` + `:terminates_globally`) can be deleted if unused. `Base.infer_effects(f, types)` returns the bits; an example is on [metaprogramming](metaprogramming.md#8-reflection-on-every-stage).

The definitions are precise and include the world age. **(real, `@assume_effects` docstring)**

> The `:consistent` setting asserts that for egal (`===`) inputs: The manner of termination (return value, exception, non-termination) will always be the same. If the method returns, the results will always be egal. … This in particular implies that the method must not return a freshly allocated mutable object.

> the following are explicitly not semantically visible, even if they may be observable: Memory allocations (both mutable and immutable), Elapsed time, Garbage collection, Heap mutations of objects whose lifetime does not exceed the method …

`Base.@assume_effects` overrides the analysis for a method, a function body or a code block (examples on [metaprogramming](metaprogramming.md#5-values-in-types-val-and-constant-propagation)). The assertion is trusted: "Improper use of this macro causes undefined behavior". It replaced the older `@pure` macro, deprecated in 1.10 ("Use `Base.@assume_effects :foldable` instead").

What this shows for a language with typed effects:

| Julia's inferred bit | Rough counterpart as a declared effect |
| --- | --- |
| `consistent` + `effect_free` + `terminates` | A pure, total function (no effect row, total) |
| `nothrow` | Empty error row |
| `notaskstate` | No `Random`/`Clock`/fiber-local requirements |
| `inaccessiblememonly` | Only local mutation (an `ST`-style region) |
| `noub` | No unsafe/`extern` code reached |
| `reset_safe` | Safe to interrupt and replay (idempotent up to a checkpoint) |

The bits are *inferred* and *flow-insensitive*, so a single dynamic dispatch taints everything; they are not part of any signature, so a caller cannot require them; and they are invalidated by later method definitions, which is why each assertion is "made for all world ages".

## 6. Resources

There are no destructors with deterministic timing for heap objects. The idioms are `try`/`finally` and **do-block** functions that take the resource's use as a closure. **(sketch)**

```julia
open("data.csv") do io          # open(f, path) calls f(io) and closes io in a finally
    for line in eachline(io)
        process(line)
    end
end
```

`finalizer(f, x)` registers cleanup that runs when the GC finds `x` unreachable, at an unspecified time, possibly on another thread, in an unspecified world age; it must not task-switch ([memory](memory.md#9-resources-that-are-not-memory)). `Base.Lockable` and `@lock` scope lock ownership. 1.14 added `eachentry(f, dir)` and `Base.Filesystem.trylockfile` in the same do-block style.

## 7. Handlers and continuations

None in the language. Tasks are one-shot coroutines (`yieldto` switches stacks), so a library can build generators or one-shot effect handlers on top of them; multi-shot continuations are not available. Effect-handler packages exist as experiments built on tasks or on IR transforms (not studied here).

## 8. Distributed computing

`Distributed` (a standard library, now versioned separately) runs worker processes and ships closures to them with `remotecall`/`@spawnat`, serializing the closure with `Serialization` ([runtime](runtime.md#8-serialization-of-values-and-closures)). Anonymous functions defined in `Main` are sent as whole types including their method bodies; named functions in packages are sent by name and must exist on the worker.

## Sources

- Julia manual: `control-flow.md` (exceptions, `finally`, tasks), `asynchronous-programming.md` (tasks, channels), `multi-threading.md` (threads, data races, atomics, finalizers), `distributed-computing.md`.
- `doc/src/base/parallel.md` (cancellation API list); source `base/cancellation.jl` (token sources, severities, `cancel!`), `base/expr.jl` (`@assume_effects` docstring), `Compiler/src/effects.jl` (`Effects` definition), `base/reflection.jl` (`infer_effects`).
- Release notes (`HISTORY.md`): 1.10 (`@pure` deprecated), 1.11 (`ScopedValue`, `@assume_effects` on blocks), 1.12 (interactive thread), 1.14 (cancellation, `@sync` scopes, `fetch` inference, `@ccall cancel_handler`/`reset_safe`).
