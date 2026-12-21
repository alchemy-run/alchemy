# Perspective: runtime

Memory model, in-place updates, evaluation strategy, compiler pipelines and IRs, targets (native/LLVM, wasm, JS, GPU, JVM/CLR), FFI and interop, serialization of values and closures, verified compilation, and how much each performance claim can be trusted. This compares the languages in [languages/](../languages/) from that one angle: all 42 folders are integrated (the original thirteen; Batch A: Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt; Batch B: Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell, Racket; Batch C: Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix). Batch A is mostly about ownership and how effect handlers compile. Batch B is mostly provers and specification languages, so its runtime evidence is about how a checked program reaches executable code (extraction, erasure, verified compilation), how checkers themselves run models, and two runtimes (GHC, Racket) with mechanisms for shipping code and capturing continuations. Batch C is web, staging and infrastructure languages, and it carries the strongest evidence in the set on shipping closures between machines and on what a redeploy does to code already in flight (BEAM, Links, Julia, Ur/Web), on one program compiled for several machines at once (Ur/Web, Links), on code generated and specialized while a program runs (Julia, Terra, the BEAM), and on evaluators whose result is a plan rather than a program (Nix, CUE). **Nothing here is a decision.** Options are laid out, not chosen. Interaction nets get their own long section because [open question 1](../design.md#open-question-1-interaction-nets) is open and Sam is not convinced they should be abandoned.

Requirements this page is read against ([design.md](../design.md)):

| Source | What the runtime must do |
| --- | --- |
| [§1.1](../design.md#11-javascripts-value-model) | Immutable values, no observable identity, one canonical form per value (equal ⇔ same bytes ⇔ same hash) |
| [§1.4](../design.md#14-crossing-between-real-code-and-the-engine) | The wire format *is* the canonical encoding; no copies: the code the prover reasons about is the code that runs |
| [§1.6](../design.md#16-additional-requirements-from-the-design-discussion) items 7–11 | Effects and Layers in the runtime; LLVM native **and** JS; total runtime reflection; closure serialization; two-way TS/effect interop |
| [§2](../design.md#2-goals-and-non-goals) | One semantics, four uses: execute (native, wasm, JS), search, prove, deploy |
| [§5.1](../design.md#51-three-kinds-of-runtime-thing) | Three kinds: `data` (canonical), `code` (body hash + captures), `cap` (never serialized, linear) |
| [§8.2](../design.md#82-closure-serialization) | A shipped closure = `(body hash, encoded captures)`; runtime fetches missing hashes |
| [§12](../design.md#12-memory-model) | Memory model open; floated: Perceus RC + optional Ship-style modes |
| [§14](../design.md#14-compilation-and-interop) | Native via LLVM, wasm via LLVM, JS via a dedicated backend; proof facts feed codegen; `extern` for TS/npm; `.d.ts` + ESM back to TS |
| [OQ 1](../design.md#open-question-1-interaction-nets), [OQ 11](../design.md#open-question-11-continuations), [OQ 19](../design.md#open-question-19-trust-boundary), [OQ 21](../design.md#open-question-21-linearity) | Nets; one-shot vs multi-shot continuations; `extern` trust; linearity |

Code labels: **real** = quoted on the language page; **sketch** = written for comparison on the language page or here, not compiled; **ours** = provisional syntax from design.md. Figures marked *(unverified)* are flagged that way on the source page.

---

## 1. Matrices

### 1.1 Memory and evaluation

| Language | Memory management | In-place updates of immutable values | Evaluation |
| --- | --- | --- | --- |
| [Lean 4](../languages/lean4/runtime.md) | RC (exact counts), cycles impossible in pure data | Dynamic: FBIP reuse when the count is 1 ("resurrection hypothesis"); invisible to semantics | Strict |
| [Rattle](../languages/rattle/runtime.md) | Ownership + borrows (Rust model), linear by default; proved mimalloc-style allocator; no GC and no RC in the language (`std` ships `Rc`/`Arc`) | `&mut` on an owned value; ghost "final value" for contracts | Strict |
| [Bend 2](../languages/bend2/runtime.md) | Affine; "a match frees the node it opens"; RC only on "hot" shared `Data` types (share inference); borrow inference | Affine arrays (`a[5] <- 42` rebinds `a`); closures and arrays never shared | Strict; explicit fork/join |
| [Vine](../languages/vine/runtime.md) | Interaction nets: erasers free nodes, no GC ("Allocated = Freed") | Mutation is rewiring a wire (values/spaces/places) | Net reduction, any schedule; "strict-ish" |
| [Blood](../languages/blood/runtime.md) | No GC; single owner with borrowed, `mut` and `move` parameters; size-class slab allocator; arenas as a provided service; reference counts only for recursive enums, closure environments and `Shared<T>`; run-time use-after-free and double-free traps only on some library handles and in the allocator ([memory](../languages/blood/memory.md)) | Exclusive `mut` parameters on non-aliasing values, marked at both ends of a call | Strict, imperative; `scope`/`fork` over a swappable `Tasks` service |
| [Ship](../languages/ship/runtime.md) | Generational GC per domain (domain-to-thread mapping undocumented) + modes | Static: `@ unique` mode → in-place loops, `heap: 0` testable | Strict |
| [Unison](../languages/unison/runtime.md) | GHC's tracing GC (generational, copying by default) manages every value, in the interpreter and the JIT | — | Strict; multi-shot continuations |
| [Zig](../languages/zig/runtime.md) | Manual; explicit `Allocator` parameter everywhere | Plain mutation | Strict |
| [Scala 3](../languages/scala3/runtime.md) | JVM GC; Scala.js host GC; Scala Native tracing GC (Immix, Commix, Boehm, or none) | — | Strict |
| [C#/F#](../languages/csharp/runtime.md) | Generational tracing GC; value types; `ref struct` stack-only | `Span<T>` over owned storage, compiler-checked lifetimes | Strict |
| [Python](../languages/python/runtime.md) | RC + generational cycle collector; boxed objects, observable identity | None at language level | Strict, bytecode interpreter |
| [TS + effect](../languages/typescript-effect/runtime.md) | JS host GC; persistent HAMT/Chunk trees; `WeakMap` hash caches | `MutableHashMap`, `Chunk.fromArrayUnsafe` (opt-in, unsafe sharing) | Strict; effect fiber interpreter (2048-op budget) |
| [Wing](../languages/wing/runtime.md) | V8 tracing GC in both phases; Wing adds nothing; preflight and inflight never share a process | None; immutability is checker-only (no `Object.freeze` emitted) | Strict; preflight synchronous, inflight implicitly async (every call `await`ed) |
| [Rust](../languages/rust/runtime.md) | Ownership + borrows, affine moves, deterministic drop at scope end; replaceable global allocator; `Rc`/`Arc` in the library; no runtime beyond a small `std` (`no_std` for bare metal) | `&mut` on an owned value | Strict; `async fn` compiles to a stackless state machine run by a library executor (tokio, embassy) |
| [Swift](../languages/swift/runtime.md) | ARC: compiler-inserted, optimized atomic RC; value types with copy-on-write; opt-in `~Copyable`/`~Escapable` | CoW buffers copied at the first write when shared; `borrowing`/`consuming` parameters | Strict; arguments `borrowing` by default at the ABI; tasks on a cooperative pool |
| [Hylo](../languages/hylo/runtime.md) | Mutable value semantics: no GC, no RC, destruction at last use, stack by default, heap only inside library types via `malloc`/`free` shims | `inout` on an independent value, checked by abstract interpretation over Hylo IR (no lifetimes) | Strict, left to right; `lazy` parameters; stackful coroutines for concurrency (Specified) |
| [Vale](../languages/vale/runtime.md) | Single ownership + run-time generational references (one region module per memory strategy); Valen: compile-time group borrowing | Plain mutation of owned values; small immutables (≤ 32 bytes) copied, larger ones RC'd | Strict, imperative |
| [Koka](../languages/koka/runtime.md) | Perceus RC + reuse on C (mimalloc); host GC on JS | Dynamic reuse at count 1; `fip`/`fbip` check it statically given unique inputs (warnings) | Strict; braces suspend, `delay`/`force`, lazy constructors (v3.1.3) |
| [OxCaml](../languages/oxcaml/runtime.md) | OCaml 5 tracing GC + modes: stack allocation in regions, uniqueness, `[@zero_alloc]` | Uniqueness overwriting type-checks but is "not implemented" in codegen (Alpha) | Strict; argument order unspecified (right-to-left on native); guaranteed tail calls; effect handlers on fibers |
| [ATS](../languages/ats/runtime.md) | Chosen by a C macro at compile time: manual (linear types), libc, Boehm conservative GC, or a user allocator; no runtime | Linear data rewritten in place (`@`/`fold@`, `~` frees) | Call-by-value; tail calls are the loop construct; currying discouraged (each partial application allocates) |
| [Move](../languages/move/runtime.md) | No heap, no GC, no RC in the language; values in frames, on the operand stack and in storage; the VM implements containers as `Rc<RefCell<…>>` internally | `&mut` paths into tree-shaped values | Strict, left to right since 2.0; every instruction gas-metered |
| [SPARK](../languages/spark/runtime.md) | Stack first, including a secondary stack for unconstrained results; heap only through access types under ownership; no GC | By-copy vs by-reference left open by Ada and made unobservable by SPARK's anti-aliasing rules | Strict, imperative; elaboration order fixed before tasks start |
| [Effekt](../languages/effekt/runtime.md) | Precise non-atomic RC on LLVM (no cycle collector); host GC on JS and Chez | — | Strict fine-grain CBV; single-threaded cooperative tasks on libuv (LLVM) or the event loop (JS) |
| [Idris 2](../languages/idris2/runtime.md) | Per backend: host tracing GC (Chez default, Racket, Gambit, JS); RC with eager drops and no cycle collection (RefC, experimental); quantities are dropped before code generation | RefC only: a constructor cell is reused when a run-time count is 1 (v0.8.0); linear arrays safe by API design | Strict CBV at run time; call-by-name in the checker's normaliser; `Lazy`/`Inf` as delay/force |
| [Agda](../languages/agda/runtime.md) | The host's GC (GHC or the JS engine); erasure is the only memory-relevant feature | — | Three evaluators: the checker's reduction, GHC (lazy, or `--ghc-strict`), JS (strict, non-strict `let` as an unmemoised thunk) |
| [Rocq](../languages/rocq/runtime.md) | None in Gallina; extracted code on OCaml's GC; CertiRocq: a generational copying GC in C with a separate VST proof | Kernel persistent arrays mutate in place and reroot on access (old versions slower) | No fixed order (strongly normalizing); kernel picks per command (lazy machine, bytecode VM, native); extracted OCaml strict, Haskell lazy |
| [F*](../languages/fstar/runtime.md) | Three tiers: OCaml GC or Cherry RC (borrow inference, reset/reuse) for ML-style code; Low* manual memory with region proofs; Pulse manual memory with separation-logic ownership ([memory](../languages/fstar/memory.md)) | Cherry reuse at count 1; Pulse writes through owned `pts_to` permissions | Strict, left to right for effectful code; `E_Pure` code may be reordered or dropped by the extractor |
| [Dafny](../languages/dafny/runtime.md) | No deallocation in the language; host GC on C#, Java, JS, Go, Python; `Rc`/`shared_ptr` on Rust and C++ (cycles leak); Rust `--raw-pointers` never frees | Collections are values that copy on update; no reuse on any backend | Strict, imperative |
| [Cedar](../languages/cedar/runtime.md) | No heap a policy author can observe; the Rust evaluator shares values through `Arc` | None (no mutation) | Total tree-walking evaluator; every evaluation terminates |
| [TLA+/Quint](../languages/tla/runtime.md) | Specs never run; checkers store states as 64-bit fingerprints (TLC, off-heap or disk) or SMT terms (Apalache) | — | No order in the logic; TLC lazy where it can (`TLCEval` forces); Quint strict except lazy sets |
| [P](../languages/p/runtime.md) | Value semantics by compiler-inserted deep clone on every assignment and send; checkers on .NET/JVM GC; the 2013 C runtime used `new`/`delete` | Mutation of a machine's own store; no copy-on-write | Strict, imperative; one machine runs at a time, switching only at scheduling points |
| [Haskell](../languages/haskell/runtime.md) | Generational copying GC (4 MB nursery), optional non-moving old generation, compact regions, pinned arrays; linear-base pools off the heap | Thunks overwritten with their value; `ST` and linear mutable arrays | Lazy: in STG `let` allocates a thunk and `case` forces; demand analysis unboxes what it proves strict |
| [Racket](../languages/racket/runtime.md) | Chez Scheme's generational, mostly copying GC; stack frames in heap-allocated segments | Plain mutation (`vector-set!`, boxes) | Strict, left to right, proper tail calls; multi-shot delimited continuations |
| [Ur/Web](../languages/urweb/runtime.md) | Server: a bump-allocated heap per request with nested regions inserted around pointer-free sub-computations, reset after each request or retry, grown by restarting the request; no GC, no RC. Browser: the JS engine's GC ([memory](../languages/urweb/memory.md)) | None in the language (pure); output is fused into writes to the page buffer | Strict; every server request runs as one serialisable SQL transaction, restarted on conflict |
| [Links](../languages/links/runtime.md) | Host GCs: OCaml's on the server, the browser's on the client, the WasmFX GC proposal on an unmerged branch | — | Strict CBV, left to right, with documented exceptions (record extension evaluates the base first, then fields in descending label order; XML children right to left); a CEK interpreter on the server with a 100-step preemption budget |
| [PureScript](../languages/purescript/runtime.md) | The JS engine's GC; the compiler adds nothing | Records copied on update (an object literal, or a `for … in` copy for open rows); `Record.Builder` copies once then mutates; `ST` for scoped local mutation | Strict CBV like JS; self tail calls become loops; recursive binding groups initialised lazily, a cycle throws `ReferenceError` |
| [Elixir / BEAM](../languages/elixir/runtime.md) | A heap and a generational copying GC per process, no write barrier (terms are immutable); messages copied into the receiver; binaries over 64 bytes reference-counted off-heap; ETS and `persistent_term` outside the GC'd heaps ([memory](../languages/elixir/memory.md)) | The compiler updates tuples and binaries in place when it proves them unshared (OTP 27) | Strict, proper tail calls; preempted after 4,000 reductions (roughly function calls), counted in a register by the JIT |
| [Julia](../languages/julia/runtime.md) | Non-moving, generational, parallel mark-sweep GC; immutable `isbits` structs stored inline and often never heap-allocated | Plain mutation of mutable arrays and structs | Strict, call-by-sharing; no tail calls; each method compiled on first call per concrete argument-type tuple |
| [Terra](../languages/terra/runtime.md) | Manual (`malloc`/`free`, `defer`); Lua's GC owns the meta-level objects (functions, types, quotes) and `terralib.new` values; MCJIT code is leaked | Plain mutation | Strict; evaluation order "undefined"; two phases: Lua builds Terra code, Terra code runs without Lua |
| [Nix](../languages/nix/runtime.md) | Evaluator: Boehm conservative GC (C++ Nix, Lix), reference counting with no cycle collector found (Snix). Store: GC by reachability from roots ([store](../languages/nix/store.md)) | Thunks overwritten with their value; store objects never change | Call-by-need: results shared in `let`, attribute values and parameters, not across calls; lists strict in length; `max-call-depth` |
| [CUE](../languages/cue/runtime.md) | No user-visible memory; the Go evaluator allocates vertices on Go's GC with buffer pools; structure sharing of unmodified references | — (values are immutable) | Order-independent unification, demand-driven; the spec fixes no operational order; a scheduler "freezes" nodes that block |
| [Flix](../languages/flix/runtime.md) | The JVM's tracing GC; regions type mutation (`Read[r]`, `Write[r]`) and are erased before code generation, freeing nothing | Mutable arrays, references and structs inside a region; a function that mutates only its own region is pure | Strict; full tail calls through trampolines (`Value`/`Thunk`/`Suspension`); `lazy`/`force` |

### 1.2 Compilation and targets

The original thirteen first, then Batch A (ownership and effects) in a second table, Batch B (provers, specification, language-oriented) in a third, and Batch C (web, staging, infrastructure, data) in a fourth.

| Language | Pipeline / portable IR | Native / LLVM | Wasm | JS | GPU / other |
| --- | --- | --- | --- | --- | --- |
| Lean 4 | Elab → erase → LCNF → IR → C | C via bundled Clang; LLVM bitcode facet | — | **None** | — |
| Rattle | AST → typed body → **MIR** (formal semantics, wasm-style structured control) → 3 backends | Own proved x86-64 backends (quick / O3 / baseline), not LLVM | — | — | — |
| Bend 2 | Check → flatten (tail/cut/fork) → share+borrow inference → one C worklist | C via clang | — | Yes, sequential, over host GC | CUDA, Metal (same C file as shader) |
| Vine | TIR → VIR (stacked flow graph) → **Ivy** nets (Hedera: multi-system) → IVM | IVM interpreter (Rust) | — | **None** | — |
| Blood | Self-hosted compiler (source private); its IR is BIR, which a VM runs and a second ownership verifier re-checks; textual LLVM IR assembled by the compiler | LLVM through a libLLVM 23 loaded at run time, for macOS, Linux (glibc, static musl), Windows, iOS/tvOS/watchOS/visionOS; a direct x64/arm64 emitter for `--dev` builds and the test JIT; the BIR VM (Verified) | `wasm32-unknown-unknown`, freestanding runtime (Verified, 44 KB module) | **None** (Verified absence) | `simd<T, N>` lowered to LLVM vectors (NEON, AVX2, simd128, Verified); C, Swift, Metal, HLSL and WGSL layouts derived from one Blood type (Real) |
| Ship | Self-hosted from LLVM seed; S-expression tree canonical | LLVM (Linux x86-64 binaries) | — | `Ecma` backend | JVM/Android `.class`, WebGL shaders |
| Unison | Haskell interpreter; `.uc` bytecode | Opt-in LLVM ORC JIT (2.0), exits to interpreter | — | **None** | — |
| Zig | Self-hosted backends + LLVM 22 | LLVM release; self-hosted x86_64 debug | Self-hosted passes LLVM behavior tests | — | SPIR-V (~49% tests) |
| Scala 3 | **TASTy** typed tree → class files / `.sjsir` / NIR | Scala Native → LLVM | Scala.js Wasm (stable since 1.22) | Scala.js ES modules | JVM primary |
| C#/F# | CIL + metadata → JIT per method, or Native AOT | Native AOT | — | — | CLR primary |
| Python | AST → bytecode → specializing interpreter → Tier 2 µops → copy-and-patch JIT | Extensions only | Emscripten (tier 3) | — | — |
| TS + effect | Type erasure → JS; tsrs/TS7 native compilers | — | — | Native | — |
| Wing | Rust `wingc` (tree-sitter → closures to classes → type check → lift analysis → JSify) emits `preflight.cjs` + one `inflight.<Class>-N.cjs` per class; preflight then **runs** in Node and synthesizes | — | Compiler only (`wingc` built for `wasm32-wasi`); no Wing program compiles to wasm | Only target, both phases; esbuild bundle per compute host (ESM, Node 20) | Synthesis outputs: Terraform JSON (`tf-aws`/`tf-gcp`/`tf-azure`), CloudFormation (`awscdk`), simulator manifest (`sim`) |

| Language | Pipeline / portable IR | Native / LLVM | Wasm | JS | GPU / other |
| --- | --- | --- | --- | --- | --- |
| Rust | Query-based rustc: AST → HIR → THIR → **MIR** (borrow check, const eval, Miri, verifiers) → backend IR; monomorphized | LLVM default; Cranelift (nightly, ~5–15% faster debug builds); `rustc_codegen_gcc`; TPDE experiment | Tier 2: `wasm32-unknown-unknown`, `wasip1/2/3` (Component Model), `wasm32v1-none`, Emscripten | **None**; only as Wasm + `wasm-bindgen` glue | `no_std` bare metal; tiered target list |
| Swift | AST → SIL in **OSSA** (move/exclusivity/lifetime/isolation checks) → LLVM; generics via witness tables, specialized when visible | LLVM; Apple, Linux, Windows, Android (6.3); Embedded Swift (experimental, specialization only) | Official SDK since 6.2 (`wasm32-unknown-wasip1`) | **None**; JavaScriptKit/BridgeJS on Wasm (`.d.ts` output) | Stable ABI on Apple; library evolution (resilience) |
| Hylo | `hc` (Swift): typed AST → Hylo IR (typed SSA, ghost `access` instructions; borrow check here) → depolymorphize (monomorphize or **existentialize**) → LLVM | LLVM 23; Linux, macOS, Windows, x64/arm64; freestanding (old) | Whole compiler + output in `@hylo-lang/hylo-wasm` (a contributor's fork; playground) | **None**, not planned | — |
| Vale | Scala Frontend → Final AST (`.vast`) → C++ "Midas" backend (one region module per memory strategy) → LLVM; Valen: Rust frontend linked into a patched rustc | LLVM; Mac, Ubuntu, Windows (0.2) | `--wasm` flag, undocumented | **None** (`ValeJS` repo holds only a README) | — |
| Koka | Haskell compiler: typed **Core** (System F + effect rows) → shared optimizer (specialization, TRMC, evidence-passing monadic translation) → per-backend | **C11** (no LLVM) + `kklib` + mimalloc; Perceus inserted here | Same C via Emscripten (`wasm`, `wasmjs`, `wasmweb`) | ES modules from the same Core, host GC, no reuse | C# generator vestigial; `c64c` compressed fields |
| OxCaml | Typedtree (types + modes + kinds) → **Lambda** → bytecode, or Flambda 2 → Cmm → Cfg → asm | Own x86-64/ARM64 backends; `-llvm-backend` experimental (custom clang) | `wasm_of_ocaml` from **bytecode** to WasmGC | `js_of_ocaml` from bytecode; Melange from Lambda (no effects, no OxCaml) | — |
| ATS | `patsopt`: typecheck + constraints → erase proofs → instantiate templates → **C99**; ATS3 compiler runs on Node | C via gcc/clang; no runtime | — | ATS2: `atscc2js` re-parses patsopt output; ATS3: `xats2js` (also Python, Scheme, Perl, Ruby); C backend in progress | PHP, Erlang, Clojure… via `atscc2*` |
| Move | Source (+ specs) → typed stack **bytecode** (`.mv`), re-verified on chain at publish | **None** official (a third-party Solana LLVM backend existed, ~2023) | None official | None | The Move VM (Rust interpreter, gas-metered); MonoMove replacement announced 2026 |
| SPARK | GNAT front end shared by compiler and prover (`gnat2why` → Why3) | GCC (production) or GNAT-LLVM ("experiment"); CCG to C (commercial) | No viable target (community AdaWebPack on old GNAT-LLVM) | **None** | Bare-metal "light" runtimes |
| Effekt | Scala 3 compiler: capability-passing **Core** → CPS IR (JS, Chez) or **Machine** IR (LLVM) | LLVM 18 + libuv; `tailcc`/`musttail`, segmented stacks | **None** | Default backend (CPS + trampolines) | Chez Scheme (three variants) |

| Language | Pipeline / portable IR | Native / LLVM | Wasm | JS | GPU / other |
| --- | --- | --- | --- | --- | --- |
| Idris 2 | Elaborate → TT (quantities on binders) → erase → untyped **`CExp`** with no quantities → lifted / ANF / VM IRs; whole program by default | Chez Scheme (default, machine code), Gambit, RefC (C, experimental); **no LLVM** | None in the repo; RefC's C has been built with Emscripten | `node` and `javascript` backends: constructors as `{h, a1, a2}`, `BigInt` for `Integer`/`Nat`/`Int64`, no threads | Racket; external backends via `mainWithCodegens` |
| Agda | Internal syntax → **treeless** (untyped, ANF, no datatype parameters) → backend plugins | Via GHC (MAlonzo, default); via agda2lambox → Peregrine (C, LLVM, Rust) | Via agda2lambox → Peregrine; the Agda checker itself runs on Wasm (2.9) | Official `--js`: ES modules, `BigInt` naturals, string-tagged arrays since 2.9; "not used a lot" | agda2hs (readable Haskell sublanguage); agda2rust, agda2scheme prototypes |
| Rocq | Kernel-checked Gallina → extraction (erase `Prop` and types, print ML) **or** MetaRocq erasure → **λbox** → Malfunction or CertiRocq λANF | Via `ocamlopt`; CertiRocq → Clight → CompCert or any C compiler | CertiRocq Wasm backend (proof files exist; scope not checked) | **None** direct; extracted OCaml → js_of_ocaml or Melange, outside Rocq | Haskell, Scheme, JSON extraction; a bytecode VM (C) and `native_compute` inside the kernel |
| F* | Check (Core + Z3) → `.checked` → **Custard**: whole-program, demand-driven, monomorphizing, typed IR with an explicit `TAny` → seven backends | C11 with no runtime; Cherry (C + RC, builds `fstar.exe` since Dec 2026); KaRaMeL C | Only KaRaMeL's older backend ("nothing is ever freed", last changelog entry 2022) | **None** (a 2013 F* compiled to JS) | OCaml, F#, KaRaMeL Rust, compiler plugins; CUDA via Kuiper |
| Dafny | Verify (Boogie/Z3) → erase ghosts → single-pass source generator (C#) **or** a backend written in Dafny over a Dafny IR (Rust) → target source + per-target runtime library | No native emitter: C++ (limited), Rust (internal, used by AWS) | — | Stable: one CommonJS `A.js`, a `BigNumber` per `int`, sets and maps as arrays with linear search | C#, Java, Go, Python; `.doo` verified-library archive |
| Cedar | Parse → AST → optional validator → tree-walking evaluator; typed AST → symbolic compiler → SMT-LIB | Rust crate (`unsafe_code = "forbid"`); native Go reimplementation; the Lean model compiled natively as an oracle | `@cedar-policy/cedar-wasm` (the Rust engine) | Through Wasm (ESM, CommonJS and `/web` builds) | Java bindings; hosted Amazon Verified Permissions |
| TLA+/Quint | No compiled programs. TLC interprets SANY's tree; Apalache rewrites to SMT; Quint: TypeScript front end → JSON IR → Rust-closure evaluator or external back ends | warpspec (Rust, Cranelift JIT) | everystate runs in the browser via Wasm | Quint's front end is TypeScript | Apalache → SMT-LIB; Quint → Lean (Veil); warpspec on GPUs |
| P | ANTLR → type check → IR with explicit `Clone`/`Move` → four **analysis** backends | None today; C for a Windows driver (2013) and the ModP runtime (2018), both historical | — | — | C# (PChecker), Java (PEx, PObserve), UCLID5 (PVerifier) |
| Haskell | Core (System FC, re-checked by Core Lint) → **STG** → Cmm → NCG or LLVM; one target per GHC build | NCG (x86-64, AArch64, RISC-V, LoongArch) or LLVM | wasm32-wasi cross-GHC (tech preview): the whole RTS and GC in linear memory, JSFFI, GHCi/TH since 9.14 | JS backend from STG (tech preview, separately built) | Unregisterised C for porting; bytecode for GHCi/TH (`-bytecodelib` in 10.0) |
| Racket | Expander → **linklets** (imports/exports are variables) → schemify → Chez Scheme → machine code in `.zo` | Chez Scheme, ahead of time | None in the distribution | **None** in the distribution; RacketScript (community, no tail calls, continuations or contracts) | Machine-independent `.zo`; Pille (on Rhombus) uses LLVM (not read) |

| Language | Pipeline / portable IR | Native / LLVM | Wasm | JS | GPU / other |
| --- | --- | --- | --- | --- | --- |
| Ur/Web | Whole program, MLton-style: elaborate → Core (Fω + records, modules removed) → specialise, `Rpcify`, `Unpoly` → Mono → `Fuse` → Cjr (fails if a first-class function remains) → C | C via `cc`, linked with a small runtime into a standalone HTTP server (or CGI, FastCGI, static pages); no GC | None | The client half of the same program: `JsComp` plus a 3,400-line `urweb.js`; closures in pages shipped as interpreted expression trees | A SQL schema script for the declared tables |
| Links | Typed desugaring → A-normal-form IR (re-checkable) → three consumers | **None**: server code is interpreted by an OCaml CEK machine | WasmFX backend on an unmerged branch (2025): core, effects, actors; no HTML or database | CPS + trampolines, whole program plus the whole prelude (~285 KiB per output in one measurement) | SQL generated at run time (PostgreSQL, MySQL, SQLite); SPARQL as library functions |
| PureScript | CST → AST → typecheck → **CoreFn** (untyped, part of the compiler's semver surface, emitted as JSON) → CoreImp → JS | Only through community CoreFn backends: Chez Scheme (`purescm`), Go/C++ (`purescript-native`, 0.14-era) | None maintained | First-party and primary: readable ES modules with no runtime system; `purs-backend-es` re-optimises CoreFn | Erlang (`purerl`, `backend-erl`), Lua (alpha) |
| Elixir | Macro expansion → type checking → Erlang **abstract format** (the documented entry point) → Core Erlang → BEAM SSA → `.beam` (checked by `beam_validator`) → BeamAsm at load | BeamAsm: a per-instruction template JIT (x86-64, AArch64), "hardly any cross instruction optimizations"; interpreter elsewhere | AtomVM (a subset VM) via Emscripten; Popcorn runs a BEAM VM compiled to Wasm in the browser | **None** for Elixir; Gleam, a different BEAM language, compiles to Erlang or JS | AtomVM on ESP32, STM32, RP2040 |
| Julia | Parse → macro expansion → lowered IR → per concrete argument-type tuple: type inference → typed SSA → Julia passes → LLVM, compiled into the running process | LLVM JIT; system and package images cache native code; `--trim` + JuliaC static executables (experimental, still link the runtime and GC) | Third-party only (WasmTarget.jl, WebAssemblyCompiler.jl), type-stable code only (not verified first-hand) | **None** | CUDA, ROCm, oneAPI, Metal through GPUCompiler.jl |
| Terra | Lua preprocesses the text → specialise and type-check eagerly, in Lua → typed AST (ASDL) → LLVM IR lazily → MCJIT or `saveobj` | LLVM 11–22 at `-O3`: JIT in the generating process, or `.o`/`.so`/executable containing no Lua | Wasm calling-convention code exists; undocumented and not verified as a working path | **None** | NVIDIA (CUDA), AMD (ROCm), Intel SPIR-V (experimental), from the same generator |
| Nix | Parse → bump-allocated AST → lazy tree-walking evaluation → derivations (`.drv`) → sandboxed builds → store objects; Snix: a bytecode VM | No compiled programs; three evaluators (C++ Nix, Lix, Snix) | — | — | Each derivation names the `system` it builds on; Nixpkgs distinguishes build, host and target platforms |
| CUE | Parse → `adt` expressions → graph unification (task scheduler, structure sharing) → export as data | None: one evaluator, in Go; `libcue` (C, preview) and Java over it | The Go evaluator compiled to Wasm for the playground; Wasm modules callable as builtins (experimental) | No supported library | Data out: JSON, YAML, TOML, JSON Schema, OpenAPI, Protobuf |
| Flix | About 30 phases, whole program from source: tree shaking → monomorphization → closure conversion → `EffectBinder` → erasure → JVM bytecode | **None**: "no plans to target LLVM"; GraalVM native image of the compiler only | "Not yet" (FAQ) | **None** | JVM (Java 21+) is the only target |

### 1.3 Interop, serialization, verification, evidence

| Language | FFI model | Value / closure serialization | Verified compilation | Performance evidence quality |
| --- | --- | --- | --- | --- |
| Lean 4 | `@[extern]`/`@[export]`, C ABI, documented unstable, `@&` borrowed | — | No; `@[csimp]` replacements proved, `implemented_by` unchecked | No numeric claims in inputs |
| Rattle | Foreign contracts become **axioms**; no theorem covers the executable | — | **Backend proved** MIR → x86 bytes on an x86/Linux model (`IsBuiltFrom`) | Repo READMEs; "preliminary", loaded shared machines |
| Bend 2 | One import per backend (`./clock.c`, `./clock.js`); proofs depending on foreign code fail the gate | Packages by content hash | Kernel proved in Lean; "theorems stop at the calculus"; C runtime unverified | Self-reported, one machine (M4 Max); CUDA unmeasured |
| Vine | Fixed extrinsic set (`@add`, IO) | Compiled artifact is a serializable graph *(analysis, not exposed)* | — | Deterministic interaction counts (strong); IPS figure old, hardware unstated |
| Blood | `extern service`: a C symbol is an operation of a service named in `needs`; `shareable` declares it thread-safe; `@export`, `--cdylib`/`--staticlib`, `--emit-header`; Objective-C blocks; per-package `caps` and `ffi.symbols` in the manifest | Derived codecs only (`std.Json`, `bind.Pack`); no runtime reflection, no closure serialization found | No; ownership re-checked on BIR by a second verifier (a check, not a compiler proof) | Vendor benchmarks + independent issues #25, #10 (some contradict) + one first-party loss to Rust |
| Ship | `module foreign "JVM"` with modes (`uses Must`, `escape Never`); banned on comptime paths | Derived codecs; **functions never encodable**; RPC schema hash | Facts pass (internal proofs to drop checks) | Benchmarked tools vs ripgrep/fd/jq (no figures in inputs) |
| Unison | C FFI over libffi, in `{IO}`, callbacks (2.0) | **Any value incl. closures and continuations**, by hash; sync on demand | — | Team claims (5–10×, up to 200×) |
| Zig | C natively; ships libc sources | — | — | — |
| Scala 3 | Java direct; `@JSImport` facades; `@extern` in Native | Quote = pickled typed tree *(from metaprogramming)* | — | Scala.js Wasm "~30% faster, ~2× size" (docs) |
| C#/F# | P/Invoke; `unsafe` with C# 15 requires-unsafe propagation | Expression trees (closures as data); source-generated serializers | IL verifier (type safety only) | Docs statements |
| Python | C extensions | — | — | What's New figures (pyperformance geomeans) |
| TS + effect | Native JS; `.d.ts` | `toJSON` vs derived `Schema.toCodecJson` (two forms disagree) | — | — |
| Wing | `extern "./x.js"` static methods, types "assumed" (an `.extern.d.ts` is emitted for TS to check); any JSII library via `bring` | Captured preflight data → JS source literal at synthesis; resources → clients built from env vars; deploy-time tokens → env vars; closure code compiled ahead, not serialized (TS front end: `fn.toString()`) | — | None published; two example CLI timings in the docs |
| Rust | C ABI only (`repr(C)`, `unsafe extern`); no stable Rust ABI; `bindgen`/`cbindgen`/`cxx`/`uniffi`/`napi-rs`; `wasm-bindgen` for JS | `serde` derived codecs; **closures not serializable**; workarounds: same binary (`serde_closure`), or build-time quoting (Hydro `q!`) | No (verifiers read MIR; [verification](../languages/rust/verification.md)) | SLE 2017 Benchmarks Game energy/time study; vendor reports |
| Swift | C/Obj-C via Clang modules, `@c` export; bidirectional C++; swift-java; JavaScriptKit on Wasm | `Codable` (synthesized); closures not serializable; **distributed actors serialize calls**, not code | No | Design statements; vendor size/bridging claims; 2018 RC-cost study |
| Hylo | `@extern_c_indirect`: every C call through an all-pointers shim; C++ Planned | None (the compiler serializes its own module archives) | No | None published |
| Vale | `extern`/`exported` with generated C headers; immutables deep-copied, mutables as opaque handles; Valen: Rust crates through a patched rustc | None (FFI inputs recorded for replay) | No | Only Vale-vs-Vale modes |
| Koka | `extern` with one string per backend (`c`, `js`, `cs`); conditional imports by host | None; closures are C structs / JS closures | No | Authors' benchmarks (Perceus, genev) |
| OxCaml | `external` + `CAMLparam`; unboxed C ABI with versioned layout asserts | `Marshal` any graph with sharing/cycles; `Marshal.Closures` = code position + MD5, same binary only; ppx codecs (no functions) | No (calculi proved, not the compiler) | Papers on prototypes; ox9 notes |
| ATS | Same data layout as C: `ext#`, `mac#`, `$extfcall`; no wrapping | None; erasure leaves nothing to serialize | No | Old Benchmarks Game, Arduino sizes (measured, small) |
| Move | **No user FFI**; natives only in the framework, modelled for the prover | **BCS canonical for every storable value**; Aptos closures as (module, function, type args, mask, BCS captures), linked lazily | Bytecode verifier keeps the compiler out of the TCB (a check, not a proof) | Vendor claims (Block-STM, MonoMove) |
| SPARK | `Import`/`Export`, `Convention => C`; contracts on imports assumed by proof **and** checked at run time with `-gnata` | Ada streams excluded; RecordFlux-generated proved parsers; no closures | No; GNATprove analyses the tree the compiler compiles | Vendor; one author-measured crypto study |
| Effekt | `extern` per backend (`js`, `llvm`, `c"…"` C externs) with declared captures; source-level only | None; capture sets say what a closure holds | No (System C mechanized in Coq) | Authors' benchmarks; one removed backend |
| Idris 2 | `%foreign` with one specifier string per backend, computable, plus `%foreign_impl` from another module; "There is no way for the machine to check this!" | `.ttc` checked modules only; no value or closure serialization | No | FAQ self-build timings; "we haven't done any formal study" |
| Agda | `COMPILE GHC` / `COMPILE JS` pragmas; Haskell types checked against Agda's; a `COMPILE` body for a *defined* function may cause "undefined behaviour"; forbidden under `--safe`; no C ABI | None | Via agda2lambox: a verified tail (Peregrine) after an unverified Agda → λ□ step | Checker speed only; no benchmark of compiled code |
| Rocq | `Extract Constant` / `Extract Inductive` strings, "not checked at all"; `Extract Foreign Constant` for C; VeriFFI verifies C against Gallina specs | `.vo` files are `Marshal`ed data with digests; no closure serialization | **CertiRocq**: an end-to-end theorem to Clight with a stated trusted base; MetaRocq's verified erasure → Malfunction (PLDI 2024) | Manual guidance (`native_compute` 2–5×); Fiat-Crypto via search summary |
| F* | `assume val` + `[@@custard_extern]`; target-tagged files (`M-c.fst`, `M-ocaml.fst`, `M-model.fst`); refinements erased at every boundary | EverParse: verified parser/serializer generators to C and Rust; no closure serialization | No: a paper proof of a model (λow* → C* → Clight); KaRaMeL, Custard and Cherry trusted and tested | Authors' crypto numbers, deployed in production; Cherry vs Lean/Koka on the authors' ports |
| Dafny | `{:extern}` with the contract assumed; `expect` checks it at run time; smithy-dafny generates per-language glue | Derived `toString` (not a wire format); `Std.JSON` verified codec | No; testing and `assert P; expect P` pairs; a CakeML backend started ("none of these steps are verified") | AWS reports (Rust output ≤ 22% slower than native Rust; AuthV2 3× faster than legacy Java) |
| Cedar | Not a host language: embedded as a Rust crate, through Wasm, Java bindings or a Go reimplementation | JSON for policies, schemas, entities and requests; experimental protobuf | No: the Rust engine is differentially tested nightly against the executable Lean model | OOPSLA 2024: µs medians, 28–80× over OpenFGA and Rego (authors) |
| TLA+/Quint | TLC: Java overrides of module definitions; Quint: none (RFC007 declined) | ITF traces (JSON; integers as strings; not canonical); no closures | No; FuzzTLA's differential testing found 110 checker issues in 2026 | Vendor tables for new checkers; MongoDB's measured runs |
| P | Foreign types and functions as partial C# (or Java) classes, one implementation per backend | Payloads deep-copied on send; `.schedule` files replay a run; no closures | No | PLDI 2013 driver timings; ModP 72–80% of an EPaxos baseline (authors) |
| Haskell | C FFI (`ccall`, `capi`, `prim`; safe vs unsafe calls); `foreign import javascript` on JS and wasm, types unchecked, async imports suspend one green thread | **`StaticPtr` keys** (same binary only); `distributed-closure` (static code + serialised environment); compact regions (same binary); derived `binary`/`aeson` | No; Core Lint re-checks types after each Core pass (a check, not a proof) | Vendor guidance; no recent cross-language numbers read |
| Racket | `ffi/unsafe`: C types as Racket values, dynamic calls, no stubs | `racket/serialize`; `serial-lambda` (module + definition name + captures); stateless servlets serialize **continuations** by defunctionalization | No | ICFP 2019 (CS vs BC, 2019); single-run parallel-thread microbenchmarks |
| Ur/Web | An FFI module is a `.urs` signature plus `.urp` directives (`serverOnly`, `clientOnly`, `effectful`, `jsFunc`); C functions take a `uw_context`, allocate with `uw_malloc`, register external effects as transactionals | Link and form arguments, including a local function's free variables, serialised into URLs; server values embedded in pages as JS literals; client closures as expression trees; **functions never** into URLs ("no obvious way to serialize them safely") | No; a Coq model of a core calculus (Featherweight Ur), not of the compiler | TechEmpower, third-party: fortunes 2nd of 103 (2015), 49th of 518 (2025); the update test near last |
| Links | `alien javascript` blocks with trusted types, wrapped for the CPS calling convention; no C FFI; server primitives are OCaml functions | Server continuations as defunctionalised frames in OCaml `Marshal`, base64, **unauthenticated and unversioned**; closures as (IR variable id, JSON environment) | No; a paper proof per calculus, none mechanised | One case study (page builds 465 ms vs Java's 86 ms); WasmFX on three toy programs |
| PureScript | A sibling `.js` file per module; the compiler checks only that each import is exported; `Fn`/`EffectFn` for uncurried calls; type-class constraints banned from `foreign import` | Codecs derived or written as values; **no closures** | No | `purs-backend-es` "25–35%" (authors, no method); bundle sizes on one template |
| Elixir | NIFs (C/Rust/Zig in the VM's address space; a crash kills the node; must return within ~1 ms or run dirty), ports (separate OS processes), C nodes | ETF for any term; a closure is (module, index, **MD5 of the whole module**, captured values); `fun M:F/A` by name | No; `beam_validator` checks generated code before it is written (a check, not a proof) | Vendor (JIT "no difference to up to four times"); process size measured (327 words) |
| Julia | `@ccall` with no glue code, `@cfunction`; PythonCall, CxxWrap; JLL binary packages | `Serialization` stdlib: any value; a closure travels as its type name and captures, plus lowered code only for anonymous functions in `Main`; format may change between minor releases | No | OOPSLA 2018 (peer-reviewed, Julia 0.6); vendor release notes with stated method |
| Terra | Clang embedded: `includec` imports C headers, calls can inline across C; LuaJIT FFI to Lua | Compiled functions as object code (`saveobj`); no format for quotes or for the Lua state; pointers into Lua's heap baked as integer addresses | No; a core calculus (Terra Core) and an exotype termination theorem on paper | PLDI 2013/2014, one machine (DGEMM within 20% of ATLAS) |
| Nix | Builders (any executable) are the interop; C++ plugins; `importNative`/`exec` only behind an unsafe setting; a C API | Data through `toJSON`; **functions never**; derivations as ATerm text; built programs shipped as their store closure (NAR files by hash) | No; reproducibility re-checked by rebuilding | Relative gains in release notes (5–20%); MSR 2025 reproducibility study (69–91% bitwise) |
| CUE | The Go library is the implementation; `libcue` over cgo; Wasm modules as builtins (experimental, no WASI) | Values export as data or as CUE syntax; function values (2026 experiment) re-anchored on export | No | The project's own counters (Billion Laughs: 203 unifications); no independent benchmarks |
| Flix | Direct Java calls, always the `IO` effect; Maven dependencies; packages in `plain`/`paranoid` security contexts may not use Java at all | None: closures are generated classes without `Serializable`; JSON through traits | No; soundness proofs in the papers | CC 2018 on a superseded backend (tail calls 1.2–2.0×); an unbenchmarked FAQ claim |

---

## 2. Memory models

This section is the short summary. [memory.md](./memory.md) covers memory models in depth (it is integrated batch by batch, like this page), and [memory-concepts.md](../memory-concepts.md) explains the techniques. Batch A, B and C languages appear here only as rows in the §2.3 and §2.4 tables; their snippets and Rosetta tasks are on memory.md and the language pages.

### 2.1 Six mechanisms, one function

The same job, "transform an unshared array/list without allocating", in each model.

```lean
-- Lean 4 (real): RC + reuse, decided at run time
def discardElems : List α → List Unit
  | [] => []
  | x :: xs => () :: discardElems xs
-- IR: isShared x_1 → reuse the cons cell (set x_4[1] := x_7; set x_4[0] := x_6)
--     otherwise    → ctor_1[List.cons] x_6 x_7
```

```ship
// Ship (real): uniqueness mode, decided at compile time
fn transform_scores(scores: Std.Array(Int) @ unique): Std.Array(Int) effects [] errors [] =
  Std.Array.reverse(Std.Array.map(Std.Array.filter(scores, f = fn(x) { x >= 10 }), f = fn(x) { x * 2 }))
// error on an aliased caller: cannot satisfy `@ unique`: `b` is `@ aliased`
```

```c
// Bend 2 / BendRT (real, abridged): affine match frees what it opens
WL_CASE(FID_SUM) {
  if (term_aux(t) == CID_LEAF) { WL_RET(term_loc(t)); }
  u64 nd = term_loc(t);
  Term l = e.mem[nd + 0], r = e.mem[nd + 1];
  heap_free(e, cls_fit(2), nd);                    // affinity: free on match
  ...
}
```

```blood
// Blood (real, std/sys/host.blood, abridged): an arena is a service provided for a block;
// the slice is freed when the block exits, so only an owned value may leave it
provide { Arena } {
    let buf: [u8] = std.slice.new<u8>(n, 0);
    for i: u64 in 0..n {
        buf[i] = name.bytes[width + i]
    };
    std.bytes.to_str_view(buf)?
}
```

```iv
// Vine / Ivy (illustrative, hand-written): copy and drop are agents
::double { fn(x out)  x = dup(x0 x1)  x0 = @add(x1 out) }   // `dup` = Fork; `_` = Drop (eraser)
```

```csharp
// C# (real): stack-only view with compiler-checked lifetime, GC never involved
Span<int> numbers = stackalloc int[length];
return numbers; // Error! numbers can't escape this method.
```

### 2.2 The spectrum

```
  tracing GC ─── RC + cycle GC ─── RC + reuse ─── modes on a GC ─── affine/ownership ─── linear ─── nets
  C#, JVM, JS    Python             Lean (Perceus)  Ship (OxCaml)     Bend 2, Rattle,       Rattle      Vine/HVM
  Scala                                                               Blood                 default,    (δ/ε explicit)
                                                                                            Blood opt-in
  ◄── identity observable, sharing free                    one owner, parallelism by construction ──►
```

### 2.3 Options

| Option | Source | Gains (from inputs) | Costs (from inputs) |
| --- | --- | --- | --- |
| RC + FBIP reuse | [Lean](../languages/lean4/runtime.md#reference-counting-and-reuse-functional-but-in-place) | Pure semantics with C-like array code; works when only a prefix is unshared; deterministic destruction | "Performance depends on invisible uniqueness; one stray reference copies a whole map"; `#eval` misreports sharing; atomic counts across threads; "Lean's maps docs say hash maps should be used linearly" |
| RC + share/borrow inference | [Bend 2](../languages/bend2/runtime.md#targets-and-how-compilation-works) | Count only "hot" types the compiler finds shared; lend arguments a callee only reads | Whole-program analysis; a 2^24 share-count cap on C only |
| Modes on a GC | [Ship](../languages/ship/type-system.md#modes) | Locality / linearity / uniqueness, no runtime tags; `#expect.allocates(heap: 0)`; `forbid [Std.Effect.GC]` | Annotations surface (`@ unique`, `@ once`, mode polymorphism `mode 'm`); still a GC underneath |
| Ownership + borrows, checker untrusted | [Rattle](../languages/rattle/type-system.md#2-ownership-and-borrows) | No GC/RC; borrow checker emits a certificate, kept out of the TCB | Rust-level annotation burden; generic layouts computed at run time can abort |
| Value semantics: borrowed/`mut`/`move` parameters, `linear` opt-in, arenas as a provided service | [Blood](../languages/blood/runtime.md#how-it-avoids-gc-and-a-borrow-checker-best-reconstruction) | No GC, no lifetime variables (a returned borrow names its lender, `-> view T from { p }`), deterministic release; RC only for recursive enums, closure environments and `Shared<T>` | ~9,000 explicit `.clone()`s in app code; `move`/`mut` at both ends of a call; closure literals second-class; a view chosen by a conditional has no spelling; compiler source private, so the rules come from static inspection of the compiler, std source and app code ([memory](../languages/blood/memory.md)) |
| Affine by default | [Bend 2](../languages/bend2/type-system.md#4-affinity-closures-templates-what-cannot-be-shared) | No GC; GPU-ready; `Type : Type` consistent | Closures callable once: plain `map` rejected (`f (consumed more than once)`); templates `~f` as workaround |
| Interaction nets | [Vine](../languages/vine/runtime.md#3-ivy-the-interaction-system-the-ivm) | No GC anywhere; every use explicit by construction (affine, since erasers may drop); Allocated = Freed is a deadlock detector | Per-core overhead (§3); copying is lazy and node-by-node |
| Tracing GC | [C#](../languages/csharp/runtime.md#2-garbage-collection), [Ship](../languages/ship/runtime.md#gc-and-allocation), Scala, JS | Bump allocation "almost as fast as … the stack"; sharing free | Identity observable; Python's GC changed and was reverted in a patch release (3.14.5) |
| Perceus RC + reuse, `fip` checks, RC only on the native backend | [Koka](../languages/koka/runtime.md#targets) | One optimised Core for C and JS; allocation-heavy code close to C++ (authors' benchmarks) | Reuse lost on JS; no reuse of closure cells; `ref` cycles leak |
| Ownership + borrows, checker trusted | [Rust](../languages/rust/runtime.md#10-memory) | Deterministic frees, no runtime, `no_std` | Closures unnameable and unserializable; monomorphization compile time |
| ARC + CoW + opt-in ownership | [Swift](../languages/swift/runtime.md#6-memory) | Separate compilation of generics; ABI stability | Atomic counts; "RC operations took 32% of … run time" (2018) |
| Mutable value semantics, no RC | [Hylo](../languages/hylo/runtime.md#memory) | No GC/RC, no lifetimes; projections compiled without heap | Graphs need indices; lambdas not yet compiled |
| Generational references (run-time checks) | [Vale](../languages/vale/runtime.md) | C++-style graphs without a borrow checker | Header word + check per dereference; Vale archived; Valen switched to compile-time group borrowing |
| Modes on a GC, with a JS target | [OxCaml](../languages/oxcaml/runtime.md#memory) | Stack allocation, `[@zero_alloc]`, production use | GC underneath; reuse unimplemented |
| Allocator chosen at link time; linear proofs | [ATS](../languages/ats/runtime.md#memory-runtime) | Same language from Arduino to Boehm-GC'd apps | Two styles that do not mix; `cloref` closures need a GC or leak |
| No heap at all; values are trees | [Move](../languages/move/runtime.md#runtime-representation-inside-the-vm) | Every storable value serializable by construction | No graphs; VM uses `Rc<RefCell>` internally anyway |
| Stack + secondary stack, owned pointers | [SPARK](../languages/spark/runtime.md#the-secondary-stack) | No GC, proof treats pointers as values | Secondary stack must be sized; unanalysed by GNATstack |
| RC for values **and** stack segments | [Effekt](../languages/effekt/runtime.md#the-llvm-runtime) | O(1) one-shot capture/resume, copy on shared resumption | Non-atomic counts (single thread); cycles leak; native only |
| Linearity checked, then erased; memory left to each backend | [Idris 2](../languages/idris2/memory.md) | Erasure at quantity 0 is guaranteed; the RefC backend adds RC with run-time reuse | Quantities never reach codegen, so `1` pays for nothing in memory; reuse decided by counts, as in Lean |
| Host GC; erasure the only memory feature | [Agda](../languages/agda/memory.md) | `@0`, irrelevance, forcing and erasable types remove whole arguments (the manual's `foldl` "terrible space leak") | Laziness and the GC are GHC's; a linear quantity exists in the core but is not exposed |
| Persistent arrays mutated in place, rerooted on access | [Rocq](../languages/rocq/memory.md) | O(1) on the current version without uniqueness types | Old versions slower; a kernel bug leaked a mutation through it |
| Three tiers chosen per component: GC or RC, regions, separation logic | [F*](../languages/fstar/memory.md) | Prototype on OCaml, ship GC-free C or Rust from the same proofs; Cherry RC with reuse for the functional part | Tiers meet only at extraction; Low*'s region proofs were costly enough to be replaced by Pulse; leaks allowed |
| No deallocation; heap aliasing described by dynamic frames | [Dafny](../languages/dafny/memory.md) | Aliasing is expressible in specs | Every frame is an SMT problem; RC targets leak cycles; collections copy on update |
| Deep clone on every assignment and send, no copy-on-write | [P](../languages/p/memory.md) | Value semantics with no aliasing at all; machines share nothing | Copies proportional to payload size |
| Lazy thunks on a generational GC; linear pools for off-heap memory | [Haskell](../languages/haskell/memory.md) | Cheap allocation, sharing free; linear-base frees foreign memory deterministically | Space leaks from unforced thunks; the GC is still there for the Haskell heap |
| Tracing GC with heap-allocated stack segments | [Racket](../languages/racket/memory.md) | Deep recursion and multi-shot continuations are ordinary | A GC; continuation capture cost depends on stack depth |
| A bump heap per request with regions inferred from pointer-free types; long-lived state only in the database | [Ur/Web](../languages/urweb/memory.md) | No GC and no RC on the server, in production since 2014; the per-request reset is the only free | Only because closures and polymorphism are compiled away ("too higher order" programs do not compile) and nothing long-lived lives in memory; a heap that moves restarts the request |
| A heap and copying GC per process, copy on send | [Elixir / BEAM](../languages/elixir/memory.md) | No global pause; a crashed process's heap is freed at once; no data races on language values without any type discipline; no write barrier | Every message is a copy, sharing lost on the wire; atoms never collected; shared data only through refcounted binaries, ETS, `persistent_term` |
| Host GC; records copied on update; `ST` for local mutation | [PureScript](../languages/purescript/memory.md) | Identity unobservable in safe code | Every update allocates; `Record.Builder` is the batching escape |
| Host GCs per tier; server state moved into the page | [Links](../languages/links/memory.md) | The 2006 server holds nothing between requests (the continuation travels in the response) | Persistent processes and channel buffers (2019 model) must be freed when clients vanish; the shipped state is unauthenticated |
| Non-moving GC plus inline `isbits` layout | [Julia](../languages/julia/memory.md) | Numeric code over arrays of plain structs allocates nothing | Reassigned captures are boxed (`Core.Box`); measuring allocations is daily work |
| Manual memory in the object language, a GC in the meta-language | [Terra](../languages/terra/memory.md) | Generated code runs on threads, GPUs and in saved binaries without Lua's runtime | No destructors (RAII is an open PR); leaked JIT code; baked pointers into the generator's heap |
| A conservative GC under a lazy evaluator; the store as a heap collected from roots | [Nix](../languages/nix/memory.md) | The store gives atomic, shared, rollback-able deploys | Evaluating large configurations is memory-heavy; "pointer hiding" makes a scanned closure incomplete |
| Regions that type mutation and free nothing | [Flix](../languages/flix/memory.md) | Local mutation inside pure functions; `Read[r]`/`Write[r]` split | A GC underneath; regions erased before code generation |

Cedar, TLA+/Quint and CUE add no memory model of their own (no observable heap; a checker's memory is its state store, CUE's evaluator allocates on Go's GC) and are not listed here.

### 2.4 Where closures hurt

Every GC-free model in the inputs has a closure story, and each is a restriction:

| Model | Closure rule |
| --- | --- |
| Bend 2 | Closures are affine; "Functions, closures, partial applications … Never [shared]" |
| Ship | A closure capturing a unique value must be `@ once` |
| Vine | Closure flexibility marks `fn` / `fn?` / `fn+` / `fn*`; copying a closure copies its δs (oracle hazard) |
| C# | A `ref struct` cannot be captured: "Closure is a heap object" |
| Lean | No restriction; RC on the closure object |
| Blood | A closure literal is second-class: only a call argument, living in the caller's frame and borrowing its captures; it may use ambient services only when the callee is inlined. A `fn(T) -> R` value copies its captures into a counted cell and carries no services ([memory §7](../languages/blood/memory.md#7-closures), [effects](../languages/blood/effects.md#how-dispatch-works)) |
| Wing (GC, not GC-free) | An inflight closure gets preflight values as copies (data) or fresh clients (resources), read-only; details in [perspectives/memory.md](memory.md) |
| Rust | `Fn`/`FnMut`/`FnOnce` inferred; a closure is an unnameable struct, `Clone`/`Send` iff its captures are; spawning needs `'static` ([memory §7](../languages/rust/memory.md#7-closures)) |
| Swift | Non-escaping by default; an escaping closure boxes captured `var`s on the heap; `~Copyable` captures only borrowable (SE-0571 `@once` in review) |
| Hylo | Captures by convention (`let`, `inout`, `sink`); lambdas parsed and typed, not compiled; closure representation "TODO" |
| Koka | Heap block counted like any object; never a reuse donor; restricted inside `fip` code |
| OxCaml (GC) | A closure's mode follows its captures: `local` capture → `local`, consumed unique → `once`, handler token → `yielding` |
| ATS | Four kinds in the type: envless, GC'd `cloref`, linear `cloptr` (freed explicitly), stack `lam@` |
| Move | Inline lambdas vanish at compile time; Aptos function values capture values only, are consumed on call unless `copy`, storable only over `#[persistent]` functions |
| SPARK | No closures: access-to-subprogram values may not have global inputs or outputs |
| Effekt | Blocks second-class; `box` gives a counted heap object whose **capture set** is in its type |
| Idris 2 (GC or RC) | Unrestricted unless bound at quantity 1, then applied exactly once; a local definition cannot capture a linear variable ("passed … with multiplicity 0") ([memory §7](../languages/idris2/memory.md#7-closures)) |
| Agda (GC) | Host closures, unrestricted; an erased higher-order argument becomes a placeholder, not removed |
| Rocq | Extracted OCaml closures; in Iris, "callable once" is a property of the spec (a wand `-∗`), "callable many times" a persistent `□` spec |
| F* | OCaml closures; Cherry: every function value an RC'd closure; direct C and Low*: no closures ("no natural compilation scheme to C"); Pulse closures capture pointers, never permissions |
| Dafny (GC or RC) | Captures values (a reference captures the reference); lambdas cannot modify memory and cannot be recursive; heap-reading lambdas have `reads` clauses (`~>`) |
| Cedar, P, TLA+/Quint | No function values (Quint and TLA+ lambdas only as operator arguments) |
| Haskell (GC) | Heap object: info pointer + free variables; PAPs for partial application; a closure retaining a large capture is the classic space leak; a lambda capturing a linear variable is linear |
| Racket (GC) | Captures values, except that `set!`-assigned variables are boxed and shared; retains only the variables it uses; cannot cross places; serializable only via `serial-lambda` or the stateless web language |
| Ur/Web (no GC on the server) | Server closures do not exist after compilation: local functions are lambda-lifted and higher-order calls specialised, free variables becoming extra parameters; a program that needs a closure value at run time does not compile. Client closures ship inside pages as expression trees; a link target's free variables are serialised into its URL, and functions may not be captured there ([memory §7](../languages/urweb/memory.md#7-closures)) |
| Links (GC) | Code id plus captured environment on both tiers; a closure capturing a linear value must be `linfun`; the code itself never travels, so both ends must run the same compiled program |
| PureScript (GC) | JS closures; callable anywhere in one JS realm; cannot be serialised or sent to a worker |
| Elixir (GC per process) | A fun is a code entry (module + index) plus copied captures; `spawn(fn -> … conn.remote_ip … end)` copies all of `conn`; across nodes, needs the same module version; a fun into old code is killed with its process when that code is purged ([memory §7](../languages/elixir/memory.md#7-closures)) |
| Julia (GC) | A struct of captures with a call method; `isbits` if its captures are; a reassigned capture is boxed (`Core.Box`, type `Any`); serializable by generated name |
| Terra (manual) | No closures in the object language: a Terra function defined inside Lua captures Lua values as constants at definition (a staged closure, environment fixed at compile time); run-time environments are hand-built `{fn, env}` structs that nobody tracks |
| Nix (GC) | (environment, expression), retaining the whole enclosing environment chain; never serialisable; what leaves the evaluator is a built program whose "captures" are store paths |
| CUE | None until the 2026 functions experiment: captures the scope of the literal, results memoised per call site, no recursion |
| Flix (GC) | A class with captured fields; a closure that captures region data cannot escape the region; `spawn` refuses closures with unhandled algebraic effects |
| design.md §5.1 | `code` serializable iff all captures are; `cap` never captured |

---

## 3. Interaction nets in depth

This section lays out the evidence on [open question 1](../design.md#open-question-1-interaction-nets) from both sides. design.md's research note leans away from position A and toward B/C; the Vine folder's own assessment says "A never, B later, C now". Both are summaries of the map pages, not decisions. Sam is not convinced nets should be abandoned; the arguments that keep them alive are collected in [§3.8](#38-the-case-for-keeping-nets-in-play).

### 3.1 The machine in one picture

```
 agents:  γ (constructor, 2 aux)   δ (duplicator, 2 aux)   ε (eraser, 0 aux)
 rewrite only at an active pair (principal ● principal):

 ANNIHILATE  γ●━●γ  ⟹  wires cross-connected            (β-reduction is one of these)
 COMMUTE     γ●━●δ  ⟹  δ δ over γ γ                    (δ copies γ one node at a time)
 ERASE       γ●━●ε  ⟹  ε on each aux                    (ε frees γ one node at a time)

 strong confluence: two active pairs never share an agent
   ⇒ any order, any thread count → same normal form, same interaction count
```

Source: [Vine runtime §1](../languages/vine/runtime.md#1-interaction-nets-in-five-pictures).

### 3.2 What a function costs as a net

```vi
fn double(x: N32) -> N32 { x + x }
```

```
1. Expand      ::double ● fn(21 r)     global replaced by its net
2. Annihilate  fn ● fn                  x := 21, out := r
3. Copy        21 ● dup                 x0 := 21, x1 := 21
4. Call        21 ● @add(21 r)          r := 42
5. Erase       42 ● _
```

Five interactions (illustrative, hand-written) vs native `lea eax, [rdi+rdi]`. That ratio is the overhead question.

### 3.3 What nets gave, what they cost

From [Bend 2 runtime](../languages/bend2/runtime.md#hvms-model-what-nets-gave-and-what-they-cost) and [Vine overview](../languages/vine/assessment.md#what-nets-give-mapped-to-our-requirements):

| Gave | Cost |
| --- | --- |
| Parallelism at every redex, no annotation | "Graph overhead prevents us from compiling to maximally efficient assembly" (Taelin) |
| No GC: duplication and erasure explicit | Every non-linear use is a lazy, incremental clone walking the structure |
| Optimal sharing under λ; exponential speedups on some higher-order terms | Some functions GHC runs in linear time are quadratic on HVM ("a limitation of the underlying theory", HVM1 FAQ #60) |
| Superpositions enable program search (SupGen) | Dup-of-dup: labelled fans without the oracle give a result "well defined in HVM but wrong as λ-calculus" |
| Reduction order cannot change results; deterministic interaction count | Cost model hard to read; a Dec 2026 HVM5 sugar caused a "1,000,000x slowdown" by blocking fusion |
| One-shot continuations natural (a continuation is a wire) | Multi-shot continuations copy δs: the oracle problem again |
| Circular values natural (`~T`, wires have no direction) | Vicious circles: a cycle with no active pair = deadlock, visible only as unfreed memory |
| — | IO absent/awkward on HVM2; Vine: fixed extrinsic set; no algebraic handlers built |
| — | No JS backend (Vine); "an interpreter in JS would be slow" |
| — | Debuggability: release errors are "the net did not return its IO handle" |

### 3.4 The dup-of-dup hazard, concretely

```python
# Bend 1 on HVM2 (real): silently wrong
def List/map(xs, f):          # f is duplicated (once per element)
  fold xs:
    case List/Cons: return List/Cons(f(xs.head), List/map(xs.tail, f))
    case List/Nil:  return List/Nil

def main():
  return List/map([1, 2, 3], lambda x: x + x)   # the lambda duplicates x: wrong result
```

| Fix | Where | Effect |
| --- | --- | --- |
| Full oracle (brackets/croissants) | Optimal-reduction theory | Correct for all λ-terms; cost "often dominates" |
| Labels on fans | HVM, IVM | Correct when a duplicator never duplicates a copy of itself |
| Static guard | IVM | Copy a global net only if the combinator's label is absent from it (transitively) |
| Never duplicate functions | Bend 2 affinity | Removes the case; also removes reusable closures |
| Mostly first-order data, explicit `Fork` | Vine | Sidesteps most of it |

Bend 2's runtime question 4 asks whether nets restricted to `data` and `cap`, never `code`, would be safe, and notes that is the same restriction that would make inverse values safe.

### 3.5 Why Bend left HVM (and what it kept)

| Date | Statement (Taelin unless noted) |
| --- | --- |
| 2025-11-03 | "interpretation overhead still…" (truncated); secondary summary adds "RTX 4090 to beat 1-core OCaml/JS" (**unverified** per Bend page) |
| 2026-06-04 | "Interaction Nets are not needed for *massive parallelism* specifically … HVM is still needed for SupGen, or for anything that demands beta-optimality. It still outperforms anything that exists there." |
| 2026-07-11 | "parallelism is inherently competing with laziness … why I'm … going all in on the optimal evaluation wizardry route" |
| 2026-09-16 | "Bend2 doesn't have interaction nets, because I could not make them as fast as lower-order variants on everyday hardware" |
| 2026-09-17 | "interaction combinators still parallelize better than anything else … bend2 is basically inets without the overhead. in a way, inets live in it architecturally, but they don't exist at runtime" |
| 2026-09 (HN) | "HVM has been reimplemented in Bend 2" (`pure_hvm5_mini`); "in the first sense, Bend2 supersedes HVM. in the last sense, HVM is still king" |
| BendRT paper | "keeps the goals and drops the mechanism … Lost is optimal reduction of shared redexes; gained are native-speed sequential code, flat memory and a cost model a programmer can read" |

```
HOC today:
  Bend 2  ── practical code: affine ownership → fork/join, C/CUDA/Metal/JS
  HVM4/5  ── optimal evaluation research: Interaction Calculus, SupGen, β-optimality
```

The Bend page's synthesis: not a correctness retreat; first-order constant factors; parallelism recovered from static ownership (losing *automatic* parallelism of irregular programs); nets kept for β-optimal higher-order work; laziness vs parallelism.

### 3.6 Vine's IVM numbers

| Program | Interactions | Depth | Breadth (ideal speedup) | Heap |
| --- | --- | --- | --- | --- |
| `fib` (32 steps) | 12,481 | 898 | 13 | 8.3 KB |
| `par` (sessions) | 8,964 | 982 | 9 | 28 KB |
| `mandelbrot` | 8,504,928 | 20,137 | 422 | 1.1 MB |
| `stream_primes` (≤ 10,000) | 144,878,474 | 379,041 | 382 | 227 KB |

Docs run (older format, hardware unstated): 11.1M interactions; sequential 175 ms at **63M IPS**; 16 workers 19 ms at 569M IPS (**9.2×**, per-worker rate 63M → 48M).

Overhead estimate *(unverified, back-of-envelope, from the Vine page)*:

```
stream_primes ≈ 5.8M trial divisions → ≈ 25 interactions per loop iteration
144.9M interactions / 63M IPS ≈ 2.3 s single-threaded vs tens of ms native
⇒ roughly 50–100× slower than native per core; recoverable only with high Breadth and many cores
```

Compare BendRT (self-reported, M4 Max): sequential 0.8–1.5× a hand-written C twin; 16 threads 8.8–12.1×. Same rough parallel scaling as IVM's 9.2× on 16 workers, from a very different per-core baseline.

### 3.7 The `~T` Outputs idea

Vine's inverse type is a value consumed before it exists. Alchemy's `Output<T>` and `precreate` cycles have the same shape ([Vine overview, position C](../languages/vine/assessment.md#position-c-inverse-values-as-the-model-for-outputs-and-cycles)):

```vi
// Vine (real, abridged): Bird's repmin — uses `min` before it is computed
pub fn sub_min(&list: &List[N32]) {
  let loop min: N32;
  let min_acc = None[N32]();
  for &val in list.iter_ref() {
    if min_acc is Some(m) impl val < m { min_acc = Some(val); }
    val -= min;
  }
  min = min_acc.assume();
}
```

```
// illustrative, ours
let ~fnArn: ~Arn                                   // expectation, filled later
let bucket = S3.Bucket("photos", notify = fnArn)   // consumed before it exists
let f = Lambda.Function("thumb", env = { BUCKET: bucket.name })
~fnArn = f.arn                                     // filled; flows back to bucket
```

| Net fact | Deploy meaning |
| --- | --- |
| A wire has no direction | An attribute can be read before its resource is reconciled |
| Vicious circle | A cycle where each side needs the other to *create*: needs a stub |
| Break the circle with a placeholder agent | `precreate` / `observe` |
| Linear expectations | Every Output filled exactly once |
| Out-of-order resolution is deterministic | Plan order cannot change the result |

In a λ-kernel the same thing is a write-once variable (IVar/promise) or a lazy knot, so this idea does **not** require nets underneath.

### 3.8 The case for keeping nets in play

Arguments from the inputs that cut against dropping nets entirely:

| Argument | Source |
| --- | --- |
| Taelin: "interaction combinators still parallelize better than anything else"; HVM "still outperforms anything that exists" for β-optimality | [Bend 2 runtime](../languages/bend2/runtime.md#why-bend-2-left-hvm) |
| Our kernel normalizer and type-level computation are higher-order and sharing-heavy: Bend's Merkle-root conversion went from 2^32 steps to 0.07 s by sharing; Bend's own checker is not β-optimal and lists exponential cases as WONTFIX | [Bend 2 runtime, Q5](../languages/bend2/runtime.md#questions-for-us) |
| Strong confluence: a net backend "cannot disagree with itself under any schedule" | [Vine overview, position B](../languages/vine/assessment.md#position-b-nets-as-a-backend-for-pure-total-code) |
| Deterministic, machine-independent cost (interaction count) for `Checked`/`Sampled` verdicts | [Vine runtime](../languages/vine/runtime.md#what-we-take) |
| Code-as-data: "generate code", "evaluate at compile time" and "load code at run time" are one operation on one canonical graph; a closure is a graft reference plus wires, i.e. `(code identity, captures)` | [Vine metaprogramming §8](../languages/vine/metaprogramming.md#8-interaction-nets-as-code-as-data) |
| Reflection in a net is naturally linear and effectful (a read is a rewrite), matching a `Reflect` effect | same |
| `cap` as no-`Fork`/no-`Drop`: Vine's `IO` is exactly this | [Vine effects](../languages/vine/effects.md) |
| Hedera's heterogeneous Ivy: one portable net IR, per-runtime lowerings | [Vine runtime §3](../languages/vine/runtime.md#heterogeneous-nets-hedera-257) |
| Bend's own author: "inets live in it architecturally" | [Bend 2 runtime](../languages/bend2/runtime.md#why-bend-2-left-hvm) |
| The 50–100× figure is our estimate from one example, not a measurement | [Vine runtime §4](../languages/vine/runtime.md#our-estimate-of-the-overhead-unverified-back-of-envelope) |

Arguments against are §3.3's cost column plus: the prover needs a term semantics (nets would be a compilation target of terms, with caveats about duplicating duplicators); algebraic effects over nets are unbuilt; no LLVM or JS net backend exists at our scale.

### 3.9 Positions side by side

| Position | What it means | Evidence for | Evidence against | Test that would move it |
| --- | --- | --- | --- | --- |
| **A** Reference semantics | Kernel terms ≡ nets; every backend agrees with net reduction | Determinism; cost semantics; one machine for all stages | Labelled-fan runtimes correct only for a fragment of higher-order sharing; SMT/kernel read terms | Sound correspondence for the fragment we use |
| **B** Execution backend | λ-kernel is the meaning; nets run pure total code (search, proof checking, normalization) | Confluence; Breadth 382–422 on numeric examples; kernel normalizer is β-optimality-shaped | Per-core overhead; our search is mostly first-order, where a Rust work-stealing engine is already parallel | design.md test (2): our explicit-state search on IVM vs the Rust engine, same machine; a kernel-normalizer benchmark |
| **C** Dataflow library | `~T` as a linear deploy-stage type over IVars; vicious circle = plan-time cycle error | Directly maps Outputs/`precreate`; needs no nets | Vine docs call *The Inverse* page "bad", "niche, low-level", "left here for posterity" | design.md test (3): a real stack with a circular binding sketched both ways |
| **D** None | — | Simplest | Loses C, which is cheap | — |

Positions are not exclusive: C + B, or C + "nets for the kernel normalizer only", are combinations the inputs allow.

---

## 4. In-place updates of immutable values

| Mechanism | Decided | User sees | Failure mode | Source |
| --- | --- | --- | --- | --- |
| RC = 1 check | Run time | Nothing | Silent full copy when shared ("one stray reference") | Lean |
| `@ unique` mode | Compile time | Annotation; aliased caller gets an error or a copy | "cannot satisfy `@ unique`" | Ship |
| Affine values | Compile time | Arrays handed back: `a[i]` returns `Array & elem` | Can't share arrays or closures | Bend 2 |
| Value semantics, exclusive `mut` | Compile time | `mut`/`move` at call sites | Explicit `.clone()` where sharing is needed (~9,000 in app code) | Blood |
| `Span<T>` borrowed view | Compile time | `ref struct` restrictions | Can't capture, box, or cross `await` | C# |
| Rewiring | Net structure | Imperative-looking places (`x = 5`) | — | Vine |
| Opt-in mutable variants | Library | `MutableHashMap`, `fromArrayUnsafe` | Caller's array shared; "mutation after first hashing silently corrupts sets and maps" | effect |
| RC = 1 check, plus a `fip` checker | Run time, checked at compile time given unique arguments | `fip`/`fbip` annotations; violations are warnings | Silent copy when shared, as in Lean; `fip` says nothing about callers | [Koka](../languages/koka/runtime.md#specialisation-turns-higher-order-code-into-loops) |
| Last-use analysis on independent values | Compile time | `inout`, `sink`; explicit `.copy()` | Sharing needs a copy or an RC'd library type | [Hylo](../languages/hylo/runtime.md#hylo-ir) |
| Copy-on-write buffers | Run time | Nothing | Silent copy at the first write when shared | [Swift](../languages/swift/runtime.md#6-memory) |
| Unique `&mut` | Compile time | Lifetimes in signatures | Rejected-but-correct programs | [Rust](../languages/rust/runtime.md#10-memory) |
| Linear data unfolded in place (`@`, `fold@`) | Compile time, by proof | Proof bookkeeping in code | Library code falls back to unchecked casts | [ATS](../languages/ats/assessment.md#one-representative-program) |
| `overwrite_` on a unique value | Compile time | Annotation | Type-checks but "Overwrite not implemented" in codegen (Alpha) | [OxCaml](../languages/oxcaml/assessment.md#stability-classification) |
| Linear API: the only constructor hands the array to a linear continuation | Compile time (quantity 1), by library design | `(1 _ : …)` binders | Linearity is erased, so nothing at run time enforces it; no quantity polymorphism, so the Prelude does not use it | [Idris 2](../languages/idris2/memory.md) |
| Persistent array with rerooting | Run time | Nothing (semantically a copy) | Old versions become slow; a kernel bug once leaked a mutation | [Rocq](../languages/rocq/memory.md) |
| Ownership proved in separation logic (`pts_to`) | Compile time, by proof | Pre/postconditions on every function | Proof effort per program; leaks allowed | [F* Pulse](../languages/fstar/memory.md) |
| Linear mutable arrays, `ST` | Compile time (`%1 ->`), or rank-2 scoping | Linear arrows; continuation-passing API | Linearity erased; GC unchanged | [Haskell](../languages/haskell/memory.md) |
| Deep clone on assignment and send | Compiler-inserted | Nothing | Every copy is real; no CoW | [P](../languages/p/memory.md) |
| Destructive update of tuples and binaries proved unshared | Compile time (SSA passes; "when it is safe to do so", OTP 27) | Nothing | A copy whenever the analysis cannot prove the value unshared *(analysis)* | [Elixir / BEAM](../languages/elixir/runtime.md#optimizations-relevant-to-a-functional-language) |
| Copy once, then mutate a private record (`Record.Builder`); `ST` arrays with `thaw`/`freeze` | Library, rank-2 type keeps the mutable value from escaping | Builder or `ST` API | Every ordinary record update is a full copy | [PureScript](../languages/purescript/memory.md) |
| Mutation inside a lexical region, effects `Read[r]`/`Write[r]` vanish at scope end | Compile time (effect inference) | `region rc { … }`, `@ rc` allocations | A spawned thread may touch only `Global`; nothing is freed at region end | [Flix](../languages/flix/memory.md) |

Lean's second lesson: **two models per type**. A logical definition for proofs, a runtime representation for speed, linked by attributes.

| Type | Logical model | Runtime |
| --- | --- | --- |
| `Nat` | `zero`/`succ` | Tagged 63-bit scalar, else GMP |
| `Array α` | Wraps `List α` | Packed pointer array, in place when unique |
| `{x // p x}`, `Fin n` | Structure with a proof | Just the value |
| `Float` | `Float.Model` over `UInt64` bits | C `double`; `sin`, `exp` opaque to the kernel |

Linking options: `@[csimp]` (replacement **proved** equal), `@[implemented_by]` (unchecked), `@[extern]` (C). Using a logical constructor in run-time code is a silent O(n) copy.

Changed with Batch B: every prover in the batch has the same two-model problem and links the models differently.

| Mechanism | Who | Checked? |
| --- | --- | --- |
| `Nat`-shaped types (two constructors after erasure, one nullary, one strict successor; also `Fin`) compiled to big integers by **shape detection**; `%transform` rewrites other calls at codegen | [Idris 2](../languages/idris2/runtime.md#nat-and-transform) | Shape detection is the compiler's own rule; `%transform` is a user rewrite. A 2025 paper proposes declared representations "with compilation guarantees" (a separate research language) |
| `BUILTIN` pragmas bind `Nat` to GMP (checker), `Integer` (GHC) and `BigInt` (JS) | [Agda](../languages/agda/runtime.md#ghc-backend-malonzo) | Built in; but pattern matching on built-in `Nat` is slower for unary-heavy code |
| `Extract Inductive nat => int [...]` | [Rocq](../languages/rocq/runtime.md#what-is-trusted) | **Not checked**: "theoretically possible to build `nat` values … larger than OCaml `max_int`"; it "does not magically improve the asymptotic complexity" |
| `function … by method`: a spec function plus a compiled loop proved equal | [Dafny](../languages/dafny/assessment.md#one-representative-program) | Proved by the verifier |

```coq
(* Rocq (real, manual): the mapping is a string, and the manual warns about overflow *)
Extract Inductive nat => int [ "0" "succ" ]
   "(fun fO fS n -> if n=0 then fO () else fS (n-1))".
```

The spread runs from proved (Lean `@[csimp]`, Dafny `by method`) through compiler-owned (Idris shape detection, Agda built-ins) to unchecked strings (Rocq `Extract`, Lean `@[implemented_by]`). *(analysis)* A language whose `Int` is a machine type with refinements, as Rocq's runtime page notes, does not need the unchecked kind for numbers at all.

---

## 5. Evaluation strategy

| Strategy | Who | Notes |
| --- | --- | --- |
| Strict, sequential | Lean, Rattle, Ship, Zig, C#, Python, Scala, TS, Rust, Swift, Vale, ATS, SPARK, Idris 2, F*, Dafny, Racket, PureScript, Julia, Terra, Flix | Default everywhere; ATS, SPARK and Terra leave some evaluation order unspecified (SPARK makes it unobservable); Racket's schemify pass imposes left-to-right order where Chez leaves it open; F*'s extractor and PureScript's optimising backend (which assumes CoreFn "is *pure* and *total*") may reorder or drop pure code; PureScript initialises recursive bindings lazily, under a rule written down for every backend |
| Strict, every request a transaction | Ur/Web (server) | A request runs as one serialisable SQL transaction; on a serialisation failure the heap is reset and the request restarted; messages and FFI actions are released at commit ([effects](../languages/urweb/effects.md)) |
| Strict, documented odd orders, interpreted with a step budget | Links | Record extension evaluates the base first, then new fields in descending label order; XML children right to left; the scheduler checks for preemption every 100 evaluation steps (the `eio` branch found pure builtins could starve requests) |
| Strict, preempted by reduction count | Elixir / BEAM | 4,000 reductions per slice, decremented in a register on every call, so no loop can avoid it (every loop is a call); native code (NIFs) is the one place preemption cannot reach ([runtime §2](../languages/elixir/runtime.md#2-schedulers-reductions-and-preemption)) |
| Call-by-need, producing a plan | Nix | Results shared in `let`, attributes and parameters but not across calls; a thunk being forced is a black hole (`infinite recursion encountered`); the 2006 evaluator memoised every term ("maximal laziness") and did not scale. See [evaluators whose result is a plan](#evaluators-whose-result-is-a-plan) |
| No operational order: unification | CUE | "implementations have a considerable amount of leeway in choosing an evaluation strategy"; the evaluator schedules tasks by data dependency and freezes blocked nodes to break reference cycles |
| Lazy by default | Haskell (GHC), Agda's GHC backend | STG makes the cost model explicit: `let` allocates a thunk, `case` forces; demand analysis and `StrictData` / `--ghc-strict` claw back strictness; the characteristic failure is a space leak ([Haskell runtime](../languages/haskell/runtime.md#laziness-cost-model)) |
| One term, several evaluators | Agda (checker, GHC, JS); Rocq (kernel lazy machine, bytecode VM, native via OCaml; then OCaml or Haskell after extraction) | Agda's JS backend compiles a non-strict `let` to a zero-argument function that is not memoised, so a shared binding may be recomputed (the page's reading of the code) |
| No evaluation order; strongly normalizing | Rocq (Gallina), the kernels generally | Any strategy gives the same normal form; extraction must insert thunks where ML strictness would change cost |
| Total, terminating evaluation | Cedar | No loops, recursion or user functions; a tree-walking evaluator answers in microseconds |
| Strict, one machine at a time, switches only at scheduling points | P (PChecker) | See [checkers as runtimes](#checkers-as-runtimes-one-model-several-evaluators) |
| Strict, braces suspend | Koka | `{ e }` is `fn(){ e }`, so control constructs are library functions; `delay`/`force`; lazy constructors overwrite their cell on first match ([runtime](../languages/koka/runtime.md#evaluation-strategy)) |
| Strict, every step metered | Move | Gas charged per instruction, call and byte; "every validator must compute the same gas", which the page names as a reason for no GC |
| Strict, stackless futures over a library executor | Rust | `async fn` → state machine; tokio (work-stealing) or embassy (`no_std`, static tasks) run the same code ([runtime §9](../languages/rust/runtime.md#9-async-runtimes-are-libraries)) |
| Stackful coroutines, no colouring | Hylo (Specified) | `spawn`/`await`; whichever thread finishes last continues ([effects](../languages/hylo/effects.md#structured-concurrency-without-colouring)) |
| Single-threaded cooperative tasks | Effekt, Koka `std/async` | libuv on native, the event loop on JS; Koka's real threads (`std/os/task`) are "very experimental" and run sequentially on JS |
| Strict with explicit fork/join | Bend 2 | Parallel let + `f!(x)` for GPU; "balanced" is the programmer's job; unequal splits silently lose parallelism |
| Strict, structured tasks as a service | Blood | `scope { fork { … } }` lowers onto whichever `Tasks` layer is provided: a work-stealing pool, blocking threads, or seeded deterministic fibers in the BIR VM ([effects](../languages/blood/effects.md#concurrency-structured-tasks-real)) |
| Strict net reduction | HVM2 (Bend 1), Vine | HVM2 "pervasive strictness": recursive defs expand forever unless lifted to lazy top-level combinators |
| Lazy optimal | HVM1/3/4/5 (Interaction Calculus) | β-optimal sharing; SupGen |
| Fiber interpreter | effect; PureScript `Aff` | effect: 2048 ops then yield; forks start "after the current fiber completes or yields". `Aff` is an ADT interpreted by a JS scheduler, with cooperative fibers, cancelers and `bracket` ([PureScript effects §3](../languages/purescript/effects.md#3-aff-asynchronous-effects-fibers-cancellation)) |
| Interpreter + exit-able JIT | Unison | JIT runs affine handlers natively, exits to interpreter for multi-shot |
| Strict, every runtime call awaited | Wing (inflight) | The compiler inserts `await` before every inflight call; `defer`/`await`/`Promise` parse but are rejected, so no concurrency inside one call; parallelism only through infrastructure (`invokeAsync`, queues) ([effects §2](../languages/wing/effects.md#2-inflight-is-implicitly-async)) |

```
// Interaction Calculus (real, from the Bend page): (2 + 2) computed once across both copies
! F &= (λx. λy. ! z &= x; ((z₀ + z₁), y) 2);
(F₀(10), F₁(20))
...
((4, 10), (4, 20))
```

Continuations and the runtime ([OQ 11](../design.md#open-question-11-continuations)):

| Kind | Cheap on | Evidence |
| --- | --- | --- |
| One-shot, tail-resumptive | LLVM JIT (Unison), nets ("a continuation is a wire"); compiled C (Koka `fun`: "very similar to virtual method calls"); LLVM (Effekt tail-resumption analysis) | Unison 2.0 JIT; Koka, Effekt |
| One-shot, general | Fibers: growable heap stack segments, ns-scale switch (OCaml 5); stackless state machines (Rust `async`); segmented RC'd stacks, O(1) capture/resume (Effekt LLVM); a yield-once coroutine whose frame stays on the stack (Hylo subscripts) | OCaml (PLDI 2021), Rust, Effekt (ICFP 2025), Hylo |
| Multi-shot | Interpreter only (Unison); hazardous on nets (copies δs); **compiled native**: Koka (RC'd closure chains, dup'd when shared), Effekt LLVM (stacks copied only when a resumption is shared; re-entrant resumption panics); **production runtime**: Racket CS (Chez segmented stacks: capture splits a segment instead of copying the whole stack, per the published design, not measured); GHC primops (`control0#` copies the stack above the prompt to the heap, each resume copies it back); **on the JVM**: Flix copies each frame object at capture, so a resumption can run twice without copying a stack; **in an interpreter and CPS JS**: Links (generalised continuations on the server CEK machine, a higher-order continuation structure on JS); **as a library**: PureScript `Run` (a free monad whose continuations are ordinary functions) | Unison, Vine, Koka, Effekt, [Racket](../languages/racket/memory.md#capture-cost), [Haskell](../languages/haskell/effects.md#68-eff-and-ghcs-delimited-continuation-primops), [Flix](../languages/flix/runtime.md#effect-handlers-on-the-jvm), [Links](../languages/links/runtime.md#3-the-server-interpreter-a-cek-machine-with-generalised-continuations), [PureScript](../languages/purescript/effects.md#41-continuations-are-ordinary-functions-so-multi-shot-works) |
| Serializable | Unison (continuations hash and ship); Racket stateless servlets (a whole-program ANF + defunctionalization pass makes every continuation data); Links (the server interpreter's continuation, defunctionalised into frames of code id + locals, is sent to the browser and posted back) | Unison effects Q1: freezes captured types; Racket: identity is syntactic, so "changing a constant" obsoletes every stored continuation ([§9.4](#94-what-identifies-shipped-code)); Links: frames name code by IR variable number, unauthenticated and unversioned ([§9.6](#96-what-a-redeploy-does-to-code-already-in-flight)); Koka's generalized evidence passing makes "code migration that resumes continuations on a different host" expressible in principle, unbuilt |
| None | Blood: layers return, no `resume`; a `suspends` operation pauses the task, natively by blocking the thread, under the VM by parking a fiber. Also Move, SPARK, ATS, Vale (no handlers); Swift: one-shot `withCheckedContinuation` bridges only, noncopyable `Continuation` in 6.4; F* and Dafny (no handlers in the language); P (`receive` is a one-shot suspension inside a machine, never a value); Cedar; Batch C: Elixir (processes and `receive`, no handlers), Julia (tasks, no handlers), Terra, Nix, CUE; Ur/Web (the compiler CPS-converts client code around `rpc` where needed, but continuations are never user values) | Verified absence of continuation capture ([effects](../languages/blood/effects.md#suspends-operations-that-may-pause-real)) |

Changed with Batch A: the "Multi-shot" row said "interpreter only". Koka and Effekt compile multi-shot handlers to native code, with sharing paid only when a resumption is actually resumed twice; Effekt still restricts re-entrant resumption at run time ([Effekt effects §4](../languages/effekt/effects.md#4-resuming-never-once-many)).

Changed with Batch B: Racket is the first input with multi-shot delimited continuations as the *general* control primitive of a production runtime, with exceptions, parameters and generators defined on top; its page names the costs: every resource protocol must decide what re-entry means (`dynamic-wind`), capture cost depends on stack depth, and serializing a continuation needs a whole-program transformation ([Racket effects §4.3](../languages/racket/effects.md#43-what-this-means-for-multi-shot-handlers)). GHC shipped the same primitive (9.6) without a safe API in `base`; `eff` is "under construction" and effectful's development on it "has stalled", so in Haskell it remains a substrate for experiments.

Changed with Batch C: multi-shot handlers now have a JVM precedent, Flix, which needs no runtime support at all: each frame is an object copied when an operation is captured. Links is the second runtime (after Racket's servlets) whose continuations become *data* sent to another machine, and the only one that sends them to an untrusted client. Julia's tasks are one-shot coroutines with no handlers, and the BEAM has none either; both get concurrency from processes or tasks instead.

### How handlers and continuations are compiled, per target

Batch A brought four distinct compilation schemes for effect handlers, and three of them run on both native and JS. Batch B adds three runtime schemes for continuations, from runtimes with no algebraic handlers in the language (rows marked B). Batch C adds three more (rows marked C): one for a VM without tail calls or stack capture, one interpreter-plus-CPS pair, and a library encoding. Each row is one scheme; the language pages cover the details.

| Scheme | Who | Native | JS / Wasm | What it costs |
| --- | --- | --- | --- | --- |
| Evidence passing + selective monadic translation (no stack switching) | [Koka](../languages/koka/effects.md#13-how-handlers-compile-evidence-passing) | C: every function takes `kk_context_t*` with the evidence vector; results return normally, a `yielding` flag is tested after effectful calls | Same Core to ES modules and to Emscripten Wasm | Join-point code growth; every effect-polymorphic `map` checks `yielding()`; general `ctl` allocates a continuation per operation; `mstate` ~5× slower than OCaml fibers |
| Capability passing → CPS (JS) or explicit stacks (native) | [Effekt](../languages/effekt/runtime.md#the-javascript-runtime) | Machine IR → LLVM: stack and stack pointer passed first, `tailcc` + `musttail`, prompts in RC'd stack segments | CPS + trampolines; `SHIFT` walks a meta-stack to find the prompt, snapshotting arenas | Two runtimes kept equal by hand; `Int` differs per backend; LLVM tail-call bugs worked around |
| Fibers (heap stack segments), one-shot | [OCaml 5 / OxCaml](../languages/oxcaml/effects.md#how-fibers-work-pldi-2021) | 16-word fibers grown by copying; switch saves two words | js_of_ocaml: selective CPS or double translation; wasm_of_ocaml: JSPI (default) or Wasm stack switching (behind a flag) | No multi-shot; effects cannot cross C or JS frames; OxCaml's `Handler.t @ local` token tells the JS compiler where CPS is needed |
| Compiler-built state machines, no handlers | [Rust](../languages/rust/effects.md#asyncawait-as-stackless-state-machines), Swift `async` | Futures sized at compile time; executor is a library (Rust) or the language runtime (Swift) | Rust only via Wasm | One-shot only; colouring; `Pin` |
| (B) Segmented heap stacks + continuation marks, multi-shot | [Racket CS on Chez](../languages/racket/effects.md#1-the-model-continuations-frames-marks) | Capture splits the current segment; marks record dynamic context (parameters, exceptions) on frames | **None**: RacketScript drops tail calls and continuations | Re-entry semantics for every resource; parameter lookup cost depends on continuation size |
| (B) RTS stack copy between prompt and capture point | [GHC primops](../languages/haskell/effects.md#68-eff-and-ghcs-delimited-continuation-primops) (`prompt#`, `control0#`) | "copies the stack above the `prompt#` frame into the heap"; each resume pushes it back | Not stated for the JS or wasm backends | No safe API in `base`; capture through `unsafePerformIO` or STM raises |
| (B) Whole-program ANF + defunctionalization: continuations become serializable data | [Racket stateless servlets](../languages/racket/runtime.md#63-stateless-servlets-serializable-continuations) | Every `lambda` becomes a struct plus a dispatch; `call/cc` replaced by gathering continuation marks | Not attempted | "an immense number of lambdas and structures", unmeasured; only transformed code; no parameters or mutable store |
| (C) Every call returns `Value \| Thunk \| Suspension`; effectful functions are classes whose locals are fields plus a `pc`, copied into a frame list at capture | [Flix](../languages/flix/runtime.md#effect-handlers-on-the-jvm) | JVM bytecode only | None | A `Result` allocation and a type test on every effectful call; frame copies only when an operation is performed; abortive and tail-resumptive handlers not yet specialised; no published benchmark |
| (C) Generalised continuations (a stack of continuation/handler pairs) in a CEK interpreter on the server; CPS with a higher-order continuation on the client | [Links](../languages/links/runtime.md#4-the-javascript-backend) | Interpreter only | CPS + trampolines; shallow handlers rejected on JS; a WasmFX branch uses Wasm typed continuations, 10–45× faster than the interpreter on three programs | Two evaluators with feature skew; whole-prelude JS bundles |
| (C) A free monad over `Variant` functors, interpreted by the library | [PureScript `Run`](../languages/purescript/effects.md#42-costs) | Wherever PureScript runs | JS | A `Free` node and a `VariantF` value per operation; stack safety chosen per interpreter; the ecosystem mostly uses `Aff` instead |

What the comparison shows *(analysis)*: a scheme that never switches stacks (evidence passing, CPS) ports to JS without engine support; a scheme that does (fibers, segmented stacks) is the faster one on native and reaches JS only through CPS fallbacks or new engine features (JSPI, stack switching). Koka is the one input that uses a single scheme everywhere; Effekt and OCaml each run two. Batch B adds that the stack-capturing schemes stay native-only in every runtime that has them (Chez, GHC), and that the only scheme turning continuations into *data* (Racket's) is a source transformation of the CPS family, the same family that ports to JS. Batch C adds a fourth no-stack-switch scheme, Flix's capture by unwinding, which is the one in the inputs designed for a host VM that has neither tail calls nor continuations; its cost model (pay on every effectful call, pay more only on capture) is the one a JS target would also face, though Flix has no JS backend. Links' WasmFX branch is the only measurement in the inputs of engine-level stack switching against a CPS JS backend for the same language, and it favours the engine by an order of magnitude on toy programs.

```c
// Koka (real, genev §2.11, simplified C by the authors): no stack switch, a flag after each effectful call
int expr( unit_t u, context_t* ctx) {
  int x = perform_ask( ctx→w[0], unit, ctx );
  if (ctx→is_yielding) { yield_extend(&join2,ctx); return 0; }
  int y = perform_ask( ctx→w[0], unit, ctx );
  if (ctx→is_yielding) { yield_extend(alloc_closure_join1(x,ctx),ctx); return 0; }
  return (x+y); }
```

```js
// Effekt (real, libraries/js/effekt_runtime.js, abridged): on JS a shift walks the meta-stack to its prompt
function SHIFT(p, body, ks, k) {
  let meta = { stack: k, prompt: ks.prompt, arena: ks.arena, rest: ks.rest }
  let cont = null
  while (!!meta && meta.prompt !== p) {
    let store = meta.arena
    cont = { stack: meta.stack, prompt: meta.prompt, arena: store, backup: snapshot(store), rest: cont }
    meta = meta.rest
  }
  if (!meta) { throw `Prompt not found ${p}` }
  …
}
```

| js_of_ocaml `--effects=` | Target | Cost (from the [OxCaml runtime page](../languages/oxcaml/runtime.md#effects-on-the-js-targets)) |
| --- | --- | --- |
| `cps` | JS, Wasm | "slower, larger, and less readable"; analysis weak on higher-order code |
| `double-translation` | JS, Wasm | Direct and CPS copy of each function; code size |
| `jspi` (Wasm default) | Wasm | Needs Chrome 137 / Node 25; slower to perform than CPS |
| `native` | Wasm | Wasm stack switching; "best performance"; behind a flag in Chrome 148 |

GHC's wasm backend (Batch B) meets JavaScript's asynchrony a different way, without handlers: an async JS import "returns a thunk that suspends the evaluating Haskell thread until the `Promise` settles", so one green thread blocks and the runtime does not. The price is GHC's whole RTS, scheduler and GC compiled into linear memory ([Haskell runtime §3](../languages/haskell/runtime.md#webassembly-backend)).

```haskell
-- Haskell wasm backend (real, GHC 9.14 guide §15.6.2): a JS promise consumed in direct style
foreign import javascript safe "const r = await fetch($1); return r.text();"
  js_fetch :: JSString -> IO JSString
```

### Checkers as runtimes: one model, several evaluators

Added with Batch B. TLA+/Quint and P never run in production; their "runtime" is the set of engines that evaluate a model, and Rosette (Racket) and Cedar run a language's own interpreter or executable model for verification. These are the inputs closest to what `crates/symbolic` is: one model handed to an interpreter, a search, an SMT encoding and a prover ([§12.1](#121-one-semantics-four-engines-three-backends)).

| Engine | What it does with the program | What it stores | Where the engines disagree or fail |
| --- | --- | --- | --- |
| [TLC](../languages/tla/runtime.md#tlc) | Java interpreter over SANY's tree; breadth-first search; decides which `x' = e` are assignments while evaluating; Java overrides for standard modules | 64-bit fingerprints (off-heap or disk), a disk-backed queue, checkpoints | `RandomElement(S) = RandomElement(S)` can be FALSE; ints above 2^31 − 1 unsupported; fingerprint collisions make "exhaustive" probabilistic |
| [Apalache](../languages/tla/runtime.md#apalache) | No evaluator: finds one assignment per variable per symbolic transition, inlines every operator, rewrites to SMT over "arenas" of cells | The solver's state | Fails when static assignment finding fails; recursion dropped; `Cardinality` is O(n²) constraints |
| [Quint](../languages/tla/runtime.md#quint) | TypeScript front end; Rust-closure evaluator (default since 2026) for simulation; Apalache, TLC and Lean (Veil) as back ends | Simulator traces | A second evaluator's bugs: i64-only integers for a while; sets with different representations hashed differently (`Set(1.to(3), Set(1, 2, 3)).size()` returned 2); `getOnlyElement` differs between Apalache and TLC |
| [warpspec, everystate](../languages/tla/runtime.md#the-2026-wave-of-new-checkers) | Rust: interpreter, Cranelift JIT and GPU (warpspec); interpreter in Wasm (everystate) | All states in memory (everystate, 25–45 bytes each) | "Unsupported constructs stop with an error instead of returning a wrong result" (warpspec); these are what `crates/symbolic`'s `tla` engine runs |
| [PChecker](../languages/p/runtime.md#how-execution-is-controlled-for-checking) | Generated C# on a controlled runtime: one machine at a time, a strategy picks the next at each scheduling point | A `.schedule` file that replays the run | Replays only while all nondeterminism goes through the checker; PEx (Java, stateful), PVerifier (UCLID5) and PObserve (logs) are separate backends of the same IR |
| [Rosette's SVM](../languages/racket/rosette.md#4-symbolic-evaluation-lifting-the-interpreter) | The language's own interpreter run on symbolic values, merging by type at every join | Terms and symbolic unions | Unlifted constructs escape to the concrete interpreter "which may silently give wrong answers" |
| [Cedar's Lean model](../languages/cedar/runtime.md#5-bindings-and-other-implementations) | The executable specification, compiled natively and run as a test oracle against the Rust engine | — | Two implementations to keep equal; the Go reimplementation is outside the differential tests *(analysis on the page)* |

P's controlled runtime is the cheapest answer in the inputs to "where may a scheduler interleave?": only at creates, sends, receives and halts, sound because a machine's private steps commute with everyone else's ([P overview, question 6](../languages/p/assessment.md#questions-it-raises)).

```csharp
// P (real, ControlledRuntime.cs call sites): the only points where another machine may run
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Create);   // new
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Send);     // send
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Receive);  // dequeue / receive
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Stop);     // halt
```

What the inputs show *(analysis)*: every multi-engine ecosystem in Batch B has documented disagreements between its engines, and the fixes are differential: FuzzTLA ran ten TLA+ tools against each other and reported 110 issues in TLC, Apalache, SANY and Manyan between August and December 2026; Cedar tests Rust against Lean nightly. The ITF trace format that crosses between the TLA+ tools does not make encodings canonical, which is the property Quint's set-hashing bug lacked.

### Evaluators whose result is a plan

Added with Batch C. Nix and CUE are the two inputs whose program never runs in production: evaluation produces data that something else acts on. That is the shape of Alchemy's deploy stage today (TypeScript evaluated at plan time, a plan applied by the engine), so their evaluators are the nearest evidence on what a deploy-stage runtime costs.

| | Nix | CUE |
| --- | --- | --- |
| What evaluation produces | Derivations (`.drv` files in the store): a build plan | Concrete data (JSON, YAML, …) or a `cue.Value` for Go code |
| Who acts on it | The store daemon builds in a sandbox; activation scripts change the running system ([Nix effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation)) | `cue cmd` runs tasks (`exec.Run`, `http.Do`, `file.Append`) as their inputs become concrete, re-evaluating after each ([CUE effects §3](../languages/cue/effects.md#3-the-tooling-layer-commands-and-tasks)) |
| Evaluator | Lazy tree-walking interpreter over 16-byte values on a conservative GC; Snix: bytecode VM | Graph unification over vertices; a dependency-driven task scheduler |
| Where cost blows up | Evaluating NixOS or all of Nixpkgs: memory and time; a steady stream of 5–20% fixes (16-byte values, parallel marking, mimalloc) | Late binding re-evaluates referenced expressions per use; disjunctions multiply; "Billion Laughs" was exponential until structure sharing made it 203 unifications |
| Sharing | Thunks shared in bindings, not across calls; the 2006 "maximal laziness" memo table did not scale | Structure sharing of unmodified references, "all or nothing"; pure, non-recursive calls memoised per call site |
| Caching across runs | Flake evaluation cache keyed by the locked flake's fingerprint, top-level attributes only; "Intermediate results are not cached" | None across runs |
| Mixing stages | Import from derivation blocks evaluation on a build; Hydra and Nixpkgs forbid it; dynamic derivations move the dependency into the store instead | Tasks discovered during evaluation; dataflow only, cycles rejected |

```cue
// CUE (real, `cue help commands`, abridged onto fewer lines): effects as data, ordered by what they reference
command: prompter: {
	ask: cli.Ask & { prompt: "What is your name?", response: string }
	echo: exec.Run & { cmd: ["echo", "Hello", ask.response + "!"], stdout: string }   // starts after ask
	append: file.Append & { filename: var.file, contents: echo.stdout }              // starts after echo
}
```

What the two show *(analysis)*: an interpreted, lazy or late-bound planning language makes evaluation cost a first-order user problem at infrastructure scale, and both projects are still buying it back piecemeal. Neither memoises evaluation at definition granularity across edits; the Nix runtime page names "memoise evaluation by content hash at definition granularity" as what Nix lacks, which is the content-addressed codebase's natural cache key. Both keep the plan-then-act boundary strict, and both found a need to cross it (IFD, task discovery) and fenced the crossing in, which is the same question Alchemy answers with `Output<T>` ([Nix effects §4](../languages/nix/effects.md#import-from-derivation-mixing-two-stages)).

---

## 6. Compilation pipelines and IRs

### 6.1 Pipelines side by side

```
Lean     elaborate ─► erase types+proofs ─► LCNF ─► IR (RC + reuse explicit) ─► C ─► clang  | IR interpreter in editor
Rattle   AST ─► typed body ─► MIR (formal sem.) ─► quick | O3 (Mid→Low) | baseline ─► x86 bytes
           └─ borrowck → derivation → proof terms → AnTT checks ─┘   (search untrusted, check proved)
Bend 2   check ─► flatten (tail / cut f$k / fork f$j, λ→f$c) ─► share+borrow inference ─► one C worklist
           └─ same flattened defs ─► JS (trampolines, forks sequential)
Vine     parse ─► resolve (TIR) ─► finder ─► distill (VIR, stacked flow graph) ─► normalize ─► analyze
           ─► specialize ─► emit one Ivy net per stage ─► (Hedera) vi:* → ivm:* ─► IVM
Scala    typer ─► TASTy ─┬─ class files (JVM)
                         ├─ .sjsir ─► linker (DCE) ─► ES modules | Wasm
                         └─ NIR ─► LLVM
Unison   typecheck ─► ANF ─► interpreter | .uc bytecode | LLVM ORC JIT per function (exit to interp)
C#       source ─► CIL + metadata ─► verify ─► JIT per method  | Native AOT (trim, no Emit)
Python   AST ─► bytecode ─► specializing interp ─► Tier 2 µops ─► copy-and-patch JIT
Zig      sema (decl-level deps, acyclic) ─► self-hosted x86_64 / wasm | LLVM 22
Ship     self-hosted from seed.ll.gz ─► Facts pass ─► LLVM | Ecma (JS) | JVM .class | WebGL
Blood    files ─► store (blood load) ─► check: types, ownership, prover ─► BIR (ownership re-checked) ─► textual LLVM IR ─► libLLVM
           | direct x64/arm64 (dev builds, test JIT) | BIR VM (fibers, tapes, search)   (stage order inferred; source private)
Wing     parse (tree-sitter) ─► closures → classes ─► typecheck (+JSII) ─► lift ─► JSify ─► preflight.cjs + inflight.*.cjs
           └─ run preflight.cjs in Node ─► construct tree ─► platforms ─► lift + esbuild per host ─► Terraform | CFN | simulator.json
           (wingc itself is wasm32-wasi inside the Node CLI and the LSP)
Rust     (queries, memoized) AST ─► HIR ─► THIR ─► MIR (borrowck, const eval, Miri, verifiers) ─► LLVM | Cranelift | GCC
Swift    AST ─► SILGen (raw SIL, OSSA) ─► mandatory passes (move check, exclusivity, isolation) ─► optimizer ─► IRGen ─► LLVM
Hylo     AST ─► typed AST ─► raw Hylo IR ─► refine (lifetimes, init, exclusivity, yield coherence) ─► optimize
           ─► depolymorphize (monomorphize | existentialize) ─► LLVM (subscript decomposition here)
Vale     Scala Frontend ─► .vast ─► Midas (C++, region module per strategy) ─► LLVM ─► clang link
Koka     typed Core ─► shared optimizer (inline, specialise, TRMC, monadic translation) ─┬─ Perceus + reuse ─► C11 ─► clang | emcc (wasm)
                                                                                     └─ ES modules (no RC)
OxCaml   Typedtree (types, modes, kinds) ─► Lambda ─┬─ bytecode ─► ocamlrun | js_of_ocaml | wasm_of_ocaml
                                                   └─ Flambda 2 ─► Cmm ─► Cfg ─► asm | -llvm-backend (experimental)
ATS      patsopt: typecheck + constraints ─► erase proofs ─► templates ─► C99 ─► gcc   | patsopt -d | atscc2js ─► JS
Move     source + specs ─► move-model ─► stackless bytecode (optimizer, prover) ─► .mv ─► on-chain verifier ─► VM
SPARK    GNAT front end ─┬─ gnat2why ─► Why3 ─► SMT          (one tree for prover and compiler)
                         └─ GCC back end | GNAT-LLVM
Effekt   Namer ─► Typer ─► capability passing ─► Core (optimize, monomorphize) ─┬─ CPS ─► JS | Chez
                                                                              └─ Machine ─► LLVM IR ─► clang + libuv
Idris 2  PTerm ─► TTImp ─► elaborate ─► TT (0/1/ω) ─► linearity, coverage ─► .ttc ═ link ═► CExp (no quantities)
           ─► inline, CSE, %transform, Nat→Integer ─► Lifted ─► ANF ─► VM ─► Chez | Racket | Gambit | RefC (C) | JS
Agda     parse ─► nicify ─► scope ─► type check (trusted) ─► internal (.agdai) ─► treeless (ANF) ─► GHC | JS | agda2hs | λ□
Rocq     parse ─► elaborate (tactics, untrusted) ─► kernel ─► .vo ─┬─ extraction plugin ─► OCaml | Haskell | Scheme
                                                                    └─ MetaRocq erasure (verified) ─► λbox ─┬─ Malfunction ─► OCaml back end
                                                                                                          └─ CertiRocq λANF ─► Clight ─► CompCert | Wasm
F*       desugar ─► elaborate (untrusted) ─► Core + Z3 ─► .checked ═ Custard (whole program, monomorphize, erase, eff lattice)
           ─► OCaml | F# | C (no runtime) | Cherry (C + RC) | .krml ─► KaRaMeL ─► C | Rust | plugin
Dafny    resolve ─► verify (Boogie ─► Z3) ─► erase ghosts ─┬─ single pass ─► C# | Java | JS | Go | Python | C++ source + runtime
                                                         └─ Dafny IR ─► Rust generator (written in Dafny) ─► Rust + runtime crate
Cedar    text | JSON ─► AST ─► validate (optional) ─┬─ tree-walking evaluator ─► Allow/Deny
                                                   └─ symbolic compiler ─► SMT-LIB ─► cvc5
TLA+     .tla ─► SANY ─┬─ TLC (interpret, BFS, fingerprints)
                       └─ Apalache: types ─► inline ─► transitions ─► SMT     | Quint: .qnt ─► JSON IR ─► Rust evaluator | Apalache | TLC | Veil
P        ANTLR ─► type check ─► IR (Clone/Move explicit) ─► C# (PChecker) | Java (PEx, PObserve) | UCLID5 (PVerifier)
Haskell  parse ─► rename ─► typecheck ─► Core (simplify, specialise, RULES; Core Lint) ─► STG ─┬─ JS backend
                                                                                             └─ Cmm ─► NCG | LLVM | wasm32-wasi | C
Racket   read ─► expand (phases) ─► linklets ─► schemify ─► Chez Scheme ─► machine code (.zo)
Ur/Web   parse ─► elaborate ─► Core (modules gone) ─► Especialize, Unpoly, Rpcify (sides), Tag (URLs) ─► Mono ─► Fuse
           ─► Cjrize (fails on a remaining closure) ─► Prepare (SQL) ─► C + runtime    | client code ─► JsComp ─► page JS
Links    parse ─► desugar ─► typecheck ─► typed desugar ─► ANF IR ─┬─ CEK interpreter (server)
                                                                  ├─ CPS JS (client)    ├─ SQL (at run time)    └─ WasmFX (branch)
PureScript CST ─► AST ─► typecheck ─► CoreFn ─┬─ CoreImp ─► JS (ES modules)
                                              └─ corefn.json ─► purs-backend-es | purerl | purescm | Lua | Go/C++
Elixir   expand macros ─► types ─► Erlang abstract format ─► Core Erlang ─► BEAM SSA ─► .beam (validated) ─► BeamAsm at load
Julia    parse ─► macros + lowering ─► untyped IR ═ per new type tuple ═► infer ─► typed SSA ─► LLVM ─► machine code in-process
           | package images cache it, invalidated at load | --trim ─► static executable (experimental)
Terra    Lua text ─► Lua chunk (AST constructors) ─► specialize + typecheck (eager, in Lua) ─► typed ASDL
           ─► LLVM IR (lazy) ─► MCJIT in the same process | saveobj ─► .o / .so / exe (no Lua)
Nix      parse ─► AST ─► lazy eval ─► .drv ─► daemon: sandboxed build ─► store objects ─► activation (imperative)
CUE      parse ─► adt ─► unify (scheduler, structure sharing, closedness) ─► export ─► JSON | YAML | …   | cue cmd: tasks by dataflow
Flix     lex ─► parse ─► … ─► Typer (Boolean unification) ─► Stratifier ─► TreeShaker ─► monomorphize ─► ClosureConv
           ─► EffectBinder ─► TailPos ─► Eraser ─► JVM classes
```

### 6.2 What is the portable artifact?

| Artifact | Language | Typed? | Versioned? | Carries |
| --- | --- | --- | --- | --- |
| TASTy | Scala 3 | Fully typed tree | Yes (`28.x`, read by later minors) | Input to JVM, JS, Wasm, Native, macros, IDE |
| MIR | Rattle | Typed, formal semantics, quoted into AnTT | — | What theorems are about and what the backend compiles |
| Ivy (Vine-system) | Vine | Untyped net; structured names `path#payload[children]` encode specialization | — | One net per stage; lowered per runtime |
| `.uc` bytecode / `Code` | Unison | By hash | Same UCM version required | Program + dependencies |
| CIL + metadata | C# | Yes (reified generics) | — | Everything reflection sees |
| Flattened defs | Bend 2 | Post-check | — | Feeds both C and JS printers |
| Bytecode | Python | No | "No guarantees" across versions | — |
| `preflight.cjs` + `inflight.*.cjs`, then synthesized output | Wing | No (plain JS) | — | Preflight program; per-class inflight factories over their captures; after synthesis, Terraform/CFN/simulator JSON plus one bundle per host |
| MIR | Rust | Typed CFG | No stable format; same compiler version required (no stable ABI) | What borrowck, Miri, Kani, Creusot, Prusti, Flux and Aeneas (via Charon) read |
| `.swiftinterface` + `@inlinable` bodies; serialized SIL for Embedded | Swift | Yes | Module stability since 5.1; library evolution | Resilient ABI; bodies for cross-module specialization |
| `.hylomodule` | Hylo | Sources + typed ASTs + refined IR | — | Everything a client compiles against |
| `.kki` interfaces carrying Core | Koka | Typed Core | — | Inline/specialisable definitions across modules |
| Bytecode (`.cmo`) | OCaml / OxCaml | No | Per compiler | Input to the interpreter **and** to js_of_ocaml / wasm_of_ocaml |
| `.mv` bytecode + metadata | Move | Yes (typed stack machine) | `VERSION_10`; on-chain compatibility checks on upgrade | Published, **re-verified by the receiver**, stored, executed |
| Final AST `.vast` | Vale | Post-monomorphization | — | Frontend-to-backend hand-off; TestVM interprets it |
| `.ttc` (checked module) and `CExp` (backend contract) | Idris 2 | `.ttc` typed; `CExp` untyped, no quantities, `ConInfo` shape hints | TTC version separate from the compiler version | Definitions loaded lazily; `CExp` is all a new backend sees |
| `.agdai` interface; treeless terms | Agda | Interfaces typed (case trees, hash-consed sharing); treeless untyped | Per Agda version | Input to every backend plugin, including third-party executables |
| **λbox** (λ□) | MetaRocq, consumed by CertiRocq and Peregrine; **emitted by Agda's agda2lambox** | Untyped (a typed variant for Rust and Koka targets) | — | The one erased IR in the inputs shared by two provers' pipelines, with verified compilation behind it |
| `.vo` | Rocq | Checked terms, `Marshal`ed, with a digest per library | Refuses a dependency compiled differently ("makes inconsistent assumptions") | Re-checkable by `rocqchk` without the elaborator; deserialization was not validated (a critical bug) |
| `.checked`; `.cui` units | F* | Typed | — | Whole-program extraction reads `.checked`; units carry generic code "as *source*", instantiated where used |
| `.doo`; the Dafny IR | Dafny | Verified library with its options; typed IR for the Rust backend and the CakeML work | — | Mixing incompatibly verified code is an error |
| JSON IR; ITF traces | Quint / TLA+ tools | IR typed (types and effects maps); traces as tagged JSON | ITF ADR-015 | Front end to every back end; counterexamples between tools |
| Core; bytecode libraries (10.0) | Haskell | Core fully typed (System FC) | Per GHC version | Optimisation, plugins, Core Lint; bytecode lets GHCi/TH skip native codegen |
| Linklets in `.zo` | Racket | Untyped; imports and exports are *variables* | Machine-independent mode converted at load | One linklet per phase, so compile-time code is never loaded at run time |
| **CoreFn** (JSON) | PureScript | Untyped lambda calculus: no effect, type or dictionary nodes | Yes: "a breaking change to that format is reflected in the project version" | The only input to five independent backends (optimised ES, Erlang ×2, Chez, Lua, Go/C++) built with no compiler changes |
| Erlang abstract format; `.beam` | Elixir (and every BEAM language) | Untyped terms; `.beam` code checked by `beam_validator` | The abstract format is the recommended stable interface; Core Erlang primops "can be added, deleted, or changed in any major release" | Code, atoms, literals, funs table (the `Index` a shipped closure names), debug info |
| System and package images | Julia | Native code + serialized heap | Per Julia version and configuration; validated against the method table at load | "only an approximation" of shared libraries: loadable only from Julia; invalidated code recompiles on first use |
| Typed AST (ASDL) | Terra | Typed | Not a public format | Shared by the compiler and DSL authors; "no binary format for combined Lua-Terra code" |
| Store derivation (`.drv`), NAR | Nix | Untyped build steps; NAR a canonical file-tree encoding | ATerm text; experimental JSON | A plan step named by the hash of its inputs; a built closure shipped by hash |
| Source package (`.fpkg`, "a zip-file of the source code") | Flix | Source | Lock files record effect signatures | Whole-program compilation needs every dependency's source |
| ANF IR | Links | Typed, re-checkable after desugaring | — | Interpreter, JS, SQL and WasmFX consumers; IR variable numbers double as code identity at run time |
| None | Ur/Web | — | — | The whole program is recompiled from source; there is no separately compiled unit |

### 6.3 Proof facts feeding codegen

```ship
// Ship (real): Facts pass proves 0 <= i < len and no overflow → bounds/overflow checks dropped
while i < len { total := total + Std.Array.at(items, i); i := i + 1 };
// `if d > 0 { n / d }` lowers to `sdiv`
```

| Who | What gets removed | Proofs visible to users? |
| --- | --- | --- |
| Ship | Bounds, overflow, divide checks | No (`DeclProofs`, compiler-internal) |
| Bend 2 | Checks the type system already guarantees | No |
| Blood | Bounds, overflow, refined-type and `requires` checks, discharged from dominating guards by what looks like a difference-constraint solver, not SMT (Inferred, medium); unproved checks stay as traps, a proved violation is a compile error (Real) | Report only: `blood profile --prove` (Real CLI); the site's "3 checks proved away · 0 runtime traps" is Claimed |
| Lean | Subtypes and `Fin` erased to the bare value; proofs → `lean_box(0)` | Proof irrelevance |
| Rattle | `a + b`, `a[i]`, casts become goals instead of runtime checks | Yes, as obligations |
| SPARK | All run-time checks: proof of absence of run-time errors (silver) lets the program be built with `-gnatp`; the "light" runtime drops exception propagation; ignored ghost code must be absent from the binary (`nm … \| grep ___ghost_`) | Yes: per-check report, plus a written assumption list ([runtime](../languages/spark/runtime.md#1-compilation-pipeline)) |
| ATS | Proofs, indices and views erased before C; DML-style static bounds removed run-time checks | Proofs are user-written values left of `\|` |
| Rust | Debug overflow checks are MIR `assert`s; release wraps unless `overflow-checks = true` | No; external verifiers see the `assert`s as obligations |
| Idris 2 | Everything at quantity 0 (types, indices, proofs); erased constructor fields removed, erased arguments a placeholder; a type kept at ω survives (on JS, an object whose `h` names the type) | Yes: quantities in signatures, "m is not accessible in this context" |
| Agda | Four mechanisms: `@0`, irrelevance, `Prop`, and automatic forcing plus **erasable types** (single-constructor types with erasable fields, such as `≡` and `Acc`: calls returning them and matches on them are dropped) | `@0` and `.` in signatures; forcing and erasable types are automatic and guaranteed only by "at least some" backends |
| Rocq | `Prop` proofs and types; singleton inductives (`sig`) unwrapped to their content | By sort: a proof in `Prop` cannot decide data |
| F* | Ghost code, `GTot` results, `erased`, `squash`, `unit`; a `requires` binder dropped with its argument, so "the ABI of a function with a `requires` clause is unchanged"; Custard's `E_Ghost < E_Pure < E_Impure` decides what may be dropped | Yes, as effects; a misclassified call is a silent miscompilation (custard.md §7.3) |
| Dafny | Ghost variables, lemmas, specs; `expect` keeps a check at run time | Ghost inference rejects flows into compiled code |
| P (2013) | Ghost machines (the test environment), "erased during compilation to executable code; a type system ensures that the erasure is semantics preserving" | Historical: today's backends generate no executable code |
| Haskell | Types and dictionaries become explicit in Core; demand analysis passes strict arguments unboxed | No; `inspection-testing` checks optimiser output after the fact |
| Ur/Web | Purity and effect classes justify moving a query to where its result is used (reads commute with page writes), running any pointer-free sub-computation in its own region, skipping `strdup` of query strings, skipping `BEGIN`/`COMMIT` for single-query handlers, and inserting CSRF checks only where a handler reads a cookie and has effects | No; whole-program analyses ([runtime §2](../languages/urweb/runtime.md#page-handler-classification)) |
| Links | The `wild` effect: a query body without it is guaranteed to normalise to one SQL query; with it, the program is rejected | Yes, as arrows (`->` tame, `~>` wild) ([tiers §8](../languages/links/tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect)) |
| Flix | Purity reflection resolved during monomorphization picks a parallel or lazy implementation; region effects erased to `IO`/`Global` | Effects in signatures; no run-time check remains |
| Julia | Inferred `:consistent`, `:effect_free`, `:nothrow`, `:terminates` let the compiler constant-fold and delete calls; `@assume_effects` asserts them unchecked (undefined behaviour if wrong) | No; users cannot rely on inferred effects as types |

### 6.4 Incrementality

Zig made declaration-level incremental analysis work by making the declaration dependency graph acyclic (0.16); still opt-in, paired with `--watch`. Rattle passes items "a stage at a time" because "all the passes have more code than a processor's caches hold". Rattle's quick specializer "usually costs about as much as copying the code".

Rust's rustc is organized as memoized **queries** cached on disk, "not … a series of passes", which is what makes its incremental compilation and IDE work possible; parsing, expansion and name resolution are still whole-program. Compile time is still its most reported cost: in the 2025 survey "55% of respondents have to wait more than ten seconds for a rebuild" ([Rust runtime §12](../languages/rust/runtime.md#12-compile-time-evidence)). Monomorphization drives much of it, and the 2026 "polymorphic code generation" goal proposes Swift's and Hylo's answer, "monomorphic data, polymorphic code" with a hidden vtable per type parameter. Swift and Hylo compile generics once with run-time type witnesses (size, alignment, witness tables) and specialize only when the body is visible; Hylo's paper calls existentialization "competitive" with monomorphization ([Hylo runtime](../languages/hylo/runtime.md#depolymorphization)). Effekt and Embedded Swift go the other way: whole-program, monomorphize everything, no separate compilation of generics.

Batch B adds three more whole-program designs. F*'s Custard starts from named entry points and "Nothing unreachable is ever looked at"; specialization is bounded (`--custard_max_specializations`, default 10,000; the whole compiler needs about 1,100), and separate compilation arrived later as units in which generic code crosses the boundary as source, like C++ templates ([F* runtime §2](../languages/fstar/runtime.md#2-custard-one-whole-program-extractor)). Idris 2 compiles whole programs by default; incremental code generation exists only for Chez and "produces slower executables". Racket goes the other way: per-module `.zo` files with one linklet per phase, so a module's compile-time code is never loaded when only its run-time code is needed, and cross-module inlining works because a definition is constant unless its module `set!`s it ([Racket runtime §8](../languages/racket/runtime.md#8-startup-loading-and-modules)).

Batch C adds two more whole-program compilers and two runtimes that refuse whole-program optimisation. Ur/Web must see the whole program to remove closures and polymorphism; a 600-line application on its UI library "takes about 30 seconds to compile for production use" (ICFP'15). Flix requires "all code to be available at compile-time" and distributes packages as source, which buys monomorphization, purity reflection and source-level security checks of dependencies, at the cost of recompiling every dependency. The BEAM does no cross-module inlining by default "because any module may be reloaded" ([Elixir runtime §1](../languages/elixir/runtime.md#optimizations-relevant-to-a-functional-language)), and Julia compiles per call site's type tuple and then has to undo compiled code when a new method changes what a call would dispatch to (§6.5). PureScript's `purs-backend-es` optimiser is "currently not incremental" and is recommended for production builds only.

### 6.5 Code generated, specialized or replaced while the program runs

Added with Batch C. Three inputs compile or load code after the program has started, and each states a rule for which version of the code a running computation sees. That rule is the run-time counterpart of the deploy-stage question design.md §8 asks: when a later stage defines new code, what may already-compiled code assume?

| Mechanism | Who | What triggers new code | What running code sees | Cost |
| --- | --- | --- | --- | --- |
| Specialization per concrete argument-type tuple, JIT | [Julia](../languages/julia/runtime.md#3-jit-latency-system-images-and-package-images) | The first call with a new type tuple | Compiled code records the **world age** range in which it is valid; a task runs in a fixed world and sees new methods only at top level or through `invokelatest` | "Time to first X"; caches (system and package images) that must be **invalidated** when a later-loaded package adds a more specific method; static compilation (`--trim`) only for code with no dynamic dispatch |
| Generate, compile and run in one process | [Terra](../languages/terra/runtime.md#2-compilation-is-lazy-explicit-or-saved) | Lua defines a Terra function; LLVM compiles it on first call | The function's body as it was when Lua defined it: "powN still computes the 4th power" after `N` changes | LLVM `-O3` per function; MCJIT "can't free individual functions"; a saved object file may contain addresses from the generating process |
| Hot code loading, two versions per module | [BEAM](../languages/elixir/runtime.md#6-hot-code-loading) | Loading a new `.beam` | Fully qualified calls go to the current version; a running process and every local fun stay on the version that created them; loading a third version purges the oldest and kills processes still in it | Every module boundary is a late-bound call; `code_change/3` to migrate state; Elixir releases do not support hot upgrades ("rarely a viable option") |

```julia
# Julia (real, manual "World age", abridged: the @show lines removed): a method defined at run time is not visible to the running task
julia> begin
           Core.eval(@__MODULE__, :(f() = 1))
           f()
       end
ERROR: MethodError: no method matching f()
The applicable method may be too new: running in current world age 38452, while global world is 38453.
```

The Julia invariant, in its manual's words: "Julia may assume that the world age does not change within the execution of an ordinary function … This is the key invariant that allows Julia to optimize based on the current state of its global data structures". *(analysis)* The three rules are one idea at three granularities: code runs against a snapshot (a world, a function body fixed at definition, a module version), and crossing to newer code is an explicit act (`invokelatest`, redefining in Lua, a fully qualified call). Julia's invalidation shows what open definitions cost when a snapshot must be shared by cached code: any package can change what an existing call means. The Julia runtime page draws the conclusion that a content-addressed codebase with closed definitions avoids that class of invalidation by construction.

---

## 7. Multi-target precedents (native + JS)

| Language | Targets | How parity is handled | What diverges |
| --- | --- | --- | --- |
| Ship | LLVM, interpreter, JS (`Ecma`), JVM, WebGL | `ship test --mode both`; `Std.Machine` builtins have LLVM, interpreter and JS lowerings "checked for parity"; byte-identical `#observe` | WebGL lowering mechanism unverified |
| Scala 3 | JVM, JS, Wasm, Native | TASTy as common input | "Ports that differ at the edges (reflection, threads, `Array`)"; Wasm: no `@JSExport`, single module |
| Bend 2 | C, CUDA, Metal, JS | Same flattened defs | F32 NaN, 2^24 share cap on C only, unbalanced `Array` trap; JS sequential, over host GC; "proofs are about the theory, and backends can still disagree" |
| Zig | Every target from every host | Ships libc sources; `@import("builtin")` as comptime constants | Self-hosted backends lag LLVM (SPIR-V ~49%) |
| Blood | LLVM (Apple, Linux, Windows triples), direct x64/arm64 emitter, BIR VM, wasm32 | `blood test --engine vm\|native\|release\|guarded` picks the engine for a run, so one suite can run on each | No JS; tapes, search and trace run only under the VM, and a native run tests no interleavings; recursive enum cells fall back from the direct emitter to LLVM |
| Wing | One language target (JS); synthesis platforms `sim`, `tf-aws`, `tf-gcp`, `tf-azure`, `awscdk` | A platform picks each resource's implementation; a generated compatibility matrix tracks per-method support; the `sim` platform is a second, local target that enforces lift-derived permissions | GCP/Azure partial ("Not all Wing code that compiles for the simulator will compile for GCP"); least privilege on GCP/Azure in open issues; simulator fidelity gaps (#7276 queue redelivery fixed in 2026) |
| Koka | C (native), Wasm (the same C via Emscripten), JS (ES modules) | One optimised Core for every backend, evidence-passing translation included; `extern` gives one implementation string per backend; conditional imports pick a module per host (`[host=libc\|jsnode]`, `[host=jsweb\|wasmweb]`) | No Perceus, no reuse and no TRMC context paths on JS; `int` is `BigInt` with small-int fast paths on JS; tasks run sequentially on JS |
| Effekt | JS (default), LLVM, Chez Scheme ×3 | One Core; CPS for JS/Chez, Machine IR for LLVM; the stdlib declares which modules run where, and v0.84–0.85 "establish a contract across backends" for `process` and `network` | `Int` a double on JS, `i64` on LLVM, fixnum on Chez; `genericShow` JS/Chez only; re-entrant resumption panics only on LLVM; GC vs RC |
| OCaml / OxCaml | Native (Flambda 2 / Cfg), bytecode, JS (`js_of_ocaml`), WasmGC (`wasm_of_ocaml`), readable JS (Melange) | JS and Wasm compile **bytecode**, so every language feature crosses; OxCaml kinds already mark `immediate64` as not guaranteed immediate on JS | `int` 32-bit on JS vs 63-bit native; marshalling, polymorphic comparison and hashing "can yield results different"; effects need CPS or engine support; Melange lags features (effects disabled) |
| Rust | Native (tiered), Wasm (tier 2 family) | One MIR; Wasm is just another target | No JS: JS is reached as Wasm + `wasm-bindgen` glue; strings copied and transcoded per call, lossy on unpaired surrogates; JS-held Rust closures must be freed by hand or by finalizers |
| Swift | Apple, Linux, Windows, Android, Wasm, Embedded | Same SIL/LLVM pipeline; Embedded is a subset (no reflection, full specialization) | No JS: JavaScriptKit/BridgeJS on Wasm; closures passed to JS need manual `release()` |
| ATS | C (ATS2), JS/PHP/Python/Erlang/… via `atscc2*`; ATS3: JS, Python, Scheme, Perl, Ruby, C in progress | ATS2: separate tools re-parse patsopt's C-like output, each with its own runtime library; ATS3 bootstrapped through its JS backend | Different prelude per target; pointer- and view-based code does not port; no TCO on Python |
| Idris 2 | Chez (default), Racket, Gambit, RefC (C), Node, browser JS | One untyped `CExp` for every backend; `%foreign` picks the first specifier a backend understands | `Int` 32-bit `Number` on JS (it used to be a 64-bit `BigInt`); `fork` has no JS implementation; incremental builds and profiling only on Chez/Racket; RC and reuse only on RefC |
| Agda | GHC (default), JS, agda2hs (Haskell source), agda2lambox (→ Peregrine: Wasm, C, LLVM, Rust …) | One treeless IR; built-ins re-implemented per backend | GHC lazy vs JS strict; `Float` primitives had JS-only bugs; the standard library's `IO` has no JS pragmas, so it does not run on JS |
| Rocq | OCaml, Haskell, Scheme by extraction; C and Wasm by CertiRocq | Extraction per language; CertiRocq has its own proofs per backend | Extracted Haskell lazy, OCaml strict; `Extract Foreign Constant` and callbacks only for OCaml; no JS except through OCaml's tools |
| F* | OCaml, F#, C (direct, no runtime), Cherry C (RC), KaRaMeL C and Rust | One monomorphized Custard IR; target-tagged implementation files with a `-model` version that may not `assume` (checked in CI) | The direct C backend rejects closures, exceptions, `Prims.int` and recursive types; Rust extraction "optimistic" (a later use of an earlier offset throws at run time); **no JS** |
| Dafny | C#, Java, JS, Go, Python, Rust, C++ | Same verified program, one runtime library per target; differential "uniform backend testing" | Arrays over 2^31 not representable on some targets; auto-initialization differs per run and target; extern equality must be identity or "a set of two objects that were proved distinct can have only one element at run time" |
| Cedar | Rust, Wasm (for JS/TS), Java (bindings), Go (reimplementation) | Rust vs Lean by differential testing; Go outside it | A second implementation (Go) not covered by the Lean-vs-Rust testing *(page's analysis)* |
| Haskell | Native (NCG, LLVM), JS (from STG), wasm32-wasi | One compiler per target build; both web backends "technology preview" | Separately built GHCs for JS and wasm; 64-bit integers as two JS numbers; libraries with C need JS replacements; wasm runtime single-threaded |
| Racket | Native via Chez; machine-independent `.zo` | — | **No JS** in the distribution; RacketScript lacks tail calls, continuations, contracts and the numeric tower |
| Ur/Web | Native C server + browser JS, from one program | One type checker; the compiler decides each function's side by reachability and turns client→server calls into RPCs | Two memory models: regions on the server, the JS GC on the client; the "too higher order" restriction applies only to the server; side errors arrive late, from a separate analysis ([tiers](#one-program-several-machines-at-once-tiers)) |
| Links | Interpreter (server), CPS JS (client), SQL (database), WasmFX (branch) | One typed IR; `client`/`server` annotations, defaulting to "both" | `Int` is an OCaml `int` on the server and a JS number on the client ("different answers on the two tiers past 2⁵³"); shallow handlers server-only; HTML and database primitives missing on Wasm |
| PureScript | JS (first party); Erlang, Chez, Lua, Go/C++ (community, from CoreFn) | Each backend supplies its own FFI files for the core libraries; the lazy-initialisation rule is one of the few semantics written down for backend authors | The JS value model is the semantics (32-bit `Int`, UTF-16 strings, `__proto__` labels); the registry has no metadata for non-JS backends yet |
| Elixir / Gleam | BEAM; Gleam (a different language) also JS | Gleam: per-target `@external(erlang, …)` / `@external(javascript, …)`; "a function with an external for only one target causes a compile error when used on the other target (unless a Gleam fallback exists)" | Processes, links and supervision do not exist on Gleam's JS target; ints are JS numbers there |
| Julia | Native CPUs, GPUs (CUDA, ROCm, oneAPI, Metal) | GPU compilers reuse the Julia compiler with overlay method tables | GPU kernels may not allocate on the GC heap; **no JS**; Wasm only third-party, for type-stable code |
| Terra | Native, cross targets, NVIDIA/AMD/SPIR-V GPUs | One generator emits for each target through LLVM; C ABI implemented per target and fuzzed against Clang | **No JS**; saved code for distribution needs an explicit target (the JIT uses all host CPU features) |
| Flix | JVM only | — | **No native, no JS, no Wasm** |
| Nix | Build platforms, not language targets | Nixpkgs indexes each dependency by build/host/target platform; `callPackage` splices from six package sets | "Splicing … is a bit slow for cross-compiling. We'd like to do something better" |
| CUE | One Go evaluator; C, Java and the browser through cgo or Wasm | — | Every consumer outside Go pays for cgo or a Wasm build |
| Hylo, Vale | LLVM (+ Wasm for Hylo) | — | **No JS backend**; Hylo "not planned" |
| Move, SPARK | One route each (Move VM; GCC/LLVM) | — | **No JS backend** |
| Lean, Unison, Vine, Rattle | One native route each | — | **No JS backend** in any |
| TLA+/Quint, P | Analysis targets only (checkers, SMT, Lean, logs) | — | No production code at all; P generated C until 2018 |

The inputs contain no example of RC-with-reuse running on a JS backend; Bend's JS target drops to the host GC. Changed with Batch A: Koka is the closest case, and it confirms the gap rather than closing it. Its JS backend takes the same Core the C backend gets but runs no Perceus passes, so "an RC-designed Core can target a GC'd host unchanged", with reuse lost there ([Koka runtime, question 1](../languages/koka/runtime.md#questions-it-raises)). Effekt does the same (RC on LLVM, host GC on JS). Batch B repeats the pattern twice more and does not break it: Idris 2 reuses cells only on RefC and runs on the engine's GC on JS; Dafny counts references on Rust and C++ and uses the host GC on JS. F*'s Cherry has RC with reuse and no JS target. Batch C has no RC language with a JS target either; Ur/Web repeats the split one level down, with a no-GC native server and a GC'd JS client compiled from one program.

Three routes to JS appeared across the inputs through Batch A; Batch B adds two more, and Batch C two more *(analysis)*:

| Route | Who | Gain | Cost |
| --- | --- | --- | --- |
| A JS backend from a shared high-level IR | Koka, Effekt, Scala.js (TASTy), Bend 2 (flattened defs); Batch B: Idris 2 (`CExp`), Agda (treeless), GHC (STG, an operational IR) | Host GC; one Core for every backend | Two runtimes to keep equal (Koka's `hnd.c` and `hnd.js`); per-target number semantics; Agda's JS backend "not used a lot" and kept only after users objected to its retirement |
| JS from a low-level IR | OCaml (`js_of_ocaml` from bytecode), ATS2 (`atscc2js` from patsopt output) | OCaml: every language feature crosses; ATS: many targets cheaply | Non-idiomatic output; 32-bit ints (OCaml); effects need whole-program CPS analysis or engine support; ATS pointer code does not port |
| Wasm in linear memory + JS glue | Rust, Swift; Batch B: Cedar (its Rust engine as an npm package), GHC's wasm backend (the whole RTS and GC inside) | One memory model everywhere | Two heaps in the browser; copies for strings; cross-heap closures freed by hand; GHC: "uncollectable" cross-heap cycles, WasmGC unused |
| (B) High-level source plus a generic runtime library | Dafny (`A.js` + `DafnyRuntime.js`) | Every verified feature runs; one generator per target | A `BigNumber` per integer, sets and maps as arrays with linear search; no ESM, no `.d.ts`, no async; AWS's two largest users each wrote their own compiler for idiom and speed |
| (B) Through another language's JS route | Rocq (extract to OCaml, then js_of_ocaml or Melange) | Nothing to build | Two unverified hops; extraction's `Obj.magic` casts cross into JS |
| (C) JS as the primary target, with representation-transparent values | PureScript (records are objects, newtypes vanish, `Effect` is a zero-argument function, classes are dictionary arguments) | Readable ES modules, importable from JS; FFI is a sibling `.js` file; 82 KB Halogen template bundle after the ES-module switch | The JS value model leaks into semantics; curried calls cost until an optimiser uncurries them; no `.d.ts` output; FFI types unchecked |
| (C) JS as the client half of a tiered program | Ur/Web (client functions compiled, closures in pages interpreted), Links (CPS JS with RPC stubs replacing `server` bodies) | One source for both sides; calls across tiers typed within one build | Ur/Web ships an interpreter for page closures; Links bundles the whole prelude (~6,800 lines) and runs about 2× slower than its own interpreter on Chevalier's benchmarks |

Batch C also extends the Wasm-in-linear-memory route with whole virtual machines compiled to Wasm: AtomVM and Popcorn run unmodified BEAM bytecode in the browser, the way GHC's wasm backend carries its RTS, and CUE's playground is its Go evaluator compiled to Wasm.

### Dependently typed languages on JavaScript: what is erased, what is left

Added with Batch B. The goals pair dependent types with a JavaScript target. Five inputs have both a dependent or refinement type system and some route to JS, and their pages agree on the shape: erase everything at compile time, then hand an untyped program to a conventional backend.

| | Erased before JS | Route to JS | Numbers on JS | Data on JS | What the backend can still use |
| --- | --- | --- | --- | --- | --- |
| [Idris 2](../languages/idris2/runtime.md#javascript) | Quantity 0 (types, indices, proofs); linearity has nothing to emit | Own backends (`node`, `javascript`) from `CExp` | `Int`, `Int8`–`Int32`: `Number`; `Integer`, `Nat`, `Int64`: `BigInt` | `{h: tag, a1, a2}`; list/option/record shapes drop `h`; erased argument → `undefined` | `ConInfo` shape hints only |
| [Agda](../languages/agda/runtime.md#javascript-backend) | `@0`, irrelevance, types, forced indices, erasable types | Official `--js` from treeless | `BigInt` naturals | String-tagged arrays (2.9); built-in lists as JS arrays with O(n) cons and match | Nothing typed |
| [Rocq](../languages/rocq/runtime.md#5-targets-native-javascript-wasm) | `Prop` and types (`__` placeholders) | None direct; OCaml then js_of_ocaml | As OCaml's JS route | As OCaml's JS route | — |
| [F*](../languages/fstar/runtime.md#3-targets) | Ghost code, refinements, `requires` binders | **None** | — | — | — |
| [Dafny](../languages/dafny/runtime.md#4-the-javascript-backend) | Ghost code, specs, lemmas | Source-to-source to one CommonJS file | `BigNumber`; JS `number` only for newtypes proved within 53 bits or marked `{:nativeType "number"}` | Collections as `Array` subclasses with linear search; datatypes as classes with `$tag` | Range proofs pick `number` for newtypes |
| Lean 4 (for contrast) | Types and `Prop` | **None** | — | — | — |
| PureScript (for contrast: type-level programming, not dependent types) | Types, newtypes, row evidence; but type-class evidence stays as **dictionary arguments**, often nested and rebuilt at each call for `RowToList`/`IsSymbol` code | The language's own target | `Int` 32-bit (wraps), `Number` a double | Records are plain objects; ADTs are classes matched by `instanceof` (`purs`) or `{tag, _1}` objects (`purs-backend-es`) | Nothing typed; only an optional inliner removes dictionaries ([PureScript runtime §3](../languages/purescript/runtime.md#3-type-classes-are-dictionaries)) |

```javascript
// Idris 2 (real, docs "Javascript and Node Code Generators", --directive pretty):
// $0 is the HasIO dictionary, .a2(undefined) selects a method and passes the erased type, $7 is the world
function Prelude_IO_putStr($0, $1) {
 return $0.a2(undefined)($7 => Prelude_IO_prim__putStr($1, $7));
}
```

What the table shows *(analysis)*: erasure is what makes a dependently typed language cheap to put on JS (Idris 2's page: "almost no runtime"), and none of the five keeps proof facts past erasure for the JS backend to use, except Dafny's choice of native `number` for a newtype whose range is proved. That is the JS-side counterpart of §6.3's "proof facts feeding codegen", and it is the only instance in the inputs. The costs that recur are elsewhere: numbers mean different things per backend (Idris `Int`), big integers allocate (Dafny, Agda), and data shapes chosen for the compiler (`{h, a1}`, tagged arrays) are not what TypeScript callers expect; Idris 2's page asks whether records should be plain JS objects with field names instead. Changed with Batch C: PureScript is the input that answers yes (records are plain objects, so FFI and JS callers see ordinary objects), and it also shows the opposite failure: computation done at the type level by instance resolution is *not* erased, because its evidence compiles to dictionaries passed at run time.

### One program, several machines at once: tiers

Added with Batch C. Wing and Alchemy split a program by *when* code runs (deploy vs run time); Ur/Web and Links split one program by *where* it runs, at the same time: browser, server and database. Their runtime choices are the nearest precedent for a language whose Functions, Workers and frontend come from one source ([Ur/Web typed web §10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets), [Links tiers](../languages/links/tiers.md)).

| | Ur/Web | Links |
| --- | --- | --- |
| How a function's tier is decided | Whole-program reachability (`Rpcify`, `Sidecheck`) over marked primitives and FFI declarations | `client`/`server` annotation, default "both"; a run-time hint, not a type |
| A mistake found | After type checking, by a separate analysis ("Server-side code uses client-side-only identifier") | At run time (`ForbiddenClientCall`, "Cannot make alien call on the server") |
| Client → server | `rpc (f x)`, where `f` must be a named function so it gets a stable URL | An HTTP POST naming the function by IR variable id, arguments and environment as JSON |
| Server → client | Server values embedded in the page; channels | The server's continuation serialised into the response and posted back (resumption-passing) |
| Server memory per tier | Region heap, no GC | OCaml GC; none held between requests in the 2006 model |
| Database tier | Typed SQL combinators; prepared statements derived at compile time | Comprehensions normalised to one SQL query, guaranteed by the absence of the `wild` effect |
| Old pages after a redeploy | Named RPC targets keep working "if the programmer took care to keep the interfaces of all of the old remote calls the same" | Nothing names the program version; renumbered ids fail or resolve to other code ([§9.6](#96-what-a-redeploy-does-to-code-already-in-flight)) |

```ocaml
(* Links (real, core/irtojs.ml, abridged): a `server` function's body is replaced by a remote-call stub in the JS output *)
match fn_location with
| Location.Client | Location.Unknown ->
    snd (generate_computation body_env fn_body (K.reflect (Code.Var __kappa)))
| Location.Server -> return (generate_remote_call f xs_names (Code.Dict []))
```

What the pair shows *(analysis)*: both reach "one program, typed calls across machines" and both leave the tier out of the type, which is what their users and papers name as the weak point (Ur/Web's POPL'15 "most mentioned pain point"; Links' later polymorphic RPC calculi put locations into function types, unimplemented). A tier and a stage are the same kind of fact about a closure, where and when it may run, and Links' `wild` effect already uses an effect to say "this code can run on that machine", which its overview suggests as the shape of a target check for Lambda or Workers.

---

## 8. FFI, interop and trust

### 8.1 Foreign calls side by side

```lean
@[extern "lean_sha256"] opaque sha256 (data : @& ByteArray) : ByteArray   -- Lean (sketch): C ABI, unstable
```

```blood
// Blood (real, std/sys.blood): a C symbol is an operation of a service; calling it needs the service
/// `shareable`: `usleep` is POSIX MT-Safe.
@target(os = "linux", os = "macos", os = "wasm")
pub shareable extern service std.sys.SleepSys {
    fn usleep(us: i32) -> i32 = "usleep";
}
```

```python
# Bend 2 (real): one import per backend
def Clock.now() -> IO(U32):
  import "./clock.c"
  import "./clock.js"
```

```lisp
;; Ship (real): foreign JVM type with modes
(type t (opaque) (meta (escape Never) (uses Must)))
(fn open_write ((self (at (local) t)) (name String) (off Int) (len Int)) (returns OutputStream) ...)
```

```csharp
// C# 15 preview (real): the obligation propagates to callers
public static unsafe int ReadInt32(byte* source) { unsafe { return *(int*)source; } }
unsafe { int value = ReadInt32(buffer); }   // caller discharges it
```

```wing
// Wing (real): a static method bound to a JS/TS export; the types are "assumed"
class JsExample {
  pub extern "./util.js" static isValidUrl(url: str): bool;
}
```

```koka
// Koka (real, std/core/types.kk): one declaration, one implementation string per backend
pub inline extern set( ^ref : ref<h,a>, assigned : a) : write<h> ()
  c  "kk_ref_set_borrow"
  cs inline "#1.Set(#2)"
  js inline "((#1).value = #2)"
```

```ada
-- SPARK (real, ug__gen_imported_global): an imported C procedure; the contract is assumed by proof,
-- and with -gnata functional contracts on imports are also checked at run time on every call
procedure Set_Global with
  Import,
  Convention => C,
  Global => (Output => State),
  Always_Terminates;
```

```hylo
// Hylo (real, ABI.md): every C call goes through an all-pointers shim, sidestepping platform struct ABIs
@extern_c_indirect("eq_int_indirect")
fun eq(x: Int, y: Int) -> Bool
// C side: void eq_int_indirect(intptr_t const* x, intptr_t* y, char* result) { *result = *x == *y; }
```

```idris
-- Idris 2 (real, docs "FFI Overview"): one signature, one specifier per backend family; specifiers are
-- ordinary String expressions, and %foreign_impl adds one from another module
%foreign "scheme,chez:foreign-alloc"
         "scheme,racket:malloc"
         "C:malloc,libc"
allocMem : (bytes : Int) -> PrimIO AnyPtr

%foreign_impl Prelude.IO.prim__fork "javascript:lambda:(proc) => { throw new Error() }"
```

```haskell
-- Haskell JS backend (real, GHC 9.14 guide §14): the JS side is not checked against the Haskell type
foreign import javascript "((x) => { return 5; })"
  type_error :: Bool -> Bool              -- compiles, although 5 is not a valid Bool
```

```dafny
// Dafny (real, User Guide): the extern's contract is assumed; a wrapper checks it at run time
method {:extern} Random(n: nat) returns (r: nat)

method Random'(n: nat) returns (r: nat)
  ensures r < n
{
  r := Random(n);
  expect r < n;
}
```

```purescript
-- PureScript (real, language reference "FFI"): the compiler checks only that `pow` is exported by Math.js
module Math where
foreign import pow :: Number -> Number -> Number
```

```javascript
// Math.js, beside Math.purs: curried by hand to match the PureScript calling convention
export function pow(x) {
  return function(y) {
    return Math.pow(x,y);
  };
};
```

```
# Ur/Web (sketch, using the directives in manual §"The Foreign Function Interface"):
# the project file says which side each foreign function runs on and whether it has effects
ffi myLib
serverOnly MyLib.sendMail
effectful MyLib.sendMail
jsFunc MyLib.now=myNow
clientOnly MyLib.now
```

Rust (`unsafe extern "C"` blocks, since the 2024 edition, plus `cxx` bridges checked by both compilers), Swift (Clang modules, `@c`), OxCaml (unboxed C ABI with layout-version asserts), ATS (C's own data layout, no wrapping) and Effekt (`extern` per backend with declared captures) are in the [§1.3](#13-interop-serialization-verification-evidence) table and on their pages. Move has no user FFI at all: natives exist only in the framework. Batch B: Agda's `COMPILE` pragmas, Rocq's `Extract Constant` (its `nat => int` mapping is in [§4](#4-in-place-updates-of-immutable-values)), F*'s target-tagged files, P's partial C# classes and Racket's `ffi/unsafe` are in the §1.3 table. Per-backend foreign strings on one declaration now have four independent precedents (Bend 2, Koka, Idris 2, Agda), and Idris 2 adds two refinements: the specifier is a computed value, and an implementation can be added from another module. Batch C: Elixir's NIFs, ports and C nodes, Julia's `@ccall`, Terra's embedded Clang, Links' `alien` blocks and Flix's direct Java calls are in the §1.3 table. Gleam's per-target `@external` (on the [Elixir runtime page](../languages/elixir/runtime.md#8-targets)) adds the missing check to the per-backend pattern: using a function on a target with no external for it is a compile error. Ur/Web's directives are the only FFI in the inputs that declares a foreign function's tier as well as its effects.

```
// ours (design.md §14)
extern "npm:@libsql/client" fn execute(q: Text) -> Rows needs { Net }
  ensures length(result) >= 0       // assumed; property-tested; visible in verdicts
```

### 8.2 Trust models

| Model | Source | Foreign code in proofs | Foreign code in shipped closures | Testability |
| --- | --- | --- | --- | --- |
| Axiom per contract; executable theorem void | Rattle | Contracts become axioms; "a program that foreign code calls into needs `proved = False`" | — | — |
| Gate fails | Bend 2 | "A proof that depends on foreign code fails the gate" | — | — |
| FFI is an effect/capability, granted per package | Blood | — | Visible in `needs`; a package may bind only the symbols its manifest lists, a dependency gets `caps: []` unless granted, and `std.Unsafe` can never be granted | Fake via `provide`; thread safety declared (`shareable`) |
| FFI in `{IO}`; plan to track libs as abilities | Unison | Nothing is proved | "FFI code cannot be shipped by hash like pure Unison" | — |
| Banned on compile-time paths; platform callbacks are effect interfaces | Ship | — | — | In-memory providers |
| Requires-unsafe propagation | C# 15 | — | — | — |
| Fixed extrinsics | Vine | — | Non-copyable extrinsics (`IO`) set an error flag if copied/erased | — |
| Signatures assumed; a `.extern.d.ts` handed to TypeScript | Wing | — | Inflight `extern` cannot use lifted resources (#76 "Coming Soon"), so foreign code is never where a permission is required | — |
| Contracts assumed by proof **and** executed at run time | [SPARK](../languages/spark/runtime.md#4-ffi-and-interop) | `Global` and `Always_Terminates` compulsory in practice ("otherwise GNATprove assumes `null` data dependencies") | — | The C function's postcondition is tested whenever the program runs with `-gnata`: the operational form of design.md's "assumed and property-tested" |
| `unsafe extern` + scoped obligations | Rust | — | — | Layout and lifetimes unchecked across a raw C boundary; `cxx` restricts what may cross |
| No user FFI; natives modelled in the prover's prelude | [Move](../languages/move/runtime.md#natives-and-ffi) | Natives specified in Boogie (`native.bpl`) or `pragma intrinsic` | Closures can only name on-chain functions | Sui's `object::delete` native is where an escape from linearity comes from |
| Captures declared on externs, trusted | Effekt | — | An extern's capture (`{}`, `io`, `async`, `global`) enters capture sets; v0.85.0 fixed "dishonest captures" in the stdlib | — |
| Per-backend strings; C code follows `kklib`'s dup/drop conventions | Koka | — | — | Arguments owned unless the C name ends in `_borrow` |
| Proof-typed C bindings (views) | ATS | `praxi`/`extern prfun` axioms are silently trusted | — | Library bindings for `stdio`, `pthread`, sockets carry views |
| Unchecked per-backend strings | [Idris 2](../languages/idris2/runtime.md#ffi) | No axiom tracking; "the programmer's responsibility" | — | Behaviour (e.g. `Int` width) varies by backend |
| Types checked against Haskell; bodies for defined functions unchecked | [Agda](../languages/agda/runtime.md#5-ffi) | `COMPILE` forbidden by `--safe`; "discrepancies may lead to undefined behaviour" (a 2.10-dev warning) | — | — |
| Unchecked mapping strings; logical axioms erased | [Rocq](../languages/rocq/runtime.md#what-is-trusted) | `Print Assumptions` lists axioms; an inconsistent axiom "may lead to incorrect or non-terminating extracted terms"; an unrealized informative axiom becomes an `AXIOM TO BE REALIZED` exception | — | VeriFFI (POPL 2025) verifies C functions against Gallina specs using the GC's VST specification |
| Spec trusted at the binding; per-target files with a checked model | [F*](../languages/fstar/runtime.md#6-ffi-and-interop) | `assume val` is trusted; `-model` implementations "must not use `assume`, `admit`", checked in CI | Refinements erased, so "an unverified caller can violate preconditions" | Forgetting `<unit>_init_globals` is error 401 since 2026 (globals were "silently 0") |
| Contract assumed; `expect` re-checks at run time | [Dafny](../languages/dafny/runtime.md#5-interop-extern) | Assumed | — | `expect` is design.md's "assumed and property-tested" in operational form, as SPARK's `-gnata`; extern `equals` must be identity or verified facts fail at run time, and "Dafny does not check this" |
| One foreign implementation per backend language | [P](../languages/p/runtime.md#ffi-and-interop) | Foreign types are opaque to PVerifier | — | — |
| Untyped JS boundary | [Haskell](../languages/haskell/runtime.md#javascript-backend) | — | Callbacks must be freed with `releaseCallback` | `type_error :: Bool -> Bool` returning `5` compiles |
| FFI effects "cannot be discarded" | [Racket](../languages/racket/runtime.md#7-ffi) | — | — | A more static "ffi2" in progress (9.2) |
| FFI declared per module in the project file, with tier and effect; C must follow the request-heap rules | [Ur/Web](../languages/urweb/runtime.md#7-ffi) | Security guarantees hold "modulo … FFI use"; JS FFI code must maintain the invariants "or you may reintroduce the code injection vulnerabilities"; `lessSafeFfi` breaks auditing of `.urp` files | Server FFI actions registered as transactionals run only on commit | — |
| Declared types trusted; a client-only alien called on the server fails at run time | [Links](../languages/links/runtime.md#foreign-javascript) | — | — | — |
| Only the export's existence is checked | [PureScript](../languages/purescript/runtime.md#10-ffi-with-javascript) | — | — | "it is your responsibility to ensure that … this value is actually an `Int`" |
| In-process native code, or a separate OS process | [Elixir / BEAM](../languages/elixir/runtime.md#7-ffi-nifs-ports-rustler) | — | A connected cluster is fully trusted: any node may run any code on any other, so a shipped closure needs no permission | NIFs escape reduction-counted preemption; a crashing NIF "will crash the whole VM"; ports fail alone |
| Unchecked C calls; unchecked effect assertions | [Julia](../languages/julia/runtime.md#9-ffi-and-interop) | `@assume_effects` claims are trusted by the optimiser (undefined behaviour if false) | — | `@ccall` roots its arguments only until the call returns |
| Real headers through Clang; the C ABI implemented by hand per target | [Terra](../languages/terra/runtime.md#5-ffi-and-interop) | — | — | ABI conformance fuzzed against Clang (`cconv_fuzz.t`) |
| Builders run sandboxed; native code during evaluation only behind an unsafe setting | [Nix](../languages/nix/runtime.md#5-ffi-and-interop) | — | Binary-cache substitutes trusted by signature: "a fundamentally subject policy choice" ([store §6](../languages/nix/store.md#trust-is-a-policy-not-a-proof)) | Reproducibility re-checked by rebuilding |
| Java interop is always `IO`, and forbidden outright for dependencies in `plain`/`paranoid` security contexts | [Flix](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) | — | "a package … can only do what its types and effects say it does" | `eff-lock`/`eff-check` diff dependencies' effect signatures |

Interop back to TypeScript: the only precedent in the inputs is TS's own `.d.ts` + ESM output, plus effect's "functions over methods" tree-shaking shape and this repo's bundler-define rules (`__ALCHEMY_RUNTIME__`, no static Layers on services). Wing adds a second, partial one: its DTSify phase emits `.d.ts` for Wing libraries and an `.extern.d.ts` per `extern` file, and libraries are consumed in the other direction through JSII manifests ([Wing runtime §1](../languages/wing/runtime.md#1-compiler-pipeline), [metaprogramming §6](../languages/wing/metaprogramming.md#6-jsii-and-extern)). Batch A adds one more, on Wasm: Swift's experimental BridgeJS generates typed bindings in both directions "including `.d.ts` output" ([Swift runtime §7](../languages/swift/runtime.md#javascript-on-wasm)). Rust's `wasm-bindgen` generates the JS glue module, and Koka and Effekt are callable from JS only through their generated modules' exports or runtime entry points (`$effekt.run`, `$effekt.runToplevel`); none of the three emits TypeScript types according to its page. Batch B adds no `.d.ts` generator either. Idris 2's `%export "javascript:name"` exposes a function under a host name ("Currently this pragma is only supported by the javascript backend"); GHC's wasm backend has `foreign export javascript` plus a post-link step that generates the JS glue; Cedar ships its Rust engine to JavaScript and TypeScript as an npm Wasm package with ESM, CommonJS and `/web` builds; Dafny's JS output is one CommonJS file and "The dafny tool is not yet able to automatically combine Dafny and Javascript source files". smithy-dafny is the batch's nearest thing to typed interop in both directions: an IDL generates idiomatic per-language glue for Java, .NET, Python, Rust and Go (not JavaScript) around one verified implementation ([Dafny runtime §5](../languages/dafny/runtime.md#5-interop-extern)). Batch C has the one language in the set, besides TypeScript itself and Wing, whose primary target is JavaScript, PureScript, and it still emits no `.d.ts`: the request (compiler issue #29) has no visible progress, and two community tools fill part of the gap, `purescript-tsd-gen` (reads compiler output; complex types fall back to `any`) and `purescript-ts-bridge` (type classes that print TypeScript types, opaque types as branded types). Calling PureScript from JS means applying curried functions one argument at a time and passing dictionaries first (`shout(showNumber)(42)`), and effect-ts and PureScript share no runtime representation, so crossing between them goes through `Promise` or callbacks ([PureScript runtime §11](../languages/purescript/runtime.md#11-interop-with-typescript)).

---

## 9. Serialization of values and closures

### 9.1 Side by side

```unison
-- Unison (real): any value, including closures
bytes = bigText |> Value.value |> Value.serialize
deps  = Value.dependencies v            -- [Link.Term]: what a receiver must have
-- receiver: Value.deserialize, then Value.load (fails with missing links, which it syncs)

-- @unison/cloud encodeService (real, abridged): root Value + transitive Code
encodeService handleRequest =
  encodeValue = Value.serialize 5 >> emit
  lengthPrefixed nat32be encodeValue handleRequestValue
  lengthPrefixed nat32be (value >> encodeValue) (dependenciesRecursive handleRequestValue)
```

```ts
// effect (real): two wire forms for one value
JSON.parse(JSON.stringify(BigDecimal.make(105n, 2)))   // { _id: "BigDecimal", value: "105", scale: 2 }, not a BigDecimal
Schema.toCodecJson(Schema.Option(...))                  // { _tag: "Some", value: "1" }
// Hash.random caches a Math.random hash per function in a WeakMap: not stable across processes
```

```csharp
// C# (real): a lambda the library can read
Expression<Func<Order, bool>> pred = o => o.Total > 1000 && o.Region == "EU";
var body = (BinaryExpression)pred.Body;   // AndAlso
```

```js
// Wing (real, generated preflight, abridged): a closure's captures become JS source at synthesis
static _toInflightType() {
  return `
    require("${$helpers.normalPath(__dirname)}/inflight.$Closure1-1.cjs")({
      $bucket: ${$stdlib.core.liftObject(bucket)},
    })
  `;
}
// liftObject: str/num/bool → JSON literal; Array/Map/Set/struct/Json → literal (a snapshot);
// a resource → a client built from process.env["BUCKET_NAME_…"]; a token → JSON.parse(process.env["WING_TOKEN_…"])
```

```move
// Aptos Move (real, Move Book "Functions"): a storable closure over a persistent function
#[persistent] fun add(x: u64, y: u64) { x + y }
let x = 22;
let f: |u64|u64 has copy+drop+store = |y| add(x, y);  // 1st argument captured, 2nd argument delayed
```

```
// Aptos closure storage format (real, PR #20228): identity by name, captures as canonical BCS
V1: [v1, module_id, fun_id, ty_args, mask, (layout, value)*]
V2: [v2, module_id, fun_id, ty_args, mask, captured_blob: bytes]
// "Layouts are never stored; they are derived from the function signature when the blob is decoded."
// "deserialized closures need to be resolved and linked against code lazily, the first time they are executed" (AIP-112)
```

```ocaml
(* OCaml / OxCaml (real, stdlib/marshal.mli): closures marshal as a code position plus captures *)
(* "can only be read back in processes that run exactly the same program, with exactly the same
   compiled code. (This is checked at un-marshaling time, using an MD5 digest of the code …)"
   "The exact definition of which free variables are captured in a closure is not specified" *)
```

```rust
// Hydro (real, template lib.rs): each stream is typed by its location; closures are quoted with q!
// and compiled into the generated binary for that location, not serialized
pub fn echo_capitalize<'a>(
    input: Stream<String, Process<'a, EchoServer>>,
) -> Stream<String, Process<'a, EchoServer>> {
    input.map(q!(|s| s.to_uppercase()))
}
```

```swift
// Swift (sketch, from the runtime page): distributed actors ship calls, not code
distributed actor Worker {
  typealias ActorSystem = ClusterSystem
  distributed func resize(_ image: ImageRef, to size: Size) async throws -> ImageRef { ... }
}
let out = try await worker.resize(img, to: .thumbnail)   // encoded call; code already deployed
```

```haskell
-- Haskell (real, GHC guide §6.15.3 and distributed-closure README): code by a key into the binary's
-- table of closed expressions, captured data serialised beside it
ref2 = static inc                    -- accepted
ref7 y = let x = y in static x       -- rejected: x is not closed
spawn "someAddress" (static hello `cap` name)     -- code by key, name serialised
-- "only processes launched from the same program binary are guaranteed to use the same set of keys"
```

```racket
;; Racket (real, web-server internals §5.3): a closure as a struct of its free variables plus a
;; module-level name for the code; the receiver must have the same module loaded
(define-closure foo (a b) (x y)
 (+ (- a b) (* x y)))
(define f12 (make-foo (lambda () (values 1 2))))
(serialize f12)
'((1) 1 (('page . foo:deserialize-info)) 0 () () (0 1 2))
```

```
// BEAM external term format (real, erl_ext_dist.md, abridged; the last comment quotes the erlang:fun_info/1 doc):
// a closure on the wire is a reference to code
NEW_FUN_EXT
| 112 | Size | Arity | Uniq | Index | NumFree | Module | OldIndex | OldUniq | Pid | Free Vars |
- Uniq   - The 16 bytes MD5 of the significant parts of the Beam file.
- Index  - An index number. Each fun within a module has an unique index.
EXPORT_EXT
| 113 | Module | Function | Arity |        // `fun M:F/A`: "will always call … the latest code for module M"
```

```ocaml
(* Links (real, core/serialisation.ml): a server continuation frame is a code id plus its locals;
   the code is looked up in the running program's tables on load *)
type compressed_t = Ir.var * E.compressed_t       (* a frame: code id + locals *)

let decompress ?(globals=Env.empty) (var, env) =
  let scope = Tables.find Tables.scopes var in
  let body = Tables.find Tables.cont_defs var in
  ...
```

```julia
# Julia (real, stdlib/Serialization, abridged): whether a closure's code travels is a heuristic on its name
function should_send_whole_type(t::DataType)
    ...
    isanonfunction = mod === Main && # only Main
        t.super === Function && # only Functions
        unsafe_load(unsafe_convert(Ptr{UInt8}, tn.name)) == UInt8('#') && # hidden type
        (!isdefined(mod, name) || t != typeof(getglobal(mod, name))) # XXX: 95% accurate test for this being an inner function
    return isanonfunction
end
```

```cpp
// Terra (real, src/tcompiler.cpp): a pointer captured from Lua becomes an integer constant in generated code,
// including code written to an object file by saveobj
} else if (typ->type->isPointerTy()) {
    Constant *ptrint = ConstantInt::get(
            CU->getDataLayout().getIntPtrType(*CU->TT->ctx),
            *(const intptr_t *)data);
    r = ConstantExpr::getIntToPtr(ptrint, typ->type);
```

```
// ours (design.md §8.2): closure = (body hash, captures)
Lambda.Function("thumb", '{ fn (k: Key) => S3.get(${photos}, k) })
let bad = fn () => ${awsCredentials}.sign(req)   // ✗ cap captured into a shipped closure
```

### 9.2 Options

| Option | Source | Closures? | Known gaps |
| --- | --- | --- | --- |
| Everything by hash, sync on demand | Unison | Yes, and continuations | No sharing preserved (#3449: N refs → N copies); `Code` trusted to match its hash (#3057), `Code.validateLinks` optional; format versioned (v4/v5); needs same UCM for `.uc` |
| Derived codecs; functions never encodable; RPC schema hash at handshake | Ship | **No** | Hash covers hand-written ids/tags, not (as far as shown) field structure |
| Per-schema derived codec | effect Schema | No | Coexists with `toJSON`; JIT codec via `new Function`, falls back under CSP |
| Typed tree with holes | Scala quote | Quoted code only | JVM erasure patches (`ClassTag`, `TypeTest`) |
| Expression trees / source generators | C# | Expression-tree lambdas only | AOT: `Compile()` interpreted; `Reflection.Emit` gone; serializers via source generators |
| Graft reference + wires | Vine *(analysis)* | Structurally yes | Readback of partially reduced closure ill-defined mid-dup; reflect the graft name instead |
| Canonical encoding (BCS) for every storable value; closures as stable function name + BCS of captures, linked lazily | [Move (Aptos)](../languages/move/runtime.md#serialization-of-values-and-closures) | Yes, only over `#[persistent]` (signature-frozen) functions with `store` captures; lambdas storable only when they curry such a function | Identity is a name, not a hash: "a code upgrade may change the underlying implementation"; V1 leaked VM layouts and was non-canonical, fixed in V2; gas per closure byte; Sui has no runtime closures |
| `Marshal` of any graph (sharing and cycles kept); `Marshal.Closures` | [OCaml / OxCaml](../languages/oxcaml/runtime.md#marshalling-values-and-closures) | Same binary only (code position + MD5) | Captures unspecified and vary with optimisation; `from_channel` untyped (UB on a bad message); mixed blocks raise; not across native/bytecode/JS |
| `serde` derived codecs; closures via same-binary tricks or build-time quoting | [Rust](../languages/rust/runtime.md#8-serialization-of-values-and-closures) | `serde_closure` (captures + source text, same binary); Hydro `q!` (quoted, compiled per location) | Closure types unnameable; no type identity or schema evolution in `serde` data |
| `Codable`; distributed actors encode calls | [Swift](../languages/swift/runtime.md#distributed-actors-serialize-calls-not-closures) | No: "call method M on actor ID with these encoded arguments" | Code must already be deployed on the receiver |
| None | Koka, Effekt, Hylo, Vale, ATS, SPARK | No | Effekt's capture sets state *what* a boxed closure holds, the check a shipped closure needs; Hylo's closure type exposes its environment type `[E](A) -> B`; ATS: "erasure leaves nothing to serialize from" |
| Packages by content hash | Bend 2 | — | Adding `LICENSE` changes the hash |
| Captures as JS source literals at the end of the deploy stage; resources as env-var-backed clients | Wing | Closure code compiled ahead per class, not serialized; captures inlined per host bundle | No closure identity (code known only after all preflight ran; ids are a counter); one copy per bundle; unliftable values (`std.Node`) fail at synthesis, not in the checker; token env-var names derived from token text (#3289, #3256 open) |
| Static code by key + serialised environment (Cloud Haskell, `distributed-closure`); compact regions for evaluated data | [Haskell](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers) | Yes, when the programmer marks the static part (``static f `cap` x``); ordinary lambdas never | Same binary only; captured data needs `Serializable` (a `Static` dictionary); GHC 10.0 requires free variables of `static e` to be top-level because the "morally static local binding" rule "never worked" (a hidden dictionary capture) |
| Closures as module + definition name + captured values (`serial-lambda`); every continuation serializable in `#lang web-server` | [Racket](../languages/racket/runtime.md#6-serializable-closures-and-continuations) | Yes, and continuations | Identity syntactic: any edit obsoletes stored continuations ("a feature, not an error!"); no `parameterize`, no mutable store; only transformed code (else an "unsafe context" error at run time); cost unmeasured |
| Verified parser/serializer generators from format specs | [F* EverParse](../languages/fstar/runtime.md#7-serialization-of-values-and-closures) | No | Zero-copy C and Rust, proved correct and, for EverParse3D, free of double fetches; deployed in Hyper-V |
| Verified JSON codec in the standard library | [Dafny `Std.JSON`](../languages/dafny/runtime.md#6-serialization-of-values-and-closures) | No | Round-trip lemmas, yet `\uXXXX` decoding was wrong until an unreleased fix (decoded "in base 22") |
| Traces, not closures: ITF JSON | [TLA+/Quint](../languages/tla/runtime.md#serialization-traces-not-closures) | No | Integers as strings; sets and maps tagged but **not canonical** (unsorted, not deduplicated) |
| JSON, experimental protobuf | [Cedar](../languages/cedar/runtime.md#7-serialization) | No function values | — |
| Deep copy on send; ModP's runtime serialized between containers only | [P](../languages/p/runtime.md#serialisation-of-values-and-closures) | No closures | Schedules, not values, are what P serializes |
| None | Idris 2, Agda, Rocq | No | Each serializes only *checked modules* (`.ttc`, `.agdai`, `.vo`) for its own compiler |
| External term format for any term; closures as (module, fun index, module MD5, captured values); external funs `M:F/A` by name | [Elixir / BEAM](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is) | Yes, routinely, between nodes and through `term_to_binary` | A different loaded version of the module gives `badfun`; editing any function invalidates every closure the module created; sharing lost; refc binaries sent whole; `binary_to_term` on untrusted input can create atoms and funs (`[:safe]` refuses them) |
| Server continuations and closures shipped to the browser and back; code by IR variable id, environment as JSON or `Marshal` | [Links](../languages/links/tiers.md#41-what-a-serialised-continuation-contains) | Yes, including continuations | No MAC, signature or encryption; `Marshal` "is currently not type-safe"; a `Database` value sends its connection string; no program version in the payload |
| `Serialization` stdlib (opaque, any value); `Distributed` ships closures to workers | [Julia](../languages/julia/runtime.md#8-serialization-of-values-and-closures) | Yes: by module + generated name; lowered code only for anonymous functions in `Main` | "because their names are automatically generated, minor code changes can cause them to be renamed"; format may change between minor releases; receiver must agree on every type and method by name |
| Arguments and free variables of a link target in its URL; server values embedded in pages; client closures as expression trees | [Ur/Web](../languages/urweb/runtime.md#6-serialisation-of-values-and-closures) | Server → page only, as data; never stored, never browser → server | "Functions are disallowed, since there is no obvious way to serialize them safely" |
| Compiled functions as object code with everything they reference | [Terra](../languages/terra/runtime.md#6-serialization-of-values-and-closures) | Staged closures only (environment fixed at compile time) | Pointers into the generator's heap baked as addresses, not rejected by `saveobj` |
| Built programs shipped as their store closure (NAR files named by hash); data via `toJSON` | [Nix](../languages/nix/runtime.md#6-serialisation-of-values-and-closures) | Never the closure value; the *built* program, whose "captures" are store paths | Closures found by scanning bytes for hashes: a hidden reference (compressed, UTF-16) makes the closure incomplete |
| Export to data or CUE syntax; functions (experiment) re-anchored at emission | [CUE](../languages/cue/runtime.md#8-serialization-of-values-and-closures) | Partially applied functions not yet round-tripped | Round-tripping (`export(A) & A`) is a stated goal, not yet a property |
| None | PureScript, Flix | No | PureScript closures are engine closures; Flix closures are non-`Serializable` classes, and "spawned code may not carry unhandled algebraic effects" |

Changed with Batch A: before it, Unison was the only input whose closures could be serialized and sent. Two more ship closure-like things, each with a different identity: Aptos Move stores closures identified by function **name** in a canonical byte format, and OCaml marshals them by **code position** checked against an MD5 of the binary. Hydro ships none, but places quoted closures into per-location binaries at build time, the Rust analogue of Wing's per-host bundles.

Changed with Batch B: two more precedents for "closure = (code identity, captured data)", both derived by the compiler and both weaker than a hash on identity. Haskell names code by a key valid only within one binary, and its 10.0 rule (captures must be top-level) is direct evidence that deciding "is this capture-free?" interacts badly with type classes. Racket names code by module and definition, and is the only input besides Unison that makes *continuations* serializable, at the cost of a whole-program transformation and run-time rather than static refusal of what cannot travel. Racket's runtime page draws the comparison to Unison itself: content-hash identity would keep unchanged code working across deploys, where syntactic identity breaks on any edit.

Changed with Batch C: shipping closures between machines is no longer a research rarity in the inputs. The BEAM does it in production, between nodes, with a closure format that has been stable for years, and FLAME builds an elastic "run this closure on a fresh machine" service on it ([§9.5](#95-shipping-closures-at-run-time-the-beam-and-flame)). Julia's `Distributed` ships closures to workers. Links ships the server's own continuation to the browser on every server-to-client call. All three name code by something weaker than a content hash of the definition (a module digest, a generated name, an IR variable number), and their pages record what that costs on redeploy ([§9.6](#96-what-a-redeploy-does-to-code-already-in-flight)). The batch also adds the two strongest refusals: Ur/Web will not put functions in URLs at all, and Nix never ships a function, only the built program a function became.

Versioning durable data: design.md §5.1 already adopts migrations because Unison "cannot read data stored under an old type hash after the type changes". Move is Batch A's evidence for the other half: stored layouts are frozen after publish, enums grow only at the end, abilities may be added but not removed, and Sui keeps old package versions callable, so state must carry its own `version` field and a `migrate` function ([Move storage](../languages/move/storage.md#upgrades-and-compatibility)).

### 9.3 From deploy stage to runtime: Wing's two-phase pipeline

Wing is the only input whose program is split into a deploy stage and a runtime stage by the compiler, so it is the one precedent for how a deploy-time closure reaches a cloud runtime without shipping code by hash. The full mechanism is on [Wing phases §6](../languages/wing/phases.md#6-lifting) and [Wing runtime](../languages/wing/runtime.md).

```
wingc (wasm) ─► preflight.cjs + inflight.$Closure1-1.cjs
                     │
                     ▼ run in a forked Node process
               construct tree ─► platforms choose implementations
                     │
                     ▼ _preSynthesize, per compute host
               collectLifts ─► onLift(host, ops): IAM + env vars
               liftObject   ─► captures as JS source in the entrypoint
               esbuild      ─► one bundle per host
                     │
                     ▼
         main.tf.json | CloudFormation | simulator.json  (+ bundles)
```

How each kind of captured value reaches the runtime:

| Captured value | Wing | Nearest other input |
| --- | --- | --- |
| Plain data | JS literal in the host's entrypoint, taken after all preflight code ran (late mutations included) | Unison: `Value.serialize` by hash; Ship: derived codec |
| Code | Compiled ahead into `inflight.<Class>-N.cjs`; preflight learns only the `_liftMap` | Unison: `Code` by hash; design.md §8.2: body hash |
| A resource | A new client per host, built from env vars `onLift` added (`BUCKET_NAME_…`) | design.md §5.1 `cap`: never serialized |
| A deploy-time unknown (ARN, URL) | CDK/CDKTF token → `WING_TOKEN_*` env var; on `sim`, a `${wsim#…}` string replaced at start | Alchemy today: `Output<T>`, read from env at runtime |
| A preflight closure or a construct with no inflight face | Error at synthesis | Ship: functions never encodable |

| Fact | Consequence (from the Wing pages) |
| --- | --- |
| One esbuild bundle per host; inflight files hold only inflight code | No runtime flag to fold, unlike `__ALCHEMY_RUNTIME__`; bundling waits for the whole preflight run |
| Data copied into every bundle that captures it | Bundle growth; two hosts never share a value ([Wing memory](../languages/wing/memory.md#8-cyclic-and-shared-data)) |
| Code identity unknown until synthesis ends | "Comparing inflight closures for value equality … isn't possible"; the Wing page names a content hash of the lifted closure as the natural fix |
| State and apply delegated to Terraform/CloudFormation | Construct paths become state keys; refactors can rename them ([Wing runtime §4](../languages/wing/runtime.md#4-deployment-and-state-are-delegated)) |
| The `sim` platform runs hosts as forked Node processes and resources behind a local RPC server | A second target that rejects calls a closure's lift qualifications did not grant ([Wing runtime §5](../languages/wing/runtime.md#5-the-simulator-and-console)) |

Set beside Unison: both are whole-closure, but Unison ships a hash plus values and syncs missing code on demand, while Wing bakes values into source and rebuilds clients from the environment, so a deploy artifact is a bundle, not a hash.

Hydro (a Rust framework, not a language) is Batch A's nearest neighbour to Wing: the program builds a dataflow graph, every stream's type names the location it runs on, `q!` quotes each closure so the framework places it in the generated binary for that location, and Hydro Deploy launches the binaries. The Rust page calls it "the closest Rust analogue to compile/deploy/run staging"; its tests run the flow under a simulator that explores orderings exhaustively ([Rust runtime §8](../languages/rust/runtime.md#closures-cannot-be-serialized)).

Changed with Batch C: Wing is no longer the only input with a deploy stage between evaluation and run time, though it is still the only one whose compiler splits one program into those two stages. Nix has three stages kept apart on purpose (evaluation produces a plan, the store builds it, activation changes the running system) and ships what reaches the runtime as a built closure of store paths, never as code plus captures ([Nix effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation)). Terra splits by stage with a separate meta-language and exports the later stage as object code with no Lua in it, copying captured Lua values in as constants at definition, close to Wing's lifting by value, done at compile time *(analysis)* ([Terra staging compared](../languages/terra/staging-compared.md#can-a-later-stage-be-shipped)). Ur/Web embeds server values used by client code into the page, as Alchemy binds deploy-time values into a Lambda's environment, but has no deploy stage: its tables are created by a hand-run script that the server only checks at start-up.

### 9.4 What identifies shipped code

Added with Batch A. Every input that moves code between processes or stages names it somehow, and the choice decides what survives an upgrade.

| Identity | Who | Survives a body change? | Checked at the receiver? |
| --- | --- | --- | --- |
| Content hash of the code | Unison; design.md §8.2 | No (a new body is a new hash) | Optional (`Code.validateLinks`, #3057) |
| Address + module + function name + type arguments | Aptos Move | Yes: the signature is frozen, the body may change | Linked lazily on first call; bytecode re-verified at publish |
| Code position + MD5 of the code section | OCaml `Marshal.Closures` | No: only the identical binary | Yes, digest compared at unmarshal |
| Mangled method identifier on a known actor type | Swift distributed actors | Yes, while the method exists | Decoding by the user's `DistributedActorSystem` |
| Position in the generated binary for a location | Hydro (Rust) | Only by rebuilding and redeploying | — (same build everywhere) |
| A counter per class (`inflight.$Closure1-1.cjs`) | Wing | No identity across builds | — |
| A key into the binary's table of static expressions (`StaticPtr`) | Haskell | No: "only processes launched from the same program binary are guaranteed to use the same set of keys" | The key is "a fingerprint of the binary's static table, not a content hash of the code" |
| Module path + definition name (`serial-lambda`, stateless servlets) | Racket | No: "changing a constant" makes every stored continuation "obsolete" and deserialization errors | Yes, at deserialization (reflective lookup of `deserialize-info`) |
| Digest per compiled library (`.vo`) | Rocq (checked modules, not closures) | No | `Require` refuses "inconsistent assumptions"; the bytes themselves were not validated until a critical-bug fix |
| Module + fun index + MD5 of the whole module (local funs) | BEAM (Elixir, FLAME) | No, and not even an edit to *another* function in the same module: the digest covers the module | Yes: a different loaded version fails with `badfun`; if no version is loaded, the error handler tries to load the module and calls the fun |
| Module + function + arity (`fun M:F/A`, external funs) | BEAM | Yes: "will always call … the latest code for module M" | Resolved by name at each call |
| Integer IR variable number, resolved in the running program's tables | Links (closures, continuation frames, RPC targets) | No: nothing in the payload names the program version, so a renumbered id fails to load "or, worse, resolve[s] to different code" (Links tiers page's analysis) | No check found; any function id can be named in an RPC |
| Module + generated type name; lowered code sent only for anonymous functions in `Main` | Julia `Serialization` | No: generated names change with "minor code changes" | By name: the receiver must have the same package version |
| A named server function with a URL derived from its module path | Ur/Web (`rpc`, links, form actions) | Yes, while the interface is kept: the manual's stated reason for requiring named RPC targets | Arguments unmarshalled by the target's type; "across builds … nothing is checked" (Ur/Web typed web page) |
| Store path: hash of the build recipe (input-addressed) or of the bytes (content-addressed) | Nix (built programs, not closures) | Not applicable: a changed body is a new store object, and the old one stays until garbage collection | Content-addressed bytes are self-checking; input-addressed outputs are trusted by signature |
| Address baked into object code | Terra (`saveobj`) | — (no shipped closures) | No: pointers into the generating process are not rejected |

*(analysis)* The table separates two questions design.md §8.2 currently answers together: what a closure *is* (body hash) and what a stored or in-flight closure should *bind to* after a redeploy. Move binds to a name so stored closures keep working across upgrades; Unison and OCaml bind to exact code so they never run a body they were not built against. Changed with Batch B: Haskell and Racket are two more "exact code" schemes, and Racket documents what that choice costs for long-lived state: a continuation stored in a URL or form field dies with any edit to the program, which its docs call "a feature, not an error!". A content hash of each definition, rather than of the binary or the source position, is the one variant in the inputs under which an edit elsewhere leaves a stored closure valid. Changed with Batch C: the BEAM is the clearest evidence for that sentence, because it runs both kinds of identity in one runtime. A local fun binds to exact code at module granularity, so an edit to any function of its module invalidates it; an external fun binds to a name and always runs the newest code. The Elixir pages ask the question design.md §8.2 now has to answer: should a closure's identity be the hash of the module, of the function body, or of its whole dependency closure? Links supplies the negative case: an identity that is neither a hash nor a name (an IR variable number) and is not checked at all.

### 9.5 Shipping closures at run time: the BEAM and FLAME

Added with Batch C. FLAME is the strongest example in the inputs of serialized closures shipped between machines in a production ecosystem: a call takes an anonymous function, boots (or reuses) a machine running the same image, and runs the function there over Erlang distribution ([Elixir effects §9](../languages/elixir/effects.md#9-flame-shipping-a-closure-to-another-machine)).

```elixir
# FLAME (real, FLAME moduledoc): the closure, and everything it captured, runs on another machine
def resize_video_quality(%Video{} = vid) do
  FLAME.call(MyApp.FFMpegRunner, fn ->
    path = "#{vid.id}_720p.mp4"
    System.cmd("ffmpeg", ~w(-i #{vid.url} -s 720x480 -c:a copy #{path}))
    VideoStore.put_file!("videos/#{path}", path)
    {1, _} = Repo.update_all(from v in Video, where v.id == ^vid.id, set: [file_720p: path])
    {:ok, path}
  end)
end
```

| What design.md §8.2 needs | How FLAME gets it | Limit recorded on the Elixir page |
| --- | --- | --- |
| The receiver has the code | The runner boots "the same image" (`FLY_IMAGE_REF`); optional `code_sync` streams `.beam` files | A different module version yields `badfun` |
| Captures travel | Copied as terms in the external term format | "Large captures (or accidental ones) cost network and memory" (the `conn` capture copies all of `conn`) |
| Resources are not serialized | Captured pids, refs and ports stay pointers to the parent node | They work over distribution but are not resources on the runner |
| `Repo` "Just Works" | The whole application boots on the runner, which shrinks its DB pool via `FLAME.Parent.get/0` | Cold start is a node boot (seconds), amortised by pools and `idle_shutdown_after` |
| The call is authorised | Distribution's shared cookie | "a shared cookie gives remote code execution": every node fully trusts every other |
| Failure propagates | The caller is linked by default, so its death kills the remote work | `link: false` lets it finish within the runner's shutdown timeout |

*(analysis)* FLAME works because its code identity is "the same image", not per-function hashing; the Elixir page says so. That makes it the operational neighbour of Wing (code deployed ahead, captures shipped) more than of Unison (code fetched by hash). Its `Repo` capture is the case design.md's `cap` kind exists for: a resource handle that must not be serialized, which FLAME makes work by re-establishing the resource on the receiver (booting the whole app), and which Wing makes work by rebuilding a client from environment variables.

### 9.6 What a redeploy does to code already in flight

Added with Batch C. A shipped closure, a stored continuation, an open page or a running process can outlive the build that made it. The inputs record five answers to what happens next, and how a forged or stale payload is refused.

| Answer | Who | In-flight code after a redeploy | Who can read or forge a payload |
| --- | --- | --- | --- |
| Two live versions with explicit switch points | BEAM hot loading | Processes and local funs keep running the old version; fully qualified calls switch; a third load purges the oldest version and kills processes still in it; state migrates through `code_change/3` | Trusted cluster only |
| A snapshot per task, newer code only by an explicit call | Julia world age | A running task never sees methods newer than its world; `invokelatest` opts in per call | Not applicable (one process) |
| Stable names for remote entry points | Ur/Web `rpc`, links, forms | An old page keeps working "if the programmer took care to keep the interfaces of all of the old remote calls the same" | Functions never enter URLs; captured values do |
| Payloads bound to one build, rejected afterwards | React Server Components / Next.js (cited on the [Links tiers page](../languages/links/tiers.md#42-security-implications), not a studied language) | An action can "only be invoked for a specific build" | Captured variables encrypted with a per-build key; action ids "periodically recalculated between builds" |
| Nothing | Links | Continuations, closure environments and RPC ids resolve against whatever program is running | Anyone: plain JSON or unauthenticated `Marshal` ("a forged payload is also a memory-safety exposure of the server", the Links page's reading); the `eio` branch adds one-use mailbox tokens, not signatures |
| Old and new artefacts side by side, atomic switch, rollback | Nix profiles and generations; deploy-rs "magic rollback" | Nothing in flight changes: a running program keeps its store paths; the switch is one symlink, and the previous generation stays until collected | Store paths are world-readable; substitutes trusted by signature |
| Redeploy instead of upgrade | Elixir releases | Blue/green, canary or rolling deploys replace nodes; hot upgrades "are rarely a viable option" | — |
| Identity by content hash | Unison (for reference) | Old payloads keep their meaning; missing code is fetched | `Code` trusted to match its hash unless validated (#3057) |

```erlang
%% BEAM (real, OTP reference manual "Compilation and Code Loading"): a local call stays on its version
loop() ->
    receive
        code_switch -> m:loop();     % fully qualified: jumps to the new version
        Msg -> ..., loop()           % local: stays on the version it is running
    end.
```

What the table shows *(analysis)*: "what does this closure mean after a deploy?" has two halves, and every input answers at most one. One half is *which code runs*: exact code (BEAM local funs, OCaml, Racket, Haskell, a content hash), newest code by name (BEAM external funs, Move, Ur/Web's named RPCs), or a snapshot (Julia). The other half is *who may present the payload*: a trusted cluster (BEAM), a per-build key (Next.js), a hash anyone can check (Unison), or no one is asked (Links). Nix sidesteps both by never shipping code that runs inside another program's process; it ships whole programs and switches between them atomically. Alchemy's runtimes (Lambda, Workers) are closest to Nix here today: a deploy replaces the bundle, and nothing in flight carries code. Shipped closures, stored continuations and durable workflows are where both halves become live questions.

---

## 10. Verified compilation

### 10.1 What Rattle proves

```rattle
// Rattle (real): the step that writes the executable states its theorem
fn executable<level l>(arguments: &Arguments<'_>, verdict: &Verdict, sizes: RuntimeConfig, pool: &Pool)
    -> Result<Rope, String>
    ensures alone { ... IfOk result (IsBuiltFrom it.limits config (map code_of it.crates) it.main) }
```

```
 .rt source ──front end──▶ MIR ──backend (proved)──▶ ELF bytes ──Linux model──▶ process behaviour
            TRUSTED          │    IsBuiltFrom ⇒ IsCompiledFrom          TESTED, not proved
                             └── contracts proved here
```

| Proved | Not proved / assumed |
| --- | --- |
| Backend source correct (CompCert-style simulation): every fair run of the executable ↔ a fair run of MIR, same syscalls, same order, same end | Front end (source → MIR), elaborator, MIR semantics itself |
| Register allocation, O3 passes: untrusted search + proved check | Stack overflow allowed at any call; no time/memory/side-channel/liveness |
| `asm fn` against its reference contract | Foreign code: axioms, no executable theorem |
| Encoder bytes decode to the instruction | Real chips match the model: "tested and not proved" (A1–A49, 42 TSO departures) |
| Model runs follow Ex86 = x86-TSO on whole cells, finite runs with empty buffers | Linux model: 46 of 366 syscalls missing; L1–L21, U1–U13 |
| — | Lean x86 model tested, AnTT copy used; "no check shows that a definition means the same as its Lean twin" |

Only verdict builds carry the theorem; `--unproved` and crate-at-a-time builds are trusted. A proved dev build used 3× the stack.

### 10.2 The spectrum

| Level | Who | Cost |
| --- | --- | --- |
| Trusted compiler | Lean, Ship, Bend 2 (runtime), Unison, Scala, C# | Proofs "about the theory"; backends can disagree (Bend) |
| Proved source-level replacements | Lean `@[csimp]` | Only for the replaced functions; `implemented_by` unchecked |
| Proved kernel, unproved runtime | Bend 2 (`--verdict`, Lean-proved BendTT) | "the companion paper's theorems stop at the calculus" |
| Untrusted search + proved check | Rattle (regalloc, O3, borrowck) | A proved checker per pass |
| Proved backend to bytes on a machine model | Rattle | ~490k-line backend; model gap to silicon remains |
| Trusted compiler, proved calculus | Effekt (System C in Coq), OxCaml (data-race freedom in Rocq/Iris, POPL 2025), Koka (paper proofs), Hylo (Swiftlet soundness) | The implementation is outside the proofs; Effekt has an open effect-safety bug (#1176) that surfaces at run time as `Prompt not found` |
| Trusted compiler, checker re-run on the shipped artifact | Move (on-chain bytecode verifier) | "Without adding the source compiler to the trusted computing base"; a second checker whose bugs are critical (Zellic 2023, per the Move page) |
| One front end for prover and compiler | SPARK (GNAT tree → Why3 and → GCC/LLVM) | The prover must model every front-end expansion; the backend is trusted; "The dynamic semantics of SPARK and of Ada are the same" |
| One IR for checker, interpreter and external verifiers | Rust MIR (borrowck, Miri, Kani, Creusot, Prusti, Aeneas) | rustc itself unverified; RustBelt verifies a model of the type system, not rustc |
| Trusted extraction, user mappings unchecked | Rocq (extraction plugin, ≈8,200 lines of OCaml), Idris 2, Agda (GHC/JS backends) | Rocq's correctness argument is on paper (Letouzey); `Extract Inductive nat => int` changes semantics silently |
| Typed core re-checked after every optimisation pass | GHC (System FC + Core Lint) | Catches type-breaking passes, not wrong-but-typed rewrites; `RULES` and plugins are unchecked |
| Paper proof of a model of the translation, plus testing | F* (λow* → C* → Clight, ICFP 2017) | "KreMLin … is currently implemented in unverified OCaml, and is also trusted"; tests found six KaRaMeL bugs the proofs did not, and a Custard cast fusion "wrong on *every* Custard backend" |
| Testing at scale and run-time re-checks | Dafny (`assert P; expect P`, differential backend tests, AWS shadow testing on 10^15 samples) | The changelog has several "verified program, wrong executable" fixes (C++ bitvectors, Rust parentheses, JS output over 64 KB) |
| Executable model proved, production implementation differentially tested against it | Cedar (Lean model vs Rust, nightly) | The production code is tested, not proved; generators must be engineered |
| Verified erasure to an untyped IR; trusted back end | MetaRocq → Malfunction → OCaml (PLDI 2024); agda2lambox → λ□ (the Agda step unverified) | OCaml's back end trusted; PCUIC strong normalization assumed |
| Mostly verified compiler to C and Wasm, runtime spec as a hypothesis | CertiRocq (→ Clight → CompCert) | Trusted: the C printer, parts of the C compiler, assembler, linker, and that the GC and I/O runtime meet `runtime_input_spec` |
| Trusted compiler, core calculus formalised or proved on paper | Ur/Web (Featherweight Ur in Coq, "only Featherweight Ur is formalized"), Links (a paper proof per calculus, none mechanised; a mode re-checks the IR after desugaring), Flix (paper soundness proofs), Terra (Terra Core on paper) | Ur/Web's guarantees (no injection, no dead links, typed forms) rest on an unverified whole-program optimiser; Links' soundness fixes ship behind flags |
| Trusted compiler, generated code re-checked before it is written | BEAM (`beam_validator`) | The loader trusts what it loads; OTP: hand-written BEAM assembly "can cause the runtime system to crash (segfault)" |
| Trusted compiler, no formal model | PureScript, Julia, Nix, CUE | PureScript's optimiser assumes totality the language does not check ("non-totality is considered *undefined behavior*"); Julia's optimiser trusts `@assume_effects`; Nix and CUE are defined by their implementations, CUE also by a spec |

The Rattle page's own take for us: for Lambda/Workers/JS the TCB is dominated by the runtime and the cloud, not codegen; its open question is "what is our MIR?".

### 10.3 Verified extraction from provers

Added with Batch B. Rattle proves a backend for a systems language; the provers in Batch B approach the same question from the other side: a proof about a pure, total term, and a pipeline that must carry it to a binary. CertiRocq is the only one in the inputs with an end-to-end theorem, and its README states exactly what the theorem leaves out.

> "`certirocq_compile_io_clight` states that every behaviour of the generated Clight program `pc` … terminates with exit code 0 after printing exactly `print_value p v` (`f a` evaluates to `v`), or runs out of memory. … All assume that the runtime (`runtime/gc_stack.c`, `runtime/certirocq_io.c`) meets `runtime_input_spec` … (the GC, `getchar` and `putchar` behave as specified)." (CertiRocq README, real, abridged on the [Rocq runtime page](../languages/rocq/runtime.md#4-certirocq-verified-compilation-to-c-and-wasm))

```
Gallina ─MetaRocq erasure (verified)→ λbox ─→ λANF (CPS or direct, closure conversion) ─→ Clight ─CompCert→ asm
Agda ───agda2lambox (unverified)──────↗                                                └─→ Wasm
                                       └─ Peregrine → WASM, C, LLVM, OCaml, CakeML, Rust, Koka, Lean, F#
```

| Pipeline | Proved | Trusted | Status |
| --- | --- | --- | --- |
| [CertiRocq](../languages/rocq/runtime.md#4-certirocq-verified-compilation-to-c-and-wasm) | Erasure, λANF passes, Clight generation (with CompCert, most of the way to assembly) | Runtime meets its spec (a VST proof of the GC exists separately, and an earlier spec "turned out too weak"); C printer; assembler; linker | Theorem for first-order `A -> B` programs over stdin/stdout |
| [MetaRocq → Malfunction](../languages/rocq/runtime.md#3-verified-extraction) | Erasure and its optimizations, down to OCaml's `Lambda` IR | OCaml's back end; PCUIC strong normalization; kernel agrees with PCUIC | PLDI 2024; run on the verified checker itself |
| [agda2lambox → Peregrine](../languages/agda/runtime.md#agda2lambox-and-peregrine) | Peregrine's tail | The Agda → λ□ step (Haskell code) | New, built on Agda 2.9 |
| [F* Low* → KaRaMeL](../languages/fstar/runtime.md#what-is-proved-about-the-translation) | A paper model of the translation, incl. side-channel trace equivalence "at least until the Clight level" | KaRaMeL, Custard, Cherry implementations; the C compiler | Production C in browsers, kernels, hypervisors; Low* frozen, Pulse replacing it |
| [Dafny → CakeML](../languages/dafny/runtime.md#7-the-trusted-compiler-problem) | Planned: big-step semantics for the Dafny IR | Everything today ("none of these steps are verified") | Started (Dafny 2025) |
| [Idris 2](../languages/idris2/runtime.md#pipeline), Agda's GHC/JS backends, Rocq's classic extraction | — | The whole backend | Production use (Rocq extraction) or research |

What this adds to the Rattle question *(analysis)*: λbox is the closest thing in the inputs to a shared, verified-compilation-ready answer to "what is our MIR?" for a dependently typed core: an erased, untyped calculus that two provers already target and that has verified routes to C and Wasm (not to JavaScript). And CertiRocq's hypothesis on the runtime is the same gap Rattle names for cloud targets, made explicit: even a fully verified compiler ends at a runtime specification someone must trust.

---

## 11. Performance claims and how far to trust them

| Claim | Source | Method | Trust |
| --- | --- | --- | --- |
| BendRT sequential 0.8–1.5× hand-written C; 16 threads 8.8–12.1×; GPU 52–67× on uniform numeric work, loses to 16 CPU threads on divergent work | [BendRT paper](../languages/bend2/runtime.md#targets-and-how-compilation-works) | Self-reported, one machine (M4 Max); paper written by an AI from the author's notes; CUDA unmeasured | Medium-low |
| Bend 1 needed an RTX 4090 to beat 1-core OCaml/JS | Search snippet of a truncated post | Secondary | **Unverified** (Bend page) |
| IVM 63M IPS sequential, 569M IPS ×16 | [Vine docs](../languages/vine/runtime.md#what-the-runtime-reports) | Older format, hardware unstated; docs section marked out of date | Low for absolute speed |
| IVM interaction counts, Depth, Breadth | [Vine repo snapshots](../languages/vine/runtime.md#current-snapshots-in-the-repo-deterministic-counts) | Deterministic, machine-independent | **High** (as counts) |
| Nets ≈ 50–100× native per core | Our estimate from `stream_primes` | Back-of-envelope | **Unverified** |
| Rattle zlib 1.02–2.10× libdeflate compress; 0.85–1.56× decode; 0.13–0.36× on fresh 4 KiB | [Rattle benchmark README](../languages/rattle/runtime.md#6-performance) | Against GCC/Clang -O3 + PGO; loaded shared machines; "preliminary" | Medium |
| Rattle ray tracer 0.9–1.0× Embree (large), 1.2–1.6× (small) | Example README | "from an earlier version of the compiler"; harness not in repo | Low |
| Rattle "10x faster debug builds than Rust", "competitive with LLVM O3" | Top README | Listed as goals; no direct LLVM comparison | Aspirational |
| Blood tools 1.15–39.7× faster than ripgrep/fd/jq/awk | [Vendor pages](../languages/blood/runtime.md#benchmarks-vendor-unverified) | Vendor; each page publishes its losses (bgrep loses 3/30) | Low-medium |
| bgrep 2.3× **slower** than rg on a binary-heavy tree; bfd lost its lead on 16-core APFS | [Issues #25, #10](../languages/blood/runtime.md#independent-checks) | Independent | Medium (counter-evidence) |
| Blood 1.4 s vs Rust 0.6 s on a 30 MB OpenAPI pass, blamed on clones before returned borrows existed | [thermite `scaffold.md`](../languages/blood/runtime.md#benchmarks-vendor-unverified) | First-party, one workload, older Blood | Medium (counter-evidence) |
| Unison JIT 5–10× typical, up to 200× on hot loops; some `Map`/JSON paths slower | [Release notes](../languages/unison/runtime.md#native-code-three-attempts) | Team claims | Medium-low |
| Unison Chez backend "hundreds of times faster" | 2022 | Benchmarks, abandoned path | Historical |
| CPython 3.15 JIT 7–8% geomean x86-64 Linux, 11–12% AArch64 macOS; per-benchmark −15% to +100% | [What's New](../languages/python/runtime.md#jit) | pyperformance | Medium-high |
| CPython free-threading 5–10% single-thread cost (3.14) | What's New | Official | Medium-high |
| Scala.js Wasm ~30% faster compute, ~2× size | [Scala.js docs](../languages/scala3/runtime.md#targets-jvm-scalajs-scala-native) | Docs | Medium |
| .NET allocation "almost as fast as … the stack" | [GC docs](../languages/csharp/runtime.md#2-garbage-collection) | Docs prose | Qualitative |
| Ship CLI tools benchmarked vs ripgrep, fd, jq | [Ship runtime](../languages/ship/runtime.md#targets) | `ship bench` pins a core, reports medians; no figures in inputs | Unknown |
| TS 7.0 "about 10x" | [Announcement](../languages/typescript-effect/runtime.md#typescript-7-and-the-native-compilers) | Read via summary | Medium |
| Wing simulator test file 0.54 s; `tf-aws` test with apply/destroy 1m31 s; simulator "at milliseconds latency" | [Wing runtime §7](../languages/wing/runtime.md#7-performance-facts) | Example CLI output in docs; marketing line | Low (single examples; no compiler, bundle or cold-start figures published) |
| Rust 1.03× C energy, 1.04× time (C = 1.00), ahead of C++ | [Pereira et al., SLE 2017](../languages/rust/runtime.md#11-performance-evidence) | Benchmarks Game programs, 27 languages; van Kempen et al. dispute some normalized results | Medium |
| Cranelift 5–12% faster than LLVM on incremental Zed builds; 10–15% average per crate | [Rust 2026 goal](../languages/rust/runtime.md#2-backends-llvm-cranelift-gcc) | Project measurement, one 16-core machine | Medium |
| Swift RC operations took 32% of run time | [Choi et al., PACT 2018](../languages/swift/runtime.md#9-performance-evidence) | Peer-reviewed, 2018 compiler | Medium for today (old) |
| Swift Wasm JS bridging "up to 40 times faster" (6.4) | Release post | Vendor, no method | Low |
| Koka: allocation-heavy code close to or faster than C++ `std::map`; faster than OCaml, GHC, Swift, Java on the authors' suite | [Perceus TR](../languages/koka/runtime.md#performance-evidence) | Authors' benchmarks | Medium-low |
| Koka handlers: tail-resumptive at virtual-call cost; counter 1.5× faster than OCaml; `mstate` ~5× slower; `nqueens` (multi-shot) OCaml ~5× slower | [genev §5](../languages/koka/effects.md#14-performance-evidence) | Authors' micro-benchmarks; "should not be interpreted as a measure of absolute performance" | Medium-low |
| OCaml 5 effects: mean 1% overhead when unused; fiber switch 23 ns, `perform` 5 ns | [PLDI 2021](../languages/oxcaml/effects.md#how-fibers-work-pldi-2021) | Pre-5.0 prototype, one machine | Medium |
| OxCaml locals: −93% allocation, ~9% faster in `ocamldep` | [ICFP 2024](../languages/oxcaml/runtime.md#performance-evidence) | One program | Medium-low |
| Effekt LLVM backend "competitive"; MLton backend within ~21% of hand-optimized on 6 of 9 benchmarks | [ICFP 2025 abstract; OOPSLA 2023 artifact](../languages/effekt/runtime.md#performance-evidence) | Tables not read; the MLton backend was removed; the website calls LLVM "still significantly slower" | Low |
| MonoMove 22–55× on replayed mainnet transactions, 3–11× end to end | [Aptos announcement via press](../languages/move/runtime.md#performance-evidence) | Vendor, relayed by press | Low |
| SPARKNaCl Sign 93.86 → 27.43 M cycles by tuning without breaking the proof | [Chapman 2021](../languages/spark/runtime.md#performance-evidence) | Author, one RISC-V board | Medium-low |
| ATS Arduino binaries within 50 bytes of C | [Okabe and Xi 2015](../languages/ats/runtime.md#performance-evidence) | Measured, small programs, no GC, no malloc | Medium (size only) |
| Hylo existentialization "competitive" with monomorphization | [MPLR 2025 abstract](../languages/hylo/runtime.md#existentialization-generics-without-boxing-or-copies) | Abstract only | Low |
| Vale: every published number compares Vale's own memory modes | [Vale runtime §7](../languages/vale/runtime.md#7-performance-evidence) | One or two small programs | No cross-language evidence |
| Idris 2 (Chez) checked its own source in 93 s vs Idris 1 in 768 s | [Idris 2 FAQ](../languages/idris2/runtime.md#performance-evidence) | One machine, 2020; FAQ says it cannot be repeated | Anecdotal |
| Agda `-j`: "a speedup of ~3x, at the cost of roughly doubling the maximum memory usage" | [2.9.0 notes](../languages/agda/runtime.md#7-performance-evidence) | Vendor, no table; checker speed, not compiled code | Low-medium |
| Rocq `native_compute` "typically two to five times faster than `vm_compute`" | [Manual](../languages/rocq/runtime.md#10-performance-evidence) | Vendor guidance | Medium (qualitative) |
| HACL* C "as fast as the fastest pure C implementations in OpenSSL and Libsodium"; 1.1–5.7× slower than hand-vectorized assembly | [CCS 2017](../languages/fstar/runtime.md#8-performance-evidence) | Authors, 2017; code deployed in Firefox, Linux, Python | Medium |
| EverParse in Hyper-V under the required 2% throughput overhead | [Everest perspectives §3.3](../languages/fstar/runtime.md#8-performance-evidence) | Authors; five years in production | Medium |
| Cherry: 0.004–0.73× the time of F*'s OCaml backend; within ~0.5–1.5× of Lean and Koka on nine programs; the OCaml gap is mostly F*'s integers | [`cherry.md`](../languages/fstar/runtime.md#8-performance-evidence) | Authors' ports and suite, Dec 2026 | Medium-low; the one RC-vs-RC comparison across languages in the inputs |
| Scylla: safe Rust from HACL* at 0.77–1.05× the C's time | [OOPSLA 2026](../languages/fstar/runtime.md#8-performance-evidence) | Authors, Apple M3 Max | Medium-low |
| Dafny Rust output "at most 22% slower than native Rust" in 9 of 10 benchmarks | [Dafny 2025 abstract](../languages/dafny/runtime.md#8-performance-evidence) | Benchmarks unspecified | Low |
| AWS authorization engine 3× faster than legacy Java, 1 billion requests/s | [ICSE 2025](../languages/dafny/runtime.md#8-performance-evidence) | A custom idiomatic Java compiler, not the stock backend | Medium (for that compiler) |
| Cedar median 4–11 µs per request; 28.7–35.2× OpenFGA, 42.8–80.8× Rego | [OOPSLA 2024](../languages/cedar/runtime.md#2-performance-evidence) | Authors' models; OpenFGA's in-memory store "not optimized" per its developers | Medium-low |
| Cedar Lean model vs Rust on DRT inputs: 5 vs 7 µs (blog) or 6 vs 10 µs (FSE) | [Cedar runtime §2](../languages/cedar/runtime.md#2-performance-evidence) | Two sources disagree | Low |
| warpspec PaxosCommit (~1.36 billion states): TLC 4 h 40 min → 74.9 s on 24 cores, 3.65 s on an RTX 5090 | [warpspec README](../languages/tla/runtime.md#the-2026-wave-of-new-checkers) | Vendor, not reproduced | Low |
| everystate PaxosCommit 16.31 s vs TLC 153.9 s, single worker | [everystate README](../languages/tla/runtime.md#the-2026-wave-of-new-checkers) | Vendor; TLC column "from an earlier run" | Low |
| RaftMongo: 42,034 states in 2 s; 371,368 states in 14 min | [MongoDB, PVLDB 2020](../languages/tla/runtime.md#performance-evidence) | First-hand, measured | Medium |
| P USB driver: same 4 ms average as hand-written KMDF; ModP Multi-Paxos at 72–80% of EPaxos | [PLDI 2013, OOPSLA 2018](../languages/p/runtime.md#performance-evidence) | Authors, one small driver; generated C on their runtime | Medium-low (historical) |
| GHC LLVM "much faster code" for numeric/array code at "a significant increase in compilation times" | [User's Guide §5.10](../languages/haskell/runtime.md#6-performance-evidence) | Vendor guidance, no numbers | Qualitative |
| Racket CS: production programs "between slightly faster and 50% slower" than BC; startup 462 vs 269 ms | [ICFP 2019](../languages/racket/runtime.md#4-performance-evidence) | 2019, before CS became default | Medium (dated) |
| Racket parallel threads ×3.7–×5.4 on 4–8 threads | [Racket blog 2025](../languages/racket/runtime.md#4-performance-evidence) | Single runs on an M2 | Low-medium |
| Ur/Web TechEmpower fortunes: 2nd of 103 (Round 10, 2015, 219k req/s); 49th of 518 (Round 23, 2025, 637,818 req/s); update test 85th of 102 (2015), 411th of 484 (2025) | [Ur/Web runtime §5](../languages/urweb/runtime.md#5-performance-evidence) | Third-party benchmark over a decade; the author partly wrote the entry; 2025 ranks computed by the page from raw data | Medium-high (as rankings); the update result has a stated cause: every request is a serialisable transaction |
| Links page build median 465 ms vs Java 86 ms; 2 queries vs 8,995 for the disease list | [Links runtime §9](../languages/links/runtime.md#9-performance-evidence) | One real application, one laptop | Medium (one case) |
| Links WasmFX 10–45× faster than the interpreter; CPS JS about 2× slower than the interpreter | [Chevalier 2025](../languages/links/runtime.md#5-the-webassembly-backend-branch) | Three toy programs, research engine; summary and table disagree | Low |
| `purs-backend-es`: 25–35% runtime, 20–25% minified size | [PureScript runtime §7](../languages/purescript/runtime.md#7-purs-backend-es-the-optimising-backend) | Authors' observation, no method | Low |
| BeamAsm: "no difference to up to four times as fast" as the interpreter | [Elixir runtime §3](../languages/elixir/runtime.md#3-beamasm-the-jit) | Vendor, no suite cited | Low-medium |
| A new BEAM process: 327 words | [Efficiency guide](../languages/elixir/runtime.md#10-performance-evidence) | Measured, reproducible | High |
| Julia: turning off type inference 5.6×–2151× slower, devirtualization 5.3×–1905×, LLVM optimisations only 1.1×–7.1× | [OOPSLA 2018 §6.4](../languages/julia/runtime.md#7-performance-evidence) | Peer-reviewed, Julia 0.6 | Medium-high for the shape, dated |
| Julia 1.13: ~30% less precompile time than 1.12, ~20% faster startup | [1.13 highlights](../languages/julia/runtime.md#7-performance-evidence) | Vendor, geometric mean over 39 workflows, method stated | Medium |
| Terra DGEMM within 20% of ATLAS; Orion up to 3.4× hand-written C | [Terra runtime §7](../languages/terra/runtime.md#7-performance-evidence) | Authors, 2013–2014, one machine | Medium-low |
| Nix: 16-byte values −20% max heap; parallel marking 24.3 s → 18.9 s; mimalloc 5–12% | [Nix runtime](../languages/nix/runtime.md#performance-evidence) | Release notes, relative | Medium (relative only) |
| CUE Billion Laughs: 203 unifications after structure sharing; a 1000-reference chain ~500,000 → ~2,000 conjunct operations | [CUE runtime §3](../languages/cue/runtime.md#3-why-evaluation-can-be-exponential) | Project's own issue update | Medium-low; no independent benchmarks |
| Flix full tail calls 1.2×–2.0× vs method calls; Benchmarks Game 1.0×–2.5× slower than Scala | [CC 2018](../languages/flix/runtime.md#performance-evidence) | Measured on a superseded backend | Low for today |

Pattern: the only performance number in the inputs that is reproducible by construction is the net interaction count. Every wall-clock figure for the newer languages (Bend 2, Rattle, Blood, Unison JIT) is self-reported, except Blood's issue reports (#25, #10), which are independent and contradict some vendor figures. Batch A does not change that: its effect-handler numbers (Koka, Effekt, OCaml) are all from the implementers' own papers, and the one peer-reviewed cross-language study (Rust, SLE 2017) is disputed. The most decision-relevant figures for this design are the handler costs: one-shot tail-resumptive operations are cheap under every scheme, and the schemes part ways on general and multi-shot resumptions (Koka faster at multi-shot, OCaml fibers faster at general one-shot).

Changed with Batch B: the batch's strongest performance evidence is from deployment rather than benchmarks (F*'s HACL* and EverParse in production C, Dafny at AWS, Cedar in Verified Permissions), and in two of those cases the stock compiler was not what shipped: AWS wrote a custom Dafny-to-Java compiler for the authorization engine, and VeriBetrKV a custom C++ backend. The model-checker numbers (warpspec, everystate) are vendor claims; their pattern, per the TLA+ runtime page, is that cost is distinct states × cost of evaluating `Next`, and the 2026 checkers attack the second factor with compilation and GPUs. The one figure in the inputs that compares RC runtimes across languages, Cherry against Lean and Koka, is from the Cherry authors' own ports.

Changed with Batch C: the batch brings the only third-party benchmark series in the inputs that follows one language's runtime over a decade, Ur/Web on TechEmpower, and it shows a no-GC, whole-program-optimised server falling from 2nd to 49th on its best test as the field grew and tuned, while staying near last on updates because of a semantic choice (serialisable transactions), not codegen. Julia's OOPSLA 2018 ablation is the most decision-relevant figure: its speed rests on type inference and devirtualization (thousands of times slower without them), much less on LLVM's optimisations. Nix and CUE quantify only relative improvements to their evaluators; their pages show evaluation cost as a recurring user problem rather than a measured absolute. The Flix and Links figures are for superseded or unmerged backends.

---

## 12. Tensions

### 12.1 One semantics, four engines, three backends

```
                  kernel terms (meaning)
        ┌───────────────┼──────────────────┬───────────────┐
   interpreter/search   SMT encoding       LLVM native     JS backend
   (Checked, Sampled)   (Proved)           (+wasm)         (frontend)
```

| Pull | Evidence |
| --- | --- |
| Backends drift from the theory | Bend: "proofs are about the theory, and backends can still disagree" (NaN, share cap, traps) |
| Parity must be tested | Ship checks `Std.Machine` lowerings across LLVM, interpreter, JS |
| Logical vs runtime models | Lean: two models per type, linked by `@[csimp]` (proved) or `@[implemented_by]` (not) |
| §1.4 forbids copies | "The code the prover reasons about is the code that runs" vs every fast runtime representation above |
| A local emulator as an extra target | Wing's `sim` enforces lift-derived grants, the cloud enforces IAM; "emulator and cloud policy semantics can diverge", and GCP/Azure compile less than `sim` ([Wing phases §14](../languages/wing/phases.md#14-options-this-suggests), [runtime §3](../languages/wing/runtime.md#3-platforms-and-the-sdk)) |
| Number semantics differ per target | Effekt: `Int` is a double on JS, `i64` on LLVM, a fixnum on Chez; OCaml: `int` 32-bit on JS, 63-bit native, and hashing/comparison/marshalling "can yield results different"; Koka maps `int` to `BigInt` on JS to keep one meaning; Idris 2's `Int` became a 32-bit `Number` on JS (its pages list "Different meanings of `Int` per backend" under options to leave); Dafny keeps unbounded `int` everywhere at the price of a `BigNumber` per JS integer |
| Two handler runtimes to keep equal | Koka (`hnd.c` / `hnd.js`), Effekt (CPS runtime / `rts.ll`); Effekt's re-entrant resumption panics on LLVM only |
| One front end for prover and compiler | SPARK: GNATprove and GNAT read the same expanded tree, so "the verified tree is the compiled tree" (the prover must model every expansion) |
| One term, three evaluation strategies | Agda: the checker, GHC (lazy) and JS (strict, unmemoised lets) evaluate the same term differently; its runtime page asks "One evaluator or three?" against "the code the prover reasons about is the code that runs" |
| One model, several checkers that disagree | TLC vs Apalache on `getOnlyElement`; TLC's `RandomElement(S) = RandomElement(S)` can be FALSE; Quint's second evaluator returned 2 for the size of a two-equal-sets set; FuzzTLA found 110 issues across four tools ([§5](#checkers-as-runtimes-one-model-several-evaluators)) |
| Verified program, wrong executable | Dafny's unreleased fixes (C++ bitvector truncation, Rust parentheses, JS output over 64 KB); F*'s Custard cast fusion "wrong on *every* Custard backend" and a pure-classified recursive call deleted; KaRaMeL's six testing-found bugs (C integer promotion, `NULL+0`) |
| Model and code as separate artefacts | P gave up generating code (C until 2018) and now checks production logs against its monitors (PObserve); TLA+ users report drift ("How do we know that the executable code correctly implements the verified design? … we don't") |
| One program, two tiers, two runtimes | Ur/Web: regions on the server, a GC in the browser, and a "too higher order" limit on one side only; Links: `Int` differs between tiers past 2⁵³, shallow handlers server-only ([tiers](#one-program-several-machines-at-once-tiers)) |
| The host's value model as the semantics | PureScript keeps JS's: 32-bit wrapping `Int`, UTF-16 strings with lone surrogates, `__proto__` labels, the problems design.md §1.1 lists; its alternate backends must then reproduce JS behaviour with no spec beyond the lazy-initialisation rule |
| Several implementations of one language, no spec | Nix: C++ Nix, Lix and Snix negotiate behaviour through a shared, implementation-independent test suite run against "latest Nix, Nix 2.3 and Lix" |

### 12.2 GC-free vs closures and sharing

| Want | Conflicts with |
| --- | --- |
| No GC / no RC (ownership, affine, nets) | Reusable closures (Bend rejects `map`; Blood keeps closure literals second-class), shared immutable graphs (Blood: explicit clones, vectors of `Copy` records linked by integer ids, or a linear `Shared<T>` released by hand) |
| Free sharing (RC, GC) | Invisible performance cliffs (Lean, Koka, Swift CoW), identity (GC), atomic counts (Swift ARC) |
| No GC, no RC, no lifetimes (Hylo MVS) | Graphs become indices; Hylo has not yet compiled a lambda |
| `cap` linear, `data` freely shared, `code` shippable | Three disciplines in one runtime; Ship shows modes can mix on one value |
| A verified GC-free tier beside a functional tier (F*) | The runtime-free C backend rejects closures ("no natural compilation scheme to C"), so generic code is specialized away; the functional tier needs Cherry's RC. Changed with Batch B: F* ships both and they meet only at extraction |
| A GC-free server from a higher-order language (Ur/Web) | Changed with Batch C: Ur/Web pays for no GC by removing every closure at compile time, so some well-typed programs do not compile ("Anonymous function remains at code generation"), with errors after type checking that point into generated code; its own question for us is whether "no closure survives to run time" could be a checked property instead of a late optimiser failure |
| No closures at run time at all (Terra) | Staged closures (environment fixed when Lua defines the function) are free and shippable; any run-time environment is a hand-built struct nobody frees |

### 12.3 Nets: parallelism vs per-core speed

| | Nets (IVM) | Ownership fork/join (BendRT) |
| --- | --- | --- |
| Parallelism | Automatic, any redex | Explicit, balanced by programmer |
| 16-core scaling | 9.2× (one program) | 8.8–12.1× |
| Per-core | ~50–100× native *(estimate)* | 0.8–1.5× C |
| Irregular work | Exploited | "Skewed work silently serializes" |
| Optimal sharing | Yes (labelled fragment) | Lost |
| Cost model | Exact counts, hard to predict | "a cost model a programmer can read" |

And Taelin's framing: "parallelism is inherently competing with laziness".

### 12.4 Serialization vs identity and trust

Unison ships closures freely but trusts that `Code` matches its hash and loses sharing; Ship refuses to ship functions at all; effect hashes functions randomly per process. design.md wants closure hash = deploy identity *and* `cap` never captured.

Wing (added with the thirteenth language) is a fourth point: it ships closures as compiled code plus captures copied as source text, keeps resources out of the copy by turning them into env-var-backed clients (close to `cap` never serialized), and gives closures no identity at all, because their code is fixed only after the whole deploy stage has run ([§9.3](#93-from-deploy-stage-to-runtime-wings-two-phase-pipeline)).

Changed with Batch A: three more points ([§9.4](#94-what-identifies-shipped-code)). Aptos Move stores closures by function **name**, so a stored closure survives an upgrade that changes the body but runs code it was not built against; it pays with `#[persistent]` signatures frozen forever, a runtime reentrancy lock, and spec-language additions to verify dynamic dispatch. OCaml marshals closures by **code position + MD5**, which is safe only between identical binaries and leaves captures unspecified. Swift sidesteps the question: distributed actors send calls, not closures. Move also shows the trust half of the tension handled at the receiver: the bytecode verifier re-checks shipped code on chain, so the sender's compiler is not trusted.

Changed with Batch B: Haskell and Racket add two compiler-derived schemes ([§9.4](#94-what-identifies-shipped-code)). Both refuse what cannot travel, Haskell statically (non-top-level captures, missing `Typeable`) and Racket only at run time (an "unsafe context" error, unserializable parameters and store). Both bind to exact code, and Racket's documentation shows the operational consequence for state that outlives a deploy: every stored continuation becomes unreadable after any edit.

Changed with Batch C: the batch adds the production case and the cautionary case ([§9.5](#95-shipping-closures-at-run-time-the-beam-and-flame), [§9.6](#96-what-a-redeploy-does-to-code-already-in-flight)). The BEAM ships closures freely between nodes by module digest and trusts every node in the cluster completely, so identity is exact and trust is total; FLAME turns that into elastic compute by making the receiver "the same image". Links ships server continuations to the least trusted party there is, the browser, with neither identity checks nor authentication. Ur/Web takes Ship's side on the network boundary (functions never enter URLs) while still shipping client closures inside pages. Julia sits between: closures by generated name, code included only for REPL-defined lambdas. The tension design.md §8.2 states (closure hash = deploy identity, `cap` never captured) is untouched by the batch, but the batch shows the third requirement neither half covers: authenticating a payload that comes back from a party you do not trust.

### 12.5 Verified compilation vs our TCB

Rattle proves codegen to bytes, yet its own conclusion is that for cloud targets the runtime and the cloud dominate the TCB. Our JS target runs on a host whose semantics no input proves anything about.

Changed with Batch B: CertiRocq confirms the point from the prover side. Its end-to-end theorem holds only if the C runtime (GC, `getchar`, `putchar`) meets a stated specification, and the printer, assembler and linker remain trusted ([§10.3](#103-verified-extraction-from-provers)). The other industrial provers chose differently: F* proved a paper model and tests its extractors, Dafny tests, and Cedar proves an executable Lean model and differentially tests the production Rust against it. No Batch B route to JavaScript is verified in any part; the shortest is Rocq's two unverified hops through OCaml. Batch C adds a deployment-side version of the same point: Nix's trust in a binary cache is, in its manual's words, "a fundamentally subject policy choice", because an input-addressed output can only be audited by rebuilding it, and its multi-user daemon is a large trusted base with 2026 privilege-escalation fixes ([Nix store §6, §8](../languages/nix/store.md#trust-is-a-policy-not-a-proof)).

### 12.6 Multi-shot continuations vs native speed

Unison's JIT compiles only affine handlers; multi-shot exits to the interpreter. Nets make one-shot free and multi-shot hazardous. Blood takes the far end: no continuations at all, so a known layer can compile to direct calls (Inferred, medium), and pausing is a `suspends` operation the runtime implements. The verifier's search may want multi-shot ([OQ 11](../design.md#open-question-11-continuations)).

Changed with Batch A: native multi-shot is no longer interpreter-only. Koka builds continuations from reference-counted closure chains during unwinding and dups them only when a resumption is shared (OCaml is "about 5× slower" on `nqueens`); Effekt's LLVM runtime copies stack segments only when shared. OCaml 5 sits at the other end: one-shot fibers, multi-shot refused because it "would easily break linearity of resources such as sockets and file descriptors". The tension moves from speed to **resources**: Koka's `finally` runs once per strand, Effekt has no finalization and no linearity, and the POPL 2024 fix the Effekt page cites, control-flow linearity, records in each operation's type whether its continuation may be resumed twice ([Effekt effects §17](../languages/effekt/effects.md#17-effects-and-linearity)). Changed with Batch C: that fix was made in Links, where a multi-shot handler had duplicated a linear session channel, and the Links pages qualify it: it ships, but only under `--track-control-flow-linearity`, off by default on `master` and on the 2026 `eio` branch, so the default build keeps the unsound rules ([Links memory, corrections](../languages/links/memory.md#corrections-applied-to-other-pages)).

Changed with Batch B: Racket shows multi-shot delimited continuations as the default control primitive of a production native runtime, so the question is no longer only whether multi-shot can be fast but what it does to resources: Racket answers with `dynamic-wind` (every protocol decides what re-entry means) and custodians, and its continuations cannot be sent to another place. Idris 2 shows the resource side from types: its page asks how linear resources should interact with handlers that abort or resume more than once, and it has no answer in the language today.

Changed with Batch C: Flix shows multi-shot is possible on a VM with no continuation support at all, by copying frame objects at capture, with no published cost figure; its handlers are dynamic, deep and multi-shot, and a spawned thread may not carry an unhandled algebraic effect, which keeps every resumption on the thread that captured it.

### 12.7 RC on JS

The leaning in §12 (Perceus) and the JS requirement in §14 meet nowhere in the inputs: no surveyed language runs RC-with-reuse on JS; Bend's JS target uses the host GC and runs forks sequentially. Changed with Batch A: Koka (the source of Perceus) and Effekt both ship an RC native backend beside a GC'd JS backend from one Core, which shows the combination is buildable; both drop RC and reuse on JS rather than emulate it. The gap that remains is narrower: no input measures what losing reuse costs on JS, and none keeps in-place update on JS by a static uniqueness mechanism instead ([Koka runtime, question 1](../languages/koka/runtime.md#questions-it-raises)). Batch B leaves this unchanged: Idris 2 (RefC reuse, GC on JS) and Dafny (RC on Rust and C++, GC on JS) follow Koka's split, and Idris 2's linearity, which could justify in-place update statically, is erased before any backend sees it. Batch C leaves it unchanged too: Ur/Web's no-GC native server and GC'd JS client are the same split by tier rather than by backend, and the BEAM's in-place updates of provably unshared tuples are a compiler analysis on a GC'd VM with no JS target.

### 12.8 Direct-style effects vs a JavaScript host

Added with Batch A. Plain JS has no stack switching; on Wasm, JSPI needs Chrome 137 or Node 25 and Wasm stack switching is still behind a flag in Chrome 148. So every effect-handler language that targets JS either never switches stacks (Koka's evidence passing, Effekt's CPS) or transforms code on that target only (js_of_ocaml's selective CPS or double translation). The fast native schemes (OCaml fibers, Effekt's segmented stacks) are the ones that do not carry over, and OCaml reports that "an effect cannot be performed across a JavaScript frame", the same limit native OCaml has across C frames ([§5](#how-handlers-and-continuations-are-compiled-per-target)). For a language whose Layers are handlers and whose frontend target is JS, this is where the native and JS semantics are most likely to part *(analysis)*.

Changed with Batch B: the two runtimes with general continuations (Racket on Chez, GHC) confirm the split. Neither carries continuations to JavaScript: RacketScript drops them along with tail calls, and GHC's primops have no stated JS support. GHC's wasm backend takes the remaining route, bringing its own scheduler into Wasm so a JS promise suspends a green thread, which costs a full runtime and GC in linear memory ([§5](#how-handlers-and-continuations-are-compiled-per-target)).

Changed with Batch C: Links is the oldest input on this side of the tension, compiling the browser half of a program to CPS JavaScript with a yield on every application (so JS without threads can interleave processes) and trampolines for stack depth, since 2006; its own 2025 measurements put that CPS output at about twice the run time of its server interpreter, and its WasmFX branch (engine stack switching) at 10–45× faster than the interpreter. PureScript sidesteps handlers on JS: its platform effects are thunks (`Effect`) and a scheduler written in JS (`Aff`), with row-typed handlers only as a library (`Run`) the ecosystem mostly does not use.

### 12.9 Erasure vs runtime reflection

Added with Batch B. Two goals pull on the same compiler step: dependent types that cost nothing at run time, and total runtime reflection ([§1.6](../design.md#16-additional-requirements-from-the-design-discussion)). Every Batch B prover erases types before code generation (Agda, Rocq, F*, Dafny), so nothing reflective is left. Idris 2 is the one that makes the choice per binder: "relevance, not 'being a type', decides what exists at run time", so a type kept at quantity ω can be matched at run time and on JS is an object whose `h` names the type, while everything at 0 is gone ([Idris 2 runtime, JavaScript](../languages/idris2/runtime.md#how-values-map)). Haskell keeps type identity only where a `Typeable` dictionary is asked for, and that is also what static pointers need to ship code. *(analysis)* The option this suggests is that reflection is a relevance annotation the user pays for where used, not a property every value carries.

Changed with Batch C: Julia is the opposite end. Every value carries its concrete type at run time, dispatch reads it, and the compiler recovers speed by specialising per type tuple; the price shows up when the runtime must be removed: `--trim` static executables and the third-party Wasm compilers accept only code with no dynamic dispatch and no reflection. Elixir's set-theoretic types are sound *and* erased, gaining precision from the checks the BEAM already performs at run time ("strong arrows"). PureScript erases types but not type-class evidence, so type-level programming leaves dictionaries at run time.

### 12.10 Optimising across code vs replacing code while it runs

Added with Batch C. Whole-program optimisation assumes the program is fixed; hot loading, shipped closures and long-lived payloads assume it is not ([§6.5](#65-code-generated-specialized-or-replaced-while-the-program-runs), [§9.6](#96-what-a-redeploy-does-to-code-already-in-flight)).

| Choice | Who | Gains | Costs |
| --- | --- | --- | --- |
| Whole program, fixed | Ur/Web, Flix, F*'s Custard | Closures and polymorphism removed (no GC on Ur/Web's server), monomorphized generics, purity reflection, tree shaking | No separate compilation; Ur/Web: 30 s builds for a small app; nothing can be replaced without a full rebuild |
| Late-bound module boundaries | BEAM | Two versions of a module live at once; closures cross nodes | No cross-module inlining by default; every remote call is a lookup |
| Optimise, then invalidate | Julia | Specialised native code for generic definitions | Loading one package can force recompilation of another's cached code; world-age errors when new methods are used too early |
| Assume the program never changes | Links ("we assume that the program itself is fixed over time", 2006) | Small payloads (defunctionalised ids) | The assumption a deploy breaks |

*(analysis)* A content-addressed codebase changes the terms: a definition that never changes under its name can be inlined and specialised freely, and a new version is a new name, so "replace code while it runs" becomes "run new names beside old ones". That is the BEAM's two-version rule at definition granularity, and Julia's page draws the same conclusion about invalidation.

---

## 13. Ideas available to us

| # | Idea, as an option | Source | Link |
| --- | --- | --- | --- |
| 1 | Use FBIP RC with reuse as the default memory model | Lean | [runtime](../languages/lean4/runtime.md#reference-counting-and-reuse-functional-but-in-place) |
| 2 | Count only types the compiler finds shared ("hot" types); lend read-only arguments | Bend 2 | [runtime](../languages/bend2/runtime.md#targets-and-how-compilation-works) |
| 3 | Make uniqueness/locality/linearity optional modes, checked statically, with `heap: 0` tests | Ship | [type-system](../languages/ship/type-system.md#modes) |
| 4 | Make GC allocation an effect that can be forbidden transitively | Ship | [overview](../languages/ship/assessment.md#allocation-is-an-effect-you-can-forbid) |
| 5 | Use lexical regions/arenas for request-scoped workloads (Workers, Lambda), provided as an effect with escapes rejected | Blood (`provide { std.mem.Arena } { … }`) | [runtime](../languages/blood/runtime.md#questions-for-us), [memory §3](../languages/blood/memory.md#3-who-frees-and-when) |
| 6 | Give borrowed views compiler-checked lifetimes as a mode, not a separate kind | C# `Span`/`ref struct` | [runtime](../languages/csharp/runtime.md#3-value-types-spans-and-ref-safety) |
| 7 | Keep a logical model and a runtime model per built-in type, linked by proved replacements | Lean `@[csimp]` | [runtime](../languages/lean4/runtime.md#logical-model-vs-runtime-model) |
| 8 | Get parallelism from static ownership (fork/join over owned values) without a net runtime | Bend 2 | [runtime](../languages/bend2/runtime.md#bendrt-the-runtime) |
| 9 | Use a flat evaluator (no C stack) so one output serves CPU and GPU | BendRT | [runtime](../languages/bend2/runtime.md#bendrt-the-runtime) |
| 10 | Run a net backend for pure, total code (search, kernel normalization), kernel terms remaining the meaning | Vine, HVM4/5 | [overview](../languages/vine/assessment.md#position-b-nets-as-a-backend-for-pure-total-code) |
| 11 | Type deploy-time Outputs as linear expectations `~T`; report a cycle with no stub as a "vicious circle" | Vine | [overview](../languages/vine/assessment.md#position-c-inverse-values-as-the-model-for-outputs-and-cycles) |
| 12 | Report a deterministic step count in verdicts (`Checked in 1.2M steps`), plus Depth/Breadth for parallel backends | Vine IVM | [runtime](../languages/vine/runtime.md#what-we-take) |
| 13 | Restrict any net-based execution to `data`/`cap`, never `code`, to avoid dup-of-dup | Bend 2 Q4 | [runtime](../languages/bend2/runtime.md#questions-for-us) |
| 14 | Make the compiled artifact a canonical graph with hash names, so codegen, comptime eval and hot-loading are one operation | Vine | [metaprogramming](../languages/vine/metaprogramming.md#8-interaction-nets-as-code-as-data) |
| 15 | Use structured names (`path#payload[children]`) for specializations and stages | Vine Hedera | [runtime](../languages/vine/runtime.md#in-current-hedera-ivy) |
| 16 | Keep one portable IR with per-runtime lowerings (heterogeneous systems) | Vine Hedera | [runtime](../languages/vine/runtime.md#heterogeneous-nets-hedera-257) |
| 17 | Use a typed, versioned tree as the distribution format feeding every backend | Scala TASTy | [runtime](../languages/scala3/runtime.md#tasty-as-the-distribution-format) |
| 18 | Ship closures by hash with sync-on-demand; root value + transitive code as the deploy artifact | Unison Cloud | [runtime](../languages/unison/runtime.md#cloud-deploy-artifact) |
| 19 | Validate received code against its hash by default (Unison leaves it optional) | Unison #3057 | [runtime](../languages/unison/runtime.md#serialization-of-values-and-closures) |
| 20 | Preserve sharing in serialized values (Unison does not) | Unison #3449 | same |
| 21 | Hash the derived codec, not hand-written tags, for RPC schema identity | Ship (gap) | [effects](../languages/ship/effects.md#rpc) |
| 22 | Forbid encoding functions except through a dedicated `code` kind | Ship | [metaprogramming](../languages/ship/metaprogramming.md) |
| 23 | JIT the common one-shot/tail-resumptive handler, exit to an interpreter elsewhere; LLVM need not cover everything on day 1 | Unison 2.0 | [runtime](../languages/unison/runtime.md#native-code-three-attempts) |
| 24 | Make FFI a capability (`extern service`) so tests provide fakes and IAM sees it | Blood | [effects](../languages/blood/effects.md#ffi-is-an-effect-extern-service-real) |
| 25 | Let a requires-`extern` obligation propagate to callers until discharged behind a safe boundary | C# 15 | [runtime](../languages/csharp/runtime.md#34-unsafe-and-the-c-15-memory-safety-preview) |
| 26 | Treat foreign contracts as named axioms listed in verdicts; fail proof gates that depend on them | Rattle, Bend 2 | [Rattle](../languages/rattle/runtime.md#the-theorem), [Bend](../languages/bend2/effects.md#foreign-effects) |
| 27 | One foreign import per backend for each effect | Bend 2 | [effects](../languages/bend2/effects.md#foreign-effects) |
| 28 | Mode annotations on foreign handles (`uses Must`, `escape Never`, `@ local` callbacks) | Ship | [runtime](../languages/ship/runtime.md#foreign-bindings-with-modes) |
| 29 | Feed proof facts and refinements to codegen to drop bounds/overflow/tag checks | Ship, Bend 2, Blood | [Ship](../languages/ship/runtime.md#facts-proofs-used-to-delete-checks), [Blood](../languages/blood/type-system.md#how-checks-are-discharged-inferred) |
| 30 | Run untrusted optimizer searches behind proved or tested checkers | Rattle | [runtime](../languages/rattle/runtime.md#backend-search-then-a-proved-check) |
| 31 | State "what is our MIR": prove about the elaborated kernel term, trust and fuzz the elaborator | Rattle | [runtime](../languages/rattle/runtime.md#questions-for-us) |
| 32 | Keep an environment-assumption ledger per target/cloud, printed in verdicts | Rattle (L1–L21, U1–U13) | same |
| 33 | Check backend parity by running the same tests on interpreter, LLVM and JS | Ship | [runtime](../languages/ship/runtime.md#targets) |
| 34 | Guaranteed tail calls and call policies (`TailLoop`, `#tail` → `musttail`) | Ship | [runtime](../languages/ship/runtime.md#call-policies-and-guaranteed-tail-calls) |
| 35 | Packed variant layouts and niches, pinned by allocation tests | Ship | [runtime](../languages/ship/runtime.md#packed-representations) |
| 36 | AOT as the default; a construct that can't run on a target doesn't type-check for it | C# Native AOT (as a lesson) | [runtime](../languages/csharp/runtime.md#4-native-aot) |
| 37 | Cross-compile every target from every host by shipping libc sources | Zig | [runtime](../languages/zig/runtime.md#cross-compilation) |
| 38 | Declaration-level incremental analysis over an acyclic dependency graph | Zig | [runtime](../languages/zig/runtime.md#incremental-compilation) |
| 39 | A fiber runtime with an operation budget and structured scopes, specified rather than host-timer-defined | effect | [runtime](../languages/typescript-effect/runtime.md#effects-runtime) |
| 40 | Emit `.d.ts` + ESM; functions over methods so bundlers can prune | TS + effect | [runtime](../languages/typescript-effect/runtime.md#bundling-and-tree-shaking) |
| 41 | Lazy imports with errors at first use, for deploy-stage code touching heavy modules | Python 3.15 | [runtime](../languages/python/runtime.md#interpreter) |
| 42 | Compile runtime-stage code into separate files per closure, so deploy-only code never enters a bundle (no runtime flag to fold) | Wing | [phases §7](../languages/wing/phases.md#7-bundling-tree-shaking-and-cold-start) |
| 43 | Lift captured data by value at the end of the deploy stage, so deploy-time tokens and late values are included; identify the result by content hash | Wing (fix suggested on its page) | [phases §6.2](../languages/wing/phases.md#62-what-can-be-captured) |
| 44 | Carry deploy-time unknowns to the runtime as environment variables named per value | Wing tokens | [phases §6.6](../languages/wing/phases.md#66-deploy-time-unknowns-tokens-and-environment-variables) |
| 45 | A local emulator target that enforces the derived policy on every call | Wing `sim` | [runtime §5](../languages/wing/runtime.md#5-the-simulator-and-console) |
| 46 | Ship the compiler as WASM inside the JS toolchain, shared by CLI and LSP | Wing `wingc` | [runtime §1](../languages/wing/runtime.md#1-compiler-pipeline) |
| 47 | Delegate state and apply to an existing engine (Terraform/CloudFormation) | Wing (with its cost: refactors rename state keys) | [runtime §4](../languages/wing/runtime.md#4-deployment-and-state-are-delegated) |
| 48 | Make the scheduler a swappable service: a thread pool in production, seeded deterministic fibers in a VM for tests | Blood (`Tasks`: `PoolTasks`, `BlockingTasks`, `DeterministicTasks`) | [effects](../languages/blood/effects.md#concurrency-structured-tasks-real) |
| 49 | A fast direct emitter for dev builds and test JIT, LLVM for release, an IR interpreter for search and replay | Blood | [runtime](../languages/blood/runtime.md#targets) |
| 50 | Derive C, Swift and shader layouts from one declaration | Blood (`@derive(abi.C, abi.Metal, abi.Wgsl, abi.Hlsl)`) | [runtime](../languages/blood/runtime.md#interop-real) |
| 51 | A no-allocation contract checked at run time (`@budget(max_heap_allocs = 0)`) on code shipped to wasm or hot loops | Blood | [runtime](../languages/blood/runtime.md#runtime-facts-from-the-binaries-and-bug-reports) |
| 52 | Compile handlers by evidence passing with selective monadic translation, so one Core serves C, Wasm and JS without stack switching; `fun`/`val` operations at virtual-call cost. Cost: join-point growth, a `yielding` test after effect-polymorphic calls | Koka | [effects §13](../languages/koka/effects.md#13-how-handlers-compile-evidence-passing) |
| 53 | Insert RC only in the native backend of a shared Core; the JS backend uses the host GC. Cost: reuse lost on JS, two runtimes to keep in sync | Koka, Effekt | [Koka runtime](../languages/koka/runtime.md#ideas-to-take-options) |
| 54 | Native continuations as RC'd segmented stacks with stable prompts: O(1) one-shot capture/resume, copy only when shared. Cost: native only; re-entrant resumption a run-time panic; relies on LLVM `musttail`/prefix data | Effekt | [runtime](../languages/effekt/runtime.md#the-llvm-runtime) |
| 55 | Price operations by kind in the declaration (`val`/`fun`/`ctl`/`final ctl`), and let a `linear effect` skip the monadic translation. Cost: one more axis on every effect declaration | Koka | [effects §4](../languages/koka/effects.md#operation-kinds-and-what-each-costs) |
| 56 | A zero-size, `local` handler token on `perform` that tells the JS backend which functions need CPS. Cost: says only "inside some handler", not which | OxCaml `Handler.t` | [effects](../languages/oxcaml/effects.md#the-safe-interface-a-handler-token) |
| 57 | Offer several effect strategies per JS/Wasm target (CPS, double translation, JSPI, Wasm stack switching) behind one flag. Cost: code size or engine requirements per choice | js_of_ocaml / wasm_of_ocaml | [OxCaml runtime](../languages/oxcaml/runtime.md#effects-on-the-js-targets) |
| 58 | Compile the JS backend from a stable low-level IR (bytecode) so every feature reaches JS. Cost: non-idiomatic output, number-width differences | OCaml | [runtime](../languages/oxcaml/runtime.md#javascript-and-wasm) |
| 59 | Store closures as (stable function identity, canonical bytes of captures), with layouts derived from the signature and linking deferred to first call; only over signature-frozen functions with storable captures. Cost: identity by name runs new bodies; a hash would pin exact code instead | Aptos Move | [runtime](../languages/move/runtime.md#serialization-of-values-and-closures) |
| 60 | Re-verify shipped code at the receiver (a typed bytecode checked at load), so the sender's compiler leaves the TCB. Cost: a second checker; its bugs are critical | Move | [runtime](../languages/move/runtime.md#options-a-new-language-could-take) |
| 61 | One canonical binary encoding for every storable value (fixed field order, no maps or pointers). Cost: rules out storable references and unordered maps | Move BCS | same |
| 62 | Type every stream or value by its location and quote closures at build time, generating one binary per location. Cost: build-time codegen, no shipping of new code at run time | Hydro (Rust) | [runtime §8](../languages/rust/runtime.md#closures-cannot-be-serialized) |
| 63 | Ship calls, not closures, across the network (distributed actors with a pluggable serialization requirement). Cost: code must be pre-deployed | Swift | [runtime §8](../languages/swift/runtime.md#distributed-actors-serialize-calls-not-closures) |
| 64 | Executors as libraries, so the same `async` code runs on a server pool and on a heapless microcontroller (a "Layer" for the runtime). Cost: ecosystem split, `Send + 'static` bounds | Rust | [runtime §9](../languages/rust/runtime.md#9-async-runtimes-are-libraries) |
| 65 | `core` / `alloc` / `std` layering so each target (Workers, Lambda, Wasm, native) picks what it supports | Rust | [runtime §6](../languages/rust/runtime.md#6-no-runtime-no_std-and-panic-strategies) |
| 66 | Generics compiled once with run-time type witnesses (no boxing), specialized when visible. Cost: runtime metadata; slower unspecialized paths | Swift, Hylo | [Hylo](../languages/hylo/runtime.md#existentialization-generics-without-boxing-or-copies), [Swift](../languages/swift/runtime.md#2-generics-witness-tables-vs-specialization) |
| 67 | A specialization-only subset mode for tiny targets (no metadata, no reflection). Cost: no separate compilation of generics | Embedded Swift | [runtime §4](../languages/swift/runtime.md#4-targets) |
| 68 | An ownership-aware IR (SIL/OSSA, Hylo IR with ghost `access` instructions) where move, exclusivity and lifetime checks are dataflow problems | Swift, Hylo | [Swift](../languages/swift/runtime.md#1-compilation-pipeline-and-irs), [Hylo](../languages/hylo/runtime.md#hylo-ir) |
| 69 | Projections as yield-once coroutines whose frame stays on the caller's stack (ramp / plateau / slide), so views need no heap | Hylo | [runtime](../languages/hylo/runtime.md#subscripts-ramps-slides-and-plateaus) |
| 70 | Contracts on foreign functions that are both proof assumptions and run-time checks | SPARK | [runtime §4](../languages/spark/runtime.md#4-ffi-and-interop) |
| 71 | A proof-justified "checks off" build mode and a minimal runtime profile (no exception propagation once absence of run-time errors is proved), with a link-time check that ghost code is absent | SPARK | [runtime](../languages/spark/runtime.md#what-to-take-options) |
| 72 | Choose the allocator at link time (manual / libc / conservative GC / user), one language from microcontrollers to GC'd apps. Cost: two styles that do not mix | ATS | [runtime](../languages/ats/runtime.md#memory-runtime) |
| 73 | Versioned layout asserts in C code that reads unboxed or mixed blocks, so a representation change breaks the build | OxCaml | [runtime](../languages/oxcaml/runtime.md#unboxed-abi-oxcaml--stable) |
| 74 | Gas (a deterministic step cost) as part of the semantics. Cost: determinism down to the unit; performance work changes costs | Move | [runtime](../languages/move/runtime.md#gas-metering) |
| 75 | An untyped, quantity-free IR after erasure as the backend contract, with shape hints (list, option, record, enum, nat) so backends choose cheap layouts. Cost: backends cannot use types or linearity | Idris 2 `CExp` + `ConInfo` | [runtime](../languages/idris2/runtime.md#pipeline) |
| 76 | Per-backend foreign specifiers on one declaration, as computed values, with implementations addable from another module. Cost: unchecked foreign types; behaviour varies by backend | Idris 2 (`%foreign`, `%foreign_impl`) | [runtime](../languages/idris2/runtime.md#ffi) |
| 77 | Erase per binder (relevance), so runtime type inspection exists exactly where a type is kept at ω. Cost: users annotate; Idris 1 inferred erasure and Idris 2 deliberately does not | Idris 2 | [overview](../languages/idris2/assessment.md#what-to-take-options) |
| 78 | Erase automatically what is provably uninformative: forced indices and single-constructor types with erasable fields (`≡`, `Acc`). Cost: guaranteed only by "at least some" backends unless specified | Agda | [runtime §3](../languages/agda/runtime.md#3-erasure-in-compilation) |
| 79 | Emit an erased calculus that already has verified backends (MetaRocq λbox → CertiRocq, Peregrine) instead of writing native backends. Cost: a Rocq/MetaRocq dependency; typed λ□ for some targets; no JS route | Agda (agda2lambox), Rocq | [Agda](../languages/agda/runtime.md#agda2lambox-and-peregrine), [Rocq](../languages/rocq/runtime.md#3-verified-extraction) |
| 80 | A verified compiler whose theorem names its trusted runtime specification (GC and I/O) as a hypothesis, printed alongside verdicts. Cost: the runtime proof is separate and its spec can be too weak | CertiRocq | [runtime §4](../languages/rocq/runtime.md#4-certirocq-verified-compilation-to-c-and-wasm) |
| 81 | A whole-program, demand-driven, monomorphizing extractor over a typed IR whose one unsafe type (`TAny`) is reported (`--custard_warn_any`). Cost: no library ABI for generics; bounded specialization | F* Custard | [runtime §2](../languages/fstar/runtime.md#2-custard-one-whole-program-extractor) |
| 82 | A ghost < pure < impure lattice at extraction deciding what may be dropped, duplicated or reordered. Cost: a misclassification is a silent miscompilation | F* | [runtime §2](../languages/fstar/runtime.md#effects-at-extraction) |
| 83 | Two GC-free C backends from one IR: a runtime-free one for the verified low-level tier (rejects closures, exceptions, big integers, recursive types) and an RC one for the functional rest. Cost: large generated C (130 MB for the compiler); needs guaranteed tail calls in the C compiler | F* (direct C, Cherry) | [runtime §3](../languages/fstar/runtime.md#3-targets), [§5](../languages/fstar/runtime.md#5-cherry-an-rc-runtime-for-ml-style-f) |
| 84 | Per-target implementation files plus a model implementation that CI checks contains no `assume`/`admit` | F* (`M-c.fst`, `M-ocaml.fst`, `M-model.fst`) | [runtime §6](../languages/fstar/runtime.md#6-ffi-and-interop) |
| 85 | `expect` to re-check assumed extern contracts at run time, and `assert P; expect P` pairs as a cheap miscompilation detector. Cost: run-time checks; testing, not proof | Dafny | [runtime §5, §7](../languages/dafny/runtime.md#7-the-trusted-compiler-problem) |
| 86 | Write the code generator in the verified language over a typed IR, so the generator can itself be reasoned about | Dafny (Rust backend), CakeML effort | [runtime §1](../languages/dafny/runtime.md#1-pipeline) |
| 87 | An IDL that generates idiomatic per-language glue around one verified implementation (a typed interop story for each target). Cost: an IDL layer; runtime types leak into boundaries | Dafny (smithy-dafny) | [runtime §5](../languages/dafny/runtime.md#5-interop-extern) |
| 88 | Prove an executable model in the prover, ship a fast implementation, and differentially test them on random inputs nightly. Cost: two implementations; generators to engineer | Cedar | [runtime §9](../languages/cedar/runtime.md#9-options-this-suggests) |
| 89 | Precomputed transitive closure of hierarchies plus scopes restricted so policies can be indexed and sliced (relevant to IAM checks at run time). Cost: closure repair on updates (a stale-ancestor bug in 4.14.1) | Cedar | [runtime §3](../languages/cedar/runtime.md#3-slicing-indexing-and-level-validation) |
| 90 | A controlled runtime that interleaves only at sends, creates, receives and halts, with schedules saved as replayable files. Cost: sound only when nothing is shared and all nondeterminism goes through the checker | P | [runtime](../languages/p/runtime.md#how-execution-is-controlled-for-checking) |
| 91 | Run the same monitors against production logs as against the model | P (PObserve) | [overview](../languages/p/assessment.md#what-to-take-as-options) |
| 92 | Run several independent checkers on one model and fuzz them against each other; report fingerprint-collision probability with a `Checked` verdict | TLA+ (FuzzTLA, TLC) | [runtime](../languages/tla/runtime.md#the-2026-wave-of-new-checkers), [memory corrections](../languages/tla/memory.md#corrections-applied-to-other-pages) |
| 93 | A canonical trace format for counterexamples crossing tools (ITF, but with canonical sets and maps) | TLA+/Quint (ITF, as a lesson) | [runtime](../languages/tla/runtime.md#serialization-traces-not-closures) |
| 94 | An explicit operational IR for the evaluation strategy (STG) from which both native and JS backends branch | GHC | [runtime §1](../languages/haskell/runtime.md#stg-an-explicit-lazy-machine) |
| 95 | Async JS imports that suspend one green thread until the promise settles. Cost: the language's own scheduler and GC inside Wasm | GHC wasm JSFFI | [runtime §3](../languages/haskell/runtime.md#webassembly-backend) |
| 96 | Closures as static code reference + serialisable environment, with captures restricted to top-level bindings. Cost: programmer marks the static part; same-binary keys unless identity is a hash | GHC `StaticPointers`, Cloud Haskell | [metaprogramming §8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers) |
| 97 | Serializable continuations by whole-program ANF + defunctionalization, refusing dynamic context and mutable store. Cost: unmeasured code growth; only transformed code; run-time refusal | Racket stateless servlets | [runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations) |
| 98 | Multi-shot delimited continuations with tags, plus continuation marks for dynamic context, as the single control primitive (exceptions, parameters, generators as libraries). Cost: re-entry semantics for every resource; native only | Racket on Chez | [effects](../languages/racket/effects.md#options-this-suggests) |
| 99 | A linklet-style IR whose imports and exports are variables, one per phase, so compile-time code is never loaded at run time and modules inline across boundaries | Racket | [runtime §1](../languages/racket/runtime.md#1-pipeline) |
| 100 | Make the verifier the language's own interpreter run on symbolic values (no second semantics) | Racket's Rosette | [rosette §8.3](../languages/racket/rosette.md#83-options-rosettes-design-suggests) |
| 101 | A per-request bump heap with regions around pointer-free sub-computations, reset after each request; long-lived state only in external stores. Cost: only sound for pure code that keeps nothing in memory between requests; closures must be compiled away | Ur/Web | [memory](../languages/urweb/memory.md#19-takeaways-as-options) |
| 102 | Make "no closure survives to run time" a checked property (a mode or effect) of the code bound for a no-GC target, instead of a late optimiser failure. Cost: one more annotation where higher-order code meets that target | Ur/Web (its question 5) | [overview](../languages/urweb/assessment.md#questions-it-raises) |
| 103 | Run every handler as one transaction, restart it on conflict, and release external actions (messages, FFI calls) only at commit. Cost: worst case under write contention (TechEmpower update test) | Ur/Web | [runtime](../languages/urweb/runtime.md#options-this-suggests) |
| 104 | Derive per-handler runtime settings (read-only transactions, skipped set-up, CSRF checks) from a reachability analysis of what each entry point can do. Cost: whole program | Ur/Web | [runtime §2](../languages/urweb/runtime.md#page-handler-classification) |
| 105 | Remote entry points named by stable paths, so pages or clients from an older build keep working while interfaces are kept | Ur/Web `rpc` | [typed web §5](../languages/urweb/typed-web.md#5-rpc-calling-the-server-from-the-client) |
| 106 | Authenticate and version every payload that carries code identity or captured values back from an untrusted party (per-build keys, MACs, or content hashes). Cost: keys to manage, or old payloads rejected | Links (as the gap), Next.js (as the precedent) | [tiers §4.2–4.3](../languages/links/tiers.md#42-security-implications) |
| 107 | Make "can run on that machine" an effect, as `wild` makes "cannot become SQL" one, so a deploy target accepts only closures whose effect row it can serve. Cost: every primitive's location in its effect | Links | [tiers §13](../languages/links/tiers.md#13-options-this-suggests) |
| 108 | Publish the core IR, versioned with the language, as the contract for third-party backends. Cost: untyped, so every backend re-derives invariants; semantics backends must copy have to be written down | PureScript CoreFn | [runtime §2](../languages/purescript/runtime.md#2-pipeline-and-irs) |
| 109 | Representation-transparent values on the JS target (records as objects, newtypes erased) only at an explicit FFI boundary, not as the semantics | PureScript (as a lesson) | [runtime](../languages/purescript/runtime.md#options-this-suggests) |
| 110 | Preemption by a reduction counter in compiled code, so no user loop can starve a scheduler. Cost: a decrement and check per call or back-edge; native calls escape it | BEAM | [runtime §2](../languages/elixir/runtime.md#2-schedulers-reductions-and-preemption) |
| 111 | Two live versions of each unit of code, with explicit switch points and a state-migration hook. Cost: late-bound boundaries, no cross-module inlining; Elixir releases chose redeploys instead | BEAM | [runtime §6](../languages/elixir/runtime.md#6-hot-code-loading) |
| 112 | Ship closures to fresh machines running the same build (FLAME), with links so a dead caller kills remote work. Cost: whole-app boot per runner; a trusted cluster | Elixir FLAME | [effects §9](../languages/elixir/effects.md#9-flame-shipping-a-closure-to-another-machine) |
| 113 | Per-actor heaps with copy on send as the concurrency and failure model of a native runtime: no global pause, crash frees memory, no data races without types. Cost: copying; sharing only through designated off-heap stores | BEAM | [memory](../languages/elixir/memory.md#19-takeaways-as-options) |
| 114 | Run code against a snapshot of definitions (world age), with an explicit call to reach newer ones, so deploy-stage definitions cannot change already-compiled code mid-run. Cost: "method too new" errors | Julia | [metaprogramming §9](../languages/julia/metaprogramming.md#9-eval-and-world-age) |
| 115 | Specialize generic code per concrete type tuple, caching the results by content hash so open definitions do not force invalidation. Cost: compile latency and code size; Julia's caches need invalidation because definitions are open | Julia (cache keyed by content hash is the page's analysis) | [runtime §4](../languages/julia/runtime.md#4-invalidation-and-world-age-in-the-compiler) |
| 116 | Generate, compile, run and measure code in one process, then export the result with no dependency on the generator's runtime; reject cross-stage values that are process-specific (pointers). Cost: a compiler in the process; the rejection Terra lacks | Terra | [staging compared §5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language) |
| 117 | Ship built runtime artefacts as content-addressed closures with roots, garbage collection and atomic generation switches, rather than shipping code into running processes | Nix | [store](../languages/nix/store.md#placement-against-alchemy) |
| 118 | Memoise deploy-stage evaluation per definition by content hash, so editing one file re-evaluates only what depends on it (what Nix and CUE lack). Cost: needs a content-addressed codebase | Nix (as the gap), CUE | [Nix runtime](../languages/nix/runtime.md#options-this-suggests), [CUE runtime](../languages/cue/runtime.md#what-to-take-options) |
| 119 | Effects of the deploy stage as typed tasks scheduled by data dependency (`cue cmd`), each task's output filling constraints others wait on. Cost: one level of staging; the set of tasks known only by evaluating | CUE | [effects §3](../languages/cue/effects.md#3-the-tooling-layer-commands-and-tasks) |
| 120 | Compile effect handlers for a VM without tail calls or continuations by returning `Value \| Thunk \| Suspension` from every call and copying frame objects at capture (multi-shot without stack copying). Cost: an allocation and a test per effectful call | Flix | [runtime](../languages/flix/runtime.md#options) |
| 121 | Forbid foreign calls in dependencies by default and lock each dependency's effect signature, so a package "can only do what its types and effects say". Cost: holds only where the package cannot reach the host | Flix | [effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) |

---

## 14. Contradictions and gaps noticed while reducing

| Item | Detail |
| --- | --- |
| "RTX 4090" quote | [Vine runtime §4](../languages/vine/runtime.md#what-bends-history-adds) presents it as Taelin's words; [Bend 2 runtime](../languages/bend2/runtime.md#why-bend-2-left-hvm) marks it as a secondary search summary, **unverified** |
| design.md §12 leaning (Perceus) + §14 JS backend | No input shows RC-with-reuse on JS. Narrowed with Batch A: Koka and Effekt run one Core with RC on native and the host GC on JS ([§12.7](#127-rc-on-js)); reuse on JS is still unshown, and neither Batch B (Idris 2, Dafny, F*) nor Batch C (no RC language in it has a JS target) changes that |
| design.md §14 "native via LLVM" | Koka (C11, no LLVM) and ATS (C99) reach native through C; Koka's page asks whether any feature (precise tail calls across modules, stack switching for one-shot effects) would force LLVM. Not a contradiction, an untested assumption. Batch B adds more native routes without LLVM: Idris 2 and Racket through Chez Scheme, F* through C (direct and Cherry; Cherry needs `musttail` from GCC 15 or clang), Rocq through OCaml or Clight. GHC is the one Batch B compiler with an LLVM backend, and it keeps its own native code generator as the default. Batch C: Ur/Web reaches native through C; the BEAM through its own template JIT (asmjit); Julia and Terra use LLVM, but as a JIT inside the running process (Terra also ahead of time); Flix and Links have no native route |
| Ur/Web on Links' tiers | [Ur/Web typed web §10](../languages/urweb/typed-web.md#comparison) says Links decides where a function runs by annotation and lists Links' tier check as "Types"; [Links tiers §2](../languages/links/tiers.md#2-location-annotations) shows locations are run-time hints that "are not part of the type", with violations found at run time. The typed versions are the RPC calculi, unimplemented in Links. This page follows the Links page |
| Links' target description | The project site says Links "generates … bytecode for the server"; the source shows the server interprets the IR ([Links runtime §2](../languages/links/runtime.md#2-targets)) |
| Links WasmFX speed-up | The internship report's summary says "about ten times faster than the interpreter, and about twenty times faster than the Javascript backend"; its own table gives about 10–45× over the interpreter, and the report does not reconcile them |
| Links control-flow linearity | Pages elsewhere describe the POPL 2024 fix as having fixed Links; the Links pages say it ships only behind `--track-control-flow-linearity`, off by default. Applied in [§12.6](#126-multi-shot-continuations-vs-native-speed) |
| Popcorn's VM | The Popcorn README says it runs a BEAM VM compiled to Wasm without naming it; earlier Software Mansion material says AtomVM (unverified, per the Elixir runtime page) |
| Terra's own documentation | The 2013 and 2014 papers describe lazy type checking, changed to eager in 2016; the website says an escape is evaluated when a function is *compiled*; `api.md` refers to an "asynchronous compilation" section that does not exist ([Terra memory, corrections](../languages/terra/memory.md#corrections-applied-to-other-pages)) |
| Flix tail calls | `DIDYOUKNOW.md` says Flix "emulates tail calls until Project Loom arrives"; Loom's virtual threads have arrived (Flix uses them) and the JVM still has no tail calls ([Flix runtime](../languages/flix/runtime.md#tail-calls)) |
| Snix and Tvix | Secondary sources disagree on how the two relate today ([Nix runtime §2](../languages/nix/runtime.md#snix)) |
| "Only Wing and Unison ship the later stage" | [Terra staging compared](../languages/terra/staging-compared.md#can-a-later-stage-be-shipped) says only Wing and Unison treat shipping a later stage to another machine as the main use; the BEAM (FLAME), Links and Julia's `Distributed` ship closures between machines routinely, though as run-time calls rather than as a later *stage* of one program. Not a contradiction of the claim as worded, but it should not be read as "only Wing and Unison ship code" |
| Effekt LLVM speed | The ICFP 2025 abstract calls the LLVM backend "competitive"; the website's "Language Evolution" page says it is "still significantly slower" than the removed MLton backend (undated). Both are on the [Effekt runtime page](../languages/effekt/runtime.md#performance-evidence) |
| Vale and reference counting | [Vale overview](../languages/vale/overview.md) describes object graphs "without a borrow checker, a GC or reference counting"; [Vale runtime §3](../languages/vale/runtime.md#3-evaluation-and-calling-convention) says immutable structs over 32 bytes "are reference-counted". The overview states the aim for mutable data; the runtime fact is about immutables |
| Effekt multi-shot | The comparison table in [Effekt effects §20](../languages/effekt/effects.md#20-comparison-with-koka-and-scala-3) says multi-shot has "no restriction"; [§4](../languages/effekt/effects.md#4-resuming-never-once-many) of the same page says the LLVM runtime panics on re-entrant resumption (`Continuation invoked itself`). The restriction is dynamic and per backend; this page uses §4 |
| Move `move`/`copy` inference | The 2020 Resources paper describes liveness-based `move`/`copy` inference; the current Aptos book describes it as ability-based ([Move runtime](../languages/move/runtime.md#pipeline)). Both are reported on the page; which the Sui fork uses is not stated |
| Vine overview "Recommended position" | A map page verdict; README says nothing is designed; treated here as one input |
| design.md §1.3/§1.4 paths | TS page: `packages/domain/src/internal/Wire.ts` and `crates/symbolic/ports/` not in this checkout (README places them on branch `symbolic-compat`) |
| Unison `Value.serialize` arity | One-argument pipeline from the language research vs `Nat -> Value -> Bytes` in base 8.3.1 (noted on the Unison page) |
| Wing compiler as WASM | Why `wingc` targets `wasm32-wasi` is not documented; one platform-independent npm artifact is the Wing page's guess (unverified) |
| Blood dispatch | "Static dispatch · 0 vtable dispatch" is Claimed; compile-time resolution of each `provide` is Inferred (medium); how a program picks a layer from run-time data is Unknown ([Blood effects](../languages/blood/effects.md#what-remains-unknown)) |
| F* Cherry status | The [F* runtime page](../languages/fstar/runtime.md#5-cherry-an-rc-runtime-for-ml-style-f) reports the default `fstar.exe` Cherry-compiled since 14 Dec 2026; `cherry.md`'s "Known gaps" still says compiling the compiler "is a later goal" and the README still calls Cherry "experimental". The page treats the docs as out of date; this page follows it |
| Low* and "reaching C" | The [Rattle overview](../languages/rattle/assessment.md#beside-lean-4-bend-2-f-dafny) says Low*'s claim stops at C and Rattle's reaches bytes; the [F* memory page](../languages/fstar/memory.md#corrections-applied-to-other-pages) says Low*'s claim "does not quite reach C either": the translation is a paper proof about a model, and KaRaMeL is trusted. §10.3 uses the F* page |
| Dafny backend status | The Rust backend is `IsStable = true` but `IsInternal = true` and "not an officially supported backend yet", while AWS ships Rust releases with it; Python is flagged stable while the User Guide says "still under development" ([Dafny runtime §2](../languages/dafny/runtime.md#2-targets-and-their-status)) |
| Cedar Lean vs Rust timings | 5 µs vs 7 µs in the Lean blog; 6 µs vs 10 µs in the FSE paper; both on the [Cedar runtime page](../languages/cedar/runtime.md#2-performance-evidence) |
| Agda JS `primForce` and lets | `primForce`/`primForceLemma` appear both in a commented-out "missing" block and in the primitives list; that a non-strict `let` is recomputed on JS is the page author's reading of the code, undocumented ([Agda runtime](../languages/agda/runtime.md#javascript-backend)) |
| P docs | The P docs still document PSym (with the old `pc -generate:PSym` command), a backend removed in 3.0 ([P runtime](../languages/p/runtime.md#targets)) |
| Template Haskell on GHC's JS backend | Whether it runs in 9.14 could not be confirmed; on the wasm backend it does since 9.14.1 ([Haskell runtime §3](../languages/haskell/runtime.md#javascript-backend)) |
| `Checked` with fingerprints | design.md §3 calls `Checked` "exhaustive within stated bounds"; an engine that stores fingerprints (TLC, and possibly the checkers `crates/symbolic`'s `tla` engine delegates to) is exhaustive only with a collision probability. A gap, not a contradiction, from the [TLA+ memory page](../languages/tla/memory.md#corrections-applied-to-other-pages) |
| Racket continuation capture cost | The segmented-stack costs on the Racket pages come from Chez's published design, "not measured"; whether Racket CS uses `call/1cc` internally is unverified ([Racket memory](../languages/racket/memory.md#capture-cost)) |

**Resolved since** (re-checked against the current files on 2026-12-20):

- design.md §12 now names Bend 2's row "Affine values, RC for shared `Data`".
- design.md OQ1 now says nets are "affine by construction" and that a linear `cap` needs types that refuse copy and drop.
- design.md §12 now has a Rattle row.
- §8.2 now names Wing as a second, partial precedent for interop back to TypeScript.
- README language list: this table said the [README](../README.md#languages) listed thirteen folders; it now lists all 42 under `languages/` (re-checked with Batch B and again with Batch C).
- "Before Batch A, Unison was the only input whose closures could be serialized and sent" ([§9.2](#92-options)) was a statement about the first thirteen; with Batch C the BEAM, Links and Julia ship closures too, and the paragraphs in §9.2 now say so in order.
- Blood rows in §1, §2 and §4 no longer rest on the old reconstruction: the memory model, targets, FFI and the arena snippet now come from the public 0.0.4 compiler, std source and app code; "zero RC" and the retired `region r { … }` sketch are gone.

---

## 15. Sources

Language pages (all read in full for this perspective):

- Bend 2: [runtime](../languages/bend2/runtime.md), [overview](../languages/bend2/overview.md), [type-system §4](../languages/bend2/type-system.md#4-affinity-closures-templates-what-cannot-be-shared), [effects](../languages/bend2/effects.md)
- Blood (all seven pages read in full after the 2026-12-20 rewrite): [runtime](../languages/blood/runtime.md), [overview](../languages/blood/overview.md), [memory](../languages/blood/memory.md), [effects](../languages/blood/effects.md) (FFI, dispatch, `suspends`, concurrency), [type-system](../languages/blood/type-system.md#how-checks-are-discharged-inferred), [tooling](../languages/blood/tooling.md#testing), [metaprogramming](../languages/blood/metaprogramming.md)
- C#/F#: [runtime](../languages/csharp/runtime.md), [overview](../languages/csharp/overview.md), [metaprogramming (expression trees)](../languages/csharp/metaprogramming.md)
- Lean 4: [runtime](../languages/lean4/runtime.md), [overview](../languages/lean4/overview.md), [effects (tasks)](../languages/lean4/effects.md#tasks-and-async)
- Python: [runtime](../languages/python/runtime.md), [overview](../languages/python/overview.md)
- Rattle: [runtime](../languages/rattle/runtime.md), [overview](../languages/rattle/overview.md), [type-system §2](../languages/rattle/type-system.md#2-ownership-and-borrows)
- Scala 3: [runtime](../languages/scala3/runtime.md), [overview](../languages/scala3/overview.md)
- Ship: [runtime](../languages/ship/runtime.md), [overview](../languages/ship/overview.md), [type-system (modes)](../languages/ship/type-system.md#modes), [effects (RPC)](../languages/ship/effects.md#rpc), [metaprogramming](../languages/ship/metaprogramming.md)
- TypeScript + effect: [runtime](../languages/typescript-effect/runtime.md), [overview](../languages/typescript-effect/overview.md)
- Unison: [runtime](../languages/unison/runtime.md), [overview](../languages/unison/overview.md), [effects (continuations)](../languages/unison/effects.md)
- Vine: [runtime](../languages/vine/runtime.md), [overview (assessment for OQ1)](../languages/vine/assessment.md#assessment-for-open-question-1), [type-system (Fork/Drop, `~T`)](../languages/vine/type-system.md), [metaprogramming §6–8](../languages/vine/metaprogramming.md#8-interaction-nets-as-code-as-data), [effects](../languages/vine/effects.md)
- Zig: [runtime](../languages/zig/runtime.md), [overview](../languages/zig/overview.md)
- Wing: [runtime](../languages/wing/runtime.md), [phases](../languages/wing/phases.md) (§6 lifting, §7 bundling, §8 simulator), [memory](../languages/wing/memory.md), [effects](../languages/wing/effects.md), [metaprogramming §6](../languages/wing/metaprogramming.md#6-jsii-and-extern), [overview](../languages/wing/overview.md), [type-system](../languages/wing/type-system.md), [tooling](../languages/wing/tooling.md) (all eight read in full)

Batch A (runtime and overview pages read in full; effects pages read in the sections on handler compilation, continuations and concurrency; memory pages read for closures and for corrections aimed at this page, of which there were none):

- Rust: [runtime](../languages/rust/runtime.md), [overview](../languages/rust/overview.md), [effects (async)](../languages/rust/effects.md#async), [memory §7](../languages/rust/memory.md#7-closures)
- Swift: [runtime](../languages/swift/runtime.md), [overview](../languages/swift/overview.md), [effects §2, §11, §12](../languages/swift/effects.md#12-handlers-and-continuations), [memory §7](../languages/swift/memory.md#7-closures)
- Hylo: [runtime](../languages/hylo/runtime.md), [overview](../languages/hylo/overview.md), [effects (concurrency, continuations)](../languages/hylo/effects.md#structured-concurrency-without-colouring), [memory §7](../languages/hylo/memory.md#7-closures)
- Vale: [runtime](../languages/vale/runtime.md), [overview](../languages/vale/overview.md), [memory §7](../languages/vale/memory.md#7-closures)
- Koka: [runtime](../languages/koka/runtime.md), [overview](../languages/koka/overview.md), [effects §4, §6, §12–14](../languages/koka/effects.md#13-how-handlers-compile-evidence-passing), [memory §7](../languages/koka/memory.md#7-closures)
- OxCaml: [runtime](../languages/oxcaml/runtime.md), [overview](../languages/oxcaml/overview.md), [effects](../languages/oxcaml/effects.md), [memory §7](../languages/oxcaml/memory.md#7-closures)
- ATS: [runtime](../languages/ats/runtime.md), [overview](../languages/ats/overview.md), [memory §7](../languages/ats/memory.md#7-closures)
- Move: [runtime](../languages/move/runtime.md), [overview](../languages/move/overview.md), [storage (upgrades)](../languages/move/storage.md#upgrades-and-compatibility), [memory §7](../languages/move/memory.md#7-closures)
- SPARK: [runtime](../languages/spark/runtime.md), [overview](../languages/spark/overview.md), [memory §7](../languages/spark/memory.md#7-closures)
- Effekt: [runtime](../languages/effekt/runtime.md), [overview](../languages/effekt/overview.md), [effects §4, §16–21](../languages/effekt/effects.md#18-how-handler-overhead-is-removed), [memory §7](../languages/effekt/memory.md#7-closures)

Batch B (runtime and overview pages read in full; memory pages read for closures and for corrections aimed at this page, of which there were none; the extra pages and effects sections listed were read where they bear on runtime):

- Idris 2: [runtime](../languages/idris2/runtime.md), [overview](../languages/idris2/overview.md), [memory §7](../languages/idris2/memory.md#7-closures)
- Agda: [runtime](../languages/agda/runtime.md), [overview](../languages/agda/overview.md), [memory §7](../languages/agda/memory.md#7-closures)
- Rocq: [runtime](../languages/rocq/runtime.md), [overview](../languages/rocq/overview.md), [memory §7](../languages/rocq/memory.md#7-closures)
- F*: [runtime](../languages/fstar/runtime.md), [overview](../languages/fstar/overview.md), [memory §7](../languages/fstar/memory.md#7-closures) and its Cherry sections
- Dafny: [runtime](../languages/dafny/runtime.md), [overview](../languages/dafny/overview.md), [memory §7](../languages/dafny/memory.md#7-closures)
- Cedar: [runtime](../languages/cedar/runtime.md), [overview](../languages/cedar/overview.md); [aws-iam](../languages/cedar/aws-iam.md) and [policies-as-types](../languages/cedar/policies-as-types.md) by heading only (they bear on IAM, not on the runtime)
- TLA+/Quint: [runtime](../languages/tla/runtime.md), [overview](../languages/tla/overview.md), [memory corrections](../languages/tla/memory.md#corrections-applied-to-other-pages); [practice](../languages/tla/practice.md) by heading only
- P: [runtime](../languages/p/runtime.md), [overview](../languages/p/overview.md), [memory §7](../languages/p/memory.md#7-closures)
- Haskell: [runtime](../languages/haskell/runtime.md), [overview](../languages/haskell/overview.md), [metaprogramming §8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers), [effects §6.7–6.9](../languages/haskell/effects.md#68-eff-and-ghcs-delimited-continuation-primops), [memory §7](../languages/haskell/memory.md#7-closures); [liquid-haskell](../languages/haskell/liquid-haskell.md) by heading only
- Racket: [runtime](../languages/racket/runtime.md), [overview](../languages/racket/overview.md), [rosette §4–8](../languages/racket/rosette.md#4-symbolic-evaluation-lifting-the-interpreter), [effects](../languages/racket/effects.md) (headings and §4.3), [memory §7, §10](../languages/racket/memory.md#capture-cost); [rhombus](../languages/racket/rhombus.md) by heading only

Batch C (runtime and overview pages read in full, plus the extra pages and sections listed; memory pages read for closures, memory models and corrections aimed at this page, of which there were none: the Links correction aimed at perspectives/memory.md bears on a claim this page also made and is applied in §12.6):

- Ur/Web: [runtime](../languages/urweb/runtime.md), [overview](../languages/urweb/overview.md), [typed-web](../languages/urweb/typed-web.md) (in full), [memory §3, §7](../languages/urweb/memory.md#7-closures), [verification](../languages/urweb/verification.md) (summary and the Featherweight Ur passages only)
- Links: [runtime](../languages/links/runtime.md), [overview](../languages/links/overview.md), [tiers](../languages/links/tiers.md) (in full), [memory §7 and corrections](../languages/links/memory.md#7-closures), [effects](../languages/links/effects.md) (headings)
- PureScript: [runtime](../languages/purescript/runtime.md), [overview](../languages/purescript/overview.md), [effects §3–4](../languages/purescript/effects.md#3-aff-asynchronous-effects-fibers-cancellation), [memory](../languages/purescript/memory.md) (summary, §7, corrections)
- Elixir: [runtime](../languages/elixir/runtime.md), [overview](../languages/elixir/overview.md), [effects §9 (FLAME)](../languages/elixir/effects.md#9-flame-shipping-a-closure-to-another-machine), [memory §7 and corrections](../languages/elixir/memory.md#7-closures)
- Julia: [runtime](../languages/julia/runtime.md), [overview](../languages/julia/overview.md), [metaprogramming §9 (world age)](../languages/julia/metaprogramming.md#9-eval-and-world-age), [effects §7–8](../languages/julia/effects.md#7-handlers-and-continuations), [memory §7](../languages/julia/memory.md#7-closures)
- Terra: [runtime](../languages/terra/runtime.md), [overview](../languages/terra/overview.md), [staging-compared](../languages/terra/staging-compared.md) (in full), [metaprogramming §12](../languages/terra/metaprogramming.md#12-cross-stage-values-that-do-not-travel), [memory §7](../languages/terra/memory.md#7-closures)
- Nix: [runtime](../languages/nix/runtime.md), [overview](../languages/nix/overview.md), [store](../languages/nix/store.md) (in full), [effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation), [memory §7](../languages/nix/memory.md#7-closures); [modules](../languages/nix/modules.md) by heading only (it bears on configuration, not the runtime)
- CUE: [runtime](../languages/cue/runtime.md), [overview](../languages/cue/overview.md), [effects §3–4](../languages/cue/effects.md#3-the-tooling-layer-commands-and-tasks), [memory §7](../languages/cue/memory.md#7-closures); [contrast](../languages/cue/contrast.md) by heading only
- Flix: [runtime](../languages/flix/runtime.md), [overview](../languages/flix/overview.md), [effects §5 (restrictions), §14](../languages/flix/effects.md#14-how-handlers-run-on-the-jvm), §11 by summary, [memory](../languages/flix/memory.md) (summary, §7, corrections); [datalog](../languages/flix/datalog.md) by heading only

Design documents: [README](../README.md), [concepts](../concepts.md) (§6 affine/linear), [design](../design.md) (§1, §2, §4, §5.1, §8, §10, §12, §14, open questions 1, 11, 19, 21, 22).

Primary sources cited by those pages and relied on here (not re-fetched for this reduction): Vine docs ([compiler](https://vine.dev/docs/compiler/), [ivy-ivm](https://vine.dev/docs/ivy-ivm/), [statistics](https://vine.dev/docs/ivy-ivm/statistics), [inverse](https://vine.dev/docs/features/inverse)), [VineLang/vine #544](https://github.com/VineLang/vine/issues/544), [#257](https://github.com/VineLang/vine/issues/257); [Bend README](https://github.com/bendlang/bend/blob/main/README.md), [BendRT paper](https://github.com/bendlang/bend/blob/main/paper/BendRT.pdf), [HVM1](https://github.com/HigherOrderCO/HVM1), [HVM2](https://github.com/HigherOrderCO/HVM2), [HVM4 Interaction Calculus](https://github.com/HigherOrderCO/HVM4/blob/main/docs/theory/interaction_calculus.md), [Bend1 dups-and-sups](https://github.com/HigherOrderCO/Bend1/blob/main/docs/dups-and-sups.md), Taelin on X ([2026-06-04](https://x.com/VictorTaelin/status/2062564713347588511), [2026-07-11](https://x.com/VictorTaelin/status/2075929097486659585), [2026-09-16](https://x.com/VictorTaelin/status/2100374221671051472), [2026-09-17](https://x.com/VictorTaelin/status/2100387075648373242), [2026-12-07](https://x.com/VictorTaelin/status/2130001978025529483)), [HN launch thread](https://news.ycombinator.com/item?id=49746163); [Lean reference manual](https://lean-lang.org/doc/reference/latest/), [Counting Immutable Beans](https://arxiv.org/abs/1908.05647); `anthropics/rattle` at `3237c14` (backend, refinement, x86-model READMEs); [blood-lang.org](https://blood-lang.org/), [blood issues](https://github.com/anomalyco/blood/issues); [ship-lang.dev book](https://ship-lang.dev/book/modes/); [Unison 2.0 JIT PR #6317](https://github.com/unisonweb/unison/pull/6317), [#3449](https://github.com/unisonweb/unison/issues/3449), [#3057](https://github.com/unisonweb/unison/issues/3057); [Zig 0.17.0 notes](https://ziglang.org/download/0.17.0/release-notes.html); [Scala Native](https://scala-native.org/en/stable/), [Scala.js Wasm](https://www.scala-js.org/doc/project/webassembly.html); [.NET GC](https://learn.microsoft.com/dotnet/standard/garbage-collection/fundamentals), [Native AOT](https://learn.microsoft.com/dotnet/core/deploying/native-aot/), [ref struct](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/ref-struct); [Python 3.15 What's New](https://docs.python.org/3.15/whatsnew/3.15.html); [effect v4 Runtime](https://effect.website/docs/v4/runtime), [Schema canonical codecs](https://effect.website/docs/v4/schema/canonical-codecs).
