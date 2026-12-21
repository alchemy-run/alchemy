# Haskell (GHC): runtime and compilation

GHC compiles Haskell through a sequence of typed and untyped intermediate languages: **Core** (System FC, typed, where almost all optimisation happens), **STG** (the Spineless Tagless G-machine, an explicit model of lazy evaluation), **Cmm** (a C-like portable assembly) and finally native code via its own **native code generator** (NCG) or **LLVM**. A large C runtime system (the **RTS**) provides the garbage collector, green threads, the scheduler, STM, the I/O manager and the bytecode interpreter used by GHCi and Template Haskell. Two cross-compiling backends target the web: a **JavaScript backend** (from STG) and a **WebAssembly backend** (wasm32-wasi), both still technology previews in December 2026 and both requiring a separately built GHC. Memory management is summarised here and covered in full on [memory](memory.md). Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Pipeline

```
Haskell source
  │ parse → rename → typecheck (constraint solving, plugins, Liquid Haskell hooks in here)
  ▼
Core  (System FC: explicit types, coercions, dictionaries)        ← -ddump-simpl
  │ simplifier, inlining, specialisation, rewrite RULES, worker/wrapper,
  │ demand (strictness) analysis, Core-to-Core plugins; -dcore-lint re-checks types
  ▼
CorePrep → STG  (A-normal form; every allocation is a let; every eval is a case) ← -ddump-stg-final
  │                         │
  │                         └──► JavaScript backend (STG → JS), node or browser
  ▼
Cmm  (explicit stack, heap checks, info tables)                     ← -ddump-cmm
  │
  ├──► NCG (-fasm, default): x86-64, AArch64, RISC-V (9.12, experimental), LoongArch (9.14, initial)
  ├──► LLVM (-fllvm): "much faster code" for numeric/array code at "a significant increase in compilation times"
  ├──► wasm32-wasi (cross-compiler build of GHC)
  └──► C (unregisterised builds only, for porting)
```

GHC is "still a single-target compiler" (wasm guide): each GHC build targets one architecture and OS, so JS and wasm need separately built compilers (`wasm32-wasi-ghc`, a JS cross GHC). The 9.14 guide expects LLVM 13–23; 10.0 adds LLVM up to 23 and SIMD in the AArch64 NCG.

### Core: where the program is optimised

**Core** is a small typed lambda calculus. Type classes are explicit dictionary arguments, newtypes are explicit coercions, and laziness is the default (`let` allocates a thunk; `case` forces). Most of GHC's performance comes from Core-to-Core passes: inlining and the simplifier, **specialisation** of overloaded functions (expression-level `SPECIALISE` in 9.14; `-fpolymorphic-specialisation` back on by default in 10.0 after being disabled in 9.8 for "incorrect runtime result bugs"), **worker/wrapper** after **demand analysis** (which proves a function always forces an argument and passes it unboxed), **fusion** through rewrite rules, and **SpecConstr** (call-pattern specialisation).

### STG: an explicit lazy machine

The **STG machine** (Peyton Jones, 1992) is the operational model: every closure (function, thunk, constructor, partial application) is a heap object with an info pointer, and evaluation is "enter the closure's code". In STG syntax, `let` means "allocate", `case` means "evaluate to weak head normal form", and function application knows the callee's arity when it can. This is where the laziness cost model becomes concrete.

### Laziness cost model

| Source construct | Cost at run time |
| --- | --- |
| `let x = e` used lazily | Allocate a thunk (header + SMP word + free variables) |
| Forcing a thunk | Indirect jump to its code; push an **update frame**; overwrite with the result |
| `case` on an evaluated, tagged pointer | No entry; branch on pointer tag bits |
| Unknown function call | Arity check through generic apply code (`stg_ap_*`) |
| Strict argument (proved by demand analysis) | Passed unboxed in registers via worker/wrapper |
| Overloaded call not specialised | Dictionary field load + indirect call |

