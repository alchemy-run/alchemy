# OxCaml: runtime and compilation

Back to [overview](overview.md). OCaml compiles source through typed trees to an untyped functional IR (**Lambda**), then either to **bytecode** for a portable interpreter or through native optimisers and code generators to x86-64/ARM64 machine code; `js_of_ocaml` and `wasm_of_ocaml` then compile *bytecode* to JavaScript and WasmGC, which makes OCaml the most mature precedent in this set for "one language, native plus JavaScript". OxCaml replaces the native middle and back end with **Flambda 2** (an optimiser over a CPS-style IR) and a **Cfg** backend, adds static evaluation for layout polymorphism ("slambda"), has an experimental **LLVM backend** (`-llvm-backend`), and keeps upstream's runtime with its own patches (reserved header bits, local stacks, preemption). Values cross the C FFI as tagged words, and OxCaml adds an ABI for unboxed types. Closures can be serialised only to the same binary.

## Pipeline

```
source ─ppx→ Parsetree ─typecheck (types, modes, kinds)→ Typedtree
       ─translcore→ Lambda ─┬─ bytecomp → bytecode (.cmo) ─┬─ ocamlrun (C interpreter)
                            │                               ├─ js_of_ocaml → JavaScript
                            │                               └─ wasm_of_ocaml → WasmGC
                            └─ Flambda 2 (OxCaml) → Cmm → Cfg → x86-64 / ARM64 asm
                                                          └─ -llvm-backend → LLVM IR → custom clang  (experimental)
```

| Stage | Upstream OCaml 5 | OxCaml |
| --- | --- | --- |
| Parsing | Parsetree; ppx rewrite here | Same, plus mode/kind/quote syntax |
| Typing | Types | Types + modes + kinds (layouts) + quotations; uniqueness analysis as a separate pass over the typed tree |
| Lambda | Untyped, layouts mostly erased | Carries layouts (unboxed values need them), static evaluation `slambda` for `let poly_` (Alpha) |
| Middle end | Closure conversion; optional Flambda 1 | **Flambda 2**: "the home of the Flambda 2 optimiser and the Cfg backend" (README); `-O2`/`-O3` add "continuation lifting and specialisation" (ox9 notes) |
| Back end | Mach → Linear → asm | Cfg IR; `[@zero_alloc]` checked here, after optimisation; LLVM backend reads Cfg (`backend/llvm/llvmize.mli: val cfg : Cfg_with_layout.t -> unit`) |
| Runtime | C, OCaml 5 multicore | OCaml 5.4 base "plus some patches from later upstream revisions, mainly in the runtime" |

The LLVM backend: `-llvm-backend` is described in `driver/main_args.ml` as "Enable LLVM backend (experimental)"; its tests "require a custom LLVM/Clang build with OxCaml support" (`OXCAML_CLANG`). No documentation page, performance data, or maturity label beyond "experimental" was found.

