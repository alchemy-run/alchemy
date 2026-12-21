# Julia: runtime

Julia compiles **lazily and per specialization**: source is parsed, macro-expanded and lowered to untyped IR when a top-level form is evaluated; when a method is first called with a new tuple of concrete argument types, type inference produces typed SSA IR, Julia-specific optimizations run, and LLVM generates native code into the running process (JIT). Latency is the cost, so Julia caches native code in **system images** and **package images** (1.9) and validates the cached code against the current method table at load time (**invalidation**). Static, standalone binaries come from `--trim` via **JuliaC.jl**, still experimental in 1.13. There is no official JavaScript or WebAssembly target; third-party compilers exist. Memory is a tracing GC; it gets one short section here and its own page, [memory](memory.md). Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. Pipeline and IRs

**(real, abridged from [devdocs: Eval of Julia code](https://docs.julialang.org/en/v1/devdocs/eval/))**

```
source text
  ─ JuliaSyntax.jl parser ─────────────▶ Expr (surface AST)
  ─ macro expansion + lowering (femtolisp; JuliaLowering.jl in progress) ─▶ CodeInfo: untyped lowered IR
  ─ per call with new concrete types: type inference (Compiler/, written in Julia) ─▶ typed SSA IR (IRCode)
  ─ Julia optimizer: inlining, SROA, constant folding, union splitting, effects ─▶ optimized SSA IR
  ─ codegen.cpp ─▶ LLVM IR ─ Julia LLVM passes (AllocOpt, GC lowering, …) + LLVM O2 ─▶ machine code
```

Top-level code that is simple enough is **interpreted** (`interpreter.c`) rather than compiled ("`jl_toplevel_eval_flex()` then uses some simple heuristics to decide whether to JIT compile the AST or to interpret it directly"). `--compile=min` interprets more. Each stage can be printed: `@code_lowered`, `@code_typed`, `@code_llvm`, `@code_native` ([metaprogramming](metaprogramming.md#8-reflection-on-every-stage)).

Dispatch at run time builds the tuple type of the arguments, looks it up in the global method table and caches the result; most calls are resolved at compile time instead, when inference knows the argument types, and become direct calls or inlined code ("devirtualization"). Small unions are handled by **union splitting**: a call on `Union{Int,Float64}` becomes a branch on the type tag with a direct call in each arm.

## 2. Evaluation strategy

Strict, call-by-sharing: arguments are passed as references to values; mutating a mutable argument is visible to the caller, rebinding is not. Immutable `isbits` values are copied and usually passed in registers. Tail calls are not optimized. There is no laziness except explicit iterators, generators and `Base.Iterators`.

## 3. JIT latency, system images and package images

Because code is compiled on first use, the first call of anything is slow ("time to first X", TTFX). The mitigations are caches of compiled code:

| Cache | What | Since |
| --- | --- | --- |
| System image (`sys.so`) | `Base`, stdlibs and their native code, loaded at startup | Always |
| Package image (`.ji` heap image + `.so` native code) | One per package version and configuration, built at `Pkg.precompile` | 1.9 (native code; earlier only inferred IR) |
| PrecompileTools.jl workloads | Run representative calls during precompilation so their specializations are cached | Ecosystem |
| Multiversioning (`JULIA_CPU_TARGET`) | Several native variants per function in one image, chosen at load by CPU features | Images |

The devdocs ([aot](https://docs.julialang.org/en/v1/devdocs/aot/)) describe why tracing is needed: "the set of methods that need to be compiled depends on the types of the arguments passed to the methods … This can only be done by actually executing the code to be compiled." Package images are "only an approximation" of shared libraries: "You will not be able to link against them from a native program and they must be loaded from Julia."

Measured effect of recent work, from the 1.13 highlights (geometric mean over 39 community workflows on two machines). **(real, [Julia 1.13 highlights](https://julialang.org/blog/2026/09/julia-1.13-highlights/))**

> Julia 1.13 takes roughly 30% less time to precompile packages than 1.12, and roughly 10-20% less time than 1.10 (LTS) … Julia 1.13 startup is also ~20% faster than 1.12.

Startup measured with hyperfine: 69.1 ms (1.12) vs 56.7 ms (1.13).

## 4. Invalidation and world age in the compiler

Every compiled method instance records the world-age range in which it is valid ([metaprogramming](metaprogramming.md#9-eval-and-world-age)). Defining a method that would change the result of dispatch for some call that compiled code assumed (for example a new `convert` method more specific than one that was inlined) **invalidates** that code: its valid range is closed and dependents recompile on next use. Loading a package image runs the same check: "if a different set of methods exists at the load time compared to compile time of the package image, the method must be invalidated and recompiled on first use. This is necessary to ensure that execution semantics remain the same regardless of if a package was precompiled or if the code was directly executed." (devdocs: aot).

The cost is that loading package B can force recompilation of package A's cached code, which shows up as "recompilation" in `@time_imports`. **(real, manual: Performance tips)**

```julia-repl
julia> @time @time_imports using Plots
      0.5 ms  Printf
     16.4 ms  Dates
      0.7 ms  Statistics
               ┌ 23.8 ms SuiteSparse_jll.__init__() 86.11% compilation time (100% recompilation)
     90.1 ms  SuiteSparse_jll 91.57% compilation time (82% recompilation)
```

This is the price of open multiple dispatch plus caching: any module can change what an existing call means. A content-addressed codebase with closed definitions avoids that class of invalidation by construction (analysis).

## 5. Static compilation: `--trim` and JuliaC

`--trim` (1.12, experimental) compiles a system image from explicit entry points and removes "code not proven to be reachable", producing a standalone executable without the JIT. The 1.12 highlight built a 1.1 MB hello-world. **(real, [Julia 1.12 highlights](https://julialang.org/blog/2025/10/julia-1.12-highlights/))**

```julia
module AppProject

function @main(ARGS)
    println(Core.stdout, "Hello World!")
    return 0
end

end
```

```
juliac --output-exe app_test_exe --bundle build --trim=safe --experimental ./AppProject
```

The rule is type stability: code reachable from entry points "must not have any dynamic dispatches otherwise the trimming will be unsafe and it will error during compilation." `Compiler.TrimVerifier` "reports every call whose possible targets are too dynamic to narrow down". The devdocs list the common failures: `print(x)` to the untyped global `stdout` (use `Core.stdout`), type instability, reflection. Some fixes to `Base` that make trimming work "would be considered breaking, and so are only applied when trimming is requested", and trimmability is not guaranteed across minor versions. 1.13 moved the driver into the JuliaC.jl package and made "finalizers, `@cfunction` and `mapreduce`" trimmable; 1.14 builds also install `libjulia-internal.a` ("a static build of the runtime without the JIT") so JuliaC can link one executable. Optionally-generated functions matter here: a purely `@generated` function "might be impossible to statically compile" ([metaprogramming](metaprogramming.md#6-generated-functions-code-from-types)).

A trimmed binary still links the Julia runtime and GC; it drops codegen and LLVM.

## 6. Targets

| Target | Status (2026-12-20) |
| --- | --- |
| x86-64, AArch64 (Linux, macOS, Windows, FreeBSD) | Tier 1/2, official binaries |
| GPUs (CUDA, AMD ROCm, Intel oneAPI, Apple Metal) | Packages (CUDA.jl, AMDGPU.jl, oneAPI.jl, Metal.jl) compile Julia kernels through GPUCompiler.jl, using overlay method tables and custom abstract interpreters |
| WebAssembly | No official target. Third-party: WasmTarget.jl (experimental, Julia 1.12–1.13, per its announcement thread), Whisk.jl (works from LLVM IR), WebAssemblyCompiler.jl (2023 update: allocation and GC) |
| JavaScript | None |

All static Wasm efforts share the `--trim` constraint: they need type-stable code with no run-time dispatch. A December 2026 issue in a third-party package lists the blockers as "abstract or untyped struct fields, BigInt/BigFloat use, `Base.inferencebarrier` calls, and runtime dispatch" (via search summary, not re-read).

## 7. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Benchmarks game: Julia "mostly within 2x of C", ahead of Python and JavaScript except spectralnorm (Julia 0.6.2, 2018 hardware) | Bezanson et al. OOPSLA 2018, Fig. 7 | Peer-reviewed, old versions |
| Turning off type inference: 5.6× to 2151× slower; off devirtualization: 5.3× to 1905×; LLVM optimizations off: 1.1×–7.1× | OOPSLA 2018, §6.4 | Same; shows performance rests on inference, not LLVM |
| "92% of call sites target a single specialized method" in package test suites | OOPSLA 2018 | Corpus study |
| Views vs copies: 0.003051 s / 7.629 MB vs 0.001020 s / 16 bytes for `sum` over a 10⁶ slice | Manual, performance tips | Doc example |
| StaticArrays 3×3: 5.9× matmul, 112.9× determinant vs `Array` | StaticArrays README (Julia 1.2) | "very roughly indicative" |
| 1.13: ~30% less precompile time than 1.12, ~20% faster startup | 1.13 highlights | Vendor, with method stated |
| 1.13 full GC: 35 ms → 2 ms in a bare session (image objects permanently marked) | 1.13 highlights | Vendor ([memory](memory.md#16-performance-evidence)) |
| Task spawn: "up to 1000x reduction in spawn time" on oversubscribed machines | 1.14 release notes | Vendor, best case |

## 8. Serialization of values and closures

The `Serialization` stdlib writes any value, including closures, in an opaque format; `Distributed` uses it to send closures to worker processes. A closure is a struct whose fields are its captures ([memory](memory.md#7-closures)); serializing it writes the struct's type and field values. Whether the *code* is sent depends on a heuristic. **(real, `stdlib/Serialization/src/Serialization.jl`)**

```julia
# decide whether to send all data for a type (instead of just its name)
function should_send_whole_type(t::DataType)
    tn = t.name
    # TODO improve somehow?
    # send whole type for anonymous functions in Main
    name = tn.singletonname
    mod = tn.module
    mod === __deserialized_types__ && return true
    isanonfunction = mod === Main && # only Main
        t.super === Function && # only Functions
        unsafe_load(unsafe_convert(Ptr{UInt8}, tn.name)) == UInt8('#') && # hidden type
        (!isdefined(mod, name) || t != typeof(getglobal(mod, name))) # XXX: 95% accurate test for this being an inner function
        # TODO: more accurate test? (tn.name !== "#" name)
    return isanonfunction
end
```

When the whole type is sent, `serialize_typename` includes its methods, and each `Method` is written with its module, name, file, line, signature and **lowered code** (`Base._uncompressed_ast(meth)`). So an anonymous function defined at the REPL travels with its body; a closure defined inside a package travels by name and the receiver must have the same package version loaded. The docstring's warning: "Anonymous functions require special care: because their names are automatically generated, minor code changes can cause them to be renamed. Serializing anonymous functions should be avoided in files intended for long-term storage." The format may change between minor releases.

Compared with closure shipping by content hash ([design §8.2](../../design.md#82-closure-serialization), [Unison](../unison/overview.md)): Julia identifies code by module + generated name and sends lowered IR only for REPL-defined lambdas; there is no hash, no versioning of the shipped body, and the receiver must agree on every type and method by name.

## 9. FFI and interop

**C and Fortran.** `@ccall` calls C directly with no glue, converting arguments by declared types; `isbits` structs match C layout. `@cfunction` makes a C function pointer from a Julia function (closures supported on some platforms). **(sketch, after the manual)**

```julia
len = @ccall strlen("hello"::Cstring)::Csize_t
```

`@ccall` "automatically arranges that all of its arguments will be preserved from garbage collection until the call returns"; memory a C library keeps must be rooted by the user ([memory](memory.md#12-escape-hatches)). Since 1.12, `@ccall gc_safe=true` lets the GC run during a long foreign call; since 1.14, `cancel_handler`/`reset_safe` integrate foreign calls with cancellation ([effects](effects.md#4-cancellation-new-in-114)). `LazyLibrary` (1.11) loads libraries on first use. Binary dependencies are shipped as JLL packages built by BinaryBuilder.

**C++, Python, R.** CxxWrap.jl wraps C++; PythonCall.jl/PyCall.jl call Python and expose Julia to Python (juliacall); RCall.jl for R (from general knowledge). Embedding Julia in C uses `libjulia` ([manual: embedding](https://docs.julialang.org/en/v1/manual/embedding/)).

## 10. Memory

A non-moving, generational, parallel mark-sweep garbage collector with a per-thread pool allocator for small objects and mimalloc for large ones; immutable `isbits` values are stored inline and often never heap-allocated. Full detail, including escape analysis and the six Rosetta tasks, is on [memory](memory.md).

## Sources

- Developer docs: `eval.md` (pipeline), `ssair.md`, `compiler.md` (union representation), `aot.md` (in full: tracing, images, loading, validation), `pkgimg.md`, `sysimg.md` (overview), `trim.md` (in full), `jit.md`, `llvm-passes.md` (AllocOpt), `functions.md` (dispatch).
- Manual: `performance-tips.md` (TTFX, `@time_imports`, views), `calling-c-and-fortran-code.md` (memory ownership, GC safety), `embedding.md`, `code-loading.md`.
- Source: `stdlib/Serialization/src/Serialization.jl` (Method serialization, `should_send_whole_type`, docstring).
- Release notes 1.9–1.14 (`HISTORY.md`): pkgimages (1.9), `--trim` (1.12), JuliaC (1.13), `libjulia-internal.a` (1.14), spawn speedup (1.14).
- "Julia 1.12 Highlights", https://julialang.org/blog/2025/10/julia-1.12-highlights/ : trim example and size, caveats.
- "Julia 1.13 Highlights", https://julialang.org/blog/2026/09/julia-1.13-highlights/ : precompile, startup and GC numbers; trimmable constructs.
- JuliaC.jl README, https://github.com/JuliaLang/JuliaC.jl : CLI flags, requirements.
- Bezanson et al., OOPSLA 2018, http://janvitek.org/pubs/oopsla18b.pdf : performance figures.
- Web search summaries (not primary): WasmTarget.jl and Whisk.jl announcements on Julia Discourse and GitHub; WebAssemblyCompiler.jl status. Not verified first-hand.
