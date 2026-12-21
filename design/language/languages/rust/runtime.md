# Rust: runtime

Rust compiles ahead of time through a chain of IRs (AST → HIR → THIR → MIR → backend IR), with MIR as the level where borrow checking, const evaluation, most optimization-before-codegen and monomorphization collection happen. The default backend is LLVM; Cranelift (faster debug builds) and GCC are alternatives. Generics are **monomorphized** (one machine-code copy per type instantiation), which gives speed and costs compile time and code size; `dyn Trait` is the opt-in alternative. There is no runtime system beyond a small standard library: no GC, no green threads, and `no_std` code runs on bare metal. Async executors (tokio, embassy) are ordinary libraries. WebAssembly is a first-class target family; JavaScript is reached only through Wasm and the `wasm-bindgen` glue generator, never as a compilation target. Values serialize through `serde`; closures cannot be serialized, and distributed frameworks work around this by shipping the same binary everywhere or by quoting closure source at build time. Back to [overview](overview.md). Memory management is on [memory](memory.md); async and effects on [effects](effects.md). Snippets are marked **(real)** (copied or lightly abridged from the cited source) or **(sketch)** (written for this page, not compiled).

---

## 1. The compiler pipeline

rustc is not a sequence of passes but a set of memoized **queries** ("what is the type of item X?", "what is the optimized MIR of function Y?") that call each other on demand; the rustc dev guide: "The Rust compiler *is not* organized as a series of passes over the code which execute sequentially", because that is what makes incremental compilation possible: query results are cached on disk and only recomputed when their inputs change. Parsing, macro expansion and name resolution are the exception: they "are done all at once for the whole program".

| IR | What it is | Checks and work done here |
| --- | --- | --- |
| Tokens → **AST** | "pretty much exactly what the user wrote" | Parsing with error recovery; macro expansion ([metaprogramming](metaprogramming.md)); name resolution; early lints |
| **HIR** (high-level IR) | Desugared AST: `for` loops, `async fn`, `?` lowered | Type inference, trait solving, type checking |
| **THIR** (typed HIR) | Fully typed, method calls and auto-derefs explicit | Pattern exhaustiveness; unsafety checking; input to MIR building |
| **MIR** (mid-level IR) | A control-flow graph of basic blocks over places and locals | Borrow checking (NLL today, Polonius next; see [memory](memory.md)), initialization and move checking, const evaluation, MIR optimizations, monomorphization collection |
| Backend IR | LLVM IR, Cranelift IR (CLIF) or GCC's libgccjit | Monomorphized codegen, optimization, machine code |

MIR is the IR that the language's safety rests on, and the one external tools consume: Miri interprets it, Kani, Creusot, Prusti, Flux and Aeneas (via Charon) all read it ([verification](verification.md)), and Creusot's erasure check compares THIR. The dev guide gives the reason optimizations run on MIR: "because it is generic and that improves later code generation and compilation speed".

```text
// (sketch) the shape of MIR for `fn add1(x: u32) -> u32 { x + 1 }` in debug mode
fn add1(_1: u32) -> u32 {
    let mut _0: u32;
    let mut _2: (u32, bool);
    bb0: {
        _2 = AddWithOverflow(copy _1, const 1_u32);
        assert(!move (_2.1: bool), "attempt to compute `{} + {}`, which would overflow", copy _1, const 1_u32) -> [success: bb1, unwind continue];
    }
    bb1: {
        _0 = move (_2.0: u32);
        return;
    }
}
```

Debug builds check integer overflow (panic); release builds wrap unless `overflow-checks = true`. The overflow check is a MIR `assert` terminator, which is also why verifiers see overflow as a proof obligation.

---

## 2. Backends: LLVM, Cranelift, GCC

| Backend | Status 2026-12-20 | Role |
| --- | --- | --- |
| LLVM | Default on every tier-1 target | Optimized code; the reason Rust shares C++'s code quality |
| Cranelift (`rustc_codegen_cranelift`) | Nightly, distributed via rustup as a preview component | Faster debug builds |
| GCC (`rustc_codegen_gcc`) | Distributed via rustup since early 2026 per its progress reports; CI coverage about 80% (June 2026) | Targets LLVM lacks (m68k and others) |
| gccrs | Separate Rust front end inside GCC | Independent implementation; targeted building `core` in 2026, not confirmed |
| TPDE (2026 goal) | Experimental option inside the LLVM backend | Claims 10–20× faster than LLVM `-O0` for x86-64 and AArch64 ELF |

