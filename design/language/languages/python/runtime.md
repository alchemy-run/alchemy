# Python: runtime

CPython's interpreter, memory management, the GIL and free-threading, the JIT, and what changed in 3.13–3.15. Back to [overview](overview.md). Facts come from the What's New pages and the data model; nothing here was run. The tracing compilers built *on* CPython (JAX, TorchDynamo, Numba) are on [metaprogramming](metaprogramming.md#three-ways-to-turn-a-python-function-into-something-else).

---

## Interpreter

```
source ─parse→ AST ─compile→ code object (bytecode) ─eval loop→ specializing adaptive interpreter (PEP 659)
                                                              └─hot traces→ Tier 2 micro-ops ─→ JIT (copy-and-patch, optional)
```

| Piece | Version | Fact |
| --- | --- | --- |
| Specializing adaptive interpreter | 3.11 (PEP 659) | Rewrites bytecode in place to type-specialized forms; enabled in free-threaded builds from 3.14 |
| Frame evaluation hook | PEP 523 | Lets a library replace frame evaluation (TorchDynamo uses it) |
| `sys.monitoring` | 3.12 (PEP 669) | Low-overhead event hooks ([metaprogramming](metaprogramming.md#syssettrace-and-sysmonitoring)) |
| `locals()` semantics | 3.13 (PEP 667) | In functions, `locals()` is "an independent snapshot"; `frame.f_locals` is "a write-through proxy" |
| Tail-calling interpreter | 3.14 | Opcodes as small C functions joined by tail calls; 3–5% geometric mean on pyperformance; Clang 19+; default for 3.15 Windows binaries. "not to be confused with tail call optimization of Python functions, which is currently not implemented" |
| Remote debugging | 3.14 (PEP 768) | `sys.remote_exec(pid, script)`, `python -m pdb -p PID`; disable with `PYTHON_DISABLE_REMOTE_DEBUG` |
| Lazy imports | 3.15 (PEP 810) | `lazy import json`; module scope only; errors surface at first use |
| Profiling | 3.15 (PEP 799) | `profiling.tracing` (cProfile) and `profiling.sampling` (Tachyon, "up to 1,000,000 Hz", attach to a running process) |

Bytecode is not stable across versions ("No guarantees are made that bytecode will not be added, removed, or changed"), which is why tools that read it are version-pinned.

```python
def f():                          # (from the docs, 3.13 porting note)
    ns = {}
    exec("x = 1", globals(), ns)  # pass an explicit namespace
    return ns["x"]                # don't rely on locals()["x"]
```

## Memory

"CPython currently uses a reference-counting scheme with (optional) delayed detection of cyclically linked garbage". The language only promises that reachable objects are not collected; "Do not depend on immediate finalization", and "catching an exception ... may keep objects alive".

| Version | GC |
| --- | --- |
| ≤3.13 | Generational cycle collector (the incremental GC was merged during the 3.13 alphas and reverted in 3.13.0rc3; [memory](memory.md#the-incremental-gc-that-came-and-went)) |
| 3.14.0–3.14.4 | Incremental GC: "maximum pause times are reduced by an order of magnitude or more for larger heaps" |
| 3.14.5+, 3.15 | Reverted to the 3.13 generational GC "due to a number of reports of significant memory pressure in production environments" |

Refcounting makes uniqueness observable to C code (since 3.14 borrowed stack loads make `sys.getrefcount` unreliable beyond 0 and 1, and C code should use `PyUnstable_Object_IsUniquelyReferenced`), and CPython reuses uniquely referenced values internally (`str` `+=` via `BINARY_OP_INPLACE_ADD_UNICODE`, 3.15 JIT int/float ops; [memory](memory.md#in-place-update-of-immutable-values)), but Python-level code has no control over FBIP-style reuse: every value is a boxed heap object, and identity is observable ([type-system](type-system.md#objects-identity-type-value)). Compare Lean's and Koka's in-place reuse ([§12](../../design.md#12-memory-model)).

## The GIL and free-threading

| Version | Status |
| --- | --- |
| 3.13 (PEP 703) | Experimental build `python3.13t`, "a substantial single-threaded performance hit"; importing a C extension that doesn't declare support re-enables the GIL; `PYTHON_GIL`/`-X gil=1` re-enable it |
| 3.14 (PEP 779) | Officially supported; "The performance penalty on single-threaded code in free-threaded mode is now roughly 5-10%" (the 3.15 HOWTO gives "about 1% on macOS aarch64 to 8% on x86-64 Linux"; [memory](memory.md#16-performance-evidence)); `thread_inherit_context` defaults on |
| 3.15 | Stable ABI for free-threaded builds (`abi3t`, PEP 803/793/820); macOS installers include free-threading by default; PEP 788 finalization guards |

Other concurrency: `concurrent.interpreters` (3.14, PEP 734), "the isolation of processes with the efficiency of threads", with slow startup, high memory and limited sharing; `asyncio` with `python -m asyncio ps PID` introspection (3.14). `Decimal` contexts and `contextvars` are per thread/coroutine ([type-system](type-system.md#numbers)).

## JIT

| Version | Status |
| --- | --- |
| 3.13 (PEP 744) | `--enable-experimental-jit`; copy-and-patch; LLVM at build time only; "Performance improvements are modest"; Tier 2 micro-op IR, then machine code |
| 3.14 | Windows and macOS binaries ship the experimental JIT |
| 3.15 | New tracing frontend, register allocation, constant propagation, refcount elimination, in-place int/float ops; "7-8% geometric mean" over the interpreter on x86-64 Linux, "11-12%" over the tail-calling interpreter on AArch64 macOS; per-benchmark "roughly 15% slowdown to over 100% speedup"; LLVM 21 build dependency |

`PYTHON_JIT=0/1` toggles it in builds that include it.

## Release timeline

| Release | Date | Headline features relevant to this research |
| --- | --- | --- |
| 3.11 | 2022 | Specializing interpreter, `TypeVarTuple`, `LiteralString`, `Self`, `dataclass_transform`, `Required`/`NotRequired`, 4300-digit int/str limit (also backported) |
| 3.12 | 2023 | PEP 695 generics and `type` statement, `sys.monitoring`, `@override` |
| 3.13 | 2024 | Free-threading and JIT (experimental), new REPL (from PyPy), `TypeIs`, `ReadOnly`, type-parameter defaults, `warnings.deprecated`, PEP 667 |
| 3.14 | 7 Oct 2025 | Deferred annotations (649/749), t-strings (750), free-threading supported (779), subinterpreters (734), tail-calling interpreter, zstd (784), `except A, B:` (758), `SyntaxWarning` for control flow leaving `finally` (765) |
| 3.15 | 9 Oct 2026 | `TypeForm` (747), closed TypedDict (728), `@disjoint_base` (800), `sentinel` (661), `frozendict` (814), lazy imports (810), comprehension unpacking `[*L for L in lists]` (798), UTF-8 default (686), `math.integer` (791), Tachyon profiler (799), frame pointers on (831), generic `slice` |

## Scorecard

| Feature | CPython |
| --- | --- |
| Execution | Bytecode interpreter, specializing; optional copy-and-patch JIT |
| Memory | Refcounting + cycle GC; boxed values; observable identity |
| Parallelism | GIL by default; free-threaded build supported since 3.14 at 5–10% single-thread cost; subinterpreters |
| Stability of internals | Bytecode and AST change per release |
| Native/JS targets | None in CPython; native via extensions; browser via Emscripten (tier 3, 3.14) |

## What we take

- **Specialization guarded by observed types** (PEP 659, Dynamo guards) as the dynamic analogue of what we do statically: our `comptime` specialization is keyed by content hash, not by runtime guards ([§13.1](../../design.md#131-identity)).
- **Lazy imports with errors at first use, reported against the import site.** Useful for deploy-time code that touches heavy modules only in some stages ([§8.1](../../design.md#81-three-stages)).

## What we leave

- **A runtime whose single-thread speed and parallelism are retrofits** (GIL removal at 5–10% cost, a JIT that ranges from a 15% slowdown to 2x). Ours targets LLVM and JS from the start ([§14](../../design.md#14-compilation-and-interop)).
- **GC behaviour that changes in a patch release** (3.14.5's revert).

## Sources

- What's New in Python [3.13](https://docs.python.org/3/whatsnew/3.13.html) (first 100k characters), [3.14](https://docs.python.org/3/whatsnew/3.14.html) (first 100k characters), [3.15](https://docs.python.org/3.15/whatsnew/3.15.html) (in full, in two parts)
- [Data model](https://docs.python.org/3/reference/datamodel.html) §3.1 (garbage collection, identity)
- [dis](https://docs.python.org/3/library/dis.html) (bytecode stability; read for the metaprogramming research)
- Not read: the CPython JIT README, PEP 659/703/744 themselves, the 3.11 and 3.12 What's New pages (their rows above are from general knowledge)
