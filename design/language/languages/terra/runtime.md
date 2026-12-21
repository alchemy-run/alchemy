# Terra: runtime, compilation and targets

Terra compiles inside a running Lua program: a preprocessor turns Terra text into calls that build ASTs, specialization and type checking run in Lua (`src/terralib.lua`, about 4,900 lines), and C++ glue emits LLVM IR, optimizes it at the equivalent of `-O3`, and either JIT-compiles it with LLVM's MCJIT or writes an object file, assembly, bitcode, a shared library or an executable. C headers are imported by embedding Clang. LLVM 11–22 are supported in the current release (22 recommended), and the same code can target NVIDIA, AMD and (experimentally) SPIR-V GPUs. Memory is manual ([memory](memory.md)). Back to [overview](overview.md).

Snippets are **(real)** when copied from the Terra repository or papers and **(sketch)** otherwise.

---

## 1. Pipeline

```
 .t file ──(Terra lexer/parser: preprocess)──▶ Lua chunk with AST constructors
   │
   ▼  Lua evaluates the chunk (LuaJIT)
 terra / quote / struct expression
   │  specialize: evaluate escapes, types, names in the Lua environment     (eager)
   │  type-check: casts, overloads, macros, exotype properties               (eager since 2016)
   │  semantic check: scopes, labels, defer/goto, globals used                (eager)
   ▼
 typed AST (ASDL) held by a Lua object
   │  readytocompile: all callees defined, all types complete                (lazy)
   ▼  tcompiler.cpp: emit LLVM IR (C calling convention per target)         (lazy)
 LLVM module ──optimize (-O3, optional fast-math)──▶ MCJIT machine code   or   saveobj → .o .s .bc .ll .so exe
```

The PLDI 2013 implementation section describes the front: "This process is implemented as a preprocessor that parses the combined Lua-Terra text. … It then replaces the Terra function text with a call to specialize the Terra function in the local environment. This constructor takes as arguments the parsed AST, as well as a Lua closure that captures the local lexical environment." Lua itself is unmodified: "This design allows us to implement Terra without having to modify the LuaJIT implementation."

The 2016 release moved the compiler's internal representation to ASDL ("will make it easier to write backends in addition to LLVM that consume the AST"); no non-LLVM backend exists. The typed tree's node kinds after checking (`var`, `literal`, `index`, `apply`, `letin`, `operator`, `block`, `assignment`, `gotostat`, `fornum`, `ifstat`, `switchstat`, `defer`, `select`, `globalvalueref`, `constant`, atomics, `inlineasm`, `cast`, `structcast`, `constructor`, `returnstat`, …) are listed in `src/terralib.lua`.

## 2. Compilation is lazy, explicit or saved

| Trigger | What it does |
| --- | --- |
| Calling a Terra function from Lua | Compiles the function and everything it references, then calls through a LuaJIT FFI pointer |
| `f:compile()` | Compile without calling |
| `f:getpointer()` | Compile; return a LuaJIT function pointer |
| `f:setinlined(b)`, `f:setoptimized(b)`, `f:setcallingconv(s)` | Per-function LLVM attributes (always/never inline, `-O0`, any LLVM calling convention) |
| `terralib.saveobj(file, [kind], {name = f, ...}, [linkargs], [target], [optimize])` | Write `"object"`, `"asm"`, `"bitcode"`, `"llvmir"`, `"executable"` or a shared library; only the named functions are exported, everything they use is included |

```lua
terralib.saveobj("a.o", {main=main}, nil, nil, false) -- Disable optimizations.
terralib.saveobj("a.o", {main=main}, nil, nil, {fastmath=true}) -- Enable all fast-math optimizations.
terralib.saveobj("a.o", {main=main}, nil, nil, {fastmath={"contract", "nnan"}}) -- Enable contract and nnan.
```

**(real, `docs/api.md`)** Saved code needs no Lua: "if your final program doesn't need Lua, you can save Terra code into a .o file or executable" (`docs/index.md`). The 2013 paper listed "a module system that will allow some code to be generated ahead-of-time, while still allowing JIT compilation of code at runtime" as future work; the TODO still lists "how to save results for later (both Lua state and Terra JIT state)" under design problems. There is no incremental or cached compilation of Terra code across runs.

### The JIT

The JIT is LLVM MCJIT, built per compilation unit with a `SectionMemoryManager` (`src/tcompiler.cpp`). MCJIT "can't free individual functions, so we need to leak the generated code" (comment in the same file). Recent maintenance (August 2026) restored the manual inliner for JIT mode on LLVM 17+, the JIT event listener and native backtraces.

## 3. Evaluation strategy