Cranelift's measured benefit is modest. The 2026 goal "Improve rustc_codegen_cranelift performance" reports, for incremental builds of Zed on a 16-core machine in February 2026: "with -Cdebug-info=none, cranelift is 5% faster than LLVM; with -Cdebug-info=line-tables-only, cranelift is 12% faster than LLVM", and across rustc's benchmark suite "the average speedup around 10-15% for a single crate compilation". The goal targets a 2× speedup inside the backend via function-level caching, JIT or interpretation of rarely called functions.

---

## 3. Monomorphization and `dyn` dispatch

**Monomorphization** compiles a generic function once per concrete type argument; **dynamic dispatch** (`dyn Trait`) compiles it once and calls methods through a **vtable** (a table of function pointers carried beside the data pointer).

```rust
// (sketch)
fn total<I: Iterator<Item = u64>>(it: I) -> u64 { it.sum() }     // one copy per iterator type
fn total_dyn(it: &mut dyn Iterator<Item = u64>) -> u64 { it.sum() } // one copy; each next() is an indirect call

let a = total(vec![1, 2, 3].into_iter());          // instance for vec::IntoIter<u64>
let b = total((0..10).map(|x| x * 2));              // instance for Map<Range<u64>, {closure}>
let c = total_dyn(&mut (0..10).map(|x| x * 2));     // shared instance
```

Every closure has its own unnameable type, so every generic function taking a closure is instantiated per call site. That is why iterator chains optimize to tight loops and also why generic-heavy crates compile slowly and produce large binaries. The 2026 goal "Polymorphic code generation experiment" states the cost: "In full builds, monomorphization is a significant contributor to slow compilation times. Each instance of a generic function must have trait solving and const evaluation performed on its monomorphized body and, more importantly, go through LLVM's entire codegen pipeline", and "The build directory for rust-lang/rust can easily surpass 100 GB". Its proposal is "monomorphic data, polymorphic code": keep layouts monomorphic, but share instances whose type parameters have the same layout, passing a hidden vtable (TypeId, drop glue, trait methods) per type parameter. An earlier polymorphization effort was blocked partly by `TypeId` breaking parametricity.

| | Monomorphized generics | `dyn Trait` |
| --- | --- | --- |
| Call cost | Direct, inlinable | Indirect through vtable |
| Code size | One copy per instantiation | One copy |
| Compile time | Per instantiation, after type checking | Once |
| Type information at run time | Erased, but specialized | Vtable only; `Any` for downcasting |
| Object safety ("dyn compatibility") | — | Trait must have no generic methods, no `Self` by value in signatures, etc. |

Trait-object upcasting (`&dyn Sub` to `&dyn Super`) was stabilized in 1.86.

---

## 4. Targets and tiers

Rust's targets are tiered (real, rustc book, "Platform support"): "Tier 1 targets can be thought of as 'guaranteed to work'", "Tier 2 targets can be thought of as 'guaranteed to build'", and tier 3 targets "the Rust project does not build or test automatically, so they may or may not work". Tier 1 with host tools: `aarch64-apple-darwin`, `aarch64-pc-windows-msvc`, `aarch64-unknown-linux-gnu`, `i686-unknown-linux-gnu`, `x86_64-pc-windows-gnu`, `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu` (plus `i686-pc-windows-msvc` without host tools). `x86_64-apple-darwin` is now tier 2.

Tier-2 targets get prebuilt standard libraries through `rustup target add`. Targets without a prebuilt `std` require `-Zbuild-std` (nightly; stabilizing `build-std` is a 2026 goal). Custom JSON target specs were destabilized in 1.94 in preparation for it.

---

## 5. WebAssembly and JavaScript

### Wasm targets

From the platform-support page (nightly docs, 2026-12-20):

