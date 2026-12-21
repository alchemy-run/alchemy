# Blood: runtime

Memory model summary, backends and targets, the wasm module, runtime facts from the binaries, interop, the tools written in Blood, and benchmarks with the independent checks. Back to [overview](overview.md). The full memory model is on [memory](memory.md); ownership kinds on [type-system](type-system.md#ownership-kinds-and-parameter-modes).

Labels: **Real**, **Verified**, **Claimed**, **Inferred**, **Sketch**, **Unknown** ([overview](assessment.md#labels)).

**What was read for this page.** The compiler's `build`, `profile` and `test` usage text, every string naming LLVM, clang, wasm, x64, arm64, JIT, ELF, Mach-O, COFF, musl, LTO or PGO (~250), its target triples, environment knobs (`BLOOD_*`), and its hashed module names; the memory page's evidence (std runtime modules, IR templates, `bgrep` disassembly); the earlier pass over the site, the tap and issue #25.

---

## Memory model

### Claims

| Claim | Source | Label now |
| --- | --- | --- |
| No GC; slab/arena allocation | vendor + std source | Real: size-class slab allocator over `malloc`/`mmap` with per-thread caches; no collector in std or the runtime IR ([memory](memory.md#2-where-values-live)) |
| "str & Vec · zero RC · 24-byte str (23 inline) · pooled 32-byte Bytes" | `bgrep` page | Right for `str` and `Vec` (Real, `std/rt_str.blood`). Not "zero RC" in general: the compiler counts recursive-enum cells and `fn` environments, and `std.sync.Shared<T>` is a linear atomic-RC handle (Real/Verified, [memory](memory.md#the-model-as-best-we-can-reconstruct-it)) |
| "1 MiB initial slab" | `bawk` page | Real: arena segments and slab chunks are 1 MiB (`std/rt_arena.blood`, `rt_mem.blood`) |
| `Arena` is a service | README | Real: `pub service std.mem.Arena {}`; `provide { std.mem.Arena } { … }` is a lexical region |
| `region` is a keyword | old highlighter | Retired: "`region { .. }` becomes `provide { std.mem.Arena } { .. }`" (Real diagnostic) |

### How it avoids GC and a borrow checker (best reconstruction)

It does have a borrow checker, but no lifetime variables. Parameters are read borrows; `mut` lends exclusively and is written at both ends; `move` transfers. A borrow may leave a function only with its lender named (`-> view T from { p }`), and copies are always explicit (`.clone()`). Ownership is checked in the front end and again by a verifier over the compiler's IR ("BIR ownership rule …"). Resources are `linear` and released with `defer`, and request-shaped work uses arena regions. All of this is Real or Verified and worked out on [memory](memory.md).

| Approach | Aliasing | Resource safety | Annotations | Cost |
| --- | --- | --- | --- | --- |
| Rust | shared `&` / unique `&mut` with lifetimes | `Drop` (skippable) | lifetimes | none at run time, high cognitive cost |
| Lean/Koka (Perceus) | shared, RC | finalizers | none | RC traffic, reuse when unique |
| **Blood** | **read borrows by default, exclusive `mut`, views tied to a named parameter** | **`linear` must-consume + `defer`** | **`mut`/`move` at both ends, `from { p }`** | **explicit clones (~9,000 in app code); arenas; narrow RC** |
| Hylo/Swift MVS | none | Swift: `~Copyable` | `inout`/`sink` | Swift copies implicitly (COW); Blood never does |

The old sketch on this page used `region r { … }`. The real form:

```blood
// Real: std/sys/host.blood, std.sys.uts_nodename (abridged)
provide { Arena } {
    let buf: [u8] = std.slice.new<u8>(n, 0);
    for i: u64 in 0..n {
        buf[i] = name.bytes[width + i]
    };
    std.bytes.to_str_view(buf)?
}
```

---

## Targets

| Target | Evidence | Label |
| --- | --- | --- |
| Native via LLVM | The compiler loads `libLLVM.23` at run time (`/opt/homebrew/opt/llvm@23/lib/libLLVM.23.1.dylib`, `$BLOOD_LIBLLVM`, `$BLOOD_LLVM_DLL`) and parses textual IR it assembles itself (`LLVMParseIRInContext`) | Verified |
| Direct x64 and arm64 emitter | `blood.dev_arm64.*` functions, "backend=x64 mode=", "the direct arm64 JIT declined", its own ELF/Mach-O/COFF readers; used by `--dev` builds and the test JIT. "recursive enum cells fall back to LLVM" | Verified |
| Interpreter | the BIR VM: `blood test --engine vm`, required for fibers, tapes, search and trace ("tape, search and trace require VM execution") | Real (CLI + diagnostics) |
| wasm32 | `wasm32-unknown-unknown`, freestanding runtime, `wasm-ld`; `blood_motion.wasm` below | Verified |
| SIMD | `simd<T, N>` lowered to LLVM vector types; NEON, AVX2 and wasm simd128 paths in IR templates (`@llvm.wasm.swizzle`, `vpmovmskb`) | Verified |
| JS | none | Verified absence |

Target triples in the binary (Verified): `aarch64-apple-darwin`, `x86_64-apple-darwin`, `arm64-apple-ios17.0` (device, simulator, Mac Catalyst), `arm64-apple-tvos17.0`, `arm64-apple-watchos10.0-simulator` / `watchos26.0`, `arm64-apple-xros1.0`, `x86_64`/`aarch64-unknown-linux-gnu` (and musl: "musl targets support static executables only"), `x86_64`/`aarch64-pc-windows-msvc`, `wasm32-unknown-unknown`. Apple slices are arm64 LP64 only.

### Building

```text
// Real: blood build usage (compiler binary)
ENTRY -o OUT [--dev | --release] [--symbols] [--export-rt | --dylib | --cdylib | --staticlib] [--emit-header PATH] [--emit-ir] [--std-store DIR] [--state-type TYPE] [--target TRIPLE]
```

`blood build` takes a definition name, not a file ("`blood build` takes a definition name such as `app.main`, not a file", Real). It needs Clang 16 or later to compile and link a package's C and Objective-C sources and the final image ("Blood requires Clang 16+", "emitted LLVM IR uses opaque `ptr` and `memory(...)`", Real). Knobs include `BLOOD_LTO`/`BLOOD_NO_LTO` (ThinLTO), `BLOOD_PGO_GENERATE`/`BLOOD_PGO_USE`, `BLOOD_CPU`, `BLOOD_MUSL_SYSROOT`, `BLOOD_DIRECT_LD`, `BLOOD_WASM_LD` (Verified). The default Linux x86-64 CPU is x86-64-v3, with a baseline build offered (Claimed, release assets).

### The wasm module (Verified)

| Fact | Detail |
| --- | --- |
| File | `/wasm/blood_motion.wasm`, loaded by the site, 44 KB |
| Imports | none |
| Exports | `blood_alloc`, `blood_free`, `__blood_last_trap_ptr`, `blood_ink_field_step`, `blood_spring_bank_step`, `blood_chart_emit` |
| Allocator | bump pointer plus 28 size-class bins, `memory.grow` (compiler IR template, [memory](memory.md#15-other-targets)) |
| Traps | reported through `__blood_last_trap_ptr` |
| Reflection | only allocation, trap and engine-step exports; no type tables ([metaprogramming](metaprogramming.md#8-runtime-reflection-no-evidence)) |
| Use | the page's physics animation; `hex` compiles its ink and annotation cores to wasm with `@budget(max_heap_allocs = 0)` (Real) |

### Runtime facts from the binaries and bug reports

- A trap exits with code 101; the `bgrep` 0.1.7 changelog has "Windows crash (`std.text.push_byte`, exit 101)" (Claimed). Traps run no `defer`, and a trapped critical section poisons its mutex (Real, `std/sync/mutex.blood`).
- Fatal signals print `blood crash: SIGSEGV (signal 11) … (possible stack overflow)` through a crash handler on an alternate signal stack (Verified: `@__blood_crash_handler`, `sigaltstack`).
- Binaries are "nounwind · unwind tables 0 B": failures are ordinary returns, so no unwinder is needed (Verified IR attributes `nounwind`).
- The compiler is a 35 MB Mach-O that links only `libSystem`, plus `libLLVM` loaded on demand (Verified). Shipped tools link only libc or libSystem; `bdu` links a small C TTY-restore helper (issue #7).
- `@budget(max_heap_allocs = N)`, `max_steps`, `max_buffer_copies` turn resource limits into run-time traps (Verified IR, 1,133 uses).

### Interop (Real)

C through `extern service` and `@export` with `@repr(C)` layouts, `--cdylib`/`--staticlib` and `--emit-header` ([effects](effects.md#ffi-is-an-effect-extern-service-real)). Objective-C blocks have three capture types, `ObjcBlock`, `OnceBlock` and `BlockView`, with checked capture rules ("Objective-C blocks cannot unwind Blood failures", Real diagnostics). The toolchain's `abi` package derives C11 headers, Swift bindings, and Metal, HLSL and WGSL struct declarations from one Blood layout ("One layout, multiple readers: `@derive(abi.C, abi.Metal, abi.Wgsl, abi.Hlsl)`", Real, `pkg/abi/bridge_derive.blood`), which is how `pkg/ui` shares types with GPU shaders on macOS, Linux and Windows.

---

## Tools written in Blood

| Tool | Replaces | Version (site / tap) | Status |
| --- | --- | --- | --- |
| `bgrep` | `rg` (ripgrep flags) | 0.1.7 / 0.1.9 | public binary |
| `bfd` | `fd` | 0.1.2 / 0.1.4+ | public binary |
| `bdu` | `du`, `dust`, `dua`, `ncdu` | 0.1.1 / 0.1.2 | public binary |
| `bjq` | `jq`, `jaq` | 0.1.1 / 0.1.2 | public binary |
| `bawk` | `awk`, `mawk`, `gawk` | 0.1.1 / 0.1.2 | public binary |
| `blood-tools` | PATH shims for the five; falls back to the native tool on exit 2 (exit 3 for `jq`) | 0.2.1 | public binary |
| `bcsv`, `bdiff`, `bsort`, `btoml`, `bpm` | CSV, `diff`/`patch`, `sort`, TOML→JSON, `top`-like | tap only | binary |
| `thorn` | "a package manager and build system with JavaScript recipes, written in Blood" | 0.3.8 | public source (35 files) |
| `crypt` | desktop mail client (UI, SQLite, IMAP/Gmail) | — | public source (442 files) |
| `thermite` | infrastructure-as-code engine running JavaScript programs | — | public source (210 files) |
| `psychoscript` | JavaScript engine (NaN-boxed values, mark-sweep GC over ids) | — | public source (51 files) |
| `casket`, `bpack` | one isolated native build workspace without Docker (casket); Linux OCI images from Dockerfiles without Docker (bpack) | — | public source (18, 23 files) |
| `hex`, `baku` | voice dictation app whose site runs Blood wasm cores (hex); a mostly-Rust project with 3 Blood files (baku) | — | public source (87, 3 files) |
| The `blood` compiler | itself | 0.0.4 | binary only; 10,175 Blood-named functions |

All tool binaries are "0 unsafe" (Claimed). App code does not use `std.Unsafe` (Verified census), which is consistent.

## Benchmarks (vendor, unverified)

| Tool | Headline claim | Rival | Machine |
| --- | --- | --- | --- |
| `bgrep` | 1.15–1.99× faster on repos, 3.26× on `-z`, 39.7× on a `-P` backreference | ripgrep 16.0.0 | M5 Max, 2,530 files |
| `bfd` | 2.40× faster, under ⅓ the RAM; 2.10× single-threaded | fd 10.5.2 | EPYC 9554P, 8 vCPU, 373,809 files |
| `bdu` | 7.16× faster than GNU du, 1.12× faster than dua, 12.6× less RAM than dust | du, dust, dua, gdu, diskus | same |
| `bjq` | 13–30× faster on NDJSON, 108× less RAM on `-s length` | jq 1.8.2; jaq 3.2.0 | M5 Max, 22.7 MB |
| `bawk` | fastest on 18/18 workloads, 5.9× faster than mawk on a column sum | mawk, gawk, One True AWK, GoAWK, frawk | M5, one core |

Each tool page publishes its own losses (bgrep loses 3 of 30 public-suite cases, including Sherlock `{10,100}` at 78.9 ms vs 4.4 ms). One first-party measurement in app code goes the other way: a 30 MB OpenAPI pass took 1.4 s in Blood against 0.6 s in Rust, attributed to clones before returned borrows existed (Real, thermite `blood/workers/scaffold.md`). Std doc comments carry internal instruction-count deltas ("forcing it into every clone site cost `str_join` 19% more instructions", Real); no harness is published, though `blood bench` (paired ABBA runs, `--against REF`) is the tool that produces them (Real, CLI usage).

### Independent checks

| Source | Finding |
| --- | --- |
| Issue #25 (differential testing) | Real incompatibilities: bawk number formatting, `bdu -a` semantics, bjq NaN handling. Measured **bgrep 2.3× slower than rg** on a binary-heavy tree |
| Issue #10 | bfd's default thread count lost its lead on 16-core APFS. Fixed in 0.1.4 |
| Issue tracker overall | Turnaround was hours: about 10 reports fixed between 2026-12-12 and 2026-12-14 |

Correctness claims are on [tooling](tooling.md#testing).

---

## Questions for us

- **Is `linear` enough, or do we also need regions?** Blood's arena is a service provided for a lexical block, with escapes rejected ([memory](memory.md#3-who-frees-and-when)). That is cheap for request-scoped workloads such as Workers and Lambdas ([§12](../../design.md#12-memory-model)), and it is an effect, so it composes with our rows. It needs measurement against Perceus reuse.

## Sources

- `blood` 0.0.4 binary (toolchain release `toolchain-3e3a92ed-6ad85ad3a`): usage text for `build`, `profile`, `test`, `bench`; LLVM, clang, wasm, x64/arm64, JIT and linker strings; target triples; `BLOOD_*` knobs; hashed module names
- Std source: `std/rt_mem.blood`, `rt_str.blood`, `rt_arena.blood`, `sync/mutex.blood`, `sys/host.blood`, `copy.blood` (via [memory](memory.md#sources))
- Toolchain release packages: `pkg/abi/bridge_derive.blood`, `pkg/ui/package.blood`
- https://blood-lang.org/wasm/blood_motion.wasm: section and export table
- Tool pages and bundles: https://blood-lang.org/bgrep, /bfd, /bdu, /bjq, /bawk; https://blood-lang.org/changelog, /shims; https://blood-lang.org/install-bgrep.sh (read, not run), https://blood-lang.org/releases/bgrep/latest.json
- https://github.com/anomalyco/homebrew-tap; https://github.com/anomalyco/blood/issues #7, #10, #25
- `anomalyco/thermite` `blood/workers/scaffold.md`; `anomalyco/hex` `site/scripts/annotate/`
- Kit Langton: https://x.com/kitlangton/status/2119531858673414192 (LLVM), …/2119143742087352379 (interpreter + LLVM), …/2134433917596000467 ("all blood everything … wasm")
- Full list: [overview](assessment.md#sources)
