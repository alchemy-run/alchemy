# Zig: effects

Zig has no effect system. Failure is special-cased into the language as error unions, and since 0.16 I/O is a capability value passed by hand. Back to [overview](overview.md). Version 0.17.1.

---

## Error sets and error unions

Errors are values in a global enum-like namespace. `E!T` is an error union, `try` propagates an error, `catch` handles one, and the compiler **infers** a function's error set when the `E` is left off.

```zig
const ParseError = error{ Empty, BadDigit };

fn digit(c: u8) ParseError!u8 {
    return switch (c) {
        '0'...'9' => c - '0',
        else => error.BadDigit,
    };
}

fn parse(s: []const u8) !u32 {         // inferred: error{ Empty, BadDigit, Overflow }
    if (s.len == 0) return error.Empty;
    var n: u32 = 0;
    for (s) |c| n = try std.math.add(u32, try std.math.mul(u32, n, 10), try digit(c));
    return n;
}

test "exhaustive handling" {
    _ = parse("12") catch |err| switch (err) {
        error.Empty, error.BadDigit => 0,
        error.Overflow => std.math.maxInt(u32),  // omitting a case is a compile error
    };
}
```

| Feature | Detail |
| --- | --- |
| Subtyping | A subset coerces to a superset; going the other way requires `@errorCast` (safety-checked) |
| Merge | `A || B` |
| Global set | `anyerror`; discouraged because it hides the set |
| Inference limits | Inferred sets make a function generic: no recursion, no plain function pointers |
| Cleanup | `defer` and `errdefer` (the latter runs only on the error path) |
| Traces | Error *return* traces record each `try` hop; nearly free on the success path |
| Reflection | `@typeInfo` reads an `ErrorSet` (`error_names`, `null` = `anyerror`); error sets **cannot be reified** since 0.16 ([metaprogramming.md](metaprogramming.md#construction-builtins-016)) |

An inferred error set is a **row inferred by the compiler** for exactly one effect (failure). It is what our `fails { ... }` rows generalize ([design.md §7.1](../../design.md#71-rows)), and Zig's limitation (no inference through recursion) is one we will hit too.

## `std.Io` as a capability

0.16 applied the allocator discipline ([runtime.md](runtime.md#allocators-as-explicit-parameters)) to **I/O**. Anything that blocks or introduces nondeterminism (files, network, clocks, entropy, concurrency) goes through an explicit `std.Io` value with swappable implementations: `Io.Threaded`, `Io.Evented`, `io_uring`, GCD and `Io.failing`. In 0.17.1 `Io.Evented` is not a separate implementation but an alias selecting `Io.Uring` (Linux), `Io.Kqueue` (BSDs) or `Io.Dispatch` (GCD, Apple), and `void` where fibers are unsupported ([memory](memory.md#10-effects-continuations-and-async)).

`main` receives it through `std.process.Init` (code: [overview idea 6](assessment.md#6-authority-is-passed-explicitly)). Like `Allocator`, it is type-erased as `anyopaque` plus a vtable.

That is a capability passed by hand: a single-implementation-at-a-time version of our handlers ([§7.2](../../design.md#72-services-and-handlers)), with no row in the type that says a function uses it.

**Async status.** The sources read say nothing beyond the `Io.Evented` and concurrency implementations above; no separate `async` language feature is described for 0.17.1 (the keywords were removed in 0.15). std does have a task API over `std.Io`: `io.async`, `io.concurrent`, `Future(T)` with `await`/`cancel`, `Group`, `Queue(T)`, `Select`, `Batch`, and cancelation via `error.Canceled` ([memory](memory.md#10-effects-continuations-and-async)).

## What we take

- **Inferred error sets with exhaustive `switch`.** A working example of a compiler-inferred row for one effect, and of exhaustiveness forcing callers to update when a function gains a new error.
- **Allocation and I/O as capabilities.** `Allocator` and, since 0.16, `std.Io` are explicit values with swappable implementations, including deliberately failing ones (`FailingAllocator`, `Io.failing`). This is evidence for "no ambient authority" ([§3](../../design.md#3-principles)). We put the same capabilities in effect rows so they are inferred and checked rather than passed by hand.

## What we leave

- **Errors as a separate mechanism.** Error unions are one effect special-cased into the language. In ours, failure is one row among many.

## Sources

- Language reference 0.17.1 (Errors, `defer`/`errdefer`, `@errorCast`): https://ziglang.org/documentation/0.17.1/
- Release notes 0.16.0 (I/O as an interface; no error-set reification): https://ziglang.org/download/0.16.0/release-notes.html
- Std source 0.17.1 (`lang.zig` `ErrorSet`): https://codeberg.org/ziglang/zig/src/tag/0.17.1/lib/std