Evaluation is strict, left-to-right order unspecified for function arguments (right-to-left in practice on native), with guaranteed tail calls on native (OxCaml regions make some tail calls rejected when local values are involved, [memory.md](memory.md#17-what-it-costs-the-programmer)).

## Targets

| Target | Status | Notes |
| --- | --- | --- |
| x86-64 Linux, ARM64 Linux, ARM64 macOS | Supported (README); "x86 macOS may still work" | glibc only; no Windows ("use WSL 2"); SIMD x86 only |
| Bytecode | Supported | The only 32-bit target; no stack allocation there |
| JavaScript (`js_of_ocaml`, OxCaml-patched) | In the OxCaml opam repository | Effects need `Effect.Safe` token for correctness on the OxCaml branch |
| WasmGC (`wasm_of_ocaml`, OxCaml-patched) | In the OxCaml opam repository | Effects via JSPI by default |
| LLVM | Experimental flag, custom clang | Not distributed |

## JavaScript and Wasm

`js_of_ocaml` compiles OCaml **bytecode** (`.cmo`/`.bc`) to JavaScript; `wasm_of_ocaml` compiles bytecode to Wasm using the GC, tail-call and exception-handling extensions ("works with Chrome 119, Node.js 22, Firefox 122, and Safari 18.2"). Data representation in JS **(real, js_of_ocaml `README.md`)**:

| OCaml | JavaScript |
| ------------- | ------------- |
| int   | number (32bit int)  |
| int64 | Object (MlInt64) |
| float | number |
| string | string or object (MlBytes) |
| "block" | array with tag as first element (e.g. `C(1,2) => [tag,1,2]`) |

So `int` is 32-bit in JS but 63-bit native: integer overflow behaviour differs between targets, and "marshalling, polymorphic comparison, and hashing functions can yield results different from usual". OxCaml's kinds account for this: `immediate64` "is only guaranteed to not be a pointer on 64-bit platforms, but not on other platforms (like JavaScript)".

### Effects on the JS targets

**(real, js_of_ocaml `manual/effects.mld`, 2026-12-19)**

> Js_of_ocaml supports effect handlers with the [--effects=cps] flag. This is based on partially transforming the program to continuation-passing style… The transformation uses an analysis to detect parts of the code that cannot involve effects and keeps them in direct style. The analysis is especially effective on monomorphic code but less effective when higher-order functions are heavily used.

| Mode | Target | How | Cost |
| --- | --- | --- | --- |
| `--effects=cps` | JS, Wasm | Selective CPS | "slower, larger, and less readable" |
| `--effects=double-translation` | JS, Wasm | Direct and CPS copy of each function; choose at run time | Code size; avoids slowdowns in effect-free code |
| `--effects=jspi` (Wasm default) | Wasm | JavaScript-Promise Integration suspends Wasm stacks | Needs Chrome 137 / Node 25; "Performing effects is slower than with `--effects=cps`"; no handlers inside JS callbacks |
| `--effects=native` | Wasm | Wasm Stack Switching (typed continuations, "WasmFX") | "best performance"; behind a flag in Chrome 148 |

"As with C frames in the native OCaml runtime, an effect cannot be performed across a JavaScript frame." OxCaml's `Handler.t @ local` token exists partly so the compiler knows where effects can happen ("necessary to ensure that effect handlers are compiled correctly on the OxCaml branch of the Js_of_ocaml compiler", `stdlib/effect.mli`); the ox9 notes describe JS effects as "a regional CPS transform until wasm stack switching is widely adopted".

**Melange** compiles from Lambda to readable JS ES modules with npm integration; it is a separate compiler release per OCaml version (melange 7.0.1-51 targets OCaml 5.1) and its v2 docs say effects are disabled. It does not support OxCaml extensions (not mentioned anywhere read).

What a designer can learn: OCaml reached JS by compiling a *stable low-level IR* (bytecode) instead of the typed AST, so every language feature crosses for free, at the cost of JS that is not idiomatic and effects that need whole-program CPS analysis or engine support.

## FFI

### C **[OCaml 5]**

`external` declarations bind C functions; the C side uses the `CAMLparam`/`CAMLreturn` macros to register roots with the GC; attributes `[@unboxed]`, `[@untagged]`, `[@@noalloc]` avoid boxing and GC interaction. C code must not run OCaml effects across `caml_callback`.

### Unboxed ABI **[OxCaml · Stable]**

**(real, unboxed types C ABI page)**

| OCaml layout | Native: bind to C type | Bytecode: bind to `value` and treat as |
|--------------|------------------------|----------------------------------------|
| `float64` | `double` | `float` |
| `bits64` | `int64_t` | `int64` |
| `bits32` | `int32_t` | `int32` |
| `word` | `intnat` | `nativeint` |
| `void` | `void` as a return; omit as an argument | `unit` |

```ocaml
external add_floats : float# -> float# -> float# =
  "add_floats_bytecode" "add_floats_native"
```

Mixed blocks reorder fields; C code that reads them must assert a layout version (`Assert_mixed_block_layout_v7;`) so a representation change breaks the build instead of memory. OxCaml-specific C APIs: `caml_alloc_local`, `caml_region_begin`/`caml_region_end` around callbacks, donating C-laid-out blocks to the major heap, `[@@zero_alloc]` stubs (ox9 notes).

## Marshalling values and closures

`Marshal` **[OCaml 5]** serialises any value graph, preserving sharing and cycles. Functions need a flag **(real, OxCaml `stdlib/marshal.mli`)**:

> If [flags] contains [Marshal.Closures], functional values will be marshaled as a the position in the code of the program together with the values corresponding to the free variables captured in the closure. In this case, the output of marshaling can only be read back in processes that run exactly the same program, with exactly the same compiled code. (This is checked at un-marshaling time, using an MD5 digest of the code transmitted along with the code position.)
>
> The exact definition of which free variables are captured in a closure is not specified and can vary between bytecode and native code (and according to optimization flags). In particular, a function value accessing a global reference may or may not include the reference in its closure.

| Property | Consequence for shipping closures between stages |
| --- | --- |
| Code pointer + MD5 of the code section | Only between identical binaries; not across native/bytecode/JS |
| Captured variables unspecified | Semantics of globals differ by optimisation level |
| `from_channel : in_channel -> 'a` | No type check: a corrupted or mismatched message is undefined behaviour |
| Mixed blocks (unboxed fields) | "marshaling" is among the operations that "raise an exception at runtime" |
| Custom blocks | Need registered serialisers |

`Marshal` itself is `@@ portable` in OxCaml and takes channels `@ local`. The safer serialisers (`bin_prot`, sexp) are ppx-derived per type and cannot carry functions. OxCaml's quotations are the alternative for shipping code: `<[ … ]> expr` values print as source with fully qualified names ([metaprogramming.md](metaprogramming.md#4-runtime-metaprogramming-quotes-and-splices)); whether they can be marshalled was not checked.

## Memory

Tracing GC plus OxCaml stack allocation, layouts and `[@zero_alloc]`: see [memory.md](memory.md).

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| OCaml 5 multicore GC: serial programs 3.5% slower than OCaml 4 on average (ParMinor design) | ICFP 2020 | Pre-5.0 prototype |
| Effect handlers: mean 1% overhead when unused | PLDI 2021 | Pre-5.0 prototype |
| Memory model: "no overhead on x86, ~0.6% on ARM" | PLDI 2018 | Older runtime |
| Frametables "about 40% smaller"; better x86-64 code via cmov and address folding | ox9 notes (2026-11) | Changelog summary, no benchmarks |
| Locals: −93% allocation in `ocamldep`, ~9% faster with background heap work | ICFP 2024 | One program |
| SPMD DSL JIT via quotes: within 1.4× of C AVX2 | Jane Street blog 2026-11 | Preliminary |
| Parallel quicksort 3× and blur 5.6× on 8 domains | OxCaml tutorial 2 | Doc examples |
| Jane Street runs OxCaml as its production compiler ("It is both Jane Street's production compiler, as well as a laboratory") | oxcaml.org | Adoption, not speed |

No independent benchmarks of OxCaml vs upstream OCaml or vs Rust were found.

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| JS backend from a low-level IR (bytecode) | Full language coverage on JS | Non-idiomatic output; 32-bit ints; effects need CPS or engine support |
| Separate readable-JS compiler (Melange) | npm-friendly output | Lags language features (no effects) |
| Selective / double-translation CPS for effects | Direct-style code stays fast | Analysis weak on higher-order code; code size |
| WasmGC with JSPI or stack switching | No CPS; the GC is the engine's | Engine support still behind flags for typed continuations |
| Representation-aware C ABI with versioned layout asserts | Safe evolution of struct layout | Versioning discipline |
| Closures marshalled as code position + digest | Cheap, works for same-binary RPC | Not portable across targets; unspecified captures |
| An optimiser before a pluggable LLVM backend (OxCaml's Cfg → LLVM) | Reuse LLVM codegen while keeping GC-aware IR | GC stack maps and calling conventions need a custom LLVM |

## Sources

- OxCaml `README.md`, `driver/main_args.ml` (`-llvm-backend`), `backend/llvm/llvmize.mli`, `oxcaml/tests/backend/llvmize/CLAUDE.md`, `stdlib/marshal.mli`, `stdlib/effect.mli` at `87bed6c` (2026-12-19).
- [OxCaml get-oxcaml](https://oxcaml.org/get-oxcaml/) (platforms, switch name); [oxcaml.org](https://oxcaml.org/) (production compiler statement).
- OxCaml docs: unboxed types intro and [C ABI](https://oxcaml.org/documentation/unboxed-types/c-abi/); kinds syntax (`immediate64`, 32-bit).
- js_of_ocaml repository ([ocsigen/js_of_ocaml](https://github.com/ocsigen/js_of_ocaml), 2026-12-19): `README.md`, `README_wasm_of_ocaml.md`, `manual/effects.mld`.
- Melange status from search results ([ocaml.org JavaScript target page](https://ocaml.org/tools/javascript-target), Melange v2 docs).
- Papers as in [memory.md](memory.md#sources); [ox9 notes](https://anil.recoil.org/notes/oxcaml-ox9-improvements).
