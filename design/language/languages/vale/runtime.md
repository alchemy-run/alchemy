# Vale: runtime, compilation and interop

Back to [overview](overview.md).

Vale compiles ahead of time to native code through LLVM. The compiler is three programs: a Scala **Frontend** (packaged as `Frontend.jar`, so building Vale needs a JDK) that parses, type-checks and monomorphizes and writes a "Final AST" (`.vast`); a C++ **Backend** ("Midas") that turns the Final AST into LLVM IR and an object file, with one module per memory strategy; and a **Coordinator** (`valec`), written in Vale itself, that runs the two and then `clang` to link. Evaluation is strict and imperative. FFI is to C through `extern`/`exported` with generated headers. There is no JavaScript target, no serialization of values or closures, and no benchmark against other languages. Valen rewrote the frontend in Rust, kept a trimmed C++ backend, and links into a patched `rustc` so Valen and Rust code share generics ([§6](#6-valen-pipeline)). Memory is covered in [memory.md](memory.md).

## 1. Pipeline

```text
.vale ─► Frontend (Scala, Frontend.jar)
           PreParsing → Parsing → PostParsing → HigherTyping → Typing → Simplifying (→ Instantiating)
         ─► build.vast (Final AST, printed by the internal "Von" library)
         ─► Backend "Midas" (C++, LLVM C API) — region module chosen by --region_override
         ─► .o ─► clang (links builtins C, native/*.c) ─► executable
```

| Stage | What it does (compiler-overview.md) |
| --- | --- |
| PostParsingPass | "notes what variables are later modified or used from closures" |
| HigherTypingPass | Decides whether each generic parameter is a value, reference, integer or boolean |
| TypingPass | "the largest pass. It does everything the other passes don't" |
| SimplifyingPass / InstantiatingPass | Lowers and monomorphizes; the 2023 region borrow checker "was actually fused with its instantiator/monomorphizer" |
| TestVM | An interpreter for the Final AST, used to isolate frontend from backend bugs; it ignores regions and implements constraint-reference semantics |

The documented direction was a query-based frontend for IDE support and, later, self-hosting (architectural-direction.md). Neither happened.

## 2. Targets

| Target | Status |
| --- | --- |
| Native (x86-64, ARM64; Mac, Ubuntu, Windows binaries for 0.2) | Implemented |
| WebAssembly (`--wasm`, triple `wasm32-unknown-unknown-wasm`) | Flag exists, help text commented out; no documented use |
| JavaScript | A 2020 `ValeJS` repository contains only a README |
| JVM/CLR backend | Roadmap "Possibilities", never started |
| C (as a header-generating host) | `exported` functions and structs produce `<output_dir>/include/<module>/*.h` |

## 3. Evaluation and calling convention

Strict, call-by-value for owned values (a move), by fat pointer for references. Small immutable structs (32 bytes or less) are copied; larger immutables are reference-counted. Optimisation level defaults to `O2i` (`valeopts.h`). The regions prototype required compiling a function twice when it takes a read-only region (once assuming immutable, once not).

## 4. FFI

**(real, guide Externs)**

```vale
exported func main() {
  i = readInt();
  println("User entered: " + i);
}
extern func readInt() int;
```

```c
#include "mvtest/readInt.h"
extern ValeInt mvtest_readInt() {
  int64_t x = 0;
  scanf("%ld", &x);
  return x;
}
```

| Vale → C | Representation |
| --- | --- |
| `int` / `i64` / `bool` | `ValeInt` (`int32_t`) / `int64_t` / `int8_t` |
| `str` | `ValeStr*` with `length` and null-terminated `chars` |
| `imm` struct, `#[]int` array | A deep copy; "The C code must remember to free() this copy" |
| Mutable struct `&Ship` | Opaque handle `mvtest_ShipRef` (a 32-byte "universal reference"); C calls `exported` Vale functions to read it |

Any `.c` file in a module's `native/` directory is compiled automatically. Fearless FFI (scrambled handles, a separate C stack via `--enable_side_calling`, planned sandboxing) is in [memory.md §12](memory.md#12-escape-hatches). The 2024 "most cursed exploration" let C import generic Rust items by running `rustdoc` and a "scouting program" that prints sizes:

**(real, golden-spike-reviving-vale-valen, quoting the 2024 prototype)**

```c
#pragma rsuse VecInt = std::vec::Vec<u64>
#pragma rsfn VecInt_with_capacity = VecInt::with_capacity
#pragma rsfn VecInt_capacity = VecInt::capacity
#pragma rsfn VecInt_drop = VecInt::drop
#include "rust_deps/rust_deps.h"
```

## 5. Serialization

None for user values or closures. The compiler's internal Final AST is serialized by a small internal library, Von, which has JSON and Von syntaxes (`VonPrinter.scala`; which one `.vast` uses was not checked). Perfect replayability serializes FFI inputs to a recording file ([effects.md §6](effects.md#6-perfect-replayability-prototype)).

## 6. Valen pipeline

Valen's compiler is a Rust crate (`frontend_rust`, about 129,000 lines) that links Vale's C++ backend as a native library; Vale's `hgm`, `safe`, `resilientv3` region modules are absent, consistent with "generational references are temporarily disabled". With the `rust_interop` feature it runs `rustc_driver::run_compiler` in-process with callbacks:

```text
valen source ─► parse imports `import rust.foo.Bar` ─► generate lib.rs with `use foo::Bar`
            ─► rustc loads crates ─► Valen typing asks rustc about Rust items
            ─► empty Rust MIR stubs for exported Valen functions
            ─► rustc monomorphizer hits a stub: Valen monomorphizes it and returns the Rust functions it needs ("the dance")
            ─► rustc about to lower a stub: Valen's LLVM backend emits it instead
```

The last two hooks need two small patches to `rustc` ("~100 lines ... definitely not upstreamable", one "assumes rustc is using LLVM"). Valen could not lower to MIR because "MIR's mutable references are unique, which means it can't do our Group Borrowing memory safety approach", and MIR cannot carry LLVM alias scopes. The README's build instructions require cloning `valen-lang/rust`, branch `per-instance-mir`, building it, and linking a `rustc-for-valen` toolchain. **(real, README)**

```valen
import chrono.TimeDelta;

exported func main() i64 {
  d = TimeDelta.seconds(42i64);
  return d.num_seconds();
}
```

## 7. Performance evidence

All published numbers compare Vale with itself (unsafe vs RC vs generational references vs regions) on one or two small programs; see [memory.md §16](memory.md#16-performance-evidence). Compile-time work: caching hash calculations sped the compiler "up by 10-11x" (January 2022), another commit 4.2% (April 2022) (roadmap). The author's post on generics argues that type-erased generics in development builds could speed compilation and enable hot reloading; this was not built.

## Sources

All fetched 2026-12-20.

- Vale compiler (`github.com/ValeLang/Vale`): `compiler-overview.md`, `architectural-direction.md`, `build-compiler.md`, `Coordinator/src/{build,midas}.vale`, `Backend/src/{valeopts.h,valeopts.cpp,vale.cpp}`, `Frontend/Von`.
- vale.dev guide Introduction, Externs, Modules; roadmap.
- verdagon.dev: [golden-spike-reviving-vale-valen](https://verdagon.dev/blog/golden-spike-reviving-vale-valen), [exploring-seamless-rust-interop-part-1](https://verdagon.dev/blog/exploring-seamless-rust-interop-part-1) and [part-2](https://verdagon.dev/blog/exploring-seamless-rust-interop-part-2) (2024 C/Rust prototype, skimmed), [generics-compile-times](https://verdagon.dev/blog/generics-compile-times), [fearless-ffi](https://verdagon.dev/blog/fearless-ffi).
- `github.com/ValeLang/ValeJS` (README only); GitHub releases API (v0.2.0 assets for Mac, Ubuntu, Windows).
- Valen (`github.com/valen-lang/Valen`): `README.md`, `Cargo.toml`, `Backend/src/region/`.
