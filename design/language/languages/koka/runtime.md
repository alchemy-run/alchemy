# Koka: runtime

The Koka compiler is written in Haskell. It type-checks a module, lowers it to a typed **Core** language (an explicitly typed λ-calculus in which effects are part of every function type), optimises Core with inlining, specialisation and tail-recursion-modulo-cons, translates effect handlers away by an evidence-passing monadic translation, and then hands the same Core to one of three backends. The C backend inserts Perceus reference counting and emits C11 that links with a small runtime library (`kklib`) and the mimalloc allocator; WebAssembly is produced by compiling that C with Emscripten; the JavaScript backend emits ES modules and relies on the JS garbage collector. There is no virtual machine, no tracing GC, and no runtime system beyond `kklib`. Back to [overview](overview.md). Effects are on [effects](effects.md), memory on [memory](memory.md).

Repository read at `d370c01` (2026-12-19, 3.3.0-dev); latest release v3.2.9. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## Compilation pipeline

The passes in order, as called from `src/Compile/Optimize.hs`, `CodeGen.hs` and `Backend/C/FromCore.hs`. **(sketch: diagram drawn from the source)**

```
.kk source
  │ lexer + layout rule (braces/semicolons inserted on the token stream; Flex/Bison grammar is "the specification")
  ▼
Syntax ──kind inference, type + effect inference, implicit and overload resolution──▶ typed program
  │                                                                     └── `fip`/`fbip` check runs here (warnings)
  ▼
Core (System F + effect rows; explicit type abstraction/application; match; @open coercions)
  │ coreOptimize (src/Compile/Optimize.hs), shared by all backends:
  │   unroll → inline (2× local) → simplify → specialise higher-order functions → lift local recursive
  │   functions → simplify → TRMC (ctailOptimize) → monadic translation + openResolve → simplify
  │   → monadic lifting (fast paths) → inline primitives (yield-bind…) → simplify
  │ coreLowerUnsafe: remove remaining open calls and identity externals
  ▼
backend
  ├─ C:  box/unbox → Perceus (parcCore) → reuse (parcReuseCore) → reuse specialisation → C11 text
  │      → clang/gcc/msvc → link with kklib + mimalloc (+ libuv for std/async)
  │      └─ wasm targets: same C, compiled by Emscripten (emcc), run with wasmtime/node/browser
  ├─ JS: Core → ES modules (.mjs); no reference counting
  └─ C#: Core → .cs (vestigial)
```

Module interfaces (`.kki`) carry Core for inline and specialisable definitions, so `map` applied to a known lambda in another module is specialised across modules (v2.1.9, Steven Fontanella). The build is concurrent since v3.1.0 (`-j`, default 16 jobs).

### Core

The Core printed by `--showcore`/`--showfcore` is typed, with explicit type variables and effects. **(real, expected output `test/parc/parc1.kk.out`)**

```koka
fun test(x) { x }
```

```koka
pub fun test : forall<a> (x : a) -> a
 = fn(x: 14){
 x;
 };
```

After the C backend's Perceus pass the same printer shows the inserted operations (`@dup`, `@drop`, `@is-unique`, `@free`, `@dec-ref`, `@drop-reuse`, `@alloc-at`); a full example is on [memory](memory.md#real-compiler-output).

### Specialisation turns higher-order code into loops

The book's red-black tree count is a generic `fold` with a lambda; after specialisation and Perceus it becomes a tight loop. **(real, book "Specialization")**

```koka
fun fold(t : tree<k,a>, acc : b, f : (k, a, b) -> b) : b
  match t
    Node(_,l,k,v,r) -> r.fold( f(k,v,l.fold(acc,f)), f)
    Leaf            -> acc

val count = t.fold(0, fn(k,v,acc) if v then acc+1 else acc)
```

```koka
// "internal core code" after specialisation and Perceus, as printed in the book
fun spec-fold(t : tree<k,bool>, acc : int) : int
  match t
    Node(_,l,k,v,r) ->
      if unique(t) then { drop(k); free(t) } else { dup(l); dup(r) } // perceus inserted
      val x = if v then 1 else 0
      spec-fold(r, spec-fold(l,acc) + x)
    Leaf ->
      drop(t)
      acc
```