| Target | Tier | `std` | Notes |
| --- | --- | --- | --- |
| `wasm32-unknown-unknown` | 2 | ✓ (stubs for OS APIs) | The web target; the C ABI became standards-compliant in 1.89 |
| `wasm32-wasip1`, `wasm32-wasip1-threads` | 2 | ✓ | WASI preview 1 (core modules) |
| `wasm32-wasip2` | 2 | ✓ | WASI 0.2, Component Model |
| `wasm32-wasip3` | 2 (promoted in 1.100) | ✓ | WASI 0.3, async components |
| `wasm32v1-none` | 2 | `no_std` | Wasm 1.0 features only, no imports |
| `wasm32-unknown-emscripten` | 2 | ✓ | Emscripten's JS runtime |
| `wasm32-none-component` | 3 | `no_std` | Bare components without WASI |
| `wasm32-webp2` | 3 | ✓ | "WebAssembly on the Web" |
| `wasm64-unknown-unknown` | 3 | ? | Memory64 |

The **Component Model** is a Wasm standard for typed modules that exchange high-level values (strings, records, variants, resources) through interfaces written in WIT, instead of raw integers and linear memory. The 2026 "Wasm Components" goal says Rust lacks "a dedicated web target", that "the ecosystem primarily relies on the wasm32-unknown-unknown target which is rather brittle", and that "Exporting and importing WebAssembly types and functions requires third-party bindgen tooling". Its plan adds `wasm32-component` and `wasm32-component-web` targets and experiments with `#[repr(wasm)]` / `extern "wasm"`. Browser vendors' interest in native components "opens up the possibility for calling web APIs directly from Rust without having to roundtrip through JavaScript".

There is no JavaScript target. Rust reaches JavaScript hosts only as Wasm.

### `wasm-bindgen`, `js-sys`, `web-sys`

`wasm-bindgen` is a macro plus a post-processing CLI that generates a JavaScript glue module and rewrites the Wasm binary so Rust and JS can exchange richer types than numbers. `js-sys` binds ECMAScript built-ins (`Array`, `Promise`, `Date`); `web-sys` binds Web APIs, generated from WebIDL with one Cargo feature per interface. The project moved from the archived `rustwasm` GitHub organization to its own `wasm-bindgen` organization in 2025; `wasm-pack` was archived.

```rust
// (sketch, in the shape of the wasm-bindgen guide)
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console)]
    fn log(s: &str);
}

#[wasm_bindgen]
pub fn greet(name: &str) -> String {
    log(&format!("hi {name}"));
    format!("Hello, {name}!")
}
```

### What crossing the boundary costs

| Value | How it crosses | Cost |
| --- | --- | --- |
| Numbers, `bool` | Directly as Wasm values | None |
| `&str`, `String` | Copied between the JS heap and Wasm linear memory with `TextEncoder`/`TextDecoder` | A copy and a UTF-16 ↔ UTF-8 transcode per call |
| `JsValue`, JS objects | Before reference types: an index into a JS-side table; with reference types (default since Rust 1.82): a Wasm `externref` | Table slot per live object, or nothing |
| `js_sys::JsString` | Stays in JS | No copy; operations call back into JS |
| Rust structs exported with `#[wasm_bindgen]` | JS gets a wrapper class holding a pointer into linear memory | Must be freed (`.free()` or a `FinalizationRegistry`) |
| Closures | `&dyn Fn` borrowed for one call, or `Closure<dyn FnMut>` on the Rust heap | See below |

Strings are lossy in one direction (real, wasm-bindgen guide, `str`): JS strings "can contain unpaired surrogates", and converting to Rust "will replace the unpaired surrogates with U+FFFD… the string in Rust is now different from the string in JavaScript!"

Objects without reference types live in a table in the glue module; Wasm sees only a `u32` index (real, wasm-bindgen guide, "JS objects in Rust"):

```js
const heap = new Array(32);
heap.push(undefined, null, true, false);
let heap_next = 36;

function addHeapObject(obj) {
  if (heap_next === heap.length)
    heap.push(heap.length + 1);
  const idx = heap_next;
  heap_next = heap[idx];
  heap[idx] = obj;
  return idx;
}
```

```rust
pub struct JsValue {
    idx: u32,
}

impl Drop for JsValue {
    fn drop(&mut self) {
        unsafe {
            __wbindgen_object_drop_ref(self.idx);
        }
    }
}
```

With `-Ctarget-feature=+reference-types` ("by default since Rust v1.82") the export becomes a pass-through and "The WebAssembly binary takes the JS value directly and manages it internally":

