# Elixir: runtime

Back to [overview](overview.md).

Elixir expands macros, type-checks, and hands Erlang's **abstract format** to the Erlang compiler, which lowers it through Core Erlang and an SSA IR to BEAM bytecode in a `.beam` file. At load time the **BeamAsm** JIT translates each BEAM instruction to x86-64 or AArch64 machine code. The runtime runs one **scheduler** thread per core; each runs processes for a budget of **reductions** (function calls, roughly) and then preempts them, so no process can starve others. The same message primitives work between machines (**distribution**), with values and closures encoded in the **external term format**; a closure names its module, a function index and an MD5 of the module's code, so both nodes need the same module version. A module can be reloaded while running; two versions coexist. Native code enters through **NIFs** (C/Rust/Zig in the VM's address space) or **ports** (separate OS processes). The only production target is the BEAM; AtomVM (a small VM, also compiled to Wasm) and Popcorn run BEAM bytecode elsewhere; Gleam, a different BEAM language, also compiles to JavaScript.

## 1. Compilation pipeline

**(sketch of the pipeline; module names real, from the Elixir and OTP sources)**

```
.ex source
  ─parse→ Elixir AST (quoted, §1 of metaprogramming)
  ─expand (macros, aliases, imports; elixir_expand)→ expanded AST
  ─Module.Types (type inference & checking, warnings)
  ─elixir_erl→ Erlang abstract format
  ─[OTP compiler] v3_core → Core Erlang ─sys_core_fold/inline→
  ─beam_core_to_ssa → BEAM SSA ─beam_ssa_opt, beam_ssa_type, beam_ssa_destructive_update, beam_ssa_recv…→
  ─beam_ssa_codegen → BEAM assembly ─beam_validator → beam_asm → .beam file
  ─[runtime] loader + BeamAsm JIT → native code per instruction
```

The Elixir front end targets the abstract format, which the OTP compiler documents as the recommended path for other languages. **(real, OTP `compile.erl` moduledoc, "Recommendations for Language Implementors", new in OTP 29)**

> * **Core Erlang**: … Primops can be added, deleted, or changed in any major release without notice. … there are no guarantees that the final BEAM code will be safe.
> * **BEAM assembly code**: Strongly discouraged … BEAM code that does not follow the correct conventions can cause the runtime system to crash (segfault).
>
> Our recommendation is to use either the abstract format or Erlang source code.

A `.beam` file is an IFF container of chunks: code, atoms, literals, exports, imports, funs (`FunT`), docs, debug info (abstract code), and tool chunks such as Elixir's `ExCk`. `beam_validator` checks the generated code for type and stack safety before it is written; the loader trusts what it loads.

### Optimizations relevant to a functional language

The SSA passes infer types (`beam_ssa_type`), do **destructive update** of tuples and binaries when a value is provably unshared (OTP 27: "Safe destructive update of tuples has been implemented in the compiler and runtime system. This allows the VM to update tuples in-place when it is safe to do so"), optimize binary matching contexts (`beam_ssa_bsm`), and mark receive positions (`beam_ssa_recv`). There is no whole-program inlining across modules by default, because any module may be reloaded (§6).

## 2. Schedulers, reductions and preemption

The runtime starts one scheduler thread per logical core (`+S`), each with a run queue; work stealing and migration balance them. A process runs until it blocks in `receive`, or until it has spent its **reduction** budget: `#define CONTEXT_REDS 4000 /* Swap process out after this number */` **(real, `erts/emulator/beam/erl_vm.h`)**. A reduction is charged per function call and proportionally for BIFs and GC work. BeamAsm keeps "r14: Remaining reductions" in a dedicated register (BeamAsm.md) and checks it on calls, so preemption needs no cooperation from user code: every loop in Erlang/Elixir is a recursive call.

| | BEAM | effect-ts fibers |
| --- | --- | --- |
| Unit | Process (own heap, mailbox) | Fiber (shares the JS heap) |
| Budget | 4,000 reductions per slice | `MaxOpsBeforeYield` = 2048 effect operations (effect 4.2 `Scheduler.ts`) |
| What counts | Function calls, BIF work, GC | Steps of the fiber run loop; plain JS inside one `Effect.sync` is never interrupted |
| Preemption | Forced by the VM on every call | Cooperative yield to the JS event loop |
| Parallelism | One scheduler per core, real threads | One JS thread (workers are separate isolates) |
| Starvation risk | Long-running NIFs (must be < ~1 ms or "dirty") | Any synchronous JS that does not return |

**Dirty schedulers** are separate thread pools (`dirty_cpu`, `dirty_io`) where NIFs may run long; the NIF guide says a NIF should "return to its caller within 1 millisecond" or yield, use `enif_consume_timeslice`, or be dirty. Native code is the one place BEAM preemption cannot reach.

Process creation is cheap: "A newly spawned Erlang process uses 327 words of memory … The size includes 233 words for the heap area" **(real, efficiency guide, OTP 27 measurement)**; the default process limit is 1,048,576 (raised in OTP 27).

## 3. BeamAsm, the JIT

BeamAsm (OTP 24, 2021) is a load-time, per-instruction template JIT built on asmjit: **(real, `erts/emulator/internal_doc/BeamAsm.md`)**

> BeamAsm provides load-time conversion of Erlang BEAM instructions into native code on x86-64 and aarch64. This allows the loader to eliminate any instruction dispatching overhead and also specialize each instruction on their argument types.
> BeamAsm does hardly any cross instruction optimizations and the `x` and `y` register arrays work the same as when interpreting BEAM instructions.

```cpp
void BeamModuleAssembler::emit_is_nonempty_list(const ArgVal &Fail, const ArgVal &Src) {
  a.test(getArgRef(Src), imm(_TAG_PRIMARY_MASK - TAG_PRIMARY_LIST));
  a.jne(labels[Fail.getLabel()]);
}
```

Fixed registers hold the scheduler state, current process, remaining reductions and heap pointer. Code is mapped twice (writable and executable) to support tracing and breakpoints under W^X. Speed: "Anything from no difference to up to four times as fast is possible" compared to the interpreter (BeamAsm FAQ). Code size: "current versions use about 10% more" memory than the interpreter, from shared code fragments. OTP 29 notes better JIT code for multi-segment little-endian binary matching/construction. There is no tracing/optimizing tier; optimization happens in the SSA compiler.

## 4. Evaluation strategy and values

Strict, call-by-value, with proper tail calls (a process's main loop must be tail-recursive: "Otherwise, the stack grows until the process terminates" (efficiency guide)). Terms are tagged words: immediates (small integers up to 60 bits, atoms, pids, ports, `[]`) or pointers to boxed heap objects (tuples, bignums, floats, maps, funs, binaries) and cons cells. Equality and ordering are total over all terms (`number < atom < reference < fun < port < pid < tuple < map < list < bitstring`), which the type system has to respect (1.21: "Do not warn on comparisons between data structures with numbers that may be equal, such as `{1} == {1.0}`"). Memory layout and GC are on [memory](memory.md).

## 5. Distribution and what a serialized closure is

Nodes connect over TCP (or a custom carrier), authenticate with a shared **cookie**, and then pids, references and ports from either node are usable on the other; `send`, links and monitors work unchanged. A connected cluster is fully trusted: any node may run any code on any other (`:erpc.call(node, Mod, :fun, args)`, `Node.spawn/2`). Terms cross the wire in the **external term format** (ETF), also produced by `:erlang.term_to_binary/1`. **(real, `erl_ext_dist.md`)**

```
NEW_FUN_EXT
| 1   | 4    | 1     | 16   | 4     | 4       | N1     | N2       | N3      | N4  | N5        |
| 112 | Size | Arity | Uniq | Index | NumFree | Module | OldIndex | OldUniq | Pid | Free Vars |

- Uniq   - The 16 bytes MD5 of the significant parts of the Beam file.
- Index  - An index number. Each fun within a module has an unique index.
- Module - The module that the fun is implemented in
- Free vars - NumFree number of terms, each one encoded according to its type.

EXPORT_EXT
| 113 | Module | Function | Arity |
This term is the encoding for external funs: `fun M:F/A`.
```

So a closure on the wire is **(module, index within the module, MD5 of the whole module, captured values)**: a *reference to code*, not code. `erlang:fun_info/1` documents the consequence: **(real, OTP `erlang.erl` doc)**

> A fun created by `fun M:F/A` is called an _external_ fun. Calling it will always call the function `F` with arity `A` in the latest code for module `M`. … All other funs are called _local_. When a local fun is called, the same version of the code that created the fun is called (even if a newer version of the module has been loaded).

What happens when a received local fun is called, from the VM source: if no version of the module is loaded, the error handler tries to load it and calls the fun; if a *different* version is loaded, the call fails with `badfun`. **(real, `erts/emulator/beam/beam_common.c`, `call_fun`, abridged)**

```c
/* There is no module loaded that defines the fun, either because
 * the fun is newly created from the external representation (the
 * module has never been loaded), or the module defining the fun
 * has been unloaded. */
...
if ((modp = erts_get_module(module, code_ix)) != NULL
    && modp->curr.code_hdr != NULL) {
    /* There is a module loaded, but obviously the fun is
     * not defined in it. We must not call the error_handler
     * (or we will get into an infinite loop). */
    p->freason = EXC_BADFUN;
    ...
}
/* No current code for this module. Call the error_handler
 * module to attempt loading the module. */
```

Why both nodes need the same module version: the hash covers the whole module, so editing any function in a module invalidates every closure created by that module's old version. Sharing is lost on the wire (terms are flattened; "Shared subterms are _not_ preserved … When a term is sent to another process"), refc binaries are sent in full, and atoms are sent by name with a per-connection atom cache. `binary_to_term/1` on untrusted input can create atoms and funs; `binary_to_term(bin, [:safe])` refuses new atoms and external funs. This is the mechanism FLAME relies on ([effects](effects.md#9-flame-shipping-a-closure-to-another-machine)).

| | BEAM closure | Unison closure | Wing inflight closure |
| --- | --- | --- | --- |
| Code identity | MD5 of the defining module | Hash of each definition's AST | Compiled into a per-closure bundle at deploy |
| Receiver needs | Same module version loaded (or loadable) | The hashes, fetched on demand | The deployed bundle |
| Captures | Copied as terms | Serialized values | Serialized captures (preflight objects become clients) |
| Edit an unrelated function | Invalidates all closures of the module | No effect | Redeploy |

## 6. Hot code loading

A module has at most two versions in memory, **current** and **old**. **(real, OTP reference manual "Compilation and Code Loading")**

> Both old and current code are valid, and can be evaluated concurrently. Fully qualified function calls always refer to current code. Old code can still be evaluated because of processes lingering in the old code. If a third instance of the module is loaded, the code server removes (purges) the old code and any processes lingering in it are terminated.

```erlang
loop() ->
    receive
        code_switch -> m:loop();     % fully qualified: jumps to the new version
        Msg -> ..., loop()           % local: stays on the version it is running
    end.
```

OTP behaviours add `code_change/3` to migrate a process's state, `.appup` files describe per-application upgrade steps, and `.relup` upgrades a release. Elixir's Mix docs explain why Elixir releases do not support this: **(real, `mix release` docs, "Hot Code Upgrades")**

> The reason we don't provide hot code upgrades is because they are very complicated to perform in practice, as they require careful coding of your processes and applications as well as extensive testing. Given most teams can use other techniques that are language agnostic to upgrade their systems, such as Blue/Green deployments, Canary deployments, Rolling deployments, and others, hot upgrades are rarely a viable option.

The docs' example: a `Counter` GenServer whose state changes from an integer to a tuple and whose message changes from `:bump` to `{:bump, by}` must handle both message shapes and implement `code_change/3`, because "the process may have both old and new messages temporarily mixed". In practice hot loading is used for development (`recompile` in IEx, Phoenix code reloader) and for emergency patches on a running node via a remote shell; Livebook and FLAME's `code_sync` use it to push modules to other nodes.

## 7. FFI: NIFs, ports, Rustler

| Mechanism | Runs | Failure isolation | Use |
| --- | --- | --- | --- |
| **NIF** (native implemented function) | In the scheduler thread, in the VM's address space | None: "A native function that crashes will crash the whole VM" | Fast pure functions, crypto, JSON, numerics |
| Dirty NIF | Dirty scheduler pool | None | Long-running native work |
| **Port** | Separate OS process, byte stream | Full: the port dies, the VM survives | Wrapping executables (`System.cmd`, `Port.open`) |
| Port driver / linked-in driver | In-VM C with an async API | None | Legacy I/O (largely replaced by NIFs and `socket`) |
| C node / Erlang interface | Separate program speaking the distribution protocol | Full | Rare |

NIFs return **resource objects** (opaque handles to native memory with destructors run when the last reference is garbage-collected; see [memory](memory.md#12-escape-hatches)). Elixir declares NIF stubs with `@nifs` and `:erlang.nif_error(:not_loaded)` bodies, loaded in `@on_load`. **Rustler** generates Rust NIFs with safe term encoders and catches Rust panics at the boundary (Rustler docs not read for this page; the panic claim is from general knowledge, unverified here). **Zigler** does the same for Zig.

## 8. Targets

| Target | Status | What runs |
| --- | --- | --- |
| BEAM (ERTS) on x86-64/AArch64 Linux, macOS, Windows, BSD | Production; JIT on both architectures | Everything |
| BEAM interpreter (other CPUs) | Supported (`--disable-jit`, `emu_flavor emu`) | Everything, slower |
| **AtomVM** | v0.6.x stable; "minimal Erlang VM that supports a subset of ErlangVM features"; ESP32, STM32, RP2040/2350, generic Unix, and "Browsers and NodeJS with WebAssembly" via emscripten | Unmodified `.beam` files (OTP 21–27; 29 on `main`); "`on_load` functions and tracing are not yet supported", minimal stdlib |
| **Popcorn** (Software Mansion) | 1.0 docs; "runs Elixir and Erlang applications in the browser on a BEAM virtual machine compiled to WebAssembly", "with OTP processes, message passing, and supervision"; LocalLiveView runs LiveView in the browser | The README does not name its VM; Software Mansion's earlier material describes it as built on AtomVM (unverified on the current README) |
| JavaScript (Elixir source) | **None.** No official Elixir→JS compiler. Hologram (Elixir→JS for UI) exists as a third-party project (not read) | — |
| **Gleam** (a different language on the BEAM) | Compiles to Erlang *or* JavaScript; Elixir 1.22 `main` adds Mix support for Gleam deps ("Support Gleam dependencies (requires Gleam v1.19+)") | Per-target `@external(erlang, …)` / `@external(javascript, …)`; "Tuples are JS arrays and must never be mutated", ints are JS numbers |

Gleam is the useful data point for "one source language, BEAM + JS": its FFI is per target, and "a function with an external for only one target causes a compile error when used on the other target (unless a Gleam fallback exists)" (Gleam externals docs). Processes, links and the BEAM concurrency model do not exist on its JS target.

## 9. Serialization of plain values

`term_to_binary/1` serializes any term (including funs, pids) to ETF; `binary_to_term/1,2` reads it. It is stable across releases (ETF is a documented wire format with version byte 131) except for specific data structures: OTP 29's notes warn "Arrays serialized with `term_to_binary/1` in previous releases are not compatible" (the `array` module changed representation). Persisting closures with `term_to_binary` has the same module-version caveat as distribution. JSON (`:json` in OTP 27, `JSON` in Elixir 1.18) is the cross-language format.

## 10. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| JIT vs interpreter: "Anything from no difference to up to four times as fast" | BeamAsm FAQ | Vendor, no benchmark suite cited |
| `base64` encode/decode "almost three times" faster in OTP 26 on x86_64 with the JIT | OTP 26 highlights | Vendor micro-benchmark |
| New process: 327 words (2,616 bytes on 64-bit) | Efficiency guide (OTP 27 shell session) | Measured, reproducible |
| Type checking ≈ 2–9% of compile time on five real codebases | LMCS 2026 §7.3 | Authors' measurements |
| Elixir 1.19 "up to 4x faster compilation for large projects" | Elixir 1.19 release post title | Vendor |
| Elixir 1.20 `module_definition: :interpreted` "may offer better compilation times for large projects" | `CHANGELOG-1.20` | No numbers given |

No cross-language throughput numbers were found in primary sources for this page; the BEAM is generally described by its authors as optimized for latency and concurrency rather than raw sequential speed, and CPU-heavy work is routinely moved to NIFs (Nx/EXLA, Rustler).

## Memory

Per-process heaps with per-process generational copying GC, message copying, reference-counted off-heap binaries, literal pools, ETS and `persistent_term`: see [memory](memory.md).

## What to take / what to leave (options)

| Option | Cost |
| --- | --- |
| Emit a documented high-level IR (abstract format) and let a mature backend own SSA and codegen | Constrained by that IR's semantics (no unboxed types, no user-controlled layout) |
| Preemption by reduction counting in compiled code | A counter decrement and check on every call; native calls escape it |
| Per-instruction template JIT (cheap to build, predictable) | Leaves performance on the table vs an optimizing tier |
| Closures as `(code hash, index, env)` | Portable only between identical builds |
| Two live versions per module with explicit switch points | Every module boundary is a late-bound call; cross-module inlining limited |
| Leave: in-process native code with no isolation (NIFs) | One bug crashes the node |
| Leave: fully trusted clusters | Distribution needs a separate security story for multi-tenant systems |

## Questions it raises

- Should a closure's identity be the hash of the module (BEAM), of the function body, or of its whole dependency closure (Unison)? What does each mean for deploy-time shipping and for runtime upgrades?
- Is reduction-counted preemption worth adding to native code from LLVM (a counter per call/loop back-edge), as BeamAsm does in a register?
- Can a JS target keep BEAM-like isolation (Web Workers / isolates per process) or must it degrade to cooperative fibers like effect-ts?

## Sources

- Elixir compiler sources (`main`): `lib/elixir/src/elixir_expand.erl`, `elixir_erl.erl` (names only), `lib/elixir/lib/module/parallel_checker.ex` (ExCk chunk).
- OTP `master`: `lib/compiler/src/compile.erl` (implementer recommendations), `lib/compiler/src/` pass list; `erts/emulator/internal_doc/BeamAsm.md` (read in full), `GarbageCollection.md`; `erts/emulator/beam/erl_vm.h` (`CONTEXT_REDS`), `beam_common.c` (`call_fun`); `erts/doc/guides/erl_ext_dist.md` (NEW_FUN_EXT, EXPORT_EXT); `erts/preloaded/src/erlang.erl` (`fun_info/1` doc); `erts/doc/references/erl_nif.md` (description, functionality, lengthy work).
- OTP system docs: `reference_manual/code_loading.md` (read in full), `efficiency_guide/eff_guide_processes.md`, `system_limits.md`, `memory.md`.
- OTP release notes 26.0–29.0 (GitHub release bodies).
- `mix release` docs, "Hot Code Upgrades" (`lib/mix/lib/mix/tasks/release.ex`).
- effect 4.2.0 `src/Scheduler.ts`, `src/internal/fiberCachedKeys.ts` (`defaultMaxOpsBeforeYield = 2048`), from this repo's `node_modules`.
- AtomVM README: https://github.com/atomvm/AtomVM; Popcorn README: https://github.com/software-mansion/popcorn; Gleam externals: https://gleam.run/documentation/externals/
- Not read: Rustler and Zigler docs, Hologram, the Elixir blog post "Interoperability in 2025: beyond the Erlang VM".