The practical consequence: Haskell performance is a property of what the optimiser proved strict and specialised, which is why `inspection-testing` exists ([verification](verification.md#6-inspection-testing-checking-the-optimiser)).

### Determinism and bytecode

9.12 added `-fobject-determinism` (deterministic object code, "1-2% regression" in compile speed). 10.0 adds `-fwrite-byte-code` and `-bytecodelib` so libraries can ship interpreter bytecode, making GHCi and Template Haskell avoid native code generation for dependencies.

## 2. The RTS

### The RTS: green threads, capabilities and the IO manager

Haskell threads are **green threads**: heap objects (a thread state object plus stack chunks starting at 1 KB) scheduled by the RTS. A **capability** is a virtual processor that runs one Haskell thread at a time; `-N` sets how many (default 1; the maximum is "either 256, the value given by -N, or the number of logical CPU cores, whichever is greater"), and the threaded RTS (`-threaded`) maps them onto OS threads. Context switches happen at heap-block allocation after a 20 ms timer (`-C`), so a non-allocating loop is not preempted. **(real, §5.4 "Using Concurrent Haskell")**

```
-C ⟨s⟩  Default: 20 milliseconds. "A context switch will occur at the next heap block allocation
        after the timer expires (a heap block allocation occurs every 4k of allocation)."
```

A *safe* foreign call releases its capability so other Haskell threads continue; an *unsafe* call blocks the capability but is cheaper and guarantees no GC during the call. The **I/O manager** turns blocking file-descriptor operations into scheduler events (epoll/kqueue in the threaded RTS); GHC 10.0 makes a new `poll`-based manager the default for the single-threaded RTS on POSIX except macOS. STM, `MVar` and `BlockedIndefinitely*` deadlock detection are RTS services.

### Parallelism

Besides threads, GHC offers **sparks** (`par`, `Control.Parallel.Strategies`: hints that an expression may be evaluated in parallel, work-stolen by idle capabilities) and data parallelism through libraries (`massiv`, `repa`, `accelerate` for GPUs). Parallel GC runs on all capabilities.

### Memory in brief

Generational copying GC with a 4 MB nursery by default; optional non-moving concurrent old generation; compact regions; pinned byte arrays for the FFI. Full treatment, failure modes and the six Rosetta tasks: [memory](memory.md).

## 3. Targets

### JavaScript backend

Merged in GHC 9.6 (built by IOG's team), it compiles STG to JavaScript with its own JS runtime for thunks, threads and exceptions; objects are JavaScript objects collected by the JS engine. Status in the 9.14 guide: "included as a technical preview… not suitable for serious projects and production environments. The JavaScript backend is not distributed in the GHC bindist and requires a manual build." FFI imports are unapplied JS functions, and types are not checked against the JS side: **(real, §14)**

```haskell
foreign import javascript "((x,y) => { return x + y; })"
  js_add :: Int -> Int -> Int

foreign import javascript "((x) => { return 5; })"
  type_error :: Bool -> Bool              -- compiles, although 5 is not a valid Bool

foreign import javascript interruptible "((i,cont) => { ...; return cont(17); })"
  foo :: Int -> IO Int                    -- async: JS calls the continuation
```

Callbacks (`syncCallback1`, `asyncCallback1`) must be freed with `releaseCallback`. Libraries with C code need JavaScript replacements (`jsbits`, named `h$<cname>`) or, since 9.10, Emscripten-compiled C linked as wasm. 64-bit integers are passed as two JS numbers. Whether Template Haskell runs on the JS backend in 9.14 could not be confirmed from the release notes read (IOG described TH support via the external interpreter as planned work; see the end of this page).

**GHCJS history.** GHCJS (a separate compiler built on the GHC API from the early 2010s) was the previous route to JavaScript; it lagged GHC releases and was effectively superseded when its design was ported into GHC as the JS backend. Asterius (Tweag) was the earlier wasm route; the wasm guide says GHC's JSFFI "is pioneered by the asterius project and heavily inspired by GHCJS".

### WebAssembly backend

Merged in 9.6 as a tech preview; in December 2026 it is still "a tech preview and not included in the official bindists"; setup is through `ghc-wasm-meta` nightly artifacts (x86_64-linux) or a manual build. Output is a **wasm32-wasi** module using WASI for system calls, runnable in wasmtime or a browser with a JS WASI shim. The full RTS and GC run inside linear memory; the RTS is single-threaded, so `safe` C calls give no concurrency.

What works, per the 9.14 guide and notes:

| Feature | Status |
| --- | --- |
| Compile and link executables and libraries (`wasm32-wasi-cabal`) | Yes |
| RTS options, eventlog, heap profiling | Yes (with a filesystem capability) |
| JavaScript FFI (`foreign import javascript`, sync and async, exports, `JSVal`) | Yes, since 9.10 |
| GHCi and Template Haskell (via a node-based dynamic linker and external interpreter) | Yes, since 9.14.1; also a browser mode (`-fghci-browser`) |
| Threads across cores | No (single-threaded runtime) |
| WasmGC | Not used |

Async JS imports return a thunk that suspends the evaluating Haskell thread until the `Promise` settles, so a single Haskell thread blocks without blocking the runtime: **(real, §15.6.2)**

```haskell
foreign import javascript safe "const r = await fetch($1); return r.text();"
  js_fetch :: JSString -> IO JSString

foreign export javascript "my_fib"
  fib :: Word -> Word                 -- JS: await instance.exports.my_fib(10)

foreign import javascript "wrapper"
  js_func_from_hs :: BinOp Int -> IO JSVal     -- a Haskell closure as a JS function
```

Linking a JSFFI module needs reactor-mode link flags and a post-link step that generates the JS glue: **(real, §15.6.7)**

```
ghc -no-hs-main -optl-mexec-model=reactor -optl-Wl,--export=my_func
$(wasm32-wasi-ghc --print-libdir)/post-link.mjs -i hello.wasm -o hello.js
```

## 4. FFI and interop

The C FFI (Haskell 2010 chapter 8, extended by GHC) declares imports and exports with calling conventions `ccall`, `capi` (compile through a C header, so macros and inline functions work) and `prim` (Cmm). Safety annotations decide concurrency and GC behaviour (§2). `StablePtr` hands a GC root to C; `FunPtr` wrappers turn closures into C function pointers; `hs_try_putmvar` lets C wake a Haskell thread without blocking. GHC guarantees since 8.4 "that garbage collection will never occur during an unsafe call", which is what makes passing unpinned arrays to *unsafe* calls sound. There is no C++ FFI, no automatic binding generation in GHC itself (tools: `hsc2hs`, `c2hs`, `inline-c`), and no Rust-style ownership annotations across the boundary.

## 5. Serialization of values and closures

| Need | Mechanism | Limits |
| --- | --- | --- |
| Data, portable | `binary`, `cereal`, `aeson`, `serialise` (CBOR), usually `Generic`-derived | Encodings are library policies; `Generic`'s sum nesting is "not reliable across different versions of GHC" for hand-written generic encoders |
| Data, fast, same binary | `GHC.Compact` regions written as raw memory | Same binary only; no functions or mutable data |
| Code | `StaticPtr` keys (`static e`) | Same binary only; closed expressions; top-level free variables only from GHC 10.0 |
| Closures | `distributed-closure` / Cloud Haskell: static code + serialised environment | Programmer marks static parts by hand; requires `Typeable` |
| Typed type identity at run time | `TypeRep` fingerprints | Same package versions |

Details are on [metaprogramming §8](metaprogramming.md#8-closures-that-cross-machines-staticpointers).

## 6. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| LLVM backend "can produce much faster code" for "numeric, array heavy code"; "significant increase in compilation times" | User's Guide §5.10 | Vendor guidance, no numbers |
| Lean 4 faster than GHC on `const_fold`, `deriv`, `rbmap` | Ullrich & de Moura, IFL 2019 (see [lean4/memory](../lean4/memory.md#16-performance-evidence)) | Lean authors' microbenchmarks, 2019 |
| effectful "very fast" relative to mtl and other effect libraries | effectful README, its benchmark page | Vendor benchmarks |
| Heftia "roughly on par with effectful and significantly faster than mtl and polysemy" | Heftia README | Vendor benchmark |
| `-fobject-determinism` costs "1-2%" compile time | 9.12 notes | Vendor claim |
| Lazy vs eager blackholing differs "by 1-2% or so" | User's Guide §5.5.1 | Vendor claim |
| Linear/packed serialized tree processing >20× vs unpack-repack | Linear Haskell §5.1.3 | Measured, 2017 prototype |

No independent, recent cross-language benchmark was read for this page; claims like "GHC is within a small factor of C" circulate widely but are not cited here.

## What to take (options)

- **A typed core re-checked after each pass** (System FC + Core Lint), with optimisation done on the typed form.
- **An explicit operational IR for the evaluation strategy** (STG) shared by native and JavaScript backends: the JS backend branches off before the machine-specific steps.
- **Green threads with allocation-point preemption and an I/O manager**: millions of cheap threads, blocking-style code.
- **Async FFI to JS as a thunk that suspends one green thread** (wasm JSFFI): JavaScript promises become direct-style Haskell without blocking the runtime.
- **Bytecode for compile-time evaluation** (`-fprefer-byte-code`, 10.0's `-bytecodelib`) to keep staging cheap.

## What to leave (options)

- **A single-target compiler** where every web target needs a separately built toolchain.
- **Running the native GC inside wasm linear memory** when targeting browsers, which makes cross-heap cycles uncollectable; WasmGC is the alternative GHC has not taken.
- **Performance that depends on the optimiser proving strictness and specialising dictionaries** without a way to state the expected result in source.
- **Untyped FFI boundaries** to JavaScript (`type_error :: Bool -> Bool` returning `5` compiles).

## Questions it raises

- For a language targeting LLVM and JavaScript, should the JS backend branch off at an STG-like level (GHC JS), or compile through wasm with its own runtime (GHC wasm)? GHC maintains both and neither is production-ready after three years.
- Can a strict language get GHC's green-thread ergonomics without a moving GC (stack chunks that grow and are scanned)?

## Sources

All read 2026-12-20.

- GHC 9.14.2 User's Guide: `codegens` (§5.10, all backends), `using-concurrent` (§5.4–5.5), `runtime_control` (scheduling, stack options), `exts/ffi` (§6.17, full), `wasm` (§15, full), `javascript` (§14, full). Dump flag names (`-ddump-simpl`, `-ddump-stg-final`, `-ddump-cmm`) are from general knowledge.
- Release notes 9.6.1 (JS and wasm backends merged, `-fprefer-byte-code`), 9.8.1 (polymorphic specialisation disabled), 9.10.1 (JS + Emscripten C, wasm JSFFI), 9.12.1 (RISC-V NCG, object determinism), 9.14.1 (wasm GHCi/TH, LoongArch, SIMD), 9.14.2 (JS and wasm fixes); GHC 10.0.1-alpha1 and rc1 announcements (poll I/O manager, bytecode libraries, LLVM 23, AArch64 SIMD).
- Bernardy et al., "Linear Haskell" (POPL 2018) §5.1.3.
- Search results on the JS backend's Template Haskell status (IOG engineering blog tag page, GHC issue #21078, a GSoC 2025 discussion): none confirmed a shipping version, so the question is left open above.
- Not read: the STG machine paper (1992) and GHC commentary pages on the code generator (GitLab wiki blocked by a bot check); descriptions of STG and Core above are from general knowledge.