```js
export function takes_js_value(a) {
    wasm.takes_js_value(a);
}
```

### Closures across the boundary

A Rust closure passed to JS must outlive every JS call to it. Short-lived callbacks are borrowed (`&dyn Fn()`); long-lived ones are boxed in a `Closure` whose lifetime the Rust side manages (real, wasm-bindgen guide, "Passing Rust closures to JS"):

```rust
#[wasm_bindgen]
pub struct Interval {
    closure: Closure<dyn FnMut()>,
    token: f64,
}

impl Interval {
    pub fn new<F: 'static>(millis: u32, f: F) -> Interval
    where
        F: FnMut()
    {
        let closure = Closure::new(f);
        let token = setInterval(&closure, millis);
        Interval { closure, token }
    }
}

impl Drop for Interval {
    fn drop(&mut self) {
        clearInterval(self.token);
    }
}
```

When the `Closure` is dropped it will "deallocate its internal memory and invalidate the corresponding JavaScript function"; JS calls after that throw "closure invoked recursively or after being dropped". A `'static` closure passed by value hands ownership to JS, where it is "integrated with JS GC finalizers". `Closure::once_into_js` leaks if JS never calls it. This is two memory managers meeting: Rust's ownership on one side, the JS GC on the other, joined by explicit handles ([memory-concepts §12.8](../../memory-concepts.md#128-compiling-to-javascript-or-wasmgc)).

---

## 6. No runtime: `no_std` and panic strategies

The standard library is three layers: `core` (no allocation, no OS: integers, `Option`, iterators, `Future`), `alloc` (`Box`, `Vec`, `String`, `Rc`; needs a global allocator) and `std` (threads, files, networking). A crate marked `#![no_std]` links only `core` (and optionally `alloc`), which is how Rust runs on microcontrollers, in kernels (Rust for Linux) and in `wasm32v1-none`. A `no_std` binary must provide a `#[panic_handler]`; with `alloc`, a `#[global_allocator]`.

There is no runtime to start: `main` is called by a thin C-runtime shim, there is no GC and no scheduler.

| Panic strategy | Behaviour | Set by |
| --- | --- | --- |
| `unwind` (default on most targets) | Stack unwinding runs destructors; `catch_unwind` can stop it at a boundary | `panic = "unwind"` in a Cargo profile |
| `abort` | Process aborts immediately; smaller binaries, no landing pads | `panic = "abort"` |
| Across `extern "C"` | Since 1.81, a panic escaping an `extern "C"` function aborts; `extern "C-unwind"` permits unwinding into foreign frames | ABI string |

Panics are for bugs, not errors (errors are `Result`, see [effects](effects.md)). `panic = "abort"` is common in embedded, WebAssembly and size-sensitive builds.

---

## 7. FFI

### ABI: unstable for Rust, stable for C

`repr(Rust)` (the default) leaves field order, padding and enum layout unspecified, so two Rust compilers (or two versions) may lay a struct out differently. There is no stable Rust ABI: libraries are linked from the same compiler version, and dynamic linking between Rust crates is rare. Stable interop goes through the C ABI:

```rust
// (sketch)
#[repr(C)]
pub struct Point { x: f64, y: f64 }

#[unsafe(no_mangle)]
pub extern "C" fn point_len(p: *const Point) -> f64 {
    let p = unsafe { &*p };
    (p.x * p.x + p.y * p.y).sqrt()
}

unsafe extern "C" {
    fn strlen(s: *const core::ffi::c_char) -> usize;
}
```

`#[repr(C)]`, `#[repr(u8)]`, `#[repr(transparent)]` fix layouts. Since the 2024 edition `extern` blocks are written `unsafe extern` and `no_mangle` is an unsafe attribute, because both can cause UB if the declaration is wrong. Variadic C function definitions were stabilized in 1.99, `extern "custom"` in 1.100. A stable Rust-level ABI ("crabi") has been proposed but has no accepted RFC that I found.

### Generating bindings