The book then shows the ARM64 assembly: the unique test, a call to `_mi_free`, and integer addition on tagged small ints with a single overflow/bigint check ([memory](memory.md#generated-c-and-assembly)).

### Handlers become plain code

The monadic translation runs only on code whose effect row is open or contains a non-linear handled effect ([effects](effects.md#selective-monadic-translation)). In C, every function receives a `kk_context_t* _ctx` that holds the current evidence vector, the `yielding` flag and the partially built continuation; a function returns its value normally and the caller tests `yielding` after effectful calls (genev §2.11: "we always return results normally assuming Pure, and set a (thread-local) flag to indicate yielding"). The README lists the remaining cost: "in effectful code we generate many join-points … can we increase the sharing/reduce the extra code", and asks whether "C++ exceptions [can] implement 'zero-cost' `if yielding() ...` branches".

## Evaluation strategy

Strict, call-by-value, left to right. Laziness is explicit in three forms:

- **Braces suspend.** `{ e }` is `fn(){ e }`, so control functions are library functions: "an expression between _parenthesis_ is always evaluated before a function call, whereas an expression between _braces_ (ah, _suspenders_!) is suspended and may be never evaluated or more than once" (book "Minimal but General").
- **`delayed`/`lazy`.** `std/core/delayed` (`delay`, `force`) memoises a thunk; `unsafe.kk` recommends `delay` for global values with side effects.
- **Lazy constructors** (v3.1.3): `lazy type` declarations with `lazy` constructors whose body runs on first match and overwrites the cell ([memory](memory.md#8-cyclic-and-shared-data)). **(real, `samples/learn/lazycons.kk`)**

```koka
lazy type stream1<a>
  Nil1
  Cons1( head : a, tail : stream1<a> )
  lazy Append1( xs : stream1<a>, ys : stream1<a> ) ->
    match xs
      Nil1 -> ys
      Cons1(x,xx) -> Cons1(x, Append1(xx,ys))
```

## Targets

| `--target` | What it produces | Memory | Status (2026-12-20) |
| --- | --- | --- | --- |
| `c`, `c64` (default) | C11 + native executable via clang/gcc/msvc | Perceus RC + mimalloc | Main target; binaries for Windows x64/arm64, macOS x64/arm64, Linux x64/arm64 |
| `c32` | 32-bit C | Perceus | Supported platform constant |
| `c64c` | 64-bit C with compressed 4-byte object fields (`platform64c = Platform 8 8 4 8 -- compressed fields`; "compressed heap" in `test/readme.md`) | Perceus | Experimental; the parc tests exclude it. Separately, `kklib` has "support for 128-bit arm CHERI" pointers (v2.3.0 notes) |
| `wasm`, `wasm32`, `wasm64`, `wasmjs`, `wasmweb` | C compiled by Emscripten to `.wasm`, `.js` or `.html` | Perceus in linear memory | "initial wasm support" since v2.3.2; `--heap` reserves memory; `std/async` uses an Emscripten libuv wrapper on `wasmweb` |
| `js`, `jsnode`, `jsweb` | ES6 modules (`.mjs`) | Host GC; no RC, no reuse | Maintained; `int` maps to `BigInt` with small-int fast paths; tasks run sequentially |
| `cs` | C# source | Host GC | Code generator still present and selectable; stdlib lacks C# implementations for the handler runtime; appears unmaintained (not run) |

The JS and C backends receive the same optimised Core, including the evidence-passing translation (`enableMon` defaults to true for all targets). Differences on JS: no Perceus passes, no TRMC context paths (`optctailCtxPath` is forced off unless the target is C), and constructor contexts are updated in place after a runtime `@evv-is-affine` check.

There is no LLVM backend; C compilers provide the native code generator. Profiling hooks: `--fprofile` with gprof or LLVM instrumentation; `perf` works on the generated binaries (README "Profiling").

## Runtime library

`kklib` (C, Apache-2.0) provides object headers and reference counting, arbitrary-precision integers, strings, bytes, vectors, references, thread pools for `std/os/task`, OS bindings and the handler primitives (`yield_to`, `yield_extend`, evidence vectors). mimalloc is a git submodule; v3.2.9 upgraded it to v3.5.3. Each thread has a `kk_context_t` with its own evidence vector and yield state; the generated code passes it explicitly.

Static data (string literals, constant constructors) is created with a "stuck" count of `INT32_MIN` and never freed. Global `val` declarations are initialised by per-module `@init` functions generated in C.

## FFI and interop

`extern` declarations name one implementation per backend; `#1`, `#2` substitute arguments in inline templates. **(real, stdlib `std/core/types.kk`)**

```koka
pub inline extern set( ^ref : ref<h,a>, assigned : a) : write<h> ()
  c  "kk_ref_set_borrow"
  cs inline "#1.Set(#2)"
  js inline "((#1).value = #2)"

extern import
  c  file "inline/hnd"
  js file "inline/hnd.js"
```

Conditional imports (v3.2.9) pick a module per build configuration. **(real, stdlib `std/async/async.kk`)**

```koka
import async/api/evloop
  [host=libc|jsnode]    async/api/uv/evloop        // libuv for C or node for javascript
  [host=jsweb|wasmweb]  async/api/web/evloop       // javascript or wasm (emscripten) in a browser
```

C libraries come in through `extern import` with `library=` entries and optional `vcpkg`/`conan` integration (`--vcpkg`, `--conan`, `--autoinstall`). C code receives Koka values as `kk_box_t`/`kk_datatype_t` and must follow the dup/drop conventions of `kklib.h` (arguments owned unless the function is named `_borrow`). The Perceus paper sells this as a benefit: "The use of reference counting means no runtime system is needed and Koka programs can readily link with other C/C++ libraries." There is no binding generator, no TypeScript type import, and no way to call Koka from JS other than the generated module's exports.

## Serialization of values and closures

None. There is no generic serialisation, no derived codecs, and no reflection to build them ([metaprogramming](metaprogramming.md#7-runtime-type-and-code-reflection)). Closures are C structs with a function pointer and captured fields (JS: JS closures); nothing names them stably. The effects papers note one relevant capability: generalized evidence passing lifts the "scoped resumptions" restriction partly so that "code migration that resumes continuations on a different host" is expressible in principle (genev §2.12); no Koka library does this.

## Interactive use

`koka` with no files starts a REPL that compiles each expression to C and runs it (`:l`, `:r`, `:t`, `:set -O2`). `koka -e file.kk` compiles and runs. In VS Code, `main`, `test…` and `example…` functions get "run debug | optimized" code lenses. A browser playground in `web/playground` runs the Haskell compiler and language server compiled to WebAssembly with GHC's Wasm backend ([tooling](tooling.md#playground)).

## Performance evidence

| Topic | Headline | Source |
| --- | --- | --- |
| Allocation-heavy functional code | Close to or faster than C++ `std::map` on red-black trees; faster than OCaml, GHC, Swift, Java on the authors' suite | Perceus TR §4; frame-limited reuse TR §6 ([memory](memory.md#16-performance-evidence)) |
| Effect handlers | Tail-resumptive operations at virtual-call cost; competitive with multicore OCaml, 5× slower on non-tail-resumptive state | genev §5 ([effects](effects.md#14-performance-evidence)) |
| Imperative array code | "lags when using more imperative array algorithms" | README task list |
| Compiler optimisations | "Koka has few standard optimizations while both OCaml and Haskell are sophisticated compilers with decades of development" | genev §5 |

## Memory

Perceus reference counting with reuse, borrowing, `fip`/`fbip` checks and TRMC; full detail on [memory](memory.md).

## Ideas to take (options)

| Idea | Cost |
| --- | --- |
| One optimised Core shared by a native (C) and a GC'd (JS) backend, with RC inserted only by the native backend | Reuse is lost on JS; two runtimes to keep in sync (`hnd.c` and `hnd.js`) |
| Compile to C and let existing compilers (and Emscripten for Wasm) do code generation | No control over calling conventions or tail calls beyond what C compilers give; every effectful call tests a flag |
| Per-backend `extern` strings with inline templates; conditional imports by host | Each primitive written N times |
| Specialisation of higher-order functions before RC insertion, so closures disappear and RC operations fuse | Code size |
| Effects compiled without stack switching (portable to any target) | Join-point code growth; general `ctl` allocates per operation |

## Ideas to leave (options)

| Koka choice | Trade-off |
| --- | --- |
| No LLVM backend | C is portable, but optimisations that need IR access (custom calling conventions, precise tail calls) are out of reach |
| No serialisation or reflection | Every distributed or persisted value needs hand-written codecs |
| Vestigial C# backend left selectable | Users can pick a target that does not work |

## Questions it raises

1. **[§14 Compilation and interop](../../design.md#14-compilation-and-interop).** Koka's JS backend proves that an RC-designed Core can target a GC'd host unchanged. Is "same Core, RC only on native" acceptable when performance on JS matters (Workers, browsers), given reuse is lost there?
2. **[§8.2 Closure serialization](../../design.md#82-closure-serialization).** If closures are to ship between runtimes, would they carry the evidence vector they expect (handlers by tag), or be re-bound at the receiver like generalized evidence passing allows for resumptions?
3. **LLVM or C?** Koka's experience (ARM64 output close to hand-written loops for specialised code) suggests C is enough for allocation-heavy code; is there a feature (precise tail calls across modules, stack switching for one-shot effects) that would force LLVM?

## Sources

All read 2026-12-20.

- Koka repository `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2`: <https://github.com/koka-lang/koka>
  - `src/Compile/Optimize.hs` (pass order), `src/Compile/CodeGen.hs` (backend dispatch), `src/Compile/Options.hs` (targets, flags, defaults), `src/Common/Syntax.hs` (`targetPlatformIds`), `src/Backend/C/FromCore.hs`, `src/Backend/JavaScript/FromCore.hs`, `src/Backend/CSharp/FromCore.hs`, `src/Main/README.md`, `src/Main/playground/Main.hs`
  - `kklib/include/kklib.h`, `kklib/src/refcount.c`; `lib/std/core/types.kk`, `hnd.kk`, `inline/hnd.c`, `inline/hnd.js`, `inline/types-cctx.js`; `lib/std/async/async.kk`; `lib/std/os/task.kk`
  - `readme.md` (build, benchmarks, task list), `support/vscode/koka.language-koka/whatsnew.md`, book sources `doc/spec/why.kk.md`, `tour.kk.md`, `spec.kk.md`, `getstarted.kk.md`
  - `test/parc/*.kk.out` (Core output)
- GitHub release v3.2.9 notes (platforms): <https://github.com/koka-lang/koka/releases>
- Xie, Leijen, *Generalized Evidence Passing for Effect Handlers*, ICFP 2021: <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/08/genev-icfp21.pdf>
- Reinking, Xie, de Moura, Leijen, *Perceus*, MSR-TR-2020-42: <https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf>
- Leijen, *Type Directed Compilation of Row-Typed Algebraic Effects*, POPL 2017 (the old selective-CPS JS backend): <https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/algeff.pdf>
