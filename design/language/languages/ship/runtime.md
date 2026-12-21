# Ship: runtime and targets

Back to [overview](overview.md).

## GC and allocation

| Piece | Behaviour |
| --- | --- |
| Heap | Generational GC per domain (each domain has its own heap; that a domain is an OS thread is unverified, see [memory](memory.md#3-who-frees-and-when) and [effects.md](effects.md#concurrency)) |
| Modes | Stack allocation via `@ local`, in-place reuse via `@ unique` ([type-system.md](type-system.md#modes)), with no runtime tags |
| GC as an effect | `forbid [Std.Effect.GC]` forbids allocation transitively (`mix_checksum` in [overview.md](assessment.md#allocation-is-an-effect-you-can-forbid)) |
| Stats | `Std.Runtime.stats()` exposes allocations, collections, traced words, instructions and cycles |
| Stress | `SHIP_GC=stress,stats` collects at every poll |
| Benchmarks | `ship bench` pins a core and reports medians |
| Pending | A shared immutable GC heap; cross-process `memfd` sharing |

## Packed representations

```ship
type Retry = | Stop | Now | Later;
```

Three cases need two bits, so 32 `Retry` values share one word in an array. `Option(Int)` uses the reserved word `0x8000000000000000` for `None`; `Repr.Niche` packs `Option(NonZeroU32)`; `Repr.Flat` stores records inline. Tests pin allocation exactly (`heap: n` counts heap words including headers, not allocations; [memory](memory.md#3-who-frees-and-when)):

```ship
#expect.allocates(retry_policy(503), heap: 0),
#expect.allocates(HttpStatus.Ok, heap: 0)
```

## Call policies and guaranteed tail calls

```ship
fn sum_to(n: Int, acc: Int) #{
  call = TailLoop;
}: Int =
  if n <= 0 { acc } else { sum_to(n - 1, acc + n) };

fn is_even(n: Int): Bool =
  if n == 0 { true } else { #tail(is_odd(n - 1)) };
```

| Policy | Effect |
| --- | --- |
| `TailLoop` | Rejects non-tail self calls at compile time |
| `TailCons` | Compiles tail recursion modulo cons |
| `#tail(...)` | An LLVM `musttail` |
| `Cold`, `Leaf` | Control layout |

## Facts: proofs used to delete checks

```ship
fn sum_indexed(items: Std.Array(Int)): Int = {
  let mut total = 0;
  let mut i = 0;
  let len = Std.Array.len(items);
  while i < len {
    total := total + Std.Array.at(items, i);
    i := i + 1
  };
  total
};
```

A Facts pass proves `0 <= i < len` and no overflow, and native lowering drops the bounds and overflow checks; `if d > 0 { n / d }` lowers to `sdiv`. These are compiler-internal proofs (`DeclProofs`), not user-visible theorems. Ship's proof story is check elision, not verification.

## Targets

| Target | Evidence |
| --- | --- |
| Native (LLVM, clang/lld) | Facts-based check elision, `musttail`, packed layouts; CLI tools (`sgrep`, `sfd`, `sdu`, `sjq`, `sawk`) benchmarked against ripgrep, fd, jq |
| Interpreter | Byte-identical `#observe` output; `ship test --mode both` |
| JavaScript | `Ecma` backend; browser apps; `Std.Machine` builtins have LLVM, interpreter and JS lowerings checked for parity |
| JVM / Android | `module foreign "JVM"` type-checked against `android.jar`; `.class` emitted directly; JNI trampolines generated |
| WebGL | Vertex and fragment shaders written as Ship functions (`fn vertex(v: VertexInput, u: Std.WebGl.Frame): Varyings`, `fragment`, over `F32`, `Vec3`, `Vec4`); the same functions run in CPU tests. How code is selected and lowered to GLSL (`Sailing.program`) is not shown (**unverified** mechanism) |

The compiler is self-hosted from an LLVM seed (`seed.ll.gz`); binaries are Linux x86-64 only ([overview.md](overview.md)).

### Foreign bindings with modes

```lisp
(module (foreign "JVM") PackageInstaller
  (class "android/content/pm/PackageInstaller")
  (module Session (class "android/content/pm/PackageInstaller$Session")
    (type t (opaque) (meta (escape Never) (uses Must)))
    (fn open_write ((self (at (local) t)) (name String) (off Int) (len Int))
      (returns OutputStream) (throws (:android.io "java/io/IOException")))
    (fn commit_and_close ((self t) (receiver IntentSender)) (returns Unit))))
```

`uses Must` makes a handle must-use (no leaks), `escape Never` keeps it in scope, `@ local` stops callback arguments being stored. Platform callbacks are effect interfaces, so app logic stays testable with in-memory providers. Foreign calls (`provides [...]`) are banned on compile-time paths ([metaprogramming.md](metaprogramming.md#foreign-code-is-rejected-on-every-compile-time-path)).

## Sources

Book: [modes](https://ship-lang.dev/book/modes/), [uniqueness](https://ship-lang.dev/book/uniqueness/), [variants](https://ship-lang.dev/book/variants/), [functions](https://ship-lang.dev/book/functions/), [errors](https://ship-lang.dev/book/errors/), [concurrency](https://ship-lang.dev/book/concurrency/), [jvm-and-android](https://ship-lang.dev/book/jvm-and-android/). Code reference: [sailing](https://ship-lang.dev/code/sailing/). Site: [tools](https://ship-lang.dev/tools/), [sgrep](https://ship-lang.dev/sgrep/), [sfd](https://ship-lang.dev/sfd/), [sdu](https://ship-lang.dev/sdu/), [sjq](https://ship-lang.dev/sjq/), [sawk](https://ship-lang.dev/sawk/). All read 2026-12-20; full list in [overview.md](assessment.md#sources).