| Tool | Direction | How |
| --- | --- | --- |
| `bindgen` | C/C++ headers → Rust `extern` declarations | libclang, usually from `build.rs` |
| `cbindgen` | Rust → C headers | Parses Rust source |
| `cxx` | Rust ↔ C++, safe subset | A shared `#[cxx::bridge]` module checked on both sides |
| `uniffi`, `diplomat` | Rust → Swift, Kotlin, Python, JS | Interface definitions or attribute macros |
| `pyo3`, `napi-rs`, `jni` | Rust ↔ Python, Node.js, JVM | Language-specific runtime bindings |

`cxx` makes the boundary a typed declaration both compilers check (real, `cxx` README):

```rust
#[cxx::bridge]
mod ffi {
    // Any shared structs, whose fields will be visible to both languages.
    struct BlobMetadata {
        size: usize,
        tags: Vec<String>,
    }

    extern "Rust" {
        type MultiBuf;
        fn next_chunk(buf: &mut MultiBuf) -> &[u8];
    }

    unsafe extern "C++" {
        include!("demo/include/blobstore.h");

        type BlobstoreClient;

        fn new_blobstore_client() -> UniquePtr<BlobstoreClient>;
        fn put(&self, parts: &mut MultiBuf) -> u64;
        fn tag(&self, blobid: u64, tag: &str);
        fn metadata(&self, blobid: u64) -> BlobMetadata;
    }
}
```

The header is `#include`d "and used in static assertions to ensure our picture of the FFI boundary is accurate". Lifetimes and ownership are not checked across a raw `extern "C"` boundary; `cxx` recovers some of it by restricting the types that may cross (`UniquePtr`, `&str`, `Vec`, opaque types).

---

## 8. Serialization of values and closures

### Values: `serde`

Values serialize through `serde`'s derived `Serialize`/`Deserialize` into any format (JSON, bincode, postcard, MessagePack, CBOR, …); see [metaprogramming](metaprogramming.md#serde-the-canonical-derived-mapping). Binary formats such as `rkyv` add zero-copy deserialization (the serialized bytes are valid in-memory values after validation). There is no built-in schema evolution or type identity in serialized data; formats like Protobuf (`prost`) or Cap'n Proto supply it.

### Closures cannot be serialized