Terra is strict, imperative and C-like: left-to-right is not promised ("order of evaluation … is undefined", `_terraforcpp.txt`), `and`/`or` short-circuit on `bool` only, and `terralib.select` evaluates both arms. Lua is strict too. The two-phase evaluation (Lua builds, Terra runs) is the subject of [metaprogramming §3](metaprogramming.md#3-the-phase-rule-precisely).

## 4. Targets

| Target | How | Status |
| --- | --- | --- |
| Native Linux x86-64, AArch64, PPC64le; macOS x86-64, AArch64; FreeBSD x86-64; Windows x86-64 | Host JIT or `saveobj` | Supported; binary releases. PPC64le uses Moonjit, "currently unsupported" upstream (1.0.4 notes) |
| Cross-compilation | `terralib.newtarget { Triple = …, CPU = …, Features = …, FloatABIHard = … }` | Since 2015 |
| NVIDIA GPUs | `terralib.cudacompile`, `nvptx64-nvidia-cuda` target | Supported with CUDA; optimizations restored on LLVM 17+ in 1.2.2 |
| AMD GPUs | LLVM 13+ with matching ROCm (6.x ↔ LLVM 18, 7.0–7.1 ↔ 20, 7.2 ↔ 22) | Supported |
| Intel GPUs (SPIR-V) | LLVM SPIR-V target, best with the external translator | Experimental since 1.2.0 |
| WebAssembly | Wasm calling-convention code exists in `tcompiler.cpp`; "Fixes for WASM calling convention" in 1.1.0 | Undocumented (unverified as a working path) |
| JavaScript | — | None |

Host detection "discovers ALL of the features of the host CPU (similar to `-march=native`)" since 1.2.1, so JIT code uses the machine's vector extensions; saved code for distribution needs an explicit target.

A small multi-target example (CUDA) appears in the SNAPL paper: "A built-in function `terralib.cudacompile` takes Terra code and produces CUDA kernels."

## 5. FFI and interop

### C, by embedding Clang

`terralib.includec("stdio.h")` runs Clang on the header and returns a Lua table of Terra functions and types. **(real, `docs/getting-started.md`)**

```lua
local c = terralib.includec("stdio.h")
for k,v in pairs(c) do
    print(k)
end
--output:
fseek
gets
printf
puts
FILE
...
```

"Since both clang (our C frontend) and Terra target the LLVM intermediate representation, there is no additional overhead in calling a C function. Terra can even inline across these calls if the source of the C function is available." Functions, types, enums and numeric macros import; "we currently do not support importing global variables or constants." `terralib.linklibrary` loads shared libraries for the JIT; `terralib.linkllvm` links LLVM bitcode for inlining. The C calling convention is implemented per target in Terra's own code; 1.2.1 fixed x86-64 aggregate/scalar interleaving and macOS AArch64 large-aggregate bugs, and a conformance fuzz test (`cconv_fuzz.t`) compares against Clang. An open issue (#738, August 2026) proposes investigating LLVM's ABI lowering library to stop maintaining this by hand.

### Lua, through LuaJIT's FFI

Values cross by LuaJIT's conversion rules: numbers to `double`/`int`, tables to structs and arrays, Lua functions to function pointers via `terralib.cast`, and Terra aggregates back as `cdata` that Lua reads field by field. The SNAPL paper's rule for the direction Lua→Terra is "eye of the needle": Terra code does not hold Lua objects; "Terra code can manually extract primitive data values from the Lua state using Lua API functions, or it can call back into Lua code directly."

### Embedding Terra in C

The Terra library extends Lua's C API (`terra_init`, `terra_loadfile`, `terra_dofile`), so a C or C++ program can host the whole generator; Regent and Legion use Terra this way.

## 6. Serialization of values and closures

| Thing | Serializable? |
| --- | --- |
| Compiled Terra functions | Yes, as object code (`saveobj`), with all referenced functions and globals |
| Terra quotes, types, functions as values | No documented format; "there is no binary format for combined Lua-Terra code, so the input must be text" (`terra_load` docs) |
| Lua state of the generator | No ("how to save results for later (both Lua state and Terra JIT state)" is an open design problem in `TODO.txt`) |
| Closures | Not a language concept; staged closures are just functions with constants baked in |
| Pointers into the generator's heap | Baked as integer addresses even in saved code ([metaprogramming §12](metaprogramming.md#12-cross-stage-values-that-do-not-travel)) |

## 7. Performance evidence

See [memory §16](memory.md#16-performance-evidence) for the table. Summary: in 2013–2014, on one machine, generated Terra matched or exceeded hand-written C/C++ where staging enabled specialization (DGEMM within 20% of ATLAS, Orion up to 3.4× hand-written C, serializer 11× Kryo, assembler 3–20× Chrome's), and the front page claims benchmark-game programs "within 5%" of Clang-compiled C. Compile time is the counterweight: each function goes through LLVM at `-O3`, and PLDI 2013 notes LLVM compilation "takes longer than JIT compilation" of Lua; no compile-time numbers are published. `f:printstats()` reports per-function compile and JIT times.

## 8. Memory

Manual: `malloc`/`free`, `defer`, no GC in Terra code, Lua's GC for meta-level objects and `terralib.new` values, leaked JIT code. Full treatment in [memory](memory.md).

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Compile inside the generator process with LLVM | Generate, run, measure, regenerate (auto-tuning); runtime specialization | LLVM in every process; compile latency; leaked JIT code with MCJIT |
| Export compiled code with no meta runtime | Deployable artifacts with C ABI | Cross-stage values must be pure data |
| Clang as the C importer | Real headers, inlining across languages | A Clang per build; ABI bugs to chase per platform |
| One IR (ASDL) for compiler and users | DSL authors reuse the tooling | Not a stable public format |
| Multiple GPU targets from one object language | Same generator for CPU and GPU | Vendor/LLVM version matrix |

## Sources

All read 2026-12-20: Terra repository at commit 97e1791, `README.md` (platforms, LLVM table, AMD/ROCm table, build), `CHANGES.md` (in full), `docs/api.md` (compilation API, targets, includec, linkllvm, embedding), `docs/getting-started.md`, `docs/index.md`, `TODO.txt`, `src/terralib.lua` (AST, `saveobj`, `readytocompile`), `src/tcompiler.cpp` (MCJIT, Wasm calling convention, constants); PLDI 2013 §5 (implementation), SNAPL 2015 §3; GitHub issues #703 (LLVM deprecation) and #738 (ABI library) via the GitHub API. Not verified: Wasm output works; actual compile times.