A Rust closure is a compiler-generated struct of its captures plus a statically known function. Its type has no name, cannot implement `Serialize` (no derive can reach it), and its code exists only as machine code at an address. `move` closures that own serializable data are the easy case in principle, but nothing in the language exposes their captures or code identity ([memory-concepts §12.9](../../memory-concepts.md#129-closure-serialization)).

Distributed Rust systems use one of three workarounds:

| Workaround | How | Constraint | Example |
| --- | --- | --- | --- |
| Same binary everywhere (SPMD) | Every worker runs the same program; closures are identified by position or by function-pointer offset | All nodes must run the identical build | Timely Dataflow (workers construct the same dataflow); `serde_traitobject` |
| A macro that captures the environment | Wrap the closure so its captures become a serializable struct | Same binary | `serde_closure` |
| Quote the closure at build time | A macro records the closure's tokens; the framework generates and compiles separate programs per location | Build-time code generation | Hydro (`q!`, stageleft) |

`serde_closure` (real, README):

```rust
use serde_closure::{traits::Fn, Fn};

let one = 1;
let plus_one = Fn!(|x: i32| x + one);

assert_eq!(2, plus_one.call((1,))); // this works on stable and nightly
println!("{:#?}", plus_one);

// prints:
// Fn<main::{{closure}} at main.rs:6:15> {
//     one: 1,
//     source: "| x : i32 | x + one",
// }
```

Its companion `serde_traitobject` sends `Box<dyn Fn()>` "between other processes running the same binary".

Hydro (UC Berkeley's distributed dataflow framework) types each stream by the **location** it lives on and quotes every closure with `q!` so the framework can place it in the right generated binary (real, Hydro template `template/hydro/src/lib.rs`):

```rust
pub struct EchoServer;
pub fn echo_capitalize<'a>(
    input: Stream<String, Process<'a, EchoServer>>,
) -> Stream<String, Process<'a, EchoServer>> {
    input.map(q!(|s| s.to_uppercase()))
}
```

The same template's test runs the flow under a simulator that explores orderings exhaustively (`flow.sim().exhaustive(...)`). Hydro is the closest Rust analogue to compile/deploy/run staging: the program is code that builds a dataflow graph, quoted closures are the run-time code, and Hydro Deploy launches the generated binaries.

---

## 9. Async runtimes are libraries

`async fn` compiles to a state machine implementing `Future`; nothing runs it without an **executor** chosen by the application. The language ships no executor ([effects](effects.md)).

tokio (multi-threaded work-stealing executor plus I/O reactor; real, tokio README):

```rust
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let listener = TcpListener::bind("127.0.0.1:8080").await?;

    loop {
        let (mut socket, _) = listener.accept().await?;

        tokio::spawn(async move {
            let mut buf = [0; 1024];
            loop {
                let n = match socket.read(&mut buf).await {
                    Ok(0) => return,
                    Ok(n) => n,
                    Err(e) => {
                        eprintln!("failed to read from socket; err = {:?}", e);
                        return;
                    }
                };
                if let Err(e) = socket.write_all(&buf[0..n]).await {
                    eprintln!("failed to write to socket; err = {:?}", e);
                    return;
                }
            }
        });
    }
}
```

embassy (embedded, `no_std`, statically allocated tasks, interrupt-driven; real, embassy README, abridged):

```rust
#[embassy_executor::task]
async fn blink(pin: Peri<'static, AnyPin>) {
    let mut led = Output::new(pin, Level::Low, OutputDrive::Standard);
    loop {
        led.set_high();
        Timer::after_millis(150).await;
        led.set_low();
        Timer::after_millis(150).await;
    }
}

#[embassy_executor::main]
async fn main(spawner: Spawner) {
    let p = embassy_nrf::init(Default::default());
    spawner.spawn(blink(p.P0_13.into()).unwrap());
    let mut button = Input::new(p.P0_11, Pull::Up);
    loop {
        button.wait_for_low().await;
        info!("Button pressed!");
        button.wait_for_high().await;
        info!("Button released!");
    }
}
```

The same `async` syntax runs on a server thread pool and on a microcontroller with no heap, because the executor is a library. The cost is ecosystem fragmentation: I/O traits and spawn APIs differ between runtimes, and `tokio::spawn` requires `Send + 'static` futures.

---

## 10. Memory

Ownership, borrowing, `Drop`, `Rc`/`Arc`, arenas and the six memory tasks are on [memory](memory.md). For the runtime, the relevant facts are: allocation goes through a replaceable global allocator (`#[global_allocator]`; jemalloc and mimalloc are common), deallocation is deterministic at scope end, and there is no GC, so there are no pause times and no runtime heap metadata beyond the allocator's.

---

## 11. Performance evidence

| Evidence | Finding |
| --- | --- |
| Pereira et al., "Energy Efficiency across Programming Languages", SLE 2017 (27 languages, Computer Language Benchmarks Game programs) | Normalized to C = 1.00: Rust 1.03 energy and 1.04 time, ahead of C++ (1.34 energy, 1.56 time). Absolute averages: C 57 J / 2019 ms, Rust 59 J / 2103 ms. A 2021 journal version repeats the table; van Kempen et al. ("It's Not Easy Being Green") argue some normalized results are anomalous |
| Microsoft SymCrypt (arXiv 2609.15648) | Verified Rust ML-DSA matches the C implementation for signing and is 2.3–2.5× faster for verification |
| Debug vs release | Debug builds are typically many times slower than release (overflow checks, no inlining); this is a frequent source of "Rust is slow" reports, not a language property |

I found no single authoritative 2025–2026 cross-language benchmark beyond these; claims of "C-like performance" rest mostly on the Benchmarks Game and on industrial reports.

---

## 12. Compile-time evidence

Compile time is the most reported cost of Rust's runtime model (monomorphization, LLVM, proc macros). The 2025 compiler performance survey received "over 3 700 responses"; "55% of respondents have to wait more than ten seconds for a rebuild"; incremental rebuilds were "by far the most common complaint"; "Around 45% respondents who answered that they are no longer using Rust" cited compile times. Details, mitigations (LLD by default on x86-64 Linux since 1.90, parallel front end, Cranelift, relink-don't-rebuild) and measurements are on [tooling](tooling.md#5-build-times-and-incremental-compilation).

---

## Options worth taking

| Idea | Why it is relevant |
| --- | --- |
| A typed, CFG-shaped mid-level IR (MIR) that both safety checks and external verifiers consume | One IR for borrow checking, const evaluation, interpretation (Miri) and proof extraction (Charon/Aeneas) |
| Query-based, demand-driven compiler | Incrementality and IDE responsiveness from the same architecture |
| `core` / `alloc` / `std` layering | A language that targets Workers, Lambda, Wasm and native can pick capabilities per target |
| Executors as libraries | Same async code on servers and embedded; a "Layer" for the runtime |
| `externref` for host objects instead of copying | JS objects cross as references with no glue table |
| Hydro's located streams with quoted closures | Closure placement decided at build time by type ([§8.2](../../design.md#82-closure-serialization)) |

## Trade-offs observed

| Rust's choice | Cost |
| --- | --- |
| Monomorphization everywhere | Compile time, binary size, 100 GB build directories |
| No stable Rust ABI | No Rust-to-Rust dynamic linking; plugins go through C |
| No JS target, Wasm only | Two heaps (linear memory and JS GC), copies for strings, explicit closure lifetimes, glue tooling |
| Closures are unnameable, unreflectable types | No closure serialization; distributed systems require the same binary or build-time quoting |
| Executor not in the language | Ecosystem split between runtimes |

## Questions raised

1. **What is the MIR of the new language?** Rust shows the value of one typed CFG IR shared by checker, interpreter and verifiers. Is the new language's equivalent the input to its proof kernel as well ([§14](../../design.md#14-compilation-and-interop))?
2. **Wasm or JS for the JavaScript target?** Rust's experience is that Wasm brings copies and handle tables at every boundary. A JS backend avoids them but loses linear memory ([memory-concepts §12.8](../../memory-concepts.md#128-compiling-to-javascript-or-wasmgc)).
3. **Closure identity.** Rust closures have unique types but no stable identity across builds. Hydro's `q!` gives build-time identity by quoting; a content hash would give it across builds ([§8.2](../../design.md#82-closure-serialization)).

---

## Sources

All accessed 2026-12-20.

- rustc dev guide, "Overview of the compiler" (pipeline, queries, MIR roles): https://rustc-dev-guide.rust-lang.org/overview.html
- rustc book, "Platform support" (tier definitions, tier lists, Wasm targets): https://doc.rust-lang.org/nightly/rustc/platform-support.html
- Rust RELEASES.md (1.81 extern "C" abort, 1.82 reference types, 1.86 upcasting, 1.89 wasm C ABI, 1.90 LLD default, 1.94 JSON target specs, 1.99 C-variadic definitions, 1.100 wasip3 tier 2 and `extern "custom"`): https://github.com/rust-lang/rust/blob/master/RELEASES.md
- Rust project goals 2026: Cranelift performance, polymorphic code generation, TPDE, Wasm Components, build-std: https://goals.rust-lang.org/2026/goals.html
- rustc_codegen_gcc progress reports #40–#43 (2026): https://blog.antoyo.xyz/ ; gccrs: https://lwn.net/Articles/1040197/
- wasm-bindgen guide: "JS objects in Rust", "Reference types", `str`, "Passing Rust closures to JS": https://wasm-bindgen.github.io/wasm-bindgen/
- "Sunsetting the rustwasm GitHub org" (Inside Rust, 2025-07-21): https://blog.rust-lang.org/inside-rust/2025/07/21/sunsetting-the-rustwasm-github-org/
- `cxx` README: https://github.com/dtolnay/cxx
- `serde_closure` README: https://github.com/alecmocatta/serde_closure
- Hydro README and template: https://github.com/hydro-project/hydro
- tokio README: https://github.com/tokio-rs/tokio ; embassy README: https://github.com/embassy-rs/embassy
- Pereira et al., SLE 2017: https://greenlab.di.uminho.pt/wp-content/uploads/2017/09/paperSLE.pdf (Table 4 figures via search summary); van Kempen et al.: https://nvankempen.com/public/publications/energy-languages.pdf
- Rust compiler performance survey 2025 results: https://blog.rust-lang.org/2025/09/10/rust-compiler-performance-survey-2025-results/
- In this repo: [memory-concepts.md](../../memory-concepts.md), [design.md](../../design.md)

Not verified: the exact rustup component names for the Cranelift and GCC backends; whether gccrs builds `core` as of December 2026; the MIR sketch (shape from memory of recent rustc output, not generated).
